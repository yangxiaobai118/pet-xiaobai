/**
 * 首字延迟聚合器（`LlmLatencyStore`）的契约测试：分栏、滑窗、分位数、门禁判定与空状态。
 *
 * 只钉聚合数学与「样本从哪来」无关的部分；采样点由生成侧的用例覆盖（见 ./llm-first-token.test.ts）。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { FIRST_TOKEN_THRESHOLD_MS, LATENCY_SAMPLE_WINDOW, LlmLatencyStore } from './llm-latency.ts';

describe('LlmLatencyStore —— 聚合数学', () => {
  test('单条样本：读数就是它自己，且不超阈值', () => {
    const store = new LlmLatencyStore();
    const reading = store.record({ provider: 'p', model: 'm', purpose: 'chat', ms: 800 }, 1000);
    assert.deepEqual(reading, {
      last: 800,
      average: 800,
      min: 800,
      max: 800,
      p95: 800,
      samples: 1,
      updatedAt: 1000,
      aboveThreshold: false,
    });
    assert.equal(store.thresholdMs, FIRST_TOKEN_THRESHOLD_MS);
  });

  test('均值取整、极值真实、超阈值标记（门禁看最慢那次）', () => {
    const store = new LlmLatencyStore();
    store.record({ provider: 'p', model: 'm', purpose: 'chat', ms: 1000 }, 1);
    store.record({ provider: 'p', model: 'm', purpose: 'chat', ms: 2000 }, 2);
    const reading = store.record({ provider: 'p', model: 'm', purpose: 'chat', ms: 1501 }, 3);
    assert.equal(reading.average, 1500, '(1000+2000+1501)/3 = 1500.33 → 取整 1500');
    assert.equal(reading.min, 1000);
    assert.equal(reading.max, 2000);
    assert.equal(reading.last, 1501);
    assert.equal(reading.samples, 3);
    assert.equal(reading.aboveThreshold, true, 'max 2000 > 1500 阈值');
  });

  test('p95：样本少时等于最大值', () => {
    const store = new LlmLatencyStore();
    for (const ms of [100, 200, 300]) store.record({ provider: 'p', model: 'm', purpose: 'chat', ms }, 1);
    assert.equal(store.snapshot().models['p/m']?.p95, 300);
  });

  test('滑窗只留最近 N 个：旧样本被裁掉', () => {
    const store = new LlmLatencyStore();
    store.record({ provider: 'p', model: 'm', purpose: 'chat', ms: 99_999 }, 0);
    for (let i = 0; i < LATENCY_SAMPLE_WINDOW; i += 1) {
      store.record({ provider: 'p', model: 'm', purpose: 'chat', ms: 100 }, i + 1);
    }
    const reading = store.snapshot().models['p/m'];
    assert.ok(reading);
    assert.equal(reading.samples, LATENCY_SAMPLE_WINDOW, '窗口长度被钉住');
    assert.equal(reading.max, 100, '那条 99999ms 的旧样本必须已被挤出窗口');
    assert.equal(reading.aboveThreshold, false);
  });

  test('按 provider/model 分栏，性质（chat/whisper）合并统计', () => {
    const store = new LlmLatencyStore();
    store.record({ provider: 'p', model: 'a', purpose: 'chat', ms: 800 }, 1);
    store.record({ provider: 'p', model: 'b', purpose: 'chat', ms: 2000 }, 2);
    store.record({ provider: 'p', model: 'a', purpose: 'whisper', ms: 1200 }, 3);
    const snapshot = store.snapshot();
    assert.deepEqual(Object.keys(snapshot.models).sort(), ['p/a', 'p/b']);
    assert.equal(snapshot.models['p/a']?.samples, 2, 'chat 与 whisper 合并');
    assert.equal(snapshot.models['p/a']?.average, 1000);
    assert.equal(snapshot.models['p/b']?.aboveThreshold, true);
    assert.equal(snapshot.samples, 3);
    assert.equal(snapshot.updatedAt, 3);
  });
});

describe('LlmLatencyStore —— 空状态与清理', () => {
  test('没有样本：models 为空、阈值仍可读', () => {
    assert.deepEqual(new LlmLatencyStore().snapshot(), {
      models: {},
      thresholdMs: 1_500,
      samples: 0,
      updatedAt: 0,
    });
  });

  test('阈值可注入（门禁口径可调，默认仍是 M2 的 1.5s）', () => {
    const store = new LlmLatencyStore(5_000);
    assert.equal(store.record({ provider: 'p', model: 'm', purpose: 'chat', ms: 2_000 }, 1).aboveThreshold, false);
    assert.equal(store.snapshot().thresholdMs, 5_000);
  });

  test('clear 回到空状态', () => {
    const store = new LlmLatencyStore();
    store.record({ provider: 'p', model: 'm', purpose: 'chat', ms: 10 }, 1);
    store.clear();
    assert.equal(store.snapshot().samples, 0);
  });
});
