/**
 * 助理桥接：把一条 IM 消息折成「一轮真对话」，再把结果送回那条会话。
 * 这一层只做装配与编排——通道收发、会话身份、执行核（`chatWithPet`：run/工具/审批/审计/记忆）、
 * 审批转发各归各的文件。三条硬约定：来源恒为 `channel`（不可信）、同一条会话串行、
 * 工具参数与返回不进 IM。决策与不变量见 docs/audit/ASSISTANT-P0.md。
 * @module pet-xiaobai/src/host/assistant/bridge
 */
import { CHAT_MESSAGE_LIMIT } from '../../shared/chat/length.ts';
import type { ChatStreamHooks } from '../chat.ts';
import type { Origin } from '../agent/contracts.ts';
import type { ApprovalForwarder } from './approvals.ts';
import type {
  AssistantChannel,
  ChannelRegistry,
  InboundImage,
  InboundMessage,
  InboundResult,
  OutboundKind,
} from './channel.ts';
import type { PetImageRef } from '../image-attachment.ts';
import type { AssistantSession, AssistantSessionStore } from './sessions.ts';

/**
 * 通道消息的来源档。
 *
 * 单列一档而不是复用 `user-pasted`：审计里要能一眼看出「这次操作是远程发起的」——
 * 它决定的是审批为什么被触发，说成「粘贴」就把因果抹掉了。
 */
export const ASSISTANT_ORIGIN: Origin = 'channel';

/** 生成侧结果（与 `chat-memory` 的 `chatWithPet` 结构兼容）。 */
export type AssistantChatOutcome =
  | { readonly ok: true; readonly text: string }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly message?: string;
      readonly code?: string;
    };

/**
 * 执行核入口：与 `/chat` 同一条 `chatWithPet`。
 *
 * `image` 是第一张（旧入口），`images` 是整批附件引用（多图；与 `/chat` 的多图入口同形）。
 */
export type AssistantChatWithPet = (
  petId: string,
  text: string,
  image: PetImageRef | undefined,
  origin: Origin,
  hooks?: ChatStreamHooks,
  images?: readonly PetImageRef[],
) => Promise<AssistantChatOutcome>;

/** 桥接层的依赖。 */
export interface AssistantBridgeDeps {
  /** 通道注册表。 */
  readonly channels: ChannelRegistry;
  /** 会话映射。 */
  readonly sessions: AssistantSessionStore;
  /** 审批转发层。 */
  readonly forwarder: ApprovalForwarder;
  /** 执行核：`chatWithPet`。 */
  readonly chatWithPet: AssistantChatWithPet;
  /** 这一轮由哪只宠物回答（缺省：当前活跃宠物）。 */
  readonly resolvePetId: () => string;
  /**
   * 把入站图片（通道取到的原始字节）落盘成附件引用。
   *
   * 缺省 = 当前装配不支持图片：带图消息会明确回一句，而不是静默当成纯文字。
   */
  readonly saveImage?: (image: InboundImage) => Promise<PetImageRef>;
  /** 日志出口。 */
  readonly log: { info(message: string): void; warn(message: string): void };
  /** 单条消息的字符上限（与 `/chat` 同一个 2000）。 */
  readonly maxTextLength?: number;
  /** 同一条会话最多排几轮（含在跑的那一轮）。 */
  readonly maxQueue?: number;
}

/** 桥接层。 */
export interface AssistantBridge {
  /**
   * 给所有支持入站的通道挂上入站处理（幂等：已经挂过的不再挂，否则一条消息会被处理两次）。
   *
   * 装配层在创建后调一次；晚注册的通道（P1 的凭证到位后）再调一次即可。
   *
   * @returns 注销函数（把挂上的入站处理全部摘掉）。
   */
  start(): () => void;
  /** 处理一条入站消息。 */
  handleInbound(message: InboundMessage): Promise<InboundResult>;
  /**
   * 通道侧回应一张审批卡片。
   *
   * @param cardId - 卡片 id。
   * @param verdict - 只接受 approved / denied。
   * @returns 是否命中一张已发出、仍在等的卡片。
   */
  respondApproval(cardId: string, verdict: 'approved' | 'denied'): boolean;
  /** 各会话当前的排队深度（排障用；不在表里 = 没在跑）。 */
  inflight(): { sessionId: string; depth: number }[];
}

/** 同一条会话最多排几轮（含在跑的那一轮）。 */
export const DEFAULT_MAX_QUEUE = 3;

/**
 * 把执行核的失败折成一句能照做的话。
 *
 * 分类以 M2 的失败码为准（`llm-failure.ts` 的 13 个码），不再把一切糊成「生成失败」。
 *
 * @param outcome - 执行核的失败结果。
 * @returns 给 IM 用户看的文案。
 */
export function failureText(outcome: Extract<AssistantChatOutcome, { ok: false }>): string {
  const code = outcome.code ?? '';
  if (code === 'not-configured') return '还没有配置模型服务商，先在设置页填上密钥';
  if (code === 'auth') return '模型密钥无效或已过期，去设置页更新一下';
  if (code === 'quota') return '模型额度用完了';
  if (code === 'rate-limit' || code === 'busy') return '模型服务正在限流，过一会儿再发一次';
  if (code === 'timeout') return '这一轮超时了，稍后再发一次';
  if (code === 'aborted') return '这一轮已经取消';
  if (code === 'network') return '连不上模型服务，检查一下网络或地址';
  if (outcome.reason === 'unknown-pet') return '没有这只桌宠，先在设置里选一只';
  if (outcome.reason === 'provider-missing') return '还没有可用的模型服务商';
  return '这一轮失败了' + (outcome.message === undefined || outcome.message === '' ? '' : '：' + outcome.message);
}

/**
 * 造一个助理桥接。
 *
 * @param deps - 通道、会话、转发层、执行核与策略参数。
 * @returns 桥接层（构造时即给通道挂上入站处理）。
 */
export function createAssistantBridge(deps: AssistantBridgeDeps): AssistantBridge {
  const maxTextLength = deps.maxTextLength ?? CHAT_MESSAGE_LIMIT;
  const maxQueue = Math.max(1, deps.maxQueue ?? DEFAULT_MAX_QUEUE);
  /** sessionId → 排队深度（在跑的那一轮也算 1）。 */
  const depths = new Map<string, number>();
  /** sessionId → 队尾（串行执行；队列空了就删掉这条）。 */
  const chains = new Map<string, Promise<void>>();
  /** 已经挂过入站处理的通道 → 注销函数（`start` 幂等的依据）。 */
  const wired = new Map<AssistantChannel, () => void>();

  /**
   * 投一条出站消息。
   *
   * 出站失败只记日志：通道侧丢一条不该让这一轮失败（对话本身已经发生并写进记忆了）。
   */
  const deliver = async (
    channel: AssistantChannel,
    conversationId: string,
    kind: OutboundKind,
    text: string,
  ): Promise<void> => {
    try {
      await channel.send({ conversationId, kind, text });
    } catch (error) {
      deps.log.warn(
        '[pet-xiaobai] 助理出站失败 channel=' +
          channel.id +
          '：' +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  };

  /** 跑一轮：执行核 → 回帖；审批卡片由转发层在这一轮里自己送出去。 */
  const runTurn = async (
    session: AssistantSession,
    channel: AssistantChannel,
    text: string,
    images: readonly PetImageRef[],
  ): Promise<void> => {
    const conversationId = session.conversationId;
    let untrack: (() => void) | undefined;
    const hooks: ChatStreamHooks = {
      onRun: (run) => {
        // 先登记再跑：工具循环里的审批请求要靠 runId 认领，晚一步就认不到。
        deps.sessions.markRun(session.sessionId, run.runId);
        untrack = deps.forwarder.track({
          runId: run.runId,
          sessionId: session.sessionId,
          channelId: channel.id,
          conversationId,
        });
      },
      // 不接 onDelta：IM 侧不做逐字流（P1 用卡片更新再说），正文以执行核的最终结果为准。
      onTool: (event) => {
        // 只报工具名：参数与结果都可能是用户内容，IM 不是它们的出口。
        if (event.type === 'tool-call') void deliver(channel, conversationId, 'notice', '正在用工具：' + event.tool);
      },
    };
    try {
      const result = await deps.chatWithPet(
        session.petId,
        text,
        images[0],
        ASSISTANT_ORIGIN,
        hooks,
        images.length === 0 ? undefined : images,
      );
      if (result.ok) {
        const reply = result.text.trim();
        if (reply === '') await deliver(channel, conversationId, 'notice', '（这一轮只有动作，没有正文）');
        else await deliver(channel, conversationId, 'reply', reply);
        deps.sessions.recordTurn(session.sessionId, 'done');
        return;
      }
      const aborted = result.code === 'aborted';
      await deliver(channel, conversationId, 'error', failureText(result));
      deps.sessions.recordTurn(session.sessionId, aborted ? 'aborted' : 'failed');
      deps.log.warn(
        '[pet-xiaobai] 助理一轮失败 session=' +
          session.sessionId +
          ' reason=' +
          result.reason +
          (result.code === undefined ? '' : ' code=' + result.code),
      );
    } catch (error) {
      // 走到这里是真异常（写盘/读配置抛）：接住，否则整条会话队列会卡死。
      const message = error instanceof Error ? error.message : String(error);
      await deliver(channel, conversationId, 'error', '这一轮出错了：' + message);
      deps.sessions.recordTurn(session.sessionId, 'failed');
      deps.log.warn('[pet-xiaobai] 助理一轮异常 session=' + session.sessionId + '：' + message);
    } finally {
      untrack?.();
    }
  };

  /** 排队：同一条会话串行，队列长度有上限。 */
  const enqueue = (
    session: AssistantSession,
    channel: AssistantChannel,
    text: string,
    images: readonly PetImageRef[],
  ): void => {
    const depth = depths.get(session.sessionId) ?? 0;
    depths.set(session.sessionId, depth + 1);
    const prev = chains.get(session.sessionId) ?? Promise.resolve();
    const next = prev.then(
      () => runTurn(session, channel, text, images),
      // 上一轮无论成败都不能卡住队尾：串行是「不许并行」，不是「一次失败以后就别说话」。
      () => runTurn(session, channel, text, images),
    );
    const settled: Promise<void> = next.then(
      () => undefined,
      () => undefined,
    );
    chains.set(session.sessionId, settled);
    void settled.then(() => {
      const left = (depths.get(session.sessionId) ?? 1) - 1;
      if (left <= 0) depths.delete(session.sessionId);
      else depths.set(session.sessionId, left);
      if (chains.get(session.sessionId) === settled) chains.delete(session.sessionId);
    });
  };

  const bridge: AssistantBridge = {
    start(): () => void {
      for (const channel of deps.channels.list()) {
        if (channel.start === undefined || wired.has(channel)) continue;
        wired.set(
          channel,
          channel.start((message) => bridge.handleInbound(message)),
        );
      }
      return () => {
        for (const dispose of wired.values()) dispose();
        wired.clear();
      };
    },
    async handleInbound(message: InboundMessage): Promise<InboundResult> {
      const channel = deps.channels.get(message.channelId);
      if (channel === undefined) {
        return { ok: false, reason: 'unknown-channel', message: '没有这个通道：' + message.channelId };
      }
      const text = message.text.trim();
      const incomingImages = message.images ?? (message.image === undefined ? [] : [message.image]);
      if (text === '' && incomingImages.length === 0) return { ok: false, reason: 'empty-text', message: '消息是空的' };
      if (text.length > maxTextLength) {
        const notice = '消息过长（限 ' + String(maxTextLength) + ' 字）';
        await deliver(channel, message.conversationId, 'error', notice);
        return { ok: false, reason: 'text-too-long', message: notice };
      }
      const session = deps.sessions.resolve({
        channelId: message.channelId,
        conversationId: message.conversationId,
        senderId: message.senderId,
        petId: deps.resolvePetId(),
      });
      const queued = depths.get(session.sessionId) ?? 0;
      if (queued >= maxQueue) {
        const notice = '上一条还在处理，等它说完再发';
        await deliver(channel, message.conversationId, 'notice', notice);
        return { ok: false, reason: 'busy', message: notice };
      }
      const refs: PetImageRef[] = [];
      if (incomingImages.length > 0) {
        if (deps.saveImage === undefined) {
          return { ok: false, reason: 'image-failed', message: '当前模式不支持图片' };
        }
        try {
          for (const image of incomingImages) refs.push(await deps.saveImage(image));
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          deps.log.warn('[pet-xiaobai] 助理图片落盘失败：' + detail);
          return {
            ok: false,
            reason: 'image-failed',
            message: '图片没处理成功（可能太大或格式不支持），再发一次试试。',
          };
        }
      }
      enqueue(session, channel, text, refs);
      return { ok: true, sessionId: session.sessionId, state: queued === 0 ? 'queued' : 'busy' };
    },
    respondApproval(cardId: string, verdict: 'approved' | 'denied'): boolean {
      return deps.forwarder.respond(cardId, verdict);
    },
    inflight(): { sessionId: string; depth: number }[] {
      return [...depths.entries()].map(([sessionId, depth]) => ({ sessionId, depth }));
    },
  };

  return bridge;
}
