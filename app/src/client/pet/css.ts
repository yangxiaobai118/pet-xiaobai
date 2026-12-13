/**
 * 宠物页面的内联样式与注入：只有伪类、过渡、指针手势与光标这类行内 style 表达不了的东西。
 * 菜单与悬浮提示的样式与桌面端共用同一份（`shared/menu`、`shared/tooltip`），不在这里抄第二份。
 * 注入按 `data-plugin-css` 去重：同一页面重复挂载不会长第二份样式。
 * @module pet-xiaobai/src/client/pet/css
 */
import { PET_ALPHA_FIX_ENABLED, ROUTE_PATH } from '../../shared/constants.ts';
import { MENU_CSS } from '../../shared/menu.ts';
import { TOOLTIP_CSS } from '../../shared/tooltip.ts';

/** 视频的 alpha 修正声明（带前导分号）：开关关闭时为空串，样式表里不留 filter。 */
const ALPHA_FIX_FILTER = PET_ALPHA_FIX_ENABLED ? ';filter:url(#pet-xiaobai-alpha-fix)' : '';

/** 宠物页面样式表。 */
const PET_CSS = [
  '.pet-xiaobai-root{position:fixed;z-index:40;pointer-events:none;user-select:none}',
  '.pet-xiaobai-root[data-corner="bottom-right"]{right:var(--pet-xiaobai-mx,24px);bottom:var(--pet-xiaobai-my,0)}',
  '.pet-xiaobai-root[data-corner="bottom-left"]{left:var(--pet-xiaobai-mx,24px);bottom:var(--pet-xiaobai-my,0)}',
  '.pet-xiaobai-root[data-corner="top-right"]{right:var(--pet-xiaobai-mx,24px);top:var(--pet-xiaobai-my,0)}',
  '.pet-xiaobai-root[data-corner="top-left"]{left:var(--pet-xiaobai-mx,24px);top:var(--pet-xiaobai-my,0)}',
  '.pet-xiaobai-stage{position:relative;width:var(--pet-xiaobai-size,462px);height:calc(var(--pet-xiaobai-size,462px)*9/16);pointer-events:none}',
  // 与桌面 helper 同一条修正（开关是共享常量 PET_ALPHA_FIX_ENABLED），滤镜定义见 ensureAlphaFilter。
  `.pet-xiaobai-video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;pointer-events:none;opacity:0;transition:opacity .18s ease;transform-origin:center${ALPHA_FIX_FILTER}}`,
  '.pet-xiaobai-video.is-front{opacity:1}',
  // 触屏拖拽必需：缺 touch-action:none 时浏览器会把手势判成滚动并触发 pointercancel；
  // 两条 -webkit-* 抑制长按选中与 iOS 长按系统菜单。
  `.pet-xiaobai-hit{position:absolute;pointer-events:auto;cursor:url("${ROUTE_PATH}/pic/cursor-grab.png") 16 16, grab;z-index:1;touch-action:none;-webkit-user-select:none;-webkit-touch-callout:none}`,
  `.pet-xiaobai-hit.dragging{cursor:url("${ROUTE_PATH}/pic/cursor-grabbing.png") 16 16, grabbing}`,
  '@media (prefers-reduced-motion: reduce){.pet-xiaobai-video{transition:none}}',
  // 统一右键菜单样式，与桌面注入同一份。
  MENU_CSS,
  // 悬浮提示样式，与桌面注入同一份。
  TOOLTIP_CSS,
].join('\n');

/** 注入去重用的标记值，写在 `<style>` 的 `data-plugin-css` 上。 */
const cssTag = 'app/style.css';

/** alpha 修正滤镜的 id，CSS 与注入的 SVG 共用。 */
const ALPHA_FIX_ID = 'pet-xiaobai-alpha-fix';

/**
 * 注入 alpha 修正滤镜：素材「透明」背景实测恒为 alpha 1/255，扣掉一档归零，
 * 宠物本体只降一档（≤1/255，不可见）；同一页面只注入一次。
 */
function ensureAlphaFilter(): void {
  if (document.querySelector('svg[data-pet-xiaobai-alpha-fix]') !== null) return;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('width', '0');
  svg.setAttribute('height', '0');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('data-pet-xiaobai-alpha-fix', '');
  // 滤镜定义必须留在文档里（filter:url(#…) 按同文档 id 解析）；绝对定位让它不参与宿主的行内流。
  svg.style.position = 'absolute';
  const defs = document.createElementNS(NS, 'defs');
  const filter = document.createElementNS(NS, 'filter');
  filter.id = ALPHA_FIX_ID;
  const transfer = document.createElementNS(NS, 'feComponentTransfer');
  const func = document.createElementNS(NS, 'feFuncA');
  func.setAttribute('type', 'linear');
  func.setAttribute('slope', '1');
  func.setAttribute('intercept', '-0.0039215686');
  transfer.appendChild(func);
  filter.appendChild(transfer);
  defs.appendChild(filter);
  svg.appendChild(defs);
  document.body.appendChild(svg);
}

/** 注入宠物页面样式，每页只注入一次；没有 document 时静默返回。 */
export function injectPetCss(): void {
  if (typeof document === 'undefined') return;
  if (document.querySelector('style[data-plugin-css="' + cssTag + '"]') !== null) return;
  const tag = document.createElement('style');
  tag.dataset.plugin = 'pet-xiaobai';
  tag.dataset.pluginCss = cssTag;
  tag.textContent = PET_CSS;
  document.head.appendChild(tag);
  if (PET_ALPHA_FIX_ENABLED) ensureAlphaFilter();
}
