/**
 * 工具清单注入到提示词（M4：让模型知道有哪些工具可用）。
 *
 * 在此之前，工具循环只对「自己就知道要写 `[工具:…]` 的模型」有效——生产里没有任何一处
 * 把清单告诉模型。这一片补的就是这条：清单与调用协议都进 user 正文的指令段。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { generateChat } from './chat.ts';
import { UNTRUSTED_PREAMBLE } from './agent/contracts.ts';

/** 抓一次 stream 调用的 user 正文。 */
function ctxCapturing(sink: { text: string }) {
  return {
    agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) },
    llm: {
      resolveModelInfo: async () => ({}),
      stream: (options: unknown) => {
        const messages = (options as { messages?: { content?: { text?: string }[] }[] }).messages ?? [];
        const last = messages[messages.length - 1];
        sink.text = (last?.content ?? []).map((part) => part.text ?? '').join('');
        return (async function* () {
          yield { type: 'text-delta', index: 0, text: '好' };
        })();
      },
    },
  };
}

/** 跑一次生成，返回 user 正文。 */
async function promptOf(input: { tools?: string; origin?: 'user-typed' | 'user-pasted' }): Promise<string> {
  const sink = { text: '' };
  const r = await generateChat({
    ctx: ctxCapturing(sink) as never,
    system: '人设',
    history: [],
    userText: '在吗',
    pool: [],
    ...(input.tools === undefined ? {} : { tools: input.tools }),
    ...(input.origin === undefined ? {} : { origin: input.origin }),
  });
  assert.equal(r.ok, true);
  return sink.text;
}

const CATALOG = ['- builtin:file.read —— 读文件 {"path":"相对路径"}'].join('\n');

describe('generateChat —— 工具清单注入', () => {
  test('给了清单 → 提示词里有清单与调用协议', async () => {
    const text = await promptOf({ tools: CATALOG });
    assert.match(text, /\[工具\]/);
    assert.match(text, /builtin:file\.read/);
    assert.match(text, /独占一行/, '协议要写清楚：标记必须独占一行');
    assert.match(text, /JSON 对象/);
  });

  test('不给清单 / 空清单 → 一个字都不加（回归：没工具时提示词与加功能前一致）', async () => {
    const withoutTools = await promptOf({});
    assert.equal(withoutTools, '在吗');
    const empty = await promptOf({ tools: '   ' });
    assert.equal(empty, '在吗');
  });

  test('不可信来源 + 工具：数据块在前，工具说明在块外（我们的指令不混进数据里）', async () => {
    const text = await promptOf({ tools: CATALOG, origin: 'user-pasted' });
    assert.ok(text.startsWith(UNTRUSTED_PREAMBLE), '应当以数据块开头：' + text.slice(0, 40));
    const close = text.indexOf('\n---');
    const toolAt = text.indexOf('[工具]');
    assert.ok(close > 0 && toolAt > close, '工具说明必须落在数据块结束之后');
  });
});
