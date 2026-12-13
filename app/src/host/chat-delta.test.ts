/**
 * `generateChat` 的增量出口（`deps.onDelta`）：M4 事件流的数据源。
 *
 * 钉两件：正文按到达顺序逐块递出（而不是最后一次性给全文）；思考过程不递
 * （`reasoning-delta` 是模型的内部推理，不该出现在用户看到的回复流里）。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { generateChat } from './chat.ts';

/** 这些用例只关心增量管道，不关心重试：把尝试次数压到 1，免得失败路径真的退避等待。 */
const NO_RETRY = { retry: { attempts: 1 } };

/** 造一个按脚本产出流块的 ctx。 */
function ctxWith(chunks: unknown[], throwAt?: number) {
  return {
    agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) },
    llm: {
      resolveModelInfo: async () => ({}),
      stream: () =>
        (async function* () {
          for (const [index, chunk] of chunks.entries()) {
            if (throwAt === index) throw new Error('boom');
            yield chunk;
          }
        })(),
    },
  };
}

describe('generateChat —— 正文增量', () => {
  test('逐块递出正文，顺序与到达一致', async () => {
    const seen: string[] = [];
    const ctx = ctxWith([
      { type: 'text-delta', index: 0, text: '你' },
      { type: 'text-delta', index: 0, text: '好' },
      { type: 'text-delta', index: 0, text: '呀' },
    ]);
    const r = await generateChat(
      { ctx, system: '人设', history: [], userText: '在吗', pool: [], preferred: undefined },
      { onDelta: (delta) => seen.push(delta) },
    );
    assert.equal(r.ok, true);
    assert.deepEqual(seen, ['你', '好', '呀']);
  });

  test('思考过程不递：reasoning-delta 不进增量', async () => {
    const seen: string[] = [];
    const ctx = ctxWith([
      { type: 'reasoning-delta', index: 0, text: '先想一想' },
      { type: 'text-delta', index: 0, text: '好' },
    ]);
    await generateChat(
      { ctx, system: '人设', history: [], userText: '在吗', pool: [], preferred: undefined },
      { ...NO_RETRY, onDelta: (delta) => seen.push(delta) },
    );
    assert.deepEqual(seen, ['好']);
  });

  test('整块协议（block-end）也按正文递出', async () => {
    const seen: string[] = [];
    const ctx = ctxWith([{ type: 'block-end', index: 0, block: { type: 'text', text: '整段' } }]);
    await generateChat(
      { ctx, system: '人设', history: [], userText: '在吗', pool: [], preferred: undefined },
      { onDelta: (delta) => seen.push(delta) },
    );
    assert.deepEqual(seen, ['整段']);
  });

  test('抛错前已到达的增量仍然递出（前面几块是真的收到了）', async () => {
    const seen: string[] = [];
    const ctx = ctxWith(
      [
        { type: 'text-delta', index: 0, text: '先' },
        { type: 'text-delta', index: 0, text: '再' },
      ],
      1,
    );
    const r = await generateChat(
      { ctx, system: '人设', history: [], userText: '在吗', pool: [], preferred: undefined },
      { ...NO_RETRY, onDelta: (delta) => seen.push(delta) },
    );
    assert.equal(r.ok, false);
    assert.deepEqual(seen, ['先']);
  });
});
