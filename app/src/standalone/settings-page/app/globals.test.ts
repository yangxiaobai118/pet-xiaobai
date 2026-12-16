/**
 * `app/globals.ts` 的单测：四组卡片的数量与关键交互（外观 chip、语音过滤、记忆实现切换、
 * 动作频率自动补足）、路径清单、以及「用内置默认覆盖用户配置」的两条路径。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_BOOT, FakeNode, installFakeDom } from './testing/fake-dom.ts';

const dom = installFakeDom({
  boot: {
    ...DEFAULT_BOOT,
    appearances: ['classic', 'macos', 'glass', 'ios'],
    appearanceLabels: { classic: '经典', macos: 'macOS 设置', glass: '液态玻璃', ios: 'iOS 列表' },
    appearanceHints: { classic: '现在这套', macos: '系统设置风', glass: '玻璃风', ios: 'iOS 列表风' },
  },
});
const core = await import('./core.ts');
const registry = await import('./registry.ts');
const pets = await import('./pets.ts');
const globals = await import('./globals.ts');

/** 装一份草稿（含默认全局字段）。 */
function seed(main: Record<string, unknown> = {}): void {
  pets.initDrafts({ main: { pets: [{ id: 'main' }], ...main } } as unknown as Parameters<typeof pets.initDrafts>[0]);
}

/** 让 fetch 返回给定实体并记录请求。 */
function respond(calls: { url: string; method: string }[], body: unknown, status = 200): void {
  (globalThis as unknown as Record<string, unknown>).fetch = async (url: string, init: { method?: string }) => {
    calls.push({ url, method: init?.method ?? 'GET' });
    return { ok: status >= 200 && status < 300, status, json: async () => body, blob: async () => ({ size: 1 }) };
  };
}

const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

test('四组卡片：数量与顺序（宠物 2 / 设置 6 / 模型 2 / 记忆 1）', () => {
  seed();
  assert.equal(globals.petAreaCards().length, 2);
  assert.equal(globals.settingsAreaCards().length, 6);
  assert.equal(globals.modelAreaCards().length, 2);
  assert.equal(globals.memoryAreaCards().length, 1);
});

test('appearanceCard：四颗 chip、当前项高亮、点一下即时预览 + 置脏', () => {
  seed({ appearance: 'glass' });
  const badge = new FakeNode('span');
  badge.hidden = true;
  dom.byId.set('dirty', badge);
  const card = globals.appearanceCard() as unknown as FakeNode;
  const chips = (card.children[1].children[0] as FakeNode).children as FakeNode[];
  assert.equal(chips.length, 4);
  assert.deepEqual(
    chips.map((chip) => chip.attributes['aria-pressed']),
    ['false', 'false', 'true', 'false'],
  );
  assert.equal(chips[2]?.textContent, '液态玻璃');
  // 配色模式：三颗 chip，默认浅色；点「深色」即时预览 + 置脏
  const schemeChips = (((card.children[1] as FakeNode).children[1] as FakeNode).children[1] as FakeNode)
    .children as FakeNode[];
  assert.deepEqual(
    schemeChips.map((chip) => chip.textContent),
    ['浅色', '深色', '跟随系统'],
  );
  assert.deepEqual(
    schemeChips.map((chip) => chip.attributes['aria-pressed']),
    ['true', 'false', 'false'],
  );
  schemeChips[1]?.fire('click');
  assert.equal(core.state.globals?.scheme, 'dark');
  assert.equal(dom.root.attributes['data-scheme'], 'dark');

  // 点「iOS 列表」
  chips[3]?.fire('click');
  assert.equal(core.state.globals?.appearance, 'ios');
  assert.equal(dom.root.attributes['data-appearance'], 'ios');
  assert.equal(badge.hidden, false, '改过就要显示未保存');
});

test('globalFlagsCard：十个开关，点一下改草稿', () => {
  seed();
  const card = globals.globalFlagsCard() as unknown as FakeNode;
  const rows = (card.children[1] as FakeNode).children as FakeNode[];
  assert.equal(rows.length, 10);
  const notifyRow = rows[0] as FakeNode;
  assert.match(notifyRow.textContent, /系统通知/);
  const box = notifyRow.children[0] as FakeNode;
  box.checked = false;
  box.fire('change');
  assert.equal(core.state.globals?.notificationsEnabled, false);
});

test('voiceCard：DSH 专属识别实现不列；配置里存着它时显示为「未选择」', () => {
  seed({ speechProvider: 'dsh' });
  core.state.speechProviders = [
    { id: 'dsh', name: 'DSH 语音插件' },
    { id: 'whisper-local', name: '本地识别' },
  ];
  core.state.voiceOptions = [];
  const card = globals.voiceCard() as unknown as FakeNode;
  const text = card.textContent;
  assert.equal(text.includes('DSH 语音插件'), false, '不可用的实现不该出现在选项里');

  // 记忆实现：切到 PowerContext 才显示那两块参数
  seed({ memory: { provider: '', powercontext: { endpoint: 'http://x', token: 't', optimizeQuery: false } } });
  const memoryCard = globals.memoryCard() as unknown as FakeNode;
  const memoryBody = memoryCard.children[1] as FakeNode;
  const details = memoryBody.children[1] as FakeNode;
  const optimize = memoryBody.children[2] as FakeNode;
  assert.equal(details.hidden, true, '默认（非 PowerContext）不显示地址');
  assert.equal(optimize.hidden, true);
});

test('motionCard：三项权重之和不超过 100，随机动作自动补足', () => {
  seed({ animationWeights: { idle: 10, turn: 10, move: 10 } });
  const actionInput = new FakeNode('input');
  actionInput.value = '70';
  dom.byId.set('g-motion-action', actionInput);
  const card = globals.motionCard() as unknown as FakeNode;
  const grid = (card.children[1] as FakeNode).children[0] as FakeNode;
  assert.equal(grid.children.length, 4);
  const idleStepper = (grid.children[0] as FakeNode).children[1] as FakeNode;
  const idleInput = idleStepper.children[1] as FakeNode;
  idleInput.value = '90';
  idleInput.fire('input');
  const weights = core.state.globals!.animationWeights;
  assert.equal(weights.idle, 80, '被其余两项的余量夹住（100 - 10 - 10）');
  assert.equal(actionInput.value, '0');
});

test('pathRows：读不到落盘位置时给一条空态，有则逐行列出', () => {
  seed();
  core.state.meta = null;
  const empty = globals.pathRows();
  assert.equal(empty.length, 1);
  assert.match((empty[0] as unknown as FakeNode).textContent, /读不到落盘位置信息/);

  core.state.meta = {
    user: 'E:/verify/data/main-config.jsonc',
    default: 'E:/verify/assets/config.jsonc',
    storage: [
      { path: 'E:/verify/data/pet/weather', exists: true },
      { path: 'E:/verify/data/pet/none', exists: false },
    ],
  };
  const rows = globals.pathRows();
  assert.equal(rows.length, 4, '两个路径 + 两条存储');
  assert.match((rows[2] as unknown as FakeNode).textContent, /已存在/);
  assert.match((rows[3] as unknown as FakeNode).textContent, /未生成/);
});

test('syncFromDefault：确认后 POST /config 并重建草稿；取消则不发请求', async () => {
  const calls: { url: string; method: string }[] = [];
  const status = new FakeNode('p');
  dom.byId.set('pet-status', status);
  const badge = new FakeNode('span');
  badge.hidden = false;
  dom.byId.set('dirty', badge);
  registry.resetPanels();
  seed();

  respond(calls, { main: { pets: [{ id: 'main', name: '默认' }] } });
  const pending = globals.syncFromDefault();
  await tick();
  const mask = dom.body.children[dom.body.children.length - 1] as FakeNode;
  const actions = (mask.children[0] as FakeNode).children[2] as FakeNode;
  actions.children[1]?.fire('click');
  await pending;
  assert.deepEqual(
    calls.map((one) => one.method + ' ' + one.url),
    ['POST /pet-xiaobai/config'],
  );
  assert.equal(core.state.pets.main?.[0]?.name, '默认');
  assert.equal(badge.hidden, true);
  assert.equal(status.textContent, '已用内置默认覆盖用户配置。');

  // 取消：不发请求
  calls.length = 0;
  const pending2 = globals.syncFromDefault();
  await tick();
  const mask2 = dom.body.children[dom.body.children.length - 1] as FakeNode;
  const actions2 = (mask2.children[0] as FakeNode).children[2] as FakeNode;
  actions2.children[0]?.fire('click');
  await pending2;
  assert.equal(calls.length, 0);
});

test('environmentCard：检测会带上 fresh=1&ip=1 并把城市填回输入框', async () => {
  const calls: { url: string; method: string }[] = [];
  seed({ environmentCity: '' });
  respond(calls, { city: '扬州' });
  const card = globals.environmentCard() as unknown as FakeNode;
  const field = (card.children[1] as FakeNode).children[0] as FakeNode;
  const row = field.children[1] as FakeNode;
  const detect = row.children[1] as FakeNode;
  detect.fire('click');
  await tick();
  await tick();
  assert.equal(calls[0]?.url, '/pet-xiaobai/environment?fresh=1&ip=1');
  assert.equal(calls[0]?.method, 'POST');
  assert.equal(core.state.globals?.environmentCity, '扬州');
  assert.equal((row.children[0] as FakeNode).value, '扬州');
});

test('导入设置：合法 JSON 应用到草稿 + 预览外观配色 + 置脏；非法文件报错不改草稿', () => {
  seed();
  const status = new FakeNode('p');
  dom.byId.set('settings-status', status);
  const payload = JSON.stringify({
    format: 'pet-xiaobai-settings',
    version: 1,
    settings: {
      appearance: 'ios',
      scheme: 'dark',
      chatMemoryRounds: 5,
      physics: { gravity: 0.5 },
    },
  });
  assert.equal(globals.importSettingsFromText(payload), true);
  assert.equal(core.state.globals?.appearance, 'ios');
  assert.equal(core.state.globals?.scheme, 'dark');
  assert.equal(core.state.globals?.chatMemoryRounds, 5);
  assert.equal(dom.root.attributes['data-appearance'], 'ios');
  assert.equal(dom.root.attributes['data-scheme'], 'dark');
  assert.match(status.textContent, /已导入界面设置/);

  const before = JSON.stringify(core.state.globals);
  assert.equal(globals.importSettingsFromText('{broken'), false);
  assert.equal(JSON.stringify(core.state.globals), before, '失败不改草稿');
  assert.equal(status.dataset.error, 'true');
});

test('高级卡：有导出设置 / 导入设置入口', () => {
  seed();
  const card = globals.advancedCard() as unknown as FakeNode;
  const body = card.children[1] as FakeNode;
  const transfer = body.children[2] as FakeNode;
  const labels = transfer.children.map((node) => node.textContent);
  assert.ok(labels.includes('导出设置'), labels.join(' / '));
  assert.ok(labels.includes('导入设置'), labels.join(' / '));
});
