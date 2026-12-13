/**
 * 审批等待「看得见」（6.5）的单元测试 —— 钉住四件事：
 *   ① 气泡说清要批准什么、去哪儿批，参数摘要按气泡长度再截一次；
 *   ② 等审批期间 run 处于 waiting-approval，结束（不管什么裁决）回到 running；
 *   ③ 状态先翻、事件后发：读 `/agent/runs` 与读气泡不该出现「卡已挂、run 还在 running」；
 *   ④ 网关自己抛错也要收尾（否则 run 会永远挂在等待态）。
 *
 * 跑法：node --experimental-strip-types --test src/host/plugin/approval-watch.test.ts
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { createApprovalGate } from '../agent/approval-gate.ts';
import {
  APPROVAL_BUBBLE_MS,
  APPROVAL_SUMMARY_MAX,
  approvalBubbleText,
  createApprovalWatch,
  watchApprovalGate,
  type ApprovalWaitEvent,
} from './approval-watch.ts';

/** 记录 run 状态迁移的替身。 */
function fakeRun() {
  const calls: string[] = [];
  let status: 'running' | 'waiting-approval' | 'done' = 'running';
  return {
    calls,
    get status() {
      return status;
    },
    waitApproval() {
      calls.push('wait');
      status = 'waiting-approval';
    },
    resume() {
      calls.push('resume');
      status = 'running';
    },
    finish() {
      status = 'done';
    },
  };
}

/** 记录写气泡的替身。 */
function fakeState() {
  const writes: Array<{ petId: string; leaf: string; data: Record<string, unknown> }> = [];
  return {
    writes,
    writePet: (petId: string, leaf: string, data: Record<string, unknown>) => {
      writes.push({ petId, leaf, data });
    },
  };
}

describe('approvalBubbleText —— 气泡说什么', () => {
  test('带上工具与参数摘要，并说清去哪儿确认', () => {
    const text = approvalBubbleText({
      phase: 'wait',
      tool: 'builtin:file.write',
      argsSummary: '{"path":"note.txt"}',
    });
    assert.match(text, /需要你确认/);
    assert.match(text, /builtin:file\.write/);
    assert.match(text, /note\.txt/);
    assert.match(text, /聊天面板/);
  });

  test('摘要为空时不留下多余空格；超长摘要按气泡长度再截一次', () => {
    const empty = approvalBubbleText({ phase: 'wait', tool: 'mcp:fake:read', argsSummary: '   ' });
    assert.equal(empty.includes('  '), false, '不该有连续空格：' + empty);

    const long = approvalBubbleText({ phase: 'wait', tool: 'builtin:file.write', argsSummary: 'x'.repeat(200) });
    assert.ok(long.includes('…'), '超长摘要要留省略号');
    assert.ok(long.includes('x'.repeat(APPROVAL_SUMMARY_MAX)), '保留到上限');
    assert.equal(long.includes('x'.repeat(APPROVAL_SUMMARY_MAX + 1)), false, '不该整段塞进气泡');
  });
});

describe('createApprovalWatch —— 等审批就弹一条气泡', () => {
  test('wait 写 say 叶子：时长与审批超时对齐、不抢动画', () => {
    const state = fakeState();
    const watch = createApprovalWatch({ state, petId: 'main' });
    watch({ phase: 'wait', tool: 'builtin:file.write', argsSummary: '{"path":"a.txt"}' });
    assert.equal(state.writes.length, 1);
    const [write] = state.writes;
    assert.equal(write?.petId, 'main');
    assert.equal(write?.leaf, 'say');
    assert.equal(write?.data['duration'], APPROVAL_BUBBLE_MS);
    assert.equal(write?.data['anim'], false, '等确认不该把正在演的动作顶掉');
    assert.match(String(write?.data['text']), /builtin:file\.write/);
  });

  test('resume 不写任何东西（回复会接手气泡，取消靠 duration 自动收起）', () => {
    const state = fakeState();
    const watch = createApprovalWatch({ state, petId: 'main' });
    watch({ phase: 'resume' });
    assert.deepEqual(state.writes, []);
  });
});

describe('watchApprovalGate —— 状态与事件', () => {
  test('等审批期间 waiting-approval，批准后回到 running；事件顺序是先 wait 后 resume', async () => {
    const run = fakeRun();
    const gate = createApprovalGate({ timeoutMs: 5_000, newId: () => 'req-1' });
    const events: ApprovalWaitEvent[] = [];
    const watched = watchApprovalGate(gate.gate, run, (event) => events.push(event));

    const pending = watched.request({ riskLevel: 2, tool: 'builtin:file.write', args: { path: 'a.txt' }, reason: 'r' });
    assert.equal(run.status, 'waiting-approval', '请求发出时就该是等待态');
    assert.equal(events[0]?.phase, 'wait');

    gate.respond('req-1', 'approved');
    assert.equal(await pending, 'approved');
    assert.equal(run.status, 'running', '确认之后回到 running');
    assert.deepEqual(
      events.map((one) => one.phase),
      ['wait', 'resume'],
    );
    assert.deepEqual(run.calls, ['wait', 'resume']);
  });

  test('拒绝 / 超时 / 取消都收尾（不会把 run 永远挂在等待态）', async () => {
    // 拒绝
    {
      const run = fakeRun();
      const gate = createApprovalGate({ timeoutMs: 5_000, newId: () => 'req-1' });
      const pending = watchApprovalGate(gate.gate, run).request({
        riskLevel: 2,
        tool: 'builtin:file.write',
        args: {},
        reason: 'r',
      });
      gate.respond('req-1', 'denied');
      assert.equal(await pending, 'denied');
      assert.equal(run.status, 'running', '拒绝之后必须回到 running');
    }
    // 超时（网关自己判）
    {
      const run = fakeRun();
      const gate = createApprovalGate({ timeoutMs: 10, newId: () => 'req-1' });
      const pending = watchApprovalGate(gate.gate, run).request({
        riskLevel: 2,
        tool: 'builtin:file.write',
        args: {},
        reason: 'r',
      });
      assert.equal(await pending, 'timeout');
      assert.equal(run.status, 'running', '超时之后必须回到 running');
    }
    // 取消（本轮 run 的 AbortSignal）
    {
      const run = fakeRun();
      const gate = createApprovalGate({ timeoutMs: 5_000, newId: () => 'req-1' });
      const controller = new AbortController();
      const pending = watchApprovalGate(gate.gate, run).request({
        riskLevel: 2,
        tool: 'builtin:file.write',
        args: {},
        reason: 'r',
        signal: controller.signal,
      });
      controller.abort();
      assert.equal(await pending, 'cancelled');
      assert.equal(run.status, 'running', '取消之后必须回到 running');
    }
  });

  test('网关抛错也要收尾（否则 run 永远挂在等待态）', async () => {
    const run = fakeRun();
    const watched = watchApprovalGate(
      {
        request: () => Promise.reject(new Error('网关炸了')),
      },
      run,
    );
    await assert.rejects(
      () => watched.request({ riskLevel: 2, tool: 'builtin:file.write', args: {}, reason: 'r' }),
      /网关炸了/,
    );
    assert.equal(run.status, 'running');
    assert.deepEqual(run.calls, ['wait', 'resume']);
  });

  test('不给观察口也照常维护状态（账本状态不依赖展示层）', async () => {
    const run = fakeRun();
    const gate = createApprovalGate({ timeoutMs: 5_000, newId: () => 'req-1' });
    const watched = watchApprovalGate(gate.gate, run);
    const pending = watched.request({ riskLevel: 3, tool: 'builtin:file.write', args: {}, reason: 'r' });
    assert.equal(run.status, 'waiting-approval');
    gate.respond('req-1', 'denied');
    assert.equal(await pending, 'denied');
    assert.equal(run.status, 'running');
  });
});
