/**
 * 原生 tool_calls 的收集：流里出现 tool_calls 增量时，结果里带折叠后的调用；
 * 没有调用时结果形状与之前逐字一致（回归）。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { generateChat } from './chat.ts';

/** 造一个按脚本产出的 ctx；给了 `captured` 就顺带记下这次 stream 的 options。 */
function ctxWith(chunks: unknown[], captured?: { options?: unknown }) {
  return {
    agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) },
    llm: {
      resolveModelInfo: async () => ({}),
      stream: (options: unknown) => {
        if (captured !== undefined) captured.options = options;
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

  test('toolsNative 真的进了请求的 tools 字段（此前 generateChat 会把它丢掉）', async () => {
    const captured: { options?: unknown } = {};
    const defs = [
      { name: 'tool_mcp_us_x_list', description: '列东西', parameters: { type: 'object', properties: {} } },
    ];
    const ctx = ctxWith([{ type: 'text-delta', index: 0, text: '好' }], captured);
    const r = await generateChat({ ctx, ...base, toolsNative: defs } as never);
    assert.equal(r.ok, true);
    const options = captured.options as { tools?: unknown };
    assert.deepEqual(options.tools, defs, 'DSH ToolSchema 形状要原样交给 llm.stream');
  });

  test('没给 toolsNative → 请求里没有 tools 字段（形状不变）', async () => {
    const captured: { options?: unknown } = {};
    const ctx = ctxWith([{ type: 'text-delta', index: 0, text: '好' }], captured);
    await generateChat({ ctx, ...base } as never);
    assert.equal('tools' in (captured.options as object), false);
  });

  test('DSH 的 tool-call-delta + block-end 折成完整调用；只有调用没有正文也算成功', async () => {
    const ctx = ctxWith([
      { type: 'block-start', index: 0, blockType: 'tool-call' },
      { type: 'tool-call-delta', index: 0, id: 'c1', name: 'tool_builtin_file_read', argumentsDelta: '{"path"' },
      { type: 'tool-call-delta', index: 0, id: 'c1', argumentsDelta: ':"a.txt"}' },
      {
        type: 'block-end',
        index: 0,
        block: { type: 'tool-call', id: 'c1', name: 'tool_builtin_file_read', arguments: '{"path":"a.txt"}' },
      },
    ]);
    const r = await generateChat({ ctx, ...base } as never);
    assert.equal(r.ok, true);
    assert.equal(r.ok ? r.text : '', '');
    assert.deepEqual(r.ok ? r.toolCalls : undefined, [
      { index: 0, id: 'c1', name: 'tool_builtin_file_read', argsJson: '{"path":"a.txt"}' },
    ]);
  });

  test('独立模式的 { type:"tool-call-delta", toolCalls:[…] } 也能折出来', async () => {
    const ctx = ctxWith([
      {
        type: 'tool-call-delta',
        toolCalls: [{ index: 0, id: 'call_1', function: { name: 'tool_mcp_x_y', arguments: '{"a":1}' } }],
      },
    ]);
    const r = await generateChat({ ctx, ...base } as never);
    assert.equal(r.ok, true);
    assert.deepEqual(r.ok ? r.toolCalls : undefined, [
      { index: 0, id: 'call_1', name: 'tool_mcp_x_y', argsJson: '{"a":1}' },
    ]);
  });
});
