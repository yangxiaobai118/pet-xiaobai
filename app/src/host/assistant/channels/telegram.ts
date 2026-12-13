/**
 * Telegram 通道：原生 Bot API 长轮询（`getUpdates`）+ `sendMessage`。
 *
 * 为什么用长轮询而不是 webhook：桌面应用只监听本机回环，没有公网 HTTPS 地址；`getUpdates`
 * 是 Telegram 官方给这种场景的接口——**只要一个 bot token**，不需要在 Telegram 后台配任何地址。
 * 以后要换 webhook，只需在 `start` 里换一种收消息方式，出站与审批都不用动。
 *
 * 与飞书 / 通用 webhook 同一套硬约定（见 `docs/audit/ASSISTANT-P1.md`）：
 * **默认拒绝**（白名单为空且没显式放开 = 一条都不收）、先鉴权再解析、审批是文本 + 短码、
 * 出站失败只记日志不重试。入站推送走 `start(handler)`，与「长连接型」通道的契约一致。
 * @module pet-xiaobai/src/host/assistant/channels/telegram
 */
import { approvalCode, approvalPromptText, approvalReceiptText, parseApprovalCommand } from './approval-commands.ts';
import type {
  ApprovalCardVerdict,
  ApprovalPrompt,
  AssistantChannel,
  ChannelCapabilities,
  ChannelVerdict,
  InboundHandler,
  InboundMessage,
  OutboundDraft,
  OutboundMessage,
} from '../channel.ts';

/** 通道 id（进会话映射与会话键）。 */
export const TELEGRAM_CHANNEL_ID = 'telegram';

/** Telegram 单条消息上限 4096，留点余量。 */
const MAX_TEXT = 4000;

/** 审批短码在会话里保留多久（与网关 30s 超时对齐）。 */
const APPROVAL_TTL_SECONDS = 30;

/** 配置（来自环境变量或 `<数据根>/assistant-channels.json`，见 `./plan.ts`）。 */
export interface TelegramConfig {
  /** BotFather 给的 token（`123456:ABC…`）。 */
  readonly botToken: string;
  /** 允许说话的发送者（数字 user id 的字符串形式）。 */
  readonly allowedSenders: readonly string[];
  /** 允许说话的会话（chat id；空 = 不限制会话，仍受发送者白名单约束）。 */
  readonly allowedChats: readonly string[];
  /** 显式放开白名单（危险：任何能给机器人发消息的人都能指挥桌宠）。 */
  readonly allowAll: boolean;
}

/** 构造参数。 */
export interface TelegramChannelOptions extends TelegramConfig {
  /** 通道 id（测试里换一个以免撞名）。 */
  readonly id?: string;
  /** 展示名。 */
  readonly label?: string;
  /** 注入 fetch（测试用）。 */
  readonly fetchImpl?: typeof fetch;
  /** 注入时钟（测试用）。 */
  readonly now?: () => number;
  /** Bot API 基址（测试用；缺省 `https://api.telegram.org`）。 */
  readonly apiBase?: string;
  /** 长轮询单次等待秒数（默认 25；测试调小以免等太久）。 */
  readonly pollTimeoutSec?: number;
  /** 轮询出错后的退避（默认 2s）。 */
  readonly retryDelayMs?: number;
  /** 日志出口。 */
  readonly log?: { warn(message: string): void };
}

/** 通道本体与排障口。 */
export interface TelegramChannelHandle {
  /** 通道实现。 */
  readonly channel: AssistantChannel;
  /** 还在等短码的审批（排障与测试用）。 */
  pending(): string[];
}

/** Telegram 的 Update 里我们关心的字段（其余一律忽略）。 */
interface TelegramMessage {
  readonly message_id?: number;
  readonly from?: { readonly id?: number; readonly is_bot?: boolean };
  readonly chat?: {
    readonly id?: number;
    /** private / group / supergroup / channel：面板要能说出「这条是私聊还是群」。 */
    readonly type?: string;
    readonly title?: string;
  };
  readonly text?: string;
}

/** 造一个 Telegram 通道。 */
export function createTelegramChannel(options: TelegramChannelOptions): TelegramChannelHandle {
  const id = options.id ?? TELEGRAM_CHANNEL_ID;
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const warn = options.log?.warn ?? (() => undefined);
  const apiBase = (options.apiBase ?? 'https://api.telegram.org').replace(/\/+$/, '');
  const pollTimeoutSec = options.pollTimeoutSec ?? 25;
  const retryDelayMs = options.retryDelayMs ?? 2_000;
  const senders = new Set(options.allowedSenders);
  const chats = new Set(options.allowedChats);

  let seq = 0;
  let running = false;
  let offset = 0;
  let controller: AbortController | undefined;
  const waiting = new Map<string, (verdict: ChannelVerdict) => void>();
  // 两个 id 一定一起记：发送者（谁）与会话（在哪儿）是两个白名单，
  // 用户经常把 chat id 填进「发送者」——只报被拒的那个，他永远猜不到另一个是什么。
  const status: {
    lastEventAt: number;
    lastError: string;
    /** 最近一条（不管收没收下）的发送者 / 会话 id、会话类型与正文片段（面板据此对账「哪条到了」）。 */
    lastPeer: { senderId: string; chatId: string; chatType: string; text: string } | null;
    lastReject: { kind: 'sender' | 'chat'; id: string } | null;
  } = { lastEventAt: 0, lastError: '', lastPeer: null, lastReject: null };

  /** Bot API 的 URL（token 在路径里，日志绝不打印它）。 */
  const api = (method: string): string => apiBase + '/bot' + options.botToken + '/' + method;

  /** 调一次 Bot API，返回 `result`；非 2xx / `ok:false` 一律抛错。 */
  async function call(
    method: string,
    body: Record<string, unknown> | undefined,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const response = await fetchImpl(api(method), {
      method: body === undefined ? 'GET' : 'POST',
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      ...(signal === undefined ? {} : { signal }),
    });
    const payload = (await response.json().catch(() => null)) as {
      ok?: unknown;
      result?: unknown;
      description?: unknown;
    } | null;
    if (!response.ok || payload === null || payload.ok !== true) {
      const why =
        payload && typeof payload.description === 'string' ? payload.description : 'HTTP ' + String(response.status);
      throw new Error(method + ' 失败：' + why);
    }
    return payload.result;
  }

  /** 发一条文本（超长自动分条）。 */
  async function postText(chatId: string, text: string): Promise<void> {
    const parts: string[] = [];
    let rest = text;
    while (rest.length > MAX_TEXT) {
      parts.push(rest.slice(0, MAX_TEXT));
      rest = rest.slice(MAX_TEXT);
    }
    if (rest !== '' || parts.length === 0) parts.push(rest);
    for (const part of parts) {
      await call('sendMessage', { chat_id: chatId, text: part, disable_web_page_preview: true });
    }
  }

  /** 拉一次更新。 */
  async function getUpdates(
    signal: AbortSignal,
  ): Promise<readonly { update_id?: number; message?: TelegramMessage }[]> {
    const url =
      api('getUpdates') +
      '?timeout=' +
      String(pollTimeoutSec) +
      '&offset=' +
      String(offset) +
      '&allowed_updates=' +
      encodeURIComponent(JSON.stringify(['message']));
    const response = await fetchImpl(url, { signal });
    const payload = (await response.json().catch(() => null)) as {
      ok?: unknown;
      result?: unknown;
      description?: unknown;
    } | null;
    if (!response.ok || payload === null || payload.ok !== true) {
      const why =
        payload && typeof payload.description === 'string' ? payload.description : 'HTTP ' + String(response.status);
      throw new Error('getUpdates 失败：' + why);
    }
    return Array.isArray(payload.result) ? (payload.result as { update_id?: number; message?: TelegramMessage }[]) : [];
  }

  /** 一条更新进总线：白名单 → 审批命令 → 入站处理。 */
  async function handleMessage(message: TelegramMessage, handler: InboundHandler): Promise<void> {
    const from = message.from;
    const chat = message.chat;
    const senderId = from !== undefined && from.id !== undefined ? String(from.id) : '';
    const conversationId = chat !== undefined && chat.id !== undefined ? String(chat.id) : '';
    const chatType = typeof chat?.type === 'string' ? chat.type : '';
    const text = typeof message.text === 'string' ? message.text.trim() : '';
    if (senderId === '' || conversationId === '' || text === '') return;
    status.lastEventAt = now();
    status.lastPeer = { senderId, chatId: conversationId, chatType, text: text.slice(0, 80) };
    // 机器人自己发的消息不收：否则「收到 → 回一句」会自激。
    if (from?.is_bot === true) return;
    if (!options.allowAll) {
      if (!senders.has(senderId)) {
        status.lastError =
          '发送者不在白名单：' + senderId + '（加进「允许的发送者」，或设 DSH_PET_TELEGRAM_ALLOW_ALL=1 放开）';
        status.lastReject = { kind: 'sender', id: senderId };
        warn('[pet-xiaobai] telegram 消息被白名单拒绝：sender=' + senderId);
        return;
      }
      // 私聊不受「允许的会话」限制：私聊里只有你自己，发送者白名单已经管住「谁能指挥」；
      // 会话白名单的本意是「哪些群允许」。把它也套到私聊上，用户一填群 id 就以为「机器人坏了」
      // （实测反馈：填了群 id 之后私聊没反应）。显式 type=private 才豁免：数据里没有 type 时仍按白名单走。
      if (chats.size > 0 && chatType !== 'private' && !chats.has(conversationId)) {
        status.lastError =
          '会话不在白名单：' + conversationId + '（加进「允许的会话」，或留空 = 不限群；私聊不受这条限制）';
        status.lastReject = { kind: 'chat', id: conversationId };
        warn('[pet-xiaobai] telegram 消息被会话白名单拒绝：chat=' + conversationId);
        return;
      }
    }
    // 收下了就把上次的拒绝清掉：否则修好之后状态卡还一直挂着旧错误。
    status.lastError = '';
    status.lastReject = null;
    const command = parseApprovalCommand(text);
    if (command !== undefined) {
      const settle = waiting.get(command.code);
      if (settle !== undefined) {
        settle(command.verdict);
        void postText(conversationId, approvalReceiptText(command.verdict, command.code)).catch(() => undefined);
        return;
      }
    }
    const inbound: InboundMessage = { channelId: id, conversationId, senderId, text };
    try {
      const result = await handler(inbound);
      // 排队/过长之类的「没收下」要给用户一句，否则他以为消息丢了。
      if (!result.ok) await postText(conversationId, result.message).catch(() => undefined);
    } catch (error) {
      status.lastError = error instanceof Error ? error.message : String(error);
      warn('[pet-xiaobai] telegram 入站处理失败：' + status.lastError);
    }
  }

  /** 长轮询循环：失败退避重试；token 错（401/404）直接停，别刷 Telegram。 */
  async function pollLoop(handler: InboundHandler, signal: AbortSignal): Promise<void> {
    while (running) {
      try {
        const updates = await getUpdates(signal);
        for (const update of updates) {
          const updateId = Number(update.update_id) || 0;
          if (update.message !== undefined) await handleMessage(update.message, handler);
          if (updateId > 0) offset = updateId + 1;
        }
        // 真实 API 会阻塞到 timeout 才回空数组；替身/异常快返回时别把 CPU 打满。
        if (updates.length === 0) await new Promise((resolve) => setTimeout(resolve, 50));
      } catch (error) {
        if (!running) return;
        const text = error instanceof Error ? error.message : String(error);
        status.lastError = text;
        warn('[pet-xiaobai] telegram 轮询失败：' + text);
        if (/401|404|Unauthorized|Not Found/i.test(text)) {
          running = false;
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }
  }

  const channel: AssistantChannel = {
    id,
    label: options.label ?? 'Telegram（原生长轮询）',
    capabilities: { approvals: true } satisfies ChannelCapabilities,
    async send(draft: OutboundDraft): Promise<OutboundMessage> {
      try {
        await postText(draft.conversationId, draft.text);
      } catch (error) {
        status.lastError = error instanceof Error ? error.message : String(error);
        throw error;
      }
      seq += 1;
      return { ...draft, seq, at: now() };
    },
    async awaitApproval(prompt: ApprovalPrompt): Promise<ChannelVerdict> {
      const { card, signal } = prompt;
      if (signal?.aborted === true) return 'aborted';
      const code = approvalCode(card.id);
      try {
        await postText(prompt.conversationId, approvalPromptText(card, APPROVAL_TTL_SECONDS));
      } catch (error) {
        // 卡片没发出去就没人能批准：如实收尾，别让这一轮干等 30 秒。
        status.lastError = error instanceof Error ? error.message : String(error);
        warn('[pet-xiaobai] telegram 审批卡片投递失败：' + status.lastError);
        return 'aborted';
      }
      return new Promise<ChannelVerdict>((resolve) => {
        const settle = (verdict: ChannelVerdict): void => {
          if (!waiting.has(code)) return;
          waiting.delete(code);
          signal?.removeEventListener('abort', onAbort);
          resolve(verdict);
        };
        const onAbort = (): void => settle('aborted');
        waiting.set(code, settle);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    },
    settleApproval(cardId: string, verdict: Exclude<ApprovalCardVerdict, 'pending'>): void {
      const code = approvalCode(cardId);
      const settle = waiting.get(code);
      if (settle === undefined) return;
      settle('aborted');
      // 没有会话 id 可用（网关只给卡片 id）：这条提示只进日志，不往错的会话里发。
      warn('[pet-xiaobai] telegram 审批卡已由本机处理：' + code + ' → ' + verdict);
    },
    start(handler: InboundHandler): () => void {
      if (running) return () => undefined;
      running = true;
      controller = new AbortController();
      void pollLoop(handler, controller.signal);
      return () => {
        running = false;
        controller?.abort();
      };
    },
    describe(): Record<string, string | number | boolean> {
      return {
        kind: 'telegram',
        webhook: false,
        polling: running,
        allowAll: options.allowAll,
        allowedSenders: senders.size,
        allowedChats: chats.size,
        pendingApprovals: waiting.size,
        lastEventAt: status.lastEventAt,
        ...(status.lastError === '' ? {} : { lastError: status.lastError }),
        ...(status.lastReject === null
          ? {}
          : { lastRejectKind: status.lastReject.kind, lastRejectId: status.lastReject.id }),
        ...(status.lastPeer === null
          ? {}
          : {
              lastSenderId: status.lastPeer.senderId,
              lastChatId: status.lastPeer.chatId,
              lastChatType: status.lastPeer.chatType,
              lastText: status.lastPeer.text,
            }),
      };
    },
  };

  return { channel, pending: () => [...waiting.keys()] };
}
