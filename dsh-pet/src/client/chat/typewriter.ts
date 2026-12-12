/**
 * 打字机：把「一段一段到」的增量铺成「一个字一个字出现」。
 *
 * 为什么要在客户端补这一层：上游把若干个字打成一个 SSE 增量（常见 3–10 字），
 * 直接按增量刷新就会一顿一顿地蹦整段。这里维护「已显示」与「待显示」两段文本，
 * 定时把待显示的头部搬到已显示——用户看到的是连续的逐字，而不是一段段跳。
 *
 * 两条硬约束：
 * 1. **顺序**：只从队头搬，永远不重排、不跳过；
 * 2. **可以跟上**：待显示越长，每拍搬得越多（否则长回复会落后好几秒）。
 *
 * @module pet-xiaobai/src/client/chat/typewriter
 */

/** 调度器：默认 setTimeout，单测注入自己的实现以便手动推进。 */
export interface TypewriterScheduler {
  schedule: (fn: () => void, ms: number) => unknown;
  cancel: (handle: unknown) => void;
}

/** 打字机。 */
export interface Typewriter {
  /** 收一段新到的正文。 */
  push: (chunk: string) => void;
  /** 把剩下的一口气显示完并停下（流结束时用，避免尾巴拖住「已结束」）。 */
  flush: () => void;
  /** 清空并停止（新的一轮 / 用户停止时用）。 */
  reset: () => void;
  /** 当前已显示的全文。 */
  text: () => string;
}

/** 每一拍的间隔（ms）。约 60 字/秒起步，够快不眼花。 */
const TICK_MS = 16;

/** 每拍至少搬 1 个字；待显示多时按比例加速（最长约 8 拍追平）。 */
function charsPerTick(pending: number): number {
  return Math.max(1, Math.ceil(pending / 8));
}

/**
 * 造一台打字机。
 *
 * @param onUpdate - 已显示文本变化时回调（参数是完整文本，调用方直接拿去渲染）。
 * @param scheduler - 调度器（单测注入）。
 * @returns 打字机。
 */
export function createTypewriter(onUpdate: (text: string) => void, scheduler?: TypewriterScheduler): Typewriter {
  const schedule = scheduler?.schedule ?? ((fn, ms) => setTimeout(fn, ms));
  const cancel = scheduler?.cancel ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let shown = '';
  let pending = '';
  let handle: unknown;
  let running = false;

  const stop = (): void => {
    if (!running) return;
    running = false;
    cancel(handle);
    handle = undefined;
  };

  const tick = (): void => {
    if (pending === '') {
      stop();
      return;
    }
    const step = charsPerTick(pending.length);
    shown += pending.slice(0, step);
    pending = pending.slice(step);
    onUpdate(shown);
    handle = schedule(tick, TICK_MS);
  };

  const start = (): void => {
    if (running) return;
    running = true;
    handle = schedule(tick, TICK_MS);
  };

  return {
    push: (chunk: string) => {
      if (chunk === '') return;
      pending += chunk;
      start();
    },
    flush: () => {
      stop();
      if (pending === '') return;
      shown += pending;
      pending = '';
      onUpdate(shown);
    },
    reset: () => {
      stop();
      shown = '';
      pending = '';
    },
    text: () => shown,
  };
}
