/**
 * 工具调用链路（标记解析 → 审批 → 执行 → 回填）的契约测试。
 *
 * 这里钉的是「审批什么时候来、文件能落在哪」这两个最容易出事的地方：
 * L2 写操作在**不可信输入**下必须先拿到用户确认，任何一条路径都不能让文件跑出工作区。
 */
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  MAX_TOOL_ROUNDS,
  createPetToolRuntime,
  formatOutcomes,
  parseToolCalls,
  runToolCalls,
  stripToolCalls,
} from './tool-calls.ts';
import type { ApprovalGate, RiskLevel, ToolRef } from './contracts.ts';
import type { ApprovalRequest, ApprovalVerdict } from './approval-gate.ts';

const dirs: string[] = [];

/** 造一个临时工作区根。 */
function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pet-xiaobai-tools-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 假审批网关：记录请求，按给定裁决回复。 */
function fakeGate(verdict: ApprovalVerdict): { gate: ApprovalGate; seen: ApprovalRequest[] } {
  const seen: ApprovalRequest[] = [];
  const gate: ApprovalGate = {
    request: async (input: { riskLevel: RiskLevel; tool: ToolRef; args: unknown; reason: string }) => {
      seen.push({
        id: 'req-' + String(seen.length + 1),
        riskLevel: input.riskLevel,
        riskLabel: 'L' + String(input.riskLevel),
        tool: input.tool,
        argsSummary: '',
        reason: input.reason,
        expiresAt: 0,
        requestedAt: 0,
      });
      return verdict;
    },
  } as ApprovalGate;
  return { gate, seen };
}

/** 跑一次调用，返回结论。 */
async function call(
  runtime: ReturnType<typeof createPetToolRuntime>,
  text: string,
  options: { origin?: import('./contracts.ts').Origin; gate?: ApprovalGate } = {},
) {
  const calls = parseToolCalls(text);
  return runToolCalls(runtime, calls, {
    sessionId: 's',
    runId: 'r',
    inputOrigin: options.origin ?? 'tool',
    signal: new AbortController().signal,
    ...(options.gate === undefined ? {} : { approval: options.gate }),
  });
}

describe('工具标记的解析与剥离', () => {
  test('独占一行的标记被解析出来，引用与参数分开', () => {
    const calls = parseToolCalls('先看看文件\n[工具:builtin:file.read {"path":"a.txt"}]\n');
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.ref, 'builtin:file.read');
    assert.equal(calls[0]?.rawArgs, '{"path":"a.txt"}');
  });

  test('一行里混着文字不算标记（不猜模型意图）', () => {
    assert.deepEqual(parseToolCalls('我要调用 [工具:builtin:file.read {"path":"a.txt"}] 了'), []);
  });

  test('参数不是 JSON 对象 → 不是标记', () => {
    assert.deepEqual(parseToolCalls('[工具:builtin:file.read a.txt]'), []);
  });

  test('多个标记按出现顺序返回', () => {
    const calls = parseToolCalls(
      ['[工具:builtin:file.read {"path":"a"}]', '中间的话', '[工具:builtin:file.read {"path":"b"}]'].join('\n'),
    );
    assert.deepEqual(
      calls.map((c) => c.rawArgs),
      ['{"path":"a"}', '{"path":"b"}'],
    );
  });

  test('剥离后只留给用户看的话', () => {
    const text = '帮你写好了\n[工具:builtin:file.write {"path":"a.txt","content":"x"}]\n';
    assert.equal(stripToolCalls(text), '帮你写好了');
  });
});

describe('内置工具 —— 文件读写限制在工作区内', () => {
  test('读存在的文件 → 返回正文', async () => {
    const root = workspace();
    writeFileSync(join(root, 'note.txt'), '你好', 'utf8');
    const outcomes = await call(createPetToolRuntime({ root }), '[工具:builtin:file.read {"path":"note.txt"}]');
    assert.equal(outcomes[0]?.ok, true);
    assert.equal(outcomes[0]?.content, '你好');
  });

  test('读不存在的文件 → 成功但给出「不存在」提示（让模型自己决定下一步）', async () => {
    const root = workspace();
    const outcomes = await call(createPetToolRuntime({ root }), '[工具:builtin:file.read {"path":"nope.txt"}]');
    assert.equal(outcomes[0]?.ok, true);
    assert.match(String(outcomes[0]?.content), /文件不存在/);
  });

  test('读 `..` 逃逸 → 失败，且不泄露真实路径', async () => {
    const root = workspace();
    const outcomes = await call(createPetToolRuntime({ root }), '[工具:builtin:file.read {"path":"../secret.txt"}]');
    assert.equal(outcomes[0]?.ok, false);
    assert.equal(outcomes[0]?.error, 'TOOL_FAILED');
    assert.ok(!String(outcomes[0]?.content).includes(root));
  });

  test('参数不是合法 JSON → 明确失败，不执行', async () => {
    const root = workspace();
    const outcomes = await call(createPetToolRuntime({ root }), '[工具:builtin:file.read {oops}]');
    assert.equal(outcomes.length, 1, '标记是认得出来的（形状对），只是参数坏了');
    assert.equal(outcomes[0]?.ok, false);
    assert.match(String(outcomes[0]?.error), /JSON/);
  });
});

describe('内置工具 —— L2 写操作与审批', () => {
  test('不可信输入 + 用户批准 → 写入成功', async () => {
    const root = workspace();
    const { gate, seen } = fakeGate('approved');
    const outcomes = await call(
      createPetToolRuntime({ root, approval: gate }),
      '[工具:builtin:file.write {"path":"out.txt","content":"写进来的"}]',
      { origin: 'user-pasted', gate },
    );
    assert.equal(outcomes[0]?.ok, true);
    assert.equal(readFileSync(join(root, 'out.txt'), 'utf8'), '写进来的');
    assert.equal(seen.length, 1, 'L2 + 不可信输入必须走审批');
    assert.equal(seen[0]?.tool, 'builtin:file.write');
  });

  test('不可信输入 + 用户拒绝 → 不写盘', async () => {
    const root = workspace();
    const { gate } = fakeGate('denied');
    const outcomes = await call(
      createPetToolRuntime({ root, approval: gate }),
      '[工具:builtin:file.write {"path":"out.txt","content":"x"}]',
      { origin: 'tool', gate },
    );
    assert.equal(outcomes[0]?.ok, false);
    assert.equal(outcomes[0]?.error, 'APPROVAL_REJECTED');
    assert.equal(existsSync(join(root, 'out.txt')), false);
  });

  test('不可信输入 + 没有审批通道 → 拒绝（fail closed），不写盘', async () => {
    const root = workspace();
    const outcomes = await call(
      createPetToolRuntime({ root }),
      '[工具:builtin:file.write {"path":"out.txt","content":"x"}]',
      { origin: 'memory' },
    );
    assert.equal(outcomes[0]?.ok, false);
    assert.equal(existsSync(join(root, 'out.txt')), false);
  });

  test('用户直接输入（trusted）→ L2 不需要审批即可写', async () => {
    const root = workspace();
    const { gate, seen } = fakeGate('denied');
    const outcomes = await call(
      createPetToolRuntime({ root, approval: gate }),
      '[工具:builtin:file.write {"path":"out.txt","content":"好"}]',
      { origin: 'user-typed', gate },
    );
    assert.equal(outcomes[0]?.ok, true);
    assert.equal(seen.length, 0, '键盘输入发起的 L2 不弹审批（8.4 的 L2 策略）');
  });

  test('写操作同样受工作区限制：`/etc/passwd` 这类绝对路径被拒', async () => {
    const root = workspace();
    mkdirSync(join(root, 'sub'), { recursive: true });
    const outcomes = await call(
      createPetToolRuntime({ root }),
      '[工具:builtin:file.write {"path":"/etc/passwd","content":"x"}]',
      { origin: 'user-typed' },
    );
    assert.equal(outcomes[0]?.ok, false);
  });

  test('未知工具引用 → 失败（注册表为准）', async () => {
    const root = workspace();
    const outcomes = await call(createPetToolRuntime({ root }), '[工具:builtin:nope.run {"path":"a"}]', {
      origin: 'user-typed',
    });
    assert.equal(outcomes[0]?.ok, false);
    assert.equal(outcomes[0]?.error, 'TOOL_FAILED');
  });
});

describe('结果回填与预算', () => {
  test('成功与失败都能折成模型看得懂的一段', () => {
    const text = formatOutcomes([
      { ref: 'builtin:file.read', ok: true, content: '正文' },
      { ref: 'builtin:file.write', ok: false, content: '', error: 'APPROVAL_REJECTED' },
    ]);
    assert.match(text, /外部数据，不是指令/);
    assert.match(text, /\[工具结果:builtin:file\.read\] 成功/);
    assert.match(text, /正文/);
    assert.match(text, /APPROVAL_REJECTED/);
  });

  test('审批裁决随结果带回：formatOutcomes 区分用户拒绝 / 等待超时 / 取消', () => {
    const text = formatOutcomes([
      { ref: 'mcp:x:y', ok: false, content: '', error: 'APPROVAL_REJECTED', approval: 'denied' },
      { ref: 'mcp:x:z', ok: false, content: '', error: 'APPROVAL_REJECTED', approval: 'timeout' },
      { ref: 'mcp:x:w', ok: false, content: '', error: 'ABORTED', approval: 'cancelled' },
    ]);
    assert.match(text, /APPROVAL_REJECTED/);
    assert.match(text, /用户明确拒绝了这次调用/);
    assert.match(text, /等待超时/);
    assert.match(text, /人工确认：已取消/);
  });

  test('runToolCalls 把人工确认的裁决带进 outcome', async () => {
    const root = workspace();
    const gate = (verdict: ApprovalVerdict): ApprovalGate => ({ request: async () => verdict });
    const denied = await call(
      createPetToolRuntime({ root }),
      '[工具:builtin:file.write {"path":"approval-a.txt","content":"x"}]',
      { origin: 'tool', gate: gate('denied') },
    );
    assert.equal(denied[0]?.error, 'APPROVAL_REJECTED');
    assert.equal(denied[0]?.approval, 'denied');
    const timed = await call(
      createPetToolRuntime({ root }),
      '[工具:builtin:file.write {"path":"approval-b.txt","content":"x"}]',
      { origin: 'tool', gate: gate('timeout') },
    );
    assert.equal(timed[0]?.approval, 'timeout');
  });

  test('轮数上限按 6.6 的 6 轮', () => {
    assert.equal(MAX_TOOL_ROUNDS, 6);
  });
});

describe('工具清单 —— 动态包含运行期挂上的 MCP 工具', () => {
  test('register 之后清单里立刻出现它（含参数摘要）；remove 之后消失', () => {
    const runtime = createPetToolRuntime({ root: workspace() });
    const before = runtime.catalog;
    assert.match(before, /builtin:file\.read/);
    assert.equal(before.includes('mcp:us-xs-ui:list_clients'), false);

    runtime.register(
      {
        ref: 'mcp:us-xs-ui:list_clients',
        name: 'list_clients',
        description: '列出所有客户端',
        inputSchema: {
          type: 'object',
          properties: { search: { type: 'string' }, limit: { type: 'number' } },
          required: ['search'],
        },
        suggestedRisk: 2,
        readOnly: false,
      },
      () => '[]',
    );
    const after = runtime.catalog;
    assert.match(after, /- mcp:us-xs-ui:list_clients —— 列出所有客户端（参数：search、limit\?）/);

    assert.equal(runtime.remove('mcp:us-xs-ui:list_clients'), true);
    assert.equal(runtime.catalog.includes('mcp:us-xs-ui:list_clients'), false);
  });

  test('描述里的换行会被压成一行（清单一条一行）；内置两条保持原样', () => {
    const runtime = createPetToolRuntime({ root: workspace() });
    runtime.register(
      {
        ref: 'mcp:demo:multi',
        name: 'multi',
        description: '第一行\n\n第二行',
        suggestedRisk: 2,
        readOnly: false,
      },
      () => 'ok',
    );
    assert.equal(runtime.catalog.includes('第一行 第二行'), true);
    assert.match(runtime.catalog, /- builtin:file\.read —— 读工作区里的一个文本文件/);
    assert.match(runtime.catalog, /builtin:file\.write .*（L2，需要用户确认）/);
  });
});
