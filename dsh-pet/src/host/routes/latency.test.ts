/**
 * `/llm-latency` 的契约测试：只读、只回 GET、读数形状与阈值透出。
 *
 * 采样点由生成侧负责（见 ./llm-first-token.test.ts），这里只钉「读出来的东西长什么样」。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { LlmLatencyStore } from '../llm-latency.ts';
import { handleLatencyRoutes } from './latency.ts';
import type { PetRouteDeps, RouteInput } from './types.ts';

/** 造一份只满足本分支的依赖：真 store。 */
function harness() {
  const store = new LlmLatencyStore();
  const deps = { llmLatency: store } as unknown as PetRouteDeps;
  const call = (method: string, rest = 'llm-latency') =>
    handleLatencyRoutes(deps, {
      url: new URL('http://127.0.0.1/pet-xiaobai/' + rest),
      rest,
      method,
    } as RouteInput);
  return { store, call };
}

/** 取应答实体。 */
function objOf(result: unknown): Record<string, unknown> {
  return (result as { obj: Record<string, unknown> }).obj;
}

describe('handleLatencyRoutes', () => {
  test('不是本端点 → 交给后面的处理器', async () => {
    const { call } = harness();
    assert.equal(await call('GET', 'state'), undefined);
  });

  test('非 GET → 405', async () => {
    const { call } = harness();
    const result = (await call('POST')) as { status: number };
    assert.equal(result.status, 405);
  });

  test('GET → 空读数是 200，带阈值（调用方不必自己写死 1500）', async () => {
    const { call } = harness();
    const body = objOf(await call('GET'));
    assert.equal(body.ok, true);
    assert.deepEqual(body.models, {});
    assert.equal(body.thresholdMs, 1_500);
    assert.equal(body.samples, 0);
  });

  test('GET → 有样本时按 provider/model 分栏返回', async () => {
    const { call, store } = harness();
    store.record({ provider: 'deepseek', model: 'chat', purpose: 'chat', ms: 900 }, 1);
    const body = objOf(await call('GET')) as { models: Record<string, { last: number; aboveThreshold: boolean }> };
    assert.equal(body.models['deepseek/chat']?.last, 900);
    assert.equal(body.models['deepseek/chat']?.aboveThreshold, false);
  });
});
