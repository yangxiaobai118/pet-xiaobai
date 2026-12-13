/**
 * `HostLlmMessages` 端口的等价替身：没有 DSH 时用的消息工厂与流拼装器。
 *
 * 为什么需要它：`@deepseek-ai/dsh-llm` 只存在于 DSH 环境，而独立模式（含桌面应用、单测）
 * 要在没有它的机器上跑完同一条生成链路。DSH 里由 `src/adapters/dsh` 把端口转给真实现，
 * 这里只负责「没有宿主时也能把流读成文本」这一件事。
 *
 * 与 DSH 真实现的差异（有意如此，别拿它冒充等价实现）：
 * - 不打消息身份（branded id）、不做深冻结——那是宿主发布消息时的语义，替身没有发布者；
 * - 不产出 usage / replayState；内核只消费块与终止原因；
 * - 拼装器接受两种协议：DSH 的增量块（block-start / text-delta / block-end / finish，
 *   含只有 delta 没有 block-end 的适配器）与独立模式自己的整块块（`{ type: 'text', text }`）。
 * @module pet-xiaobai/src/core/host-api/llm-messages
 */
import type { HostLlmAssembler, HostLlmBlock, HostLlmMessages } from './types.ts';

/** 拼装中途的一个块。 */
interface PartialBlock {
  /** 块的类别，来自 block-start / block-end / delta 的首个块。 */
  readonly blockType: string;
  /** 已累积的正文（文本块与 reasoning 块）。 */
  text: string;
  /** block-end 交来的成品块；拿到之后不再接收同下标的 delta。 */
  block?: HostLlmBlock;
}

/** 从块里取下标；非数字（含缺失）按 0 处理——替身不做协议校验，只保证不抛。 */
function indexOf(chunk: Record<string, unknown>): number {
  const index = chunk.index;
  return typeof index === 'number' && Number.isFinite(index) ? index : 0;
}

/**
 * 流拼装器替身：与 DSH 的 `BlockAssembler` 同形状的最小版本。
 *
 * 容错规则与真实现一致的地方：已由 block-end 关闭的块忽略后续 delta（坏适配器不能把成品改脏）。
 */
export class StandaloneBlockAssembler implements HostLlmAssembler {
  /** 下标 → 中途块。 */
  private readonly partials = new Map<number, PartialBlock>();
  /** 下标出现顺序。 */
  private readonly order: number[] = [];
  /** finish 块交来的终止原因。 */
  private finishReason: unknown;
  /** 独立模式整块协议累积到的下标；同一路协议的多段正文并进同一个块（与端口化之前的替身一致）。 */
  private standaloneTextIndex: number | undefined;

  /** 取或建一个中途块，并登记它的出现顺序。 */
  private ensure(index: number, blockType: string): PartialBlock {
    const existing = this.partials.get(index);
    if (existing) return existing;
    const created: PartialBlock = { blockType, text: '' };
    this.order.push(index);
    this.partials.set(index, created);
    return created;
  }

  /** 喂一个原始块；形状不认识的块静默忽略（usage / tool-call-delta 等内核不消费）。 */
  push(chunk: unknown): void {
    if (chunk === null || typeof chunk !== 'object') return;
    const piece = chunk as Record<string, unknown>;
    switch (piece.type) {
      case 'block-start': {
        const blockType = typeof piece.blockType === 'string' ? piece.blockType : 'text';
        this.ensure(indexOf(piece), blockType);
        return;
      }
      case 'text-delta':
      case 'reasoning-delta': {
        const partial = this.ensure(indexOf(piece), piece.type === 'text-delta' ? 'text' : 'reasoning');
        if (partial.block) return;
        if (typeof piece.text === 'string') partial.text += piece.text;
        return;
      }
      case 'block-end': {
        const block = piece.block as HostLlmBlock | undefined;
        const blockType =
          block !== null && typeof block === 'object' && typeof block.type === 'string' ? block.type : 'text';
        const partial = this.ensure(indexOf(piece), blockType);
        if (partial.block) return;
        if (block !== null && typeof block === 'object') partial.block = block;
        return;
      }
      case 'finish':
        this.finishReason = piece.reason;
        return;
      case 'text': {
        // 独立模式自己的整块协议：一条就是一个正文片段，累积成一个文本块（调用方按块拼正文）。
        if (typeof piece.text !== 'string') return;
        if (this.standaloneTextIndex === undefined) {
          this.standaloneTextIndex = this.order.length === 0 ? 0 : Math.max(...this.order) + 1;
          this.ensure(this.standaloneTextIndex, 'text');
        }
        const partial = this.partials.get(this.standaloneTextIndex);
        if (partial) partial.text += piece.text;
        return;
      }
      default:
        return;
    }
  }

  /** 按出现顺序给出块：有成品用成品，只有 delta 的按累积正文合成一个。 */
  blocks(): readonly HostLlmBlock[] {
    const out: HostLlmBlock[] = [];
    for (const index of this.order) {
      const partial = this.partials.get(index);
      if (!partial) continue;
      if (partial.block) {
        out.push(partial.block);
        continue;
      }
      if (partial.text === '') continue;
      out.push({ type: partial.blockType, text: partial.text });
    }
    return out;
  }

  /** 终止原因；流没给 finish 块时与真实现一样退化为 `{ kind: 'stop' }`。 */
  get finish(): unknown {
    return this.finishReason ?? { kind: 'stop' };
  }
}

/** 造一条 user 消息。 */
export function createUserMessage(input: { content: unknown; source: unknown }): {
  role: 'user';
  content: unknown;
  source: unknown;
} {
  return { role: 'user', content: input.content, source: input.source };
}

/** 造一条 assistant 消息。 */
export function createAssistantMessage(input: { content: unknown; source: unknown }): {
  role: 'assistant';
  content: unknown;
  source: unknown;
} {
  return { role: 'assistant', content: input.content, source: input.source };
}

/** reasoning effort 标识工厂：替身原样返回传入值（真实现做品牌化，运行时就是同一个字符串）。 */
export function reasoningEffort(id: string): string {
  return id;
}

/** 消息端口的替身实现：独立模式与单测缺省用它。 */
export const standaloneLlmMessages: HostLlmMessages = {
  createUserMessage,
  createAssistantMessage,
  reasoningEffort,
  createAssembler: () => new StandaloneBlockAssembler(),
};
