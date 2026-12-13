/**
 * MCP 管理器的契约测试：配置缺失/坏 JSON、逐台失败隔离、reload 摘旧工具并关旧传输、ref 解析。
 *
 * 全程注入假 transport / client，不连任何真 server：验的是接线与收尾，不是协议。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createMcpManager } from './mcp-manager.ts';
import { createPetToolRuntime } from './tool-calls.ts';
import type { McpClient, McpTransport } from './mcp-client.ts';
import type { McpServerConfig } from './mcp-config.ts';

/** 假 transport：带上 server 名，`close()` 记一笔（顺序即收尾顺序）。 */
interface FakeTransport extends McpTransport {
  readonly name: string;
}

/** 造一个临时数据根 + 假传输/客户端的管理器。 */
function harness(
  options: {
    /** server 名 → 它列出的工具名；测试中途可直接改这个对象。 */
    tools?: Record<string, string[]>;
    /** 这些 server 的传输层起不来（模拟 connect timeout）。 */
    broken?: readonly string[];
    /** 这些 server 连上了但列工具失败。 */
    listFail?: readonly string[];
    /** 让 clientOf 卡在这里（验证 configured 中途态）。 */
    hold?: Promise<void>;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'pet-xiaobai-mcp-manager-'));
  const runtime = createPetToolRuntime({ root: dir });
  const file = join(dir, 'mcp.json');
  const warns: string[] = [];
  const closed: string[] = [];
  const toolMap: Record<string, string[]> = { ...(options.tools ?? {}) };
  const broken = new Set(options.broken ?? []);
  const listFail = new Set(options.listFail ?? []);
  let clock = 1_000;

  const transportOf = (config: McpServerConfig): McpTransport => {
    if (broken.has(config.name)) throw new Error('connect timeout');
    const transport: FakeTransport = {
      name: config.name,
      request: async () => ({}),
      close: () => closed.push(config.name),
    };
    return transport;
  };
  const clientOf = async (transport: McpTransport): Promise<McpClient> => {
    const name = (transport as FakeTransport).name;
    if (options.hold !== undefined) await options.hold;
    return {
      server: { name: 'fake', version: '1' },
      listTools: async () => {
        if (listFail.has(name)) throw new Error('list failed');
        return (toolMap[name] ?? []).map((tool) => ({ name: tool, description: 'd' }));
      },
      callTool: async (tool) => 'called:' + name + ':' + tool,
    };
  };
  const manager = createMcpManager({
    runtime,
    file,
    transportOf,
    clientOf,
    log: (level, message) => {
      if (level === 'warn') warns.push(message);
    },
    now: () => clock,
  });
  /** 一台 http server 的最小配置。 */
  const config = (name: string): McpServerConfig => ({ name, type: 'http', url: 'http://127.0.0.1:1/mcp' });
  const writeConfig = (servers: readonly unknown[]): void => {
    writeFileSync(file, JSON.stringify({ servers }), 'utf8');
  };
  return {
    dir,
    file,
    runtime,
    manager,
    warns,
    closed,
    toolMap,
    config,
    writeConfig,
    tick: (ms: number) => {
      clock += ms;
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

describe('createMcpManager —— 配置读取', () => {
  test('文件不存在 → 空快照（未配置不是错误）', async () => {
    const h = harness();
    try {
      assert.deepEqual(await h.manager.reload(), { file: h.file, servers: [], tools: [] });
    } finally {
      h.cleanup();
    }
  });

  test('JSON 坏了 → 空快照 + 一条 warn，不抛', async () => {
    const h = harness();
    try {
      writeFileSync(h.file, '{oops', 'utf8');
      assert.deepEqual(await h.manager.reload(), { file: h.file, servers: [], tools: [] });
      assert.match(h.warns[0] ?? '', /不是合法 JSON/);
    } finally {
      h.cleanup();
    }
  });

  test('清单不合规 → 空快照 + 一条 warn（沉默会让人以为连上了）', async () => {
    const h = harness();
    try {
      h.writeConfig([{ name: 'Bad Name', type: 'http', url: 'http://x' }]);
      assert.deepEqual(await h.manager.reload(), { file: h.file, servers: [], tools: [] });
      assert.match(h.warns[0] ?? '', /未生效/);
    } finally {
      h.cleanup();
    }
  });
});

describe('createMcpManager —— 逐台隔离与快照', () => {
  test('一台失败一台成功：状态与工具各归各的（server 由 ref 解析）', async () => {
    const h = harness({ broken: ['bad'], tools: { good: ['read_file', 'write_file'] } });
    try {
      h.writeConfig([h.config('bad'), h.config('good')]);
      const snapshot = await h.manager.reload();
      assert.deepEqual(snapshot.servers, [
        { name: 'bad', type: 'http', state: 'failed', tools: 0, error: 'connect timeout', at: 1_000 },
        { name: 'good', type: 'http', state: 'connected', tools: 2, at: 1_000 },
      ]);
      // 外部工具的风险下限由宿主裁定（L2），且一律按「写」处理
      assert.deepEqual(snapshot.tools, [
        { ref: 'mcp:good:read_file', server: 'good', riskLevel: 2, readOnly: false, description: 'd' },
        { ref: 'mcp:good:write_file', server: 'good', riskLevel: 2, readOnly: false, description: 'd' },
      ]);
      assert.deepEqual(h.closed, [], '连上的那台还在用，不能关');
      assert.equal(h.runtime.registry.resolve('mcp:bad:read_file'), undefined);
    } finally {
      h.cleanup();
    }
  });

  test('列工具失败的连接也要收掉（stdio 那边是已起的子进程）', async () => {
    const h = harness({ listFail: ['flaky'] });
    try {
      h.writeConfig([h.config('flaky')]);
      const snapshot = await h.manager.reload();
      assert.equal(snapshot.servers[0]?.state, 'failed');
      assert.equal(snapshot.servers[0]?.error, 'list failed');
      assert.deepEqual(h.closed, ['flaky']);
      assert.deepEqual(snapshot.tools, []);
    } finally {
      h.cleanup();
    }
  });

  test('连接期间是 configured：配置有、还没有本次结论（at=0）', async () => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const h = harness({ hold, tools: { demo: ['ping'] } });
    try {
      h.writeConfig([h.config('demo')]);
      const pending = h.manager.reload();
      assert.deepEqual(h.manager.snapshot().servers, [
        { name: 'demo', type: 'http', state: 'configured', tools: 0, at: 0 },
      ]);
      assert.equal(h.manager.reload(), pending, '并发点重连应复用同一次在途挂载');
      release();
      const done = await pending;
      assert.equal(done.servers[0]?.state, 'connected');
      assert.equal(done.servers[0]?.at, 1_000);
    } finally {
      h.cleanup();
    }
  });
});

describe('createMcpManager —— 重挂收尾', () => {
  test('reload 先关旧传输、摘旧工具，再连新的', async () => {
    const h = harness();
    try {
      h.toolMap.old = ['a'];
      h.writeConfig([h.config('old')]);
      await h.manager.reload();
      assert.notEqual(h.runtime.registry.resolve('mcp:old:a'), undefined);

      h.toolMap.fresh = ['b'];
      h.writeConfig([h.config('fresh')]);
      const snapshot = await h.manager.reload();
      assert.deepEqual(h.closed, ['old'], '旧传输必须关掉（否则子进程成孤儿）');
      assert.equal(h.runtime.registry.resolve('mcp:old:a'), undefined, '旧工具必须摘干净');
      assert.notEqual(h.runtime.registry.resolve('mcp:fresh:b'), undefined);
      assert.deepEqual(
        snapshot.tools.map((tool) => tool.ref),
        ['mcp:fresh:b'],
      );
      assert.deepEqual(
        snapshot.servers.map((server) => [server.name, server.state, server.tools]),
        [['fresh', 'connected', 1]],
      );
    } finally {
      h.cleanup();
    }
  });

  test('dispose：关传输、摘工具、清状态', async () => {
    const h = harness({ tools: { demo: ['ping'] } });
    try {
      h.writeConfig([h.config('demo')]);
      await h.manager.reload();
      h.manager.dispose();
      assert.deepEqual(h.closed, ['demo']);
      assert.deepEqual(
        h.runtime.registry.list().filter((tool) => tool.ref.startsWith('mcp:')),
        [],
      );
      assert.deepEqual(h.manager.snapshot(), { file: h.file, servers: [], tools: [] });
    } finally {
      h.cleanup();
    }
  });

  test('卸载期间在途的连接当场收掉（不留孤儿传输与工具）', async () => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const h = harness({ hold, tools: { demo: ['ping'] } });
    try {
      h.writeConfig([h.config('demo')]);
      const pending = h.manager.reload();
      h.manager.dispose();
      release();
      const done = await pending;
      assert.deepEqual(h.closed, ['demo'], '在途连接必须关掉');
      assert.deepEqual(done, { file: h.file, servers: [], tools: [] });
      assert.deepEqual(
        h.runtime.registry.list().filter((tool) => tool.ref.startsWith('mcp:')),
        [],
      );
    } finally {
      h.cleanup();
    }
  });
});
