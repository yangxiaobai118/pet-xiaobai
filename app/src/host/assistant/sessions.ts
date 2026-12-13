/**
 * 会话映射：把「谁在哪条 IM 会话里说话」映射到一个稳定的内部会话（进 run 账本、审计与审批）。
 * 同一组 (通道, 会话) 永远同一个 sessionId，落盘在 `<数据根>/assistant-sessions.json`；
 * 宠物建会话时定一次。不存对话正文（正文归宠物记忆），也不排队（串行归桥接层）。
 * 决策与不变量见 docs/audit/ASSISTANT-P0.md。
 * @module pet-xiaobai/src/host/assistant/sessions
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

/** 一条会话映射（落盘的就是这些字段 + 两个只在内存里的运行期字段）。 */
export interface AssistantSession {
  /** 内部会话 id：进 run 账本、审计与审批请求。 */
  readonly sessionId: string;
  /** 来自哪个通道。 */
  readonly channelId: string;
  /** 外部会话（单聊 = 对方 id，群聊 = 群 id）。 */
  readonly conversationId: string;
  /** 最近一次说话的人。 */
  readonly senderId: string;
  /** 由哪只宠物回答（建会话时定下，此后不改）。 */
  readonly petId: string;
  /** 建立时刻。 */
  readonly createdAt: number;
  /** 最近活跃时刻。 */
  lastActiveAt: number;
  /** 已完成的轮数（成功与失败都算：它记的是「这一条会话用了几次」）。 */
  turns: number;
  /** 最近一轮的 runId（内存态：重启后 run 账本本来就清空了）。 */
  lastRunId?: string;
  /** 最近一轮的结局（内存态）；`running` 表示还在跑。 */
  lastTurn?: 'running' | 'done' | 'failed' | 'aborted';
}

/** 解析会话身份要用的外部事实。 */
export interface ResolveSessionInput {
  /** 通道 id。 */
  readonly channelId: string;
  /** 外部会话 id。 */
  readonly conversationId: string;
  /** 发送者。 */
  readonly senderId: string;
  /** 新建会话时用哪只宠物（已有会话忽略这个值）。 */
  readonly petId: string;
}

/** 会话存储的构造参数。 */
export interface AssistantSessionsOptions {
  /** 落盘文件（`<数据根>/assistant-sessions.json`）。 */
  readonly file: string;
  /** 日志出口（读坏文件、写失败都只记一行）。 */
  readonly log?: { warn(message: string): void };
  /** 注入时钟（测试用）。 */
  readonly now?: () => number;
  /** 最多保留多少条会话（超了淘汰最久没说话的）。 */
  readonly keep?: number;
}

/** 落盘文件的结构。 */
interface SessionFile {
  readonly version: 1;
  readonly sessions: readonly unknown[];
}

/** 最多保留的会话条数。 */
export const SESSION_KEEP = 200;

/** 会话 id 里允许出现的字符：与工具引用同一种收紧思路（它会进日志与审计）。 */
const SAFE_ID = /^[A-Za-z0-9_.:@-]+$/;

/** sessionId 的长度上限：太长的外部 id 换成「截断 + 指纹」。 */
const SESSION_ID_MAX = 160;

/**
 * 由外部身份算内部会话 id。
 *
 * 结果对同一组 (通道, 会话) 稳定——这是重启后接得上的前提。外部 id 里带不安全字符或太长时，
 * 追加一段内容指纹：只做字符替换会让 `a b` 与 `a_b` 撞成同一个会话。
 *
 * @param channelId - 通道 id。
 * @param conversationId - 外部会话 id。
 * @returns 稳定且可读的会话 id。
 */
export function sessionIdOf(channelId: string, conversationId: string): string {
  const base = 'assistant:' + channelId + ':' + conversationId;
  if (SAFE_ID.test(base) && base.length <= SESSION_ID_MAX) return base;
  const fingerprint = createHash('sha256').update(base, 'utf8').digest('hex').slice(0, 8);
  const safe = base.replace(/[^A-Za-z0-9_.:@-]/g, '_');
  return safe.slice(0, SESSION_ID_MAX - 9) + '~' + fingerprint;
}

/**
 * 判断一个值是不是可用的字符串字段。
 *
 * @param value - 待判定的值。
 * @returns 非空字符串时为 true。
 */
function isText(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

/** 校验一条从文件里读出来的会话；形状不对就丢掉（不猜）。 */
function isSession(value: unknown): value is AssistantSession {
  if (value === null || typeof value !== 'object') return false;
  const one = value as Record<string, unknown>;
  return (
    isText(one.sessionId) &&
    isText(one.channelId) &&
    isText(one.conversationId) &&
    isText(one.senderId) &&
    isText(one.petId) &&
    typeof one.createdAt === 'number' &&
    typeof one.lastActiveAt === 'number' &&
    typeof one.turns === 'number'
  );
}

/** 会话存储：解析身份、记忆宠物、落盘。 */
export interface AssistantSessionStore {
  /** 落盘文件路径。 */
  readonly file: string;
  /** 取或建这条外部会话的映射（并刷新活跃时刻）。 */
  resolve(input: ResolveSessionInput): AssistantSession;
  /** 记下这一轮开始了（runId 来自执行核）。 */
  markRun(sessionId: string, runId: string): void;
  /** 记下这一轮结束了。 */
  recordTurn(sessionId: string, outcome: 'done' | 'failed' | 'aborted'): void;
  /** 按 sessionId 取；没有返回 undefined。 */
  get(sessionId: string): AssistantSession | undefined;
  /** 全部会话（最近活跃在前）。 */
  list(): AssistantSession[];
  /** 等落盘写完（测试与卸载用）。 */
  flush(): Promise<void>;
}

/**
 * 造一个会话映射存储。
 *
 * @param options - 文件、日志、时钟与保留条数。
 * @returns 会话映射存储。
 */
export function createAssistantSessions(options: AssistantSessionsOptions): AssistantSessionStore {
  const keep = Math.max(1, options.keep ?? SESSION_KEEP);
  const now = options.now ?? Date.now;
  /** sessionId → 会话（可变：活跃时刻、轮数、最近 run 都往上写）。 */
  const sessions = new Map<string, AssistantSession>();
  /** 外部身份（通道 + 会话）→ sessionId。 */
  const index = new Map<string, string>();
  /** 落盘串行链：读改写分两次触碰文件时不至于交错。 */
  let writeQueue: Promise<void> = Promise.resolve();

  const keyOf = (channelId: string, conversationId: string): string => channelId + '\u0000' + conversationId;

  // 启动读一次：文件不存在 = 第一次跑；解析失败按空处理并留一行日志（绝不覆盖用户文件之外的东西）。
  try {
    const parsed = JSON.parse(readFileSync(options.file, 'utf8')) as SessionFile;
    const list = Array.isArray(parsed?.sessions) ? parsed.sessions : [];
    let skipped = 0;
    for (const one of list) {
      if (!isSession(one)) {
        skipped += 1;
        continue;
      }
      sessions.set(one.sessionId, { ...one });
      index.set(keyOf(one.channelId, one.conversationId), one.sessionId);
    }
    if (skipped > 0) options.log?.warn('[pet-xiaobai] 助理会话文件里有 ' + String(skipped) + ' 条形状不对，已跳过');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // 文件不存在是最常见的「第一次跑」，不值得每年报一次警告。
    if (code !== 'ENOENT') {
      options.log?.warn(
        '[pet-xiaobai] 助理会话文件无法解析（本次从空开始）：' +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  /** 排序用的活跃时刻（最近在前）。 */
  const byActivity = (a: AssistantSession, b: AssistantSession): number => b.lastActiveAt - a.lastActiveAt;

  /** 落盘（串行；失败只记日志）。 */
  const persist = (): void => {
    const payload: SessionFile = {
      version: 1,
      sessions: [...sessions.values()].map((one) => ({
        sessionId: one.sessionId,
        channelId: one.channelId,
        conversationId: one.conversationId,
        senderId: one.senderId,
        petId: one.petId,
        createdAt: one.createdAt,
        lastActiveAt: one.lastActiveAt,
        turns: one.turns,
      })),
    };
    const text = JSON.stringify(payload, null, 2);
    writeQueue = writeQueue.then(
      () =>
        new Promise<void>((resolve) => {
          try {
            writeFileSync(options.file, text, 'utf8');
          } catch (error) {
            options.log?.warn(
              '[pet-xiaobai] 助理会话落盘失败：' + (error instanceof Error ? error.message : String(error)),
            );
          }
          resolve();
        }),
      () => undefined,
    );
  };

  return {
    file: options.file,
    resolve(input: ResolveSessionInput): AssistantSession {
      const key = keyOf(input.channelId, input.conversationId);
      const existingId = index.get(key);
      const at = now();
      const existing = existingId === undefined ? undefined : sessions.get(existingId);
      if (existing !== undefined) {
        // 只有发送者与活跃时刻会变：宠物不能因为用户切了活跃宠物就换人。
        if (existing.senderId !== input.senderId) {
          sessions.set(existing.sessionId, { ...existing, senderId: input.senderId, lastActiveAt: at });
        } else {
          existing.lastActiveAt = at;
        }
        return { ...(sessions.get(existing.sessionId) as AssistantSession) };
      }
      const sessionId = sessionIdOf(input.channelId, input.conversationId);
      const created: AssistantSession = {
        sessionId,
        channelId: input.channelId,
        conversationId: input.conversationId,
        senderId: input.senderId,
        petId: input.petId,
        createdAt: at,
        lastActiveAt: at,
        turns: 0,
      };
      sessions.set(sessionId, created);
      index.set(key, sessionId);
      // 超保留条数：淘汰最久没说话的（只淘汰映射，不动宠物记忆）。
      if (sessions.size > keep) {
        const stale = [...sessions.values()].sort(byActivity).slice(keep);
        for (const one of stale) {
          sessions.delete(one.sessionId);
          index.delete(keyOf(one.channelId, one.conversationId));
        }
      }
      persist();
      return { ...created };
    },
    markRun(sessionId: string, runId: string): void {
      const session = sessions.get(sessionId);
      if (session === undefined) return;
      session.lastRunId = runId;
      session.lastTurn = 'running';
    },
    recordTurn(sessionId: string, outcome: 'done' | 'failed' | 'aborted'): void {
      const session = sessions.get(sessionId);
      if (session === undefined) return;
      session.turns += 1;
      session.lastActiveAt = now();
      session.lastTurn = outcome;
      persist();
    },
    get(sessionId: string): AssistantSession | undefined {
      const session = sessions.get(sessionId);
      return session === undefined ? undefined : { ...session };
    },
    list(): AssistantSession[] {
      return [...sessions.values()].sort(byActivity).map((one) => ({ ...one }));
    },
    flush(): Promise<void> {
      return writeQueue;
    },
  };
}
