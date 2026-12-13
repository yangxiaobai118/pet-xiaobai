/**
 * 帧率聚合器的契约测试：分栏、滑动窗口、均值/极值、空状态。
 *
 * 只钉聚合数学与内存上限——「样本从哪来」是渲染端与路由的事，本文件不打桩网络、
 * 不碰 IPC，直接喂数字。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { FPS_SAMPLE_WINDOW, FpsStore } from './fps.ts';

describe('FpsStore —— 聚合数学', () => {
  test('单条上报：读数就是它自己', () => {
    const store = new FpsStore();
    const reading = store.report('alpha', 60, 1000);
    assert.deepEqual(reading, { fps: 60, average: 60, min: 60, max: 60, samples: 1, updatedAt: 1000 });
  });

  test('均值保留一位小数，极值取窗口内的真实上下界', () => {
    const store = new FpsStore();
    store.report('alpha', 60, 1000);
    store.report('alpha', 59, 2000);
    store.report('alpha', 58, 3000);
    const reading = store.report('alpha', 61, 4000);
    // (60+59+58+61)/4 = 59.5
    assert.deepEqual(reading, { fps: 61, average: 59.5, min: 58, max: 61, samples: 4, updatedAt: 4000 });
  });

  test('滑窗只留最近 N 个：头部的旧样本被裁掉，均值随之变化', () => {
    const store = new FpsStore();
    // 先塞一个极低值，再用整窗数量的高值把它挤出窗口
    store.report('alpha', 1, 0);
    for (let i = 0; i < FPS_SAMPLE_WINDOW; i += 1) store.report('alpha', 60, (i + 1) * 1000);
    const reading = store.snapshot().pets.alpha;
    assert.ok(reading, '必须有读数');
    assert.equal(reading.samples, FPS_SAMPLE_WINDOW, '窗口长度被钉住');
    assert.equal(reading.min, 60, '那条 1 fps 的旧样本必须已被挤出窗口');
    assert.equal(reading.average, 60, '均值不该再被旧样本拉低');
  });

  test('按宠物分栏：两只宠物各算各的', () => {
    const store = new FpsStore();
    store.report('alpha', 60, 1000);
    store.report('beta', 30, 2000);
    const snapshot = store.snapshot();
    assert.deepEqual(Object.keys(snapshot.pets).sort(), ['alpha', 'beta']);
    assert.equal(snapshot.pets.alpha?.fps, 60);
    assert.equal(snapshot.pets.beta?.fps, 30);
    // 整体均值 = 全部样本平均
    assert.equal(snapshot.average, 45);
    assert.equal(snapshot.samples, 2);
    assert.equal(snapshot.updatedAt, 2000, '取最新一次上报时刻');
  });

  test('空串宠物 id 单独一栏（渲染端没标注时）', () => {
    const store = new FpsStore();
    store.report('', 60, 1000);
    assert.deepEqual(Object.keys(store.snapshot().pets), ['']);
  });
});

describe('FpsStore —— 空状态与清理', () => {
  test('没有样本：pets 为空对象，数值全为 0', () => {
    assert.deepEqual(new FpsStore().snapshot(), { pets: {}, average: 0, samples: 0, updatedAt: 0 });
  });

  test('clear 之后回到空状态（卸载/测试隔离用）', () => {
    const store = new FpsStore();
    store.report('alpha', 60, 1000);
    store.clear();
    assert.deepEqual(store.snapshot(), { pets: {}, average: 0, samples: 0, updatedAt: 0 });
  });
});
