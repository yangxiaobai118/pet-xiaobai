/**
 * `app/pets.ts` 的单测：草稿归一（`pick*`）、提交体拼装（`petsBody`/`physicsBody`）、
 * 两条保存链路（main 条目 `PUT /config` / 其它条目 `POST /pet-config`）与分区编排。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_BOOT, FakeNode, installFakeDom } from './testing/fake-dom.ts';

const dom = installFakeDom({
  boot: { ...DEFAULT_BOOT, weights: { idle: 10, turn: 10, move: 10 } },
});
const core = await import('./core.ts');
const registry = await import('./registry.ts');
const pets = await import('./pets.ts');

/** 让 `callApi` 走假 fetch，并记录每次请求。 */
function respond(
  calls: { url: string; method: string; body?: unknown }[],
  reply: (url: string) => { status?: number; body?: unknown },
): void {
  (globalThis as unknown as Record<string, unknown>).fetch = async (
    url: string,
    init: { method?: string; body?: string },
  ) => {
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: init?.body === undefined ? undefined : JSON.parse(init.body),
    });
    const { status = 200, body = null } = reply(url);
    return { ok: status >= 200 && status < 300, status, json: async () => body, blob: async () => ({ size: 1 }) };
  };
}

const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

test('cloneJson：深拷贝（改动草稿不影响原配置）', () => {
  const source = { main: { pets: [{ id: 'a' }] } };
  const copy = pets.cloneJson(source);
  copy.main.pets?.push({ id: 'b' });
  assert.equal(source.main.pets?.length, 1);
});

test('pickWeights：三项各自独立回落，非法值不写进去', () => {
  assert.deepEqual(pets.pickWeights(null), { idle: 10, turn: 10, move: 10 });
  assert.deepEqual(pets.pickWeights({ idle: 5, turn: 'abc', move: -1 }), { idle: 5, turn: 10, move: 10 });
  assert.deepEqual(pets.pickWeights({ idle: 0, turn: 2, move: 3 }), { idle: 0, turn: 2, move: 3 });
});

test('pickMemory：缺段给空 provider（= 不提交）', () => {
  assert.deepEqual(pets.pickMemory(undefined), {
    provider: '',
    powercontext: { endpoint: '', token: '', optimizeQuery: false },
  });
  assert.deepEqual(
    pets.pickMemory({ provider: 'powercontext', powercontext: { endpoint: 'http://x', optimizeQuery: true } }),
    { provider: 'powercontext', powercontext: { endpoint: 'http://x', token: '', optimizeQuery: true } },
  );
});

test('pickMcp：权限只留形状合法的条目，runner 名单区分「显式清空」与「没读到」', () => {
  assert.deepEqual(pets.pickMcp(null), {
    permissions: {},
    autoApproveReadOnly: false,
    approvalTimeoutSec: 30,
    allowedRunners: null,
  });
  const picked = pets.pickMcp({
    permissions: {
      'builtin:file.write': { risk: 2, allow: true },
      'builtin:file.read': { allow: true },
      'bad:empty': {},
      'bad:shape': [1, 2],
      'bad:type': { risk: 'high' },
    },
    allowedRunners: ['node', '  ', '', 'python'],
    autoApproveReadOnly: true,
    approvalTimeoutSec: 120,
  });
  assert.deepEqual(picked.permissions, {
    'builtin:file.write': { risk: 2, allow: true },
    'builtin:file.read': { allow: true },
  });
  assert.deepEqual(picked.allowedRunners, ['node', 'python']);
  assert.equal(picked.autoApproveReadOnly, true);
  assert.equal(picked.approvalTimeoutSec, 120);
  assert.deepEqual(pets.pickMcp({ allowedRunners: [] }).allowedRunners, []);
});

test('pickGlobals：默认值按各项的真实语义走（默认关的项不能显示成开）', () => {
  const globals = pets.pickGlobals({});
  assert.equal(globals.notificationsEnabled, true);
  assert.equal(globals.notifyWhenFocused, false);
  assert.equal(globals.clickSoundEnabled, true);
  assert.equal(globals.nameTooltipEnabled, true);
  assert.equal(globals.automationSilent, false);
  assert.equal(globals.whisperImageEnabled, false);
  assert.equal(globals.chatImageEnabled, false);
  assert.equal(globals.chatAnimationEnabled, false);
  assert.equal(globals.confineToScreen, false);
  assert.equal(globals.trayEnabled, true);
  assert.equal(globals.appearance, 'classic');
  assert.equal(globals.scheme, 'light');
  assert.equal(globals.voiceEnabled, false);
  assert.equal(globals.voiceName, 'azure/x');
  assert.equal(globals.speechProvider, '');
  assert.equal(globals.balanceProvider, '');
  assert.equal(globals.environmentCity, '');
  assert.equal(globals.voiceVolume, 1);
  assert.equal(globals.voiceWhisperEnabled, true);
  assert.equal(globals.voiceTodoEnabled, true);
  assert.equal(globals.voiceNotifyEnabled, false);
  assert.equal(globals.chatMemoryRounds, 0);
  assert.equal(globals.chatImageLimit, 0);
  assert.equal(globals.notePanelScale, 1);
  assert.deepEqual(globals.animationWeights, { idle: 10, turn: 10, move: 10 });

  const dirty = pets.pickGlobals({ appearance: 'glass', scheme: 'dark', notePanelScale: -3, voiceVolume: 0.4 });
  assert.equal(dirty.appearance, 'glass');
  assert.equal(dirty.scheme, 'dark');
  assert.equal(pets.pickGlobals({ scheme: 'bogus' }).scheme, 'light', '脏配色回退浅色');
  assert.equal(dirty.notePanelScale, 1, '非正数回落 1');
  assert.equal(dirty.voiceVolume, 0.4);
});

test('initDrafts：实例/提示词入草稿、外观落到 <html>、条目丢了回 main', () => {
  const config = {
    main: {
      appearance: 'ios',
      scheme: 'dark',
      pets: [{ id: 'main', name: '小白', display: 'desktop' }],
      whisperPrompt: '碎碎念',
    },
    'weather-pack': { pets: [{ id: 'weather', assetRoot: 'weather-pack' }] },
    broken: { notPets: true },
  } as unknown as Parameters<typeof pets.initDrafts>[0];
  core.state.entry = 'weather-pack';
  pets.initDrafts(config);
  assert.equal(core.state.pets.main?.[0]?.name, '小白');
  assert.equal(core.state.pets['weather-pack']?.[0]?.id, 'weather');
  assert.equal(core.state.prompts.main, '碎碎念');
  assert.equal(dom.root.attributes['data-appearance'], 'ios');
  assert.equal(dom.root.attributes['data-scheme'], 'dark');
  assert.equal(core.state.globals?.appearance, 'ios');
  assert.equal(core.state.pets.broken, undefined, '没有 pets 数组的条目跳过');

  core.state.entry = 'nope';
  pets.initDrafts(config);
  assert.equal(core.state.entry, 'main', '条目不存在时回 main');
  assert.equal(pets.currentPets().length, 1);
  assert.equal(pets.currentPet()?.id, 'main');
});

test('physicsBody：原配置没写过的可选键不提交', () => {
  pets.pickGlobals({ physics: { tiltGravity: 0.2, shakeThrow: 1 } });
  const body = pets.pickGlobals({ physics: { tiltGravity: 0.2 } });
  core.state.globals = body;
  const out = pets.physicsBody();
  assert.equal(out.tiltGravity, 0.2);
  assert.equal('shakeThrow' in out, false, 'source 里没有的键要删掉');
});

test('petsBody：空值语义分三类（不提交 / 照常提交 / 整段提交）', () => {
  pets.initDrafts({
    main: { pets: [{ id: 'main' }] },
  } as unknown as Parameters<typeof pets.initDrafts>[0]);
  const globals = core.state.globals!;
  globals.balanceProvider = '';
  globals.speechProvider = '';
  globals.environmentCity = '';
  globals.memory = { provider: '', powercontext: { endpoint: '', token: '', optimizeQuery: false } };
  globals.mcp = { permissions: {}, autoApproveReadOnly: false, approvalTimeoutSec: 30, allowedRunners: null };
  const body = pets.petsBody();
  assert.equal('speechProvider' in body, false, '识别实现空串 = 没读到，不提交');
  assert.equal(body.balanceProvider, '', '余额服务商空串是有效值');
  assert.equal(body.environmentCity, '', '城市空串是有效值');
  assert.equal(body.scheme, 'light', '配色模式随 /config 提交');
  assert.equal('memory' in body, false, '记忆没配齐就不提交');
  assert.deepEqual(
    body.mcp,
    { permissions: {}, autoApproveReadOnly: false, approvalTimeoutSec: 30 },
    'runner 为 null 时只提交权限',
  );

  globals.memory = {
    provider: 'powercontext',
    powercontext: { endpoint: 'http://x', token: 't', optimizeQuery: false },
  };
  globals.mcp = {
    permissions: { 'a:b': { allow: true } },
    autoApproveReadOnly: true,
    approvalTimeoutSec: 120,
    allowedRunners: [],
  };
  const second = pets.petsBody();
  assert.deepEqual(second.memory, globals.memory);
  assert.deepEqual(
    second.mcp,
    {
      permissions: { 'a:b': { allow: true } },
      autoApproveReadOnly: true,
      approvalTimeoutSec: 120,
      allowedRunners: [],
    },
    '空数组要照常提交',
  );
});

test('savePets：main 条目走 PUT /config，成功后重建草稿、清脏标记、回执按按钮说话', async () => {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  const status = new FakeNode('p');
  dom.byId.set('pet-status', status);
  dom.byId.set('settings-status', new FakeNode('p'));
  dom.byId.set('pet-save', new FakeNode('button'));
  dom.byId.set('settings-save', new FakeNode('button'));
  const badge = new FakeNode('span');
  badge.hidden = false;
  dom.byId.set('dirty', badge);
  registry.resetPanels();

  const mainPets = [{ id: 'main', name: '改过的名字' }];
  respond(calls, () => ({ body: { main: { pets: mainPets } } }));
  pets.initDrafts({ main: { pets: [{ id: 'main', name: '旧名字' }] } } as unknown as Parameters<
    typeof pets.initDrafts
  >[0]);
  core.state.entry = 'main';
  await pets.savePets();

  assert.equal(calls[0]?.url, '/pet-xiaobai/config');
  assert.equal(calls[0]?.method, 'PUT');
  assert.deepEqual((calls[0]?.body as { pets: unknown }).pets, [{ id: 'main', name: '旧名字' }]);
  assert.equal(core.state.pets.main?.[0]?.name, '改过的名字', '回执里的成品要重建草稿');
  assert.equal(badge.hidden, true, '保存成功要清掉未保存标记');
  assert.equal(status.textContent, '已保存宠物配置。');

  respond(calls, () => ({ body: { main: { pets: mainPets } } }));
  await pets.savePets('settings-status');
  assert.equal(dom.byId.get('settings-status')?.textContent, '已保存设置。');
});

test('savePets：默认条目空列表时拒绝提交', async () => {
  const calls: { url: string; method: string }[] = [];
  const status = new FakeNode('p');
  dom.byId.set('pet-status', status);
  respond(calls, () => ({ body: {} }));
  pets.initDrafts({ main: { pets: [] } } as unknown as Parameters<typeof pets.initDrafts>[0]);
  core.state.entry = 'main';
  await pets.savePets();
  assert.equal(calls.length, 0);
  assert.match(status.textContent, /至少要保留一只宠物/);
});

test('savePets：配置无法解析 → 确认后带 force=1 再存；取消则不动', async () => {
  const calls: { url: string; method: string }[] = [];
  const status = new FakeNode('p');
  dom.byId.set('pet-status', status);
  const badge = new FakeNode('span');
  badge.hidden = false;
  dom.byId.set('dirty', badge);
  registry.resetPanels();
  pets.initDrafts({ main: { pets: [{ id: 'main' }] } } as unknown as Parameters<typeof pets.initDrafts>[0]);
  core.state.entry = 'main';

  let round = 0;
  respond(calls, () => {
    round += 1;
    if (round === 2) return { body: { main: { pets: [{ id: 'main' }] } } };
    return { body: { ok: false, reason: 'user-config-unparsable', userFile: 'E:/verify/data/main-config.jsonc' } };
  });

  const pending = pets.savePets();
  await tick();
  // 点「覆盖保存」
  const mask = dom.body.children[dom.body.children.length - 1] as FakeNode;
  const actions = (mask.children[0] as FakeNode).children[2] as FakeNode;
  actions.children[1]?.fire('click');
  await pending;
  await tick();
  assert.equal(calls[0]?.url, '/pet-xiaobai/config');
  assert.equal(calls[1]?.url, '/pet-xiaobai/config?force=1');
  assert.equal(status.textContent, '已保存宠物配置。');

  // 取消路径：只发一次请求，状态行说已取消
  round = 0;
  respond(calls, () => ({ body: { ok: false, reason: 'user-config-unparsable' } }));
  calls.length = 0;
  const pending2 = pets.savePets();
  await tick();
  const mask2 = dom.body.children[dom.body.children.length - 1] as FakeNode;
  const actions2 = (mask2.children[0] as FakeNode).children[2] as FakeNode;
  actions2.children[0]?.fire('click');
  await pending2;
  assert.equal(calls.length, 1, '取消后不该发第二次');
  assert.equal(status.textContent, '已取消保存。');
});

test('savePets：文件宠物条目走 POST /pet-config；宿主拒绝时把原因写到状态行', async () => {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  const status = new FakeNode('p');
  dom.byId.set('pet-status', status);
  registry.resetPanels();
  pets.initDrafts({
    main: { pets: [{ id: 'main' }] },
    'weather-pack': { pets: [{ id: 'weather' }] },
  } as unknown as Parameters<typeof pets.initDrafts>[0]);
  core.state.entry = 'weather-pack';

  respond(calls, () => ({ body: { main: { pets: [{ id: 'main' }] }, 'weather-pack': { pets: [{ id: 'weather' }] } } }));
  await pets.savePets();
  assert.equal(calls[0]?.url, '/pet-xiaobai/pet-config');
  assert.equal(calls[0]?.method, 'POST');
  assert.deepEqual(calls[0]?.body, { entry: 'weather-pack', pets: [{ id: 'weather' }] });

  respond(calls, () => ({ body: { ok: false, message: '宿主拒绝了这次保存' } }));
  await pets.savePets();
  assert.equal(status.textContent, '宿主拒绝了这次保存');
  assert.equal(status.dataset.error, 'true');
});

test('renderPetSection：通过注册表取实例卡与卡片，并给宠物包留挂载点；单条目不画页签', () => {
  const host = new FakeNode('div');
  dom.byId.set('pet-cards', host);
  const seen: string[] = [];
  registry.resetPanels();
  registry.registerPanels({
    petInstanceCard: () => {
      const node = new FakeNode('div');
      node.className = 'instance-card';
      return node as unknown as HTMLElement;
    },
    petAreaCards: () => {
      seen.push('areas');
      const node = new FakeNode('div');
      node.className = 'area-card';
      return [node as unknown as HTMLElement];
    },
    renderPetPackCards: () => seen.push('pack'),
  });
  pets.initDrafts({ main: { pets: [{ id: 'main' }] } } as unknown as Parameters<typeof pets.initDrafts>[0]);
  core.state.entry = 'main';
  pets.renderPetSection();
  assert.equal(host.children[0]?.className, 'instance-card');
  assert.equal(host.children[1]?.className, 'area-card');
  assert.equal(host.children[2]?.id, 'pet-pack-card');
  assert.deepEqual(seen, ['areas', 'pack']);

  // 两个条目 → 先画页签
  pets.initDrafts({
    main: { pets: [{ id: 'main' }] },
    'weather-pack': { pets: [{ id: 'weather' }] },
  } as unknown as Parameters<typeof pets.initDrafts>[0]);
  const host2 = new FakeNode('div');
  dom.byId.set('pet-cards', host2);
  pets.renderPetSection();
  assert.equal(host2.children[0]?.className, 'tabs');
  assert.equal(host2.children[1]?.className, 'instance-card');
});

test('pickWeb / petsBody：main.web 整段回传，缺省关闭且带默认限额', () => {
  const parsed = pets.pickWeb({
    enabled: true,
    port: 7444,
    allowedOrigins: ['https://www.soulcold.com', ''],
    trustProxy: true,
    sessionTtlMin: 60,
    historyRounds: 3,
    maxInputChars: 500,
    requestsPerMinute: 5,
    messagesPerDay: 50,
  });
  assert.deepEqual(parsed, {
    enabled: true,
    port: 7444,
    allowedOrigins: ['https://www.soulcold.com'],
    petId: '',
    sessionTtlMin: 60,
    historyRounds: 3,
    maxInputChars: 500,
    requestsPerMinute: 5,
    messagesPerDay: 50,
    trustProxy: true,
  });
  assert.deepEqual(pets.pickWeb({ enabled: 'yes', port: 0 }), {
    enabled: false,
    port: 7341,
    allowedOrigins: [],
    petId: '',
    sessionTtlMin: 1440,
    historyRounds: 10,
    maxInputChars: 2000,
    requestsPerMinute: 20,
    messagesPerDay: 200,
    trustProxy: false,
  });

  pets.initDrafts({
    main: {
      pets: [{ id: 'main' }],
      web: { allowedOrigins: ['https://www.soulcold.com'], enabled: true, port: 7444 },
    },
  } as unknown as Parameters<typeof pets.initDrafts>[0]);
  const body = pets.petsBody();
  assert.deepEqual(body.web, {
    enabled: true,
    port: 7444,
    allowedOrigins: ['https://www.soulcold.com'],
    petId: '',
    sessionTtlMin: 1440,
    historyRounds: 10,
    maxInputChars: 2000,
    requestsPerMinute: 20,
    messagesPerDay: 200,
    trustProxy: false,
  });
});
