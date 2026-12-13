/**
 * 回环通道（M5-P0）的单元测试 —— 钉住四件事：
 *   ① 出站有单调序号与保留上限（客户端按 `after` 增量拉，不会因为挤掉旧消息而倒退）；
 *   ② 审批卡片是活的：等用户按按钮 → 裁决回传；网关先出结果 → 立刻收尾并改成终态；
 *   ③ 入站走 `start` 挂上的处理函数（与 P1 的 webhook 同一个入口），没挂就明确报错；
 *   ④ 投出去的对象是副本：外面改不动通道内部状态。
 *
 * 跑法：node --experimental-strip-types --test src/host/assistant/loopback.test.ts
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import type { ApprovalCard } from './channel.ts';
import { createLoopbackChannel } from './loopback.ts';

/** 固定时钟。 */
let clock = 1_000;
const now = (): number => (clock += 1);

/** 造一张卡片。 */
function card(id = 'req-1'): ApprovalCard {
  return {
    id,
    riskLevel: 2,
    riskLabel: 'L2 需确认',
    tool: 'builtin:file.write',
    argsSummary: '{"path":"a.txt"}',
    reason: 'L2 且不是用户直接输入发起的',
    expiresAt: 1_030,
    verdict: 'pending',
  };
}

describe('出站队列 —— 序号、增量与保留上限', () => {
  test('序号从 1 单调递增，消息带时刻', async () => {
    const loopback = createLoopbackChannel({ now });
    const first = await loopback.channel.send({ conversationId: 'c1', kind: 'reply', text: '一' });
    const second = await loopback.channel.send({ conversationId: 'c1', kind: 'reply', text: '二' });
    assert.equal(first.seq, 1);
    assert.equal(second.seq, 2);
    assert.ok(second.at > first.at);
  });

  test('after 增量读：只给更新的，next 是已发过的最大序号', async () => {
    const loopback = createLoopbackChannel({ now });
    await loopback.channel.send({ conversationId: 'c1', kind: 'reply', text: '一' });
    await loopback.channel.send({ conversationId: 'c1', kind: 'reply', text: '二' });
    const all = loopback.outbox();
    assert.deepEqual(
      all.messages.map((one) => one.text),
      ['一', '二'],
    );
    assert.equal(all.next, 2);
    const tail = loopback.outbox(1);
    assert.deepEqual(
      tail.messages.map((one) => one.text),
      ['二'],
    );
    assert.deepEqual(loopback.outbox(2).messages, []);
  });

  test('保留上限：旧的被挤掉，但 next 不倒退（客户端不会重读已读过的）', async () => {
    const loopback = createLoopbackChannel({ now, keep: 2 });
    for (const text of ['一', '二', '三']) {
      await loopback.channel.send({ conversationId: 'c1', kind: 'reply', text });
    }
    assert.deepEqual(
      loopback.outbox().messages.map((one) => one.text),
      ['二', '三'],
    );
    assert.equal(loopback.outbox().next, 3, 'next 是发过的最大序号，不是队列里最后一条的');
    assert.deepEqual(loopback.outbox(3).messages, []);
  });

  test('投出去的是副本：外面改不动内部状态', async () => {
    const loopback = createLoopbackChannel({ now });
    const sent = await loopback.channel.send({ conversationId: 'c1', kind: 'reply', text: '原文' });
    (sent as { text: string }).text = '被改了';
    assert.equal(loopback.outbox().messages[0]?.text, '原文');
  });
});

describe('审批卡片 —— 等待、裁决与终态', () => {
  test('等用户按按钮：respondApproval 之后拿到 approved', async () => {
    const loopback = createLoopbackChannel({ now });
    const waiting = loopback.channel.awaitApproval({ card: card(), conversationId: 'c1' });
    assert.deepEqual(loopback.pending(), ['req-1'], '卡片挂在等待者表里');
    assert.equal(loopback.outbox().approvals[0]?.id, 'req-1', '卡片要摆到出站队列里，用户才按得着');
    assert.equal(loopback.outbox().messages[0]?.conversationId, 'c1', '卡片落在发起这一轮的那条会话');
    assert.equal(loopback.respondApproval('req-1', 'approved'), true);
    assert.equal(await waiting, 'approved');
    assert.deepEqual(loopback.pending(), []);
  });

  test('拒绝同样回传；未知卡片的回应返回 false', async () => {
    const loopback = createLoopbackChannel({ now });
    const waiting = loopback.channel.awaitApproval({ card: card('req-2'), conversationId: 'c1' });
    assert.equal(loopback.respondApproval('req-9', 'approved'), false);
    assert.equal(loopback.respondApproval('req-2', 'denied'), true);
    assert.equal(await waiting, 'denied');
  });

  test('网关先出结果（本机界面抢先答/超时）：中止信号让通道立刻收尾', async () => {
    const loopback = createLoopbackChannel({ now });
    const abort = new AbortController();
    const waiting = loopback.channel.awaitApproval({ card: card('req-3'), conversationId: 'c1', signal: abort.signal });
    abort.abort();
    assert.equal(await waiting, 'aborted');
    assert.deepEqual(loopback.pending(), [], '等待者要摘掉，别留悬挂的 promise');
    assert.equal(loopback.outbox().approvals[0]?.verdict, 'cancelled', '没有网关终态时卡片按作废收尾');
  });

  test('已经中止的信号：不等，直接 aborted', async () => {
    const loopback = createLoopbackChannel({ now });
    const abort = new AbortController();
    abort.abort();
    assert.equal(
      await loopback.channel.awaitApproval({ card: card('req-4'), conversationId: 'c1', signal: abort.signal }),
      'aborted',
    );
  });

  test('settleApproval 把卡片改成终态（用户不该对着废卡继续点）', async () => {
    const loopback = createLoopbackChannel({ now });
    await loopback.channel.send({ conversationId: 'c1', kind: 'approval', text: '要写文件', approval: card('req-5') });
    assert.equal(loopback.outbox().approvals[0]?.verdict, 'pending');
    loopback.channel.settleApproval?.('req-5', 'timeout');
    assert.equal(loopback.outbox().approvals[0]?.verdict, 'timeout', '已读过的卡片也要刷新状态');
    // 找不到的卡片：静默忽略（网关出结果不需要通道配合）
    assert.doesNotThrow(() => loopback.channel.settleApproval?.('nope', 'denied'));
  });

  test('clear 让所有等待者收尾并清空队列（卸载时不能挂住调用方）', async () => {
    const loopback = createLoopbackChannel({ now });
    const waiting = loopback.channel.awaitApproval({ card: card('req-6'), conversationId: 'c1' });
    loopback.clear();
    assert.equal(await waiting, 'aborted');
    assert.deepEqual(loopback.outbox().messages, []);
  });
});

describe('入站 —— 与 P1 的 webhook 同一个入口', () => {
  test('没挂处理函数时明确报错（装配漏了要能看出来）', async () => {
    const loopback = createLoopbackChannel({ now });
    await assert.rejects(
      () => loopback.inject({ channelId: 'loopback', conversationId: 'c1', senderId: 'u', text: 'hi' }),
      /没有挂入站处理/,
    );
  });

  test('start 之后 inject 会把消息交给处理函数；注销后不再转交', async () => {
    const loopback = createLoopbackChannel({ now });
    const seen: string[] = [];
    const off = loopback.channel.start?.((message) => {
      seen.push(message.channelId + '/' + message.conversationId + '/' + message.senderId + ':' + message.text);
      return Promise.resolve({ ok: true as const, sessionId: 'assistant:loopback:c1', state: 'queued' as const });
    });
    const result = await loopback.inject({
      channelId: 'loopback',
      conversationId: 'c1',
      senderId: 'u1',
      text: '你好',
    });
    assert.deepEqual(result, { ok: true, sessionId: 'assistant:loopback:c1', state: 'queued' });
    assert.deepEqual(seen, ['loopback/c1/u1:你好']);

    off?.();
    await assert.rejects(
      () => loopback.inject({ channelId: 'loopback', conversationId: 'c1', senderId: 'u1', text: 'again' }),
      /没有挂入站处理/,
    );
  });
});
