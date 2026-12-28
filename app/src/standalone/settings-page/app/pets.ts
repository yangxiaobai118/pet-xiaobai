/**
 * 「桌宠配置」面板的草稿与保存（A1 迁移：`script/pets.ts`）。
 *
 * 编辑的是一份草稿（`state.pets`），只有点保存才写盘：main 条目连同全局字段走 `PUT /config`，
 * 其余条目走 `POST /pet-config`。单只宠物的字段与增删见 pet-card，条目级全局字段见 globals。
 *
 * 与旧片段的差别：四个分区的重画不再直呼 `renderPetSection()` 这批名字，而是从面板注册表取；
 * 没登记的面板跳过（迁移期安全）。
 * @module pet-xiaobai/src/standalone/settings-page/app/pets
 */

import { applyAppearance, applyScheme, byId, callApi, markDirty, setStatus, state, syncSaveBar } from './core.ts';
import type { ConfigMap, GlobalsDraft, McpDraft, MemoryDraft, PetDraft, WebDraft, WeightsDraft } from './drafts.ts';
import { FALLBACK_FONT, FALLBACK_PHYSICS, FALLBACK_WEIGHTS, DEFAULT_VOICE_ID } from './core.ts';
import { confirmDialog } from './overlay.ts';
import { panels } from './registry.ts';
import { card, tabButton } from './widgets.ts';

/** 深拷贝（配置是纯 JSON）。 */
export function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** 原配置里的 physics 段，用来判断哪些可选键「本来就有」。 */
let physicsSource: Record<string, unknown> | null = null;

/** 动作频率权重：缺字段或非法项回落到内置默认，三项各自独立判定。 */
export function pickWeights(raw: unknown): WeightsDraft {
  const base = { ...(FALLBACK_WEIGHTS as WeightsDraft) };
  if (!raw || typeof raw !== 'object') return base;
  const source = raw as Record<string, unknown>;
  for (const key of ['idle', 'turn', 'move'] as const) {
    const value = Number(source[key]);
    if (Number.isFinite(value) && value >= 0) base[key] = value;
  }
  return base;
}

/** 长期记忆段：provider 与 powercontext 都齐全才认，否则给空 provider（= 不提交，保留旧值）。 */
export function pickMemory(raw: unknown): MemoryDraft {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const conf =
    source.powercontext && typeof source.powercontext === 'object'
      ? (source.powercontext as Record<string, unknown>)
      : {};
  return {
    provider: typeof source.provider === 'string' ? source.provider : '',
    powercontext: {
      endpoint: typeof conf.endpoint === 'string' ? conf.endpoint : '',
      token: typeof conf.token === 'string' ? conf.token : '',
      optimizeQuery: conf.optimizeQuery === true,
    },
  };
}

/** 读 MCP 段：permissions 只留形状合法的条目，allowedRunners 只留非空字符串。 */
export function pickMcp(raw: unknown): McpDraft {
  const block = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const permissions: Record<string, { risk?: number; allow?: boolean }> = {};
  const source =
    block.permissions && typeof block.permissions === 'object' && !Array.isArray(block.permissions)
      ? (block.permissions as Record<string, unknown>)
      : {};
  for (const ref of Object.keys(source)) {
    const entry = source[ref];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const risk = typeof record.risk === 'number' ? record.risk : undefined;
    const allow = typeof record.allow === 'boolean' ? record.allow : undefined;
    if (risk === undefined && allow === undefined) continue;
    permissions[ref] = { ...(risk === undefined ? {} : { risk }), ...(allow === undefined ? {} : { allow }) };
  }
  const runners = Array.isArray(block.allowedRunners)
    ? block.allowedRunners.filter((one): one is string => typeof one === 'string' && one.trim() !== '')
    : null;
  const timeoutRaw = Number(block.approvalTimeoutSec);
  const approvalTimeoutSec = Number.isInteger(timeoutRaw) && timeoutRaw >= 5 && timeoutRaw <= 300 ? timeoutRaw : 30;
  return {
    permissions,
    autoApproveReadOnly: block.autoApproveReadOnly === true,
    approvalTimeoutSec,
    // 空数组 = 用户显式清空（什么都不许拉起）；缺省 = 不提交这份清单，沿用宿主默认
    allowedRunners: runners,
  };
}

/** 读 `main.web`：缺省关闭、来源空；只认形状合法的那部分，保存时由宿主再校验一次。 */
export function pickWeb(raw: unknown): WebDraft {
  const block = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const intOf = (value: unknown, min: number, max: number, fallback: number): number => {
    const n = Number(value);
    return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
  };
  const origins = Array.isArray(block.allowedOrigins)
    ? block.allowedOrigins.filter((one): one is string => typeof one === 'string' && one.trim() !== '')
    : [];
  return {
    enabled: block.enabled === true,
    port: intOf(block.port, 1, 65535, 7341),
    allowedOrigins: origins,
    petId: typeof block.petId === 'string' ? block.petId : '',
    sessionTtlMin: intOf(block.sessionTtlMin, 5, 10080, 1440),
    historyRounds: intOf(block.historyRounds, 0, 50, 10),
    maxInputChars: intOf(block.maxInputChars, 1, 8000, 2000),
    requestsPerMinute: intOf(block.requestsPerMinute, 1, 600, 20),
    messagesPerDay: intOf(block.messagesPerDay, 1, 10000, 200),
    trustProxy: block.trustProxy === true,
  };
}

/** 从 `main` 读出全局字段草稿。 */
export function pickGlobals(main: unknown): GlobalsDraft {
  const source = (main ?? {}) as Record<string, unknown>;
  const physics =
    source.physics && typeof source.physics === 'object' ? (source.physics as Record<string, unknown>) : null;
  physicsSource = physics;
  return {
    notificationsEnabled: source.notificationsEnabled !== false,
    // 与 voiceNotifyEnabled 同理：本项默认关，字段缺失时不能显示成已勾选，
    // 否则设置页显示「开」而消费端拿到 undefined 当成「关」，两边打架。
    notifyWhenFocused: source.notifyWhenFocused === true,
    clickSoundEnabled: source.clickSoundEnabled !== false,
    nameTooltipEnabled: source.nameTooltipEnabled !== false,
    automationSilent: source.automationSilent === true,
    whisperImageEnabled: source.whisperImageEnabled === true,
    chatImageEnabled: source.chatImageEnabled === true,
    chatAnimationEnabled: source.chatAnimationEnabled === true,
    confineToScreen: source.confineToScreen === true,
    trayEnabled: source.trayEnabled !== false,
    // 外观主题：只认四个名字，缺键/脏值一律 classic（与 CSS 那边「无属性 = 经典」同一口径）
    appearance:
      source.appearance === 'macos' || source.appearance === 'glass' || source.appearance === 'ios'
        ? source.appearance
        : 'classic',
    // 配色模式：只认 light / dark / system，缺键/脏值回退 light（与首屏 scheme.js 同一口径）
    scheme: source.scheme === 'dark' || source.scheme === 'system' ? source.scheme : 'light',
    voiceEnabled: source.voiceEnabled === true,
    voiceName: typeof source.voiceName === 'string' && source.voiceName ? source.voiceName : DEFAULT_VOICE_ID,
    // 识别实现：独立模式只有内置几家，缺值时留空——空值不提交，服务端保留原值
    speechProvider: typeof source.speechProvider === 'string' ? source.speechProvider : '',
    // 余额服务商：空串是有效值（= 跟随当前对话服务商），与上面 speechProvider 的空值语义不同，照常提交
    balanceProvider: typeof source.balanceProvider === 'string' ? source.balanceProvider : '',
    memory: pickMemory(source.memory),
    mcp: pickMcp(source.mcp),
    web: pickWeb(source.web),
    // 天气城市覆盖：空串是有效值（= 跟随 IP 自动定位），与 speechProvider 的空值语义不同，照常提交
    environmentCity: typeof source.environmentCity === 'string' ? source.environmentCity : '',
    voiceVolume: typeof source.voiceVolume === 'number' ? source.voiceVolume : 1,
    voiceWhisperEnabled: source.voiceWhisperEnabled !== false,
    voiceTodoEnabled: source.voiceTodoEnabled !== false,
    // 与 voiceTodo/voiceWhisper 的 !== false 写法不同：本项默认关，缺字段时不能显示成已勾选
    voiceNotifyEnabled: source.voiceNotifyEnabled === true,
    physics: {
      ...(FALLBACK_PHYSICS as Record<string, unknown>),
      ...(source.physics as Record<string, unknown> | undefined),
    },
    font: { ...(FALLBACK_FONT as Record<string, unknown>), ...(source.font as Record<string, unknown> | undefined) },
    chatMemoryRounds: Number.isFinite(Number(source.chatMemoryRounds)) ? Number(source.chatMemoryRounds) : 0,
    chatImageLimit: Number.isFinite(Number(source.chatImageLimit)) ? Number(source.chatImageLimit) : 0,
    // 笔记面板缩放：0/缺失都不可用（会被夹到下限），所以只认正数，其余回落到 1。
    notePanelScale:
      Number.isFinite(Number(source.notePanelScale)) && Number(source.notePanelScale) > 0
        ? Number(source.notePanelScale)
        : 1,
    animationWeights: pickWeights(source.animationWeights),
  };
}

/** 把 `/config` 的成品读成草稿（外观、全局字段、各条目的实例与碎碎念提示词）。 */
export function initDrafts(config: ConfigMap | null): void {
  state.config = config;
  // 外观：配置里有什么就套什么（缺键/脏值 → classic）。放在这里是因为每次保存成功都会回到这里。
  applyAppearance(config && config.main ? config.main.appearance : undefined);
  applyScheme(config && config.main ? config.main.scheme : undefined);
  state.globals = pickGlobals(config?.main);
  state.pets = {};
  state.prompts = {};
  for (const key of Object.keys(config ?? {})) {
    const conf = config?.[key];
    if (!conf || !Array.isArray(conf.pets)) continue;
    state.pets[key] = cloneJson(conf.pets);
    if (typeof conf.whisperPrompt === 'string') state.prompts[key] = conf.whisperPrompt;
  }
  if (!state.pets.main) state.pets.main = [];
  if (!state.pets[state.entry]) state.entry = 'main';
}

/** 当前条目的实例列表。 */
export function currentPets(): PetDraft[] {
  return state.pets[state.entry] ?? [];
}

/** 当前选中的那一只。 */
export function currentPet(): PetDraft | undefined {
  return currentPets()[state.petIndex];
}

/** 条目切换页签（只有多于一个条目时才画）。 */
export function entryTabs(keys: readonly string[]): HTMLElement {
  const tabs = keys.map((key) =>
    tabButton(key === 'main' ? '默认条目' : key, key === state.entry, () => {
      state.entry = key;
      state.petIndex = 0;
      renderPetsPanel();
    }),
  );
  return makeTabs(tabs);
}

/** 页签容器。 */
function makeTabs(tabs: HTMLElement[]): HTMLElement {
  const host = document.createElement('div');
  host.className = 'tabs';
  for (const tab of tabs) host.append(tab);
  return host;
}

/** 文件宠物条目的说明卡。 */
export function packNote(): HTMLElement {
  return card('条目说明', null, [
    elementWithText(
      'p',
      'cardHint',
      '这个条目来自文件宠物，只保存它自己的实例；全局开关与语音外观在「默认条目」里改。',
    ),
  ]);
}

/** 造一个只带 class + 文本的元素（内部小工具，避免为了两处再引 widgets）。 */
function elementWithText(tag: 'p', className: string, text: string): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

/** 清空一个挂载点并返回它（九分区共用同一套渲染时机）。 */
export function hostOf(id: string): HTMLElement | null {
  const host = byId(id);
  if (host) host.textContent = '';
  return host;
}

/** 重画四个「配置类」分区：宠物、设置、模型、记忆（四块共读同一份草稿）。 */
export function renderPetsPanel(): void {
  renderPetSection();
  renderSettingsSection();
  renderModelSection();
  renderMemorySection();
}

/** 宠物分区：条目切换 + 当前实例卡 + 动作/手感 + 宠物包。 */
export function renderPetSection(): void {
  const host = hostOf('pet-cards');
  if (!host) return;
  const keys = Object.keys(state.pets);
  if (keys.length > 1) host.append(entryTabs(keys));
  const instance = panels().petInstanceCard?.();
  if (instance) host.append(instance);
  if (state.entry === 'main') {
    for (const build of panels().petAreaCards?.() ?? []) host.append(build);
  } else {
    host.append(packNote());
  }
  // 宠物包：与条目无关（导出看当前条目，导入总会新增/覆盖一个条目），所以独立成块。
  const packHost = document.createElement('div');
  packHost.id = 'pet-pack-card';
  host.append(packHost);
  panels().renderPetPackCards?.();
}

/** 设置分区：通知与音效、语音、外观字体、环境定位、高级。 */
export function renderSettingsSection(): void {
  const host = hostOf('settings-cards');
  if (!host) return;
  if (state.entry === 'main') {
    for (const build of panels().settingsSectionCards?.() ?? []) host.append(build);
  } else {
    host.append(packNote());
  }
  const save = byId('settings-save') as HTMLButtonElement | null;
  if (save) save.disabled = false;
}

/** 模型分区：对话上下文与余额（模型连接表单在 chrome 里静态放着）。 */
export function renderModelSection(): void {
  const host = hostOf('model-cards');
  if (!host) return;
  if (state.entry === 'main') {
    for (const build of panels().modelSectionCards?.() ?? []) host.append(build);
  } else {
    host.append(packNote());
  }
}

/** 记忆分区：长期记忆实现与地址（会话记忆由 memory 面板渲染在上方）。 */
export function renderMemorySection(): void {
  const host = hostOf('memory-config');
  if (!host) return;
  if (state.entry === 'main') {
    for (const build of panels().memorySectionCards?.() ?? []) host.append(build);
  } else {
    host.append(packNote());
  }
}

/** 提交用的 physics 段：原配置没写过的可选键不带出去，避免保存时凭空补键。 */
export function physicsBody(): Record<string, unknown> {
  const globals = state.globals;
  const out: Record<string, unknown> = { ...(globals?.physics ?? {}) };
  for (const key of ['tiltGravity', 'shakeThrow', 'hapticEnabled']) {
    if (!physicsSource || !(key in physicsSource)) delete out[key];
  }
  return out;
}

/** 提交体：`{ pets: main 实例, ...全局字段 }`。 */
export function petsBody(): Record<string, unknown> {
  const globals = state.globals;
  if (!globals) return { pets: state.pets.main ?? [] };
  return {
    pets: state.pets.main ?? [],
    notificationsEnabled: globals.notificationsEnabled,
    notifyWhenFocused: globals.notifyWhenFocused,
    clickSoundEnabled: globals.clickSoundEnabled,
    nameTooltipEnabled: globals.nameTooltipEnabled,
    automationSilent: globals.automationSilent,
    whisperImageEnabled: globals.whisperImageEnabled,
    chatImageEnabled: globals.chatImageEnabled,
    chatAnimationEnabled: globals.chatAnimationEnabled,
    confineToScreen: globals.confineToScreen,
    trayEnabled: globals.trayEnabled,
    appearance: globals.appearance,
    scheme: globals.scheme,
    voiceEnabled: globals.voiceEnabled,
    voiceName: globals.voiceName,
    voiceVolume: globals.voiceVolume,
    voiceWhisperEnabled: globals.voiceWhisperEnabled,
    voiceTodoEnabled: globals.voiceTodoEnabled,
    voiceNotifyEnabled: globals.voiceNotifyEnabled,
    // 空串 = 还没读到成品值：不提交，免得用一个本地猜的实现覆盖配置
    ...(globals.speechProvider ? { speechProvider: globals.speechProvider } : {}),
    // 余额服务商与语音识别不同：空串是有效值（= 跟随当前对话服务商），必须照常提交
    balanceProvider: globals.balanceProvider || '',
    // MCP 段：runner 为 null（没读到成品值）时不提交，免得用本地猜的名单覆盖配置
    ...(globals.mcp && Array.isArray(globals.mcp.allowedRunners)
      ? {
          mcp: {
            permissions: globals.mcp.permissions || {},
            autoApproveReadOnly: globals.mcp.autoApproveReadOnly === true,
            approvalTimeoutSec: globals.mcp.approvalTimeoutSec,
            allowedRunners: globals.mcp.allowedRunners,
          },
        }
      : {
          mcp: {
            permissions: globals.mcp?.permissions || {},
            autoApproveReadOnly: globals.mcp?.autoApproveReadOnly === true,
            approvalTimeoutSec: globals.mcp?.approvalTimeoutSec ?? 30,
          },
        }),
    // 记忆段整段提交；provider 或地址为空 = 还没读到成品值，不提交
    ...(globals.memory.provider && globals.memory.powercontext.endpoint ? { memory: globals.memory } : {}),
    // 公开网页网关段：整段提交以保留所有限额；开关 / 端口要重启独立模式才生效
    ...(globals.web ? { web: globals.web } : {}),
    // 城市覆盖与上面不同：空串是有效值（= 恢复自动定位），必须照常提交
    environmentCity: globals.environmentCity || '',
    physics: physicsBody(),
    font: globals.font,
    chatMemoryRounds: globals.chatMemoryRounds,
    chatImageLimit: globals.chatImageLimit,
    notePanelScale: globals.notePanelScale,
    animationWeights: globals.animationWeights,
  };
}

/** 保存回执：成功是合并后的成品配置，失败带 reason/message。 */
type SaveReply = Partial<ConfigMap> & {
  ok?: boolean;
  reason?: string;
  message?: string;
  userFile?: string;
};

/**
 * 保存草稿。
 *
 * @param statusId - 状态行 id；`settings-status` 的回执说「已保存设置」，其余说「已保存宠物配置」。
 */
export async function savePets(statusId?: string): Promise<void> {
  const status = byId(statusId ?? 'pet-status');
  // 两个按钮提交的是同一份体（pets + 全局字段）：保存期间都禁掉，免得连点写出两次。
  const both = [
    byId('pet-save') as HTMLButtonElement | null,
    byId('settings-save') as HTMLButtonElement | null,
    byId('save-bar-config') as HTMLButtonElement | null,
  ];
  if (state.entry === 'main' && currentPets().length === 0) {
    setStatus(status, '默认条目至少要保留一只宠物，否则宿主会拒绝保存。', 'error');
    return;
  }
  for (const btn of both) {
    if (btn) btn.disabled = true;
  }
  setStatus(status, '正在保存…');
  try {
    let merged: SaveReply | null;
    if (state.entry === 'main') {
      merged = await callApi<SaveReply>('PUT', '/config', petsBody());
      if (merged && merged.ok === false && merged.reason === 'user-config-unparsable') {
        const file = merged.userFile ? String(merged.userFile) : '用户配置';
        const confirmed = await confirmDialog({
          title: '配置文件无法解析',
          text: file + '\n继续保存会按白名单重建这个文件，里面其它内容会丢失。',
          confirmLabel: '覆盖保存',
          danger: true,
        });
        if (!confirmed) {
          setStatus(status, '已取消保存。', 'error');
          return;
        }
        merged = await callApi<SaveReply>('PUT', '/config?force=1', petsBody());
      }
    } else {
      merged = await callApi<SaveReply>('POST', '/pet-config', {
        entry: state.entry,
        pets: currentPets(),
      });
    }
    if (!merged || merged.ok === false) {
      setStatus(status, (merged && (merged.message ?? merged.reason)) || '宿主拒绝了这次保存。', 'error');
      return;
    }
    initDrafts(merged as ConfigMap);
    markDirty(false);
    renderPetsPanel();
    // 两个入口提交的是同一份体：回执按「你点的那个按钮」说清保存了什么。
    setStatus(status, statusId === 'settings-status' ? '已保存设置。' : '已保存宠物配置。', 'ok');
  } catch (error) {
    setStatus(status, error instanceof Error ? error.message : String(error), 'error');
  } finally {
    for (const btn of both) {
      if (btn) btn.disabled = false;
    }
    // 保存完成后按脏状态把吸底条的按钮重新置灰（它和表单里的原按钮共用同一份草稿）。
    syncSaveBar();
  }
}
