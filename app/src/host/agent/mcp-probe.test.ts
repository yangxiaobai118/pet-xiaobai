/**
 * MCP「测试连接」的契约：握手 + 列工具、失败原因、超时兜底、连接一定被收掉、校验口径与保存一致。
 *
 * 跑法：node --experimental-strip-types --test src/host/agent/mcp-probe.test.ts
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import type { McpTransport } from './mcp-client.ts';
import { prepareMcpServerForProbe, probeMcpServer } from './mcp-probe.ts';

/** 记录到的传输层调用。 */
type Call = string;

/** 假传输层：按方法名回固定结果，close 也记一笔。 */
function fakeTransport(
  handlers: Record<string, (params: unknown) => Promise<unknown>>,
  calls: Call[] = [],
): McpTransport {
  return {
    request(method: string, params: unknown): Promise<unknown> {
      calls.push(method);
      const handler = handlers[method];
      if (handler === undefined) return Promise.reject(new Error('unexpected method: ' + method));
      return handler(params);
    },
    notify(method: string): void {
      calls.push('notify:' + method);
    },
    close(): void {
      calls.push('close');
    },
  };
}

/** 一个能握手、能列工具的正常 server。 */
function healthy(tools: string[], calls: Call[] = []) {
  return fakeTransport(
    {
      initialize: async () => ({ serverInfo: { name: 'demo', version: '1.2.3' } }),
      'tools/list': async () => ({
        tools: tools.map((name) => ({ name, description: '描述 ' + name })),
      }),
    },
    calls,
  );
}

describe('probeMcpServer：握手 + 列工具', () => {
  test('连上就回工具名与 server 身份，并收掉连接', async () => {
    const calls: Call[] = [];
    const transport = healthy(['read_file', 'write_file'], calls);
    const result = await probeMcpServer(
      { name: 'demo', type: 'http', url: 'https://example.test/mcp' },
      { transportOf: () => transport, timeoutMs: 2_000 },
    );
    assert.equal(result.ok, true);
    assert.deepEqual(result.tools, ['read_file', 'write_file']);
    assert.deepEqual(result.server, { name: 'demo', version: '1.2.3' });
    assert.ok(result.durationMs >= 0);
    assert.equal(calls.includes('close'), true, '探测结束一定关传输层');
  });

  test('握手失败：ok=false 带上原因，传输层照样被关（stdio 不能留子进程）', async () => {
    const calls: Call[] = [];
    const transport = fakeTransport(
      {
        initialize: async () => {
          throw new Error('connection closed');
        },
      },
      calls,
    );
    const result = await probeMcpServer(
      { name: 'demo', type: 'stdio', command: 'node' },
      { transportOf: () => transport, timeoutMs: 2_000 },
    );
    assert.equal(result.ok, false);
    assert.match(result.message ?? '', /握手失败/);
    assert.equal(calls.filter((one) => one === 'close').length, 1);
  });

  test('超时兜底：迟迟不回应也会在预算内收尾并报超时', async () => {
    const calls: Call[] = [];
    const transport = fakeTransport({ initialize: () => new Promise(() => undefined) }, calls);
    const startedAt = Date.now();
    const result = await probeMcpServer(
      { name: 'demo', type: 'http', url: 'https://example.test/mcp' },
      { transportOf: () => transport, timeoutMs: 40 },
    );
    assert.equal(result.ok, false);
    assert.match(result.message ?? '', /超时/);
    assert.ok(Date.now() - startedAt < 2_000, '不该拖到传输层默认的 30s');
    assert.equal(calls.includes('close'), true);
  });
});

describe('prepareMcpServerForProbe：校验与继承', () => {
  let dir = '';
  let file = '';

  test('名字没填也能测（内部占位 probe）；坏地址/名单外命令被拒', () => {
    dir = mkdtempSync(join(tmpdir(), 'mcp-probe-'));
    file = join(dir, 'mcp.json');
    try {
      const unnamed = prepareMcpServerForProbe(file, { type: 'http', url: 'https://example.test/mcp' }, []);
      assert.equal(unnamed.ok, true);
      if (unnamed.ok) assert.equal(unnamed.server.name, 'probe');

      const badUrl = prepareMcpServerForProbe(file, { name: 'x', type: 'http', url: 'not-a-url' }, []);
      assert.equal(badUrl.ok, false);
      if (!badUrl.ok) assert.match(badUrl.message, /http/);

      const denied = prepareMcpServerForProbe(file, { name: 'x', type: 'stdio', command: 'curl' }, ['node']);
      assert.equal(denied.ok, false);
      if (!denied.ok) assert.match(denied.message, /allowedRunners/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('同名条目没带的 headers 沿用文件里的；显式 {} 才是清空', () => {
    dir = mkdtempSync(join(tmpdir(), 'mcp-probe-inherit-'));
    file = join(dir, 'mcp.json');
    try {
      writeFileSync(
        file,
        JSON.stringify({
          servers: [
            { name: 'remote', type: 'http', url: 'https://example.test/mcp', headers: { authorization: 'Bearer t' } },
          ],
        }),
        'utf8',
      );
      const inherited = prepareMcpServerForProbe(
        file,
        { name: 'remote', type: 'http', url: 'https://example.test/mcp' },
        [],
      );
      assert.equal(inherited.ok, true);
      if (inherited.ok && inherited.server.type === 'http') {
        assert.deepEqual(inherited.server.headers, { authorization: 'Bearer t' });
      }

      const cleared = prepareMcpServerForProbe(
        file,
        { name: 'remote', type: 'http', url: 'https://example.test/mcp', headers: {} },
        [],
      );
      assert.equal(cleared.ok, true);
      if (cleared.ok && cleared.server.type === 'http') assert.deepEqual(cleared.server.headers, {});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
