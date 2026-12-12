/**
 * 审批转发（M5-P0）的单元测试 —— 钉住四件事：
 *   ① 只转发被跟踪的 run：本机对话的审批不该出现在别的通道上；
 *   ② 通道裁决回写网关（批准/拒绝都能让等待中的调用方拿到结果）；
 *   ③ 网关先出结果时（本机界面抢先答 / 超时 / 取消）通道卡片立刻变终态并停止等待；
 *   ④ 降级：通道不支持审批卡片、或 run 指向没注册的通道，就什么都不做（确认留在本机界面）。
 *
 * 跑法：node --experimental-strip-types --test src/host/assistant/approvals.test.ts
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { createApprovalGate } from '../agent/approval-gate.ts';
import type { ApprovalListener } from '../agent/approval-gate.ts';
import { createApprovalForwarder, type TrackedRun } from './approvals.ts';
import { createChannelRegistry, type AssistantChannel } from './channel.ts';
import { createLoopbackChannel } from './loopback.ts';

/** 测试装置：真网关 + 真回环通道 + 真转发层。 */
function harness(options: { timeoutMs?: number } = {}) {
  let n = 0;
  const gate = createApprovalGate({ timeoutMs: options.timeoutMs ?? 5_000, newId: () => 'req-' + ++n });
  const channels = createChannelRegistry();
  const loopback = createLoopbackChannel({ now: () => 1_000 });
  channels.register(loopback.channel);
  const warnings: string[] = [];
  const forwarder = createApprovalForwarder({
    approvals: gate as unknown as {
      subscribe(listener: ApprovalListener): () => void;
      respond(id: string, verdict: 'approved' | 'denied'): boolean;
    },
    channels,
    log: { warn: (message: string) => warnings.push(message) },
  });
  const run: TrackedRun = {
    runId: 'run-1',
    sessionId: 'assistant:loopback:c1',
    channelId: 'loopback',
    conversationId: 'c1',
  };
  /** 发起一条 L2 审批请求（执行器平时就是这么调的）。 */
  const ask = (overrides: Partial<Parameters<typeof gate.gate.request>[0]> = {}) =>
    gate.gate.request({
      riskLevel: 2,
      tool: 'builtin:file.write',
      args: { path: 'a.txt' },
      reason: 'L2 且不是用户直接输入发起的',
      runId: run.runId,
      sessionId: run.sessionId,
      ...overrides,
    });
  return { gate, channels, loopback, forwarder, run, ask, warnings };
}

describe('审批转发 —— 认领与搬运', () => {
  test('被跟踪的 run：卡片落到那条会话，网关还在等', async () => {
    const { forwarder, loopback, run, ask } = harness();
    const off = forwarder.track(run);
    let settled = false;
    const pending = ask().finally(() => {
      settled = true;
    });
    assert.deepEqual(
      loopback.outbox().approvals.map((one) => [one.id, one.verdict]),
      [['req-1', 'pending']],
    );
    assert.deepEqual(
      loopback.outbox().messages.map((one) => one.conversationId),
      ['c1'],
      '卡片要发到发起这一轮的那条会话',
    );
    assert.equal(settled, false, '还没人按按钮');
    forwarder.respond('req-1', 'approved');
    assert.equal(await pending, 'approved');
    off();
  });

  test('通道拒绝同样回写网关', async () => {
    const { forwarder, run, ask } = harness();
    forwarder.track(run);
    const pending = ask();
    forwarder.respond('req-1', 'denied');
    assert.equal(await pending, 'denied');
  });

  test('本机界面抢先答：卡片立刻变终态，通道再点无效', async () => {
    const { gate, forwarder, loopback, run, ask } = harness();
    forwarder.track(run);
    const pending = ask();
    assert.equal(gate.respond('req-1', 'denied'), true);
    assert.equal(await pending, 'denied');
    assert.equal(loopback.outbox().approvals[0]?.verdict, 'denied', '用户不该对着废卡继续点');
    assert.equal(forwarder.respond('req-1', 'approved'), false, '已经结束的卡片不能再回应');
  });

  test('超时：网关判 timeout，卡片跟着变终态', async () => {
    const { forwarder, loopback, run, ask } = harness({ timeoutMs: 20 });
    forwarder.track(run);
    assert.equal(await ask(), 'timeout');
    assert.equal(loopback.outbox().approvals[0]?.verdict, 'timeout');
    assert.deepEqual(loopback.pending(), [], '通道侧的等待要收掉');
  });

  test('这一轮被取消：卡片变 cancelled，不留悬挂等待', async () => {
    const { forwarder, loopback, run, ask } = harness();
    forwarder.track(run);
    const controller = new AbortController();
    const pending = ask({ signal: controller.signal });
    controller.abort();
    assert.equal(await pending, 'cancelled');
    assert.equal(loopback.outbox().approvals[0]?.verdict, 'cancelled');
    assert.deepEqual(loopback.pending(), []);
  });
});

describe('审批转发 —— 不转发的情形', () => {
  // 这一组都用 20ms 超时：断言完顺手让请求自己超时收尾，不给事件循环留悬挂的定时器。
  test('没有跟踪的 run（本机对话的审批）：通道上看不到', async () => {
    const { gate, forwarder, loopback, ask } = harness({ timeoutMs: 20 });
    const pending = ask();
    assert.deepEqual(loopback.outbox().approvals, []);
    assert.equal(forwarder.respond('req-1', 'approved'), false, '没发出去的卡片不该能被回应');
    assert.equal(gate.respond('req-1', 'denied'), true, '确认仍然留在本机：网关自己收得到');
    assert.equal(await pending, 'denied');
  });

  test('untrack 之后不再认领', async () => {
    const { forwarder, loopback, run, ask } = harness({ timeoutMs: 20 });
    const off = forwarder.track(run);
    off();
    const pending = ask();
    assert.deepEqual(loopback.outbox().approvals, []);
    assert.equal(await pending, 'timeout');
  });

  test('通道不支持审批卡片：不转发，确认留在本机', async () => {
    const { channels, gate, loopback, forwarder, run, ask } = harness({ timeoutMs: 20 });
    const mute: AssistantChannel = {
      id: 'mute',
      label: '只播报',
      capabilities: { approvals: false },
      send: async (draft) => ({ ...draft, seq: 1, at: 0 }),
      awaitApproval: async () => 'unsupported',
    };
    channels.register(mute);
    forwarder.track({ ...run, channelId: 'mute' });
    const pending = ask();
    assert.deepEqual(loopback.outbox().approvals, [], '不支持卡片的通道不该收到卡片');
    assert.equal(gate.respond('req-1', 'approved'), true);
    assert.equal(await pending, 'approved');
  });

  test('run 指向没注册的通道：什么都不做（也不抛）', async () => {
    const { forwarder, loopback, run, ask } = harness({ timeoutMs: 20 });
    forwarder.track({ ...run, channelId: 'feishu' });
    const pending = ask();
    assert.deepEqual(loopback.outbox().approvals, []);
    assert.equal(await pending, 'timeout', '没人认领的请求只能等网关自己超时');
  });

  test('dispose 之后不再转发', async () => {
    const { forwarder, loopback, run, ask } = harness({ timeoutMs: 20 });
    forwarder.track(run);
    forwarder.dispose();
    const pending = ask();
    assert.deepEqual(loopback.outbox().approvals, []);
    assert.equal(await pending, 'timeout');
  });
});
