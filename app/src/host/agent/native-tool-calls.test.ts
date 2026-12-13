/**
 * 原生 tool_calls 解析层的契约测试：分片折叠、顺序、坏参数。
 *
 * 这块的关键是「分片」——一次调用可能被切成十几块，参数只在最后才是合法 JSON。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { foldToolCalls, parseToolArgs, toolCallDeltasOf } from './native-tool-calls.ts';

describe('toolCallDeltasOf —— 从 chunk 里取增量', () => {
  test('OpenAI 的 choices[].delta.tool_calls 形状', () => {
    const deltas = toolCallDeltasOf({
      choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'tool_a', arguments: '{"x"' } }] } }],
    });
    assert.equal(deltas.length, 1);
    assert.equal(deltas[0]?.function?.name, 'tool_a');
  });

  test('没有 tool_calls 的块 → 空数组（不误判普通正文块）', () => {
    assert.deepEqual(toolCallDeltasOf({ choices: [{ delta: { content: '你好' } }] }), []);
    assert.deepEqual(toolCallDeltasOf(null), []);
  });
});

describe('foldToolCalls —— 分片折叠', () => {
  test('参数分三块的调用能拼成完整 JSON', () => {
    const folded = foldToolCalls([
      { index: 0, id: 'call_1', function: { name: 'tool_a', arguments: '{"path"' } },
      { index: 0, function: { arguments: ':"a.txt"' } },
      { index: 0, function: { arguments: '}' } },
    ]);
    assert.equal(folded.length, 1);
    assert.equal(folded[0]?.name, 'tool_a');
    assert.equal(folded[0]?.id, 'call_1');
    assert.deepEqual(parseToolArgs(folded[0]?.argsJson ?? ''), { ok: true, args: { path: 'a.txt' } });
  });

  test('两个并行调用按 index 分开、按序号排序', () => {
    const folded = foldToolCalls([
      { index: 1, function: { name: 'b', arguments: '{}' } },
      { index: 0, function: { name: 'a', arguments: '{}' } },
    ]);
    assert.deepEqual(
      folded.map((one) => [one.index, one.name]),
      [
        [0, 'a'],
        [1, 'b'],
      ],
    );
  });

  test('拼不出名字的分组被丢弃（不是可执行调用）', () => {
    assert.deepEqual(foldToolCalls([{ index: 0, function: { arguments: '{}' } }]), []);
  });

  test('缺 index 的块按 0 归组（有的实现只在首块给 index）', () => {
    const folded = foldToolCalls([
      { index: 0, function: { name: 'a', arguments: '{"x":' } },
      { function: { arguments: '1}' } },
    ]);
    assert.equal(folded.length, 1);
    assert.equal(folded[0]?.argsJson, '{"x":1}');
  });
});

describe('parseToolArgs —— 参数校验', () => {
  test('空串按无参处理（{}）', () => {
    assert.deepEqual(parseToolArgs('   '), { ok: true, args: {} });
  });

  test('非 JSON / 非对象 → 明确失败（回给模型能看懂的话）', () => {
    assert.equal(parseToolArgs('{oops').ok, false);
    assert.equal(parseToolArgs('[1,2]').ok, false);
    assert.equal(parseToolArgs('null').ok, false);
  });
});
