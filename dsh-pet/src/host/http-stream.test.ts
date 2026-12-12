/**
 * 流式应答（`sendStream`，M4：/chat/stream 的传输层）的契约测试。
 *
 * 钉三件容易出事的：头只写一次且声明 SSE、块按序原样写出、断连后不再继续迭代。
 * 最后一条尤其重要——不停的话模型请求会一直跑到超时，而对面早就没人接了。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { sendStream, type StreamResult } from './http.ts';

/** 假响应：记录头、写出的块与结束动作。 */
function fakeRes(options: { destroyed?: boolean } = {}) {
  const heads: { status: number; headers: Record<string, string> }[] = [];
  const writes: string[] = [];
  let ended = false;
  const res = {
    destroyed: options.destroyed ?? false,
    writableEnded: false,
    writeHead: (status: number, headers: Record<string, string>) => {
      heads.push({ status, headers });
    },
    write: (chunk: string) => {
      if (res.destroyed) throw new Error('write after destroy');
      writes.push(chunk);
      return true;
    },
    end: () => {
      ended = true;
      res.writableEnded = true;
    },
  };
  return { res: res as unknown as Parameters<typeof sendStream>[0], heads, writes, isEnded: () => ended };
}

/** 造一个可观察的块序列：记录被取走了几次、有没有被 return。 */
function chunksOf(items: string[], trace: { pulled: number; returned: boolean }) {
  return {
    async *[Symbol.asyncIterator]() {
      try {
        for (const item of items) {
          trace.pulled += 1;
          yield item;
        }
      } finally {
        trace.returned = true;
      }
    },
  };
}

/** 造一次流式应答。 */
function resultOf(items: string[], trace: { pulled: number; returned: boolean }, status = 200): StreamResult {
  return {
    kind: 'stream',
    status,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
    chunks: chunksOf(items, trace),
  };
}

describe('sendStream —— 正常写回', () => {
  test('写一次头（含 SSE 类型与禁缓冲）→ 按序写块 → 结束', async () => {
    const { res, heads, writes, isEnded } = fakeRes();
    const trace = { pulled: 0, returned: false };
    await sendStream(res, resultOf(['a\n\n', 'b\n\n'], trace));
    assert.equal(heads.length, 1, '头只能写一次（写两次会抛 ERR_HTTP_HEADERS_SENT）');
    assert.equal(heads[0]?.status, 200);
    assert.equal(heads[0]?.headers['content-type'], 'text/event-stream; charset=utf-8');
    assert.equal(heads[0]?.headers['cache-control'], 'no-store');
    assert.equal(heads[0]?.headers['x-accel-buffering'], 'no', '要显式关掉中间层缓冲，否则增量会最后一起到');
    assert.deepEqual(writes, ['a\n\n', 'b\n\n']);
    assert.equal(isEnded(), true);
    assert.equal(trace.returned, true, '迭代器要收尾，生成侧才有机会停模型请求');
  });

  test('状态码取自应答（非 200 也照写）', async () => {
    const { res, heads } = fakeRes();
    await sendStream(res, resultOf([], { pulled: 0, returned: false }, 429));
    assert.equal(heads[0]?.status, 429);
  });

  test('空块序列：只写头并结束，不写任何块', async () => {
    const { res, writes, isEnded } = fakeRes();
    await sendStream(res, resultOf([], { pulled: 0, returned: false }));
    assert.deepEqual(writes, []);
    assert.equal(isEnded(), true);
  });
});

describe('sendStream —— 断连与异常', () => {
  test('已断连（destroyed）→ 什么都不写、也不迭代', async () => {
    const { res, heads, writes } = fakeRes({ destroyed: true });
    const trace = { pulled: 0, returned: false };
    await sendStream(res, resultOf(['a\n\n'], trace));
    assert.equal(heads.length, 0);
    assert.deepEqual(writes, []);
    assert.equal(trace.pulled, 0, '断连后不该再向生成侧要数据');
  });

  test('中途 abort → 立刻收尾，不再继续迭代', async () => {
    const { res, writes } = fakeRes();
    const trace = { pulled: 0, returned: false };
    const controller = new AbortController();
    const chunks = {
      async *[Symbol.asyncIterator]() {
        try {
          for (const item of ['a\n\n', 'b\n\n', 'c\n\n']) {
            trace.pulled += 1;
            if (trace.pulled === 2) controller.abort();
            yield item;
          }
        } finally {
          trace.returned = true;
        }
      },
    };
    await sendStream(res, { kind: 'stream', status: 200, headers: {}, chunks }, controller.signal);
    assert.deepEqual(writes, ['a\n\n'], 'abort 之后不该再写');
    assert.equal(trace.returned, true);
  });

  test('生成侧抛错 → 补一帧 error 再抛给调用方（由路由层决定不再写 500）', async () => {
    const { res, writes, isEnded } = fakeRes();
    const chunks = {
      async *[Symbol.asyncIterator]() {
        yield 'a\n\n';
        throw new Error('boom');
      },
    };
    await assert.rejects(() => sendStream(res, { kind: 'stream', status: 200, headers: {}, chunks }), /boom/);
    assert.equal(writes.length, 2);
    assert.equal(writes[0], 'a\n\n');
    assert.match(writes[1] ?? '', /"type":"error"/);
    assert.equal(isEnded(), true);
  });
});
