/**
 * MCP 挂载的契约测试：逐 server 注册 / 失败隔离 / 风险下限由宿主裁定。
 *
 * 用假客户端驱动，不连真服务：这里验的是「接线」而不是协议（协议另有 mcp-client.test.ts）。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { attachMcpConfigFile, attachMcpServers } from './mcp-runtime.ts';
import { createPetToolRuntime } from './tool-calls.ts';
import type { McpClient } from './mcp-client.ts';
import type { McpServerConfig } from './mcp-config.ts';

/** 造一个临时工作区 + 工具运行时。 */
function runtime(): { rt: ReturnType<typeof createPetToolRuntime>; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'pet-xiaobai-mcp-'));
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

  test('服务器的 readOnlyHint 只作为提示注册（不改风险、不改并发保守值）', async () => {
    const { rt, dir } = runtime();
    try {
      const client: McpClient = {
        server: { name: 'fake', version: '1' },
        listTools: async () => [
          { name: 'list_nodes', description: '只读', readOnlyHint: true },
          { name: 'save_node', description: '写' },
        ],
        callTool: async () => 'ok',
      };
      await attachMcpServers(rt, [{ name: 'demo', type: 'http', url: 'http://127.0.0.1:1/mcp' }], {
        clientOf: async () => client,
      });
      const readOnly = rt.registry.resolve('mcp:demo:list_nodes');
      assert.equal(readOnly?.readOnlyHint, true);
      assert.equal(readOnly?.readOnly, false, '并发仍按写处理（外部声明不升级信任）');
      assert.equal(readOnly?.riskLevel, 2, '风险下限仍是 L2');
      assert.equal(rt.registry.resolve('mcp:demo:save_node')?.readOnlyHint, undefined);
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

describe('attachMcpConfigFile —— 读 <数据根>/mcp.json 并挂载', () => {
  test('文件不存在 → 什么都不做（未配置 = 没开）', async () => {
    const { rt, dir } = runtime();
    try {
      assert.equal(await attachMcpConfigFile(rt, join(dir, 'mcp.json')), undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('JSON 坏了 → 只记 warn，不抛（不拖垮启动）', async () => {
    const { rt, dir } = runtime();
    const warns: string[] = [];
    try {
      const file = join(dir, 'mcp.json');
      writeFileSync(file, '{oops', 'utf8');
      const result = await attachMcpConfigFile(rt, file, {
        log: (level, message) => level === 'warn' && warns.push(message),
      });
      assert.equal(result, undefined);
      assert.match(warns[0] ?? '', /不是合法 JSON/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('清单内容不合规 → 返回 failed 并记 warn（沉默会让人以为连上了）', async () => {
    const { rt, dir } = runtime();
    const warns: string[] = [];
    try {
      const file = join(dir, 'mcp.json');
      writeFileSync(file, JSON.stringify({ servers: [{ name: 'Bad Name', type: 'http', url: 'http://x' }] }), 'utf8');
      const result = await attachMcpConfigFile(rt, file, {
        log: (level, message) => level === 'warn' && warns.push(message),
      });
      assert.equal(result?.failed.length, 1);
      assert.match(warns[0] ?? '', /未生效/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('合规清单 → 工具真的挂上（注入假客户端，不连真服务）', async () => {
    const { rt, dir } = runtime();
    try {
      const file = join(dir, 'mcp.json');
      writeFileSync(
        file,
        JSON.stringify({ servers: [{ name: 'demo', type: 'http', url: 'http://127.0.0.1:1/mcp' }] }),
        'utf8',
      );
      const result = await attachMcpConfigFile(rt, file, {
        clientOf: async () => ({
          server: { name: 'd', version: '1' },
          listTools: async () => [{ name: 'ping' }],
          callTool: async () => 'pong',
        }),
      });
      assert.deepEqual(result?.connected, [{ name: 'demo', tools: 1 }]);
      assert.equal(rt.registry.resolve('mcp:demo:ping') !== undefined, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
