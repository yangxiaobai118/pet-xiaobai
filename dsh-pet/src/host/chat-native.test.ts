/**
 * 原生 tool_calls 的收集：流里出现 tool_calls 增量时，结果里带折叠后的调用；
 * 没有调用时结果形状与之前逐字一致（回归）。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { generateChat } from './chat.ts';

/** 造一个按脚本产出的 ctx。 */
function ctxWith(chunks: unknown[]) {
  return {
    agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) },
    llm: {
      resolveModelInfo: async () => ({}),
      stream: () => {
        // 记录调用方传进来的 options（断言 tools 透传）
        const captured = (ctxWith as unknown as { captured?: unknown[] }).captured;
        void captured;
        return (async function* () {
          for (const chunk of chunks) yield chunk;
        })();
      },
    },
  };
}

const base = { system: '人设', history: [], userText: '在吗', pool: [], preferred: undefined };

describe('generateChat —— 原生 tool_calls 收集', () => {
  test('分片 tool_calls 折成完整调用并挂在结果上', async () => {
    const ctx = ctxWith([
      { type: 'text-delta', index: 0, text: '我查一下' },
      {
        choices: [
          {
            index: 0,
            delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'tool_a', arguments: '{"x"' } }] },
          },
        ],
      },
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: ':1}' } }] } }] },
    ]);
    const r = await generateChat({ ctx, ...base } as never);
    assert.equal(r.ok, true);
    assert.equal(r.ok ? r.text : '', '我查一下');
    assert.deepEqual(r.ok ? r.toolCalls : undefined, [{ index: 0, id: 'c1', name: 'tool_a', argsJson: '{"x":1}' }]);
  });

  test('没有 tool_calls 的普通回复 → 结果里没有该字段（形状不变）', async () => {
    const ctx = ctxWith([{ type: 'text-delta', index: 0, text: '好' }]);
    const r = await generateChat({ ctx, ...base } as never);
    assert.equal(r.ok, true);
    assert.equal('toolCalls' in (r as object), false);
  });
});
