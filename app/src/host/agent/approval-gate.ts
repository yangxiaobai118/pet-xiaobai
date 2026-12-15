/**
 * 人工确认网关（M3-2）：把「需要用户点头」的事项挂起成一条待办，等界面回应。
 *
 * 方案 6.4 的 ApprovalGate + 6.7 的 `approval:request` / `approval:respond` 语义：
 * - 请求带「风险等级 / 工具 / 参数摘要 / 理由」——**参数只给摘要**，密钥与长文本不进界面与日志；
 * - 30 秒没有回应按 `timeout` 处理（6.7 明确）；
 * - 回应只接受 `approved` / `denied`，同一个请求只能被回应一次，token 与请求一一对应。
 *
 * 不实现界面：本文件只维护「待确认队列 + 一次性回执」，HTTP/UI 在 M3-4 接上；
 * 请求与裁决还可以**订阅**（`subscribe`）——M5 的远程通道（助理）靠它把卡片转发到 IM，
 * 转发是增量的：本地界面照旧能看到并回答，先到者生效。
 * @module pet-xiaobai/src/host/agent/approval-gate
 */
import { RISK_LABELS, type ApprovalGate, type RiskLevel, type ToolRef } from './contracts.ts';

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
  /** 所属 run（转发层据此认领；执行器总会给，手写调用可以不给）。 */
  readonly runId?: string;
  /** 所属会话。 */
  readonly sessionId?: string;
}

/** 最终裁决。 */
export type ApprovalVerdict = 'approved' | 'denied' | 'timeout' | 'cancelled';

/**
 * 网关事件的订阅者（M5 审批转发用）。
 *
 * 「请求」在挂上队列**之后**通知，「裁决」在队列移除**之后**通知——订阅者因此可以在
 * 回调里直接调 {@link list} / {@link respond} 并看到一致的状态，不必自己维护时序。
 */
export interface ApprovalListener {
  /** 新的一条待确认（已经进了队列）。 */
  onRequest?(request: ApprovalRequest): void;
  /** 某条已出结果（approved / denied / timeout / cancelled 都通知）。 */
  onSettle?(id: string, verdict: ApprovalVerdict): void;
}

/** 一条挂起中的请求（内部）。 */
interface Pending {
  readonly request: ApprovalRequest;
  /** 裁决器：response 与定时器都用它，保证只生效一次。 */
  readonly settle: (verdict: ApprovalVerdict) => void;
}

/** 敏感键名：值一律不进摘要。 */
const SECRET_KEY = /(key|token|secret|password|authorization|cookie)/i;

/**
 * 带正文的键名：审计模式下一律折成「多少字符」，值本身不进审计。
 *
 * 与 {@link SECRET_KEY} 分开：它们是**必须给用户看**（否则谈不上知情同意），
 * 但**不该被持久化**（审计要能长期保留、被他人查看）。
 */
const TEXT_BODY_KEY = /^(content|body|text|prompt|message|data|input)$/i;

/** 审计模式下，超过这个长度的字符串一律折成字符数（路径之类短串仍保留，便于回溯）。 */
const AUDIT_STRING_MAX = 40;

/**
 * 把参数折成可上屏的摘要。
 *
 * 两种模式，因为两者要的东西不同：
 * - `approval`（缺省）：给用户看，**必须能看清自己批准了什么**——正文截断到
 *   {@link ARG_SUMMARY_MAX} 字符后保留，敏感键替换成 `***`；
 * - `audit`：给日志看，**正文一律不入审计**——带正文的键折成字符数，其余超过
 *   {@link AUDIT_STRING_MAX} 的串同样折成字符数；敏感键仍然 `***`。
 *
 * **不递归太深**（只走两层）：参数可能很大，摘要本身不能成为新的内存问题。
 *
 * @param args - 原始参数。
 * @param mode - 用途（缺省 `approval`）。
 * @returns 摘要文本（永不包含完整密钥；审计模式下永不包含正文）。
 */
export type SummarizeMode = 'approval' | 'audit';

export function summarizeArgs(args: unknown, mode: SummarizeMode = 'approval'): string {
  const redact = (value: unknown, depth: number, key?: string): unknown => {
    if (depth > 2) return '[…]';
    if (mode === 'audit' && key !== undefined && TEXT_BODY_KEY.test(key)) {
      return '***(正文 ' + String(typeof value === 'string' ? value.length : 0) + ' 字符，不入审计)';
    }
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'string') {
        // 审批：截断到可上屏的长度（用户要看清楚自己批准了什么）；审计：正文一律只留长度，
        // 其余长串也折成字符数——审计文件的寿命比一次对话长得多，不该顺手存下用户内容。
        if (mode === 'audit' && value.length > AUDIT_STRING_MAX) return '***(正文 ' + String(value.length) + ' 字符)';
        return value.length > ARG_SUMMARY_MAX ? value.slice(0, ARG_SUMMARY_MAX) + '…' : value;
      }
      return value;
    }
    if (Array.isArray(value)) {
      return value.slice(0, 10).map((item) => redact(item, depth + 1, key));
    }
    const out: Record<string, unknown> = {};
    for (const [itemKey, item] of Object.entries(value as Record<string, unknown>)) {
      out[itemKey] = SECRET_KEY.test(itemKey) ? '***' : redact(item, depth + 1, itemKey);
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
 * @param options - 超时（默认 30s；可传数字，或每次请求时现算的函数）、id 生成（测试用）与订阅者出错时的日志口。
 * @returns 网关本体：既是 `ApprovalGate`，也能列待办、回应、订阅、清理。
 */
export function createApprovalGate(
  options: { timeoutMs?: number | (() => number); newId?: () => string; onError?: (message: string) => void } = {},
) {
  /** 每次请求现算超时：配置改了以后下一条确认立即生效，不必重启。 */
  const timeoutMsOf = (): number => {
    const raw = typeof options.timeoutMs === 'function' ? options.timeoutMs() : options.timeoutMs;
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : APPROVAL_TIMEOUT_MS;
  };
  const newId = options.newId ?? (() => crypto.randomUUID());
  const pending = new Map<string, Pending>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const listeners = new Set<ApprovalListener>();

  /** 清理一条：撤定时器 + 从队列移除。 */
  const drop = (id: string): void => {
    const timer = timers.get(id);
    if (timer !== undefined) clearTimeout(timer);
    timers.delete(id);
    pending.delete(id);
  };

  /**
   * 通知订阅者。
   *
   * 订阅者抛错**不能**把审批本身带崩：审批是关键路径，转发层坏掉最多是「卡片没发出去」，
   * 而本地界面照旧能看到这张卡。依次通知，单个失败只报给 onError。
   */
  const notify = (label: string, call: (listener: ApprovalListener) => void): void => {
    for (const listener of [...listeners]) {
      try {
        call(listener);
      } catch (error) {
        options.onError?.(
          '审批订阅者出错（' + label + '）：' + (error instanceof Error ? error.message : String(error)),
        );
      }
    }
  };

  const gate: ApprovalGate = {
    request({ riskLevel, tool, args, reason, signal, runId, sessionId }): Promise<ApprovalVerdict> {
      const id = newId();
      const timeoutMs = timeoutMsOf();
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
        ...(runId === undefined ? {} : { runId }),
        ...(sessionId === undefined ? {} : { sessionId }),
      };
      return new Promise<ApprovalVerdict>((resolve) => {
        const settle = (verdict: ApprovalVerdict): void => {
          // 一次性：第二个裁决（回应、超时、取消打架时）直接丢弃。
          if (!pending.has(id)) return;
          drop(id);
          signal?.removeEventListener('abort', onCancel);
          resolve(verdict);
          notify('settle', (listener) => listener.onSettle?.(id, verdict));
        };
        // 取消要能**立刻**把这条请求摘掉：否则界面上的卡片会挂到 30 秒超时，
        // 用户明明已经取消了这一轮，却还要再看一眼「要不要批准」。
        const onCancel = (): void => settle('cancelled');
        pending.set(id, { request, settle });
        timers.set(
          id,
          setTimeout(() => settle('timeout'), timeoutMs),
        );
        if (signal !== undefined) {
          if (signal.aborted) settle('cancelled');
          else signal.addEventListener('abort', onCancel, { once: true });
        }
        // 入队之后再通知：订阅者在回调里 respond / list 看到的一定是「已经挂着」的这条。
        // 已经取消的信号会在上面直接结算：那种请求不该再被广播出去（转发层会把卡片发出去、
        // 然后永远等不到第二次裁决）。
        if (pending.has(id)) notify('request', (listener) => listener.onRequest?.(request));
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
    /**
     * 订阅请求与裁决（M5 的审批转发在这里接上；可以多个订阅者）。
     *
     * @param listener - 回调集合。
     * @returns 取消订阅的函数（幂等）。
     */
    subscribe(listener: ApprovalListener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** 清空（卸载与测试用）：未回的请求一律按 timeout 收尾，避免调用方永远挂着。 */
    clear(): void {
      for (const id of [...pending.keys()]) pending.get(id)?.settle('timeout');
    },
  };
}
