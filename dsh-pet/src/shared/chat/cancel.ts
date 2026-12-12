/**
 * 取消一轮正在生成的对话（面板上的「停止」按钮）。
 *
 * 与宿主 `POST /agent/run/:id/cancel` 一一对应。取消是幂等的：那一轮已经结束时宿主回
 * `cancelled: false`，不算失败——用户连点两下不该看到报错。
 *
 * @module pet-xiaobai/src/shared/chat/cancel
 */
import { ROUTE_PATH } from '../constants.ts';

/**
 * 取消一轮 run。
 *
 * @param runId - `start` 事件里拿到的 run 身份。
 * @param baseUrl - 路由根（缺省取页面上的 {@link ROUTE_PATH}）。
 * @returns 是否真的取消了（false = 这一轮已经结束）。
 * @throws 网络中断或响应不是 JSON 对象时。
 */
export async function cancelRun(runId: string, baseUrl: string = ROUTE_PATH): Promise<boolean> {
  const res = await fetch(baseUrl + '/agent/run/' + encodeURIComponent(runId) + '/cancel', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(5000),
  });
  const raw: unknown = await res.json().catch(() => null);
  if (raw === null || typeof raw !== 'object') throw new Error('cancel: 响应非法');
  const record = raw as Record<string, unknown>;
  return record.ok === true && record.cancelled === true;
}
