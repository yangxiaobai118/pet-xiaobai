/**
 * 回环通道：助理的「本机传输」——不接任何 IM，也能把整条链路跑起来自测。
 * 它照真通道的规矩办事：出站有单调序号与保留上限，审批卡片是活的（终态会回填），
 * 入站走通道自己的 `start` 回调（与 P1 的 webhook 同一个入口）。
 * 不负责会话映射、执行与裁决。决策与不变量见 docs/audit/ASSISTANT-P0.md。
 * @module pet-xiaobai/src/host/assistant/loopback
 */
import {
  type ApprovalCard,
  type ApprovalCardVerdict,
  type ApprovalPrompt,
  type AssistantChannel,
  type ChannelId,
  type ChannelVerdict,
  type InboundHandler,
  type InboundMessage,
  type InboundResult,
  type OutboundDraft,
  type OutboundMessage,
} from './channel.ts';

/** 回环通道的默认 id。 */
export const LOOPBACK_CHANNEL_ID = 'loopback';

/** 出站队列默认保留的条数（再多就丢最旧的：这是自测通道，不是归档）。 */
export const LOOPBACK_KEEP = 200;

/** 构造参数。 */
export interface LoopbackOptions {
  /** 通道 id（测试里换一个以免撞名）。 */
  readonly id?: ChannelId;
  /** 展示名。 */
  readonly label?: string;
  /** 保留最近多少条出站。 */
  readonly keep?: number;
  /** 注入时钟（测试用）。 */
  readonly now?: () => number;
}

/** 出站队列的读取结论：新消息 + 全部审批卡片的当前状态。 */
export interface LoopbackOutbox {
  /** `after` 之后的新消息（按序号升序）。 */
  readonly messages: OutboundMessage[];
  /** 审批卡片的当前状态（**每张都带最新 verdict**，已见过的卡片也会刷新）。 */
  readonly approvals: ApprovalCard[];
  /** 下次调用该传的 `after`（= 当前最大序号）。 */
  readonly next: number;
}

/** 回环通道本体（`channel` 之外的三个口子只给自测与 HTTP 面用）。 */
export interface LoopbackChannel {
  /** 交给注册表的通道实现。 */
  readonly channel: AssistantChannel;
  /** 「IM 送进来了一条消息」：把入站交给 `start` 挂上的处理函数。 */
  inject(message: InboundMessage): Promise<InboundResult>;
  /** 「用户点了批准/拒绝」：只解阻塞等待，卡片终态由网关结果回填。 */
  respondApproval(id: string, verdict: 'approved' | 'denied'): boolean;
  /** 读增量出站。 */
  outbox(after?: number): LoopbackOutbox;
  /** 还在等用户按按钮的卡片 id（排障用）。 */
  pending(): string[];
  /** 清空队列与等待者（卸载与测试用）。 */
  clear(): void;
}

/**
 * 造一个回环通道。
 *
 * @param options - id / 展示名 / 保留条数 / 时钟。
 * @returns 通道实现与三个自测口子。
 */
export function createLoopbackChannel(options: LoopbackOptions = {}): LoopbackChannel {
  const id = options.id ?? LOOPBACK_CHANNEL_ID;
  const keep = Math.max(1, options.keep ?? LOOPBACK_KEEP);
  const now = options.now ?? Date.now;

  /** 一条内部记录：`approval` 是可变对象（终态回填改的就是它）。 */
  interface Entry {
    readonly seq: number;
    readonly at: number;
    readonly conversationId: string;
    readonly kind: OutboundDraft['kind'];
    readonly text: string;
    readonly approval?: { -readonly [K in keyof ApprovalCard]: ApprovalCard[K] };
  }

  const outbox: Entry[] = [];
  let seq = 0;
  /** 正在等用户按按钮的卡片：id → 解阻塞器。 */
  const waiting = new Map<string, (verdict: ChannelVerdict) => void>();
  let handler: InboundHandler | undefined;

  /** 复制一条记录给外面（防止调用方改到内部状态）。 */
  const copy = (entry: Entry): OutboundMessage => ({
    seq: entry.seq,
    at: entry.at,
    conversationId: entry.conversationId,
    kind: entry.kind,
    text: entry.text,
    ...(entry.approval === undefined ? {} : { approval: { ...entry.approval } }),
  });

  /** 投递并追加序号；超保留上限时丢最旧的。 */
  const push = (draft: OutboundDraft): OutboundMessage => {
    seq += 1;
    const entry: Entry = {
      seq,
      at: now(),
      conversationId: draft.conversationId,
      kind: draft.kind,
      text: draft.text,
      ...(draft.approval === undefined ? {} : { approval: { ...draft.approval } }),
    };
    outbox.push(entry);
    while (outbox.length > keep) outbox.shift();
    return copy(entry);
  };

  /** 把某张卡片改成终态（卡片可能已经被保留上限挤掉：找不到就什么也不做）。 */
  const flipCard = (cardId: string, verdict: Exclude<ApprovalCardVerdict, 'pending'>): void => {
    for (const entry of outbox) {
      if (entry.approval !== undefined && entry.approval.id === cardId) entry.approval.verdict = verdict;
    }
  };

  const channel: AssistantChannel = {
    id,
    label: options.label ?? '回环通道（本机自测）',
    capabilities: { approvals: true },
    send(draft: OutboundDraft): Promise<OutboundMessage> {
      return Promise.resolve(push(draft));
    },
    awaitApproval(prompt: ApprovalPrompt): Promise<ChannelVerdict> {
      const { card, signal } = prompt;
      if (signal?.aborted === true) return Promise.resolve('aborted');
      // 先把卡片摆到出站队列里：本机自测的「用户」是读队列的人，卡片不上屏就无从批准。
      push({
        conversationId: prompt.conversationId,
        kind: 'approval',
        text: '需要确认（' + card.riskLabel + '）：' + card.tool,
        approval: card,
      });
      return new Promise<ChannelVerdict>((resolve) => {
        const settle = (verdict: ChannelVerdict): void => {
          if (!waiting.has(card.id)) return;
          waiting.delete(card.id);
          signal?.removeEventListener('abort', onAbort);
          // 等待被叫停：卡片先按「作废」收尾；网关若另给了真正的终态，随后会覆盖它。
          if (verdict === 'aborted') flipCard(card.id, 'cancelled');
          resolve(verdict);
        };
        const onAbort = (): void => settle('aborted');
        waiting.set(card.id, settle);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    },
    settleApproval(cardId: string, verdict: Exclude<ApprovalCardVerdict, 'pending'>): void {
      flipCard(cardId, verdict);
    },
    start(next: InboundHandler): () => void {
      handler = next;
      return () => {
        if (handler === next) handler = undefined;
      };
    },
    respondApproval(cardId: string, verdict: 'approved' | 'denied'): boolean {
      const settle = waiting.get(cardId);
      if (settle === undefined) return false;
      settle(verdict);
      return true;
    },
  };

  return {
    channel,
    async inject(message: InboundMessage): Promise<InboundResult> {
      if (handler === undefined) {
        throw new Error('回环通道没有挂入站处理：桥接层尚未 start');
      }
      return handler(message);
    },
    respondApproval(cardId: string, verdict: 'approved' | 'denied'): boolean {
      const settle = waiting.get(cardId);
      if (settle === undefined) return false;
      settle(verdict);
      return true;
    },
    outbox(after = 0): LoopbackOutbox {
      return {
        messages: outbox.filter((entry) => entry.seq > after).map(copy),
        approvals: outbox
          .filter((entry) => entry.approval !== undefined)
          .map((entry) => ({ ...(entry.approval as ApprovalCard) })),
        // 用**发过的最大序号**而不是队列里最后一条：保留上限挤掉旧消息之后，
        // 客户端若拿「最后一条」当游标会原地倒退，把已经读过的又读一遍。
        next: seq,
      };
    },
    pending(): string[] {
      return [...waiting.keys()];
    },
    clear(): void {
      for (const settle of [...waiting.values()]) settle('aborted');
      outbox.length = 0;
    },
  };
}
