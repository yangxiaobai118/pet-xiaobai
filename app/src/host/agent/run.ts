/**
 * 单轮 run 的事件流（M3-1）：把「一次性生成」包成方案 6.2 的 ChatEvent 序列。
 *
 * 现有生成路径（`chat.ts` / `whisper.ts`）只回一句最终文本，UI 拿不到增量、也取消不了；
 * 本文件是它们的**事件外壳**：起始 → 增量 → 用量 → 终止，失败按 6.2 的错误码收尾。
 *
 * 事件语义（M3 冻结）：
 * - 以 `start` 开头，随后是零到多个 `text-delta` / `usage`；
 * - **`done` 与 `error` 都是终止事件，且互斥**：用户取消或正常结束发 `done`，
 *   失败（含超时预算到点）发 `error` 后结束——消费者读到两者之一即可收尾，不必等后面的东西；
 * - 用户取消与超时都走同一条 abort 路径，但**语义不同**：取消发 `done{aborted}`（用户要的），
 *   超时发 `error{TIMEOUT}`（本该成功但没成功）。
 *
 * 不做的事：不拼 prompt、不选模型、不碰 HTTP/UI——生成内容由调用方以异步序列喂进来。
 * @module pet-xiaobai/src/host/agent/run
 */
import {
  DEFAULT_AGENT_BUDGETS,
  agentErrorCodeOf,
  isRetryableCode,
  type AgentBudgets,
  type ChatEvent,
} from './contracts.ts';
import { classifyModelFailure } from '../llm-failure.ts';
import type { RunHandle, RunStore } from './run-store.ts';

/** 生成侧交给 run 的一块内容。 */
export type TurnChunk =
  /** 一段正文增量。 */
  | { readonly delta: string }
  /** 上游报的用量（可选）。 */
  | { readonly usage: { readonly inputTokens: number; readonly outputTokens: number } };

/** 一次单轮 run 的输入。 */
export interface RunTurnInput {
  /** run 账本。 */
  readonly runs: RunStore;
  /** 所属会话。 */
  readonly sessionId: string;
  /** 模型标识（展示与审计用）。 */
  readonly model: string;
  /**
   * 产出内容：拿到取消信号后返回异步序列。
   *
   * 实现方必须听 `signal`（6.1 第 2 条：不接收 signal 的调用视为缺陷），
   * 否则取消只能让事件流提前收尾，真实的生成仍在跑。
   */
  readonly produce: (signal: AbortSignal) => AsyncIterable<TurnChunk>;
  /** 预算表（6.6）；缺省用默认值，测试可把单轮预算调到很小。 */
  readonly budgets?: AgentBudgets;
  /** 注入时钟与定时器（测试用）；缺省用全局的。 */
  readonly now?: () => number;
  /**
   * 终止时的审计回调（8.5 硬规则 6 的接缝）：无论成功、失败还是取消都调一次，带耗时与用量。
   *
   * M3-1 只把它接到内存与日志行；M3-3 换成 JSONL 审计文件时，这个签名不变。
   */
  readonly onAudit?: (line: RunAuditLine) => void;
}

/** 一条 run 的审计事实：谁、做了什么、结果如何、花了多久（8.5 硬规则 6）。 */
export interface RunAuditLine {
  /** run 身份。 */
  readonly runId: string;
  /** 所属会话。 */
  readonly sessionId: string;
  /** 模型标识。 */
  readonly model: string;
  /** 终态。 */
  readonly status: 'done' | 'failed' | 'aborted';
  /** 终止原因（成功时）。 */
  readonly finishReason?: string;
  /** 错误码（失败时）。 */
  readonly errorCode?: string;
  /** 中止原因（取消/超时）。 */
  readonly abortReason?: 'user' | 'timeout';
  /** 总耗时（ms）。 */
  readonly durationMs: number;
  /** 用量；上游没报时 `known` 为 false。 */
  readonly usage: { inputTokens: number; outputTokens: number; known: boolean };
}

/**
 * 跑一轮：产出一条 {@link ChatEvent} 序列。
 *
 * @param input - 会话、模型、内容生产者与预算。
 * @returns 事件流；以 `done` 或 `error` 结束（互斥）。
 */
export async function* runTurn(input: RunTurnInput): AsyncGenerator<ChatEvent> {
  const budgets = input.budgets ?? DEFAULT_AGENT_BUDGETS;
  const run: RunHandle = input.runs.start({
    sessionId: input.sessionId,
    model: input.model,
    ...(input.now === undefined ? {} : { now: input.now() }),
  });

  /** 终止时给审计回调一份事实（8.5 硬规则 6）：谁、做了什么、结果如何、花了多久。 */
  const emitAudit = (): void => {
    if (input.onAudit === undefined) return;
    const record = run.record();
    input.onAudit({
      runId: record.runId,
      sessionId: record.sessionId,
      model: record.model,
      status: record.status === 'done' ? 'done' : record.status === 'aborted' ? 'aborted' : 'failed',
      ...(record.finishReason === undefined ? {} : { finishReason: record.finishReason }),
      ...(record.errorCode === undefined ? {} : { errorCode: record.errorCode }),
      ...(record.abortReason === undefined ? {} : { abortReason: record.abortReason }),
      durationMs: (record.endedAt ?? Date.now()) - record.startedAt,
      usage: record.usage,
    });
  };

  yield { type: 'start', runId: run.runId, model: input.model };

  // 6.6：单轮总时长到点强制中止。clearTimeout 在 finally 里——正常结束也必须清，否则进程退不掉。
  const deadline = setTimeout(() => input.runs.timeout(run.runId), budgets.runTimeoutMs);

  try {
    // 取消可能发生在 start 与第一次取块之间（用户点得很快）：此时不能进 produce——
    // 已经在等 abort 事件的实现会错过那次事件，永远等下去。
    const early = run.record();
    if (early.status === 'aborted') {
      emitAudit();
      yield cancelEvent(early.abortReason);
      return;
    }
    for await (const chunk of input.produce(run.signal)) {
      if ('usage' in chunk) {
        run.setUsage(chunk.usage);
        yield { type: 'usage', inputTokens: chunk.usage.inputTokens, outputTokens: chunk.usage.outputTokens };
        continue;
      }
      if (chunk.delta === '') continue;
      yield { type: 'text-delta', delta: chunk.delta };
    }
  } catch (error) {
    // 中止优先：取消/超时期间生成侧往往以 AbortError 收场，那是中止的副产品，不是失败原因。
    const aborted = run.record();
    if (aborted.status === 'aborted') {
      emitAudit();
      yield cancelEvent(aborted.abortReason);
      return;
    }
    const code = agentErrorCodeOf(classifyModelFailure(error));
    run.fail(code);
    emitAudit();
    yield {
      type: 'error',
      code,
      message: error instanceof Error ? error.message : String(error),
      retryable: isRetryableCode(code),
    };
    return;
  } finally {
    clearTimeout(deadline);
  }

  // 正常走完：若期间已被取消/超时，按中止语义收尾（上游可能不抛错，只是提前结束）。
  const finished = run.record();
  if (finished.status === 'aborted') {
    emitAudit();
    yield cancelEvent(finished.abortReason);
    return;
  }
  run.finish('stop');
  emitAudit();
  // 上游没报用量就不发明细事件（账本里 usage.known 仍是 false）——不伪造 0 个 token。
  yield { type: 'done', finishReason: 'stop' };
}

/**
 * 中止的终止事件：取消 → `done{aborted}`；超时 → `error{TIMEOUT}`。
 *
 * 为什么不统一：用户点「停止」不是故障，弹错误框只会让人以为出问题了；
 * 而预算到点是「本该成功但没成功」，必须让上层看到失败。
 *
 * @param reason - 中止原因。
 * @returns 终止事件。
 */
function cancelEvent(reason: 'user' | 'timeout' | undefined): ChatEvent {
  if (reason === 'timeout') {
    return { type: 'error', code: 'TIMEOUT', message: '本轮运行超过预算，已中止', retryable: false };
  }
  return { type: 'done', finishReason: 'aborted' };
}
