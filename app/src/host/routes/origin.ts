/**
 * 入口来源（`origin`）的统一校验。
 *
 * 6.2 的 `Origin` 是「这段话是谁送进来的」的唯一标注：它决定模型侧要不要按不可信数据处理，
 * 也进审计。所以解析只有一份——`/chat` 与 `/agent/run` 都走这里，不允许各写各的默认值。
 *
 * @module pet-xiaobai/src/host/routes/origin
 */
import { type Origin, isOrigin } from '../agent/contracts.ts';

/**
 * 校验一个上报的来源。
 *
 * @param value - 请求体里的 `origin`。
 * @returns 合法来源；缺省时按键盘输入处理（与历史行为一致），非法值返回 undefined（调用方回 bad-request）。
 */
export function parseOrigin(value: unknown): Origin | undefined {
  if (value === undefined) return 'user-typed';
  return isOrigin(value) ? value : undefined;
}
