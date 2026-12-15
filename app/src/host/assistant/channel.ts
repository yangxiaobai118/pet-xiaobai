/**
 * 助理的通道适配器契约：远程对话的「那一端」只关心三件事——入站怎么进来、出站怎么发、
 * 审批卡片怎么问与怎么答。具体是哪家 IM 由实现决定，上层不认识任何一家的协议。
 * 不碰网络、不读配置、不判「谁能说话」；出站失败也不在这里重试（上层只记日志）。
 * 决策与不变量见 docs/audit/ASSISTANT-P0.md。
 * @module pet-xiaobai/src/host/assistant/channel
 */
import type { RiskLevel, ToolRef } from '../agent/contracts.ts';
import type { PetImageMediaType } from '../image-attachment.ts';

/** 通道 id（`loopback` / `feishu` / …）。进会话映射与审计，字符集与工具引用一样收紧。 */
export type ChannelId = string;

/** 入站附带的一张图片：通道只负责把字节取到，落盘（附件引用）归桥接层。 */
export interface InboundImage {
  readonly mediaType: PetImageMediaType;
  readonly data: Uint8Array;
}

/** 一条从通道送进来的消息。 */
export interface InboundMessage {
  /** 该消息来自哪个通道实现。 */
  readonly channelId: ChannelId;
  /** 会话（单聊 = 对方 id，群聊 = 群 id）：会话映射的键之一。 */
  readonly conversationId: string;
  /** 发送者（区分群里的不同人；鉴权/白名单在 P1 落地）。 */
  readonly senderId: string;
  /** 正文；图片消息没有 caption 时可以是空串（有 `image` / `images` 就不算空消息）。 */
  readonly text: string;
  /** 附带单张图片（当前由 Telegram 单张照片 / 图片文件填）；缺省 = 纯文本。 */
  readonly image?: InboundImage;
  /**
   * 附带多张图片（Telegram 相册按 media_group 合并；通用 webhook 与 `/assistant/inbound` 的
   * `images` 也填这里）；与 `image` 二选一，同时存在时以 `images` 为准。
   */
  readonly images?: readonly InboundImage[];
}

/**
 * 入站被接受的结论。
 *
 * `busy`（成功入队但排在后面）不是错误：同一条会话里上一轮还没跑完，这一条在队列里等——
 * 通道据此可以提示「处理中」，而不是让用户以为消息丢了。队列**满**了才是失败（见下）。
 */
export type InboundResult =
  | { readonly ok: true; readonly sessionId: string; readonly state: 'queued' | 'busy' }
  | {
      readonly ok: false;
      readonly reason: 'unknown-channel' | 'empty-text' | 'text-too-long' | 'busy' | 'image-failed';
      readonly message: string;
    };

/** 入站处理函数：由桥接层提供，通道在 `start` 时挂上。 */
export type InboundHandler = (message: InboundMessage) => Promise<InboundResult>;

/** 审批卡片在通道侧的终态。 */
export type ApprovalCardVerdict = 'pending' | 'approved' | 'denied' | 'timeout' | 'cancelled';

/** 审批卡片：通道要展示的最小信息（参数摘要已脱敏、已截断，见 approval-gate 的 summarizeArgs）。 */
export interface ApprovalCard {
  /** 网关的请求 id：回应时用它配对。 */
  readonly id: string;
  /** 风险等级。 */
  readonly riskLevel: RiskLevel;
  /** 风险等级的中文标签。 */
  readonly riskLabel: string;
  /** 工具引用。 */
  readonly tool: ToolRef;
  /** 参数摘要（已脱敏）。 */
  readonly argsSummary: string;
  /** 给用户看的理由。 */
  readonly reason: string;
  /** 到期时刻（epoch ms）：到点网关自己判 timeout。 */
  readonly expiresAt: number;
  /** 当前裁决（卡片可能是「已由本机界面答过」的终态）。 */
  readonly verdict: ApprovalCardVerdict;
}

/** 出站消息的种类。 */
export type OutboundKind =
  /** 助理的正文回复。 */
  | 'reply'
  /** 过程提示（工具调用、排队、被拒之类）：不是模型说的话。 */
  | 'notice'
  /** 本轮失败：通道应当以醒目的方式展示。 */
  | 'error'
  /** 一张待人工确认的卡片。 */
  | 'approval';

/** 待发的一条出站消息。 */
export interface OutboundDraft {
  /** 发到哪条会话。 */
  readonly conversationId: string;
  /** 种类。 */
  readonly kind: OutboundKind;
  /** 正文（`approval` 时是给人看的一行摘要）。 */
  readonly text: string;
  /** `kind === 'approval'` 时必有。 */
  readonly approval?: ApprovalCard;
}

/** 已投递的一条出站消息（通道补上序号与时刻）。 */
export interface OutboundMessage extends OutboundDraft {
  /** 通道内单调递增，从 1 开始。 */
  readonly seq: number;
  /** 投递时刻（epoch ms）。 */
  readonly at: number;
}

/** 投一张审批卡片要用的全部信息。 */
export interface ApprovalPrompt {
  /** 卡片本体（参数摘要已脱敏）。 */
  readonly card: ApprovalCard;
  /** 发到哪条会话（卡片必须落在发起这一轮的那条会话里）。 */
  readonly conversationId: string;
  /** 网关侧已出结果时中止（实现应立刻收尾并返回 `aborted`）。 */
  readonly signal?: AbortSignal;
}

/**
 * 一次「等通道作答」的结论。
 *
 * - `unsupported`：这个通道不给用户按按钮，别等它（调用方应把确认留在本机界面）；
 * - `aborted`：网关那边已经有结论了（本机界面抢先答、超时、这一轮被取消），通道侧不必再等。
 */
export type ChannelVerdict = 'approved' | 'denied' | 'unsupported' | 'aborted';

/** 通道能力声明。没有的能力不要假装有：上层据此决定降级方式。 */
export interface ChannelCapabilities {
  /** 能展示审批卡片并把裁决送回来（回环通道与飞书卡片都是 true）。 */
  readonly approvals: boolean;
}

/**
 * 一个通道实现。
 *
 * 生命周期：注册进 {@link ChannelRegistry} → 桥接层调 `start` 挂入站 → 出站用 `send`。
 * 真实 IM（长连接/webhook）在 `start` 里建立自己的收消息通道；回环通道由 HTTP 路由注入。
 */
export interface AssistantChannel {
  /** 通道 id。 */
  readonly id: ChannelId;
  /** 展示名（日志与 `GET /assistant/channels`）。 */
  readonly label: string;
  /** 能力声明。 */
  readonly capabilities: ChannelCapabilities;
  /**
   * 投递一条出站消息。
   *
   * 失败由实现自己处理（记日志/重试）；抛错等于「这条没发出去」，上层只记日志不重放。
   *
   * @param draft - 待发内容。
   * @returns 带序号的已投递消息（回环通道把它留在出站队列里供自测读取）。
   */
  send(draft: OutboundDraft): Promise<OutboundMessage>;
  /**
   * 把一张审批卡片投给用户并等裁决。
   *
   * 只有 `capabilities.approvals === true` 的实现才会被调到。
   *
   * @param prompt - 卡片、发到哪条会话、以及「网关已出结果」的中止信号。
   * @returns 通道裁决。
   */
  awaitApproval(prompt: ApprovalPrompt): Promise<ChannelVerdict>;
  /**
   * 网关已经出结果了（本机界面抢先答 / 超时 / 取消）：把卡片改成终态，别让用户对着废卡点。
   *
   * @param id - 请求 id。
   * @param verdict - 终态。
   */
  settleApproval?(id: string, verdict: Exclude<ApprovalCardVerdict, 'pending'>): void;
  /**
   * 挂入站处理；返回注销函数。
   *
   * 不支持入站的通道（只播报）可以不实现——那样它收不到消息，也就不会有对话。
   *
   * @param handler - 桥接层的入站处理函数。
   */
  start?(handler: InboundHandler): () => void;
  /**
   * 由通道侧回应一张卡片（回环通道用它模拟「IM 用户点了按钮」）。
   *
   * 真实 IM 走自己的回调，不需要实现这个方法。
   *
   * @param id - 请求 id。
   * @param verdict - 只接受 approved / denied。
   * @returns 是否命中了一张仍在等待的卡片。
   */
  respondApproval?(id: string, verdict: 'approved' | 'denied'): boolean;
  /**
   * 通道自己的状态（面板展示用；可选）。
   *
   * 只回**不含密钥**的字段：白名单条数、最近一次事件时刻、最近错误。
   */
  describe?(): Record<string, string | number | boolean>;
}

/**
 * 一次 webhook 入站的处理结论（真实 IM 的入站是「IM 打过来」，不是长连接）。
 *
 * - `challenge`：飞书订阅地址校验，把挑战原样回给 IM；
 * - `accepted`：已解析出消息，交给上层走 `inject`（会话映射、排队都在桥接层）；
 * - `ignored`：不是对话消息（非文本、重复投递、审批命令已就地消化）——**不是错误**；
 * - `rejected`：鉴权/白名单没过，带真实状态码回给 IM。
 */
export type WebhookOutcome =
  | { readonly kind: 'challenge'; readonly body: unknown }
  | { readonly kind: 'accepted'; readonly messages: readonly InboundMessage[] }
  | { readonly kind: 'ignored'; readonly reason: string }
  | { readonly kind: 'rejected'; readonly status: number; readonly message: string };

/**
 * 支持 webhook 入站的通道。
 *
 * 与 `start` 的区别：`start` 是「通道主动去拉/长连接」，这里是「IM 把事件推给我们」——
 * 路由收到请求后交给它，鉴权与解析都在通道内部完成（上层不认识任何 IM 的报文）。
 */
export interface WebhookChannel extends AssistantChannel {
  /**
   * 处理一条来自 IM 的 webhook 请求。
   *
   * @param payload - 已解析的 JSON 请求体（不是 JSON 时由路由提前拒绝）。
   * @param headers - 请求头（小写键）；通道按自己的规矩取签名/鉴权字段。
   * @returns 处理结论。
   */
  handleWebhook(payload: unknown, headers: Readonly<Record<string, string | undefined>>): Promise<WebhookOutcome>;
}

/**
 * 判断一个通道是不是 webhook 入站。
 *
 * @param channel - 通道实现。
 * @returns 是则返回真，并把类型收窄成 {@link WebhookChannel}。
 */
export function isWebhookChannel(channel: AssistantChannel): channel is WebhookChannel {
  return typeof (channel as Partial<WebhookChannel>).handleWebhook === 'function';
}

/** 通道注册表。 */
export interface ChannelRegistry {
  /**
   * 注册一个通道。
   *
   * @param channel - 通道实现。
   * @returns 注销函数。
   * @throws 通道 id 重复时抛出（晚到的同 id 通道不许覆盖先到的：会让在途会话认错端）。
   */
  register(channel: AssistantChannel): () => void;
  /** 按 id 取通道；没有返回 undefined。 */
  get(id: ChannelId): AssistantChannel | undefined;
  /** 全部通道（注册顺序）。 */
  list(): AssistantChannel[];
}

/**
 * 造一个通道注册表。
 *
 * @returns 可注册、可按 id 取、可枚举的注册表。
 */
export function createChannelRegistry(): ChannelRegistry {
  const channels = new Map<ChannelId, AssistantChannel>();
  return {
    register(channel: AssistantChannel): () => void {
      if (channels.has(channel.id)) throw new Error('通道 id 重复：' + channel.id);
      channels.set(channel.id, channel);
      return () => {
        if (channels.get(channel.id) === channel) channels.delete(channel.id);
      };
    },
    get(id: ChannelId): AssistantChannel | undefined {
      return channels.get(id);
    },
    list(): AssistantChannel[] {
      return [...channels.values()];
    },
  };
}
