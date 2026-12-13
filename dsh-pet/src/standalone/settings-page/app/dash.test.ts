/**
 * `app/dash.ts` 的单测：中文文案、快照取值、语音标签，以及首页六张卡的内容。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_BOOT, FakeNode, installFakeDom } from './testing/fake-dom.ts';

const dom = installFakeDom({
  boot: { ...DEFAULT_BOOT, hiddenSpeechIds: ['dsh'] },
});
const core = await import('./core.ts');
const registry = await import('./registry.ts');
const overviewModule = await import('./overview.ts');
const pets = await import('./pets.ts');
const dash = await import('./dash.ts');

/** 登记首页宿主。 */
function host(): FakeNode {
  const node = new FakeNode('div');
  dom.byId.set('dash-cards', node);
  return node;
}

/** 装一份只读数据（直接写模块状态，避免每次都打 17 个端点）。 */
function setOverview(patch: Record<string, unknown>): void {
  const current = overviewModule.overview;
  overviewModule.setOverviewData({
    runs: null,
    approvals: null,
    stats: null,
    memoryOverview: null,
    ai: null,
    voices: null,
    hear: null,
    memoryProviders: null,
    balanceProviders: null,
    channels: null,
    sessions: null,
    outbox: null,
    todos: null,
    notes: null,
    snapshot: null,
    latency: null,
    mcp: null,
    ...(current ?? {}),
    ...patch,
  } as Parameters<typeof overviewModule.setOverviewData>[0]);
}

test('runStatusLabel / WORK_STATE_LABELS：五档 + 兜底', () => {
  assert.equal(dash.runStatusLabel('running'), '运行中');
  assert.equal(dash.runStatusLabel('waiting-approval'), '等你确认');
  assert.equal(dash.runStatusLabel('done'), '已完成');
  assert.equal(dash.runStatusLabel('failed'), '失败');
  assert.equal(dash.runStatusLabel('aborted'), '已取消');
  assert.equal(dash.runStatusLabel('weird'), 'weird');
  assert.equal(dash.runStatusLabel(undefined), '—');
  assert.deepEqual(Object.keys(dash.WORK_STATE_LABELS), [
    'thinking',
    'working',
    'result',
    'waiting',
    'success',
    'error',
  ]);
});

test('dashPet：优先当前选中，没选中就用第一条', () => {
  pets.initDrafts({
    main: {
      pets: [
        { id: 'a', name: '甲' },
        { id: 'b', name: '乙' },
      ],
    },
  } as unknown as Parameters<typeof pets.initDrafts>[0]);
  core.state.entry = 'main';
  core.state.petIndex = 1;
  assert.equal(dash.dashPet()?.name, '乙');
  core.state.petIndex = 9;
  assert.equal(dash.dashPet()?.name, '甲', '越界时回退到第一条');
});

test('dashSnapshotBits：取当前那 pet 的最近一句，脏数据回空串', () => {
  setOverview({
    snapshot: {
      sections: { workStatus: { data: { state: 'working', task: '写代码' } } },
      pets: { main: { say: { data: { text: '喵' } } } },
    },
  });
  pets.initDrafts({ main: { pets: [{ id: 'main' }] } } as unknown as Parameters<typeof pets.initDrafts>[0]);
  core.state.entry = 'main';
  core.state.petIndex = 0;
  assert.deepEqual(dash.dashSnapshotBits(), { work: { state: 'working', task: '写代码' }, said: '喵' });

  setOverview({ snapshot: { pets: { main: { say: { data: { text: 42 } } } } } });
  assert.deepEqual(dash.dashSnapshotBits(), { work: null, said: '' });
});

test('voiceLabelNow / speechLabelNow：从已加载目录取显示名，DSH 专属实现不列', () => {
  core.state.globals = {
    ...core.state.globals!,
    voiceName: 'azure/x',
    speechProvider: 'dsh',
  } as typeof core.state.globals;
  core.state.voiceOptions = [{ id: 'azure/x', name: '晓晓', tag: '女声 · 温柔' }];
  assert.equal(dash.voiceLabelNow(), '晓晓 · 女声 · 温柔');
  assert.equal(dash.speechLabelNow(), '', 'DSH 专属实现要藏起来');

  core.state.globals = { ...core.state.globals!, speechProvider: 'whisper-local' } as typeof core.state.globals;
  core.state.voiceOptions = null;
  setOverview({ hear: { providers: [{ id: 'whisper-local', name: '本地识别' }] } });
  assert.equal(dash.speechLabelNow(), '本地识别');
  assert.equal(dash.voiceLabelNow(), 'azure/x', '目录没加载时回原 id');
});

test('renderDash：六张卡 + 主卡的文案（有宠物 / 没宠物 / 没数据）', () => {
  const target = host();
  registry.resetPanels();
  registry.registerPanels({ selectTab: () => undefined });
  pets.initDrafts({
    main: { pets: [{ id: 'main', name: '小白', display: 'desktop', size: 462 }] },
  } as unknown as Parameters<typeof pets.initDrafts>[0]);
  core.state.entry = 'main';
  core.state.petIndex = 0;
  core.state.globals = { ...core.state.globals!, voiceEnabled: true } as typeof core.state.globals;

  setOverview({
    runs: { runs: [{ status: 'done', model: 'echo', startedAt: Date.now() - 90_000 }] },
    approvals: { approvals: [{ id: 'a1' }, { id: 'a2' }] },
    ai: { model: 'echo-1', service: 'local', hasKey: true, services: [{ id: 'local', name: '本地服务' }] },
    stats: { says: 12, anims: 3, workStatus: { working: 2 } },
    todos: { todos: [{ done: false }, { done: true }] },
    notes: { notes: [{ id: 'n1' }] },
    snapshot: {
      sections: { workStatus: { data: { state: 'working', task: '写代码' } } },
      pets: { main: { say: { data: { text: '喵' } } } },
    },
  });

  dash.renderDash();
  assert.equal(target.children.length, 2, '主卡 + 统计网格');
  const hero = target.children[0] as FakeNode;
  assert.equal(hero.className, 'card heroCard');
  assert.match(hero.textContent, /小白/);
  assert.match(hero.textContent, /仅桌面小窗 · 画框 462px/);
  assert.match(hero.textContent, /最近说：喵/);

  const grid = target.children[1] as FakeNode;
  assert.equal(grid.className, 'statGrid');
  assert.equal(grid.children.length, 6);
  const [agent, work, model, stats, rhythm, voice] = grid.children as FakeNode[];
  assert.equal(agent?.children[1]?.textContent, '已完成');
  assert.match(agent?.children[2]?.textContent ?? '', /已跑 .* · 待确认 2/);
  assert.equal(work?.children[1]?.textContent, '干活中');
  assert.equal(work?.children[2]?.textContent, '写代码');
  assert.equal(model?.children[1]?.textContent, 'echo-1');
  assert.match(model?.children[2]?.textContent ?? '', /本地服务 · 密钥已保存/);
  assert.match(stats?.children[1]?.textContent ?? '', /12 句话 · 3 次动作/);
  assert.match(stats?.children[2]?.textContent ?? '', /状态分布：干活中 2/);
  assert.match(rhythm?.children[2]?.textContent ?? '', /待办 1 条未完成 · 笔记 1 篇/);
  assert.match(voice?.children[2]?.textContent ?? '', /手动播报已开 · 识别：未启用/);
});

test('renderDash：没有宠物、没有 run、没有快照时写「还没有」而不是编数字', () => {
  host();
  registry.resetPanels();
  pets.initDrafts({ main: { pets: [] } } as unknown as Parameters<typeof pets.initDrafts>[0]);
  core.state.entry = 'main';
  core.state.petIndex = 0;
  setOverview({ runs: null, approvals: null, ai: null, stats: null, todos: null, notes: null, snapshot: null });
  dash.renderDash();
  const target = dom.byId.get('dash-cards') as FakeNode;
  const hero = target.children[0] as FakeNode;
  assert.match(hero.textContent, /还没有宠物/);
  assert.match(hero.textContent, /先去「宠物」分区建一只/);
  assert.match(hero.textContent, /最近还没有说过话/);
  const grid = target.children[1] as FakeNode;
  assert.equal((grid.children[0] as FakeNode).children[1]?.textContent, '空闲');
  assert.match((grid.children[0] as FakeNode).children[2]?.textContent ?? '', /还没有跑过任何一轮/);
  assert.match((grid.children[3] as FakeNode).children[2]?.textContent ?? '', /还没有状态样本/);
  assert.match((grid.children[4] as FakeNode).children[2]?.textContent ?? '', /待办 0 条未完成 · 笔记 0 篇/);
});

test('renderDash：没有只读数据时不画（等数据到齐再画）', () => {
  const target = host();
  overviewModule.setOverviewData(null);
  dash.renderDash();
  assert.equal(target.children.length, 0);
});
