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

  test('轮数上限按 6.6 的 6 轮', () => {
    assert.equal(MAX_TOOL_ROUNDS, 6);
  });
});
