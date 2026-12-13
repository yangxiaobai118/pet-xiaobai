/**
 * 内核消息替身的契约测试 —— 钉住「没有 DSH 时也把流读成正文」这几条唯一不变式。
 *
 * 替身不需要与 dsh-llm 等价（它没有消息身份、不冻结），但必须覆盖独立模式真实会遇到的
 * 两种协议：独立模式自己的整块块（`{ type: 'text' }`）与 DSH 的增量块
 * （`text-delta` / `block-end` / `finish`）——后者是单测与降级路径的输入形状。
 *
 * 跑法：node --experimental-strip-types --test src/core/host-api/llm-messages.test.ts
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { StandaloneBlockAssembler, standaloneLlmMessages } from './llm-messages.ts';

/** 取拼装结果里的文本块正文。 */
function textsOf(assembler: StandaloneBlockAssembler): string[] {
  return assembler
    .blocks()
    .filter((block) => block.type === 'text')
    .map((block) => block.text ?? '');
}

describe('消息工厂替身', () => {
  test('user / assistant 的角色与来源原样带出', () => {
    const user = standaloneLlmMessages.createUserMessage({
      content: [{ type: 'text', text: '在吗' }],
      source: { kind: 'user' },
    }) as { role?: unknown; source?: unknown };
    assert.equal(user.role, 'user');
    assert.deepEqual(user.source, { kind: 'user' });

    const assistant = standaloneLlmMessages.createAssistantMessage({
      content: [],
      source: { provider: 'standalone', model: 'm' },
    }) as { role?: unknown; source?: unknown };
    assert.equal(assistant.role, 'assistant');
    assert.deepEqual(assistant.source, { provider: 'standalone', model: 'm' });
  });

  test('reasoning effort 原样返回（宿主的品牌化只存在于类型层）', () => {
    assert.equal(standaloneLlmMessages.reasoningEffort('off'), 'off');
  });
});

describe('流拼装器替身', () => {
  test('独立模式的整块协议：多个块按顺序拼成一串文本', () => {
    const assembler = new StandaloneBlockAssembler();
    assembler.push({ type: 'text', text: '前半' });
    assembler.push({ type: 'text', text: '后半' });
    assert.deepEqual(textsOf(assembler), ['前半后半']);
  });

  test('DSH 的增量协议：只有 text-delta 也能拼出正文', () => {
    const assembler = new StandaloneBlockAssembler();
    assembler.push({ type: 'block-start', index: 0, blockType: 'text' });
    assembler.push({ type: 'text-delta', index: 0, text: '你好' });
    assembler.push({ type: 'text-delta', index: 0, text: '呀' });
    assert.deepEqual(textsOf(assembler), ['你好呀']);
  });

  test('block-end 成品优先，之后的 delta 不改脏已完成的块', () => {
    const assembler = new StandaloneBlockAssembler();
    assembler.push({ type: 'block-end', index: 0, block: { type: 'text', text: '定稿' } });
    assembler.push({ type: 'text-delta', index: 0, text: '（坏适配器追加）' });
    assert.deepEqual(textsOf(assembler), ['定稿']);
  });

  test('reasoning 块不混进文本块（调用方只读 text）', () => {
    const assembler = new StandaloneBlockAssembler();
    assembler.push({ type: 'reasoning-delta', index: 0, text: '想一想' });
    assembler.push({ type: 'text-delta', index: 1, text: '答' });
    assert.deepEqual(textsOf(assembler), ['答']);
    assert.deepEqual(
      assembler.blocks().map((block) => block.type),
      ['reasoning', 'text'],
    );
  });

  test('终止原因原样带出；没有 finish 块时退化为 stop', () => {
    const failure = { kind: 'error', failure: { message: 'HTTP 400' } };
    const withError = new StandaloneBlockAssembler();
    withError.push({ type: 'finish', reason: failure });
    assert.deepEqual(withError.finish, failure);

    assert.deepEqual(new StandaloneBlockAssembler().finish, { kind: 'stop' });
  });

  test('空流与形状不认识的块都不产出文本，也不抛', () => {
    const assembler = new StandaloneBlockAssembler();
    assembler.push({ type: 'usage', usage: { inputTokens: 1 } });
    assembler.push({ type: 'text-delta', index: 0, text: '' });
    assembler.push(null);
    assembler.push('not-a-chunk');
    assert.deepEqual(assembler.blocks(), []);
  });
});
