/**
 * Agent HTTP 面（M3-4 / P2）的契约测试：run 状态/取消、待确认队列、回应审批、进程内计数、
 * 执行历史与 MCP 状态。
 *
 * 用真 `RunStore`/`ApprovalGate`/`AgentHistory`（不 mock 内部实现），只伪造「路由依赖表」这一层；
 * MCP 用假管理器（只验路由透传，管理逻辑另有 mcp-manager.test.ts）。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createApprovalGate } from '../agent/approval-gate.ts';
import type { AuditEntry } from '../agent/audit.ts';
import { createAgentHistory } from '../agent/history.ts';
import type { McpSnapshot } from '../agent/mcp-manager.ts';
import { RunStore } from '../agent/run-store.ts';
import { createHostStats } from '../stats.ts';
import { handleAgentRoutes, parseOrigin } from './agent.ts';
import type { PetRouteDeps, RouteInput } from './types.ts';

/** 假 MCP 管理器：路由只读快照与 reload，管理逻辑不在这里验。 */
const MCP_SNAPSHOT: McpSnapshot = {
  file: '/tmp/mcp.json',
  servers: [{ name: 'fs', type: 'stdio', state: 'connected', tools: 2, at: 1_730_000_000_000 }],
  tools: [{ ref: 'mcp:fs:read_file', server: 'fs', riskLevel: 2, readOnly: false, description: '' }],
};

/** 造一份只满足本领域的依赖。 */
function harness() {
  const runs = new RunStore();
  const stats = createHostStats();
  const history = createAgentHistory();
  let reloads = 0;
  let n = 0;
  const approvals = createApprovalGate({ timeoutMs: 5_000, newId: () => 'req-' + ++n });
  const mcp = {
    snapshot: (): McpSnapshot => MCP_SNAPSHOT,
    reload: async (): Promise<McpSnapshot> => {
      reloads += 1;
      return MCP_SNAPSHOT;
    },
    dispose: (): void => undefined,
  };
  const deps = { runs, approvals, stats, history, mcp } as unknown as PetRouteDeps;
  const call = (rest: string, method = 'GET', body?: string, query = '') =>
    handleAgentRoutes(deps, {
      url: new URL('http://127.0.0.1/pet-xiaobai/' + rest + query),
      rest,
      method,
      ...(body === undefined ? {} : { body }),
    } as RouteInput);
  return { runs, approvals, stats, history, mcp, reloads: () => reloads, call };
}

/** 取应答实体。 */
function objOf(result: unknown): Record<string, unknown> {
  return (result as { obj: Record<string, unknown> }).obj;
}

describe('agent/runs 与 agent/run/:id', () => {
  test('列出 run 快照；未注销 run 的账本为空', async () => {
    const { call, runs } = harness();
    assert.deepEqual(objOf(await call('agent/runs')).runs, []);
    runs.start({ sessionId: 's1', model: 'm' });
    const list = objOf(await call('agent/runs')).runs as Array<{ status: string }>;
    assert.equal(list.length, 1);
    assert.equal(list[0]!.status, 'running');
  });

  test('查单轮状态；未知 run 回失败实体（200 + unknown-run）', async () => {
    const { call, runs } = harness();
    const run = runs.start({ sessionId: 's1', model: 'm' });
    const body = objOf(await call('agent/run/' + run.runId));
    assert.equal(body.ok, true);
    assert.equal((body.run as { status: string }).status, 'running');

    const missing = await call('agent/run/nope');
    assert.equal((missing as { status: number }).status, 200, '业务失败用 200 + 失败实体');
    assert.equal(objOf(missing).reason, 'unknown-run');
  });

  test('取消：真的把状态改成 aborted，重复取消回 cancelled:false', async () => {
    const { call, runs } = harness();
    const run = runs.start({ sessionId: 's1', model: 'm' });
    const first = objOf(await call('agent/run/' + run.runId + '/cancel', 'POST'));
    assert.equal(first.cancelled, true);
    assert.equal(runs.get(run.runId)!.status, 'aborted');
    assert.equal(run.signal.aborted, true, '取消必须让生成侧看到信号');

    const second = objOf(await call('agent/run/' + run.runId + '/cancel', 'POST'));
    assert.equal(second.cancelled, false, '重复取消是幂等的');
    assert.equal(objOf(await call('agent/run/nope/cancel', 'POST')).reason, 'unknown-run');
  });

  test('方法与路径校验', async () => {
    const { call } = harness();
    assert.equal(((await call('agent/runs', 'POST')) as { status: number }).status, 405);
    assert.equal(((await call('agent/run/x', 'POST')) as { status: number }).status, 405);
    assert.equal(((await call('agent/run/x/cancel', 'GET')) as { status: number }).status, 405);
    assert.equal(objOf(await call('agent/run/x/unknown')).reason, 'bad-request');
    assert.equal(await call('state'), undefined, '不是本领域 → 交给后面的处理器');
  });
});

describe('agent/approvals', () => {
  test('列出待确认；回应后从队列消失', async () => {
    const { call, approvals } = harness();
    const pending = approvals.gate.request({
      riskLevel: 2,
      tool: 'builtin:file.write',
      args: { path: 'a' },
      reason: 'r',
    });
    const list = objOf(await call('agent/approvals')).approvals as Array<{
      id: string;
      tool: string;
      riskLabel: string;
    }>;
    assert.equal(list.length, 1);
    assert.equal(list[0]!.id, 'req-1');
    assert.equal(list[0]!.tool, 'builtin:file.write');
    assert.equal(list[0]!.riskLabel, 'L2 需确认');

    const responded = objOf(await call('agent/approvals/req-1', 'POST', '{"verdict":"approved"}'));
    assert.equal(responded.resolved, true);
    assert.equal(await pending, 'approved');
    assert.deepEqual(objOf(await call('agent/approvals')).approvals, []);
  });

  test('已超时/未知 id 的回应回 resolved:false（不是错误）', async () => {
    const { call } = harness();
    assert.equal(objOf(await call('agent/approvals/nope', 'POST', '{"verdict":"denied"}')).resolved, false);
  });

  test('verdict 只接受 approved / denied；坏 JSON 与非法 id 都拒绝', async () => {
    const { call } = harness();
    assert.equal(objOf(await call('agent/approvals/req-1', 'POST', '{"verdict":"maybe"}')).reason, 'bad-request');
    assert.equal(objOf(await call('agent/approvals/req-1', 'POST', '{oops')).reason, 'bad-request');
    assert.equal(objOf(await call('agent/approvals/', 'POST', '{"verdict":"approved"}')).reason, 'bad-request');
    assert.equal(((await call('agent/approvals/req-1', 'GET')) as { status: number }).status, 405);
  });
});

describe('agent/stats —— 进程内计数', () => {
  test('GET 回计数快照：ok + since + says/anims/workStatus/perPet', async () => {
    const { call, stats } = harness();
    const body = objOf(await call('agent/stats'));
    assert.equal(body.ok, true);
    assert.equal(body.since, stats.snapshot().since, 'since 应是计数器创建时刻');
    assert.equal(body.says, 0);
    assert.equal(body.anims, 0);
    assert.deepEqual(body.workStatus, {
      thinking: 0,
      working: 0,
      result: 0,
      waiting: 0,
      success: 0,
      error: 0,
    });
    assert.deepEqual(body.perPet, {});
  });

  test('计数照实透出（清空不算、六档之外不算），方法不是 GET → 405', async () => {
    const { call, stats } = harness();
    stats.observePetWrite('main', 'say', { text: '在呢' });
    stats.observePetWrite('main', 'say', { clear: true });
    stats.observePetWrite('main', 'anim', { name: 'idle' });
    stats.observeSectionWrite('workStatus', { state: 'working' });
    stats.observeSectionWrite('workStatus', { state: 'idle' });
    const body = objOf(await call('agent/stats'));
    assert.equal(body.says, 1);
    assert.equal(body.anims, 1);
    assert.equal((body.workStatus as { working: number }).working, 1);
    assert.deepEqual(body.perPet, { main: { says: 1, anims: 1 } });

    assert.equal(((await call('agent/stats', 'POST')) as { status: number }).status, 405);
    assert.equal(await call('agent/statsx'), undefined, '不是本端点 → 交给后面的处理器');
  });
});

describe('agent/history —— 执行历史', () => {
  /** 一条工具审计事实（执行器写出的形状）。 */
  const toolFact: AuditEntry = {
    ts: 1_730_000_000_000,
    sessionId: 's1',
    runId: 'r1',
    action: 'tool',
    tool: 'builtin:file.write',
    argsSummary: '{"path":"a.txt"}',
    inputOrigin: 'user-typed',
    approval: 'approved',
    ok: true,
    durationMs: 12,
  };

  test('GET：工具与审批摘要按 seq 升序，审批给就地更新后的终态', async () => {
    const { call, history } = harness();
    history.recordTool(toolFact);
    history.recordApproval({
      id: 'req-1',
      riskLevel: 2,
      riskLabel: 'L2 需确认',
      tool: 'builtin:file.write',
      argsSummary: '{"path":"a.txt"}',
      reason: '该操作风险等级为 L2',
      expiresAt: 1_730_000_030_000,
      requestedAt: 1_730_000_000_000,
    });
    history.settleApproval('req-1', 'denied');
    const body = objOf(await call('agent/history'));
    assert.equal(body.ok, true);
    assert.equal(body.next, 2);
    const entries = body.entries as Array<Record<string, unknown>>;
    assert.deepEqual(
      entries.map((entry) => entry.kind),
      ['tool', 'approval'],
    );
    assert.equal(entries[0]?.tool, 'builtin:file.write');
    assert.equal(entries[0]?.ok, true);
    assert.equal(entries[1]?.verdict, 'denied', '裁决后仍是同一条，不是 pending');
    assert.equal(JSON.stringify(body).includes('正文'), false);
  });

  test('after/limit 透传：默认 50 条，limit=0 只回游标', async () => {
    const { call, history } = harness();
    for (let i = 0; i < 60; i++) history.recordTool(toolFact);
    const first = objOf(await call('agent/history'));
    assert.equal((first.entries as unknown[]).length, 50);
    assert.equal(first.next, 50);
    const page = objOf(await call('agent/history', 'GET', undefined, '?after=55&limit=2'));
    assert.deepEqual(
      (page.entries as Array<{ seq: number }>).map((entry) => entry.seq),
      [56, 57],
    );
    assert.equal(page.next, 57);
    const cursorOnly = objOf(await call('agent/history', 'GET', undefined, '?after=60&limit=0'));
    assert.deepEqual(cursorOnly, { ok: true, next: 60, entries: [] });
  });

  test('after/limit 非法 → 200 + bad-request；方法不是 GET → 405', async () => {
    const { call } = harness();
    for (const query of ['?after=-1', '?after=abc', '?limit=1.5', '?limit=201']) {
      const res = (await call('agent/history', 'GET', undefined, query)) as {
        status: number;
        obj: { reason?: string };
      };
      assert.equal(res.status, 200, query);
      assert.equal(res.obj.reason, 'bad-request', query);
    }
    assert.equal(((await call('agent/history', 'POST')) as { status: number }).status, 405);
  });
});

describe('agent/mcp —— 只读状态与重挂', () => {
  test('GET 回快照（file / servers / tools）；方法不是 GET → 405', async () => {
    const { call } = harness();
    const body = objOf(await call('agent/mcp'));
    assert.deepEqual(body, { ok: true, ...MCP_SNAPSHOT });
    assert.equal(((await call('agent/mcp', 'POST')) as { status: number }).status, 405);
    assert.equal(await call('agent/mcp/other'), undefined, '不是本端点 → 交给后面的处理器');
  });

  test('POST /agent/mcp/reload 真的重挂并回同一份快照；GET → 405', async () => {
    const { call, reloads } = harness();
    const body = objOf(await call('agent/mcp/reload', 'POST'));
    assert.equal(reloads(), 1);
    assert.deepEqual(body, { ok: true, ...MCP_SNAPSHOT });
    assert.equal(((await call('agent/mcp/reload', 'GET')) as { status: number }).status, 405);
  });
});

describe('parseOrigin —— 入口来源标注', () => {
  test('缺省按键盘输入；合法来源原样；非法返回 undefined（不猜）', () => {
    assert.equal(parseOrigin(undefined), 'user-typed');
    assert.equal(parseOrigin('user-pasted'), 'user-pasted');
    assert.equal(parseOrigin('tool'), 'tool');
    assert.equal(parseOrigin('user'), undefined);
    assert.equal(parseOrigin(42), undefined);
  });
});

describe('agent/mcp/servers —— 面板服务清单表单', () => {
  /** 造一份带临时数据根与假白名单的路由依赖。 */
  function formHarness(options: { runners?: string[]; existing?: string } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-form-'));
    const file = join(dir, 'mcp.json');
    if (options.existing !== undefined) writeFileSync(file, options.existing, 'utf8');
    let reloads = 0;
    const snapshot: McpSnapshot = { file, servers: [], tools: [] };
    const deps = {
      userRoot: dir,
      plugins: { allowedRunners: () => options.runners ?? ['node', 'npx'] },
      mcp: {
        snapshot: (): McpSnapshot => snapshot,
        reload: async (): Promise<McpSnapshot> => {
          reloads += 1;
          return snapshot;
        },
      },
    } as unknown as PetRouteDeps;
    const call = (method: string, body?: string) =>
      handleAgentRoutes(deps, {
        url: new URL('http://127.0.0.1/pet-xiaobai/agent/mcp/servers'),
        rest: 'agent/mcp/servers',
        method,
        ...(body === undefined ? {} : { body }),
      } as RouteInput);
    return { dir, file, call, reloads: () => reloads };
  }

  test('GET 回脱敏视图：env / headers 只回键名，文件解析失败带 problem', async () => {
    const existing = JSON.stringify({
      servers: [
        {
          name: 'fs',
          type: 'stdio',
          command: 'npx',
          args: ['-y', 'srv'],
          env: { SECRET_TOKEN: 'must-not-leak' },
        },
        { name: 'remote', type: 'http', url: 'https://example.test/mcp', headers: { authorization: 'must-not-leak' } },
      ],
    });
    const h = formHarness({ existing });
    try {
      const body = objOf(await h.call('GET'));
      assert.equal(body.ok, true);
      assert.equal(body.file, h.file);
      assert.deepEqual(body.servers, [
        { name: 'fs', type: 'stdio', command: 'npx', args: ['-y', 'srv'], envKeys: ['SECRET_TOKEN'] },
        { name: 'remote', type: 'http', url: 'https://example.test/mcp', headerKeys: ['authorization'] },
      ]);
      assert.equal(JSON.stringify(body).includes('must-not-leak'), false, '密钥值绝不回显');

      const broken = formHarness({ existing: '{oops' });
      try {
        const bad = objOf(await broken.call('GET'));
        assert.deepEqual(bad.servers, []);
        assert.match(String(bad.problem), /不是合法 JSON/);
      } finally {
        rmSync(broken.dir, { recursive: true, force: true });
      }
    } finally {
      rmSync(h.dir, { recursive: true, force: true });
    }
  });

  test('PUT 写成功：整份替换 + 保留顶层键 + 同名条目沿用 env/headers + 自动重挂', async () => {
    const existing = JSON.stringify({
      note: '手写字段要保留',
      servers: [
        { name: 'fs', type: 'stdio', command: 'node', args: ['old.js'], env: { TOKEN: 'kept' } },
        { name: 'remote', type: 'http', url: 'https://old.test', headers: { authorization: 'kept' } },
      ],
    });
    const h = formHarness({ existing });
    try {
      const body = objOf(
        await h.call(
          'PUT',
          JSON.stringify({
            servers: [
              { name: 'fs', type: 'stdio', command: 'npx', args: ['-y', 'srv'] },
              { name: 'remote', type: 'http', url: 'https://new.test/mcp' },
            ],
          }),
        ),
      );
      assert.equal(body.ok, true);
      assert.equal(h.reloads(), 1, '写完必须重挂一次');
      const written = JSON.parse(readFileSync(h.file, 'utf8')) as {
        note: string;
        servers: Array<Record<string, unknown>>;
      };
      assert.equal(written.note, '手写字段要保留');
      assert.deepEqual(written.servers, [
        { name: 'fs', type: 'stdio', command: 'npx', args: ['-y', 'srv'], env: { TOKEN: 'kept' } },
        { name: 'remote', type: 'http', url: 'https://new.test/mcp', headers: { authorization: 'kept' } },
      ]);
    } finally {
      rmSync(h.dir, { recursive: true, force: true });
    }
  });

  test('不合规整份拒绝：逐行 issues、不写盘、不重挂', async () => {
    const h = formHarness();
    try {
      const body = objOf(
        await h.call(
          'PUT',
          JSON.stringify({
            servers: [
              { name: 'Bad Name', type: 'stdio', command: 'npx' },
              { name: 'fs', type: 'stdio', command: 'curl' },
              { name: 'fs', type: 'http', url: 'not a url' },
            ],
          }),
        ),
      );
      assert.equal(body.ok, false);
      assert.equal(body.reason, 'bad-request');
      const issues = body.issues as Array<{ index: number; message: string }>;
      assert.deepEqual(
        issues.map((issue) => issue.index),
        [0, 1, 2],
      );
      assert.match(issues[0]!.message, /name/);
      assert.match(issues[1]!.message, /allowedRunners/);
      assert.match(issues[2]!.message, /url/);
      assert.equal(existsSync(h.file), false, '校验不过不许写盘');
      assert.equal(h.reloads(), 0, '没写盘就不重挂');
    } finally {
      rmSync(h.dir, { recursive: true, force: true });
    }
  });

  test('现有 mcp.json 解析失败：默认拒绝覆盖，显式 overwrite 才写', async () => {
    const h = formHarness({ existing: '{oops' });
    try {
      const body = objOf(
        await h.call('PUT', JSON.stringify({ servers: [{ name: 'fs', type: 'stdio', command: 'npx' }] })),
      );
      assert.equal(body.ok, false);
      assert.equal(body.needOverwrite, true);
      assert.match(String(body.message), /overwrite: true/);
      assert.equal(readFileSync(h.file, 'utf8'), '{oops', '拒绝时必须原样不动');
      assert.equal(h.reloads(), 0);

      const covered = objOf(
        await h.call(
          'PUT',
          JSON.stringify({ servers: [{ name: 'fs', type: 'stdio', command: 'npx' }], overwrite: true }),
        ),
      );
      assert.equal(covered.ok, true);
      assert.equal(h.reloads(), 1);
      const written = JSON.parse(readFileSync(h.file, 'utf8')) as { servers: unknown[] };
      assert.equal(written.servers.length, 1);
    } finally {
      rmSync(h.dir, { recursive: true, force: true });
    }
  });

  test('方法错 405、坏 JSON 400', async () => {
    const h = formHarness();
    try {
      assert.equal(((await h.call('POST')) as { status: number }).status, 405);
      assert.equal(((await h.call('PUT', '{oops')) as { status: number }).status, 400);
    } finally {
      rmSync(h.dir, { recursive: true, force: true });
    }
  });
});

describe('agent/mcp/test —— 服务「测试连接」', () => {
  /** 造一份带临时数据根、假白名单与假探测的路由依赖。 */
  function probeHarness(options: { runners?: string[]; existing?: string } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-test-'));
    const file = join(dir, 'mcp.json');
    if (options.existing !== undefined) writeFileSync(file, options.existing, 'utf8');
    const seen: Array<Record<string, unknown>> = [];
    const deps = {
      userRoot: dir,
      plugins: { allowedRunners: () => options.runners ?? ['node', 'npx'] },
      mcpProbe: async (server: Record<string, unknown>) => {
        seen.push(server);
        return { ok: true, durationMs: 7, tools: ['read_file'], server: { name: 'demo', version: '1.0.0' } };
      },
    } as unknown as PetRouteDeps;
    const call = (method: string, body?: string) =>
      handleAgentRoutes(deps, {
        url: new URL('http://127.0.0.1/pet-xiaobai/agent/mcp/test'),
        rest: 'agent/mcp/test',
        method,
        ...(body === undefined ? {} : { body }),
      } as RouteInput);
    return { dir, file, call, seen };
  }

  test('合法配置交给探测，结论原样回；不写文件', async () => {
    const h = probeHarness();
    try {
      const body = objOf(
        await h.call(
          'POST',
          JSON.stringify({ server: { name: 'demo', type: 'http', url: 'https://example.test/mcp' } }),
        ),
      );
      assert.equal(body.ok, true);
      assert.deepEqual(body.tools, ['read_file']);
      assert.equal(h.seen.length, 1);
      assert.equal(h.seen[0]?.type, 'http');
      assert.equal(existsSync(h.file), false, '测试连接不写 mcp.json');
    } finally {
      rmSync(h.dir, { recursive: true, force: true });
    }
  });

  test('同名条目没带的 headers 沿用文件里的', async () => {
    const h = probeHarness({
      existing: JSON.stringify({
        servers: [
          { name: 'remote', type: 'http', url: 'https://example.test/mcp', headers: { authorization: 'Bearer t' } },
        ],
      }),
    });
    try {
      const body = objOf(
        await h.call(
          'POST',
          JSON.stringify({ server: { name: 'remote', type: 'http', url: 'https://example.test/mcp' } }),
        ),
      );
      assert.equal(body.ok, true);
      assert.deepEqual(h.seen[0]?.headers, { authorization: 'Bearer t' });
    } finally {
      rmSync(h.dir, { recursive: true, force: true });
    }
  });

  test('不合规整份拒绝（坏地址 / 名单外命令），且不触发探测', async () => {
    const h = probeHarness({ runners: ['node'] });
    try {
      const badUrl = objOf(
        await h.call('POST', JSON.stringify({ server: { name: 'x', type: 'http', url: 'not-a-url' } })),
      );
      assert.equal(badUrl.ok, false);
      assert.equal(badUrl.reason, 'bad-request');
      const denied = objOf(
        await h.call('POST', JSON.stringify({ server: { name: 'x', type: 'stdio', command: 'curl' } })),
      );
      assert.equal(denied.ok, false);
      assert.match(String(denied.message), /allowedRunners/);
      assert.equal(h.seen.length, 0);
    } finally {
      rmSync(h.dir, { recursive: true, force: true });
    }
  });

  test('方法错 405、坏 JSON 400', async () => {
    const h = probeHarness();
    try {
      assert.equal(((await h.call('GET')) as { status: number }).status, 405);
      assert.equal(((await h.call('POST', '{oops')) as { status: number }).status, 400);
    } finally {
      rmSync(h.dir, { recursive: true, force: true });
    }
  });
});
