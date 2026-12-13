/**
 * `POST /chat/stream` 的契约测试：事件序列、失败映射、参数校验与惰性启动。
 *
 * 直接测路由处理函数（与 chat-image/chat-origin 同一套桩）：`chatWithPet` 用假实现驱动
 * 钩子，因此能确定性地断言「先 start、再逐块 text-delta、最后 done/error」。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import type { ChatEvent } from '../agent/contracts.ts';
import type { ChatStreamHooks } from '../chat.ts';
import type { PetRouteDeps, RouteInput } from './types.ts';
import { handleChatRoutes } from './chat.ts';

/** 一次 chatWithPet 调用记录。 */
interface Call {
  petId: string;
  text: string;
  origin: string | undefined;
  hooks: ChatStreamHooks | undefined;
}

/** 假回复脚本：怎么驱动钩子、最后返回什么。 */
type Script = (hooks: ChatStreamHooks) => {
  deltas?: string[];
  result: { ok: true; text: string } | { ok: false; reason: 'generate-error'; message?: string; code?: string };
};

/** 造最小路由依赖；`script` 决定假对话层的行为。 */
function makeDeps(script: Script = () => ({ deltas: ['你', '好'], result: { ok: true, text: '你好' } })): {
  deps: PetRouteDeps;
  calls: Call[];
} {
  const calls: Call[] = [];
  const deps = {
    configPaths: {},
    log: { error: () => {}, info: () => {}, warn: () => {}, debug: () => {} },
    readMemory: async () => ({}),
    memoryRounds: () => 5,
    requirePet: () => ({ ok: true, petId: 'main', entry: 'main', conf: {} }),
    chatWithPet: async (
      petId: string,
      text: string,
      _image: unknown,
      origin: string | undefined,
      hooks: ChatStreamHooks | undefined,
    ) => {
      calls.push({ petId, text, origin, hooks });
      const { deltas, result } = script(hooks as ChatStreamHooks);
      hooks?.onRun?.({ runId: 'run-1', model: 'm' });
      for (const delta of deltas ?? []) hooks?.onDelta?.(delta);
      return result;
    },
  } as unknown as PetRouteDeps;
  return { deps, calls };
}

/** 一次 POST /chat/stream 调用。 */
function postStream(body: unknown): RouteInput {
  return {
    url: new URL('http://127.0.0.1/pet-xiaobai/chat/stream?pet=main&surface=web'),
    rest: 'chat/stream',
    method: 'POST',
    body: JSON.stringify(body),
  };
}

/** 收完一条流，返回解析后的事件与原始帧。 */
async function drain(
  result: Awaited<ReturnType<typeof handleChatRoutes>>,
): Promise<{ events: ChatEvent[]; frames: string[] }> {
  assert.equal(result?.kind, 'stream', '这条路径必须返回流式应答');
  const stream = result as Extract<NonNullable<typeof result>, { kind: 'stream' }>;
  const frames: string[] = [];
  for await (const chunk of stream.chunks) frames.push(chunk);
  const events = frames.map((frame) => {
    assert.ok(frame.startsWith('data: ') && frame.endsWith('\n\n'), '每帧都是 SSE 格式：' + JSON.stringify(frame));
    return JSON.parse(frame.slice('data: '.length, -2)) as ChatEvent;
  });
  return { events, frames };
}

/** 从 RouteResult 里取 JSON 体（参数错误分支用）。 */
function jsonBody(result: Awaited<ReturnType<typeof handleChatRoutes>>): Record<string, unknown> {
  assert.equal(result?.kind, 'json');
  return (result as { obj: Record<string, unknown> }).obj;
}

describe('POST /chat/stream —— 事件序列', () => {
  test('start → text-delta* → done，正文按到达顺序原样递出', async () => {
    const { deps } = makeDeps();
    const { events } = await drain(await handleChatRoutes(deps, postStream({ text: '在吗' })));
    assert.deepEqual(
      events.map((e) => e.type),
      ['start', 'text-delta', 'text-delta', 'done'],
    );
    assert.deepEqual(events[0], { type: 'start', runId: 'run-1', model: 'm' });
    assert.deepEqual(events[1], { type: 'text-delta', delta: '你' });
    assert.deepEqual(events[2], { type: 'text-delta', delta: '好' });
    assert.deepEqual(events[3], { type: 'done', finishReason: 'stop' });
  });

  test('来源原样透传给对话层（缺省 user-typed）', async () => {
    const { deps, calls } = makeDeps();
    await drain(await handleChatRoutes(deps, postStream({ text: '粘贴的', origin: 'user-pasted' })));
    assert.equal(calls[0]?.origin, 'user-pasted');
    const { deps: deps2, calls: calls2 } = makeDeps();
    await drain(await handleChatRoutes(deps2, postStream({ text: '打的' })));
    assert.equal(calls2[0]?.origin, 'user-typed');
  });

  test('只传钩子、不带图：image 参数恒为 undefined', async () => {
    const { deps, calls } = makeDeps();
    await drain(await handleChatRoutes(deps, postStream({ text: '在吗' })));
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.petId, 'main');
    assert.equal(calls[0]?.text, '在吗');
  });
});

describe('POST /chat/stream —— 失败映射（6.2 错误码）', () => {
  const cases: { name: string; code: string; expected: string; retryable: boolean }[] = [
    { name: '取消', code: 'aborted', expected: 'ABORTED', retryable: false },
    { name: '超时', code: 'timeout', expected: 'TIMEOUT', retryable: false },
    { name: '限流', code: 'rate-limit', expected: 'RATE_LIMIT', retryable: true },
    { name: '鉴权', code: 'auth', expected: 'AUTH_INVALID', retryable: false },
    { name: '未知', code: 'unknown', expected: 'PROVIDER_ERROR', retryable: true },
  ];
  for (const item of cases) {
    test(`${item.name} → error ${item.expected}（retryable=${item.retryable}）`, async () => {
      const { deps } = makeDeps(() => ({
        deltas: [],
        result: { ok: false, reason: 'generate-error', message: 'x', code: item.code },
      }));
      const { events } = await drain(await handleChatRoutes(deps, postStream({ text: '在吗' })));
      assert.deepEqual(
        events.map((e) => e.type),
        ['start', 'error'],
      );
      const error = events[1];
      assert.equal(error?.type, 'error');
      assert.equal((error as { code: string }).code, item.expected);
      assert.equal((error as { retryable: boolean }).retryable, item.retryable);
    });
  }

  test('对话层抛错 → 兜底一帧 PROVIDER_ERROR，连接不裸断', async () => {
    const { deps } = makeDeps(() => {
      throw new Error('boom');
    });
    const { events } = await drain(await handleChatRoutes(deps, postStream({ text: '在吗' })));
    const error = events[events.length - 1];
    assert.equal(error?.type, 'error');
    assert.equal((error as { code: string }).code, 'PROVIDER_ERROR');
    assert.match(String((error as { message: string }).message), /boom/);
  });
});

describe('POST /chat/stream —— 参数校验与惰性', () => {
  test('空文本 → bad-request，且不启动生成', async () => {
    const { deps, calls } = makeDeps();
    const body = jsonBody(await handleChatRoutes(deps, postStream({ text: '   ' })));
    assert.equal(body.reason, 'bad-request');
    assert.equal(calls.length, 0);
  });

  test('超过 2000 字 → bad-request', async () => {
    const { deps, calls } = makeDeps();
    const body = jsonBody(await handleChatRoutes(deps, postStream({ text: 'x'.repeat(2001) })));
    assert.equal(body.reason, 'bad-request');
    assert.equal(calls.length, 0);
  });

  test('带图 → bad-request 并指明改用 POST /chat', async () => {
    const { deps, calls } = makeDeps();
    const body = jsonBody(
      await handleChatRoutes(deps, postStream({ text: '看图', attachment: { mediaType: 'image/png', data: 'AAAA' } })),
    );
    assert.equal(body.reason, 'bad-request');
    assert.match(String(body.message), /POST \/chat/);
    assert.equal(calls.length, 0);
  });

  test('非法 origin → bad-request，且不启动生成', async () => {
    const { deps, calls } = makeDeps();
    const body = jsonBody(await handleChatRoutes(deps, postStream({ text: '在吗', origin: 'nope' })));
    assert.equal(body.reason, 'bad-request');
    assert.equal(calls.length, 0);
  });

  test('非法 JSON → bad-request', async () => {
    const { deps } = makeDeps();
    const result = await handleChatRoutes(deps, { ...postStream({}), body: '{oops' });
    assert.equal(jsonBody(result).reason, 'invalid-json');
  });

  test('方法不对 → 405，且不启动生成', async () => {
    const { deps, calls } = makeDeps();
    const result = await handleChatRoutes(deps, { ...postStream({ text: '在吗' }), method: 'GET' });
    assert.equal(result?.kind, 'json');
    assert.equal((result as { status: number }).status, 405);
    assert.equal(calls.length, 0);
  });
});
