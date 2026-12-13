/**
 * 人工确认的线上契约（客户端半侧）：拉待确认队列、回应一条。
 *
 * 与宿主 `GET /agent/approvals`、`POST /agent/approvals/:id` 一一对应。只做 HTTP 与形状收窄，
 * 不持状态、不碰 DOM——面板把结果放进自己的状态里渲染。
 *
 * 形状收窄的原则：**界面能少显示就少显示**。宿主给多了字段就当没有，宁可卡片信息少一点，
 * 也不要把没预期的内容（比如将来的完整参数）直接塞进 DOM。
 *
 * @module pet-xiaobai/src/shared/chat/approvals
 */
import { ROUTE_PATH } from '../constants.ts';

/** 一条待确认请求（界面只用到这些）。 */
export interface PendingApproval {
  readonly id: string;
  /** 风险等级（0–3）。 */
  readonly riskLevel: number;
  /** 风险等级的中文标签（宿主给，界面不自己拼）。 */
  readonly riskLabel: string;
  /** 工具引用，如 `builtin:file.write`。 */
  readonly tool: string;
  /** 参数摘要（宿主已脱敏、已截断）。 */
  readonly argsSummary: string;
  /** 给用户看的理由。 */
  readonly reason: string;
  /** 到期时刻（epoch ms）。 */
  readonly expiresAt: number;
}

/** 回应结论。 */
export type ApprovalVerdict = 'approved' | 'denied';

/** 收窄一条待确认请求；形状不对返回 undefined（不猜、不补默认值）。 */
export function toPendingApproval(raw: unknown): PendingApproval | undefined {
  if (raw === null || typeof raw !== 'object') return undefined;
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === 'string' ? record.id : '';
  const tool = typeof record.tool === 'string' ? record.tool : '';
  if (id === '' || tool === '') return undefined;
  const num = (value: unknown, fallback: number): number =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return {
    id,
    tool,
    riskLevel: num(record.riskLevel, 0),
    riskLabel: typeof record.riskLabel === 'string' ? record.riskLabel : '',
    argsSummary: typeof record.argsSummary === 'string' ? record.argsSummary : '',
    reason: typeof record.reason === 'string' ? record.reason : '',
    expiresAt: num(record.expiresAt, 0),
  };
}

/**
 * 拉一次待确认队列。
 *
 * @param baseUrl - 路由根（缺省取页面上的 {@link ROUTE_PATH}）。
 * @returns 待确认请求（按宿主给的顺序）；没有时为空数组。
 * @throws 网络中断或响应不是 JSON 对象时。
 */
export async function fetchApprovals(baseUrl: string = ROUTE_PATH): Promise<PendingApproval[]> {
  const res = await fetch(baseUrl + '/agent/approvals', { signal: AbortSignal.timeout(5000) });
  const raw: unknown = await res.json().catch(() => null);
  if (raw === null || typeof raw !== 'object') throw new Error('approvals: 响应非法');
  const list = (raw as { approvals?: unknown }).approvals;
  if (!Array.isArray(list)) return [];
  return list.map(toPendingApproval).filter((item): item is PendingApproval => item !== undefined);
}

/**
 * 回应一条待确认请求。
 *
 * @param id - 请求 id。
 * @param verdict - 批准 / 拒绝。
 * @param baseUrl - 路由根（缺省取页面上的 {@link ROUTE_PATH}）。
 * @returns 是否真的落地（`resolved: false` = 已被别的端处理或已超时）。
 * @throws 网络中断或响应不是 JSON 对象时。
 */
export async function respondApproval(
  id: string,
  verdict: ApprovalVerdict,
  baseUrl: string = ROUTE_PATH,
): Promise<boolean> {
  const res = await fetch(baseUrl + '/agent/approvals/' + encodeURIComponent(id), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ verdict }),
    signal: AbortSignal.timeout(5000),
  });
  const raw: unknown = await res.json().catch(() => null);
  if (raw === null || typeof raw !== 'object') throw new Error('approvals: 响应非法');
  const record = raw as Record<string, unknown>;
  return record.ok === true && record.resolved === true;
}
