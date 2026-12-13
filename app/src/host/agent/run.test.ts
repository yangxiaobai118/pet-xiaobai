/**
 * run 账本与单轮事件流的契约测试（M3-1）。
 *
 * 钉的是 M3 自己那几条验收：取消幂等且 1s 内生效、终态不可改、用量不伪造、
 * 事件以 `done`/`error` 互斥收尾、超时算失败而取消不算失败。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_AGENT_BUDGETS, withBudgets } from './contracts.ts';
import { runTurn, type TurnChunk } from './run.ts';
import { RUN_KEEP_LIMIT, RunStore } from './run-store.ts';

/** 确定性 id：用例里断言 runId 用。 */
function counterIds(): () => string {
  let n = 0;
  return () => 'run-' + ++n;
}

/** 手动推进的异步序列：测试控制产出节奏与取消。 */
function controlledProduce() {
  const queue: TurnChunk[] = [];
  let wake: (() => void) | undefined;
  let done = false;
  const push = (chunk: TurnChunk) => {
    queue.push(chunk);
    wake?.();
  };
  const finish = () => {
    done = true;
    wake?.();
  };
  return {
    push,
    finish,
    produce: (signal: AbortSignal) =>
      (async function* () {
        for (;;) {
          if (queue.length > 0) {
            yield queue.shift()!;
            continue;
          }
          if (done || signal.aborted) return;
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
      })(),
  };
}

/** 一个永不产出、只等取消的生产者（模拟「模型还在排队」）。 */
function pendingProducer(signal: AbortSignal): AsyncIterable<TurnChunk> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<TurnChunk> {
      return {
        async next(): Promise<IteratorResult<TurnChunk>> {
          if (!signal.aborted) {
            await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
          }
          return { done: true, value: undefined };
        },
      };
    },
  };
}

/** 一上来就抛错的生产者（模拟鉴权/限流失败）。 */
function throwingProducer(error: Error): AsyncIterable<TurnChunk> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<TurnChunk> {
      return {
        next(): Promise<IteratorResult<TurnChunk>> {
          return Promise.reject(error);
        },
      };
    },
  };
}

/** 收集整个事件流。 */
async function collect(stream: AsyncIterable<unknown>): Promise<Array<Record<string, unknown>>> {
  const events: Array<Record<string, unknown>> = [];
  for await (const event of stream) events.push(event as Record<string, unknown>);
  return events;
}

describe('RunStore —— 状态机与取消', () => {
  test('start 后是 running，账本能查到同一份快照', () => {
    const runs = new RunStore({ newId: counterIds() });
    const run = runs.start({ sessionId: 's1', model: 'm', now: 1000 });
    assert.equal(run.runId, 'run-1');
    assert.equal(run.record().status, 'running');
    assert.equal(run.record().startedAt, 1000);
    assert.equal(run.record().usage.known, false, '默认不伪造成 0 个 token');
    assert.deepEqual(runs.get('run-1'), run.record());
  });

  test('取消：signal 立即 abort、状态变 aborted、原因记 user、幂等', () => {
    const runs = new RunStore({ newId: counterIds() });
    const run = runs.start({ sessionId: 's1', model: 'm' });
    assert.equal(run.signal.aborted, false);
    assert.equal(runs.cancel(run.runId), true);
    assert.equal(run.signal.aborted, true, '生成侧必须能立刻看到信号');
    assert.equal(run.record().status, 'aborted');
    assert.equal(run.record().abortReason, 'user');
    assert.equal(runs.cancel(run.runId), false, '重复取消是 no-op');
  });

  test('超时与取消共用中止路径，但原因不同', () => {
    const runs = new RunStore({ newId: counterIds() });
    const run = runs.start({ sessionId: 's1', model: 'm' });
    assert.equal(runs.timeout(run.runId), true);
    assert.equal(run.record().abortReason, 'timeout');
    assert.equal(runs.cancel(run.runId), false, '已中止的 run 不会再被取消');
  });

  test('终态不可改：done/failed 之后写用量、改状态、再取消都无效', () => {
    const runs = new RunStore({ newId: counterIds() });
    const done = runs.start({ sessionId: 's1', model: 'm' });
    done.finish('stop');
    done.setUsage({ inputTokens: 99, outputTokens: 99 });
    done.fail('PROVIDER_ERROR');
    assert.equal(done.record().status, 'done');
    assert.equal(done.record().finishReason, 'stop');
    assert.equal(done.record().usage.known, false, '终态后写用量必须被忽略');

    const failed = runs.start({ sessionId: 's1', model: 'm' });
    failed.fail('AUTH_INVALID');
    failed.finish('stop');
    assert.equal(failed.record().status, 'failed');
    assert.equal(failed.record().errorCode, 'AUTH_INVALID');
  });

  test('等待审批与恢复：只有 running ↔ waiting-approval 之间的迁移', () => {
    const runs = new RunStore({ newId: counterIds() });
    const run = runs.start({ sessionId: 's1', model: 'm' });
    run.waitApproval();
    assert.equal(run.record().status, 'waiting-approval');
    run.resume();
    assert.equal(run.record().status, 'running');
    run.finish('stop');
    run.waitApproval();
    assert.equal(run.record().status, 'done', '终态不会被等待审批覆盖');
  });

  test('账本有上限：超出后丢最早的终态 run，不会无界增长', () => {
    const runs = new RunStore({ keepLimit: 3, newId: counterIds() });
    const first = runs.start({ sessionId: 's', model: 'm' });
    first.finish('stop');
    for (let i = 0; i < 5; i += 1) {
      runs.start({ sessionId: 's', model: 'm' }).finish('stop');
    }
    assert.equal(runs.list().length, 3);
    assert.equal(runs.get(first.runId), undefined, '最早的终态 run 应被清出');
  });

  test('默认保留上限是 200', () => {
    assert.equal(RUN_KEEP_LIMIT, 200);
  });
});

describe('runTurn —— 事件流', () => {
  test('正常结束：start → text-delta* → usage → done(stop)', async () => {
    const runs = new RunStore({ newId: counterIds() });
    const events = await collect(
      runTurn({
        runs,
        sessionId: 's1',
        model: 'fake',
        produce: () =>
          (async function* () {
            yield { delta: '你' };
            yield { delta: '好' };
            yield { usage: { inputTokens: 12, outputTokens: 3 } };
          })(),
      }),
    );
    assert.deepEqual(
      events.map((e) => e.type),
      ['start', 'text-delta', 'text-delta', 'usage', 'done'],
    );
    assert.equal(events[0]!.runId, 'run-1');
    assert.equal(events[1]!.delta, '你');
    assert.deepEqual(events[3], { type: 'usage', inputTokens: 12, outputTokens: 3 });
    assert.deepEqual(events[4], { type: 'done', finishReason: 'stop' });
    const record = runs.get('run-1')!;
    assert.equal(record.status, 'done');
    assert.equal(record.finishReason, 'stop');
    assert.deepEqual(record.usage, { inputTokens: 12, outputTokens: 3, known: true });
    assert.ok(record.endedAt !== undefined, '审计要能看到耗时');
  });

  test('空增量不发事件（上游的 keep-alive 块不该进 UI）', async () => {
    const runs = new RunStore({ newId: counterIds() });
    const events = await collect(
      runTurn({
        runs,
        sessionId: 's1',
        model: 'm',
        produce: () =>
          (async function* () {
            yield { delta: '' };
            yield { delta: 'x' };
          })(),
      }),
    );
    assert.deepEqual(
      events.map((e) => e.type),
      ['start', 'text-delta', 'done'],
    );
  });

  test('用户取消：done(aborted)，且账本原因记 user（不弹错误框）', async () => {
    const runs = new RunStore({ newId: counterIds() });
    const controlled = controlledProduce();
    const iterator = runTurn({ runs, sessionId: 's1', model: 'm', produce: controlled.produce });
    // 先拿到 start，再取消
    const first = await iterator.next();
    assert.equal((first.value as { type: string }).type, 'start');
    controlled.push({ delta: '一' });
    const second = await iterator.next();
    assert.deepEqual(second.value, { type: 'text-delta', delta: '一' });
    const startedAt = Date.now();
    assert.equal(runs.cancel('run-1'), true);
    const rest = await collect({ [Symbol.asyncIterator]: () => iterator });
    assert.ok(Date.now() - startedAt < 1000, '取消必须在 1s 内让事件流收尾');
    assert.deepEqual(rest[rest.length - 1], { type: 'done', finishReason: 'aborted' });
    assert.equal(runs.get('run-1')!.abortReason, 'user');
  });

  test('单轮预算到点：error(TIMEOUT) 终止（超时算失败，不是取消）', async () => {
    const runs = new RunStore({ newId: counterIds() });
    const events = await collect(
      runTurn({
        runs,
        sessionId: 's1',
        model: 'm',
        budgets: withBudgets({ runTimeoutMs: 20 }),
        // 永不产出，等预算把它掐掉
        produce: pendingProducer,
      }),
    );
    assert.equal(events[0]!.type, 'start');
    const last = events[events.length - 1]!;
    assert.equal(last.type, 'error');
    assert.equal(last.code, 'TIMEOUT');
    assert.equal(last.retryable, false);
    assert.equal(runs.get('run-1')!.abortReason, 'timeout');
  });

  test('生成抛错：error 终止并映射 6.2 错误码，账本记 failed', async () => {
    const runs = new RunStore({ newId: counterIds() });
    const events = await collect(
      runTurn({
        runs,
        sessionId: 's1',
        model: 'm',
        produce: () => throwingProducer(Object.assign(new Error('401 Unauthorized'), { status: 401 })),
      }),
    );
    const last = events[events.length - 1]!;
    assert.equal(last.type, 'error');
    assert.equal(last.code, 'AUTH_INVALID');
    assert.equal(last.retryable, false);
    assert.equal(runs.get('run-1')!.status, 'failed');
    assert.equal(runs.get('run-1')!.errorCode, 'AUTH_INVALID');
  });

  test('限流可重试：429 的 retryable 为 true（6.6 只对 429/5xx 重试）', async () => {
    const runs = new RunStore({ newId: counterIds() });
    const events = await collect(
      runTurn({
        runs,
        sessionId: 's1',
        model: 'm',
        produce: () => throwingProducer(Object.assign(new Error('429 Too Many Requests'), { status: 429 })),
      }),
    );
    const last = events[events.length - 1]!;
    assert.equal(last.code, 'RATE_LIMIT');
    assert.equal(last.retryable, true);
  });

  test('审计回调：成功/失败/取消各一条，带耗时与用量（硬规则 6 的接缝）', async () => {
    const lines: Array<Record<string, unknown>> = [];
    const runs = new RunStore({ newId: counterIds() });

    await collect(
      runTurn({
        runs,
        sessionId: 's1',
        model: 'm',
        onAudit: (line) => lines.push({ ...line }),
        produce: () =>
          (async function* () {
            yield { usage: { inputTokens: 5, outputTokens: 2 } };
            yield { delta: '好' };
          })(),
      }),
    );
    await collect(
      runTurn({
        runs,
        sessionId: 's1',
        model: 'm',
        onAudit: (line) => lines.push({ ...line }),
        produce: () => throwingProducer(Object.assign(new Error('401'), { status: 401 })),
      }),
    );
    const cancelled = runTurn({
      runs,
      sessionId: 's1',
      model: 'm',
      onAudit: (line) => lines.push({ ...line }),
      produce: pendingProducer,
    });
    const iterator = cancelled[Symbol.asyncIterator]();
    await iterator.next(); // start
    runs.cancel('run-3');
    await iterator.next(); // done(aborted)
    // 手动驱动生成器时必须显式收尾，否则它的 finally（清单轮预算定时器）不会执行，
    // 十分钟的定时器会把测试进程挂在事件循环里。
    await iterator.return(undefined);

    assert.equal(lines.length, 3);
    assert.equal(lines[0]!.status, 'done');
    assert.equal(lines[0]!.finishReason, 'stop');
    assert.deepEqual(lines[0]!.usage, { inputTokens: 5, outputTokens: 2, known: true });
    assert.equal(typeof lines[0]!.durationMs, 'number');
    assert.equal(lines[1]!.status, 'failed');
    assert.equal(lines[1]!.errorCode, 'AUTH_INVALID');
    assert.equal(lines[2]!.status, 'aborted');
    assert.equal(lines[2]!.abortReason, 'user');
  });

  test('取消发生在第一次取块之前：直接 done(aborted)，根本不启动生产者', async () => {
    const runs = new RunStore({ newId: counterIds() });
    let entered = false;
    const iterator = runTurn({
      runs,
      sessionId: 's1',
      model: 'm',
      produce: () => {
        entered = true;
        return (async function* () {
          yield { delta: 'x' };
        })();
      },
    })[Symbol.asyncIterator]();
    await iterator.next(); // start
    runs.cancel('run-1');
    const next = await iterator.next();
    assert.deepEqual(next.value, { type: 'done', finishReason: 'aborted' });
    assert.equal(entered, false, '已取消就不该再启动生产者（否则等 abort 事件的实现会永远等下去）');
    await iterator.return(undefined);
  });

  test('默认预算就是 6.6 的十分钟（不是随便一个数）', () => {
    assert.equal(DEFAULT_AGENT_BUDGETS.runTimeoutMs, 600_000);
  });
});
