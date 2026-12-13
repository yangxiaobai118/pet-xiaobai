/**
 * 对话事件流客户端的契约测试：切帧、坏帧隔离、参数错误的 JSON 分支与错误事件的归类。
 *
 * 切帧是最容易出错的一处（半帧跨块、一块多帧），所以专门用分块喂的假流来钉；
 * 另外「参数错误走普通 JSON」这条如果不测，界面会把一次 400 当成「流式成功但没有内容」。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { readEventStream, streamChat, toChatStreamEvent, type ChatStreamEvent } from './stream.ts';

/** 把一串文本块做成 ReadableStream（模拟分块到达）。 */
function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

/** 造一帧 SSE。 */
function frame(payload: unknown): string {
  return 'data: ' + JSON.stringify(payload) + '\n\n';
}

/** 收流事件。 */
async function collect(chunks: string[], signal?: AbortSignal): Promise<ChatStreamEvent[]> {
  const seen: ChatStreamEvent[] = [];
  await readEventStream(
    streamOf(chunks),
    (event) => {
      seen.push(event);
    },
    signal,
  );
  return seen;
}

describe('toChatStreamEvent —— 形状收窄', () => {
  test('六种事件都能收窄', () => {
    assert.deepEqual(toChatStreamEvent({ type: 'start', runId: 'r', model: 'm' }), {
      type: 'start',
      runId: 'r',
      model: 'm',
    });
    assert.deepEqual(toChatStreamEvent({ type: 'text-delta', delta: '好' }), { type: 'text-delta', delta: '好' });
    assert.equal(toChatStreamEvent({ type: 'done', finishReason: 'stop' })?.type, 'done');
    assert.equal(toChatStreamEvent({ type: 'error', code: 'ABORTED', message: 'x', retryable: false })?.type, 'error');
  });

  test('不认识的类型 / 缺关键字段 → undefined（宿主加事件也不会把客户端弄挂）', () => {
    assert.equal(toChatStreamEvent({ type: 'future-event' }), undefined);
    assert.equal(toChatStreamEvent({ type: 'start', model: 'm' }), undefined);
    assert.equal(toChatStreamEvent(null), undefined);
    assert.equal(toChatStreamEvent('x'), undefined);
  });
});

describe('readEventStream —— 切帧', () => {
  test('半帧跨块：拼起来才是一条事件', async () => {
    const seen = await collect(['data: {"type":"text-delta","del', 'ta":"你"}\n\n']);
    assert.deepEqual(seen, [{ type: 'text-delta', delta: '你' }]);
  });

  test('一块里多帧：按顺序逐条回调', async () => {
    const seen = await collect([
      frame({ type: 'start', runId: 'r', model: 'm' }) + frame({ type: 'text-delta', delta: 'a' }),
      frame({ type: 'done', finishReason: 'stop' }),
    ]);
    assert.deepEqual(
      seen.map((e) => e.type),
      ['start', 'text-delta', 'done'],
    );
  });

  test('坏帧被丢掉，后面的帧照常处理', async () => {
    const seen = await collect(['data: {oops}\n\n', frame({ type: 'text-delta', delta: '好' })]);
    assert.deepEqual(seen, [{ type: 'text-delta', delta: '好' }]);
  });

  test('不认识的事件类型忽略，但流继续', async () => {
    const seen = await collect([frame({ type: 'future-event' }), frame({ type: 'text-delta', delta: '好' })]);
    assert.deepEqual(seen, [{ type: 'text-delta', delta: '好' }]);
  });

  test('注释行与 event: 字段被忽略', async () => {
    const seen = await collect([': keep-alive\n', 'event: text-delta\n' + frame({ type: 'text-delta', delta: '好' })]);
    assert.deepEqual(seen, [{ type: 'text-delta', delta: '好' }]);
  });

  test('取消后不再回调', async () => {
    const controller = new AbortController();
    const seen: ChatStreamEvent[] = [];
    await readEventStream(
      streamOf([frame({ type: 'text-delta', delta: 'a' }), frame({ type: 'text-delta', delta: 'b' })]),
      (event) => {
        seen.push(event);
        controller.abort();
      },
      controller.signal,
    );
    assert.equal(seen.length, 1, '取消之后不该再投递');
  });
});

describe('streamChat —— 请求与结论', () => {
  /** 用桩替换 fetch，回一个 SSE 响应。 */
  function sseFetch(chunks: string[], init: { contentType?: string } = {}) {
    const bodies: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (_input: RequestInfo | URL, request?: RequestInit) => {
      bodies.push(String(request?.body ?? ''));
      return new Response(streamOf(chunks), {
        status: 200,
        headers: { 'content-type': init.contentType ?? 'text/event-stream; charset=utf-8' },
      });
    }) as typeof fetch;
    return {
      bodies,
      restore: () => {
        globalThis.fetch = original;
      },
    };
  }

  test('正文增量转发给调用方，结论成功', async () => {
    const captured = sseFetch([
      frame({ type: 'start', runId: 'r', model: 'm' }),
      frame({ type: 'text-delta', delta: '你' }),
      frame({ type: 'text-delta', delta: '好' }),
      frame({ type: 'done', finishReason: 'stop' }),
    ]);
    try {
      const seen: ChatStreamEvent[] = [];
      const state = await streamChat('http://x/pet-xiaobai/chat/stream', '在吗', undefined, {
        onEvent: (event) => {
          seen.push(event);
        },
      });
      assert.deepEqual(state, { ok: true });
      assert.deepEqual(
        seen.map((e) => e.type),
        ['start', 'text-delta', 'text-delta', 'done'],
      );
    } finally {
      captured.restore();
    }
  });

  test('键盘输入不带 origin；粘贴带上（与 /chat 同一口径）', async () => {
    const captured = sseFetch([frame({ type: 'done', finishReason: 'stop' })]);
    try {
      await streamChat('http://x/chat/stream', '在吗', 'user-typed');
      assert.deepEqual(JSON.parse(captured.bodies[0] ?? '{}'), { text: '在吗' });
      await streamChat('http://x/chat/stream', '粘贴的', 'user-pasted');
      assert.deepEqual(JSON.parse(captured.bodies[1] ?? '{}'), { text: '粘贴的', origin: 'user-pasted' });
    } finally {
      captured.restore();
    }
  });

  test('error 事件不进 onEvent，而是折成失败结论', async () => {
    const captured = sseFetch([frame({ type: 'error', code: 'ABORTED', message: '已取消', retryable: false })]);
    try {
      const seen: ChatStreamEvent[] = [];
      const state = await streamChat('http://x/chat/stream', '在吗', undefined, {
        onEvent: (event) => {
          seen.push(event);
        },
      });
      assert.deepEqual(state, { ok: false, reason: 'aborted', message: '已取消' });
      assert.deepEqual(seen, [], '错误事件由返回值表达，界面不再重复渲染一条事件');
    } finally {
      captured.restore();
    }
  });

  test('参数错误（普通 JSON）→ bad-request，不当成流', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ ok: false, reason: 'bad-request', message: '消息为空' }), {
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      })) as typeof fetch;
    try {
      const state = await streamChat('http://x/chat/stream', ' ', undefined);
      assert.deepEqual(state, { ok: false, reason: 'bad-request', message: '消息为空' });
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('streamChat —— 客户端主动停止', () => {
  test('调用方 abort → 结论是 aborted（不是成功，也不报错）', async () => {
    const original = globalThis.fetch;
    // 造一个永远不结束的事件流：只有 abort 能让它停下
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(frame({ type: 'start', runId: 'r', model: 'm' })));
          // 故意不 close：等 abort
          init?.signal?.addEventListener('abort', () => controller.close());
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }) as typeof fetch;
    try {
      const controller = new AbortController();
      const pending = streamChat('http://x/chat/stream', '在吗', undefined, { signal: controller.signal });
      setTimeout(() => controller.abort(), 10);
      const state = await pending;
      assert.deepEqual(state, { ok: false, reason: 'aborted' });
    } finally {
      globalThis.fetch = original;
    }
  });
});
