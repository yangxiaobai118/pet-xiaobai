/**
 * 进程内计数埋点（P1）的契约测试：计数口径、清空不算、六档白名单、perPet 上限，
 * 以及接上 PollStateStore 之后真的按写入记账、不传观察者时行为不变。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { createHostStats, MAX_STATS_PETS } from './stats.ts';
import { PollStateStore } from './state.ts';

describe('createHostStats —— 初始形态', () => {
  test('since 是创建时刻，三类计数全 0，workStatus 六档齐全', () => {
    const before = Date.now();
    const snapshot = createHostStats().snapshot();
    assert.ok(snapshot.since >= before, 'since 应是计数器创建时刻');
    assert.ok(snapshot.since <= Date.now());
    assert.equal(snapshot.says, 0);
    assert.equal(snapshot.anims, 0);
    assert.deepEqual(snapshot.workStatus, {
      thinking: 0,
      working: 0,
      result: 0,
      waiting: 0,
      success: 0,
      error: 0,
    });
    assert.deepEqual(snapshot.perPet, {});
  });
});

describe('createHostStats —— say 口径', () => {
  test('非空文本算一句，按宠物分开累加', () => {
    const stats = createHostStats();
    stats.observePetWrite('main', 'say', { text: '该喝水了' });
    stats.observePetWrite('main', 'say', { text: '在呢' });
    stats.observePetWrite('pet-2', 'say', { text: '到' });
    const snapshot = stats.snapshot();
    assert.equal(snapshot.says, 3);
    assert.deepEqual(snapshot.perPet, {
      main: { says: 2, anims: 0 },
      'pet-2': { says: 1, anims: 0 },
    });
  });

  test('清空与空文本不算（{ clear: true } / text:"" / 非字符串 / null）', () => {
    const stats = createHostStats();
    stats.observePetWrite('main', 'say', { clear: true });
    stats.observePetWrite('main', 'say', { text: '' });
    stats.observePetWrite('main', 'say', { text: 42 });
    stats.observePetWrite('main', 'say', null);
    stats.observePetWrite('main', 'say', '裸字符串');
    assert.equal(stats.snapshot().says, 0);
    assert.deepEqual(stats.snapshot().perPet, {}, '没说过话的宠物不该出现在 perPet 里');
  });

  test('其它叶子不算说话也不算动作', () => {
    const stats = createHostStats();
    stats.observePetWrite('main', 'position', { x: 0.5, y: 0.5, mode: 'line' });
    stats.observePetWrite('main', 'throw', { angle: 45, power: 1 });
    stats.observePetWrite('main', 'lock', { lockId: 'a' });
    stats.observePetWrite('main', 'sleep', { sleeping: true });
    assert.deepEqual(stats.snapshot().perPet, {});
  });
});

describe('createHostStats —— anim 口径', () => {
  test('不管载荷形状都记一次', () => {
    const stats = createHostStats();
    stats.observePetWrite('main', 'anim', { name: 'idle' });
    stats.observePetWrite('main', 'anim', 'fidget');
    stats.observePetWrite('main', 'anim', null);
    const snapshot = stats.snapshot();
    assert.equal(snapshot.anims, 3);
    assert.deepEqual(snapshot.perPet.main, { says: 0, anims: 3 });
  });
});

describe('createHostStats —— workStatus 口径', () => {
  test('六档各自累加，同一档连写按次数累加（不去抖）', () => {
    const stats = createHostStats();
    stats.observeSectionWrite('workStatus', { state: 'thinking' });
    stats.observeSectionWrite('workStatus', { state: 'thinking' });
    stats.observeSectionWrite('workStatus', { state: 'working' });
    stats.observeSectionWrite('workStatus', { state: 'result' });
    stats.observeSectionWrite('workStatus', { state: 'waiting' });
    stats.observeSectionWrite('workStatus', { state: 'success' });
    stats.observeSectionWrite('workStatus', { state: 'error' });
    assert.deepEqual(stats.snapshot().workStatus, {
      thinking: 2,
      working: 1,
      result: 1,
      waiting: 1,
      success: 1,
      error: 1,
    });
  });

  test('六档之外不记：null / 缺字段 / 未知档 / 非对象载荷', () => {
    const stats = createHostStats();
    stats.observeSectionWrite('workStatus', { state: null }); // 回合结束回空闲
    stats.observeSectionWrite('workStatus', { task: '没有 state' });
    stats.observeSectionWrite('workStatus', { state: 'idle' });
    stats.observeSectionWrite('workStatus', { state: 3 }); // 档位是数组索引也不行，只认字符串档名
    stats.observeSectionWrite('workStatus', null);
    const snapshot = stats.snapshot();
    for (const [state, count] of Object.entries(snapshot.workStatus)) {
      assert.equal(count, 0, `${state} 不该被记`);
    }
  });

  test('别的全局段不记（只有 workStatus 一档）', () => {
    const stats = createHostStats();
    stats.observeSectionWrite('balance', { state: 'success' });
    stats.observeSectionWrite('notify', { state: 'working' });
    assert.deepEqual(stats.snapshot().workStatus, {
      thinking: 0,
      working: 0,
      result: 0,
      waiting: 0,
      success: 0,
      error: 0,
    });
  });
});

describe('createHostStats —— perPet 上限与快照', () => {
  test(`最多保留 ${MAX_STATS_PETS} 只：超了丢最早建立的，全局计数照涨`, () => {
    const stats = createHostStats();
    const total = MAX_STATS_PETS + 5;
    for (let i = 0; i < total; i++) stats.observePetWrite('pet-' + i, 'say', { text: '在' });
    const snapshot = stats.snapshot();
    const ids = Object.keys(snapshot.perPet);
    assert.equal(ids.length, MAX_STATS_PETS);
    assert.equal(ids[0], 'pet-5', '最早的 5 只应被丢掉');
    assert.equal(ids[ids.length - 1], 'pet-' + (total - 1));
    assert.equal(snapshot.says, total, 'perPet 有上限，全局计数不该被截断');
  });

  test('快照是副本：改返回值不影响内部计数', () => {
    const stats = createHostStats();
    stats.observePetWrite('main', 'say', { text: '在' });
    stats.observeSectionWrite('workStatus', { state: 'working' });
    const snapshot = stats.snapshot();
    snapshot.says = 99;
    snapshot.workStatus.working = 99;
    snapshot.perPet.main = { says: 99, anims: 99 };
    const next = stats.snapshot();
    assert.equal(next.says, 1);
    assert.equal(next.workStatus.working, 1);
    assert.deepEqual(next.perPet.main, { says: 1, anims: 0 });
  });
});

describe('PollStateStore ↔ 计数埋点', () => {
  test('接上观察者后，状态写入按同一口径记账', () => {
    const stats = createHostStats();
    const state = new PollStateStore(stats);
    state.writePet('main', 'say', { text: '该喝水了' });
    state.writePet('main', 'say', { clear: true });
    state.writePet('main', 'say', { text: '' });
    state.writePet('main', 'anim', { name: 'idle' });
    state.writePet('main', 'position', { x: 0.1, y: 0.2, mode: 'line' });
    state.writeSection('workStatus', { state: 'thinking' });
    state.writeSection('workStatus', { state: 'thinking' });
    state.writeSection('workStatus', { state: null });
    state.writeSection('balance', { ok: true });
    const snapshot = stats.snapshot();
    assert.equal(snapshot.says, 1);
    assert.equal(snapshot.anims, 1);
    assert.equal(snapshot.workStatus.thinking, 2);
    assert.deepEqual(snapshot.perPet, { main: { says: 1, anims: 1 } });
  });

  test('不传观察者时状态写入照旧：counter 推进、data 原样', () => {
    const state = new PollStateStore();
    state.writeSection('workStatus', { state: 'working' });
    state.writePet('main', 'say', { text: '在呢' });
    const snapshot = state.read();
    assert.ok(snapshot.sections.workStatus.counter > 0);
    assert.deepEqual(snapshot.sections.workStatus.data, { state: 'working' });
    assert.ok(snapshot.pets.main.say.counter > 0);
    assert.deepEqual(snapshot.pets.main.say.data, { text: '在呢' });
  });
});
