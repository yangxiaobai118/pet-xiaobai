/**
 * 公开网关的匿名会话、对话历史与限流。
 *
 * 只放在内存里：公开网站的访客对话不写入用户的 `memory.json`，进程重启即清空；
 * 会话令牌只经 HttpOnly cookie 传递，绝不进日志或响应体。这里不处理 HTTP 细节，
 * cookie 解析、请求解析与响应由 ./server 负责；纯结构便于单测。
 * @module pet-xiaobai/src/standalone/web/sessions
 */
import { randomBytes } from 'node:crypto';

/** 公开网关的 cookie 名：匿名访客会话。 */
export const WEB_SESSION_COOKIE = 'pet_web_session';

/** 一条公开网页对话消息（只保留正文与时间，不存图片 / 工具标记）。 */
export interface WebChatMessage {
  role: 'user' | 'assistant';
  content: string;
  ts: number;
}

/** 一个匿名访客会话。 */
export interface WebSession {
  /** 随机会话令牌（也是 cookie 值）。 */
  readonly token: string;
  readonly createdAt: number;
  lastSeenAt: number;
  messages: WebChatMessage[];
  /** 正在生成回答：同会话并发提交时拒绝，避免历史交错。 */
  busy: boolean;
  /** 当前计数所属的 UTC 日期（YYYY-MM-DD）。 */
  dayKey: string;
  /** 今天已经成功发出的用户消息数。 */
  messagesToday: number;
}

/** 会话存储选项。 */
export interface WebSessionStoreOptions {
  /** 会话空闲有效期（毫秒）。 */
  readonly ttlMs: number;
  /** 最多保留多少个会话；超出时淘汰最久未活跃的。 */
  readonly maxSessions?: number;
  /** 每位访客最多保留多少轮（1 轮 = 1 问 1 答）。 */
  readonly maxHistoryRounds: number;
  /** 注入时钟（测试用）。 */
  readonly now?: () => number;
  /** 注入令牌生成（测试用）；生产默认 32 字节随机数。 */
  readonly randomToken?: () => string;
}

/** 默认最多保留的匿名会话数。 */
export const WEB_MAX_SESSIONS = 2000;

/** 读取 Cookie 头里的一个值；找不到返回空串。 */
export function readCookie(header: string | undefined, name: string): string {
  if (typeof header !== 'string') return '';
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    return part.slice(separator + 1).trim();
  }
  return '';
}

/** 把时间戳归一成 UTC 日期键（YYYY-MM-DD）。 */
export function dayKeyOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** 截取尾部 rounds 轮（1 轮 = 2 条）；rounds = 0 返回空数组。 */
export function historyWindow<T>(messages: readonly T[], rounds: number): T[] {
  return rounds > 0 ? messages.slice(-Math.round(rounds) * 2) : [];
}

/** 内存会话表。 */
export class WebSessionStore {
  private readonly sessions = new Map<string, WebSession>();
  private readonly now: () => number;
  private readonly randomToken: () => string;
  private readonly options: WebSessionStoreOptions;

  constructor(options: WebSessionStoreOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.randomToken = options.randomToken ?? (() => randomBytes(32).toString('base64url'));
  }

  /** 清掉空闲过期的会话；返回清掉的个数。 */
  prune(): number {
    const cutoff = this.now() - this.options.ttlMs;
    let removed = 0;
    for (const [token, session] of this.sessions) {
      if (session.lastSeenAt < cutoff) {
        this.sessions.delete(token);
        removed += 1;
      }
    }
    return removed;
  }

  /** 取一个仍有效的会话；过期就删掉并返回 undefined。 */
  get(token: string): WebSession | undefined {
    if (token === '') return undefined;
    const session = this.sessions.get(token);
    if (!session) return undefined;
    if (session.lastSeenAt < this.now() - this.options.ttlMs) {
      this.sessions.delete(token);
      return undefined;
    }
    session.lastSeenAt = this.now();
    return session;
  }

  /** 新建会话；超过上限时先清过期、再淘汰最久未活跃的一个。 */
  create(): WebSession {
    this.prune();
    const maxSessions = this.options.maxSessions ?? WEB_MAX_SESSIONS;
    while (this.sessions.size >= maxSessions) {
      const oldest = [...this.sessions.values()].sort((a, b) => a.lastSeenAt - b.lastSeenAt)[0];
      if (!oldest) break;
      this.sessions.delete(oldest.token);
    }
    const now = this.now();
    const session: WebSession = {
      token: this.randomToken(),
      createdAt: now,
      lastSeenAt: now,
      messages: [],
      busy: false,
      dayKey: dayKeyOf(now),
      messagesToday: 0,
    };
    this.sessions.set(session.token, session);
    return session;
  }

  /** 读会话的历史窗口（按配置轮数截尾）。 */
  history(session: WebSession, rounds: number): WebChatMessage[] {
    return historyWindow(session.messages, rounds).map((message) => ({ ...message }));
  }

  /** 重置跨天的每日计数并返回当前值。 */
  rollDay(session: WebSession): void {
    const today = dayKeyOf(this.now());
    if (session.dayKey !== today) {
      session.dayKey = today;
      session.messagesToday = 0;
    }
  }

  /** 按上限裁剪会话里保存的历史；成功一轮后由调用方追加两条再裁。 */
  trim(session: WebSession): void {
    const max = Math.max(0, Math.round(this.options.maxHistoryRounds)) * 2;
    if (session.messages.length > max) session.messages.splice(0, session.messages.length - max);
  }

  /** 清空历史（保留会话与计数）。 */
  clearHistory(session: WebSession): void {
    session.messages = [];
  }

  /** 当前会话数（测试与诊断用）。 */
  size(): number {
    return this.sessions.size;
  }
}

/** 滑动窗口限流：同一个 key 在 windowMs 内最多 limit 次。 */
export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly now: () => number;
  private readonly limit: number;
  private readonly windowMs: number;

  constructor(limit: number, windowMs = 60_000, now: () => number = Date.now) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
  }

  /**
   * 尝试消耗一次额度。
   * @param key - 限流键（来源 IP 或会话令牌）。
   * @returns 还有额度时为 true，超限为 false（不记录被拒的这次）。
   */
  take(key: string): boolean {
    const now = this.now();
    const kept = (this.hits.get(key) ?? []).filter((at) => now - at < this.windowMs);
    if (kept.length >= this.limit) {
      this.hits.set(key, kept);
      return false;
    }
    kept.push(now);
    this.hits.set(key, kept);
    // 防止内存被大量随机 IP 撑爆：超过一万个 key 时清掉窗口内没有记录的。
    if (this.hits.size > 10_000) {
      for (const [one, list] of this.hits) {
        if (list.length === 0 || now - list[list.length - 1]! >= this.windowMs) this.hits.delete(one);
      }
    }
    return true;
  }
}
