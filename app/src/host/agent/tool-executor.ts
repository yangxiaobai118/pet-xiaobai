/**
 * 工具执行器（M3-2）：把「一次工具调用」做成一件事——限时、截断、可取消、要审批就审批。
 *
 * 方案 6.4 的 ToolExecutor 与 6.6 的预算规则在这里合成一处：
 * - 单次超时（默认 60s；MCP 首启 20s）：到点 `AbortSignal` 中止，返回 `TOOL_FAILED`，**写操作不重试**；
 * - 结果截断（8KB / 200 行）并置 `truncated`；
 * - 并发：只读 4 路、写操作串行（避免竞态与上下文错乱）；
 * - 审批：L2/L3 且输入不是 trusted 时必须走 {@link ApprovalGate}，被拒/超时都不执行。
 *
 * 不注册工具（归 ./tool-registry），不拼 prompt、不碰 HTTP：执行器只认「引用 + 参数 + 上下文」。
 * @module pet-xiaobai/src/host/agent/tool-executor
 */
import {
  DEFAULT_AGENT_BUDGETS,
  mayRunWithoutApproval,
  truncateToolResult,
  type AgentBudgets,
  type AgentErrorCode,
  type ApprovalGate,
  type Origin,
  type ToolContext,
  type ToolRef,
  type ToolResult,
} from './contracts.ts';
import { classifyModelFailure } from '../llm-failure.ts';
import { summarizeArgs } from './approval-gate.ts';
import { resolvePermission, type ToolPermissions } from './tool-permissions.ts';
import type { RegisteredTool, ToolRegistry } from './tool-registry.ts';
import type { AuditSink } from './audit.ts';

/** 工具实现：拿到参数与上下文，返回正文（或抛错）。 */
export type ToolHandler = (args: unknown, ctx: ToolContext) => Promise<string> | string;

/** 执行器里注册的实现表：引用 → 处理函数。 */
export interface ToolImplementation {
  /** 实现体。 */
  readonly run: ToolHandler;
}

/** 一次执行请求。 */
export interface ExecuteInput {
  /** 要调用的工具。 */
  readonly ref: ToolRef;
  /** 参数（形状由工具自己校验；执行器只保证超时/截断/并发/审批）。 */
  readonly args: unknown;
  /** 所属会话与 run。 */
  readonly sessionId: string;
  /** 所属 run。 */
  readonly runId: string;
  /** 本次调用 id（与事件里的 callId 对应）。 */
  readonly callId: string;
  /** 触发这次调用的输入来源（8.5 硬规则 2 靠它判要不要审批）。 */
  readonly inputOrigin: Origin;
  /** 取消信号：run 被取消时工具必须停。 */
  readonly signal: AbortSignal;
  /** 人工确认网关；缺省视为「无人可确认」——需要审批的调用会被拒。 */
  readonly approval?: ApprovalGate;
}

/** 执行器的依赖。 */
export interface ToolExecutorDeps {
  /** 工具清单。 */
  readonly registry: ToolRegistry;
  /** 实现表：引用 → 处理函数。 */
  readonly implementations: ReadonlyMap<ToolRef, ToolImplementation>;
  /** 预算表；缺省 6.6 的默认值。 */
  readonly budgets?: AgentBudgets;
  /** 注入时钟（测试用）。 */
  readonly now?: () => number;
  /**
   * 审计落点（8.5 硬规则 6）：每次执行写一条「谁 / 做了什么 / 依据什么 / 结果」。
   * 参数只写摘要（脱敏），正文与密钥永不入审计。
   */
  readonly audit?: AuditSink;
  /**
   * 按引用覆盖风险等级 / 免审白名单（P3，配置项 `main.mcp.permissions`）。
   *
   * 缺省 = 完全按注册表裁定的风险，行为与加这个口子之前一致。
   */
  readonly permissions?: ToolPermissions;
  /**
   * 用户显式打开的「IM 里只读 MCP 工具免审」：每次调用现读（配置保存后下一条生效）。
   *
   * 只对 `origin === 'mcp'`、服务器声明 `readOnlyHint=true`（且未声明 `destructiveHint=true`）、
   * 风险仍不高于 L2、来源为 `channel` 的调用放行；配置覆盖成 L3 时尊重覆盖。
   */
  readonly readOnlyAutoApprove?: () => boolean;
}

/** 并发闸门：只读与写各一条队列。 */
interface Lanes {
  /** 只读在跑的数量。 */
  readonly reads: { count: number; waiters: Array<() => void> };
  /** 写操作串行链。 */
  readonly writes: { busy: boolean; waiters: Array<() => void> };
}

/** 造执行器。 */
export function createToolExecutor(deps: ToolExecutorDeps) {
  const budgets = deps.budgets ?? DEFAULT_AGENT_BUDGETS;
  const now = deps.now ?? Date.now;
  const lanes: Lanes = {
    reads: { count: 0, waiters: [] },
    writes: { busy: false, waiters: [] },
  };

  /** 等一个只读车位。 */
  const acquireRead = async (signal: AbortSignal): Promise<void> => {
    if (lanes.reads.count < budgets.readConcurrency) {
      lanes.reads.count += 1;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const waiter = () => {
        signal.removeEventListener('abort', onAbort);
        lanes.reads.count += 1;
        resolve();
      };
      const onAbort = () => {
        const index = lanes.reads.waiters.indexOf(waiter);
        if (index >= 0) lanes.reads.waiters.splice(index, 1);
        reject(new Error('aborted while waiting for a read slot'));
      };
      lanes.reads.waiters.push(waiter);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  };

  /** 还一个只读车位，唤醒下一个。 */
  const releaseRead = (): void => {
    lanes.reads.count -= 1;
    const next = lanes.reads.waiters.shift();
    if (next) next();
  };

  /** 取写锁（串行）。 */
  const acquireWrite = async (signal: AbortSignal): Promise<void> => {
    if (!lanes.writes.busy) {
      lanes.writes.busy = true;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const waiter = () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        const index = lanes.writes.waiters.indexOf(waiter);
        if (index >= 0) lanes.writes.waiters.splice(index, 1);
        reject(new Error('aborted while waiting for the write lane'));
      };
      lanes.writes.waiters.push(waiter);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  };

  /** 放写锁。 */
  const releaseWrite = (): void => {
    const next = lanes.writes.waiters.shift();
    if (next) {
      next();
      return;
    }
    lanes.writes.busy = false;
  };

  /**
   * 执行一次工具调用。
   *
   * 失败语义：未注册 → `TOOL_FAILED`；需要审批但被拒 → `APPROVAL_REJECTED`（不执行）；
   * 审批超时同样不执行；超时/取消/实现抛错 → `TOOL_FAILED`。**永不重试**（6.6：写操作不重试）。
   *
   * @param input - 调用请求。
   * @returns 统一形状的执行结果。
   */
  async function execute(input: ExecuteInput): Promise<ToolResult> {
    const startedAt = now();
    /** 审批结果（要过审批时记录，审计里要能看出「依据什么授权」）。 */
    let approvalVerdict: 'approved' | 'denied' | 'timeout' | 'cancelled' | undefined;
    /** 真正弹过确认时的裁决：随结果带回，供上层把「拒绝 / 超时 / 取消」分别告诉模型。 */
    let approvalOutcome: 'approved' | 'denied' | 'timeout' | 'cancelled' | undefined;
    const done = (patch: Partial<ToolResult> & Pick<ToolResult, 'ok' | 'content'>): ToolResult => {
      const result: ToolResult = {
        truncated: false,
        durationMs: now() - startedAt,
        ...(approvalOutcome === undefined ? {} : { approval: approvalOutcome }),
        ...patch,
      };
      deps.audit?.write({
        ts: startedAt,
        sessionId: input.sessionId,
        runId: input.runId,
        action: 'tool',
        tool: input.ref,
        // 审计模式：正文一律不入审计（只留字符数），密钥仍是 ***
        argsSummary: summarizeArgs(input.args, 'audit'),
        inputOrigin: input.inputOrigin,
        ...(approvalVerdict === undefined ? {} : { approval: approvalVerdict }),
        ok: result.ok,
        ...(result.errorCode === undefined ? {} : { reason: result.errorCode }),
        durationMs: result.durationMs,
      });
      return result;
    };

    const info: RegisteredTool | undefined = deps.registry.resolve(input.ref);
    if (info === undefined) {
      return done({ ok: false, content: '', errorCode: 'TOOL_FAILED' as AgentErrorCode });
    }
    const implementation = deps.implementations.get(input.ref);
    if (implementation === undefined) {
      return done({ ok: false, content: '', errorCode: 'TOOL_FAILED' as AgentErrorCode });
    }

    // 风险等级与免审白名单：配置覆盖优先，其余照注册表裁定（P3）。
    // 免审只对 L0/L1 生效——写操作哪怕配了 allow 也照旧走人工确认（见 resolvePermission）。
    const effective = resolvePermission(deps.permissions?.(input.ref), info.riskLevel);
    // 用户显式打开的「IM 只读工具免审」：只信服务器声明的 readOnlyHint（未声明 destructiveHint），
    // 只放行 IM 来源（channel），且不越过用户把风险覆盖成 L3 的决定。
    const readOnlyAutoApproved =
      deps.readOnlyAutoApprove?.() === true &&
      info.origin === 'mcp' &&
      info.readOnlyHint === true &&
      effective.riskLevel <= 2 &&
      input.inputOrigin === 'channel';
    // 8.5 硬规则 2：L2/L3 且输入不可信 → 必须人工确认；无人可确认时按拒绝处理（fail closed）。
    if (!effective.allowed && !readOnlyAutoApproved && !mayRunWithoutApproval(effective.riskLevel, input.inputOrigin)) {
      const gate = input.approval;
      if (gate === undefined) {
        // 无人可确认 = 拒绝（fail closed）：审计里也要能看出是「没有审批通道」而不是「用户拒绝」。
        approvalVerdict = 'denied';
        return done({ ok: false, content: '', errorCode: 'APPROVAL_REJECTED' as AgentErrorCode });
      }
      const verdict = await gate.request({
        riskLevel: effective.riskLevel,
        tool: input.ref,
        args: input.args,
        // 说清「为什么要确认」：来源不是本机键盘。IM 里用户明明发了消息，写成「不是用户
        // 直接输入」会让人以为系统没认出他；「不是本机键盘输入」才是准确的原因。风险等级
        // 已经在卡片标题里，不在这里重复。
        reason: '本次输入不是本机键盘输入（可能来自 IM、粘贴等入口）',
        signal: input.signal,
        // run / 会话身份要进请求：远程通道（助理）靠它认领「这一条是不是我这一轮的」，
        // 本机对话与助理对话可能同时在等审批。
        runId: input.runId,
        sessionId: input.sessionId,
      });
      approvalVerdict = verdict;
      approvalOutcome = verdict;
      // 取消不是「用户拒绝」：审计里要能分开看，调用方也该按 ABORTED 处理
      if (verdict === 'cancelled') {
        return done({ ok: false, content: '', errorCode: 'ABORTED' as AgentErrorCode });
      }
      if (verdict !== 'approved') {
        return done({ ok: false, content: '', errorCode: 'APPROVAL_REJECTED' as AgentErrorCode });
      }
    }

    if (input.signal.aborted) return done({ ok: false, content: '', errorCode: 'ABORTED' as AgentErrorCode });

    // 6.6 并发：只读 4 路、写操作串行。
    const lane = info.readOnly ? 'read' : 'write';
    try {
      if (lane === 'read') await acquireRead(input.signal);
      else await acquireWrite(input.signal);
    } catch {
      return done({ ok: false, content: '', errorCode: 'ABORTED' as AgentErrorCode });
    }

    const controller = new AbortController();
    const onOuterAbort = (): void => controller.abort();
    input.signal.addEventListener('abort', onOuterAbort, { once: true });
    // 单次超时：MCP 首启比常规调用宽（6.6）。
    const timeoutMs = info.origin === 'mcp' ? budgets.mcpFirstStartMs : budgets.toolTimeoutMs;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const ctx: ToolContext = {
      sessionId: input.sessionId,
      runId: input.runId,
      callId: input.callId,
      agentId: 'default',
      riskLevel: effective.riskLevel,
      signal: controller.signal,
      deadline: startedAt + timeoutMs,
      approval: input.approval ?? { request: async () => 'denied' },
    };

    try {
      const content = await Promise.race([
        Promise.resolve(implementation.run(input.args, ctx)),
        // 超时/取消时让实现自己也能看到 signal；这里的 race 只是兜底（实现不听话也不会挂住调用方）。
        new Promise<never>((_resolve, reject) => {
          const fail = (): void => reject(new Error(controller.signal.reason ?? 'aborted'));
          if (controller.signal.aborted) fail();
          else controller.signal.addEventListener('abort', fail, { once: true });
        }),
      ]);
      const text = typeof content === 'string' ? content : String(content);
      const cut = truncateToolResult(text, budgets);
      return done({ ok: true, content: cut.text, truncated: cut.truncated });
    } catch (error) {
      const code = toolErrorCodeOf(error, controller.signal.aborted);
      return done({ ok: false, content: '', errorCode: code });
    } finally {
      clearTimeout(timer);
      input.signal.removeEventListener('abort', onOuterAbort);
      if (lane === 'read') releaseRead();
      else releaseWrite();
    }
  }

  return { execute, budgets };
}

/**
 * 工具失败 → 6.2 错误码。
 *
 * 与模型失败不同：工具层的超时/取消**一律 TOOL_FAILED**（6.6 的语义是「这次工具没成」），
 * 只有实现自己抛出带鉴权语义的错误时才映射成上游错误码——避免把工具问题说成模型问题。
 *
 * @param error - 实现抛出的错误。
 * @param aborted - 是否因超时/取消中止。
 * @returns 6.2 错误码。
 */
function toolErrorCodeOf(error: unknown, aborted: boolean): AgentErrorCode {
  if (aborted) return 'TOOL_FAILED';
  const code = classifyModelFailure(error);
  if (code === 'auth') return 'AUTH_INVALID';
  if (code === 'rate-limit') return 'RATE_LIMIT';
  return 'TOOL_FAILED';
}
