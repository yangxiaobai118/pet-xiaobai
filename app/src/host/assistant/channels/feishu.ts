/**
 * 飞书通道：**事件订阅**收消息、**自定义机器人 webhook** 发消息。
 *
 * 文本与审批只需要 Verification Token + 自定义机器人 webhook，不需要申请「机器人能读整个租户」的权限；
 * 用户发来的图片则另需可选的 App ID / App Secret：用它们换 tenant_access_token 后代为下载，
 * 再交给桥接层落盘。没有这两项时文本照常，图片只回提示。
 * 代价是机器人绑定**一个群**：出站只会回到那个群，`conversationId` 只用于会话映射。
 *
 * 三条硬约定（改代码前先读）：
 * 1. **默认拒绝**：`allowedSenders` / `allowedChats` 都空且没显式 `allowAll` 时，**任何消息都不收**——
 *    这是个能让桌宠动文件、调模型的远程入口，宁可开箱不说话，也不要开箱谁都能指挥；
 * 2. **先鉴权再解析**：Verification Token 用常量时间比较；配了 Encrypt Key 就先解密再验；验不过一律 401/403，
 *    绝不把内容带进解析；
 * 3. **只送正文与工具名**：出站没有参数正文、没有工具返回（见 ASSISTANT-P0 不变量 4）。
 *
 * 不做交互卡片（要应用回调，留 P2）：审批用文本 + 短码命令，见
 * `./approval-commands.ts`。决策见 `docs/audit/ASSISTANT-P1.md`。
 * @module pet-xiaobai/src/host/assistant/channels/feishu
 */
import { createDecipheriv, createHash, createHmac, timingSafeEqual } from 'node:crypto';

import {
  approvalCode,
  approvalPromptText,
  approvalReceiptText,
  approvalTtlSecondsOf,
  approvalWaitingText,
  parseApprovalCommand,
  resolveApprovalCommand,
} from './approval-commands.ts';
import type {
  ApprovalCardVerdict,
  ApprovalPrompt,
  ChannelVerdict,
  InboundImage,
  InboundMessage,
  OutboundDraft,
  OutboundMessage,
  WebhookChannel,
  WebhookOutcome,
} from '../channel.ts';
import type { PetImageMediaType } from '../../image-attachment.ts';

/** 通道 id：进会话映射、审计与路由段，字符集与工具引用一样收紧。 */
export const FEISHU_CHANNEL_ID = 'feishu';

/** 记多少条最近处理过的 `event_id`（飞书在超时后会重投同一条事件）。 */
const SEEN_LIMIT = 200;

/** 单张图片下载上限（沿用 Telegram 的 20 MiB 口径）。 */
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/** 能交给桥接层的图片媒体类型。 */
const IMAGE_MEDIA_TYPES: readonly PetImageMediaType[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

/** 配置（来自环境变量或 `assistant-channels.json`，见 `./plan.ts`；密钥不落盘到日志 / 视图）。 */
export interface FeishuConfig {
  /** 事件订阅的 Verification Token（必填）。 */
  readonly verificationToken: string;
  /** 事件加密的 Encrypt Key（可选；配了就要解密）。 */
  readonly encryptKey?: string;
  /** 自定义机器人 webhook（出站）。 */
  readonly botWebhook: string;
  /** 自定义机器人「签名校验」的密钥（可选）。 */
  readonly signSecret?: string;
  /** 应用 App ID（可选；仅用于下载用户消息图片，需与 appSecret 同时配置）。 */
  readonly appId?: string;
  /** 应用 App Secret（可选；仅用于换 tenant_access_token，需与 appId 同时配置）。 */
  readonly appSecret?: string;
  /** 允许说话的发送者 `open_id`（空 + 非 allowAll = 全拒）。 */
  readonly allowedSenders: readonly string[];
  /** 允许说话的会话 `chat_id`（空 = 不限制会话，仍受 allowedSenders 约束）。 */
  readonly allowedChats: readonly string[];
  /** 显式放开白名单（**危险**：任何能对机器人说话的人都能指挥桌宠）。 */
  readonly allowAll: boolean;
}

/** 构造参数。 */
export interface FeishuChannelOptions extends FeishuConfig {
  /** 通道 id（测试里换一个以免撞名）。 */
  readonly id?: string;
  /** 展示名。 */
  readonly label?: string;
  /** 注入 fetch（测试用）。 */
  readonly fetchImpl?: typeof fetch;
  /** 注入时钟（测试用）。 */
  readonly now?: () => number;
  /** 飞书开放平台基址（自测用；缺省 `https://open.feishu.cn`）。 */
  readonly apiBase?: string;
  /** 日志出口。 */
  readonly log?: { warn(message: string): void };
}

/** 通道本体：只要 `channel`（注册表要的形状）。 */
export interface FeishuChannel {
  readonly channel: WebhookChannel;
  /** 还在等短码的审批短码（排障与测试用）。 */
  pending(): string[];
}

/**
 * 常量时间比较两个字符串。
 *
 * 长度不同直接判否（长度本身不是秘密）：`timingSafeEqual` 要求等长缓冲区。
 *
 * @param got - 收到的那一份。
 * @param expected - 期望的那一份。
 * @returns 是否相等。
 */
function secretEquals(got: string, expected: string): boolean {
  const a = Buffer.from(got, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * 按飞书的口径解密事件体：`AES-256-CBC`，密钥 = `SHA256(encrypt_key)`，前 16 字节是 IV。
 *
 * @param encrypt - 事件体里的 `encrypt` 字段（base64）。
 * @param encryptKey - 飞书后台的 Encrypt Key。
 * @returns 明文 JSON 串；解密失败返回 undefined（钥匙不对）。
 */
export function decryptFeishu(encrypt: string, encryptKey: string): string | undefined {
  let raw: Buffer;
  try {
    raw = Buffer.from(encrypt, 'base64');
  } catch {
    return undefined;
  }
  if (raw.length <= 16) return undefined;
  const key = createHash('sha256').update(encryptKey, 'utf8').digest();
  const iv = raw.subarray(0, 16);
  const data = raw.subarray(16);
  try {
    const decipher = createDecipheriv('aes-256-cbc', key, iv);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return undefined;
  }
}

/**
 * 飞书自定义机器人的签名：`Base64(HMAC-SHA256(key = "<timestamp>\n<secret>", data = ""))`。
 *
 * @param timestamp - 秒级时间戳字符串。
 * @param secret - 机器人「签名校验」的密钥。
 * @returns base64 签名。
 */
export function feishuSign(timestamp: string, secret: string): string {
  return createHmac('sha256', timestamp + '\n' + secret)
    .update('')
    .digest('base64');
}

/** 一条消息事件解析后的形状（内部用）。 */
interface ParsedMessage {
  readonly eventId: string;
  readonly messageId: string;
  readonly chatId: string;
  readonly senderId: string;
  readonly senderType: string;
  readonly messageType: string;
  readonly text: string;
  /** 图片消息的 `image_key`（从 `content` JSON 取；非图片为空）。 */
  readonly imageKey: string;
}

/** 把 `event.message.content` 解析成对象（飞书把它塞成 JSON 字符串）。 */
function contentOf(content: string): Record<string, unknown> {
  try {
    return asRecord(JSON.parse(content));
  } catch {
    return {};
  }
}

/** 群聊正文里的 `@_user_1` 占位符：模型不该看到它。 */
function stripMentions(text: string): string {
  return text.replace(/@_user_\d+/g, '').trim();
}

/** 从一个对象里安全取子对象。 */
function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** 从对象里取字符串字段。 */
function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** 把响应头里的 MIME 归一化成桥接层认的四种图片类型。 */
function imageMediaTypeOf(value: unknown): PetImageMediaType | undefined {
  if (typeof value !== 'string') return undefined;
  const mime = value.split(';')[0]?.trim().toLowerCase() ?? '';
  const normalized = mime === 'image/jpg' ? 'image/jpeg' : mime;
  return IMAGE_MEDIA_TYPES.includes(normalized as PetImageMediaType) ? (normalized as PetImageMediaType) : undefined;
}

/**
 * 解析飞书 2.0 事件体的消息部分；不是消息事件返回 undefined。
 *
 * @param payload - 已解密、已验签的请求体。
 * @returns 解析结果（正文可能为空串，交给上层判长度）。
 */
function parseMessageEvent(payload: Record<string, unknown>): ParsedMessage | undefined {
  const header = asRecord(payload.header);
  if (asString(header.event_type) !== 'im.message.receive_v1') return undefined;
  const event = asRecord(payload.event);
  const message = asRecord(event.message);
  const sender = asRecord(event.sender);
  const senderId = asRecord(sender.sender_id);
  const messageType = asString(message.message_type);
  const content = contentOf(asString(message.content));
  return {
    eventId: asString(header.event_id),
    messageId: asString(message.message_id),
    chatId: asString(message.chat_id),
    senderId: asString(senderId.open_id) || asString(senderId.union_id) || asString(senderId.user_id),
    senderType: asString(sender.sender_type),
    messageType,
    text: messageType === 'text' ? stripMentions(asString(content.text)) : '',
    imageKey: messageType === 'image' ? asString(content.image_key) : '',
  };
}

/**
 * 造一个飞书通道。
 *
 * @param options - 配置、注入的 fetch/时钟与日志。
 * @returns 通道实现（注册表要的形状）与待确认短码查询。
 */
export function createFeishuChannel(options: FeishuChannelOptions): FeishuChannel {
  const id = options.id ?? FEISHU_CHANNEL_ID;
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const warn = options.log?.warn ?? (() => undefined);
  const senders = new Set(options.allowedSenders);
  const chats = new Set(options.allowedChats);
  const apiBase = (options.apiBase ?? 'https://open.feishu.cn').replace(/\/+$/, '');
  const hasImageCredentials =
    options.appId !== undefined && options.appId !== '' && options.appSecret !== undefined && options.appSecret !== '';
  /** tenant_access_token 的缓存；null / 过期就重新换。 */
  let tenantCache: { value: string; expiresAt: number } | undefined;
  let tenantPending: Promise<string> | undefined;

  /** 取 tenant_access_token：缓存到过期前 60 秒，并合并并发请求。 */
  async function tenantToken(): Promise<string> {
    if (tenantCache !== undefined && tenantCache.expiresAt > now()) return tenantCache.value;
    if (tenantPending !== undefined) return tenantPending;
    tenantPending = (async () => {
      const response = await fetchImpl(apiBase + '/open-apis/auth/v3/tenant_access_token/internal', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ app_id: options.appId ?? '', app_secret: options.appSecret ?? '' }),
      });
      const payload = (await response.json().catch(() => null)) as {
        code?: unknown;
        msg?: unknown;
        tenant_access_token?: unknown;
        expire?: unknown;
      } | null;
      if (!response.ok) throw new Error('飞书 tenant token 获取失败：HTTP ' + String(response.status));
      const code = payload === null || payload.code === undefined ? 0 : Number(payload.code);
      if (
        payload === null ||
        code !== 0 ||
        typeof payload.tenant_access_token !== 'string' ||
        payload.tenant_access_token === ''
      ) {
        const why =
          payload !== null && typeof payload.msg === 'string' ? payload.msg : 'HTTP ' + String(response.status);
        throw new Error('飞书 tenant token 获取失败：' + why);
      }
      const expire = Number(payload.expire);
      const ttl = Number.isFinite(expire) && expire > 0 ? expire : 7200;
      // 留 60 秒余量；expire 很短时不缓存，免得刚拿到就过期。
      tenantCache = {
        value: payload.tenant_access_token,
        expiresAt: now() + Math.max(0, ttl - 60) * 1000,
      };
      return tenantCache.value;
    })();
    try {
      return await tenantPending;
    } finally {
      tenantPending = undefined;
    }
  }

  /** 下载一条用户消息里的图片；错误只带原因，不带 token 或完整地址。 */
  async function downloadImage(messageId: string, imageKey: string): Promise<InboundImage> {
    const token = await tenantToken();
    const url =
      apiBase +
      '/open-apis/im/v1/messages/' +
      encodeURIComponent(messageId) +
      '/resources/' +
      encodeURIComponent(imageKey) +
      '?type=image';
    const response = await fetchImpl(url, { headers: { Authorization: 'Bearer ' + token } });
    if (!response.ok) throw new Error('图片下载失败：HTTP ' + String(response.status));
    const mediaType = imageMediaTypeOf(response.headers?.get('content-type'));
    if (mediaType === undefined) throw new Error('图片格式不支持');
    const length = Number(response.headers?.get('content-length') ?? '');
    if (Number.isFinite(length) && length > MAX_IMAGE_BYTES) throw new Error('图片过大');
    const data = new Uint8Array(await response.arrayBuffer());
    if (data.byteLength === 0) throw new Error('图片为空');
    if (data.byteLength > MAX_IMAGE_BYTES) throw new Error('图片过大');
    return { mediaType, data };
  }

  let seq = 0;
  /** 还在等短码的审批：短码 → 所属会话 / 工具 / 解阻塞器。 */
  const waiting = new Map<
    string,
    { readonly conversationId: string; readonly tool: string; readonly settle: (verdict: ChannelVerdict) => void }
  >();
  /** 最近处理过的 `event_id`（飞书会重投）。 */
  const seen = new Set<string>();
  const status: { lastEventAt: number; lastError: string } = { lastEventAt: 0, lastError: '' };

  /** 发一条文本到自定义机器人。 */
  const postText = async (text: string): Promise<void> => {
    const body: Record<string, unknown> = { msg_type: 'text', content: { text } };
    if (options.signSecret !== undefined && options.signSecret !== '') {
      // 秒级时间戳：签名与时间戳一起进请求体，飞书按同一份口径校验。
      const timestamp = String(Math.floor(now() / 1000));
      body.timestamp = timestamp;
      body.sign = feishuSign(timestamp, options.signSecret);
    }
    const response = await fetchImpl(options.botWebhook, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error('飞书机器人连接失败：HTTP ' + String(response.status));
    const receipt = (await response.json().catch(() => null)) as { code?: unknown; msg?: unknown } | null;
    // 自定义机器人在 HTTP 200 里用 code 表示失败（密钥错、频率超限、关键词不匹配）。
    const code = receipt === null || receipt.code === undefined ? 0 : Number(receipt.code);
    if (code !== 0) {
      throw new Error('飞书机器人拒收：' + String(receipt?.msg ?? code));
    }
  };

  /** 会话 / 发送者是否放行。 */
  const allowed = (chatId: string, senderId: string): boolean => {
    if (options.allowAll) return true;
    if (chats.size > 0 && !chats.has(chatId)) return false;
    return senders.has(senderId);
  };

  /** 验 token（先解密再验；两种事件体的 token 位置不同）。 */
  const verify = (payload: Record<string, unknown>): { ok: true } | { ok: false; status: number; message: string } => {
    const token = asString(payload.token) || asString(asRecord(payload.header).token);
    if (token === '') return { ok: false, status: 401, message: '缺少 verification token' };
    if (!secretEquals(token, options.verificationToken)) {
      return { ok: false, status: 403, message: 'verification token 不匹配' };
    }
    return { ok: true };
  };

  /** 解密（配了 Encrypt Key 才有）。 */
  const unwrap = (
    payload: unknown,
  ): { ok: true; body: Record<string, unknown> } | { ok: false; status: number; message: string } => {
    const record = asRecord(payload);
    const encrypt = asString(record.encrypt);
    if (encrypt === '') return { ok: true, body: record };
    if (options.encryptKey === undefined || options.encryptKey === '') {
      return { ok: false, status: 400, message: '事件是加密的，但没配 Encrypt Key' };
    }
    const plain = decryptFeishu(encrypt, options.encryptKey);
    if (plain === undefined) return { ok: false, status: 400, message: '事件解密失败（Encrypt Key 不对？）' };
    let parsed: unknown;
    try {
      parsed = JSON.parse(plain);
    } catch {
      return { ok: false, status: 400, message: '解密后的内容不是 JSON' };
    }
    return { ok: true, body: asRecord(parsed) };
  };

  const channel: WebhookChannel = {
    id,
    label: options.label ?? '飞书（事件订阅 + 自定义机器人）',
    capabilities: { approvals: true },
    async send(draft: OutboundDraft): Promise<OutboundMessage> {
      try {
        await postText(draft.text);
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
        await postText(approvalPromptText(card, approvalTtlSecondsOf(card, now())));
      } catch (error) {
        // 卡片没发出去就没人能批准：如实收尾，别让这一轮干等 30 秒。
        status.lastError = error instanceof Error ? error.message : String(error);
        warn('[pet-xiaobai] 飞书审批卡片投递失败：' + status.lastError);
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
        waiting.set(code, { conversationId: prompt.conversationId, tool: card.tool, settle });
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    },
    settleApproval(cardId: string, verdict: Exclude<ApprovalCardVerdict, 'pending'>): void {
      const code = approvalCode(cardId);
      const entry = waiting.get(code);
      if (entry === undefined) return;
      // 网关已有结论：把等待解成 aborted（不要再回写一次），并告诉用户这张卡作废了。
      entry.settle('aborted');
      void postText('这张确认卡已由本机界面处理（' + verdict + '），不用回了。').catch(() => undefined);
    },
    async handleWebhook(
      payload: unknown,
      headers: Readonly<Record<string, string | undefined>>,
    ): Promise<WebhookOutcome> {
      void headers; // 飞书的事件订阅把凭证放在请求体里，不在头里（保留参数是为了契约统一）
      const unwrapped = unwrap(payload);
      if (!unwrapped.ok) {
        status.lastError = unwrapped.message;
        return { kind: 'rejected', status: unwrapped.status, message: unwrapped.message };
      }
      const body = unwrapped.body;
      // 首次配置订阅地址时飞书会发一次挑战：验过 token 之后原样回传（这是唯一的非事件请求）。
      const challenge = asString(body.challenge);
      if (asString(body.type) === 'url_verification' || challenge !== '') {
        const checked = verify(body);
        if (!checked.ok) {
          status.lastError = checked.message;
          return { kind: 'rejected', status: checked.status, message: checked.message };
        }
        return { kind: 'challenge', body: { challenge } };
      }
      const checked = verify(body);
      if (!checked.ok) {
        status.lastError = checked.message;
        return { kind: 'rejected', status: checked.status, message: checked.message };
      }
      const parsed = parseMessageEvent(body);
      if (parsed === undefined) return { kind: 'ignored', reason: '不是消息事件' };
      status.lastEventAt = now();
      // 机器人自己发的消息不收：否则「回复→被当成新消息→再回复」会自激。
      if (parsed.senderType !== '' && parsed.senderType !== 'user') return { kind: 'ignored', reason: '不是真人发的' };
      if (!allowed(parsed.chatId, parsed.senderId)) {
        status.lastError = '发送者或会话不在白名单：' + parsed.senderId;
        warn('[pet-xiaobai] 飞书消息被白名单拒绝：chat=' + parsed.chatId + ' sender=' + parsed.senderId);
        return { kind: 'rejected', status: 403, message: '这个会话或发送者不在白名单里' };
      }
      // 去重放在鉴权与白名单**之后**：被拒的事件不该占用 event_id，
      // 否则同一 id 的合法事件（或紧随其后的审批命令）会被误判成重复投递而吞掉。
      // 也放在消息类型判断之前：图片下载失败也只回一次提示，重投不会重复请求。
      if (parsed.eventId !== '') {
        if (seen.has(parsed.eventId)) return { kind: 'ignored', reason: '重复投递' };
        seen.add(parsed.eventId);
        if (seen.size > SEEN_LIMIT) {
          const oldest = seen.values().next();
          if (!oldest.done) seen.delete(oldest.value);
        }
      }
      const pending = [...waiting.entries()].map(([code, one]) => ({
        code,
        conversationId: one.conversationId,
        tool: one.tool,
      }));
      const mine = pending.filter((one) => one.conversationId === parsed.chatId);

      if (parsed.messageType === 'image') {
        // 图片同样不能排在待确认的那一轮后面：先提醒去裁决，不发起下载。
        if (mine.length > 0) {
          void postText(approvalWaitingText(mine)).catch(() => undefined);
          return { kind: 'ignored', reason: '审批等待中' };
        }
        // 没有 App ID / App Secret 就仍按旧口径提示；文本与审批不受影响。
        if (!hasImageCredentials) {
          void postText(
            '暂不支持图片消息（飞书通道还没配收图凭证），先在设置 → 助理 → 飞书里填 App ID 和 App Secret，再发一次。',
          ).catch(() => undefined);
          return { kind: 'ignored', reason: '飞书图片凭证未配置' };
        }
        if (parsed.messageId === '' || parsed.imageKey === '') {
          status.lastError = '飞书图片消息缺少 message_id 或 image_key';
          void postText('图片没收下来（缺少消息信息），再发一次试试。').catch(() => undefined);
          return { kind: 'ignored', reason: '图片消息缺少字段' };
        }
        try {
          const image = await downloadImage(parsed.messageId, parsed.imageKey);
          status.lastError = '';
          return {
            kind: 'accepted',
            messages: [
              {
                channelId: id,
                conversationId: parsed.chatId,
                senderId: parsed.senderId,
                text: '',
                image,
              },
            ],
          };
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          status.lastError = '飞书图片失败：' + detail;
          warn('[pet-xiaobai] 飞书图片处理失败：' + status.lastError);
          void postText('图片没收下来（可能太大或格式不支持），再发一次试试。').catch(() => undefined);
          return { kind: 'ignored', reason: '图片下载失败' };
        }
      }
      if (parsed.messageType !== 'text') {
        // 文件、表情、合并转发…照旧忽略；图片已单独支持。
        return { kind: 'ignored', reason: '只处理文本与图片消息（' + parsed.messageType + '）' };
      }
      const text = parsed.text.trim();
      if (text === '') return { kind: 'ignored', reason: '空消息' };
      const command = parseApprovalCommand(text);
      if (command !== undefined) {
        const action = resolveApprovalCommand(command, pending, parsed.chatId);
        if (action.kind === 'hit') {
          const entry = waiting.get(action.code);
          if (entry !== undefined) {
            entry.settle(command.verdict);
            void postText(approvalReceiptText(command.verdict, command.code)).catch(() => undefined);
            return { kind: 'ignored', reason: '审批命令已处理' };
          }
        }
        if (action.kind === 'reply') {
          // 多条待确认 / 短码已失效：回一句可照做的提示，不把它当普通聊天交给模型
          // （否则「批准」会被模型当成新指令，又发起一次工具调用）。
          void postText(action.text).catch(() => undefined);
          return { kind: 'ignored', reason: '审批提示已回复' };
        }
      }
      // 还有待确认时先拦住普通消息：否则它会排在等待审批的那一轮后面，超时后再被当成新指令。
      if (mine.length > 0) {
        void postText(approvalWaitingText(mine)).catch(() => undefined);
        return { kind: 'ignored', reason: '审批等待中' };
      }
      const messages: InboundMessage[] = [
        { channelId: id, conversationId: parsed.chatId, senderId: parsed.senderId, text },
      ];
      return { kind: 'accepted', messages };
    },
    describe(): Record<string, string | number | boolean> {
      return {
        kind: 'feishu',
        webhook: true,
        allowAll: options.allowAll,
        allowedSenders: senders.size,
        allowedChats: chats.size,
        pendingApprovals: waiting.size,
        lastEventAt: status.lastEventAt,
        ...(status.lastError === '' ? {} : { lastError: status.lastError }),
      };
    },
  };

  return { channel, pending: () => [...waiting.keys()] };
}
