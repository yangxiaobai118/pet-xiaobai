/**
 * 粘贴跟踪：把「下一句是粘进来的」记下来，发送时取走一次。
 *
 * 为什么值得单独一个模块：`origin` 是硬规则 1（不可信输入当数据）的入口判据，
 * 而判据的唯一真实来源是输入框的 `paste` 事件——不能靠正文里有没有换行之类的猜测。
 * 猜错的代价是双向的：把用户自己打的话当数据会削弱指令跟随，把粘贴来的话当指令
 * 则等于把任意网页内容放进指令位。
 *
 * 约定：一次标记只影响紧接着的一次发送（取走即清零）；粘贴后继续打字，仍按粘贴处理
 * ——那段文字里确实有外部内容，宁可多包一层，也不要少包。
 *
 * @module pet-xiaobai/src/shared/chat/paste
 */
import type { ChatOrigin } from './send.ts';

/** 粘贴跟踪器。 */
export interface PasteTracker {
  /** 记一次「剪贴板里的文字进来了」。 */
  markPaste: () => void;
  /** 取走本轮来源并清零（没标记过 = `user-typed`）。 */
  takeOrigin: () => ChatOrigin;
}

/**
 * 造一个粘贴跟踪器。
 *
 * 状态只在闭包里：它属于「这一次打开输入框」的生命周期，不该进面板状态（粘不粘贴不用重渲染）。
 *
 * @returns 跟踪器。
 */
export function createPasteTracker(): PasteTracker {
  let pasted = false;
  return {
    markPaste: () => {
      pasted = true;
    },
    takeOrigin: () => {
      const origin: ChatOrigin = pasted ? 'user-pasted' : 'user-typed';
      pasted = false;
      return origin;
    },
  };
}

/**
 * 判断一次粘贴事件里是否真的有文字。
 *
 * 只粘图片时不该打上「粘贴」标记：那种轮次要么没有正文，要么正文是用户自己打的。
 *
 * @param event - 粘贴事件（只取 clipboardData 的 types，测试可传最小桩）。
 * @returns 剪贴板里带纯文本时为 true。
 */
export function isTextPaste(event: {
  readonly clipboardData?: { readonly types?: readonly string[] } | null;
}): boolean {
  const types = event.clipboardData?.types;
  if (types === undefined || types === null) return false;
  // 各端给的类型可能是 'text/plain' 或 'text/plain;charset=utf-8'，按前缀认
  return types.some((type) => type.startsWith('text/'));
}
