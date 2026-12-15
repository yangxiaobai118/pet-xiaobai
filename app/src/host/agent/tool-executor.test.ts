/**
 * 工具执行器（M3-2）的契约测试：超时、截断、并发、审批、取消。
 *
 * 这些是 6.6 的行为条款，全部用假实现 + 注入时钟/预算验证，不碰网络与磁盘。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { withBudgets } from './contracts.ts';
import { ToolRegistry } from './tool-registry.ts';
import { createToolExecutor, type ToolHandler } from './tool-executor.ts';

/** 造一份执行器：注册若干工具（ref → handler）并返回 execute。 */
function harness(
  tools: Record<
    string,
    { handler: ToolHandler; readOnly?: boolean; readOnlyHint?: boolean; suggestedRisk?: 0 | 1 | 2 | 3 }
  >,
  options: {
    budgets?: Parameters<typeof withBudgets>[0];
    permissions?: Parameters<typeof createToolExecutor>[0]['permissions'];
    readOnlyAutoApprove?: Parameters<typeof createToolExecutor>[0]['readOnlyAutoApprove'];
  } = {},
) {
  const registry = new ToolRegistry();
  const implementations = new Map<string, { run: ToolHandler }>();
  for (const [ref, def] of Object.entries(tools)) {
    registry.register({
      ref,
      name: ref,
      readOnly: def.readOnly === true,
      ...(def.readOnlyHint === true ? { readOnlyHint: true } : {}),
      suggestedRisk: def.suggestedRisk ?? 0,
    });
    implementations.set(ref, { run: def.handler });
  }
  const executor = createToolExecutor({
    registry,
    implementations,
    ...(options.budgets === undefined ? {} : { budgets: withBudgets(options.budgets) }),
    ...(options.permissions === undefined ? {} : { permissions: options.permissions }),
    ...(options.readOnlyAutoApprove === undefined ? {} : { readOnlyAutoApprove: options.readOnlyAutoApprove }),
  });
  const call = (ref: string, extra: Record<string, unknown> = {}) =>
    executor.execute({
      ref,
      args: {},
      sessionId: 's1',
      runId: 'r1',
      callId: 'c1',
      inputOrigin: 'user-typed',
      signal: new AbortController().signal,
      ...extra,
    });
  return { call, registry, executor };
}

describe('ToolExecutor —— 正常与失败', () => {
  test('成功：内容原样返回、时长有值、不标记截断', async () => {
    const { call } = harness({ 'builtin:echo.say': { handler: () => 'hi', readOnly: true } });
    const result = await call('builtin:echo.say');
    assert.deepEqual(
      { ok: result.ok, content: result.content, truncated: result.truncated },
      { ok: true, content: 'hi', truncated: false },
    );
    assert.equal(typeof result.durationMs, 'number');
  });

  test('未注册工具 / 无实现：TOOL_FAILED，不抛', async () => {
    const registry = new ToolRegistry();
    registry.register({ ref: 'builtin:ghost.tool', name: 'ghost' });
    const executor = createToolExecutor({ registry, implementations: new Map() });
    const result = await executor.execute({
      ref: 'builtin:ghost.tool',
      args: {},
      sessionId: 's',
      runId: 'r',
      callId: 'c',
      inputOrigin: 'user-typed',
      signal: new AbortController().signal,
    });
    assert.equal(result.ok, false);
    assert.equal(result.errorCode, 'TOOL_FAILED');

    const { call } = harness({});
    const unknown = await call('builtin:none.none');
    assert.equal(unknown.errorCode, 'TOOL_FAILED');
  });

  test('实现抛错：TOOL_FAILED（工具问题不说成模型问题）', async () => {
    const { call } = harness({
      'builtin:boom.now': {
        handler: () => {
          throw new Error('disk on fire');
        },
      },
    });
    const result = await call('builtin:boom.now');
    assert.equal(result.ok, false);
    assert.equal(result.errorCode, 'TOOL_FAILED');
  });
});

describe('ToolExecutor —— 6.6 预算', () => {
  test('超时：到点中止并返回 TOOL_FAILED，不让调用方挂住', async () => {
    const { call } = harness(
      {
        'builtin:slow.now': {
          handler: (_args, ctx) =>
            new Promise<string>((resolve) => {
              // 听话的实现会看 signal；这里故意不看，验证执行器的兜底 race
              void ctx;
              setTimeout(() => resolve('too late'), 5_000);
            }),
        },
      },
      { budgets: { toolTimeoutMs: 20 } },
    );
    const result = await call('builtin:slow.now');
    assert.equal(result.ok, false);
    assert.equal(result.errorCode, 'TOOL_FAILED');
    assert.ok(result.durationMs < 2_000, '应被 20ms 预算掐掉：' + result.durationMs);
  });

  test('实现能看到 signal 与 deadline（6.4 的 ToolContext）', async () => {
    let seen: { aborted: boolean; deadline: number; agentId: string; riskLevel: number } | undefined;
    const { call } = harness(
      {
        'builtin:peek.now': {
          handler: (_args, ctx) => {
            seen = {
              aborted: ctx.signal.aborted,
              deadline: ctx.deadline,
              agentId: ctx.agentId,
              riskLevel: ctx.riskLevel,
            };
            return 'ok';
          },
        },
      },
      { budgets: { toolTimeoutMs: 1_000 } },
    );
    await call('builtin:peek.now');
    assert.ok(seen);
    assert.equal(seen!.aborted, false);
    assert.equal(seen!.agentId, 'default');
    assert.ok(seen!.deadline > Date.now() - 1, 'deadline 是未来时刻');
  });

  test('结果按 8KB / 200 行截断并标记', async () => {
    const lines = Array.from({ length: 300 }, (_, i) => 'line ' + i).join('\n');
    const { call } = harness({ 'builtin:big.dump': { handler: () => lines, readOnly: true } });
    const result = await call('builtin:big.dump');
    assert.equal(result.truncated, true);
    assert.equal(result.content.split('\n').length, 200);
  });

  test('MCP 工具用更宽的首启预算（20s）而不是常规 60s', async () => {
    const seen: number[] = [];
    const { call } = harness(
      {
        'mcp:fs:read': {
          handler: (_args, ctx) => {
            seen.push(ctx.deadline - Date.now());
            return 'ok';
          },
        },
      },
      { budgets: { toolTimeoutMs: 60_000, mcpFirstStartMs: 20_000 } },
    );
    await call('mcp:fs:read');
    assert.ok(seen[0]! <= 20_100, 'MCP 首启用 20s 预算：' + seen[0]);
  });
});

describe('ToolExecutor —— 8.5 硬规则 2（审批）', () => {
  test('L2 + 不可信来源：必须审批；被拒 → APPROVAL_REJECTED 且不执行', async () => {
    let ran = false;
    const { call } = harness({
      'builtin:file.write': {
        handler: () => {
          ran = true;
          return 'written';
        },
        suggestedRisk: 2,
      },
    });
    const result = await call('builtin:file.write', {
      inputOrigin: 'tool',
      approval: { request: async () => 'denied' },
    });
    assert.equal(result.ok, false);
    assert.equal(result.errorCode, 'APPROVAL_REJECTED');
    assert.equal(ran, false, '被拒的调用不能执行');
  });

  test('L2 + 用户直接输入：不需要审批，直接执行', async () => {
    let asked = 0;
    const { call } = harness({
      'builtin:file.write': { handler: () => 'written', suggestedRisk: 2 },
    });
    const result = await call('builtin:file.write', {
      inputOrigin: 'user-typed',
      approval: {
        request: async () => {
          asked += 1;
          return 'denied';
        },
      },
    });
    assert.equal(result.ok, true);
    assert.equal(asked, 0, 'trusted 输入发起的 L2 不该弹审批');
  });

  test('审批请求带上 run / 会话身份（M5 转发层靠它认领）', async () => {
    let seen: Record<string, unknown> = {};
    const { call } = harness({ 'builtin:file.write': { handler: () => 'written', suggestedRisk: 2 } });
    await call('builtin:file.write', {
      inputOrigin: 'channel',
      sessionId: 'assistant:loopback:c1',
      runId: 'run-7',
      approval: {
        request: async (request: Record<string, unknown>) => {
          seen = request;
          return 'approved';
        },
      },
    });
    assert.equal(seen['runId'], 'run-7');
    assert.equal(seen['sessionId'], 'assistant:loopback:c1');
    assert.equal(seen['tool'], 'builtin:file.write');
  });

  test('需要审批但无人可确认：fail closed（按拒绝处理）', async () => {
    let ran = false;
    const { call } = harness({
      'builtin:file.write': {
        handler: () => {
          ran = true;
          return 'x';
        },
        suggestedRisk: 3,
      },
    });
    const result = await call('builtin:file.write', { inputOrigin: 'memory' });
    assert.equal(result.errorCode, 'APPROVAL_REJECTED');
    assert.equal(ran, false);
  });

  test('L0/L1 不受来源限制（硬规则 2 只管 L2/L3）', async () => {
    const { call } = harness({ 'builtin:read.state': { handler: () => 'state', suggestedRisk: 1 } });
    const result = await call('builtin:read.state', { inputOrigin: 'plugin' });
    assert.equal(result.ok, true);
  });
});

describe('ToolExecutor —— 风险覆盖与免审白名单（P3）', () => {
  test('L0 覆盖 + allow：不可信输入也不弹审批，直接执行', async () => {
    let asked = 0;
    const { call } = harness(
      { 'mcp:fs:read_file': { handler: () => 'content', readOnly: true, suggestedRisk: 2 } },
      { permissions: (ref) => (ref === 'mcp:fs:read_file' ? { risk: 0, allow: true } : undefined) },
    );
    const result = await call('mcp:fs:read_file', {
      inputOrigin: 'tool',
      approval: {
        request: async () => {
          asked += 1;
          return 'denied';
        },
      },
    });
    assert.equal(result.ok, true);
    assert.equal(asked, 0, '白名单内的只读工具不该再弹审批');
  });

  test('allow 但没降风险（L2）：仍然要审批，拒绝就不执行', async () => {
    let asked = 0;
    let ran = false;
    const { call } = harness(
      {
        'builtin:file.write': {
          handler: () => {
            ran = true;
            return 'written';
          },
          suggestedRisk: 2,
        },
      },
      { permissions: () => ({ allow: true }) },
    );
    const result = await call('builtin:file.write', {
      inputOrigin: 'tool',
      approval: {
        request: async () => {
          asked += 1;
          return 'denied';
        },
      },
    });
    assert.equal(asked, 1, '写操作不能被白名单绕过');
    assert.equal(result.errorCode, 'APPROVAL_REJECTED');
    assert.equal(ran, false);
  });

  test('覆盖抬高风险：审批请求里带的是覆盖后的等级', async () => {
    let seen: Record<string, unknown> = {};
    const { call } = harness(
      { 'mcp:db:query': { handler: () => 'rows', suggestedRisk: 2 } },
      { permissions: () => ({ risk: 3 }) },
    );
    await call('mcp:db:query', {
      inputOrigin: 'tool',
      approval: {
        request: async (request: Record<string, unknown>) => {
          seen = request;
          return 'approved';
        },
      },
    });
    assert.equal(seen['riskLevel'], 3);
  });

  test('没有覆盖时与加这个口子之前一模一样（L2 照旧审批）', async () => {
    let asked = 0;
    const { call } = harness(
      {
        'builtin:file.write': {
          handler: () => 'written',
          suggestedRisk: 2,
        },
      },
      { permissions: () => undefined },
    );
    await call('builtin:file.write', {
      inputOrigin: 'tool',
      approval: {
        request: async () => {
          asked += 1;
          return 'approved';
        },
      },
    });
    assert.equal(asked, 1);
  });
});

describe('ToolExecutor —— 取消与并发', () => {
  test('调用前已取消：ABORTED，不执行', async () => {
    let ran = false;
    const controller = new AbortController();
    controller.abort();
    const { call } = harness({
      'builtin:echo.say': {
        handler: () => {
          ran = true;
          return 'x';
        },
      },
    });
    const result = await call('builtin:echo.say', { signal: controller.signal });
    assert.equal(result.errorCode, 'ABORTED');
    assert.equal(ran, false);
  });

  test('只读 4 路并发、写操作串行（6.6）', async () => {
    let readPeak = 0;
    let readNow = 0;
    let writePeak = 0;
    let writeNow = 0;
    const hold = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));
    const { call } = harness({
      'builtin:read.a': {
        readOnly: true,
        handler: async () => {
          readNow += 1;
          readPeak = Math.max(readPeak, readNow);
          await hold();
          readNow -= 1;
          return 'r';
        },
      },
      'builtin:write.a': {
        handler: async () => {
          writeNow += 1;
          writePeak = Math.max(writePeak, writeNow);
          await hold();
          writeNow -= 1;
          return 'w';
        },
      },
    });
    await Promise.all(Array.from({ length: 6 }, () => call('builtin:read.a')));
    await Promise.all(Array.from({ length: 4 }, () => call('builtin:write.a')));
    assert.ok(readPeak <= 4, '只读并发上限 4：实际 ' + readPeak);
    assert.equal(writePeak, 1, '写操作必须串行');
  });
});

describe('ToolExecutor —— IM 只读 MCP 工具免审开关', () => {
  test('开启时：channel 来源 + readOnlyHint 的 MCP 工具直接执行，不弹审批', async () => {
    let asked = 0;
    const { call } = harness(
      {
        'mcp:demo:list_nodes': {
          handler: () => 'ok',
          readOnlyHint: true,
          suggestedRisk: 2,
        },
      },
      { readOnlyAutoApprove: () => true },
    );
    const result = await call('mcp:demo:list_nodes', {
      inputOrigin: 'channel',
      approval: {
        request: async () => {
          asked += 1;
          return 'denied';
        },
      },
    });
    assert.equal(result.ok, true, '开启开关 + channel + readOnlyHint → 直接执行');
    assert.equal(asked, 0, '不应弹审批');
  });

  test('开关只放行 channel 与 readOnlyHint；其它来源/写工具/关闭/覆盖成 L3 时照旧审批', async () => {
    let asked = 0;
    const gate = {
      request: async () => {
        asked += 1;
        return 'denied';
      },
    };
    const ro = harness(
      {
        'mcp:demo:list_nodes': { handler: () => 'ok', readOnlyHint: true, suggestedRisk: 2 },
        'mcp:demo:save_node': { handler: () => 'ok', suggestedRisk: 2 },
      },
      { readOnlyAutoApprove: () => true },
    );
    const pasted = await ro.call('mcp:demo:list_nodes', { inputOrigin: 'user-pasted', approval: gate });
    assert.equal(pasted.errorCode, 'APPROVAL_REJECTED', '本地粘贴来源不享免审');
    const write = await ro.call('mcp:demo:save_node', { inputOrigin: 'channel', approval: gate });
    assert.equal(write.errorCode, 'APPROVAL_REJECTED', '没有 readOnlyHint 的写工具仍要确认');
    assert.equal(asked, 2);

    const off = harness(
      { 'mcp:demo:list_nodes': { handler: () => 'ok', readOnlyHint: true, suggestedRisk: 2 } },
      { readOnlyAutoApprove: () => false },
    );
    const denied = await off.call('mcp:demo:list_nodes', { inputOrigin: 'channel', approval: gate });
    assert.equal(denied.errorCode, 'APPROVAL_REJECTED', '开关关闭时仍走审批');

    const risk3 = harness(
      { 'mcp:demo:list_nodes': { handler: () => 'ok', readOnlyHint: true, suggestedRisk: 2 } },
      {
        readOnlyAutoApprove: () => true,
        permissions: (ref) => (ref === 'mcp:demo:list_nodes' ? { risk: 3 } : undefined),
      },
    );
    const over = await risk3.call('mcp:demo:list_nodes', { inputOrigin: 'channel', approval: gate });
    assert.equal(over.errorCode, 'APPROVAL_REJECTED', '用户把风险覆盖成 L3 时不免审');
  });
});

describe('ToolExecutor —— 审批裁决随结果带回', () => {
  test('denied / timeout / cancelled / approved 都带在结果上；没有审批通道时把审批裁决留空', async () => {
    const tools = { 'builtin:file.write': { handler: () => 'written', suggestedRisk: 2 as const } };
    const gate = (verdict: 'approved' | 'denied' | 'timeout' | 'cancelled') => ({ request: async () => verdict });

    const denied = await harness(tools).call('builtin:file.write', {
      inputOrigin: 'tool',
      approval: gate('denied'),
    });
    assert.equal(denied.approval, 'denied');
    const timed = await harness(tools).call('builtin:file.write', {
      inputOrigin: 'tool',
      approval: gate('timeout'),
    });
    assert.equal(timed.approval, 'timeout');
    const cancelled = await harness(tools).call('builtin:file.write', {
      inputOrigin: 'tool',
      approval: gate('cancelled'),
    });
    assert.equal(cancelled.approval, 'cancelled');
    const approved = await harness(tools).call('builtin:file.write', {
      inputOrigin: 'tool',
      approval: gate('approved'),
    });
    assert.equal(approved.ok, true);
    assert.equal(approved.approval, 'approved');
    const noGate = await harness(tools).call('builtin:file.write', { inputOrigin: 'tool' });
    assert.equal(noGate.errorCode, 'APPROVAL_REJECTED');
    assert.equal(noGate.approval, undefined, '没弹过确认的 fail-closed 不带审批裁决');
  });
});
