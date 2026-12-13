/**
 * 延迟装配壳的契约测试：注入前明确报错、注入后原样转发、`dispose` 永远安全。
 *
 * 这三条都是 boot 期真的会走到的路径：装配完成前的请求、ready 之后注入、以及「还没装好就退出」。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createDeferredAi, type AiSlot } from './deferred-ai.ts';
import type { StandaloneAiService } from '../standalone/ai-provider.ts';

/** 只实现本测试用到的几个方法的假实现。 */
function fakeService(calls: string[]): StandaloneAiService {
  return {
    currentSelection: () => {
      calls.push('currentSelection');
      return { provider: 'standalone', model: 'm' };
    },
    deepseekKey: () => {
      calls.push('deepseekKey');
      return 'k';
    },
    getSettings: () => {
      calls.push('getSettings');
      return { service: 'custom' } as never;
    },
    dispose: () => calls.push('dispose'),
  } as unknown as StandaloneAiService;
}

test('注入前调用任何方法都明确报错（不悄悄返回空结果）', () => {
  const ai = createDeferredAi({});
  assert.throws(() => ai.currentSelection(), /尚未就绪/);
  assert.throws(() => ai.getSettings(), /尚未就绪/);
  // dispose 是例外：还没装好就退出是完全可能的。
  assert.doesNotThrow(() => ai.dispose());
});

test('注入后原样转发，且 this 绑到真实现（壳不持有状态）', () => {
  const calls: string[] = [];
  const slot: AiSlot = { current: fakeService(calls) };
  const ai = createDeferredAi(slot);
  assert.deepEqual(ai.currentSelection(), { provider: 'standalone', model: 'm' });
  assert.equal(ai.deepseekKey(), 'k');
  assert.deepEqual(calls, ['currentSelection', 'deepseekKey']);
});

test('晚注入也生效：同一个壳先报错，注入后可用', () => {
  const slot: AiSlot = {};
  const ai = createDeferredAi(slot);
  assert.throws(() => ai.deepseekKey(), /尚未就绪/);
  slot.current = fakeService([]);
  assert.equal(ai.deepseekKey(), 'k');
});

test('注入后的 dispose 转发到真实现；壳不会被当成 thenable', () => {
  const calls: string[] = [];
  const slot: AiSlot = { current: fakeService(calls) };
  const ai = createDeferredAi(slot);
  // 顶层 await / Promise.resolve 会去摸 `then`：壳必须返回 undefined，否则会被误判成 Promise。
  assert.equal((ai as unknown as { then?: unknown }).then, undefined);
  ai.dispose();
  assert.deepEqual(calls, ['dispose']);
});
