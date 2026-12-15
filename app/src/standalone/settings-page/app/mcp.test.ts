/**
 * `app/mcp.ts` 的单测：草稿归一、逐行提交体（headers 校验、args 切分）、保存的两类失败（本地不合规 / 服务端逐行 issues + 需覆盖）、删除「文件里已有」的服务会立刻写回并在失败时放回、权限草稿的增删。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FakeNode, installFakeDom } from './testing/fake-dom.ts';

const dom = installFakeDom();
const core = await import('./core.ts');
const overviewModule = await import('./overview.ts');
const mcp = await import('./mcp.ts');
const pets = await import('./pets.ts');
const registry = await import('./registry.ts');

/** 装一份最小草稿与只读数据。 */
function seed(): void {
  pets.initDrafts({ main: { pets: [{ id: 'main' }] } } as unknown as Parameters<typeof pets.initDrafts>[0]);
  mcp.mcpView.draft = [
    {
      name: 'filesystem',
      type: 'stdio',
      command: 'npx',
      args: '-y pkg D:/work',
      url: '',
      headers: '',
      headerKeys: [],
      envKeys: ['DEMO'],
    },
    {
      name: 'remote',
      type: 'http',
      command: '',
      args: '',
      url: 'https://x.test/mcp',
      headers: '',
      headerKeys: ['authorization'],
      envKeys: [],
    },
  ];
  mcp.mcpView.savedNames = new Set(['filesystem']);
  mcp.mcpView.signature = JSON.stringify({ servers: [{ name: 'filesystem', type: 'stdio' }] });
  mcp.mcpView.issues = {};
  mcp.mcpView.dirty = false;
  mcp.mcpView.note = '';
  mcp.mcpView.noteBad = false;
  mcp.mcpView.tab = 'servers';
  mcp.mcpView.openServer = null;
  mcp.mcpView.toolQuery = '';
  mcp.mcpView.toolFilter = 'all';
  mcp.mcpView.toolLimit = 12;
  mcp.mcpView.openGroups = new Set();
  mcp.mcpView.openTools = new Set();
  overviewModule.setOverviewData({
    runs: null,
    approvals: null,
    stats: null,
    memoryOverview: null,
    ai: null,
    voices: null,
    hear: null,
    memoryProviders: null,
    balanceProviders: null,
    channels: null,
    sessions: null,
    outbox: null,
    todos: null,
    notes: null,
    snapshot: null,
    latency: null,
    mcp: {
      servers: [{ name: 'filesystem', state: 'connected', tools: 3 }],
      tools: [],
      file: 'E:/verify/data/mcp.json',
    },
    mcpServers: { servers: [{ name: 'filesystem', type: 'stdio' }] },
  } as Parameters<typeof overviewModule.setOverviewData>[0]);
  dom.byId.set('mcp-cards', new FakeNode('div'));
}

/** 假 fetch。 */
function respond(
  calls: { url: string; method: string; body?: unknown }[],
  reply: (url: string) => { status?: number; body?: unknown },
): void {
  (globalThis as unknown as Record<string, unknown>).fetch = async (
    url: string,
    init: { method?: string; body?: string },
  ) => {
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: init?.body === undefined ? undefined : JSON.parse(init.body),
    });
    const { status = 200, body = null } = reply(url);
    return { ok: status >= 200 && status < 300, status, json: async () => body, blob: async () => ({ size: 1 }) };
  };
}

const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

test('mcpDraftFrom / mcpStateBadge：清单归一与状态胶囊', () => {
  const rows = mcp.mcpDraftFrom({
    servers: [
      { name: 'a', type: 'http', url: 'https://x', headerKeys: ['x'], envKeys: [] },
      { name: 'b', command: 'npx', args: ['-y', 'pkg'] },
    ],
  });
  assert.deepEqual(rows[0], {
    name: 'a',
    type: 'http',
    command: '',
    args: '',
    url: 'https://x',
    headers: '',
    headerKeys: ['x'],
    envKeys: [],
  });
  assert.equal(rows[1]?.type, 'stdio');
  assert.equal(rows[1]?.args, '-y pkg');

  assert.equal((mcp.mcpStateBadge('connected') as unknown as FakeNode).attributes.class, undefined);
  assert.match((mcp.mcpStateBadge('failed') as unknown as FakeNode).className, /warn/);
  assert.match((mcp.mcpStateBadge('configured') as unknown as FakeNode).className, /warn/);
  assert.match((mcp.mcpStateBadge('off') as unknown as FakeNode).className, /badge off/);
});

test('mcpRowBody：headers 必须是 JSON 对象且值为字符串；args 按空白切', () => {
  const base = {
    name: 'x',
    type: 'http' as const,
    command: '',
    args: '',
    url: ' https://x ',
    headers: '',
    headerKeys: [],
    envKeys: [],
  };
  assert.deepEqual(mcp.mcpRowBody(base).value, { name: 'x', type: 'http', url: 'https://x' });
  assert.deepEqual(mcp.mcpRowBody({ ...base, headers: '{"a":"b"}' }).value, {
    name: 'x',
    type: 'http',
    url: 'https://x',
    headers: { a: 'b' },
  });
  assert.match(mcp.mcpRowBody({ ...base, headers: 'not json' }).error ?? '', /必须是 JSON 对象/);
  assert.match(mcp.mcpRowBody({ ...base, headers: '{"a":1}' }).error ?? '', /值必须是字符串：a/);
  // 只贴一串 API 密钥（用户真实场景）：按 Authorization: Bearer 发送，不再要求手写 JSON
  assert.deepEqual(mcp.mcpRowBody({ ...base, headers: 'sk-test-not-a-real-key-123456' }).value, {
    name: 'x',
    type: 'http',
    url: 'https://x',
    headers: { Authorization: 'Bearer sk-test-not-a-real-key-123456' },
  });
  assert.deepEqual(mcp.mcpRowBody({ ...base, headers: '{"X-API-Key":"k"}' }).value, {
    name: 'x',
    type: 'http',
    url: 'https://x',
    headers: { 'X-API-Key': 'k' },
  });

  const stdio = { ...base, type: 'stdio' as const, command: ' npx ', args: ' -y  pkg ' };
  assert.deepEqual(mcp.mcpRowBody(stdio).value, { name: 'x', type: 'stdio', command: 'npx', args: ['-y', 'pkg'] });
});

test('saveMcpServers：本地有不合规行时只标红不提交', async () => {
  seed();
  const calls: { url: string; method: string }[] = [];
  respond(calls, () => ({ body: {} }));
  mcp.mcpView.draft![1]!.headers = 'bad json';
  await mcp.saveMcpServers();
  assert.equal(calls.length, 0, '本地校验没过就不发请求');
  assert.equal(mcp.mcpView.issues[1]?.includes('JSON'), true);
  assert.equal(mcp.mcpView.noteBad, true);
  assert.match(mcp.mcpView.note, /1 行填得不对/);
});

test('saveMcpServers：服务端逐行 issues + needOverwrite 原样落到界面，成功后重读清单', async () => {
  seed();
  const calls: { url: string; method: string; body?: unknown }[] = [];
  respond(calls, (url) =>
    url.endsWith('/agent/mcp/servers') && calls.some((one) => one.method === 'PUT')
      ? { body: { servers: [{ name: 'filesystem', type: 'stdio' }] } }
      : url.endsWith('/agent/mcp/servers')
        ? { body: { servers: [{ name: 'filesystem', type: 'stdio' }] } }
        : { body: {} },
  );
  // 第一次 PUT：服务端说第 0 行有问题，并且要覆盖
  let putCount = 0;
  (globalThis as unknown as Record<string, unknown>).fetch = async (
    url: string,
    init: { method?: string; body?: string },
  ) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body === undefined ? undefined : JSON.parse(init.body) });
    if (method === 'PUT') {
      putCount += 1;
      if (putCount === 1) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: false,
            message: 'mcp.json 未生效',
            issues: [{ index: 0, message: '命令不在白名单' }],
            needOverwrite: true,
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ servers: [{ name: 'filesystem', state: 'connected' }] }) };
    }
    return { ok: true, status: 200, json: async () => ({ servers: [{ name: 'filesystem', type: 'stdio' }] }) };
  };

  await mcp.saveMcpServers();
  assert.equal(calls[0]?.method, 'PUT');
  assert.equal(mcp.mcpView.issues[0], '命令不在白名单');
  assert.equal(mcp.mcpView.overwrite, true);
  assert.equal(mcp.mcpView.noteBad, true);

  // 第二次（带覆盖）：成功 → 清脏、重读清单
  calls.length = 0;
  await mcp.saveMcpServers(true, '已保存并重连。');
  assert.deepEqual(calls[0]?.body, {
    servers: [
      { name: 'filesystem', type: 'stdio', command: 'npx', args: ['-y', 'pkg', 'D:/work'] },
      { name: 'remote', type: 'http', url: 'https://x.test/mcp' },
    ],
    overwrite: true,
  });
  assert.equal(mcp.mcpView.dirty, false);
  assert.equal(mcp.mcpView.noteBad, false);
  assert.equal(mcp.mcpView.savedNames?.has('filesystem'), true);
});

test('removeMcpRow：文件里已有的服务要确认 + 立刻写回；失败时放回草稿', async () => {
  seed();
  const calls: { url: string; method: string }[] = [];
  (globalThis as unknown as Record<string, unknown>).fetch = async (url: string, init: { method?: string }) => {
    calls.push({ url, method: init?.method ?? 'GET' });
    if ((init?.method ?? 'GET') === 'PUT') {
      return { ok: true, status: 200, json: async () => ({ ok: false, message: '写盘失败' }) };
    }
    return { ok: true, status: 200, json: async () => ({ servers: [] }) };
  };
  registry.resetPanels();
  const pending = mcp.removeMcpRow(0);
  await tick();
  const mask = dom.body.children[dom.body.children.length - 1] as FakeNode;
  const actions = (mask.children[0] as FakeNode).children[2] as FakeNode;
  actions.children[1]?.fire('click');
  await pending;
  assert.equal(
    calls.some((one) => one.method === 'PUT'),
    true,
    '已有的服务要立刻写回',
  );
  assert.equal(mcp.mcpView.draft?.length, 2, '写回失败要把这一行放回去');
  assert.equal(mcp.mcpView.noteBad, true);
});

test('setMcpPermission：空值清理干净，置脏', () => {
  seed();
  core.state.globals!.mcp = {
    permissions: {},
    autoApproveReadOnly: false,
    approvalTimeoutSec: 30,
    allowedRunners: null,
  };
  mcp.setMcpPermission('tools:write', { risk: 3 });
  assert.deepEqual(core.state.globals!.mcp.permissions['tools:write'], { risk: 3 });
  mcp.setMcpPermission('tools:write', { allow: true });
  assert.deepEqual(core.state.globals!.mcp.permissions['tools:write'], { risk: 3, allow: true });
  mcp.setMcpPermission('tools:write', { risk: undefined, allow: false });
  assert.equal('tools:write' in core.state.globals!.mcp.permissions, false, '都空就整条删掉');
  assert.equal(core.state.dirty, true);
});

test('setMcpAutoApproveReadOnly：写开关、置脏、进提交体', () => {
  seed();
  core.state.globals!.mcp = {
    permissions: {},
    autoApproveReadOnly: false,
    approvalTimeoutSec: 30,
    allowedRunners: null,
  };
  core.state.dirty = false;
  assert.equal(mcp.mcpAutoApproveReadOnly(), false);
  mcp.setMcpAutoApproveReadOnly(true);
  assert.equal(mcp.mcpAutoApproveReadOnly(), true);
  assert.equal(core.state.globals!.mcp.autoApproveReadOnly, true);
  assert.equal(core.state.dirty, true);
  const body = pets.petsBody() as { mcp?: { autoApproveReadOnly?: boolean } };
  assert.equal(body.mcp?.autoApproveReadOnly, true);
});

test('setMcpApprovalTimeoutSec：夹到 5–300、置脏、进提交体', () => {
  seed();
  core.state.globals!.mcp = {
    permissions: {},
    autoApproveReadOnly: false,
    approvalTimeoutSec: 30,
    allowedRunners: null,
  };
  core.state.dirty = false;
  assert.equal(mcp.mcpApprovalTimeoutSec(), 30);
  mcp.setMcpApprovalTimeoutSec(1);
  assert.equal(mcp.mcpApprovalTimeoutSec(), 5, '低于下限夹到 5');
  mcp.setMcpApprovalTimeoutSec(999);
  assert.equal(mcp.mcpApprovalTimeoutSec(), 300, '高于上限夹到 300');
  mcp.setMcpApprovalTimeoutSec(120.6);
  assert.equal(mcp.mcpApprovalTimeoutSec(), 121);
  const body = pets.petsBody() as { mcp?: { approvalTimeoutSec?: number } };
  assert.equal(body.mcp?.approvalTimeoutSec, 121);
  assert.equal(core.state.dirty, true);
});

/** 在假 DOM 树里按 id 找节点（make 写的是属性，动态节点也不进 dom.byId 索引）。 */
function nodeById(root: FakeNode, id: string): FakeNode | undefined {
  if (root.attributes.id === id || root.id === id) return root;
  for (const child of root.children) {
    const hit = nodeById(child, id);
    if (hit) return hit;
  }
  return undefined;
}

test('filterMcpTools：搜索名 / 描述 / 服务；只读 / 写 / 已改筛选', () => {
  const tools = [
    {
      ref: 'mcp:fs.read',
      description: '读文件 Read file',
      server: 'fs',
      riskLevel: 1,
      readOnly: true,
      readOnlyHint: true,
    },
    { ref: 'mcp:fs.write', description: '写文件', server: 'fs', riskLevel: 2, readOnly: false },
    { ref: 'mcp:net.search', description: 'Search', server: 'net', riskLevel: 1, readOnly: true },
  ];
  assert.equal(mcp.filterMcpTools(tools, '', 'all').length, 3);
  assert.deepEqual(
    mcp.filterMcpTools(tools, 'fs', 'all').map((tool) => tool.ref),
    ['mcp:fs.read', 'mcp:fs.write'],
    '服务名也参与搜索',
  );
  assert.deepEqual(
    mcp.filterMcpTools(tools, 'read', 'all').map((tool) => tool.ref),
    ['mcp:fs.read'],
  );
  assert.deepEqual(
    mcp.filterMcpTools(tools, '', 'readonly').map((tool) => tool.ref),
    ['mcp:fs.read'],
    '声明只读（readOnlyHint）筛选',
  );
  assert.deepEqual(
    mcp.filterMcpTools(tools, '', 'changed', { 'mcp:fs.write': { allow: true } }).map((tool) => tool.ref),
    ['mcp:fs.write'],
  );
});

test('renderMcp：摘要常驻，服务页签默认折叠、展开后才有表单字段', () => {
  seed();
  core.state.globals!.mcp = {
    permissions: {},
    autoApproveReadOnly: false,
    approvalTimeoutSec: 30,
    allowedRunners: null,
  };
  mcp.mcpView.draft = [
    {
      name: 'filesystem',
      type: 'stdio',
      command: 'npx',
      args: '',
      url: '',
      headers: '',
      headerKeys: [],
      envKeys: ['DEMO'],
    },
  ];
  overviewModule.setOverviewData({
    ...(overviewModule.overview as NonNullable<typeof overviewModule.overview>),
    mcp: {
      file: 'E:/verify/data/mcp.json',
      servers: [{ name: 'filesystem', type: 'stdio', state: 'failed', error: '起不来' }],
      tools: [
        {
          ref: 'mcp:fs.read',
          description: '读文件',
          server: 'filesystem',
          riskLevel: 2,
          readOnly: false,
          readOnlyHint: true,
        },
      ],
    },
  } as Parameters<typeof overviewModule.setOverviewData>[0]);
  mcp.mcpView.tab = 'servers';
  mcp.mcpView.openServer = null;
  mcp.renderMcp();
  const host = dom.byId.get('mcp-cards') as FakeNode;
  assert.equal(host.children.length, 3, '摘要 + 页签 + 当前页签卡片');
  assert.match(host.textContent, /配置：E:\/verify\/data\/mcp\.json/);
  assert.match(host.textContent, /当前已连接 0 台 \/ 清单 1 台/);
  assert.match(host.textContent, /工具 1 · 声明只读 1/);
  assert.match(host.textContent, /起不来/, '服务错误写进折叠行摘要');
  assert.match(host.textContent, /服务（1）/);
  assert.match(host.textContent, /工具（1）/);
  assert.equal(nodeById(host, 'mcp-name-0'), undefined, '折叠时表单不渲染');

  mcp.mcpView.openServer = 0;
  mcp.renderMcp();
  const field = nodeById(host, 'mcp-name-0');
  assert.ok(field, '点开后才出现表单');
  assert.equal(field?.value, 'filesystem');
  assert.ok(nodeById(host, 'mcp-type-0'));
  assert.ok(nodeById(host, 'mcp-command-0'));
});

test('renderMcp 工具页签：默认折叠、分组展开、工具详情与搜索筛选', () => {
  seed();
  core.state.globals!.mcp = {
    permissions: {},
    autoApproveReadOnly: false,
    approvalTimeoutSec: 30,
    allowedRunners: null,
  };
  overviewModule.setOverviewData({
    ...(overviewModule.overview as NonNullable<typeof overviewModule.overview>),
    mcp: {
      file: 'E:/verify/data/mcp.json',
      servers: [],
      tools: [
        {
          ref: 'mcp:fs.read',
          description: '读文件',
          server: 'filesystem',
          riskLevel: 2,
          readOnly: false,
          readOnlyHint: true,
        },
        { ref: 'mcp:fs.write', description: '写文件', server: 'filesystem', riskLevel: 2, readOnly: false },
        { ref: 'mcp:net.search', description: '搜索', server: 'other', riskLevel: 1, readOnly: true },
      ],
    },
  } as Parameters<typeof overviewModule.setOverviewData>[0]);
  mcp.mcpView.tab = 'tools';
  mcp.mcpView.toolQuery = '';
  mcp.mcpView.toolFilter = 'all';
  mcp.mcpView.toolLimit = 12;
  mcp.mcpView.openGroups = new Set();
  mcp.mcpView.openTools = new Set();
  mcp.renderMcp();
  const host = dom.byId.get('mcp-cards') as FakeNode;
  assert.match(host.textContent, /显示 0 \/ 3 个/);
  assert.equal(host.textContent.includes('mcp:fs.read'), false, '分组折叠时工具行不出现');
  assert.ok(nodeById(host, 'mcp-tool-search'), '工具页签有搜索框');
  assert.ok(nodeById(host, 'mcp-tool-filter-readonly'), '工具页签有筛选 chip');

  mcp.mcpView.openGroups.add('filesystem');
  mcp.renderMcp();
  assert.match(host.textContent, /mcp:fs\.read/);
  assert.match(host.textContent, /mcp:fs\.write/);
  assert.match(host.textContent, /显示 2 \/ 3 个/);
  assert.equal(host.textContent.includes('mcp:net.search'), false);

  mcp.mcpView.openTools.add('mcp:fs.read');
  mcp.renderMcp();
  assert.match(host.textContent, /读文件/);
  assert.match(host.textContent, /服务器声明只读/);
  assert.ok(nodeById(host, 'mcp-risk-mcp-fs-read'));
  assert.ok(nodeById(host, 'mcp-allow-mcp-fs-read'));

  mcp.mcpView.toolQuery = 'read';
  mcp.renderMcp();
  assert.match(host.textContent, /显示 1 \/ 1 个（共 3 个，已筛选）/);
  assert.match(host.textContent, /mcp:fs\.read/);
  assert.equal(host.textContent.includes('mcp:fs.write'), false);
});

test('renderMcp 高级页签：审批策略与保存权限（既有 id 保留）', () => {
  seed();
  core.state.globals!.mcp = {
    permissions: {},
    autoApproveReadOnly: false,
    approvalTimeoutSec: 30,
    allowedRunners: null,
  };
  overviewModule.setOverviewData({
    ...(overviewModule.overview as NonNullable<typeof overviewModule.overview>),
    mcp: {
      file: 'E:/verify/data/mcp.json',
      servers: [],
      tools: [
        {
          ref: 'mcp:fs.read',
          description: '读文件',
          server: 'filesystem',
          riskLevel: 1,
          readOnly: true,
          readOnlyHint: true,
        },
      ],
    },
  } as Parameters<typeof overviewModule.setOverviewData>[0]);
  mcp.mcpView.tab = 'advanced';
  mcp.renderMcp();
  const host = dom.byId.get('mcp-cards') as FakeNode;
  assert.match(host.textContent, /IM 里只读 MCP 工具免审/);
  assert.match(host.textContent, /审批等待超时（秒）/);
  assert.match(host.textContent, /当前 1 个工具声明只读/);
  assert.ok(nodeById(host, 'mcp-approval-timeout'));
  assert.ok(nodeById(host, 'mcp-auto-readonly'));
  assert.ok(nodeById(host, 'mcp-save'));
  assert.ok(nodeById(host, 'mcp-status'));
});
