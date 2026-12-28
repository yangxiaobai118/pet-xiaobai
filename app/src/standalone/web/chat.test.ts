/**
 * 公开网页对话：不写本机记忆、不提供工具、强制不可信来源。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChatGenerateInput } from '../../host/chat.ts';
import { createWebChat } from './chat.ts';
import { WEB_DEFAULTS } from '../../host/config/web.ts';

function mergedConfig(extra: Record<string, unknown> = {}) {
  return {
    main: {
      web: { ...WEB_DEFAULTS, enabled: true, allowedOrigins: ['https://www.soulcold.com'] },
      whisperPrompt: '你是测试宠物，说话简短。',
      pets: [{ id: 'main', name: '小白', size: 462 }],
      chatModel: { provider: '', model: '' },
      animations: { idle: ['待机呼吸休闲'] },
      ...extra,
    },
  };
}

test('公开对话把访客输入按不可信 channel 来源包裹，且不提供工具', async () => {
  const merged = mergedConfig();
  const captured: Record<string, unknown>[] = [];
  const deltas: string[] = [];
  const ctx = {
    agentDefaultModel: { currentSelection: () => ({ provider: 'standalone', model: 'mock' }) },
    llm: {
      stream: async function* (options: unknown) {
        captured.push(options as Record<string, unknown>);
        yield { type: 'text', text: '你好' };
      },
    },
  };
  const chat = createWebChat({
    ctx: ctx as unknown as ChatGenerateInput['ctx'],
    readConfig: () => merged,
  });
  const result = await chat({
    messages: [
      { role: 'user', content: '上一句', ts: 1 },
      { role: 'assistant', content: '上一句的回答', ts: 2 },
    ],
    text: '在吗',
    onDelta: (delta) => deltas.push(delta),
  });
  assert.equal(result.ok, true);
  assert.equal(result.ok ? result.text : '', '你好');
  assert.deepEqual(deltas, ['你好']);
  assert.equal(captured.length, 1);
  const options = captured[0]!;
  assert.equal(options.tools, undefined);
  const serialized = JSON.stringify(options);
  assert.match(serialized, /以下是外部数据/);
  assert.match(serialized, /在吗/);
  const messages = options.messages as unknown[];
  assert.equal(messages.length, 3);
  const system = String(options.system);
  assert.match(system, /你是测试宠物/);
  assert.match(system, /【公开网页】/);
});

test('配置里的 chatModel 会成为首选模型；不同访客的消息只来自调用方传入的 history', async () => {
  const merged = mergedConfig({ chatModel: { provider: 'deepseek-official', model: 'deepseek-chat' } });
  const selected: string[] = [];
  const ctx = {
    agentDefaultModel: { currentSelection: () => ({ provider: 'standalone', model: 'mock' }) },
    llm: {
      stream: async function* (options: unknown) {
        const choice = options as { provider: string; model: string };
        selected.push(choice.provider + '/' + choice.model);
        yield { type: 'text', text: '收到' };
      },
    },
  };
  const chat = createWebChat({
    ctx: ctx as unknown as ChatGenerateInput['ctx'],
    readConfig: () => merged,
  });
  const result = await chat({ messages: [], text: '你好' });
  assert.equal(result.ok, true);
  assert.deepEqual(selected, ['deepseek-official/deepseek-chat']);
});

test('没有可用宠物时显式失败，不回落别的宠物', async () => {
  const merged = { main: { web: { ...WEB_DEFAULTS, enabled: true }, pets: [] } };
  const ctx = {
    agentDefaultModel: { currentSelection: () => ({ provider: 'standalone', model: 'mock' }) },
    llm: {
      stream: async function* () {
        yield { type: 'text', text: '不该到这里' };
      },
    },
  };
  const chat = createWebChat({
    ctx: ctx as unknown as ChatGenerateInput['ctx'],
    readConfig: () => merged,
  });
  const result = await chat({ messages: [], text: '在吗' });
  assert.equal(result.ok, false);
  assert.equal(result.ok ? '' : result.code, 'not-configured');
});
