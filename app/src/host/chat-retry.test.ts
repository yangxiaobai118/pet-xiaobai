/**
 * 6.6 的重试接线（`generateChat` 里真正会重试，不再只有契约函数）。
 *
 * 钉四件：429/5xx 会重试且退避按 1s/2s 递增；4xx（鉴权）/取消/超时不重试；
 * 重试用尽后把最后一次失败原样返回；退避期间被取消立刻收尾。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { generateChat } from './chat.ts';

/** 造一个按脚本逐次产出的 ctx：第 n 次调用用第 n 个脚本，用尽后重复最后一个。 */
function ctxScripted(script: { throws?: unknown; text?: string }[]) {
  let call = 0;
  return {
    calls: () => call,
    ctx: {
      agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) },
      llm: {
        resolveModelInfo: async () => ({}),
        stream: () => {
          const step = script[Math.min(call, script.length - 1)] ?? {};
          call += 1;
          return (async function* () {
            if (step.throws !== undefined) throw step.throws;
            yield { type: 'text-delta', index: 0, text: step.text ?? '好' };
          })();
        },
      },
    },
  };
}

/** HTTP 错误形状（分类器按 status 判码）。 */
function httpError(status: number): Error & { status: number } {
  return Object.assign(new Error('HTTP ' + String(status)), { status });
}

/** 收集退避时长，不真的等。 */
function fakeSleep(): { delays: number[]; sleep: (ms: number) => Promise<void> } {
  const delays: number[] = [];
  return {
    delays,
    sleep: async (ms: number) => {
      delays.push(ms);
    },
  };
}

const base = { system: '人设', history: [], userText: '在吗', pool: [], preferred: undefined };

describe('generateChat —— 6.6 重试', () => {
  test('429 两次后成功：一共请求 3 次，退避按 1s/2s 递增', async () => {
    const { ctx, calls } = ctxScripted([{ throws: httpError(429) }, { throws: httpError(429) }, { text: '好' }]);
    const { delays, sleep } = fakeSleep();
    const r = await generateChat({ ctx, ...base } as never, {
      retry: { attempts: 3, backoffMs: [1000, 2000], sleep },
    });
    assert.equal(r.ok, true);
    assert.equal(calls(), 3);
    assert.equal(delays.length, 2);
    assert.ok(delays[0]! >= 800 && delays[0]! <= 1200, '第一次退避应在 1s ±20%：' + delays[0]);
    assert.ok(delays[1]! >= 1600 && delays[1]! <= 2400, '第二次退避应在 2s ±20%：' + delays[1]);
  });

  test('5xx 也重试', async () => {
    const { ctx, calls } = ctxScripted([{ throws: httpError(503) }, { text: '好' }]);
    const r = await generateChat({ ctx, ...base } as never, { retry: { attempts: 3, sleep: fakeSleep().sleep } });
    assert.equal(r.ok, true);
    assert.equal(calls(), 2);
  });

  test('401 不重试：鉴权错了重试同一个请求没有意义', async () => {
    const { ctx, calls } = ctxScripted([{ throws: httpError(401) }]);
    const r = await generateChat({ ctx, ...base } as never, { retry: { attempts: 3, sleep: fakeSleep().sleep } });
    assert.equal(r.ok, false);
    assert.equal(calls(), 1);
  });

  test('超时（408）不重试', async () => {
    const { ctx, calls } = ctxScripted([{ throws: httpError(408) }]);
    await generateChat({ ctx, ...base } as never, { retry: { attempts: 3, sleep: fakeSleep().sleep } });
    assert.equal(calls(), 1);
  });

  test('重试用尽：把最后一次失败原样返回', async () => {
    const { ctx, calls } = ctxScripted([{ throws: httpError(429) }]);
    const r = await generateChat({ ctx, ...base } as never, { retry: { attempts: 3, sleep: fakeSleep().sleep } });
    assert.equal(r.ok, false);
    assert.equal(calls(), 3);
    assert.equal(r.ok === false ? r.code : '', 'rate-limit');
  });

  test('退避期间被取消：立刻收尾，不再发下一次请求', async () => {
    const { ctx, calls } = ctxScripted([{ throws: httpError(429) }, { text: '好' }]);
    const controller = new AbortController();
    const r = await generateChat({ ctx, ...base, signal: controller.signal } as never, {
      retry: {
        attempts: 3,
        sleep: async () => {
          controller.abort();
        },
      },
    });
    assert.equal(r.ok, false);
    assert.equal(r.ok === false ? r.code : '', 'aborted');
    assert.equal(calls(), 1, '取消后不该再发请求');
  });

  test('没配 retry 时按默认预算走（attempts=3），不重试成功请求', async () => {
    const { ctx, calls } = ctxScripted([{ text: '好' }]);
    const r = await generateChat({ ctx, ...base } as never, {});
    assert.equal(r.ok, true);
    assert.equal(calls(), 1);
  });
});
