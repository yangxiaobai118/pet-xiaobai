/**
 * 审批的「文本卡片」约定：把网关的卡片折成一条 IM 文本，并把用户的回话折回裁决。
 *
 * 为什么是文本（需要时带短码）：真实 IM 的交互卡片要靠应用凭证（`app_id`/`app_secret`）调消息 API、
 * 再订卡片回调（`card.action.trigger`），而桌面宠物拿到的是**自定义机器人 webhook**——它只能发文本。
 * 所以 P1 的口径是：卡片用文本发，用户在会话里直接回「批准」/「拒绝」；**同时有多条待确认**时
 * 才需要带上短码（`批准 <短码>` / `拒绝 <短码>`）来指明是哪一条。短码取请求 id 的前 8 位十六进制：
 * 只在**当前待确认的卡片**里配对，不做全局唯一承诺。
 *
 * Telegram 有 Bot API inline keyboard，按钮由 `channels/telegram.ts` 自己发；本模块的文本协议
 * 仍是飞书 / 通用 webhook（以及 Telegram 按钮不可用、用户直接打字）的兜底。
 * 不碰网络、不读配置、不裁决：把裁决交给调用方（通道）去解自己那一个等待。
 * @module pet-xiaobai/src/host/assistant/channels/approval-commands
 */
import type { ApprovalCard } from '../channel.ts';

/** 短码长度（十六进制字符）。 */
export const APPROVAL_CODE_LENGTH = 8;

/**
 * 从请求 id 推出短码。
 *
 * @param id - 网关的请求 id（UUID）。
 * @returns 8 位小写十六进制短码。
 */
export function approvalCode(id: string): string {
  return id.replace(/-/g, '').slice(0, APPROVAL_CODE_LENGTH).toLowerCase();
}

/** 一条可执行的审批命令。 */
export interface ApprovalCommand {
  readonly verdict: 'approved' | 'denied';
  /** 命令里带的短码；只回「批准 / 拒绝」时为 undefined（只有一条待确认时可直接用）。 */
  readonly code?: string;
}

/** 批准 / 拒绝的中英文动词（大小写不敏感，含常见口语后缀）。 */
const APPROVE_WORDS = [
  '批准',
  '批准了',
  '同意',
  '同意了',
  '通过',
  '通过了',
  '可以',
  '好的',
  '好',
  '行',
  'approve',
  'ok',
  'yes',
  'y',
  'sure',
];
const DENY_WORDS = [
  '拒绝',
  '拒绝了',
  '驳回',
  '驳回了',
  '不行',
  '不可以',
  '不要',
  '不用',
  '不用了',
  '不同意',
  '不批准',
  '不准',
  '不好',
  '算了',
  '别',
  '不',
  '否',
  'deny',
  'reject',
  'no',
  'nope',
];

/**
 * 解析一条审批命令；不是命令返回 undefined。
 *
 * 两种写法都接受：
 * - 不带短码：`批准` / `拒绝` —— 只在当前会话只有一条待确认时生效；
 * - 带短码：`批准 a1b2c3d4` 或 `/approve a1b2c3d4`（斜杠前缀只为方便）。
 *
 * 句末的中文/英文标点会被忽略（`批准。` 与 `批准` 等价）。
 *
 * @param text - 用户发来的原文。
 * @returns 命中的命令（`code` 已转小写；没有短码时字段缺省），或 undefined。
 */
export function parseApprovalCommand(text: string): ApprovalCommand | undefined {
  const trimmed = text
    .trim()
    .replace(/^\/+/, '')
    .replace(/[。.!！?？]+$/u, '')
    .trim();
  const match = /^([^\s:：]+)(?:[\s:：]+([0-9a-zA-Z]{4,32}))?$/.exec(trimmed);
  if (match === null) return undefined;
  const word = (match[1] ?? '').toLowerCase();
  const code = match[2]?.toLowerCase();
  if (APPROVE_WORDS.includes(word)) {
    return code === undefined ? { verdict: 'approved' } : { verdict: 'approved', code };
  }
  if (DENY_WORDS.includes(word)) {
    return code === undefined ? { verdict: 'denied' } : { verdict: 'denied', code };
  }
  return undefined;
}

/** 通道侧一条待确认的最小视图（匹配短码与生成提示用）。 */
export interface PendingApprovalView {
  /** 短码。 */
  readonly code: string;
  /** 属于哪条会话：裸「批准」只匹配当前会话的待确认。 */
  readonly conversationId: string;
  /** 工具引用（多条待确认时列出来让用户分辨）。 */
  readonly tool: string;
}

/** 一条审批命令匹配后的动作。 */
export type ApprovalCommandAction =
  | { readonly kind: 'hit'; readonly code: string }
  | { readonly kind: 'reply'; readonly text: string }
  | { readonly kind: 'none' };

/**
 * 把命令与待确认队列配对。
 *
 * - 带短码：只认当前会话里同码的那条；码对不上回「已失效」并列出仍待确认的，不把它当普通聊天；
 * - 不带短码：当前会话恰好一条 → 命中；多条 → 回一条列出短码的提示；零条 → 不是命令语义，
 *   交回普通消息处理（用户可能只是在聊天里说「批准」这个词）。
 *
 * @param command - 解析出的命令。
 * @param pending - 通道侧全部待确认。
 * @param conversationId - 这条命令来自哪条会话。
 * @param ttlSeconds - 提示里重复的有效期（秒）。
 * @returns 命中、需要回一句话，或继续当普通消息。
 */
export function resolveApprovalCommand(
  command: ApprovalCommand,
  pending: readonly PendingApprovalView[],
  conversationId: string,
  ttlSeconds?: number,
): ApprovalCommandAction {
  const mine = pending.filter((one) => one.conversationId === conversationId);
  if (command.code !== undefined) {
    const hit = mine.find((one) => one.code === command.code);
    if (hit !== undefined) return { kind: 'hit', code: hit.code };
    return { kind: 'reply', text: approvalStaleText(command.code, mine) };
  }
  if (mine.length === 1) {
    const only = mine[0];
    if (only !== undefined) return { kind: 'hit', code: only.code };
  }
  if (mine.length > 1) return { kind: 'reply', text: approvalAmbiguousText(mine, ttlSeconds) };
  return { kind: 'none' };
}

/**
 * 把一张卡片折成给人看的文本。
 *
 * 参数摘要由网关脱敏、截断过——**不要把参数正文或工具返回拼进来**（IM 不是它们的出口）。
 * 无参数时写「无」而不是 `{}`，少一个会让人猜「是不是漏了什么」的空对象。
 *
 * @param card - 网关的卡片。
 * @param ttlSeconds - 有效期（秒）；不传就说「尽快」。
 * @param options - `buttons: true` 时改用「点卡片按钮或直接回复」的说法（Telegram inline keyboard）。
 * @returns 多行文本。
 */
export function approvalPromptText(
  card: ApprovalCard,
  ttlSeconds?: number,
  options: { readonly buttons?: boolean } = {},
): string {
  const args = card.argsSummary.trim();
  const reply =
    options.buttons === true
      ? '点卡片上的「批准」或「拒绝」即可（也可以直接回复「批准」/「拒绝」）'
      : '回复「批准」继续，或「拒绝」放弃';
  const lines = [
    '需要你确认（' + card.riskLabel + '）',
    '工具：' + card.tool,
    '参数：' + (args === '' || args === '{}' ? '无' : args),
    '理由：' + card.reason,
    reply + (ttlSeconds === undefined ? '' : '（' + String(ttlSeconds) + ' 秒内有效）'),
  ];
  return lines.join('\n');
}

/**
 * 把卡片的到期时刻换算成给用户看的剩余秒数（向上取整，至少 1 秒）。
 *
 * 通道用各自的可注入时钟调用它：超时可配置后卡片文案自动跟上，不再各写一个 30。
 *
 * @param card - 网关卡片（带 expiresAt）。
 * @param nowMs - 当前时钟（缺省 Date.now；测试用通道注入的 now）。
 * @returns 正整数秒。
 */
export function approvalTtlSecondsOf(card: ApprovalCard, nowMs: number = Date.now()): number {
  return Math.max(1, Math.ceil((card.expiresAt - nowMs) / 1000));
}

/**
 * 同时有多条待确认时的引导文本：列出短码，让用户能指定哪一条。
 *
 * @param pending - 当前会话的待确认。
 * @param ttlSeconds - 有效期（秒）。
 * @returns 多行文本。
 */
export function approvalAmbiguousText(pending: readonly PendingApprovalView[], ttlSeconds?: number): string {
  const lines = ['同时有 ' + String(pending.length) + ' 条待确认，请带上短码再回复：'];
  for (const one of pending) {
    lines.push('- ' + one.tool + '：批准 ' + one.code + ' / 拒绝 ' + one.code);
  }
  if (ttlSeconds !== undefined) lines.push('（' + String(ttlSeconds) + ' 秒内有效）');
  return lines.join('\n');
}

/**
 * 短码对不上时的文本：说明已失效，并尽量把仍可确认的那几条给出来。
 *
 * @param code - 用户输入的短码。
 * @param pending - 当前会话仍在等的待确认。
 * @returns 多行文本。
 */
export function approvalStaleText(code: string, pending: readonly PendingApprovalView[] = []): string {
  const lines = ['没找到待确认的短码 ' + code + '：它可能已经超时或被处理了。'];
  if (pending.length === 1) {
    const only = pending[0];
    if (only !== undefined) {
      lines.push('当前还有一条待确认：' + only.tool + '，直接回复「批准」或「拒绝」即可。');
    }
  } else if (pending.length > 1) {
    lines.push(approvalAmbiguousText(pending));
  }
  return lines.join('\n');
}

/**
 * 有待确认时，挡住普通消息并告诉用户先裁决。
 *
 * 不这么做会怎样：普通消息被桥接层排在「正在等审批的那一轮」后面，等审批超时后才被当成新指令
 * 跑一遍——模型看到「不行」之类的话又发起一次工具调用，生成新短码、新卡片，形成死循环。
 *
 * @param pending - 当前会话的待确认。
 * @returns 一句可照做的提示。
 */
export function approvalWaitingText(pending: readonly PendingApprovalView[]): string {
  return (
    '现在有 ' +
    String(pending.length) +
    ' 条待确认：请先回复「批准」或「拒绝」' +
    (pending.length > 1 ? '（带上短码）' : '') +
    '。这条消息等确认完再发一次。'
  );
}

/**
 * 把裁决折成一条给人看的回执。
 *
 * @param verdict - 裁决。
 * @param code - 短码；用户没带短码时不重复这个数字。
 * @returns 一行回执。
 */
export function approvalReceiptText(verdict: 'approved' | 'denied', code?: string): string {
  const tag = code === undefined || code === '' ? '' : ' ' + code;
  return verdict === 'approved' ? '已批准' + tag + '，继续执行。' : '已拒绝' + tag + '，本轮不会执行这个工具。';
}
