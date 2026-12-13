/**
 * run 注册表（M3-1）：一次「生成任务」的身份、状态、取消信号与用量。
 *
 * 方案 6.5 要求 `sendMessage` 返回 runId、`cancelRun(runId)` 能取消、`getRunStatus(runId)` 能查；
 * 6.2 的 `error` 事件要求错误码，M3 验收要求「取消 1s 内生效且无残留」「单轮 run 的 token 与耗时
 * 可从审计回溯」。这些都需要一个**进程内的 run 账本**——它就是本文件。
 *
 * 必须始终成立：
 * - 每个 run 自带一个 `AbortSignal`，取消只经 {@link RunStore.cancel} / {@link RunStore.timeout}；
 * - 终态（done / failed / aborted）一经写入就不可再改，重复取消是幂等的 no-op；
 * - 账本只留最近 {@link RUN_KEEP_LIMIT} 条，常驻进程不会慢慢涨。
 * @module pet-xiaobai/src/host/agent/run-store
 */
import type { AgentErrorCode, FinishReason } from './contracts.ts';

/** 一轮 run 的状态机（6.5 的 RunStatus）。 */
export type RunStatus = 'running' | 'waiting-approval' | 'done' | 'failed' | 'aborted';

/** 中止原因：决定这一轮算「用户取消」还是「超时失败」。 */
export type AbortReason = 'user' | 'timeout';

/** 一次 run 的用量；未知时 `known` 为 false（不伪造 0 个 token）。 */
export interface RunUsage {
  /** 输入 token 数。 */
  readonly inputTokens: number;
  /** 输出 token 数。 */
  readonly outputTokens: number;
  /** 上游是否真的报了用量。 */
  readonly known: boolean;
}

/** 对外的 run 快照（审计与 `getRunStatus` 用）。 */
export interface RunRecord {
  /** run 身份（uuid）。 */
  readonly runId: string;
  /** 所属会话。 */
  readonly sessionId: string;
  /** 模型标识（展示用）。 */
  readonly model: string;
  /** 开始时刻（epoch ms）。 */
  readonly startedAt: number;
  /** 结束时刻；未结束为 undefined。 */
  readonly endedAt?: number;
  /** 当前状态。 */
  readonly status: RunStatus;
  /** 成功结束时的终止原因。 */
  readonly finishReason?: FinishReason;
  /** 失败时的错误码。 */
  readonly errorCode?: AgentErrorCode;
  /** 中止原因；只有 aborted 状态有。 */
  readonly abortReason?: AbortReason;
  /** 用量。 */
  readonly usage: RunUsage;
}

/** 账本默认保留的 run 条数。 */
export const RUN_KEEP_LIMIT = 200;

/** 一次 run 的句柄：状态写入都经它，避免调用方直接改内部记录。 */
export interface RunHandle {
  /** run 身份。 */
  readonly runId: string;
  /** 取消信号：生成循环与工具执行都必须听它。 */
  readonly signal: AbortSignal;
  /** 读当前快照。 */
  record(): RunRecord;
  /**
   * 写入用量（上游报了才写；没报就保持 `known: false`）。
   * @param usage - 输入/输出 token 数。
   */
  setUsage(usage: { inputTokens: number; outputTokens: number }): void;
  /**
   * 进入「等待审批」状态（6.5 的 waiting-approval）。只能由 running 进入。
   */
  waitApproval(): void;
  /**
   * 审批结束、回到 running。
   */
  resume(): void;
  /**
   * 正常结束。
   * @param finishReason - 终止原因。
   */
  finish(finishReason: FinishReason): void;
  /**
   * 失败结束。
   * @param code - 6.2 错误码。
   */
  fail(code: AgentErrorCode): void;
}

/** 内部可变记录。 */
interface MutableRun {
  runId: string;
  sessionId: string;
  model: string;
  startedAt: number;
  endedAt?: number;
  status: RunStatus;
  finishReason?: FinishReason;
  errorCode?: AgentErrorCode;
  abortReason?: AbortReason;
  usage: RunUsage;
  controller: AbortController;
}

/** 终态不可再写。 */
function isTerminal(status: RunStatus): boolean {
  return status === 'done' || status === 'failed' || status === 'aborted';
}

/** 把内部记录转成对外的只读快照（深拷贝嵌套字段，调用方改了也不影响账本）。 */
function snapshot(run: MutableRun): RunRecord {
  return {
    runId: run.runId,
    sessionId: run.sessionId,
    model: run.model,
    startedAt: run.startedAt,
    ...(run.endedAt === undefined ? {} : { endedAt: run.endedAt }),
    status: run.status,
    ...(run.finishReason === undefined ? {} : { finishReason: run.finishReason }),
    ...(run.errorCode === undefined ? {} : { errorCode: run.errorCode }),
    ...(run.abortReason === undefined ? {} : { abortReason: run.abortReason }),
    usage: { ...run.usage },
  };
}

/**
 * 进程内的 run 账本。
 *
 * 字段初始化器会被 es2020 目标降级成 `_defineProperty(...)`（宿主产物不许拖进
 * @oxc-project/runtime），故按本仓库 store 的惯例：声明留类型，值在构造函数里给。
 */
export class RunStore {
  /** runId → 内部记录（插入顺序即开始顺序）。 */
  declare private readonly runs: Map<string, MutableRun>;
  /** 保留上限。 */
  declare private readonly keepLimit: number;
  /** 生成 runId 的方式；测试可注入确定性 id。 */
  declare private readonly newId: () => string;

  /**
   * @param options - `keepLimit` 覆盖保留条数；`newId` 覆盖 id 生成（测试用）。
   */
  constructor(options: { keepLimit?: number; newId?: () => string } = {}) {
    this.runs = new Map();
    this.keepLimit = options.keepLimit ?? RUN_KEEP_LIMIT;
    this.newId = options.newId ?? (() => crypto.randomUUID());
  }

  /**
   * 开一轮 run。
   *
   * @param input - 会话、模型与（可选）起始时刻。
   * @returns run 句柄：状态写入与取消信号都从这里拿。
   */
  start(input: { sessionId: string; model: string; now?: number }): RunHandle {
    const runId = this.newId();
    const run: MutableRun = {
      runId,
      sessionId: input.sessionId,
      model: input.model,
      startedAt: input.now ?? Date.now(),
      status: 'running',
      usage: { inputTokens: 0, outputTokens: 0, known: false },
      controller: new AbortController(),
    };
    this.runs.set(runId, run);
    this.prune();
    return this.handleOf(run);
  }

  /**
   * 查一轮 run 的快照。
   *
   * @param runId - run 身份。
   * @returns 快照；未知 runId 返回 undefined（调用方按 unknown-run 处理）。
   */
  get(runId: string): RunRecord | undefined {
    const run = this.runs.get(runId);
    return run === undefined ? undefined : snapshot(run);
  }

  /**
   * 列出全部 run 快照（审计与排障用；不含事件内容）。
   * @returns 按开始顺序排列的快照。
   */
  list(): RunRecord[] {
    return [...this.runs.values()].map(snapshot);
  }

  /**
   * 用户取消（M3 验收：1s 内生效且无残留）。
   *
   * 幂等：终态再取消返回 false，不改状态、不重复 abort。
   *
   * @param runId - run 身份。
   * @returns 这次调用是否真的中止了一轮在跑的 run。
   */
  cancel(runId: string): boolean {
    return this.abort(runId, 'user');
  }

  /**
   * 超时中止（6.6 的单轮总时长）。与用户取消共用中止路径，但原因不同——
   * 上层据此决定发 `done{aborted}` 还是 `error{TIMEOUT}`。
   *
   * @param runId - run 身份。
   * @returns 这次调用是否真的中止了一轮在跑的 run。
   */
  timeout(runId: string): boolean {
    return this.abort(runId, 'timeout');
  }

  /** 清空账本（测试与卸载用）。 */
  clear(): void {
    this.runs.clear();
  }

  /** 真正的中止：只在非终态时生效。 */
  private abort(runId: string, reason: AbortReason): boolean {
    const run = this.runs.get(runId);
    if (run === undefined || isTerminal(run.status)) return false;
    run.status = 'aborted';
    run.abortReason = reason;
    run.endedAt = Date.now();
    run.controller.abort();
    return true;
  }

  /** 超出保留上限时从最早的开始丢（终态优先，避免把在跑的丢掉）。 */
  private prune(): void {
    if (this.runs.size <= this.keepLimit) return;
    for (const [runId, run] of this.runs) {
      if (this.runs.size <= this.keepLimit) return;
      if (isTerminal(run.status)) this.runs.delete(runId);
    }
    // 全是未结束的：仍然按最早的丢，避免无界增长（在跑的会被 abort，上层拿到取消信号）。
    for (const [runId, run] of this.runs) {
      if (this.runs.size <= this.keepLimit) return;
      run.controller.abort();
      this.runs.delete(runId);
    }
  }

  /** 造句柄：所有写入都走这里，外部拿不到 MutableRun。 */
  private handleOf(run: MutableRun): RunHandle {
    return {
      runId: run.runId,
      signal: run.controller.signal,
      record: () => snapshot(run),
      setUsage(usage) {
        if (isTerminal(run.status)) return;
        run.usage = { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, known: true };
      },
      waitApproval() {
        if (run.status === 'running') run.status = 'waiting-approval';
      },
      resume() {
        if (run.status === 'waiting-approval') run.status = 'running';
      },
      finish(finishReason) {
        if (isTerminal(run.status)) return;
        run.status = 'done';
        run.finishReason = finishReason;
        run.endedAt = Date.now();
      },
      fail(code) {
        if (isTerminal(run.status)) return;
        run.status = 'failed';
        run.errorCode = code;
        run.endedAt = Date.now();
      },
    };
  }
}
