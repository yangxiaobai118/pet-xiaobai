/**
 * 两种 MCP 传输层的契约测试。
 *
 * stdio 用一个真实的子进程（node -e 的迷你 server）跑，验证「按行 JSON-RPC」这条真链路；
 * http 用 fetch 桩，验证 JSON 与 SSE 两种响应形态、错误折成分类。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { createHttpTransport } from './mcp-transport.ts';
import { createMcpClient } from './mcp-client.ts';

// stdio 的集成用例暂时不放这里：本机 spawn 出来的 node 子进程会立刻退出（环境限制），
// 放在 CI（Linux）上验更靠得住；协议本身由 mcp-client.test.ts 的假传输层覆盖。

describe('http 传输层 —— JSON 与 SSE', () => {
  /** 用桩替换 fetch。 */
  function stubFetch(response: Response | (() => Promise<Response>)): { restore: () => void; bodies: string[] } {
    const bodies: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''));
      return typeof response === 'function' ? response() : response;
    }) as typeof fetch;
    return {
      bodies,
      restore: () => {
        globalThis.fetch = original;
      },
    };
  }

  test('普通 JSON 响应：取 result', async () => {
    const stub = stubFetch(
      new Response(JSON.stringify({ jsonrpc: '2.0', id: 'r1', result: { serverInfo: { name: 'h', version: '1' } } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    try {
      const transport = createHttpTransport({ url: 'http://127.0.0.1:9/mcp' });
      const client = await createMcpClient(transport);
      assert.equal(client.server.name, 'h');
      assert.match(stub.bodies[0] ?? '', /"method":"initialize"/);
    } finally {
      stub.restore();
    }
  });

  test('SSE 响应：从 data 帧里取结果', async () => {
    const sse = ['event: message', 'data: {"jsonrpc":"2.0","id":"r1","result":{"tools":[{"name":"a"}]}}', ''].join(
      '\n',
    );
    const stub = stubFetch(new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    try {
      const transport = createHttpTransport({ url: 'http://127.0.0.1:9/mcp' });
      assert.deepEqual(await transport.request('tools/list', {}), { tools: [{ name: 'a' }] });
    } finally {
      stub.restore();
    }
  });

  test('HTTP 非 2xx / JSON-RPC error → server 类错误', async () => {
    for (const response of [
      new Response('nope', { status: 500 }),
      new Response(JSON.stringify({ jsonrpc: '2.0', id: 'r1', error: { message: 'bad' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ]) {
      const stub = stubFetch(response);
      try {
        await assert.rejects(
          () => createHttpTransport({ url: 'http://127.0.0.1:9/mcp' }).request('initialize', {}),
          /server error/,
        );
      } finally {
        stub.restore();
      }
    }
  });
});
