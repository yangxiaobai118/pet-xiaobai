/**
 * IM 审批文本与命令解析的契约测试。
 *
 * 钉住「裸批准也能用、多条才要短码、卡片不摆短码」这三条，避免再出现
 * 「用户回了批准但通道没认出命令，消息被当成新指令」的情况。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  approvalAmbiguousText,
  approvalCode,
  approvalPromptText,
  approvalReceiptText,
  approvalStaleText,
  approvalTtlSecondsOf,
  approvalWaitingText,
  parseApprovalCommand,
  resolveApprovalCommand,
  type PendingApprovalView,
} from './approval-commands.ts';
import type { ApprovalCard } from '../channel.ts';

const card: ApprovalCard = {
  id: '3f2a1b4c-0000-4000-8000-000000000000',
  riskLevel: 2,
  riskLabel: 'L2 需确认',
  tool: 'mcp:us-xs-ui:list_nodes',
  argsSummary: '{}',
  reason: '本次输入不是本机键盘输入（可能来自 IM、粘贴等入口）',
  expiresAt: 1_000_030,
  verdict: 'pending',
};

describe('parseApprovalCommand —— 裸命令与短码命令', () => {
  test('裸「批准 / 拒绝」也能解析（单条待确认时用）', () => {
    assert.deepEqual(parseApprovalCommand('批准'), { verdict: 'approved' });
    assert.deepEqual(parseApprovalCommand('拒绝'), { verdict: 'denied' });
    assert.deepEqual(parseApprovalCommand('批准了！'), { verdict: 'approved' });
    assert.deepEqual(parseApprovalCommand('ok'), { verdict: 'approved' });
    assert.deepEqual(parseApprovalCommand('不行'), { verdict: 'denied' });
    assert.deepEqual(parseApprovalCommand('好'), { verdict: 'approved' });
  });

  test('带短码仍然接受中英文动词、斜杠、大小写与句末标点', () => {
    assert.deepEqual(parseApprovalCommand('批准 3f2a1b4c'), { verdict: 'approved', code: '3f2a1b4c' });
    assert.deepEqual(parseApprovalCommand('/deny 3F2A1B4C'), { verdict: 'denied', code: '3f2a1b4c' });
    assert.deepEqual(parseApprovalCommand('同意：ABCD1234。'), { verdict: 'approved', code: 'abcd1234' });
  });

  test('普通聊天不是命令', () => {
    assert.equal(parseApprovalCommand('批准一下这个方案'), undefined);
    assert.equal(parseApprovalCommand('今天天气不错'), undefined);
    assert.equal(parseApprovalCommand('批准 2024 年'), undefined);
  });
});

describe('resolveApprovalCommand —— 什么时候能裸批准', () => {
  const pending: readonly PendingApprovalView[] = [
    { code: 'a1b2c3d4', conversationId: 'c1', tool: 'mcp:us-xs-ui:list_nodes' },
    { code: 'deadbeef', conversationId: 'c2', tool: 'builtin:file.write' },
  ];

  test('当前会话恰好一条待确认 → 裸「批准」命中', () => {
    assert.deepEqual(resolveApprovalCommand({ verdict: 'approved' }, pending, 'c1'), {
      kind: 'hit',
      code: 'a1b2c3d4',
    });
  });

  test('当前会话多条 → 回一条带短码的提示，不猜是哪条', () => {
    const two: readonly PendingApprovalView[] = [
      ...pending,
      { code: 'cafebabe', conversationId: 'c1', tool: 'mcp:us-xs-ui:get_node' },
    ];
    const action = resolveApprovalCommand({ verdict: 'approved' }, two, 'c1', 30);
    assert.equal(action.kind, 'reply');
    assert.match(action.kind === 'reply' ? action.text : '', /同时有 2 条待确认/);
    assert.match(action.kind === 'reply' ? action.text : '', /批准 cafebabe/);
    assert.match(action.kind === 'reply' ? action.text : '', /30 秒内有效/);
  });

  test('当前会话零条 → none（交回普通消息，不把「批准」这个词吞掉）', () => {
    assert.deepEqual(resolveApprovalCommand({ verdict: 'approved' }, pending, 'c3'), { kind: 'none' });
  });

  test('带短码只认当前会话；别的会话同码不算', () => {
    assert.deepEqual(resolveApprovalCommand({ verdict: 'denied', code: 'deadbeef' }, pending, 'c1'), {
      kind: 'reply',
      text: approvalStaleText('deadbeef', [pending[0]!]),
    });
    assert.deepEqual(resolveApprovalCommand({ verdict: 'denied', code: 'deadbeef' }, pending, 'c2'), {
      kind: 'hit',
      code: 'deadbeef',
    });
  });

  test('带短码对不上 → 失效提示并列出仍可确认的那条', () => {
    const action = resolveApprovalCommand({ verdict: 'approved', code: '00000000' }, pending, 'c1');
    assert.equal(action.kind, 'reply');
    const text = action.kind === 'reply' ? action.text : '';
    assert.match(text, /没找到待确认的短码 00000000/);
    assert.match(text, /list_nodes/);
    assert.match(text, /直接回复「批准」或「拒绝」即可/);
  });
});

describe('approvalTtlSecondsOf —— 卡片有效期跟着超时配置走', () => {
  test('按 expiresAt 与可注入时钟算剩余秒数（向上取整，至少 1 秒）', () => {
    assert.equal(approvalTtlSecondsOf({ ...card, expiresAt: 120_000 }, 0), 120, '配置 120 秒时不再写死 30');
    assert.equal(approvalTtlSecondsOf({ ...card, expiresAt: 5_000 }, 0), 5);
    assert.equal(approvalTtlSecondsOf({ ...card, expiresAt: 1_000 }, 1_500), 1, '已过期也至少显示 1 秒');
    assert.match(approvalPromptText(card, approvalTtlSecondsOf({ ...card, expiresAt: 120_000 }, 0)), /120 秒内有效/);
  });
});

describe('approvalWaitingText —— 等确认时挡住普通消息', () => {
  test('单条与多条都说清先回什么；不把普通消息排到审批后面', () => {
    const one = approvalWaitingText([{ code: 'a1b2c3d4', conversationId: 'c1', tool: 'mcp:x:y' }]);
    assert.match(one, /现在有 1 条待确认/);
    assert.match(one, /先回复「批准」或「拒绝」/);
    assert.match(one, /等确认完再发一次/);
    const two = approvalWaitingText([
      { code: 'a1b2c3d4', conversationId: 'c1', tool: 'mcp:x:y' },
      { code: 'deadbeef', conversationId: 'c1', tool: 'mcp:x:z' },
    ]);
    assert.match(two, /现在有 2 条待确认/);
    assert.match(two, /带上短码/);
  });
});

describe('审批文本 —— 卡片说清什么、不说数字', () => {
  test('卡片：工具、参数、理由、回复方式与有效期；空参数写「无」，默认不出现短码', () => {
    const text = approvalPromptText(card, 30);
    assert.match(text, /需要你确认（L2 需确认）/);
    assert.match(text, /工具：mcp:us-xs-ui:list_nodes/);
    assert.match(text, /参数：无/);
    assert.match(text, /理由：本次输入不是本机键盘输入/);
    assert.match(text, /回复「批准」继续，或「拒绝」放弃（30 秒内有效）/);
    assert.equal(text.includes(approvalCode(card.id)), false, '单条待确认不该先摆短码让人猜');
  });

  test('有参数时保留摘要（仍由网关脱敏、截断）', () => {
    const text = approvalPromptText({ ...card, argsSummary: '{"page":2}' }, 30);
    assert.match(text, /参数：\{"page":2\}/);
  });

  test('buttons: true → Telegram 卡片说「点按钮」而不是只让回复', () => {
    const text = approvalPromptText(card, 30, { buttons: true });
    assert.match(text, /点卡片上的「批准」或「拒绝」/);
    assert.match(text, /也可以直接回复「批准」\/「拒绝」/);
    assert.match(text, /30 秒内有效/);
  });

  test('多条时列出短码；回执只在用户带了短码时重复数字', () => {
    const pending: readonly PendingApprovalView[] = [
      { code: 'a1b2c3d4', conversationId: 'c1', tool: 'mcp:us-xs-ui:list_nodes' },
      { code: 'deadbeef', conversationId: 'c1', tool: 'mcp:us-xs-ui:get_node' },
    ];
    const ambiguous = approvalAmbiguousText(pending, 30);
    assert.match(ambiguous, /批准 a1b2c3d4/);
    assert.match(ambiguous, /批准 deadbeef/);
    assert.equal(approvalReceiptText('approved'), '已批准，继续执行。');
    assert.equal(approvalReceiptText('denied', 'a1b2c3d4'), '已拒绝 a1b2c3d4，本轮不会执行这个工具。');
  });
});
