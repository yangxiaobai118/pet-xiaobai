/**
 * 人工确认网关（M3-2）的契约测试：参数脱敏、一次性回执、超时语义。
 *
 * 验收关注三点：密钥绝不进摘要；同一请求只能被裁决一次（回应与超时打架时不许二次生效）；
 * 30 秒无响应按 timeout（6.7），且清理时未回的请求不能把调用方永远挂着。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { APPROVAL_TIMEOUT_MS, createApprovalGate, summarizeArgs } from './approval-gate.ts';

/** 造网关：短超时 + 确定性 id。 */
function harness(timeoutMs = 50) {
  let n = 0;
  return createApprovalGate({ timeoutMs, newId: () => 'req-' + ++n });
}

describe('summarizeArgs —— 参数摘要脱敏', () => {
  test('敏感键的值一律替换成 ***，普通键原样', () => {
    const summary = summarizeArgs({ path: '/tmp/a.txt', apiKey: 'sk-123', authorization: 'Bearer x' });
    assert.match(summary, /\/tmp\/a\.txt/);
    assert.equal(summary.includes('sk-123'), false, '密钥不能出现在摘要里');
    assert.equal(summary.includes('Bearer x'), false);
    assert.equal((summary.match(/\*\*\*/g) ?? []).length, 2);
  });

  test('长文本截断、数组截前 10 项、深层结构降级', () => {
    // 三种情况分开断言：整份摘要先按 200 字截断，混在一起会把后面那段的特征也切掉
    const longText = summarizeArgs({ text: 'x'.repeat(500) });
    // 单值先截到 200 字并加省略号，整份摘要再兜一次上限——两次都留标记。
    assert.ok(longText.length <= 201, '摘要有上限：' + longText.length);
    assert.ok(longText.includes('…'), '超长部分要留省略号');
    assert.equal(longText.includes('x'.repeat(500)), false);

    const many = summarizeArgs({ list: Array.from({ length: 20 }, (_, i) => i) });
    assert.ok(many.includes('9'), '前 10 项保留');
    assert.equal(many.includes('19'), false, '第 11 项起丢弃');

    const deep = summarizeArgs({ deep: { a: { b: { c: 'd' } } } });
    assert.match(deep, /\[…\]/, '超过两层的对象降级');
    assert.equal(deep.includes('"c"'), false);
  });

  test('审计模式：正文一律不入审计，只留字符数与「不入审计」标记', () => {
    const summary = summarizeArgs(
      { path: 'note.txt', content: '这是要写进文件的一段正文，不该被持久化到审计里' },
      'audit',
    );
    assert.match(summary, /note\.txt/, '短路径保留：审计要能回溯是哪个文件');
    assert.equal(summary.includes('不该被持久化'), false, '正文不能进审计');
    assert.match(summary, /正文 \d+ 字符/);
  });

  test('审计模式：其余长串也折成字符数（长期日志不顺手存用户内容）', () => {
    const summary = summarizeArgs({ query: 'q'.repeat(120) }, 'audit');
    assert.equal(summary.includes('q'.repeat(120)), false);
    assert.match(summary, /120 字符/);
  });

  test('审批模式仍然保留可读的正文（用户要看清自己批准了什么）', () => {
    const summary = summarizeArgs({ path: 'note.txt', content: '短短一段' }, 'approval');
    assert.match(summary, /短短一段/);
  });

  test('不可序列化的参数不抛错', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    assert.doesNotThrow(() => summarizeArgs(cyclic));
    assert.equal(typeof summarizeArgs(undefined), 'string');
  });
});

describe('createApprovalGate —— 裁决与超时', () => {
  test('默认超时是 30 秒（6.7）', () => {
    assert.equal(APPROVAL_TIMEOUT_MS, 30_000);
  });

  test('回应 approved / denied：一次性、按 id 配对', async () => {
    const gate = harness();
    const first = gate.gate.request({ riskLevel: 2, tool: 'builtin:file.write', args: {}, reason: 'r' });
    const second = gate.gate.request({ riskLevel: 3, tool: 'builtin:db.drop', args: {}, reason: 'r' });
    const pending = gate.list();
    assert.deepEqual(
      pending.map((item) => [item.id, item.tool, item.riskLabel]),
      [
        ['req-1', 'builtin:file.write', 'L2 需确认'],
        ['req-2', 'builtin:db.drop', 'L3 高风险'],
      ],
    );
    assert.equal(gate.respond('req-2', 'approved'), true);
    assert.equal(await second, 'approved');
    assert.equal(gate.respond('req-1', 'denied'), true);
    assert.equal(await first, 'denied');
    // 一次性：重复回应返回 false，不影响已决结果
    assert.equal(gate.respond('req-1', 'approved'), false);
  });

  test('未知 id 的回应返回 false（token 与请求一一对应）', () => {
    const gate = harness();
    assert.equal(gate.respond('nope', 'approved'), false);
  });

  test('超时：到点自行裁决为 timeout，且之后回应无效', async () => {
    const gate = harness(20);
    const verdict = await gate.gate.request({ riskLevel: 2, tool: 'builtin:file.write', args: {}, reason: 'r' });
    assert.equal(verdict, 'timeout');
    assert.equal(gate.respond('req-1', 'approved'), false, '超时后再回应不该生效');
    assert.deepEqual(gate.list(), [], '超时的请求从队列移除');
  });

  test('回应先到、超时后到：不会二次生效（竞态）', async () => {
    const gate = harness(20);
    const verdict = gate.gate.request({ riskLevel: 2, tool: 'builtin:file.write', args: {}, reason: 'r' });
    assert.equal(gate.respond('req-1', 'denied'), true);
    assert.equal(await verdict, 'denied');
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.deepEqual(gate.list(), []);
  });

  test('clear 把未回的请求按 timeout 收尾（卸载时不能挂住调用方）', async () => {
    const gate = harness(5_000);
    const verdict = gate.gate.request({ riskLevel: 2, tool: 'builtin:file.write', args: {}, reason: 'r' });
    gate.clear();
    assert.equal(await verdict, 'timeout');
    assert.deepEqual(gate.list(), []);
  });

  test('并发多条请求各自独立裁决', async () => {
    const gate = harness(5_000);
    const a = gate.gate.request({ riskLevel: 2, tool: 'builtin:a.a', args: {}, reason: 'r' });
    const b = gate.gate.request({ riskLevel: 2, tool: 'builtin:b.b', args: {}, reason: 'r' });
    gate.respond('req-2', 'denied');
    gate.respond('req-1', 'approved');
    assert.deepEqual(await Promise.all([a, b]), ['approved', 'denied']);
  });
});

describe('审批与取消 —— 取消 promptly 摘掉待办（M4）', () => {
  test('run 被取消 → 请求立刻结算为 cancelled，队列里不再有它', async () => {
    const gate = createApprovalGate({ timeoutMs: 30_000 });
    const controller = new AbortController();
    const pending = gate.gate.request({
      riskLevel: 2,
      tool: 'builtin:file.write',
      args: { path: 'a.txt' },
      reason: 'L2',
      signal: controller.signal,
    });
    assert.equal(gate.list().length, 1, '先挂起一条');
    controller.abort();
    assert.equal(await pending, 'cancelled', '取消后立刻结算，不用等 30 秒');
    assert.equal(gate.list().length, 0, '卡片要立刻消失');
  });

  test('已经取消过的信号 → 不会再进队列', async () => {
    const gate = createApprovalGate({ timeoutMs: 30_000 });
    const controller = new AbortController();
    controller.abort();
    const verdict = await gate.gate.request({
      riskLevel: 3,
      tool: 'builtin:file.write',
      args: {},
      reason: 'L3',
      signal: controller.signal,
    });
    assert.equal(verdict, 'cancelled');
    assert.equal(gate.list().length, 0);
  });

  test('取消之后再来回应：不会二次结算，也不抛', async () => {
    const gate = createApprovalGate({ timeoutMs: 5000, newId: () => 'fixed' });
    const controller = new AbortController();
    const pending = gate.gate.request({
      riskLevel: 2,
      tool: 'builtin:file.write',
      args: {},
      reason: 'x',
      signal: controller.signal,
    });
    controller.abort();
    assert.equal(await pending, 'cancelled');
    assert.equal(gate.respond('fixed', 'approved'), false, '已作废的请求不能再被回应');
  });
});

describe('订阅（M5 审批转发接在这里）', () => {
  test('请求与裁决都能被订阅者看到；请求通知时它已经在队列里', async () => {
    const gate = harness(5_000);
    const seen: string[] = [];
    let queuedWhenNotified = -1;
    gate.subscribe({
      onRequest(request) {
        seen.push('request:' + request.id);
        queuedWhenNotified = gate.list().length;
      },
      onSettle(id, verdict) {
        seen.push('settle:' + id + ':' + verdict);
      },
    });
    const pending = gate.gate.request({ riskLevel: 2, tool: 'builtin:file.write', args: {}, reason: 'r' });
    assert.equal(queuedWhenNotified, 1, '通知时这条请求必须已经挂着，否则订阅者 respond 会落空');
    gate.respond('req-1', 'approved');
    assert.equal(await pending, 'approved');
    assert.deepEqual(seen, ['request:req-1', 'settle:req-1:approved']);
  });

  test('超时与取消都会通知裁决（卡片要能变终态）', async () => {
    const gate = harness(20);
    const verdicts: string[] = [];
    gate.subscribe({ onSettle: (id, verdict) => verdicts.push(id + ':' + verdict) });
    await gate.gate.request({ riskLevel: 2, tool: 'builtin:a.a', args: {}, reason: 'r' });
    assert.deepEqual(verdicts, ['req-1:timeout']);

    const controller = new AbortController();
    const second = gate.gate.request({
      riskLevel: 2,
      tool: 'builtin:b.b',
      args: {},
      reason: 'r',
      signal: controller.signal,
    });
    controller.abort();
    assert.equal(await second, 'cancelled');
    assert.deepEqual(verdicts, ['req-1:timeout', 'req-2:cancelled']);
  });

  test('已经取消的信号：不入队也不广播（否则转发层会发一张永远等不到裁决的卡）', async () => {
    const gate = harness(5_000);
    const requests: string[] = [];
    gate.subscribe({ onRequest: (request) => requests.push(request.id) });
    const controller = new AbortController();
    controller.abort();
    assert.equal(
      await gate.gate.request({
        riskLevel: 2,
        tool: 'builtin:file.write',
        args: {},
        reason: 'r',
        signal: controller.signal,
      }),
      'cancelled',
    );
    assert.deepEqual(requests, [], '作废的请求不该被广播');
  });

  test('订阅者抛错不影响审批本身，错误交给 onError', async () => {
    const errors: string[] = [];
    const gate = createApprovalGate({
      timeoutMs: 5_000,
      newId: () => 'req-1',
      onError: (message) => errors.push(message),
    });
    gate.subscribe({
      onRequest() {
        throw new Error('转发层坏了');
      },
    });
    const pending = gate.gate.request({ riskLevel: 2, tool: 'builtin:file.write', args: {}, reason: 'r' });
    assert.equal(gate.respond('req-1', 'approved'), true, '审批照旧可回应');
    assert.equal(await pending, 'approved');
    assert.equal(errors.length, 1);
    assert.match(errors[0] ?? '', /转发层坏了/);
  });

  test('注销之后不再收到通知', async () => {
    const gate = harness(5_000);
    const seen: string[] = [];
    const off = gate.subscribe({ onRequest: (request) => seen.push(request.id) });
    off();
    gate.gate.request({ riskLevel: 2, tool: 'builtin:a.a', args: {}, reason: 'r' });
    assert.deepEqual(seen, []);
  });

  test('run / 会话身份带进请求（转发层靠 runId 认领）', () => {
    const gate = harness(5_000);
    void gate.gate.request({
      riskLevel: 2,
      tool: 'builtin:file.write',
      args: {},
      reason: 'r',
      runId: 'run-9',
      sessionId: 'assistant:loopback:c1',
    });
    const [request] = gate.list();
    assert.equal(request?.runId, 'run-9');
    assert.equal(request?.sessionId, 'assistant:loopback:c1');
  });
});

describe('createApprovalGate —— 超时可按请求现算', () => {
  test('timeoutMs 传函数：每次请求都取当时的配置值', async () => {
    let current = 1234;
    let n = 0;
    const gate = createApprovalGate({ timeoutMs: () => current, newId: () => 'req-' + ++n });
    const first = gate.gate.request({ riskLevel: 2, tool: 'builtin:a.a', args: {}, reason: 'r' });
    const firstRequest = gate.list()[0];
    assert.equal((firstRequest?.expiresAt ?? 0) - (firstRequest?.requestedAt ?? 0), 1234);

    current = 5678;
    const second = gate.gate.request({ riskLevel: 2, tool: 'builtin:b.b', args: {}, reason: 'r' });
    const secondRequest = gate.list()[1];
    assert.equal((secondRequest?.expiresAt ?? 0) - (secondRequest?.requestedAt ?? 0), 5678);

    gate.respond('req-1', 'approved');
    gate.respond('req-2', 'denied');
    assert.equal(await first, 'approved');
    assert.equal(await second, 'denied');
  });
});
