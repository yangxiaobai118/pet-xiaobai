/**
 * 工具执行与审批的历史（P2 控制面板）：进程内 ring，只存摘要，供面板展示「它最近做了什么」。
 *
 * 数据来源两处：工具的审计事实（`AuditEntry`，参数已按审计模式脱敏）与审批网关的请求/裁决。
 * 因此这里**天然不含正文**——审计入口就把带正文的键折成了字符数，审批入口只给摘要；
 * 本模块再按白名单抄字段，多出来的东西一律不进来。
 *
 * 不落盘：进程重启即空（长期回溯走 audit-*.jsonl）。不主动订阅网关：订阅与接线在
 * host/plugin/setup.ts，本模块只提供「记一条 / 更新裁决 / 按游标读」。
 * @module pet-xiaobai/src/host/agent/history
 */
import type { AuditEntry } from './audit.ts';
import type { ApprovalRequest, ApprovalVerdict } from './approval-gate.ts';
import type { RiskLevel } from './contracts.ts';

/** ring 默认容量：足够覆盖面板一次浏览，又不会把常驻进程撑大。 */
export const HISTORY_RING_LIMIT = 200;

/** `?limit=` 的缺省值与上限（与 ring 容量一致：一次最多看完整一圈）。 */
export const HISTORY_DEFAULT_LIMIT = 50;
export const HISTORY_MAX_LIMIT = HISTORY_RING_LIMIT;

/** 一条工具执行的历史（字段与审计事实一一对应，只挑面板要的）。 */
export interface ToolHistoryEntry {
  readonly seq: number;
  readonly at: number;
  readonly kind: 'tool';
  readonly sessionId: string;
  readonly runId: string;
  readonly tool: string;
  /** 参数摘要（审计模式：正文已折成字符数，密钥是 `***`）。 */
  readonly argsSummary?: string;
  /** 触发这次调用的输入来源。 */
  readonly inputOrigin?: string;
  /** 走过人工确认时才有。 */
  readonly approval?: 'approved' | 'denied' | 'timeout' | 'cancelled';
  /** 执行结果（审计事实里恒定有值）。 */
  readonly ok: boolean;
  /** 失败/终止原因（错误码或 finishReason）。 */
  readonly reason?: string;
  readonly durationMs?: number;
}

/** 审批的最终裁决：`pending` 只出现在还没出结果的时候。 */
export type HistoryVerdict = 'pending' | ApprovalVerdict;

/** 一条审批的历史：请求入队时记一条，裁决就地更新（同一 `seq`，不新增）。 */
export interface ApprovalHistoryEntry {
  readonly seq: number;
  readonly at: number;
  readonly kind: 'approval';
  readonly id: string;
  readonly tool: string;
  readonly riskLevel: RiskLevel;
  readonly riskLabel: string;
  readonly argsSummary: string;
  readonly reason: string;
  /** 就地更新的裁决。 */
  verdict: HistoryVerdict;
  readonly runId?: string;
  readonly sessionId?: string;
}

/** 一条历史（`kind` 是判别式）。 */
export type HistoryEntry = ToolHistoryEntry | ApprovalHistoryEntry;

/** 一次读取的结论。 */
export interface HistoryPage {
  /** 下次调用该传的 `after`：有结果时是最后一条的 seq，没有结果时原样回传入值（不倒退）。 */
  readonly next: number;
  /** 按 seq 升序，最多 `limit` 条。 */
  readonly entries: HistoryEntry[];
}

/** `?after=&limit=` 的解析结论。 */
export type HistoryQueryParse = { kind: 'ok'; after: number; limit: number } | { kind: 'error'; error: string };

/**
 * 解析 `?after=<seq>&limit=<条数>`。
 *
 * `after` 缺省 0（从头看），`limit` 缺省 {@link HISTORY_DEFAULT_LIMIT}；
 * 非负整数之外的写法一律判非法（负数、小数、`1e3`、空串），交给路由回 `bad-request`。
 *
 * @param afterRaw - 原始 `after` 查询值（未传为 null）。
 * @param limitRaw - 原始 `limit` 查询值（未传为 null）。
 * @returns 解析结论。
 */
export function parseHistoryQuery(afterRaw: string | null, limitRaw: string | null): HistoryQueryParse {
  const afterText = afterRaw === null ? '' : afterRaw.trim();
  if (afterText !== '' && !/^\d+$/.test(afterText)) {
    return { kind: 'error', error: 'after 必须是非负整数' };
  }
  const after = afterText === '' ? 0 : Number(afterText);
  if (!Number.isSafeInteger(after)) return { kind: 'error', error: 'after 必须是非负整数' };

  const limitText = limitRaw === null ? '' : limitRaw.trim();
  if (limitText !== '' && !/^\d+$/.test(limitText)) {
    return { kind: 'error', error: `limit 必须是 0–${HISTORY_MAX_LIMIT} 的整数` };
  }
  const limit = limitText === '' ? HISTORY_DEFAULT_LIMIT : Number(limitText);
  if (!Number.isSafeInteger(limit) || limit > HISTORY_MAX_LIMIT) {
    return { kind: 'error', error: `limit 必须是 0–${HISTORY_MAX_LIMIT} 的整数` };
  }
  return { kind: 'ok', after, limit };
}

/** 历史记录器：两个写入口（工具事实 / 审批请求与裁决）与一个游标读口。 */
export interface AgentHistory {
  /** 记一条审计事实；只收 `action === 'tool'` 的那些（run 生命周期不是面板要的历史）。 */
  recordTool(entry: AuditEntry): void;
  /** 记一条审批请求（`verdict` 先 `pending`）。 */
  recordApproval(request: ApprovalRequest): void;
  /** 裁决就地更新同一 `seq` 的那条；没记录过（例如 ring 已把它挤掉）就无事发生。 */
  settleApproval(id: string, verdict: ApprovalVerdict): void;
  /** 按游标读一段（`after` 之后、最多 `limit` 条、seq 升序）。 */
  snapshot(query?: { after?: number; limit?: number }): HistoryPage;
  /** 当前 ring 里的条数（测试与观测用）。 */
  size(): number;
}

/**
 * 造一个历史 ring。
 *
 * @param options - `limit` 覆盖 ring 容量（测试用小容量；缺省 {@link HISTORY_RING_LIMIT}）。
 * @returns 记录器。
 */
export function createAgentHistory(options: { limit?: number } = {}): AgentHistory {
  const limit = Math.max(1, options.limit ?? HISTORY_RING_LIMIT);
  const entries: HistoryEntry[] = [];
  // 审批 id → 条目：裁决就地更新靠它定位，ring 挤掉时同步删（否则内存只涨不落）
  const approvalById = new Map<string, ApprovalHistoryEntry>();
  let nextSeq = 1;

  /** 追加一条；超容量丢最早的那条。 */
  const push = (entry: HistoryEntry): void => {
    entries.push(entry);
    while (entries.length > limit) {
      const dropped = entries.shift();
      if (dropped?.kind === 'approval') approvalById.delete(dropped.id);
    }
  };

  return {
    recordTool(entry: AuditEntry): void {
      // 审计里还有 run 生命周期的事实，那不是「执行历史」：只认工具。
      if (entry.action !== 'tool' || typeof entry.tool !== 'string' || entry.tool === '') return;
      push({
        seq: nextSeq++,
        at: entry.ts,
        kind: 'tool',
        sessionId: entry.sessionId,
        runId: entry.runId,
        tool: entry.tool,
        ...(entry.argsSummary === undefined ? {} : { argsSummary: entry.argsSummary }),
        ...(entry.inputOrigin === undefined ? {} : { inputOrigin: entry.inputOrigin }),
        ...(entry.approval === undefined ? {} : { approval: entry.approval }),
        ok: entry.ok,
        ...(entry.reason === undefined ? {} : { reason: entry.reason }),
        ...(entry.durationMs === undefined ? {} : { durationMs: entry.durationMs }),
      });
    },

    recordApproval(request: ApprovalRequest): void {
      // 重复通知同一条（订阅者被重复挂上）时只认第一次：否则会留下永远 pending 的幽灵
      if (approvalById.has(request.id)) return;
      const entry: ApprovalHistoryEntry = {
        seq: nextSeq++,
        at: request.requestedAt,
        kind: 'approval',
        id: request.id,
        tool: request.tool,
        riskLevel: request.riskLevel,
        riskLabel: request.riskLabel,
        argsSummary: request.argsSummary,
        reason: request.reason,
        verdict: 'pending',
        ...(request.runId === undefined ? {} : { runId: request.runId }),
        ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
      };
      approvalById.set(request.id, entry);
      push(entry);
    },

    settleApproval(id: string, verdict: ApprovalVerdict): void {
      const entry = approvalById.get(id);
      if (entry !== undefined) entry.verdict = verdict;
    },

    snapshot(query = {}): HistoryPage {
      const after = query.after ?? 0;
      const take = query.limit ?? HISTORY_DEFAULT_LIMIT;
      const picked = entries.filter((entry) => entry.seq > after).slice(0, take);
      return {
        next: picked.length > 0 ? picked[picked.length - 1]!.seq : after,
        // 抄一份：调用方改返回值不该改到 ring 里的原条目（裁决还要靠它就地更新）
        entries: picked.map((entry) => ({ ...entry })),
      };
    },

    size(): number {
      return entries.length;
    },
  };
}
