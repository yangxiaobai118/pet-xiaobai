/**
 * 助理的装配：通道注册表、会话映射、审批转发、桥接各造一次，并给通道挂上入站处理。
 * 路由层只认识 {@link AssistantSurface}，P1 加 IM 时只在这里多注册一个通道。
 * 决策与不变量见 docs/audit/ASSISTANT-P0.md。
 * @module pet-xiaobai/src/host/assistant/surface
 */
import { join } from 'node:path';

import { createApprovalForwarder, type ApprovalForwarder } from './approvals.ts';
import {
  createAssistantBridge,
  type AssistantBridge,
  type AssistantChatWithPet,
  type AssistantBridgeDeps,
} from './bridge.ts';
import {
  createChannelRegistry,
  isWebhookChannel,
  type AssistantChannel,
  type ChannelRegistry,
  type InboundMessage,
  type InboundResult,
  type WebhookOutcome,
} from './channel.ts';
import type { PendingChannel } from './channels/plan.ts';
import { createLoopbackChannel, LOOPBACK_CHANNEL_ID, type LoopbackChannel } from './loopback.ts';
import { createAssistantSessions, type AssistantSessionStore } from './sessions.ts';
import type { ApprovalListener } from '../agent/approval-gate.ts';

/** 会话映射的落盘文件名（在用户数据根下）。 */
export const ASSISTANT_SESSIONS_FILE = 'assistant-sessions.json';

/** 装配所需的门面：网关、执行核、宠物解析与日志。 */
export interface AssistantSurfaceDeps {
  /** 用户数据根（会话映射落盘在这儿）。 */
  readonly userRoot: string;
  /** 人工确认网关（订阅请求、回写裁决）。 */
  readonly approvals: {
    subscribe(listener: ApprovalListener): () => void;
    respond(id: string, verdict: 'approved' | 'denied'): boolean;
  };
  /** 执行核：`/chat` 那条 `chatWithPet`。 */
  readonly chatWithPet: AssistantChatWithPet;
  /** 这一轮由哪只宠物回答。 */
  readonly resolvePetId: () => string;
  /** 日志出口。 */
  readonly log: { info(message: string): void; warn(message: string): void };
  /** 覆盖桥接层的排队与长度上限（测试用）。 */
  readonly limits?: Pick<AssistantBridgeDeps, 'maxQueue' | 'maxTextLength'>;
  /** 入站图片落盘（Telegram 照片等）；缺省 = 当前装配不支持图片。 */
  readonly saveImage?: AssistantBridgeDeps['saveImage'];
  /**
   * P1 的真 IM 通道（飞书 / 通用 webhook）：装配层按环境变量造好再交进来。
   *
   * 由这里注册（而不是让调用方自己 `channels.register`）：入站处理要挂在注册之后，
   * 且注销要跟着表面一起做，否则热重载会留下「上一个实例还在收消息」的幽灵通道。
   */
  readonly extraChannels?: readonly AssistantChannel[];
  /** 没起起来的通道（缺凭证/缺白名单）：面板据此说明原因，不假装可用。 */
  readonly pendingChannels?: readonly PendingChannel[];
}

/** 助理的对外门面（路由层只认这个形状）。 */
export interface AssistantSurface {
  /** 已注册通道。 */
  readonly channels: ChannelRegistry;
  /** 没起起来的通道（缺项说明）。 */
  pending(): readonly PendingChannel[];
  /**
   * 用一份新的装配结论换掉真 IM 通道（面板保存 / 重读密钥文件后调用）。
   *
   * 先注销上一批真 IM 通道再注册新的：注销会让 `webhook` 路由立刻返回 404，
   * 所以「保存 → 重建」之间不会留下还能收消息的幽灵通道。回环通道不受影响。
   *
   * @param plan - `planChannels(env, 文件)` 的结论。
   */
  applyChannels(plan: {
    readonly channels: readonly AssistantChannel[];
    readonly pending: readonly PendingChannel[];
  }): void;
  /**
   * 处理一条来自 IM 的 webhook 请求。
   *
   * 鉴权与解析在通道内部完成；这里只把解析出来的消息送进与本机入站**同一个入口**
   * （会话映射、排队、串行、审批转发都在上层）。
   *
   * @param channelId - 路径里的通道 id。
   * @param payload - 已解析的 JSON 请求体。
   * @param headers - 请求头（小写键）。
   * @returns 通道给的处理结论（路由据此决定状态码与响应体）。
   */
  webhook(
    channelId: string,
    payload: unknown,
    headers: Readonly<Record<string, string | undefined>>,
  ): Promise<WebhookOutcome>;
  /** 回环通道（P0 的本机传输：出站读取与「用户点了按钮」）。 */
  readonly loopback: LoopbackChannel;
  /** 会话映射。 */
  readonly sessions: AssistantSessionStore;
  /** 审批转发层。 */
  readonly forwarder: ApprovalForwarder;
  /** 桥接层。 */
  readonly bridge: AssistantBridge;
  /**
   * 本机注入一条入站消息（P0 的「IM 传输口」）。
   *
   * 回环通道走它自己的 `inject`（与 P1 的 webhook 同一个入口）；没有本机入站口的通道
   * （P1 里由 IM 长连接自己收）直接交给桥接层。
   *
   * @param message - 入站消息。
   * @returns 入站结论（排队 / 校验失败）。
   */
  inject(message: InboundMessage): Promise<InboundResult>;
  /** 拆掉：注销审批订阅、摘掉入站处理、清空回环队列（卸载与测试用）。 */
  dispose(): void;
}

/**
 * 造一套助理。
 *
 * @param deps - 用户数据根、网关、执行核、宠物解析与日志。
 * @returns 门面（构造时已经把入站处理挂到通道上）。
 */
export function createAssistantSurface(deps: AssistantSurfaceDeps): AssistantSurface {
  const channels = createChannelRegistry();
  const loopback = createLoopbackChannel();
  const unregister = channels.register(loopback.channel);
  const sessions = createAssistantSessions({
    file: join(deps.userRoot, ASSISTANT_SESSIONS_FILE),
    log: deps.log,
  });
  const forwarder = createApprovalForwarder({ approvals: deps.approvals, channels, log: deps.log });
  const bridge = createAssistantBridge({
    channels,
    sessions,
    forwarder,
    chatWithPet: deps.chatWithPet,
    resolvePetId: deps.resolvePetId,
    log: deps.log,
    ...(deps.limits ?? {}),
    ...(deps.saveImage === undefined ? {} : { saveImage: deps.saveImage }),
  });
  // 真 IM 通道先注册再 start：`start` 只给「主动拉」的通道挂钩子（webhook 由路由推进来）。
  // 热重载（面板保存通道配置）时整批换掉：先注销旧的，再注册新的。
  let extraUnregisters: Array<() => void> = [];
  let pending: readonly PendingChannel[] = deps.pendingChannels ?? [];
  let stopInbound: () => void = () => undefined;
  const applyChannels = (plan: {
    readonly channels: readonly AssistantChannel[];
    readonly pending: readonly PendingChannel[];
  }): void => {
    for (const off of extraUnregisters) off();
    extraUnregisters = plan.channels.map((channel) => channels.register(channel));
    pending = plan.pending;
    stopInbound();
    stopInbound = bridge.start();
  };
  applyChannels({
    channels: deps.extraChannels ?? [],
    pending: deps.pendingChannels ?? [],
  });

  return {
    channels,
    pending(): readonly PendingChannel[] {
      return pending;
    },
    applyChannels,
    async webhook(
      channelId: string,
      payload: unknown,
      headers: Readonly<Record<string, string | undefined>>,
    ): Promise<WebhookOutcome> {
      const channel = channels.get(channelId);
      if (channel === undefined) {
        return { kind: 'rejected', status: 404, message: '没有这个通道：' + channelId };
      }
      if (!isWebhookChannel(channel)) {
        return { kind: 'rejected', status: 400, message: '这个通道没有 webhook 入站：' + channelId };
      }
      const outcome = await channel.handleWebhook(payload, headers);
      if (outcome.kind !== 'accepted') return outcome;
      // 入站与 `/assistant/inbound` 走同一个入口：不在这里另跑一套排队。
      for (const message of outcome.messages) await this.inject(message);
      return outcome;
    },
    loopback,
    sessions,
    forwarder,
    bridge,
    async inject(message: InboundMessage): Promise<InboundResult> {
      const channel = channels.get(message.channelId);
      if (channel === undefined) {
        return { ok: false, reason: 'unknown-channel', message: '没有这个通道：' + message.channelId };
      }
      if (channel.id === LOOPBACK_CHANNEL_ID) return loopback.inject(message);
      return bridge.handleInbound(message);
    },
    dispose(): void {
      stopInbound();
      forwarder.dispose();
      for (const off of extraUnregisters) off();
      unregister();
      loopback.clear();
    },
  };
}
