/**
 * 设置页脚本的公共层：令牌、请求封装、共享状态与 DOM 工具。
 *
 * 作为整页脚本的第一个片段被拼进同一个 IIFE，后续片段只调用这里导出的名字。
 * 令牌只放内存并随请求头送出，地址栏里的那一份读完即清；刷新后内存里没有令牌时，
 * 由首次访问换来的 HttpOnly cookie 继续认证，所以请求一律按同源凭据发出。
 * 片段里不许出现第二份枚举清单，取值一律由调用方注入。
 * @module pet-xiaobai/src/standalone/settings-page/script/core
 */

/** 脚本片段需要的枚举与默认值，全部由装配入口从源码常量注入。 */
export interface ScriptConsts {
  /** 可选音色（来自语音注册表的内置实现，id 已是限定 id；provider 是分组标题）。 */
  readonly voices: readonly {
    readonly id: string;
    readonly name: string;
    readonly tag: string;
    readonly provider: string;
  }[];
  /** 出厂默认音色；配置里没写这一项时页面显示它。 */
  readonly defaultVoice: string;
  /** 字体预设 id（来自 shared/fonts.ts）。 */
  readonly fonts: readonly string[];
  /** 显示档（来自 shared/config.ts）。 */
  readonly displays: readonly string[];
  /** 停靠角落（来自 host/config/constants.ts）。 */
  readonly corners: readonly string[];
  /** 物理默认值（来自 shared/physics）。 */
  readonly physics: unknown;
  /** 字体默认值（来自 shared/fonts.ts）。 */
  readonly font: unknown;
  /** 动作频率默认值（来自 shared/weights.ts）。 */
  readonly weights: unknown;
  /** 内置 PowerContext 记忆实现的 id（来自 shared/memory.ts）。 */
  readonly powerContextProviderId: string;
}

/**
 * 生成公共层片段。
 *
 * @param routePath - 插件 HTTP 前缀，取自 shared/constants 的 ROUTE_SEGMENT。
 * @param consts - 枚举与默认值。
 * @returns 可直接拼进整页脚本的源码。
 */
export function coreScript(routePath: string, consts: ScriptConsts): string {
  return `
const TOKEN = new URLSearchParams(location.hash.slice(1)).get('token') || '';
history.replaceState(null, '', location.pathname);
const API = ${JSON.stringify(routePath)};
const VOICES = ${JSON.stringify(consts.voices)};
const DEFAULT_VOICE_ID = ${JSON.stringify(consts.defaultVoice)};
const FONT_IDS = ${JSON.stringify(consts.fonts)};
const DISPLAYS = ${JSON.stringify(consts.displays)};
const CORNERS = ${JSON.stringify(consts.corners)};
const FALLBACK_PHYSICS = ${JSON.stringify(consts.physics)};
const FALLBACK_FONT = ${JSON.stringify(consts.font)};
const FALLBACK_WEIGHTS = ${JSON.stringify(consts.weights)};
const POWERCONTEXT_ID = ${JSON.stringify(consts.powerContextProviderId)};
const FALLBACK_INTERVAL_SEC = 300;
const state = { config: null, meta: null, globals: null, pets: {}, prompts: {}, entry: 'main', petIndex: 0, dirty: false, voiceOptions: null, speechProviders: null, memoryProviders: null, balanceProviders: null };

function byId(id) {
  return document.getElementById(id);
}

/**
 * 应用外观：只把配置里的主题名写到 <html data-appearance>，样式全在 settings.css 里。
 * classic 也照样写属性（CSS 里没有它的覆盖规则，等于没有任何效果），
 * 这样「切回经典」不用删属性。取不到 documentElement 的测试替身直接跳过。
 */
function applyAppearance(value) {
  const root = typeof document === 'undefined' ? null : document.documentElement;
  if (!root || typeof root.setAttribute !== 'function') return;
  const name = value === 'macos' || value === 'glass' || value === 'ios' ? value : 'classic';
  root.setAttribute('data-appearance', name);
}

function make(tag, props, kids) {
  const node = document.createElement(tag);
  if (props) {
    for (const key of Object.keys(props)) {
      const value = props[key];
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key === 'value') node.value = value;
      else if (key === 'checked' || key === 'disabled' || key === 'hidden') node[key] = value === true;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value);
      else node.setAttribute(key, String(value));
    }
  }
  if (kids) {
    for (const kid of kids) {
      if (kid === null || kid === undefined || kid === false) continue;
      node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
  }
  return node;
}

/** 眼睛图标（两个 SVG 都在按钮里，靠 CSS 按 data-visible 切显示）。
 * 用 createElementNS 画而不是字符串拼 HTML：面板脚本不允许往 DOM 里塞 HTML（settings.test.ts 钉着）。 */
function eyeSvg(slash) {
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

function paintKeyEye(button) {
  if (!button || button.firstElementChild) return;
  button.append(eyeSvg(false), eyeSvg(true));
}

/** 让密码框可以点眼睛显示 / 隐藏（只作用于正在输入的值；已保存的密钥不回显）。 */
function bindKeyEye(input, button) {
  if (!input || !button) return;
  paintKeyEye(button);
  button.addEventListener('click', () => {
    const show = input.type !== 'text';
    input.type = show ? 'text' : 'password';
    button.dataset.visible = show ? 'true' : 'false';
    button.setAttribute('aria-pressed', show ? 'true' : 'false');
    button.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
    if (show && typeof input.focus === 'function') input.focus();
  });
}

/** 把 HTML 里已有的密码框与眼睛按钮接起来。 */
function mountKeyEye(inputId, buttonId) {
  const input = byId(inputId);
  const button = byId(buttonId);
  if (input && button) bindKeyEye(input, button);
}

/** 收起一个密码框（保存 / 清空之后调用，别把明文留在页面上）。 */
function hideKeyField(inputId, buttonId) {
  const input = byId(inputId);
  const button = byId(buttonId);
  if (input) input.type = 'password';
  if (!button) return;
  button.dataset.visible = 'false';
  button.setAttribute('aria-pressed', 'false');
  button.setAttribute('aria-label', '显示密码');
}

/** 输入框 + 眼睛按钮成一行（动态生成的密码框用）。 */
function keyField(input, button) {
  bindKeyEye(input, button);
  return make('span', { class: 'keyField' }, [input, button]);
}

function setStatus(node, text, kind) {
  if (!node) return;
  node.textContent = text;
  node.dataset.error = kind === 'error' ? 'true' : 'false';
  node.dataset.ok = kind === 'ok' ? 'true' : 'false';
}

function markDirty(value) {
  state.dirty = value;
  const badge = byId('dirty');
  if (badge) badge.hidden = !value;
}

async function callApi(method, path, body) {
  const response = await fetch(API + path, {
    method: method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: body
      ? { 'X-Pet-Xiaobai-Token': TOKEN, 'Content-Type': 'application/json' }
      : { 'X-Pet-Xiaobai-Token': TOKEN },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 403) throw new Error('打开凭据已失效，请从桌宠菜单重新打开设置。');
    if (response.status === 429) throw new Error('保存过于频繁，请稍等一分钟再试。');
    throw new Error((data && (data.message || data.error)) || '本机接口暂时无法处理请求');
  }
  return data;
}
`;
}
