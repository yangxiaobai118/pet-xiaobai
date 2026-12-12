/**
 * 生成侧的「模型回落」测试 —— 钉住 A 方案的实际行为（issue #75）：
 * 条目配置的 whisperModel / chatModel 优先；它调用失败（凭据被删 / 模型下架 / 该服务商没配 key）
 * 时回落到当前对话的模型重试一次；仍失败才把最后一次（当前对话模型）的失败原因抛出去。
 *
 * 用假 ctx.llm.stream 驱动（不碰真服务商、不联网）：按 provider 决定这次是抛错、返回空流还是正常文本，
 * 并记录每次调用的 provider/model——回落的顺序与次数就是本文件要钉的不变式。
 *
 * 另外钉住调用形状：每次调用都带调用身份 sessionId；「没拿到正文」时报流终止块里的真实原因。
 *
 * 跑法：node --experimental-strip-types --test src/host/model-fallback.test.ts
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { generateWhisper } from './whisper.ts';
import { generateChat } from './chat.ts';
import { PET_CALL_IDENTITY, PET_CHAT_PURPOSE, PET_WHISPER_PURPOSE } from './llm-call.ts';
import type { ModelRef } from './model-selection.ts';

/** 一次调用的行为：ok = 正常出文本；throw = 流里抛错；empty = 空流且无终止块；fail = 流以 error 终止且无正文 */
type Behavior = 'ok' | 'throw' | 'empty' | 'fail';

const CONFIGURED: ModelRef = { provider: 'configured', model: 'cheap-model' };
const CURRENT: ModelRef = { provider: 'current', model: 'main-model' };

/** 造一个假 ctx：currentSelection 返回 current（'throw' = 抛错），llm.stream 按 provider 决定行为 */
function fakeCtx(current: ModelRef | 'throw', behavior: Record<string, Behavior>) {
  const calls: ModelRef[] = [];
  /** 每次调用的完整参数（含 sessionId） */
  const options: Record<string, unknown>[] = [];
  const ctx = {
    agentDefaultModel: {
      currentSelection: (): ModelRef => {
        if (current === 'throw') throw new Error('当前对话未配置模型');
        return current;
      },
    },
    llm: {
      // 声明"无 reasoning 元数据"：supportsReasoningOff 返回 false，不附加 reasoningEffort
      resolveModelInfo: async () => ({}),
      stream: (o: ModelRef) => {
        calls.push({ provider: o.provider, model: o.model });
        options.push(o as unknown as Record<string, unknown>);
        const b = behavior[o.provider] ?? 'throw';
        return (async function* () {
          if (b === 'throw') throw new Error(o.provider + ' 不可用');
          if (b === 'empty') return;
          if (b === 'fail') {
            yield {
              type: 'finish',
              reason: {
                kind: 'error',
                failure: { message: o.provider + ' 400：缺少必需的路由头', code: 'HTTP_400' },
              },
            };
            return;
          }
          yield { type: 'text-delta', index: 0, text: '你好呀' };
        })();
      },
    },
  };
  return { ctx, calls, options };
}

describe('generateWhisper —— 配置模型优先、失败回落当前对话', () => {
  test('配置的模型可用 → 只调它一次，不碰当前对话的模型', async () => {
    const { ctx, calls } = fakeCtx(CURRENT, { configured: 'ok', current: 'ok' });
    const r = await generateWhisper(ctx, { system: '人设', preferred: CONFIGURED });
    assert.deepEqual(r, { ok: true, text: '你好呀' });
    assert.deepEqual(calls, [CONFIGURED], '配置可用时不得再调当前对话的模型');
  });

  test('配置的模型抛错 → 回落到当前对话的模型重试一次', async () => {
    const { ctx, calls } = fakeCtx(CURRENT, { configured: 'throw', current: 'ok' });
    const r = await generateWhisper(ctx, { system: '人设', preferred: CONFIGURED });
    assert.deepEqual(r, { ok: true, text: '你好呀' }, '回落成功应返回正常文本');
    assert.deepEqual(calls, [CONFIGURED, CURRENT], '顺序必须是「配置的 → 当前对话的」');
  });

  test('配置的模型返回空流（模型未返回文本）→ 同样回落', async () => {
    const { ctx, calls } = fakeCtx(CURRENT, { configured: 'empty', current: 'ok' });
    const r = await generateWhisper(ctx, { system: '人设', preferred: CONFIGURED });
    assert.deepEqual(r, { ok: true, text: '你好呀' });
    assert.deepEqual(calls, [CONFIGURED, CURRENT]);
  });

  test('两个都失败 → 返回最后一次（当前对话模型）的失败原因', async () => {
    const { ctx, calls } = fakeCtx(CURRENT, { configured: 'throw', current: 'throw' });
    const r = await generateWhisper(ctx, { system: '人设', preferred: CONFIGURED });
    assert.equal(r.ok, false);
    assert.equal(r.ok === false && r.reason, 'generate-error');
    assert.equal(r.ok === false && r.message, 'current 不可用', '报错应来自当前对话的模型（用户真正在用的那个）');
    assert.deepEqual(calls, [CONFIGURED, CURRENT]);
  });

  test('没配模型（留空）→ 只调当前对话的模型一次（旧行为逐字不变）', async () => {
    const { ctx, calls } = fakeCtx(CURRENT, { current: 'ok' });
    const r = await generateWhisper(ctx, { system: '人设' });
    assert.deepEqual(r, { ok: true, text: '你好呀' });
    assert.deepEqual(calls, [CURRENT]);
  });

  test('两边都拿不到模型 → provider-missing，且一次都不调用 LLM', async () => {
    const { ctx, calls } = fakeCtx('throw', {});
    const r = await generateWhisper(ctx, { system: '人设' });
    assert.deepEqual(r, {
      ok: false,
      reason: 'provider-missing',
      message: '当前对话未配置模型',
      code: 'not-configured',
    });
    assert.deepEqual(calls, []);
  });

  test('配置的模型与当前对话相同 → 去重，失败时只试一次', async () => {
    const { ctx, calls } = fakeCtx(CONFIGURED, { configured: 'throw' });
    const r = await generateWhisper(ctx, { system: '人设', preferred: CONFIGURED });
    assert.equal(r.ok, false);
    assert.deepEqual(calls, [CONFIGURED], '同一个模型不得试两遍（白等一个超时）');
  });
});

describe('generateChat —— 同一套回落规则（chatModel）', () => {
  test('配置的模型抛错 → 回落到当前对话的模型', async () => {
    const { ctx, calls } = fakeCtx(CURRENT, { configured: 'throw', current: 'ok' });
    const r = await generateChat(
      {
        ctx,
        system: '人设',
        history: [],
        userText: '在吗',
        pool: [],
        preferred: CONFIGURED,
        // 这条用例钉的是「候选回落」，不是 6.6 的重试：把尝试次数压到 1，
        // 否则配置的模型会先被重试 3 次（那是另一条用例的事）。
      },
      { retry: { attempts: 1 } },
    );
    assert.deepEqual(r, { ok: true, text: '你好呀' });
    assert.deepEqual(calls, [CONFIGURED, CURRENT]);
  });

  test('留空 → 只用当前对话的模型（旧行为）', async () => {
    const { ctx, calls } = fakeCtx(CURRENT, { current: 'ok' });
    const r = await generateChat({
      ctx,
      system: '人设',
      history: [],
      userText: '在吗',
      pool: [],
      preferred: undefined,
    });
    assert.deepEqual(r, { ok: true, text: '你好呀' });
    assert.deepEqual(calls, [CURRENT]);
  });

  test('两边都拿不到模型 → provider-missing，且一次都不调用 LLM', async () => {
    const { ctx, calls } = fakeCtx('throw', {});
    const r = await generateChat({
      ctx,
      system: '人设',
      history: [],
      userText: '在吗',
      pool: [],
      preferred: undefined,
    });
    assert.deepEqual(r, {
      ok: false,
      reason: 'provider-missing',
      message: '当前对话未配置模型',
      code: 'not-configured',
    });
    assert.deepEqual(calls, []);
  });
});

describe('失败码 —— 模型失败有错误码（M2 门禁）', () => {
  /** 造一个只会以给定方式失败的 ctx：错误在流里抛出，或折进 finish 块。 */
  function failingCtx(plan: { throws?: unknown; finish?: unknown; empty?: boolean }) {
    const ctx = {
      agentDefaultModel: { currentSelection: () => ({ provider: 'current', model: 'm' }) },
      llm: {
        resolveModelInfo: async () => ({}),
        stream: () =>
          (async function* () {
            if (plan.throws !== undefined) throw plan.throws;
            if (plan.finish !== undefined) {
              yield { type: 'finish', reason: plan.finish };
              return;
            }
            if (plan.empty === true) return;
            yield { type: 'text-delta', index: 0, text: '你好呀' };
          })(),
      },
    };
    return ctx;
  }

  const chat = (ctx: unknown) =>
    generateChat({
      ctx: ctx as Parameters<typeof generateChat>[0]['ctx'],
      system: '人设',
      history: [],
      userText: '在吗',
      pool: [],
      preferred: undefined,
    });

  test('上游 401 → auth；429 → rate-limit；500 → upstream', async () => {
    for (const [status, code] of [
      [401, 'auth'],
      [429, 'rate-limit'],
      [500, 'upstream'],
    ] as const) {
      const r = await chat(failingCtx({ throws: Object.assign(new Error('nope'), { status }) }));
      assert.equal(r.ok, false);
      assert.equal(r.ok === false && r.code, code, `HTTP ${status} 应归 ${code}`);
    }
  });

  test('网络错误与超时：fetch failed → network；AbortError+timeout 文案 → timeout', async () => {
    const network = await chat(failingCtx({ throws: new Error('TypeError: fetch failed') }));
    assert.equal(network.ok === false && network.code, 'network');

    const timeout = await chat(
      failingCtx({ throws: Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' }) }),
    );
    assert.equal(timeout.ok === false && timeout.code, 'timeout');
  });

  test('空流/终止块：凭证耗尽 → quota；没有终止块的空流 → empty-response', async () => {
    const quota = await chat(
      failingCtx({ finish: { kind: 'error', failure: { code: 'QUOTA_EXCEEDED', message: '额度用完了' } } }),
    );
    assert.equal(quota.ok === false && quota.code, 'quota');
    assert.equal(quota.ok === false && quota.message, '额度用完了', 'message 仍是上游原文，不被分类改写');

    const empty = await chat(failingCtx({ empty: true }));
    assert.equal(empty.ok === false && empty.code, 'empty-response');
  });

  test('调用方取消（run 被取消）→ code 是 aborted，不是 timeout', async () => {
    const controller = new AbortController();
    const ctx = {
      agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) },
      llm: {
        resolveModelInfo: async () => ({}),
        // 模拟上游：信号中止后以「cancelled or timed out」这类固定文案收场
        stream: () => ({
          [Symbol.asyncIterator](): AsyncIterator<unknown> {
            return {
              async next(): Promise<IteratorResult<unknown>> {
                await new Promise((resolve) => setTimeout(resolve, 10));
                throw new Error('Standalone AI request cancelled or timed out.');
              },
            };
          },
        }),
      },
    };
    const running = generateChat({
      ctx: ctx as Parameters<typeof generateChat>[0]['ctx'],
      system: '人设',
      history: [],
      userText: '在吗',
      pool: [],
      preferred: undefined,
      signal: controller.signal,
    });
    controller.abort();
    const result = await running;
    assert.equal(result.ok, false);
    assert.equal(result.ok === false && result.code, 'aborted', '用户取消不该被报成超时');
  });

  test('认不出的错误 → unknown（不猜），且碎碎念与对话用同一套码', async () => {
    const odd = await chat(failingCtx({ throws: new Error('something odd') }));
    assert.equal(odd.ok === false && odd.code, 'unknown');

    const whisper = await generateWhisper(
      failingCtx({ throws: Object.assign(new Error('x'), { status: 401 }) }) as never,
      {
        system: '人设',
      },
    );
    assert.equal(whisper.ok === false && whisper.code, 'auth');
  });
});

describe('调用形状 —— 调用身份与真实失败原因', () => {
  test('对话调用带调用身份 sessionId', async () => {
    const { ctx, options } = fakeCtx(CURRENT, { current: 'ok' });
    await generateChat({ ctx, system: '人设', history: [], userText: '在吗', pool: [], preferred: undefined });
    assert.equal(options.length, 1);
    assert.equal(options[0].sessionId, PET_CALL_IDENTITY);
  });

  test('碎碎念调用带同一身份，回落两次也不换值', async () => {
    const { ctx, options } = fakeCtx(CURRENT, { configured: 'empty', current: 'ok' });
    await generateWhisper(ctx, { system: '人设', preferred: CONFIGURED });
    assert.deepEqual(
      options.map((o) => o.sessionId),
      [PET_CALL_IDENTITY, PET_CALL_IDENTITY],
      '回落两次也必须用同一个身份',
    );
  });

  test('对话调用带调用性质 purpose', async () => {
    const { ctx, options } = fakeCtx(CURRENT, { current: 'ok' });
    await generateChat({ ctx, system: '人设', history: [], userText: '在吗', pool: [], preferred: undefined });
    assert.deepEqual(
      options.map((o) => o.purpose),
      [PET_CHAT_PURPOSE],
      '陪聊必须声明为辅助调用，否则代理只能按内容猜它属于哪个会话',
    );
  });

  test('碎碎念调用带调用性质 purpose，回落两次也不换值', async () => {
    const { ctx, options } = fakeCtx(CURRENT, { configured: 'empty', current: 'ok' });
    await generateWhisper(ctx, { system: '人设', preferred: CONFIGURED });
    assert.deepEqual(
      options.map((o) => o.purpose),
      [PET_WHISPER_PURPOSE, PET_WHISPER_PURPOSE],
      '回落重试也必须带同一个调用性质',
    );
  });

  test('流以 error 终止且无正文 → 报终止块里的真实原因', async () => {
    const { ctx } = fakeCtx(CURRENT, { current: 'fail' });
    const r = await generateChat({
      ctx,
      system: '人设',
      history: [],
      userText: '在吗',
      pool: [],
      preferred: undefined,
    });
    assert.equal(r.ok, false);
    assert.equal(r.ok === false && r.message, 'current 400：缺少必需的路由头');
  });

  test('空流且无终止块 → 仍是"模型未返回文本"（旧行为逐字不变）', async () => {
    const { ctx } = fakeCtx(CURRENT, { configured: 'empty', current: 'empty' });
    const r = await generateChat({
      ctx,
      system: '人设',
      history: [],
      userText: '在吗',
      pool: [],
      preferred: CONFIGURED,
    });
    assert.equal(r.ok === false && r.message, '模型未返回文本');
  });
});
