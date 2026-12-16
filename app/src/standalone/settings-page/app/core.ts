/**
 * 设置页脚本的公共层（A1 迁移第一步：真模块）。
 *
 * 与旧 `script/core.ts` 的关系：旧文件 `return` 一段**字符串**，拼进整页 IIFE 后在运行期才有名字；
 * 本模块是同一份逻辑的**真代码**——有类型、可被 import、可单测。迁移完成前两者并存：
 * 页面实际执行的仍是旧路径，本模块只被单测与 `tsc` 覆盖（进度见 `docs/audit/A1-SETTINGS-MODULES.md`）。
 *
 * 服务端注入的枚举与默认值不再用模板字符串插值，改走启动数据口 `window.__settingsBoot`
 * （由装配入口拼在脚本前导）。必须始终成立：令牌只进内存与请求头，读完地址片段立刻清掉。
 * @module pet-xiaobai/src/standalone/settings-page/app/core
 */

/** 可选音色：id 已是限定 id（`azure/xxx`），provider 是分组标题。 */
export interface VoiceOption {
  readonly id: string;
  readonly name: string;
  readonly tag: string;
  readonly provider: string;
}

/** 服务端注入给页面脚本的启动数据。字段与旧 `ScriptConsts` 一一对应，勿各写一份。 */
export interface SettingsBoot {
  /** 插件 HTTP 前缀（`ROUTE_SEGMENT`）。 */
  readonly routePath: string;
  /** 头像读取地址（`shared/avatar.ts` 的 LOGO_URL）。 */
  readonly logoUrl: string;
  /** 头像长边上限（`client/settings/avatar-upload.ts` 的 AVATAR_MAX_SIDE）。 */
  readonly avatarMaxSide: number;
  /** 只在 DSH 宿主里可用的语音识别实现 id（独立模式不列出来）。 */
  readonly hiddenSpeechIds: readonly string[];
  /** 四套外观的名字与顺序。 */
  readonly appearances: readonly string[];
  readonly appearanceLabels: Record<string, string>;
  readonly appearanceHints: Record<string, string>;
  /** 配色模式（light / dark / system）与文案。 */
  readonly schemes: readonly string[];
  readonly schemeLabels: Record<string, string>;
  readonly schemeHints: Record<string, string>;
  /** 安装包版本（关于卡用；读不到时为空串）。 */
  readonly version?: string;
  /** 源码仓库地址（关于卡用；读不到时为空串）。 */
  readonly repoUrl?: string;
  /** 发布页地址（关于卡的「检查更新」；读不到时为空串）。 */
  readonly releasesUrl?: string;
  readonly voices: readonly VoiceOption[];
  readonly defaultVoice: string;
  readonly fonts: readonly string[];
  readonly displays: readonly string[];
  readonly corners: readonly string[];
  readonly physics: unknown;
  readonly font: unknown;
  readonly weights: unknown;
  readonly powerContextProviderId: string;
}

import type { ConfigMap, GlobalsDraft, PetDraft } from './drafts.ts';

declare global {
  interface Window {
    __settingsBoot?: SettingsBoot;
  }
}

/** 读启动数据；缺了就明确失败（拼装漏了前导时不该静默画出一个空页面）。 */
export function readBoot(): SettingsBoot {
  const boot = typeof window === 'undefined' ? undefined : window.__settingsBoot;
  if (!boot) throw new Error('设置页缺少启动数据：window.__settingsBoot 未注入');
  return boot;
}

export const boot: SettingsBoot = readBoot();

/** 插件 HTTP 前缀：所有面板的接口地址都从它拼。 */
export const API: string = boot.routePath;
export const VOICES: readonly VoiceOption[] = boot.voices;
export const DEFAULT_VOICE_ID: string = boot.defaultVoice;
export const FONT_IDS: readonly string[] = boot.fonts;
export const DISPLAYS: readonly string[] = boot.displays;
export const CORNERS: readonly string[] = boot.corners;
export const FALLBACK_PHYSICS: unknown = boot.physics;
export const FALLBACK_FONT: unknown = boot.font;
export const FALLBACK_WEIGHTS: unknown = boot.weights;
export const POWERCONTEXT_ID: string = boot.powerContextProviderId;
/** 碎碎念默认间隔（秒）：配置里没写时的兜底。 */
export const FALLBACK_INTERVAL_SEC = 300;

/**
 * 一次性令牌：从地址片段取一次，立刻把片段从地址栏抹掉。
 *
 * 之后页内请求靠首次访问换来的 HttpOnly cookie 认证（见 request-security 的会话 cookie），
 * 所以刷新不会丢权；令牌本身只留在内存里。
 */
function takeToken(): string {
  if (typeof location === 'undefined') return '';
  const token = new URLSearchParams(location.hash.slice(1)).get('token') ?? '';
  if (typeof history !== 'undefined') history.replaceState(null, '', location.pathname);
  return token;
}

export const TOKEN: string = takeToken();

/**
 * 页面共享状态。
 *
 * 面板已经迁过来的部分可以收窄字段类型；没迁完之前先用 `unknown` / 宽松记录，
 * 避免为了「先类型化」去猜各面板的草稿形状（那是各面板迁移时的活）。
 */
export interface SettingsState {
  config: ConfigMap | null;
  meta: unknown;
  globals: GlobalsDraft | null;
  pets: Record<string, PetDraft[]>;
  prompts: Record<string, string>;
  entry: string;
  petIndex: number;
  /** 任一草稿脏（保存前的离开确认用它）。 */
  dirty: boolean;
  /** `/config` 草稿（宠物 / 设置 / MCP 权限…，`savePets` 负责提交）。 */
  configDirty: boolean;
  /** 模型表单草稿（`/standalone-ai/settings`，与 `/config` 独立）。 */
  modelDirty: boolean;
  /** 当前分区名（吸底保存条按它决定 config 按钮文案）。 */
  activeTab: string;
  voiceOptions: unknown;
  speechProviders: unknown;
  memoryProviders: unknown;
  balanceProviders: unknown;
}

export const state: SettingsState = {
  config: null,
  meta: null,
  globals: null,
  pets: {},
  prompts: {},
  entry: 'main',
  petIndex: 0,
  dirty: false,
  configDirty: false,
  modelDirty: false,
  activeTab: 'dash',
  voiceOptions: null,
  speechProviders: null,
  memoryProviders: null,
  balanceProviders: null,
};

/** 按 id 取节点；取不到返回 null（调用方自己决定是跳过还是报错）。 */
export function byId(id: string): HTMLElement | null {
  return document.getElementById(id);
}

/**
 * 应用外观：只把主题名写到 `<html data-appearance>`，样式全在 settings.css。
 *
 * classic 也照样写属性（CSS 里没有它的覆盖规则，等于没效果），这样「切回经典」不用删属性。
 * 测试替身没有 `documentElement` 时直接跳过。
 */
export function applyAppearance(value: unknown): void {
  const root = typeof document === 'undefined' ? null : document.documentElement;
  if (!root || typeof root.setAttribute !== 'function') return;
  const name = value === 'macos' || value === 'glass' || value === 'ios' ? value : 'classic';
  root.setAttribute('data-appearance', name);
}

/**
 * 应用配色模式：把 light / dark / system 写到 `<html data-scheme-pref>`，并把 system 按
 * 系统的 prefers-color-scheme 解析成实际的 `data-scheme`（CSS 只认后者）。
 * 与 applyAppearance 一样，测试替身没有 documentElement / matchMedia 时尽力而为。
 */
export function applyScheme(value: unknown): void {
  const root = typeof document === 'undefined' ? null : document.documentElement;
  if (!root || typeof root.setAttribute !== 'function') return;
  const pref = value === 'dark' || value === 'system' ? value : 'light';
  root.setAttribute('data-scheme-pref', pref);
  let dark = pref === 'dark';
  if (pref === 'system' && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  root.setAttribute('data-scheme', dark ? 'dark' : 'light');
}

/** `make` 的合法子节点：假值一律跳过（方便 `cond ? node : null` 这种写法）。 */
export type MakeChild = Node | string | number | null | undefined | false;

/**
 * 造一个元素。
 *
 * - `class` / `text` / `value` 走属性直写；`checked` / `disabled` / `hidden` 走布尔属性；
 * - `on*` 当作事件监听（`onclick` → `click`）；
 * - 其余一律 `setAttribute`；
 * - 子节点只接受节点或文本，**不接受 HTML 字符串**（页面脚本不许拼 HTML，单测钉着）。
 */
export function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: Record<string, unknown> | null,
  kids?: readonly MakeChild[] | null,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class') node.className = String(value);
      else if (key === 'text') node.textContent = String(value);
      else if (key === 'value') (node as unknown as HTMLInputElement).value = String(value);
      else if (key === 'checked') (node as unknown as HTMLInputElement).checked = value === true;
      else if (key === 'disabled') (node as unknown as HTMLInputElement).disabled = value === true;
      else if (key === 'hidden') node.hidden = value === true;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
      else node.setAttribute(key, String(value));
    }
  }
  if (kids) {
    for (const kid of kids) {
      if (kid === null || kid === undefined || kid === false) continue;
      node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
  }
  return node;
}

/** 眼睛图标：两个 SVG 都在按钮里，靠 CSS 按 `data-visible` 切显示。 */
export function eyeSvg(slash: boolean): SVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', slash ? 'eyeSlash' : 'eyeIcon');
  const outline = document.createElementNS(NS, 'path');
  outline.setAttribute('d', 'M1.8 12S5.6 5.2 12 5.2 22.2 12 22.2 12 18.4 18.8 12 18.8 1.8 12 1.8 12Z');
  outline.setAttribute('fill', 'none');
  outline.setAttribute('stroke', 'currentColor');
  outline.setAttribute('stroke-width', '1.6');
  const pupil = document.createElementNS(NS, 'circle');
  pupil.setAttribute('cx', '12');
  pupil.setAttribute('cy', '12');
  pupil.setAttribute('r', '3.1');
  pupil.setAttribute('fill', 'none');
  pupil.setAttribute('stroke', 'currentColor');
  pupil.setAttribute('stroke-width', '1.6');
  svg.append(outline, pupil);
  if (!slash) return svg;
  const line = document.createElementNS(NS, 'path');
  line.setAttribute('d', 'M4 20 20 4');
  line.setAttribute('fill', 'none');
  line.setAttribute('stroke', 'currentColor');
  line.setAttribute('stroke-width', '1.6');
  svg.append(line);
  return svg;
}

/** 给密码框的眼睛按钮补两个图标（只补一次）。 */
export function paintKeyEye(button: HTMLElement | null): void {
  if (!button || button.firstElementChild) return;
  button.append(eyeSvg(false), eyeSvg(true));
}

/** 让密码框可以点眼睛显示 / 隐藏（只作用于正在输入的值；已保存的密钥不回显）。 */
export function bindKeyEye(input: HTMLInputElement | null, button: HTMLElement | null): void {
  if (!input || !button) return;
  paintKeyEye(button);
  button.addEventListener('click', () => {
    const show = input.type !== 'text';
    input.type = show ? 'text' : 'password';
    button.dataset.visible = show ? 'true' : 'false';
    button.setAttribute('aria-pressed', show ? 'true' : 'false');
    button.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
    if (show) input.focus();
  });
}

/** 把 HTML 里已有的密码框与眼睛按钮接起来。 */
export function mountKeyEye(inputId: string, buttonId: string): void {
  const input = byId(inputId) as HTMLInputElement | null;
  const button = byId(buttonId);
  if (input && button) bindKeyEye(input, button);
}

/** 收起一个密码框（保存 / 清空之后调用，别把明文留在页面上）。 */
export function hideKeyField(inputId: string, buttonId: string): void {
  const input = byId(inputId) as HTMLInputElement | null;
  const button = byId(buttonId);
  if (input) input.type = 'password';
  if (!button) return;
  button.dataset.visible = 'false';
  button.setAttribute('aria-pressed', 'false');
  button.setAttribute('aria-label', '显示密码');
}

/** 输入框 + 眼睛按钮成一行（动态生成的密码框用）。 */
export function keyField(input: HTMLInputElement, button: HTMLElement): HTMLElement {
  bindKeyEye(input, button);
  return make('span', { class: 'keyField' }, [input, button]);
}

/** 状态行：文案 + `data-error` / `data-ok` 两个标记（CSS 据此上色）。 */
export function setStatus(node: HTMLElement | null, text: string, kind?: 'error' | 'ok'): void {
  if (!node) return;
  node.textContent = text;
  node.dataset.error = kind === 'error' ? 'true' : 'false';
  node.dataset.ok = kind === 'ok' ? 'true' : 'false';
  // P2：成功 / 失败的回执统一在右下角再弹一条 toast；行内状态保留（失败要能逐行读）。
  if (text !== '' && (kind === 'ok' || kind === 'error')) showToast(text, kind);
}

/** toast 文案的短期去重（同一句话 1.2 秒内只弹一次，避免一次保存更新多个状态行时刷屏）。 */
let lastToastText = '';
let lastToastAt = 0;

/**
 * 右下角 toast（P2 状态反馈统一）：成功、失败、提示都走这里。
 *
 * 宿主是 chrome 里的 `#toast-host`；页面没有挂载点时静默跳过（单测的假 DOM 就不装它）。
 * 自动消失：成功 2.8 秒、失败 4.5 秒；点击可提前关闭；默认最多同时 3 条。
 *
 * @param text - 要显示的文案。
 * @param kind - 语义（影响左侧色条与角色）。
 */
export function showToast(text: string, kind: 'ok' | 'error' | 'info' = 'info'): void {
  const host = byId('toast-host');
  if (!host || text === '') return;
  const now = Date.now();
  if (text === lastToastText && now - lastToastAt < 1200) return;
  lastToastText = text;
  lastToastAt = now;
  while (host.children.length >= 3) {
    const oldest = host.firstElementChild as HTMLElement | null;
    if (!oldest) break;
    oldest.remove();
  }
  const toast = make('div', {
    class: 'toast',
    'data-kind': kind,
    role: kind === 'error' ? 'alert' : 'status',
    title: '点击关闭',
    text,
  });
  const dismiss = (): void => {
    toast.classList.add('out');
    const timer = globalThis.setTimeout(() => toast.remove(), 180);
    (timer as unknown as { unref?: () => void }).unref?.();
  };
  toast.addEventListener('click', dismiss);
  host.append(toast);
  const timer = globalThis.setTimeout(dismiss, kind === 'error' ? 4500 : 2800);
  (timer as unknown as { unref?: () => void }).unref?.();
}

/** 草稿种类：宠物 / 设置共读一份 `/config`；模型表单是独立的一套。 */
export type DirtyDraft = 'config' | 'model';

/**
 * 吸底保存条（P0 的统一保存入口）：按两份草稿显示当前能保存的那一条。
 *
 * 模型 / 宠物 / 设置三个表单分区**始终显示**（没有改动时按钮置灰，文案写「所有改动已保存」），
 * 其他分区只在有未保存改动时出现——用户不必为了找保存按钮翻到页面底部。按钮文案沿用三个原有
 * 保存按钮的写法（「保存宠物配置」/「保存设置」/「保存模型设置」），动作仍由 boot 接到原来的保存函数。
 */
export function syncSaveBar(): void {
  const bar = byId('save-bar');
  if (!bar) return;
  const tab = state.activeTab;
  const always = tab === 'model' || tab === 'pets' || tab === 'settings';
  const show = always || state.configDirty || state.modelDirty;
  bar.hidden = !show;
  const hint = byId('save-bar-hint');
  if (hint) hint.textContent = state.configDirty || state.modelDirty ? '有未保存的改动' : '所有改动已保存';
  if (!show) return;
  const configButton = byId('save-bar-config') as HTMLButtonElement | null;
  if (configButton) {
    configButton.hidden = !(state.configDirty || tab === 'pets' || tab === 'settings');
    configButton.disabled = !state.configDirty;
    configButton.textContent = tab === 'pets' ? '保存宠物配置' : '保存设置';
  }
  const modelButton = byId('save-bar-model') as HTMLButtonElement | null;
  if (modelButton) {
    modelButton.hidden = !(state.modelDirty || tab === 'model');
    modelButton.disabled = !state.modelDirty;
  }
  const discard = byId('discard-changes');
  if (discard) discard.hidden = !(state.configDirty || state.modelDirty);
  // 表单里的原保存按钮与吸底条保持同一套可用状态：没有改动时同样置灰。
  const inlineModel = byId('save') as HTMLButtonElement | null;
  if (inlineModel) inlineModel.disabled = !state.modelDirty;
  for (const id of ['pet-save', 'settings-save']) {
    const inlineConfig = byId(id) as HTMLButtonElement | null;
    if (inlineConfig) inlineConfig.disabled = !state.configDirty;
  }
}

/** 脏标记：按草稿分开记；`state.dirty` 是两者的并集（离开确认用它）。 */
export function markDirty(value: boolean, draft: DirtyDraft = 'config'): void {
  if (draft === 'model') state.modelDirty = value;
  else state.configDirty = value;
  state.dirty = state.configDirty || state.modelDirty;
  const badge = byId('dirty');
  if (badge) badge.hidden = !state.dirty;
  syncSaveBar();
}

/**
 * 调本机接口：一律带令牌请求头、不带缓存，失败转成能照做的中文错误。
 *
 * @param method - HTTP 方法。
 * @param path - 相对插件前缀的路径（如 `/config`）。
 * @param body - 有则按 JSON 发送。
 * @returns 解析后的响应实体；调用方按自己的契约收窄类型。
 */
export async function callApi<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(API + path, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: body
      ? { 'X-Pet-Xiaobai-Token': TOKEN, 'Content-Type': 'application/json' }
      : { 'X-Pet-Xiaobai-Token': TOKEN },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 403) throw new Error('打开凭据已失效，请从桌宠菜单重新打开设置。');
    if (response.status === 429) throw new Error('保存过于频繁，请稍等一分钟再试。');
    const record = (data ?? {}) as { message?: unknown; error?: unknown };
    const message = typeof record.message === 'string' ? record.message : undefined;
    const error = typeof record.error === 'string' ? record.error : undefined;
    throw new Error(message || error || '本机接口暂时无法处理请求');
  }
  return data as T;
}
