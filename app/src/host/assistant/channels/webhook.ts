/**
 * 通用 webhook 通道：给「没被点名支持」的 IM / 自建中转留的一条路。
 *
 * 协议只有三段：入站 `POST` 一个 JSON（`conversationId` / `senderId` / `text`，带共享密钥），
 * 出站 `POST` 同一个形状到配置的地址，审批同样是文本 + 短码命令。谁都能拿一个二十行的脚本
 * 对接企业微信、钉钉、Telegram，不必等宿主一家家写适配器。
 *
 * 与飞书通道同一套硬约定：**默认拒绝**（没白名单又没显式放开就一条都不收）、
 * 先鉴权再解析、出站只送正文与工具名。决策见 `docs/audit/ASSISTANT-P1.md`。
 * @module pet-xiaobai/src/host/assistant/channels/webhook
 */
import { approvalCode, approvalPromptText, approvalReceiptText, parseApprovalCommand } from './approval-commands.ts';
import type {
  ApprovalCardVerdict,
  ApprovalPrompt,
  ChannelVerdict,
  InboundMessage,
  OutboundDraft,
  OutboundMessage,
  WebhookChannel,
  WebhookOutcome,
} from '../channel.ts';

/** 通道 id。 */
export const WEBHOOK_CHANNEL_ID = 'webhook';

/** 审批短码在会话里保留多久（与网关的 30 秒超时对齐）。 */
const APPROVAL_TTL_SECONDS = 30;

/** 配置（来自环境变量，见 `./plan.ts`）。 */
export interface WebhookConfig {
  /** 入站共享密钥（请求头 `authorization: Bearer <secret>` 或 `x-pet-assistant-token`）。 */
  readonly inboundSecret: string;
  /** 出站地址（POST 一个 JSON）。 */
  readonly outboundUrl: string;
  /** 允许说话的发送者（空 + 非 allowAll = 全拒）。 */
  readonly allowedSenders: readonly string[];
  /** 显式放开白名单（危险）。 */
  readonly allowAll: boolean;
}

/** 构造参数。 */
export interface WebhookChannelOptions extends WebhookConfig {
  /** 通道 id（测试里换一个以免撞名）。 */
  readonly id?: string;
  /** 展示名。 */
  readonly label?: string;
  /** 注入 fetch（测试用）。 */
  readonly fetchImpl?: typeof fetch;
  /** 注入时钟（测试用）。 */
  readonly now?: () => number;
  /** 日志出口。 */
  readonly log?: { warn(message: string): void };
}

/** 通道本体。 */
export interface WebhookBridgeChannel {
  readonly channel: WebhookChannel;
  /** 还在等短码的审批短码（排障与测试用）。 */
  pending(): string[];
}

/** 从请求头里取共享密钥（两种写法都认，便于对接方少改一行）。 */
function secretFromHeaders(headers: Readonly<Record<string, string | undefined>>): string {
  const authorization = headers.authorization ?? headers.Authorization ?? '';
  const bearer = /^Bearer\s+(.+)$/i.exec(authorization.trim());
  if (bearer !== null) return (bearer[1] ?? '').trim();
  return (headers['x-pet-assistant-token'] ?? '').trim();
}

/** 常量时间比较（长度不同直接否）。 */
function secretEquals(got: string, expected: string): boolean {
  if (got.length !== expected.length) return false;
  let diff = 0;
  for (let index = 0; index < got.length; index++) diff |= got.charCodeAt(index) ^ expected.charCodeAt(index);
  return diff === 0;
}

/** 安全取字符串字段。 */
function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/**
 * 造一个通用 webhook 通道。
 *
 * @param options - 配置、注入的 fetch/时钟与日志。
 * @returns 通道实现与待确认短码查询。
 */
export function createWebhookChannel(options: WebhookChannelOptions): WebhookBridgeChannel {
  const id = options.id ?? WEBHOOK_CHANNEL_ID;
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const warn = options.log?.warn ?? (() => undefined);
  const senders = new Set(options.allowedSenders);

  let seq = 0;
  const waiting = new Map<string, (verdict: ChannelVerdict) => void>();
  const status: { lastEventAt: number; lastError: string } = { lastEventAt: 0, lastError: '' };

  /** 往对接方 POST 一条消息。 */
  const post = async (body: Record<string, unknown>): Promise<void> => {
    const response = await fetchImpl(options.outboundUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + options.inboundSecret },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error('出站失败：HTTP ' + String(response.status));
  };

  const channel: WebhookChannel = {
    id,
    label: options.label ?? '通用 webhook（自建中转）',
    capabilities: { approvals: true },
    async send(draft: OutboundDraft): Promise<OutboundMessage> {
      try {
        await post({ conversationId: draft.conversationId, kind: draft.kind, text: draft.text });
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
        await post({
          conversationId: prompt.conversationId,
          kind: 'approval',
          text: approvalPromptText(card, APPROVAL_TTL_SECONDS),
        });
      } catch (error) {
        status.lastError = error instanceof Error ? error.message : String(error);
        warn('[pet-xiaobai] webhook 审批卡片投递失败：' + status.lastError);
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
      void post({ kind: 'notice', text: '这张确认卡已由本机界面处理（' + verdict + '），不用回了。' }).catch(
        () => undefined,
      );
    },
    async handleWebhook(
      payload: unknown,
      headers: Readonly<Record<string, string | undefined>>,
    ): Promise<WebhookOutcome> {
      const got = secretFromHeaders(headers);
      if (got === '' || !secretEquals(got, options.inboundSecret)) {
        status.lastError = '入站密钥不对';
        return { kind: 'rejected', status: 401, message: '入站密钥不对' };
      }
      const body =
        payload !== null && typeof payload === 'object' && !Array.isArray(payload)
          ? (payload as Record<string, unknown>)
          : {};
      const text = asString(body.text).trim();
      const senderId = asString(body.senderId).trim();
      const conversationId = asString(body.conversationId).trim();
      if (conversationId === '' || senderId === '' || text === '') {
        return { kind: 'rejected', status: 400, message: 'conversationId / senderId / text 都是必填' };
      }
      status.lastEventAt = now();
      if (!options.allowAll && !senders.has(senderId)) {
        status.lastError = '发送者不在白名单：' + senderId;
        warn('[pet-xiaobai] webhook 消息被白名单拒绝：sender=' + senderId);
        return { kind: 'rejected', status: 403, message: '这个发送者不在白名单里' };
      }
      const command = parseApprovalCommand(text);
      if (command !== undefined) {
        const settle = waiting.get(command.code);
        if (settle !== undefined) {
          settle(command.verdict);
          void post({ conversationId, kind: 'notice', text: approvalReceiptText(command.verdict, command.code) }).catch(
            () => undefined,
          );
          return { kind: 'ignored', reason: '审批命令已处理' };
        }
      }
      const messages: InboundMessage[] = [{ channelId: id, conversationId, senderId, text }];
      return { kind: 'accepted', messages };
    },
    describe(): Record<string, string | number | boolean> {
      return {
        kind: 'webhook',
        webhook: true,
        allowAll: options.allowAll,
        allowedSenders: senders.size,
        pendingApprovals: waiting.size,
        lastEventAt: status.lastEventAt,
        ...(status.lastError === '' ? {} : { lastError: status.lastError }),
      };
    },
  };

  return { channel, pending: () => [...waiting.keys()] };
}
