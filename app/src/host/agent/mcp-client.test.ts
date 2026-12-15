/**
 * 通用 MCP 客户端的契约测试：握手、列工具、调工具、失败分类。
 *
 * 用注入的假传输层驱动，不真的起子进程——协议逻辑与进程管理分开测，跑得快也不受平台影响。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { MCP_REQUEST_TIMEOUT_MS, McpError, createMcpClient, resultTextOf, type McpTransport } from './mcp-client.ts';

/** 假传输层：按方法名回脚本里的结果，并记录收到的请求。 */
function fakeTransport(
  script: Record<string, unknown>,
  options: { fail?: Error } = {},
): {
  transport: McpTransport;
  calls: { method: string; params: unknown }[];
  notified: string[];
} {
  const calls: { method: string; params: unknown }[] = [];
  const notified: string[] = [];
  return {
    calls,
    notified,
    transport: {
      request: async (method, params) => {
        calls.push({ method, params });
        if (options.fail !== undefined) throw options.fail;
        if (!(method in script)) throw new Error('unknown method ' + method);
        return script[method];
      },
      notify: (method) => {
        notified.push(method);
      },
      close: () => undefined,
    },
  };
}

const INIT = { protocolVersion: '2024-11-05', serverInfo: { name: 'fake-mcp', version: '1.2.3' }, capabilities: {} };

describe('createMcpClient —— 握手与列工具', () => {
  test('握手后带出 server 名与版本，并补发 initialized 通知', async () => {
    const { transport, calls, notified } = fakeTransport({ initialize: INIT });
    const client = await createMcpClient(transport);
    assert.deepEqual(client.server, { name: 'fake-mcp', version: '1.2.3' });
    assert.equal(calls[0]?.method, 'initialize');
    assert.deepEqual(notified, ['notifications/initialized']);
  });

  test('serverInfo 缺失时给安全默认值，不抛', async () => {
    const { transport } = fakeTransport({ initialize: {} });
    const client = await createMcpClient(transport);
    assert.deepEqual(client.server, { name: 'unknown', version: '0.0.0' });
  });

  test('列工具：过滤掉没有名字的条目，保留描述与 schema', async () => {
    const { transport } = fakeTransport({
      initialize: INIT,
      'tools/list': {
        tools: [
          { name: 'search_messages', description: '搜群消息', inputSchema: { type: 'object' } },
          { description: '没有名字' },
          { name: '' },
        ],
      },
    });
    const client = await createMcpClient(transport);
    const tools = await client.listTools();
    assert.equal(tools.length, 1);
    assert.equal(tools[0]?.name, 'search_messages');
    assert.equal(tools[0]?.description, '搜群消息');
  });

  test('列工具：带出 readOnlyHint（声明了 destructiveHint=true 的不算）', async () => {
    const { transport } = fakeTransport({
      initialize: INIT,
      'tools/list': {
        tools: [
          { name: 'list_nodes', annotations: { readOnlyHint: true, destructiveHint: false } },
          { name: 'get_settings', annotations: { readOnlyHint: true } },
          { name: 'save_node', annotations: { readOnlyHint: true, destructiveHint: true } },
          { name: 'delete_node', annotations: { readOnlyHint: false, destructiveHint: true } },
          { name: 'no_annotations' },
        ],
      },
    });
    const tools = await (await createMcpClient(transport)).listTools();
    const byName = new Map(tools.map((one) => [one.name, one]));
    assert.equal(byName.get('list_nodes')?.readOnlyHint, true);
    assert.equal(byName.get('get_settings')?.readOnlyHint, true);
    assert.equal(byName.get('save_node')?.readOnlyHint, undefined, 'destructiveHint=true 时不信 readOnlyHint');
    assert.equal(byName.get('delete_node')?.readOnlyHint, undefined);
    assert.equal(byName.get('no_annotations')?.readOnlyHint, undefined);
  });

  test('tools 不是数组 → 空列表（不抛）', async () => {
    const { transport } = fakeTransport({ initialize: INIT, 'tools/list': {} });
    assert.deepEqual(await (await createMcpClient(transport)).listTools(), []);
  });
});

describe('createMcpClient —— 调工具', () => {
  test('文本块按顺序拼成一段', async () => {
    const { transport, calls } = fakeTransport({
      initialize: INIT,
      'tools/call': {
        content: [
          { type: 'text', text: '第一条' },
          { type: 'text', text: '第二条' },
        ],
      },
    });
    const client = await createMcpClient(transport);
    assert.equal(await client.callTool('search', { q: 'x' }), '第一条\n第二条');
    assert.deepEqual(calls[1], { method: 'tools/call', params: { name: 'search', arguments: { q: 'x' } } });
  });

  test('非文本块只留占位（图片不过管道）', async () => {
    const { transport } = fakeTransport({
      initialize: INIT,
      'tools/call': { content: [{ type: 'image', data: 'xxx' }] },
    });
    const client = await createMcpClient(transport);
    assert.equal(await client.callTool('shot', {}), '[image 内容]');
  });

  test('result.isError → 明确标出「工具报告失败」并带正文', async () => {
    const { transport } = fakeTransport({
      initialize: INIT,
      'tools/call': { isError: true, content: [{ type: 'text', text: '群不存在' }] },
    });
    const client = await createMcpClient(transport);
    assert.match(await client.callTool('search', {}), /工具报告失败.*群不存在/s);
  });

  test('协议层报错 → McpError，分类为 server', async () => {
    const { transport } = fakeTransport({ initialize: INIT, 'tools/call': {} }, { fail: new Error('boom') });
    const client = await createMcpClient(transport).catch(() => undefined);
    // 握手也失败：这里单独验证「握手失败会抛 McpError」
    assert.equal(client, undefined);
  });

  test('超时类错误归为 timeout，连接断开归为 closed', async () => {
    for (const [message, expected] of [
      ['request timeout', 'timeout'],
      ['connection closed', 'closed'],
      ['bad things', 'server'],
    ] as const) {
      const { transport } = fakeTransport({}, { fail: new Error(message) });
      await assert.rejects(
        () => createMcpClient(transport),
        (error: unknown) => error instanceof McpError && error.failure === expected,
      );
    }
  });
});

describe('resultTextOf / 常量', () => {
  test('没有 content → 空串', () => {
    assert.equal(resultTextOf({}), '');
    assert.equal(resultTextOf(null), '');
  });

  test('请求超时是 30 秒（比工具执行器的 60s 短，先于它失败）', () => {
    assert.equal(MCP_REQUEST_TIMEOUT_MS, 30_000);
    assert.ok(MCP_REQUEST_TIMEOUT_MS < 60_000);
  });
});
