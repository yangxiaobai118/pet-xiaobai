/**
 * 设置页装配（A1 迁移：`script/boot.ts`）。
 *
 * 分区切换、两个 AI 下拉的挂载、Chrome 里那些静态表单的接线、首屏加载顺序，以及把已迁移的面板
 * 登记进面板注册表。**尚未迁移完的三个面板**（记忆 / 宠物实例卡 / 宠物包）通过 `setBootExtras`
 * 注入——迁完那天它们自己调用一次即可，装配代码不用跟着改。
 * @module pet-xiaobai/src/standalone/settings-page/app/boot
 */

import { byId, callApi, markDirty, setStatus, state, syncSaveBar } from './core.ts';
import { fetchSettingsTab, rememberSettingsTab } from './prefs.ts';
import { installSettingsSearch } from './search.ts';
import { aiRequest, onServicePicked as aiOnServicePicked, populateAi, setAiSelects, wireAiPanel } from './ai.ts';
import { loadAutostart } from './autostart.ts';
import { renderPetPackCards } from './pet-pack.ts';
import { loadPlugins, setPluginChangeHook } from './plugin-host.ts';
import { loadOverview } from './overview.ts';
import { initDrafts, currentPets, renderPetsPanel, savePets } from './pets.ts';
import { registerPanels } from './registry.ts';
import { createSelect } from './overlay.ts';
import { memoryAreaCards, modelAreaCards, petAreaCards, settingsAreaCards } from './globals.ts';
import { renderAssistant } from './assistant-render.ts';
import { renderDash } from './dash.ts';
import { renderMcp } from './mcp.ts';
import { renderModelStatus } from './model-status.ts';
import { selectChatView } from './history.ts';
import { loadMemoryHistory, memoryView, renderMemory } from './memory.ts';
import { petCard } from './pet-card.ts';
import { loadPetPacks } from './pet-pack.ts';
import { renderAboutCard } from './about.ts';

/** 装配时注入的面板实现（目前只剩三个还没迁完的面板需要，迁完后可以整体删掉）。 */
export interface BootExtras {
  /** 记忆分区的明细与概览。 */
  memory: { loadHistory(petId: string): void; state(): { petId: string; loaded: boolean } };
  /** 宠物实例卡 + 动作手感卡片。 */
  petCard: { card(): HTMLElement; areaCards(): HTMLElement[] };
  /** 宠物包卡片。 */
  petPack: { render(): void; load(): Promise<void> };
}

/** 当前的分区切换实现（供注册表里的 `selectTab` 使用）。 */
let currentSelectTab: (name: string) => void = () => undefined;

/** 切分区：只切显隐；数据类分区进来时刷新一次。 */
export function selectTab(name: string): void {
  const previous = state.activeTab;
  state.activeTab = name;
  for (const cell of document.querySelectorAll<HTMLElement>('[data-tab]')) {
    const active = cell.dataset.tab === name;
    cell.setAttribute('aria-selected', active ? 'true' : 'false');
    const panel = byId('panel-' + String(cell.dataset.tab));
    if (panel) panel.hidden = !active;
    if (active && cell.dataset.title) {
      const title = byId('page-title');
      if (title) title.textContent = cell.dataset.title;
    }
    if (!active) continue;
    // 窄屏顶部页签是横滑的：选中项不在视口里时把它滚出来（桌面侧栏也顺便滚到可见）。
    cell.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    // 数据类分区每次进来刷新一次：别处改完再回来看，数字不该还是旧的。
    // （宠物/设置是同一份草稿，重进只重画，不重拉——免得把没保存的编辑冲掉。）
    if (
      cell.dataset.tab === 'dash' ||
      cell.dataset.tab === 'assistant' ||
      cell.dataset.tab === 'model' ||
      cell.dataset.tab === 'mcp'
    ) {
      void loadOverview();
    }
    if (cell.dataset.tab === 'plugins') void loadPlugins();
    if (cell.dataset.tab === 'settings') void loadAutostart();
    if (cell.dataset.tab === 'memory') {
      void loadOverview();
      const petId = memoryView.petId || (currentPets()[0] && currentPets()[0].id) || '';
      if (petId && memoryView.messages === null) void loadMemoryHistory(petId);
    }
  }
  // 记住上次打开的分区（服务端数据根里的 settings-prefs.json，不用浏览器存储）。
  if (previous !== name) rememberSettingsTab(name);
  // 保存条的「保存宠物配置 / 保存设置」按当前分区切换文案（仍是同一份 /config 草稿）。
  syncSaveBar();
}

/** 首次打开：读回上次分区；用户已经点过别的分区就不抢。 */
function restoreSavedTab(): void {
  void fetchSettingsTab().then((tab) => {
    if (tab === '' || state.activeTab !== 'dash') return;
    const cell = Array.from(document.querySelectorAll<HTMLElement>('[data-tab]')).find(
      (node) => node.dataset.tab === tab,
    );
    if (cell) selectTab(tab);
  });
}

/** 页签点击与方向键。 */
export function wireTabs(): void {
  const cells = Array.prototype.slice.call(document.querySelectorAll<HTMLElement>('.navCell')) as HTMLElement[];
  cells.forEach((cell, index) => {
    cell.addEventListener('click', () => selectTab(String(cell.dataset.tab)));
    cell.addEventListener('keydown', (event: KeyboardEvent) => {
      const forward = event.key === 'ArrowDown' || event.key === 'ArrowRight';
      const backward = event.key === 'ArrowUp' || event.key === 'ArrowLeft';
      if (!forward && !backward) return;
      event.preventDefault();
      const step = forward ? 1 : -1;
      const next = cells[(index + step + cells.length) % cells.length];
      if (!next) return;
      next.focus();
      selectTab(String(next.dataset.tab));
    });
  });
}

/** 服务商下拉：首帧只放「自定义」，读到设置后由 `populateAi` 整份替换。 */
function mountServiceSelect(): void {
  const host = byId('service-host');
  if (!host) return;
  const select = createSelect([{ value: 'custom', label: '自定义' }], 'custom', (picked) => {
    // 切换服务商时整份刷新 AI 面板的状态（等价于旧片段的 onServicePicked）。
    void onServicePicked(picked);
  });
  select.root.firstElementChild?.setAttribute('aria-labelledby', 'service-label');
  host.append(select.root);
  setAiSelects({ service: select });
}

/** 服务商被选中：按该家自己的 profile 回填表单（旧片段同一口径）。 */
function onServicePicked(picked: string): void {
  // 只改本地草稿：切过去还不算保存，要点「保存」才写盘。
  aiOnServicePicked(picked);
}

/** 协议下拉。 */
function mountProtocolSelect(): void {
  const host = byId('protocol-host');
  if (!host) return;
  const select = createSelect(
    [
      { value: 'openai-compatible', label: 'OpenAI 兼容' },
      { value: 'anthropic', label: 'Anthropic' },
    ],
    'openai-compatible',
    () => markDirty(true, 'model'),
  );
  select.root.firstElementChild?.setAttribute('aria-labelledby', 'protocol-label');
  host.append(select.root);
  setAiSelects({ protocol: select });
}

/** 音色与服务商目录：注册了哪些实现，页面就列哪些；拉不到回落构建期内置清单。 */
async function loadVoiceCatalog(): Promise<void> {
  try {
    const body = await callApi<{
      providers?: { name: string; voices?: { id: string; name: string; tag?: string }[] }[];
    }>('GET', '/voice/voices');
    if (body && Array.isArray(body.providers)) {
      state.voiceOptions = body.providers.flatMap((group) =>
        (group.voices ?? []).map((voice) => ({
          id: voice.id,
          name: voice.name,
          tag: voice.tag || '',
          provider: group.name,
        })),
      );
    }
  } catch {
    /* 回落内置清单 */
  }
  try {
    const body = await callApi<{ providers?: unknown }>('GET', '/voice/hear-providers');
    if (body && Array.isArray(body.providers)) state.speechProviders = body.providers;
  } catch {
    /* 回落空列表：下拉只显示当前值 */
  }
  try {
    const body = await callApi<{ providers?: unknown }>('GET', '/memory/providers');
    if (body && Array.isArray(body.providers)) state.memoryProviders = body.providers;
  } catch {
    /* 回落空列表：下拉只显示当前值 */
  }
  try {
    const body = await callApi<{ providers?: unknown }>('GET', '/balance/providers');
    if (body && Array.isArray(body.providers)) state.balanceProviders = body.providers;
  } catch {
    /* 回落空列表：下拉只剩「跟随当前对话服务商」 */
  }
}

/** 读配置并建草稿（两个保存按钮此时才可用）。 */
export async function loadPets(): Promise<void> {
  const status = byId('pet-status');
  setStatus(status, '正在读取本机配置…');
  try {
    const config = await callApi<Record<string, unknown> | { ok?: boolean }>('GET', '/config');
    const meta = await callApi<unknown>('GET', '/config/meta').catch(() => null);
    const record = (config ?? {}) as Record<string, unknown>;
    if (!config || record.ok === false || !record.main) throw new Error('读取配置失败：宿主没有返回可用的配置。');
    state.meta = meta;
    initDrafts(record as Parameters<typeof initDrafts>[0]);
    markDirty(false, 'config');
    renderPetsPanel();
    renderAboutCard();
    setStatus(status, '');
  } catch (error) {
    setStatus(status, error instanceof Error ? error.message : String(error), 'error');
  }
}

/** 读 AI 设置并整份重画。 */
async function loadAi(): Promise<void> {
  const status = byId('status');
  try {
    populateAi(await aiRequest('GET'));
    markDirty(false, 'model');
    setStatus(status, '设置只在本机保存。');
  } catch (error) {
    setStatus(status, error instanceof Error ? error.message : String(error), 'error');
  }
}

/** 把已迁移的面板登记进注册表（hub 通过它取卡片与重画）。 */
export function registerMigratedPanels(): void {
  registerPanels({
    loadPets,
    selectTab: (name: string) => currentSelectTab(name),
    renderPetsPanel,
    petInstanceCard: () => petCard(),
    petAreaCards: () => petAreaCards(),
    settingsSectionCards: () => settingsAreaCards(),
    modelSectionCards: () => modelAreaCards(),
    memorySectionCards: () => memoryAreaCards(),
    renderPetPackCards: () => renderPetPackCards(),
    renderDash,
    renderAssistant,
    renderModelStatus,
    renderMemory,
    renderMcp,
    aiSettings: () => aiRequest('GET'),
  });
  // 插件改动后要刷新概览（旧片段是直接调 loadOverview）。
  setPluginChangeHook(() => void loadOverview());
}

/** 吸底保存条：第二入口——config 走 `savePets`，模型点原来的 `#save`，两处同一动作。 */
function wireSaveBar(): void {
  byId('save-bar-config')?.addEventListener('click', () => {
    void savePets(state.activeTab === 'pets' ? 'pet-status' : 'settings-status');
  });
  byId('save-bar-model')?.addEventListener('click', () => {
    const save = byId('save') as HTMLButtonElement | null;
    if (save) save.click();
  });
  byId('discard-changes')?.addEventListener('click', () => void discardDrafts());
}

/** 放弃改动：重读已保存的配置 / AI 设置；读回失败时草稿保留并说明。 */
async function discardDrafts(): Promise<void> {
  let failed = false;
  if (state.configDirty) {
    await loadPets();
    if (state.configDirty) failed = true;
    else void loadOverview();
  }
  if (state.modelDirty) {
    await loadAi();
    if (state.modelDirty) failed = true;
  }
  if (failed) {
    const text = '放弃改动失败：读回本机设置没成功，草稿还在。';
    setStatus(byId('pet-status'), text, 'error');
    setStatus(byId('settings-status'), text, 'error');
    setStatus(byId('status'), text, 'error');
  }
}

/** 首屏：接线 + 登记 + 加载。 */
export function boot(): void {
  currentSelectTab = selectTab;
  registerMigratedPanels();
  wireTabs();
  wireSaveBar();
  installSettingsSearch(selectTab);
  selectTab('dash');
  restoreSavedTab();
  // 刷新后地址栏里的令牌已被清掉，此时靠首次访问换来的 HttpOnly cookie 继续；
  // cookie 也没了的时候，各面板自己的请求会失败并显示重新打开设置的提示。
  mountServiceSelect();
  mountProtocolSelect();
  wireAiPanel();
  byId('pet-save')?.addEventListener('click', () => void savePets());
  // 宠物与设置共读一份草稿（同一个 PUT /config）：两个按钮各自提交、各自的回执。
  byId('settings-save')?.addEventListener('click', () => void savePets('settings-status'));
  // 聊天分区的两个视图（对话 / 执行记录）：只切显隐，对话面板保留自己的状态。
  byId('chat-view-dialog')?.addEventListener('click', () => selectChatView('dialog'));
  byId('chat-view-history')?.addEventListener('click', () => selectChatView('history'));
  window.addEventListener('beforeunload', (event: BeforeUnloadEvent) => {
    if (!state.dirty) return;
    event.preventDefault();
    event.returnValue = '';
  });
  // 目录先于配置渲染：voiceCard 要用它决定下拉里有哪些音色与识别实现；
  // 仪表盘要读 state.globals 与当前宠物，所以排在 loadPets 之后。
  void loadVoiceCatalog()
    .then(loadPets)
    .then(loadOverview)
    .then(() => {
      const petId = memoryView.petId || (currentPets()[0] && currentPets()[0].id) || '';
      if (petId) void loadMemoryHistory(petId);
    })
    .catch(() => {
      /* 各分区自己显示失败原因 */
    });
  void loadAi();
  // 插件清单、宠物包清单与自启状态都是独立端点：与主数据并行拉，切过去就不必再等。
  void loadPlugins();
  void loadAutostart();
  void loadPetPacks();
}
