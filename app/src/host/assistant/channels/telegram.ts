/**
 * Telegram 通道：原生 Bot API 长轮询（`getUpdates`）+ `sendMessage`。
 *
 * 为什么用长轮询而不是 webhook：桌面应用只监听本机回环，没有公网 HTTPS 地址；`getUpdates`
 * 是 Telegram 官方给这种场景的接口——**只要一个 bot token**，不需要在 Telegram 后台配任何地址。
 * 以后要换 webhook，只需在 `start` 里换一种收消息方式，出站与审批都不用动。
 *
 * 与飞书 / 通用 webhook 同一套硬约定（见 `docs/audit/ASSISTANT-P1.md`）：
 * **默认拒绝**（白名单为空且没显式放开 = 一条都不收）、先鉴权再解析、
 * 审批卡片带 inline keyboard 的「批准 / 拒绝」按钮（文本短码命令仍保留兜底）、
 * 出站失败只记日志不重试。入站推送走 `start(handler)`，与「长连接型」通道的契约一致。
 * @module pet-xiaobai/src/host/assistant/channels/telegram
 */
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
  AssistantChannel,
  ChannelCapabilities,
  ChannelVerdict,
  InboundHandler,
  InboundImage,
  InboundMessage,
  OutboundDraft,
  OutboundMessage,
} from '../channel.ts';
import type { PetImageMediaType } from '../../image-attachment.ts';

/** 通道 id（进会话映射与会话键）。 */
export const TELEGRAM_CHANNEL_ID = 'telegram';

/** Telegram 单条消息上限 4096，留点余量。 */
const MAX_TEXT = 4000;

/** Telegram Bot API getFile 的下载上限（20 MiB）；再大只能走本地 Bot API 服务。 */
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/** 相册（同 media_group_id）合并等待：Telegram 把一条相册拆成多条 message 更新。 */
const MEDIA_GROUP_WAIT_MS = 600;

/** 接受的图片媒体类型（与 host/image-attachment 的 PetImageMediaType 一致）。 */
const IMAGE_MEDIA_TYPES: readonly PetImageMediaType[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

/** 判断 Telegram 声明的 MIME 是否在白名单里。 */
function imageMediaTypeOf(value: unknown): PetImageMediaType | undefined {
  return typeof value === 'string' && IMAGE_MEDIA_TYPES.includes(value as PetImageMediaType)
    ? (value as PetImageMediaType)
    : undefined;
}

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
interface TelegramFileRef {
  readonly file_id?: string;
  readonly file_size?: number;
}

interface TelegramPhoto extends TelegramFileRef {
  readonly width?: number;
  readonly height?: number;
}

interface TelegramDocument extends TelegramFileRef {
  readonly mime_type?: string;
  readonly file_name?: string;
}

/** Telegram 用户（消息与按钮回调共用）。 */
interface TelegramUser {
  readonly id?: number;
  readonly is_bot?: boolean;
}

interface TelegramMessage {
  readonly message_id?: number;
  readonly from?: TelegramUser;
  readonly chat?: {
    readonly id?: number;
    /** private / group / supergroup / channel：面板要能说出「这条是私聊还是群」。 */
    readonly type?: string;
    readonly title?: string;
  };
  readonly text?: string;
  /** 图片消息的说明文字（照片/文件没有 text，只有 caption）。 */
  readonly caption?: string;
  /** 照片尺寸列表（Telegram 一般是按从小到大排）；取最后一张最大的。 */
  readonly photo?: readonly TelegramPhoto[];
  /** 以文件方式发来的图片（mime_type 是 image/* 才处理）。 */
  readonly document?: TelegramDocument;
  /** 相册标识：同一组的多条照片消息共用一个 id。 */
  readonly media_group_id?: string;
}

/** 一个 inline keyboard 按钮的回调（`getUpdates` 里与 message 并列的一种 update）。 */
interface TelegramCallbackQuery {
  readonly id?: string;
  readonly from?: TelegramUser;
  /** 按钮所在的那条消息（带 chat / message_id，用于校验会话与清按钮）。 */
  readonly message?: TelegramMessage;
  /** 我们在按钮上写的回调数据：`approve:<短码>` / `deny:<短码>`。 */
  readonly data?: string;
}

interface TelegramUpdate {
  readonly update_id?: number;
  readonly message?: TelegramMessage;
  readonly callback_query?: TelegramCallbackQuery;
}

/** 一条正在等相册收齐的临时记录。 */
interface PendingMediaGroup {
  readonly conversationId: string;
  readonly senderId: string;
  readonly chatType: string;
  readonly handler: InboundHandler;
  readonly images: InboundImage[];
  readonly captions: string[];
  timer: ReturnType<typeof setTimeout> | undefined;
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
  /** 还在等短码的审批：短码 → 所属会话 / 工具 / 解阻塞器。 */
  const waiting = new Map<
    string,
    {
      readonly conversationId: string;
      readonly tool: string;
      /** 审批卡片的消息 id（清按钮用；拿不到就不清）。 */
      readonly messageId?: number;
      readonly settle: (verdict: ChannelVerdict) => void;
    }
  >();
  /** 每个会话最近一条「正在用工具：…」消息：连续进度编辑同一条，避免刷屏。 */
  const statusMessages = new Map<string, { readonly messageId: number; readonly text: string }>();
  /** 正在收齐的相册：key = conversationId:media_group_id。 */
  const mediaGroups = new Map<string, PendingMediaGroup>();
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

  /** 发一条文本（超长自动分条）；返回最后一条的 message_id（拿不到返回 undefined）。 */
  async function postText(chatId: string, text: string): Promise<number | undefined> {
    const parts: string[] = [];
    let rest = text;
    while (rest.length > MAX_TEXT) {
      parts.push(rest.slice(0, MAX_TEXT));
      rest = rest.slice(MAX_TEXT);
    }
    if (rest !== '' || parts.length === 0) parts.push(rest);
    let lastId: number | undefined;
    for (const part of parts) {
      const result = await call('sendMessage', { chat_id: chatId, text: part, disable_web_page_preview: true });
      const messageId = (result as { message_id?: unknown } | null)?.message_id;
      if (typeof messageId === 'number') lastId = messageId;
    }
    return lastId;
  }

  /** 拉一次更新。 */
  async function getUpdates(signal: AbortSignal): Promise<readonly TelegramUpdate[]> {
    const url =
      api('getUpdates') +
      '?timeout=' +
      String(pollTimeoutSec) +
      '&offset=' +
      String(offset) +
      '&allowed_updates=' +
      encodeURIComponent(JSON.stringify(['message', 'callback_query']));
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
    return Array.isArray(payload.result) ? (payload.result as TelegramUpdate[]) : [];
  }

  /**
   * 下载一张图片：`getFile` → `/file/bot<token>/<file_path>`。
   *
   * 错误文案不含 token 或完整地址；超过 20 MiB 直接拒绝。路径只接受 Telegram 返回的相对路径：
   * 拒绝绝对路径、`..`、反斜杠与查询串，避免把 token 拼到别的路径上。
   */
  async function downloadImage(fileId: string, mediaType: PetImageMediaType): Promise<InboundImage> {
    const result = await call('getFile', { file_id: fileId });
    const file = (result ?? {}) as { file_path?: unknown; file_size?: unknown };
    const filePath = typeof file.file_path === 'string' ? file.file_path : '';
    if (
      filePath === '' ||
      filePath.startsWith('/') ||
      filePath.includes('..') ||
      filePath.includes('\\') ||
      filePath.includes('?') ||
      filePath.includes('#')
    ) {
      throw new Error('Telegram 返回的文件路径不合法');
    }
    if (typeof file.file_size === 'number' && file.file_size > MAX_IMAGE_BYTES) throw new Error('图片过大');
    const url =
      apiBase +
      '/file/bot' +
      options.botToken +
      '/' +
      filePath
        .split('/')
        .map((one) => encodeURIComponent(one))
        .join('/');
    const response = await fetchImpl(url);
    if (!response.ok) throw new Error('图片下载失败');
    const length = Number(response.headers?.get('content-length') ?? '');
    if (Number.isFinite(length) && length > MAX_IMAGE_BYTES) throw new Error('图片过大');
    const data = new Uint8Array(await response.arrayBuffer());
    if (data.byteLength === 0) throw new Error('图片为空');
    if (data.byteLength > MAX_IMAGE_BYTES) throw new Error('图片过大');
    return { mediaType, data };
  }

  /**
   * 发送者 / 会话白名单（消息、图片与按钮回调共用）。
   *
   * 私聊不受「允许的会话」限制：私聊里只有你自己，发送者白名单已经管住「谁能指挥」；
   * 会话白名单的本意是「哪些群允许」。把它也套到私聊上，用户一填群 id 就以为「机器人坏了」
   * （实测反馈：填了群 id 之后私聊没反应）。显式 type=private 才豁免：数据里没有 type 时仍按白名单走。
   */
  function allowedPeer(senderId: string, conversationId: string, chatType: string): boolean {
    if (options.allowAll) return true;
    if (!senders.has(senderId)) {
      status.lastError =
        '发送者不在白名单：' + senderId + '（加进「允许的发送者」，或设 DSH_PET_TELEGRAM_ALLOW_ALL=1 放开）';
      status.lastReject = { kind: 'sender', id: senderId };
      warn('[pet-xiaobai] telegram 消息被白名单拒绝：sender=' + senderId);
      return false;
    }
    if (chats.size > 0 && chatType !== 'private' && !chats.has(conversationId)) {
      status.lastError =
        '会话不在白名单：' + conversationId + '（加进「允许的会话」，或留空 = 不限群；私聊不受这条限制）';
      status.lastReject = { kind: 'chat', id: conversationId };
      warn('[pet-xiaobai] telegram 消息被会话白名单拒绝：chat=' + conversationId);
      return false;
    }
    return true;
  }

  /** 发一张带 inline keyboard 的审批卡；返回 Telegram 的 message_id（拿不到返回 undefined）。 */
  async function postApprovalCard(chatId: string, text: string, code: string): Promise<number | undefined> {
    const result = await call('sendMessage', {
      chat_id: chatId,
      text,
      disable_web_page_preview: true,
      reply_markup: {
        inline_keyboard: [
          [
            { text: '批准', callback_data: 'approve:' + code },
            { text: '拒绝', callback_data: 'deny:' + code },
          ],
        ],
      },
    });
    const messageId = (result as { message_id?: unknown } | null)?.message_id;
    return typeof messageId === 'number' ? messageId : undefined;
  }

  /** 把审批卡上的按钮拿掉（卡片已删除/过期都吞掉；清理失败不影响裁决）。 */
  async function clearKeyboard(chatId: string, messageId: number | undefined): Promise<void> {
    if (messageId === undefined) return;
    try {
      await call('editMessageReplyMarkup', {
        chat_id: chatId,
        message_id: messageId,
        reply_markup: { inline_keyboard: [] },
      });
    } catch {
      /* 卡片已被删除或过期：按钮清理失败不影响已经完成的裁决 */
    }
  }

  /** 回应一次按钮回调（停止按钮转圈）；网络失败不影响裁决。 */
  async function answerCallback(callbackId: string, text: string): Promise<void> {
    if (callbackId === '') return;
    await call('answerCallbackQuery', { callback_query_id: callbackId, text }).catch(() => undefined);
  }

  /**
   * 按钮回调：点按钮等同于「批准 <短码>」/「拒绝 <短码>」，但同样要过白名单、同会话校验。
   *
   * 卡片可能已经超时/被本机界面处理：这时回「已失效」并把旧按钮拿掉，不改任何状态。
   */
  async function handleCallbackQuery(query: TelegramCallbackQuery): Promise<void> {
    const callbackId = typeof query.id === 'string' ? query.id : '';
    const from = query.from;
    const senderId = from !== undefined && from.id !== undefined ? String(from.id) : '';
    const message = query.message;
    const chat = message?.chat;
    const conversationId = chat !== undefined && chat.id !== undefined ? String(chat.id) : '';
    const chatType = typeof chat?.type === 'string' ? chat.type : '';
    const data = typeof query.data === 'string' ? query.data.trim().toLowerCase() : '';
    if (senderId === '' || conversationId === '') {
      await answerCallback(callbackId, '这个确认已失效');
      return;
    }
    status.lastEventAt = now();
    status.lastPeer = { senderId, chatId: conversationId, chatType, text: '[按钮]' };
    if (from?.is_bot === true) return;
    if (!allowedPeer(senderId, conversationId, chatType)) {
      await answerCallback(callbackId, '没有权限');
      return;
    }
    status.lastError = '';
    status.lastReject = null;
    // 短码在真实环境是请求 id 前 8 位十六进制；测试与异常 id 可能是别的字符，配对以 waiting 表为准。
    const match = /^(approve|deny):([0-9a-zA-Z]{4,32})$/.exec(data);
    if (match === null) {
      await answerCallback(callbackId, '这个按钮无效');
      return;
    }
    const verdict: 'approved' | 'denied' = match[1] === 'approve' ? 'approved' : 'denied';
    const code = match[2] ?? '';
    const entry = waiting.get(code);
    if (entry === undefined || entry.conversationId !== conversationId) {
      await answerCallback(callbackId, '这个确认已失效');
      await clearKeyboard(conversationId, message?.message_id);
      return;
    }
    entry.settle(verdict);
    await answerCallback(callbackId, verdict === 'approved' ? '已批准' : '已拒绝');
    // 点按钮不需要回显短码：回执与文本命令的「没带短码」同一形态。
    await postText(conversationId, approvalReceiptText(verdict)).catch(() => undefined);
  }

  /** 把一条已经过鉴权的入站消息交给桥接层；失败提示也在这里兜（单条与相册合并后共用）。 */
  async function dispatchInbound(handler: InboundHandler, inbound: InboundMessage): Promise<void> {
    try {
      const result = await handler(inbound);
      // 排队/过长之类的「没收下」要给用户一句，否则他以为消息丢了。
      if (!result.ok) await postText(inbound.conversationId, result.message).catch(() => undefined);
    } catch (error) {
      status.lastError = error instanceof Error ? error.message : String(error);
      warn('[pet-xiaobai] telegram 入站处理失败：' + status.lastError);
    }
  }

  /** 相册收齐后：合并成一条「多张图 + 合并 caption」交给执行核；有待确认时先提示用户。 */
  function flushMediaGroup(key: string): void {
    const group = mediaGroups.get(key);
    if (group === undefined) return;
    mediaGroups.delete(key);
    if (group.images.length === 0) return;
    const pending = [...waiting.entries()].map(([code, one]) => ({
      code,
      conversationId: one.conversationId,
      tool: one.tool,
    }));
    const mine = pending.filter((one) => one.conversationId === group.conversationId);
    if (mine.length > 0) {
      void postText(group.conversationId, approvalWaitingText(mine)).catch(() => undefined);
      return;
    }
    const captions = [...new Set(group.captions.filter((one) => one !== ''))];
    void dispatchInbound(group.handler, {
      channelId: id,
      conversationId: group.conversationId,
      senderId: group.senderId,
      text: captions.join('\n'),
      images: group.images,
    });
  }

  /** 一条更新进总线：白名单 → 审批命令 → 入站处理。 */
  async function handleMessage(message: TelegramMessage, handler: InboundHandler): Promise<void> {
    const from = message.from;
    const chat = message.chat;
    const senderId = from !== undefined && from.id !== undefined ? String(from.id) : '';
    const conversationId = chat !== undefined && chat.id !== undefined ? String(chat.id) : '';
    const chatType = typeof chat?.type === 'string' ? chat.type : '';
    const rawText = typeof message.text === 'string' ? message.text.trim() : '';
    const caption = typeof message.caption === 'string' ? message.caption.trim() : '';
    const photo =
      Array.isArray(message.photo) && message.photo.length > 0 ? message.photo[message.photo.length - 1] : undefined;
    const documentMediaType = imageMediaTypeOf(message.document?.mime_type);
    const documentImage =
      message.document !== undefined && documentMediaType !== undefined ? message.document : undefined;
    const imageRef = photo !== undefined ? photo : documentImage;
    const text = imageRef === undefined ? rawText : caption;
    if (senderId === '' || conversationId === '') return;
    if (imageRef === undefined && text === '') return;
    status.lastEventAt = now();
    status.lastPeer = {
      senderId,
      chatId: conversationId,
      chatType,
      text: (text === '' ? '[图片]' : text).slice(0, 80),
    };
    // 机器人自己发的消息不收：否则「收到 → 回一句」会自激。
    if (from?.is_bot === true) return;
    if (!allowedPeer(senderId, conversationId, chatType)) return;
    // 收下了就把上次的拒绝清掉：否则修好之后状态卡还一直挂着旧错误。
    status.lastError = '';
    status.lastReject = null;
    let image: InboundImage | undefined;
    if (imageRef !== undefined) {
      const fileId = typeof imageRef.file_id === 'string' ? imageRef.file_id : '';
      const mediaType: PetImageMediaType | undefined = photo !== undefined ? 'image/jpeg' : documentMediaType;
      if (fileId === '' || mediaType === undefined) {
        await postText(conversationId, '图片没收下来（缺少文件信息），再发一次试试。').catch(() => undefined);
        return;
      }
      try {
        image = await downloadImage(fileId, mediaType);
      } catch (error) {
        status.lastError = 'Telegram 图片失败：' + (error instanceof Error ? error.message : String(error));
        warn('[pet-xiaobai] telegram 图片处理失败：' + status.lastError);
        await postText(conversationId, '图片没收下来（可能太大或格式不支持），再发一次试试。').catch(() => undefined);
        return;
      }
    }
    // 相册：Telegram 把一张相册拆成多条照片消息（同 media_group_id），先攒一小会儿再当一轮处理。
    const mediaGroupId = typeof message.media_group_id === 'string' ? message.media_group_id.trim() : '';
    if (image !== undefined && mediaGroupId !== '') {
      const key = conversationId + ':' + mediaGroupId;
      let group = mediaGroups.get(key);
      if (group === undefined) {
        group = { conversationId, senderId, chatType, handler, images: [], captions: [], timer: undefined };
        mediaGroups.set(key, group);
      }
      group.images.push(image);
      if (caption !== '') group.captions.push(caption);
      if (group.timer !== undefined) clearTimeout(group.timer);
      group.timer = setTimeout(() => flushMediaGroup(key), MEDIA_GROUP_WAIT_MS);
      return;
    }
    const pending = [...waiting.entries()].map(([code, one]) => ({
      code,
      conversationId: one.conversationId,
      tool: one.tool,
    }));
    const mine = pending.filter((one) => one.conversationId === conversationId);
    // 带图的消息不起审批命令（caption 里恰好写「批准」也不当成审批）。
    if (image === undefined) {
      const command = parseApprovalCommand(text);
      if (command !== undefined) {
        const action = resolveApprovalCommand(command, pending, conversationId);
        if (action.kind === 'hit') {
          const entry = waiting.get(action.code);
          if (entry !== undefined) {
            entry.settle(command.verdict);
            void postText(conversationId, approvalReceiptText(command.verdict, command.code)).catch(() => undefined);
            return;
          }
        }
        if (action.kind === 'reply') {
          void postText(conversationId, action.text).catch(() => undefined);
          return;
        }
      }
    }
    // 还有待确认时，别让这条消息排在等待审批的那一轮后面：先提示用户去裁决，
    // 等确认完再发。否则超时后它会被当成新指令，模型重试工具又生成新卡片。
    if (mine.length > 0) {
      await postText(conversationId, approvalWaitingText(mine)).catch(() => undefined);
      return;
    }
    const inbound: InboundMessage = {
      channelId: id,
      conversationId,
      senderId,
      text,
      ...(image === undefined ? {} : { image }),
    };
    await dispatchInbound(handler, inbound);
  }

  /** 长轮询循环：失败退避重试；token 错（401/404）直接停，别刷 Telegram。 */
  async function pollLoop(handler: InboundHandler, signal: AbortSignal): Promise<void> {
    while (running) {
      try {
        const updates = await getUpdates(signal);
        for (const update of updates) {
          const updateId = Number(update.update_id) || 0;
          if (update.message !== undefined) await handleMessage(update.message, handler);
          if (update.callback_query !== undefined) await handleCallbackQuery(update.callback_query);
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
      // 「正在用工具」是过程状态：同一会话连续的工具调用编辑同一条消息，不再一条一条刷屏。
      // 其它种类（正文回复 / 错误 / 普通通知）到达时清掉引用，下一条工具进度重新开一条。
      const isToolProgress = draft.kind === 'notice' && draft.text.startsWith('正在用工具：');
      try {
        if (isToolProgress) {
          const existing = statusMessages.get(draft.conversationId);
          if (existing !== undefined) {
            if (existing.text === draft.text) {
              seq += 1;
              return { ...draft, seq, at: now() };
            }
            try {
              await call('editMessageText', {
                chat_id: draft.conversationId,
                message_id: existing.messageId,
                text: draft.text,
                disable_web_page_preview: true,
              });
              statusMessages.set(draft.conversationId, { messageId: existing.messageId, text: draft.text });
              seq += 1;
              return { ...draft, seq, at: now() };
            } catch {
              // 状态消息被删 / 太旧 / 被限流：退回发新的一条，不阻断工具链
              statusMessages.delete(draft.conversationId);
            }
          }
          const messageId = await postText(draft.conversationId, draft.text);
          if (messageId !== undefined) {
            statusMessages.set(draft.conversationId, { messageId, text: draft.text });
          }
        } else {
          statusMessages.delete(draft.conversationId);
          await postText(draft.conversationId, draft.text);
        }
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
      // 审批卡片是一条新消息；之后的新工具进度不要改到审批之前的旧状态条上。
      statusMessages.delete(prompt.conversationId);
      const code = approvalCode(card.id);
      let messageId: number | undefined;
      try {
        messageId = await postApprovalCard(
          prompt.conversationId,
          approvalPromptText(card, approvalTtlSecondsOf(card, now()), { buttons: true }),
          code,
        );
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
          // 无论是点按钮、文本回复、本机界面先答还是超时，都把卡片上的按钮拿掉。
          void clearKeyboard(prompt.conversationId, messageId);
        };
        const onAbort = (): void => settle('aborted');
        waiting.set(code, {
          conversationId: prompt.conversationId,
          tool: card.tool,
          ...(messageId === undefined ? {} : { messageId }),
          settle,
        });
        if (signal?.aborted === true) settle('aborted');
        else signal?.addEventListener('abort', onAbort, { once: true });
      });
    },
    settleApproval(cardId: string, verdict: Exclude<ApprovalCardVerdict, 'pending'>): void {
      const code = approvalCode(cardId);
      const entry = waiting.get(code);
      if (entry === undefined) return;
      entry.settle('aborted');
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
        for (const group of mediaGroups.values()) {
          if (group.timer !== undefined) clearTimeout(group.timer);
        }
        mediaGroups.clear();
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
