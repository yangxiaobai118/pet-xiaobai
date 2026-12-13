/**
 * 待确认队列客户端契约的测试：形状收窄、请求形状与失败归一。
 *
 * 形状收窄值得单独钉：宿主将来给多字段时，界面不能把没预期的内容直接塞进 DOM；
 * 缺关键字段（id / tool）的条目一律当作不存在，而不是渲染一张点不动的卡片。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { fetchApprovals, respondApproval, toPendingApproval } from './approvals.ts';

/** 用桩替换全局 fetch，收集请求并回给定响应。 */
function captureFetch(
  response: unknown,
  ok = true,
): {
  calls: { url: string; method: string; body?: string }[];
  restore: () => void;
} {
  const calls: { url: string; method: string; body?: string }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      ...(init?.body ? { body: String(init.body) } : {}),
    });
    return new Response(JSON.stringify(response), { status: ok ? 200 : 500 });
  }) as typeof fetch;
  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

describe('toPendingApproval —— 形状收窄', () => {
  test('完整条目原样收下', () => {
    const one = toPendingApproval({
      id: 'a1',
      riskLevel: 2,
      riskLabel: 'L2 需确认',
      tool: 'builtin:file.write',
      argsSummary: '{"path":"a"}',
      reason: '该操作风险等级为 L2',
      expiresAt: 1234,
    });
    assert.deepEqual(one, {
      id: 'a1',
      riskLevel: 2,
      riskLabel: 'L2 需确认',
      tool: 'builtin:file.write',
      argsSummary: '{"path":"a"}',
      reason: '该操作风险等级为 L2',
      expiresAt: 1234,
    });
  });

  test('缺 id 或 tool → undefined（渲染一张点不动的卡片没有意义）', () => {
    assert.equal(toPendingApproval({ tool: 'builtin:file.read' }), undefined);
    assert.equal(toPendingApproval({ id: 'a1' }), undefined);
    assert.equal(toPendingApproval(null), undefined);
    assert.equal(toPendingApproval('x'), undefined);
  });

  test('可选字段类型不对 → 给安全默认值，不抛', () => {
    const one = toPendingApproval({ id: 'a1', tool: 'builtin:file.read', riskLevel: 'high', expiresAt: null });
    assert.equal(one?.riskLevel, 0);
    assert.equal(one?.expiresAt, 0);
    assert.equal(one?.argsSummary, '');
  });
});

describe('fetchApprovals —— 请求与响应', () => {
  test('GET /agent/approvals，返回收窄后的列表', async () => {
    const captured = captureFetch({
      ok: true,
      approvals: [{ id: 'a1', tool: 'builtin:file.write', riskLevel: 2 }],
    });
    try {
      const list = await fetchApprovals('http://127.0.0.1/pet-xiaobai');
      assert.equal(captured.calls.length, 1);
      assert.equal(captured.calls[0]?.url, 'http://127.0.0.1/pet-xiaobai/agent/approvals');
      assert.equal(captured.calls[0]?.method, 'GET');
      assert.equal(list.length, 1);
      assert.equal(list[0]?.id, 'a1');
    } finally {
      captured.restore();
    }
  });

  test('approvals 不是数组 → 空列表（不抛）', async () => {
    const captured = captureFetch({ ok: true, approvals: 'nope' });
    try {
      assert.deepEqual(await fetchApprovals('http://x/pet-xiaobai'), []);
    } finally {
      captured.restore();
    }
  });

  test('响应不是对象 → 抛错（调用方决定怎么提示）', async () => {
    const captured = captureFetch(null);
    try {
      await assert.rejects(() => fetchApprovals('http://x/pet-xiaobai'), /响应非法/);
    } finally {
      captured.restore();
    }
  });
});

describe('respondApproval —— 请求形状与结果', () => {
  test('POST /agent/approvals/:id，body 带 verdict；resolved 透传', async () => {
    const captured = captureFetch({ ok: true, resolved: true });
    try {
      const resolved = await respondApproval('a1', 'denied', 'http://127.0.0.1/pet-xiaobai');
      assert.equal(captured.calls[0]?.url, 'http://127.0.0.1/pet-xiaobai/agent/approvals/a1');
      assert.equal(captured.calls[0]?.method, 'POST');
      assert.deepEqual(JSON.parse(String(captured.calls[0]?.body)), { verdict: 'denied' });
      assert.equal(resolved, true);
    } finally {
      captured.restore();
    }
  });

  test('已被别的端处理（resolved:false）→ 返回 false，不抛', async () => {
    const captured = captureFetch({ ok: true, resolved: false });
    try {
      assert.equal(await respondApproval('a1', 'approved', 'http://x/pet-xiaobai'), false);
    } finally {
      captured.restore();
    }
  });
});
