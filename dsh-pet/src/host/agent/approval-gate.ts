/**
 * 人工确认网关（M3-2）：把「需要用户点头」的事项挂起成一条待办，等界面回应。
 *
 * 方案 6.4 的 ApprovalGate + 6.7 的 `approval:request` / `approval:respond` 语义：
 * - 请求带「风险等级 / 工具 / 参数摘要 / 理由」——**参数只给摘要**，密钥与长文本不进界面与日志；
 * - 30 秒没有回应按 `timeout` 处理（6.7 明确）；
 * - 回应只接受 `approved` / `denied`，同一个请求只能被回应一次，token 与请求一一对应。
 *
 * 不实现界面：本文件只维护「待确认队列 + 一次性回执」，HTTP/UI 在 M3-4 接上。
 * @module pet-xiaobai/src/host/agent/approval-gate
 */
import type { ApprovalGate, RiskLevel, ToolRef } from './contracts.ts';
import { RISK_LABELS } from './tool-executor.ts';

/** 30 秒无响应视为超时（6.7）。 */
export const APPROVAL_TIMEOUT_MS = 30_000;

/** 参数摘要在界面与日志里的上限（字符）。 */
export const ARG_SUMMARY_MAX = 200;

/** 一条待确认请求的对外形状（界面据此渲染卡片）。 */
export interface ApprovalRequest {
  /** 请求 id：回应时用它配对，一次性。 */
  readonly id: string;
  /** 风险等级。 */
  readonly riskLevel: RiskLevel;
  /** 风险等级的中文标签。 */
  readonly riskLabel: string;
  /** 工具引用。 */
  readonly tool: ToolRef;
  /** 参数摘要（已脱敏、已截断）。 */
  readonly argsSummary: string;
  /** 给用户看的理由。 */
  readonly reason: string;
  /** 到期时刻（epoch ms）；到点未回应即 timeout。 */
  readonly expiresAt: number;
  /** 发起时刻。 */
  readonly requestedAt: number;
}

/** 最终裁决。 */
export type ApprovalVerdict = 'approved' | 'denied' | 'timeout';

/** 一条挂起中的请求（内部）。 */
interface Pending {
  readonly request: ApprovalRequest;
  /** 裁决器：response 与定时器都用它，保证只生效一次。 */
  readonly settle: (verdict: ApprovalVerdict) => void;
}

/** 敏感键名：值一律不进摘要。 */
const SECRET_KEY = /(key|token|secret|password|authorization|cookie)/i;

/**
 * 把参数折成可上屏的摘要。
 *
 * 规则：敏感键的值替换成 `***`；超长文本截断；非 JSON 形状降级成类型名。
 * **不递归太深**（只走两层）：参数可能很大，摘要本身不能成为新的内存问题。
 *
 * @param args - 原始参数。
 * @returns 摘要文本（永不包含完整密钥）。
 */
export function summarizeArgs(args: unknown): string {
  const redact = (value: unknown, depth: number): unknown => {
    if (depth > 2) return '[…]';
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'string')
        return value.length > ARG_SUMMARY_MAX ? value.slice(0, ARG_SUMMARY_MAX) + '…' : value;
      return value;
    }
    if (Array.isArray(value)) return value.slice(0, 10).map((item) => redact(item, depth + 1));
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SECRET_KEY.test(key) ? '***' : redact(item, depth + 1);
    }
    return out;
  };
  try {
    const text = JSON.stringify(redact(args, 0));
    if (text === undefined) return String(args);
    return text.length > ARG_SUMMARY_MAX ? text.slice(0, ARG_SUMMARY_MAX) + '…' : text;
  } catch {
    return '[无法序列化的参数]';
  }
}

/**
 * 造一个人工确认网关。
 *
 * @param options - 超时（默认 30s）与 id 生成（测试用）。
 * @returns 网关本体：既是 `ApprovalGate`，也能列待办、回应、清理。
 */
export function createApprovalGate(options: { timeoutMs?: number; newId?: () => string } = {}) {
  const timeoutMs = options.timeoutMs ?? APPROVAL_TIMEOUT_MS;
  const newId = options.newId ?? (() => crypto.randomUUID());
  const pending = new Map<string, Pending>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  /** 清理一条：撤定时器 + 从队列移除。 */
  const drop = (id: string): void => {
    const timer = timers.get(id);
    if (timer !== undefined) clearTimeout(timer);
    timers.delete(id);
    pending.delete(id);
  };

  const gate: ApprovalGate = {
    request({ riskLevel, tool, args, reason }): Promise<ApprovalVerdict> {
      const id = newId();
      const requestedAt = Date.now();
      const request: ApprovalRequest = {
        id,
        riskLevel,
        riskLabel: RISK_LABELS[riskLevel] ?? 'L?',
        tool,
        argsSummary: summarizeArgs(args),
        reason,
        expiresAt: requestedAt + timeoutMs,
        requestedAt,
      };
      return new Promise<ApprovalVerdict>((resolve) => {
        const settle = (verdict: ApprovalVerdict): void => {
          // 一次性：第二个裁决（回应与超时打架时）直接丢弃。
          if (!pending.has(id)) return;
          drop(id);
          resolve(verdict);
        };
        pending.set(id, { request, settle });
        timers.set(
          id,
          setTimeout(() => settle('timeout'), timeoutMs),
        );
      });
    },
  };

  return {
    /** 交给工具上下文的网关本体。 */
    gate,
    /** 当前待确认队列（按发起顺序）。 */
    list(): ApprovalRequest[] {
      return [...pending.values()].map((item) => item.request);
    },
    /**
     * 回应一条请求。
     *
     * @param id - 请求 id。
     * @param verdict - 只接受 approved / denied（timeout 由网关自己产生）。
     * @returns 是否命中了一条仍在等待的请求（重复回应/未知 id 返回 false）。
     */
    respond(id: string, verdict: 'approved' | 'denied'): boolean {
      const item = pending.get(id);
      if (item === undefined) return false;
      item.settle(verdict);
      return true;
    },
    /** 清空（卸载与测试用）：未回的请求一律按 timeout 收尾，避免调用方永远挂着。 */
    clear(): void {
      for (const id of [...pending.keys()]) pending.get(id)?.settle('timeout');
    },
  };
}
