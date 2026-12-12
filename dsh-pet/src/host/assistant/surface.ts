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
import { createChannelRegistry, type ChannelRegistry, type InboundMessage, type InboundResult } from './channel.ts';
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
}

/** 助理的对外门面（路由层只认这个形状）。 */
export interface AssistantSurface {
  /** 已注册通道。 */
  readonly channels: ChannelRegistry;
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
  });
  const stopInbound = bridge.start();

  return {
    channels,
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
      unregister();
      loopback.clear();
    },
  };
}
