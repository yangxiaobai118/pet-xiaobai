/**
 * 审批的「文本卡片」约定：把网关的卡片折成一条 IM 文本，并把用户的回话折回裁决。
 *
 * 为什么是文本 + 短码：真实 IM 的交互卡片要靠应用凭证（`app_id`/`app_secret`）调消息 API、
 * 再订卡片回调（`card.action.trigger`），而桌面宠物拿到的是**自定义机器人 webhook**——它只能发文本。
 * 所以 P1 的口径是：卡片用文本发，用户在会话里回「批准 <短码>」/「拒绝 <短码>」。
 * 短码取请求 id 的前 8 位十六进制：只在**当前待确认的卡片**里配对，不做全局唯一承诺。
 *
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
  readonly code: string;
}

/** 批准 / 拒绝的中英文动词（大小写不敏感）。 */
const APPROVE_WORDS = ['批准', '同意', '通过', 'approve', 'ok', 'yes'];
const DENY_WORDS = ['拒绝', '驳回', 'deny', 'reject', 'no'];

/**
 * 解析一条审批命令；不是命令返回 undefined。
 *
 * 接受两种写法：`批准 a1b2c3d4` 与 `/approve a1b2c3d4`（斜杠前缀只为方便）。
 *
 * @param text - 用户发来的原文。
 * @returns 命中的命令（`code` 已转小写），或 undefined。
 */
export function parseApprovalCommand(text: string): ApprovalCommand | undefined {
  const trimmed = text.trim().replace(/^\//, '');
  const match = /^([^\s:：]+)[\s:：]+([0-9a-zA-Z]{4,32})$/.exec(trimmed);
  if (match === null) return undefined;
  const word = (match[1] ?? '').toLowerCase();
  const code = (match[2] ?? '').toLowerCase();
  if (APPROVE_WORDS.includes(word)) return { verdict: 'approved', code };
  if (DENY_WORDS.includes(word)) return { verdict: 'denied', code };
  return undefined;
}

/**
 * 把一张卡片折成给人看的文本。
 *
 * 参数摘要是网关已经脱敏、截断过的那一份——**不要把参数正文或工具返回拼进来**（IM 不是它们的出口）。
 *
 * @param card - 网关的卡片。
 * @param ttlSeconds - 有效期（秒）；不传就说「尽快」。
 * @returns 多行文本。
 */
export function approvalPromptText(card: ApprovalCard, ttlSeconds?: number): string {
  const code = approvalCode(card.id);
  const lines = [
    '需要你确认（' + card.riskLabel + '）',
    '工具：' + card.tool,
    '参数：' + card.argsSummary,
    '理由：' + card.reason,
    '回复「批准 ' +
      code +
      '」继续，或「拒绝 ' +
      code +
      '」放弃' +
      (ttlSeconds === undefined ? '' : '（' + String(ttlSeconds) + ' 秒内有效）'),
  ];
  return lines.join('\n');
}

/**
 * 把裁决折成一条给人看的回执。
 *
 * @param verdict - 裁决。
 * @param code - 短码。
 * @returns 一行回执。
 */
export function approvalReceiptText(verdict: 'approved' | 'denied', code: string): string {
  return verdict === 'approved' ? '已批准 ' + code + '，继续执行。' : '已拒绝 ' + code + '，这一轮不会动你的文件。';
}
