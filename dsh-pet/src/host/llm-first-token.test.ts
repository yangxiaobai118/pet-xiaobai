/**
 * 首字采样点（M2 门禁「流式首字 < 1.5s」）的契约测试。
 *
 * 钉三件事：只在**第一个正文块**到达时回调一次；`reasoning-delta`（思考过程）不算首字；
 * 失败与空响应不采样——否则「超时」会被算成「首字慢」，门禁指标就失去意义。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { generateChat } from './chat.ts';
import { generateWhisper } from './whisper.ts';

/** 一次回调记录。 */
interface Seen {
  provider: string;
  model: string;
  ms: number;
}

/** 造一个按脚本产出流块的 ctx（首字回调走 deps，不经过 ctx）。 */
function ctxWith(plan: {
  /** 首块前等多久（ms）。 */
  delayMs?: number;
  /** 依次产出的块。 */
  chunks?: unknown[];
  /** 直接在流里抛错。 */
  throws?: unknown;
}) {
  return {
    agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) },
    llm: {
      resolveModelInfo: async () => ({}),
      stream: () =>
        (async function* () {
          if (plan.delayMs !== undefined) await new Promise((resolve) => setTimeout(resolve, plan.delayMs));
          if (plan.throws !== undefined) throw plan.throws;
          for (const chunk of plan.chunks ?? []) yield chunk;
        })(),
    },
  };
}

const onSeen = (seen: Seen[]) => (info: Seen) => {
  seen.push(info);
};

describe('generateChat —— 首字采样', () => {
  test('第一个正文块到达时回调一次，带 provider/model 与耗时', async () => {
    const seen: Seen[] = [];
    const ctx = ctxWith({
      delayMs: 25,
      chunks: [
        { type: 'text-delta', index: 0, text: '你' },
        { type: 'text-delta', index: 0, text: '好' },
      ],
    });
    const r = await generateChat(
      { ctx, system: '人设', history: [], userText: '在吗', pool: [], preferred: undefined },
      { onFirstToken: onSeen(seen) },
    );
    assert.equal(r.ok, true);
    assert.equal(seen.length, 1, '整段流只采样一次');
    assert.equal(seen[0]?.provider, 'p');
    assert.equal(seen[0]?.model, 'm');
    assert.ok((seen[0]?.ms ?? -1) >= 20, '耗时应当覆盖注入的 25ms 延迟：' + seen[0]?.ms);
  });

  test('reasoning-delta 不算首字：只有思考过程时一次都不采', async () => {
    const seen: Seen[] = [];
    const ctx = ctxWith({ chunks: [{ type: 'reasoning-delta', index: 0, text: '想一想' }] });
    const r = await generateChat(
      { ctx, system: '人设', history: [], userText: '在吗', pool: [], preferred: undefined },
      { onFirstToken: onSeen(seen) },
    );
    assert.equal(r.ok, false, '没有正文仍算失败');
    assert.equal(seen.length, 0, '思考过程不是首字');
  });

  test('流里抛错：不采样（那是失败，不是「首字慢」）', async () => {
    const seen: Seen[] = [];
    const ctx = ctxWith({ throws: new Error('boom') });
    const r = await generateChat(
      { ctx, system: '人设', history: [], userText: '在吗', pool: [], preferred: undefined },
      { onFirstToken: onSeen(seen) },
    );
    assert.equal(r.ok, false);
    assert.equal(seen.length, 0);
  });

  test('不传回调也不炸（单测与老调用方都不关心采样）', async () => {
    const seen: Seen[] = [];
    const ctx = ctxWith({ chunks: [{ type: 'text-delta', index: 0, text: '好' }] });
    const r = await generateChat({
      ctx,
      system: '人设',
      history: [],
      userText: '在吗',
      pool: [],
      preferred: undefined,
    });
    assert.equal(r.ok, true);
    assert.equal(seen.length, 0);
  });
});

describe('generateWhisper —— 首字采样', () => {
  test('与对话同一口径：首个正文块采样一次', async () => {
    const seen: Seen[] = [];
    const ctx = ctxWith({
      // 真实流里思考与正文各占一个下标：拼装器按 index 分块，同下标会把正文并进 reasoning
      chunks: [
        { type: 'reasoning-delta', index: 0, text: '嗯' },
        { type: 'text-delta', index: 1, text: '喵' },
      ],
    });
    const r = await generateWhisper(ctx, { system: '人设' }, { onFirstToken: onSeen(seen) });
    assert.equal(r.ok, true);
    assert.deepEqual(
      seen.map((s) => [s.provider, s.model]),
      [['p', 'm']],
    );
  });
});
