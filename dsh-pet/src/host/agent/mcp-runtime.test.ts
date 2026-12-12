/**
 * MCP 挂载的契约测试：逐 server 注册 / 失败隔离 / 风险下限由宿主裁定。
 *
 * 用假客户端驱动，不连真服务：这里验的是「接线」而不是协议（协议另有 mcp-client.test.ts）。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { attachMcpServers } from './mcp-runtime.ts';
import { createPetToolRuntime } from './tool-calls.ts';
import type { McpClient } from './mcp-client.ts';
import type { McpServerConfig } from './mcp-config.ts';

/** 造一个临时工作区 + 工具运行时。 */
function runtime(): { rt: ReturnType<typeof createPetToolRuntime>; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-pet-mcp-'));
  return { rt: createPetToolRuntime({ root: dir }), dir };
}

/** 假客户端：列 given 个工具，调用回固定文本。 */
function fakeClient(tools: string[]): McpClient {
  return {
    server: { name: 'fake', version: '1' },
    listTools: async () => tools.map((name) => ({ name, description: 'd', inputSchema: { type: 'object' } })),
    callTool: async (name, args) => 'called:' + name + ':' + JSON.stringify(args),
  };
}

describe('attachMcpServers —— 接线', () => {
  test('把 server 的工具注册成 mcp:<server>:<tool>，调用走同一个客户端', async () => {
    const { rt, dir } = runtime();
    try {
      const result = await attachMcpServers(rt, [{ name: 'demo', type: 'http', url: 'http://127.0.0.1:1/mcp' }], {
        clientOf: async () => fakeClient(['search', 'send']),
      });
      assert.deepEqual(result.connected, [{ name: 'demo', tools: 2 }]);
      assert.equal(rt.registry.resolve('mcp:demo:search') !== undefined, true);
      const info = rt.registry.resolve('mcp:demo:search');
      // 外部来源的风险下限由宿主裁定：建议 L2 至少是 L2
      assert.equal((info?.riskLevel ?? 0) >= 2, true);
      assert.equal(info?.readOnly, false, '外部工具一律按「写」处理（保守）');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('一个 server 连不上不影响另一个（失败隔离）', async () => {
    const { rt, dir } = runtime();
    try {
      const warns: string[] = [];
      const configs: McpServerConfig[] = [
        { name: 'bad', type: 'stdio', command: 'definitely-missing-xyz' },
        { name: 'good', type: 'http', url: 'http://127.0.0.1:1/mcp' },
      ];
      const result = await attachMcpServers(rt, configs, {
        transportOf: (config) => ({
          request: async () => ({}),
          close: () => undefined,
          ...(config.name === 'bad'
            ? {
                request: async () => {
                  throw new Error('boom');
                },
              }
            : {}),
        }),
        clientOf: async (transport) => {
          await transport.request('initialize', {});
          return fakeClient(['x']);
        },
        log: (level, message) => {
          if (level === 'warn') warns.push(message);
        },
      });
      assert.deepEqual(result.connected, [{ name: 'good', tools: 1 }]);
      assert.equal(result.failed.length, 1);
      assert.match(warns[0] ?? '', /连接失败 name=bad/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('列工具失败也只影响该 server', async () => {
    const { rt, dir } = runtime();
    try {
      const result = await attachMcpServers(rt, [{ name: 'flaky', type: 'http', url: 'http://127.0.0.1:1/mcp' }], {
        clientOf: async () => ({
          server: { name: 'f', version: '1' },
          listTools: async () => {
            throw new Error('list failed');
          },
          callTool: async () => '',
        }),
      });
      assert.deepEqual(result.connected, []);
      assert.equal(result.failed.length, 1);
      assert.equal(rt.registry.resolve('mcp:flaky:x'), undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
