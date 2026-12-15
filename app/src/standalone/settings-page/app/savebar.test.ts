/**
 * 设置页 P0 吸底保存条：两份草稿分开脏（/config 与 /standalone-ai/settings）；
 * 模型 / 宠物 / 设置三个表单分区始终显示，其他分区只在有脏数据时出现。
 *
 * 用共享假 DOM（只装保存条 + 脏徽标四个节点），不触网。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FakeNode, installFakeDom } from './testing/fake-dom.ts';

const dom = installFakeDom();
const core = await import('./core.ts');

/** 装一套保存条节点（+ 脏徽标）。 */
function installBar(): { bar: FakeNode; config: FakeNode; model: FakeNode; badge: FakeNode; hint: FakeNode } {
  const bar = new FakeNode('div');
  bar.id = 'save-bar';
  bar.hidden = true;
  const config = new FakeNode('button');
  config.id = 'save-bar-config';
  config.hidden = true;
  const model = new FakeNode('button');
  model.id = 'save-bar-model';
  model.hidden = true;
  const badge = new FakeNode('span');
  badge.id = 'dirty';
  badge.hidden = true;
  const hint = new FakeNode('p');
  hint.id = 'save-bar-hint';
  dom.byId.set('save-bar', bar);
  dom.byId.set('save-bar-hint', hint);
  dom.byId.set('save-bar-config', config);
  dom.byId.set('save-bar-model', model);
  dom.byId.set('dirty', badge);
  return { bar, config, model, badge, hint };
}

/** 清掉两份草稿的脏标记（每个用例自己起跑）。 */
function reset(): void {
  core.markDirty(false, 'config');
  core.markDirty(false, 'model');
  core.state.activeTab = 'dash';
  core.syncSaveBar();
}

test('config 草稿脏：保存条出现、只显示 config 按钮；文案随分区切换', () => {
  const { bar, config, model, badge } = installBar();
  reset();
  core.markDirty(true, 'config');
  assert.equal(bar.hidden, false);
  assert.equal(config.hidden, false);
  assert.equal(model.hidden, true);
  assert.equal(config.textContent, '保存设置');
  assert.equal(badge.hidden, false);
  assert.equal(core.state.dirty, true);

  core.state.activeTab = 'pets';
  core.syncSaveBar();
  assert.equal(config.textContent, '保存宠物配置');
  core.state.activeTab = 'settings';
  core.syncSaveBar();
  assert.equal(config.textContent, '保存设置');
});

test('model 草稿脏：只显示模型按钮；存 config 不清 model 的脏', () => {
  const { bar, config, model, badge } = installBar();
  reset();
  core.markDirty(true, 'model');
  assert.equal(bar.hidden, false);
  assert.equal(config.hidden, true);
  assert.equal(model.hidden, false);
  assert.equal(core.state.modelDirty, true);

  core.markDirty(true, 'config');
  core.markDirty(false, 'config');
  assert.equal(core.state.modelDirty, true);
  assert.equal(core.state.dirty, true);
  assert.equal(bar.hidden, false);
  assert.equal(model.hidden, false);
  assert.equal(config.hidden, true);
  assert.equal(badge.hidden, false);

  core.markDirty(false, 'model');
  assert.equal(core.state.dirty, false);
  assert.equal(bar.hidden, true);
  assert.equal(badge.hidden, true);
});

test('两份都脏：两条保存按钮同时出现（同一时刻最多两个）', () => {
  const { bar, config, model } = installBar();
  reset();
  core.markDirty(true, 'config');
  core.markDirty(true, 'model');
  assert.equal(bar.hidden, false);
  assert.equal(config.hidden, false);
  assert.equal(model.hidden, false);
});

test('模型 / 宠物 / 设置分区：没有改动也显示保存条，按钮置灰；其他分区不显示', () => {
  const { bar, config, model, hint } = installBar();
  reset();
  core.state.activeTab = 'model';
  core.syncSaveBar();
  assert.equal(bar.hidden, false);
  assert.equal(model.hidden, false);
  assert.equal(model.disabled, true, '没有改动时模型保存按钮应置灰');
  assert.equal(config.hidden, true);
  assert.equal(hint.textContent, '所有改动已保存');

  core.state.activeTab = 'settings';
  core.syncSaveBar();
  assert.equal(bar.hidden, false);
  assert.equal(config.hidden, false);
  assert.equal(config.disabled, true);
  assert.equal(model.hidden, true);

  core.markDirty(true, 'config');
  assert.equal(hint.textContent, '有未保存的改动');
  assert.equal(config.disabled, false);

  core.markDirty(false, 'config');
  core.state.activeTab = 'dash';
  core.syncSaveBar();
  assert.equal(bar.hidden, true, '无脏数据的首页不显示保存条');
});
