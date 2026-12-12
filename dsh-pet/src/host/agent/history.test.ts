/**
 * 执行历史 ring 的契约测试：ring 上限、游标/限量、审批就地更新，以及「只抄白名单字段」——
 * 面板拿到的是摘要，任何正文都不该从这条路漏出去。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createAgentHistory,
  HISTORY_DEFAULT_LIMIT,
  HISTORY_MAX_LIMIT,
  HISTORY_RING_LIMIT,
  parseHistoryQuery,
} from './history.ts';
import type { AuditEntry } from './audit.ts';
import type { ApprovalRequest } from './approval-gate.ts';

/** 一条工具审计事实（形状与执行器写出的那份一致）。 */
function toolEntry(patch: Partial<AuditEntry> = {}): AuditEntry {
  return {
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
    ...patch,
  };
}

/** 一条审批请求。 */
function approvalRequest(patch: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    id: 'req-1',
    riskLevel: 2,
    riskLabel: 'L2 需确认',
    tool: 'builtin:file.write',
    argsSummary: '{"path":"a.txt"}',
    reason: '该操作风险等级为 L2',
    expiresAt: 1_730_000_030_000,
    requestedAt: 1_730_000_000_000,
    ...patch,
  };
}

describe('history —— 容量与工具条目', () => {
  test('常量：ring 200 条、默认一次 50 条、上限与 ring 同值', () => {
    assert.equal(HISTORY_RING_LIMIT, 200);
    assert.equal(HISTORY_DEFAULT_LIMIT, 50);
    assert.equal(HISTORY_MAX_LIMIT, HISTORY_RING_LIMIT);
  });

  test('工具事实：seq 从 1 递增，字段照抄（含可选字段）', () => {
    const history = createAgentHistory();
    history.recordTool(toolEntry());
    history.recordTool(toolEntry({ tool: 'builtin:file.read', approval: undefined, ok: false, reason: 'TOOL_FAILED' }));
    const page = history.snapshot();
    assert.equal(page.next, 2);
    assert.deepEqual(page.entries, [
      {
        seq: 1,
        at: 1_730_000_000_000,
        kind: 'tool',
        sessionId: 's1',
        runId: 'r1',
        tool: 'builtin:file.write',
        argsSummary: '{"path":"a.txt"}',
        inputOrigin: 'user-typed',
        approval: 'approved',
        ok: true,
        durationMs: 12,
      },
      {
        seq: 2,
        at: 1_730_000_000_000,
        kind: 'tool',
        sessionId: 's1',
        runId: 'r1',
        tool: 'builtin:file.read',
        argsSummary: '{"path":"a.txt"}',
        inputOrigin: 'user-typed',
        ok: false,
        reason: 'TOOL_FAILED',
        durationMs: 12,
      },
    ]);
  });

  test('run 生命周期的事实不进执行历史；没有 tool 字段的也跳过', () => {
    const history = createAgentHistory();
    history.recordTool(toolEntry({ action: 'run', tool: undefined }));
    history.recordTool(toolEntry({ tool: '' }));
    assert.equal(history.size(), 0);
  });

  test('ring 满了丢最早的一条，seq 继续递增', () => {
    const history = createAgentHistory({ limit: 3 });
    for (let i = 0; i < 5; i++) history.recordTool(toolEntry({ argsSummary: '第 ' + String(i) + ' 条' }));
    assert.equal(history.size(), 3);
    const page = history.snapshot();
    assert.deepEqual(
      page.entries.map((entry) => entry.seq),
      [3, 4, 5],
    );
    assert.equal(page.next, 5);
  });
});

describe('history —— 游标与限量', () => {
  test('after 之后的若干条；next 是本次最后一条的 seq', () => {
    const history = createAgentHistory();
    for (let i = 0; i < 5; i++) history.recordTool(toolEntry());
    const page = history.snapshot({ after: 2, limit: 2 });
    assert.deepEqual(
      page.entries.map((entry) => entry.seq),
      [3, 4],
    );
    assert.equal(page.next, 4);
  });

  test('没有新条目时 next 原样回传（不倒退，调用方不会重复读旧条目）', () => {
    const history = createAgentHistory();
    history.recordTool(toolEntry());
    assert.deepEqual(history.snapshot({ after: 99 }), { next: 99, entries: [] });
    assert.deepEqual(history.snapshot({ after: 1 }), { next: 1, entries: [] });
    assert.deepEqual(history.snapshot({ after: 0, limit: 0 }), { next: 0, entries: [] }, 'limit=0 只回游标');
  });

  test('缺省一次最多 50 条（ring 里有 60 条时只回前 50）', () => {
    const history = createAgentHistory();
    for (let i = 0; i < 60; i++) history.recordTool(toolEntry());
    const first = history.snapshot();
    assert.equal(first.entries.length, HISTORY_DEFAULT_LIMIT);
    assert.equal(first.next, 50);
    const second = history.snapshot({ after: first.next });
    assert.equal(second.entries.length, 10);
    assert.equal(second.next, 60);
  });

  test('返回的是副本：改返回值改不到 ring（裁决还要靠原条目就地更新）', () => {
    const history = createAgentHistory();
    history.recordTool(toolEntry());
    const page = history.snapshot();
    (page.entries[0] as { seq: number }).seq = 999;
    assert.equal(history.snapshot().entries[0]?.seq, 1);
  });
});

describe('history —— 审批就地更新', () => {
  test('请求记一条 pending，裁决把同一条改成终态（不新增）', () => {
    const history = createAgentHistory();
    history.recordApproval(approvalRequest());
    const pending = history.snapshot().entries[0];
    assert.equal(pending?.kind, 'approval');
    assert.equal((pending as { verdict?: string }).verdict, 'pending');
    assert.equal(history.size(), 1);

    history.settleApproval('req-1', 'approved');
    const settled = history.snapshot();
    assert.equal(settled.entries.length, 1, '裁决不能新增一条');
    assert.equal(settled.next, 1, 'seq 不因裁决变化');
    assert.deepEqual(settled.entries[0], {
      seq: 1,
      at: 1_730_000_000_000,
      kind: 'approval',
      id: 'req-1',
      tool: 'builtin:file.write',
      riskLevel: 2,
      riskLabel: 'L2 需确认',
      argsSummary: '{"path":"a.txt"}',
      reason: '该操作风险等级为 L2',
      verdict: 'approved',
    });
  });

  test('超时 / 取消同样是就地更新；未知 id 与已挤掉的条目不抛', () => {
    const history = createAgentHistory({ limit: 1 });
    history.recordApproval(approvalRequest({ id: 'a', requestedAt: 1 }));
    history.settleApproval('a', 'timeout');
    assert.equal((history.snapshot().entries[0] as { verdict: string }).verdict, 'timeout');
    history.recordApproval(approvalRequest({ id: 'b', requestedAt: 2 }));
    // a 已被挤掉：再裁决它无事发生，也不会把 b 改错
    assert.doesNotThrow(() => history.settleApproval('a', 'cancelled'));
    assert.doesNotThrow(() => history.settleApproval('nope', 'approved'));
    assert.equal((history.snapshot().entries[0] as { verdict: string }).verdict, 'pending');
  });

  test('同一 id 重复通知只记一次（订阅者被重复挂上时不留 pending 幽灵）', () => {
    const history = createAgentHistory();
    history.recordApproval(approvalRequest({ id: 'dup' }));
    history.recordApproval(approvalRequest({ id: 'dup' }));
    assert.equal(history.size(), 1);
    history.settleApproval('dup', 'denied');
    assert.equal((history.snapshot().entries[0] as { verdict: string }).verdict, 'denied');
  });

  test('审批与工具混排：各自按记录顺序拿 seq', () => {
    const history = createAgentHistory();
    history.recordTool(toolEntry());
    history.recordApproval(approvalRequest({ id: 'req-9' }));
    history.settleApproval('req-9', 'denied');
    const page = history.snapshot();
    assert.deepEqual(
      page.entries.map((entry) => [entry.seq, entry.kind]),
      [
        [1, 'tool'],
        [2, 'approval'],
      ],
    );
  });
});

describe('history —— 不泄漏正文', () => {
  test('审计事实里多出来的正文/密钥字段不会进历史（白名单抄字段）', () => {
    const history = createAgentHistory();
    const leaked = {
      ...toolEntry(),
      content: '这是要写进文件的正文，绝不该出现在历史里',
      prompt: 'SECRET-PROMPT',
    } as AuditEntry;
    history.recordTool(leaked);
    const text = JSON.stringify(history.snapshot());
    assert.equal(text.includes('绝不该出现在历史里'), false);
    assert.equal(text.includes('SECRET-PROMPT'), false);
    assert.deepEqual(Object.keys(history.snapshot().entries[0]!).sort(), [
      'approval',
      'argsSummary',
      'at',
      'durationMs',
      'inputOrigin',
      'kind',
      'ok',
      'runId',
      'seq',
      'sessionId',
      'tool',
    ]);
  });

  test('审批条目只含网关给出的摘要字段', () => {
    const history = createAgentHistory();
    history.recordApproval(approvalRequest({ argsSummary: '{"path":"a.txt"}' }));
    assert.deepEqual(Object.keys(history.snapshot().entries[0]!).sort(), [
      'argsSummary',
      'at',
      'id',
      'kind',
      'reason',
      'riskLabel',
      'riskLevel',
      'seq',
      'tool',
      'verdict',
    ]);
  });
});

describe('parseHistoryQuery —— ?after=&limit=', () => {
  test('都缺省：after=0、limit=50；空串与纯空白同样按缺省算', () => {
    assert.deepEqual(parseHistoryQuery(null, null), { kind: 'ok', after: 0, limit: HISTORY_DEFAULT_LIMIT });
    assert.deepEqual(parseHistoryQuery('', '  '), { kind: 'ok', after: 0, limit: HISTORY_DEFAULT_LIMIT });
  });

  test('合法值原样透出（0 与上限都合法）', () => {
    assert.deepEqual(parseHistoryQuery('12', '3'), { kind: 'ok', after: 12, limit: 3 });
    assert.deepEqual(parseHistoryQuery('0', '0'), { kind: 'ok', after: 0, limit: 0 });
    assert.deepEqual(parseHistoryQuery('7', String(HISTORY_MAX_LIMIT)), {
      kind: 'ok',
      after: 7,
      limit: HISTORY_MAX_LIMIT,
    });
  });

  test('非法值一律 error（负数 / 小数 / 非数字 / 科学计数 / 超上限）', () => {
    const bad = ['-1', '1.5', 'abc', '1e3', '+5', '0x10'];
    for (const raw of bad) {
      assert.equal(parseHistoryQuery(raw, null).kind, 'error', `after=${JSON.stringify(raw)} 应判非法`);
      assert.equal(parseHistoryQuery(null, raw).kind, 'error', `limit=${JSON.stringify(raw)} 应判非法`);
    }
    assert.equal(parseHistoryQuery(null, String(HISTORY_MAX_LIMIT + 1)).kind, 'error');
  });
});
