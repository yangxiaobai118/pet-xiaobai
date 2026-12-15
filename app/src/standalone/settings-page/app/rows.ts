/**
 * 面板共用的行 / 卡小部件与格式化助手（A1 迁移：从 `script/overview.ts` 顶部拆出来的真模块）。
 *
 * 这些是「十三个面板里有十个都要用」的地基：状态胶囊、图标行、统计卡、整块替换、格式化时间与名称。
 * 只造 DOM 与算文案，不碰网络与状态。
 * @module pet-xiaobai/src/standalone/settings-page/app/rows
 */

import { make, type MakeChild } from './core.ts';

/** 状态胶囊三档。 */
export type BadgeKind = 'ok' | 'warn' | 'off';

/** 状态胶囊：圆点 + 文案。 */
export function badge(kind: BadgeKind, text: string): HTMLElement {
  return make('span', { class: 'badge ' + kind }, [make('span', { class: 'badgeDot' }), make('span', { text })]);
}

/**
 * 一行「图标 + 标题/说明 + 右侧状态」。
 *
 * @param icon - 左侧图标字形。
 * @param title - 主标题。
 * @param desc - 副说明。
 * @param state - 右侧状态节点（通常是 {@link badge}）。
 * @param extraClass - 额外类名；`wrapRow` 用来放开长说明（不省略号）。
 */
export function rowItem(icon: string, title: string, desc: string, state: MakeChild, extraClass?: string): HTMLElement {
  return make('div', { class: 'rowItem' + (extraClass ? ' ' + extraClass : '') }, [
    make('span', { class: 'rowIcon', text: icon }),
    make('div', { class: 'rowMain' }, [
      make('span', { class: 'rowTitle', text: title }),
      make('span', { class: 'rowDesc', text: desc }),
    ]),
    state,
  ]);
}

/** 一张统计卡：小标签 + 主值 + 说明。 */
export function statCard(label: string, value: string, hint?: string): HTMLElement {
  return make('div', { class: 'card statCard' }, [
    make('p', { class: 'statLabel', text: label }),
    make('p', { class: 'statValue', text: value }),
    hint ? make('p', { class: 'statHint', text: hint }) : null,
  ]);
}

/**
 * 把子节点整体换掉。
 *
 * 不用 `replaceChildren`：测试替身没有它（旧片段里也是这个理由）。
 *
 * @param host - 目标容器；null 时什么都不做。
 * @param kids - 新子节点，假值（null/false/undefined）会被过滤。
 */
export function mount(host: HTMLElement | null, kids: readonly MakeChild[]): void {
  if (!host) return;
  host.textContent = '';
  const nodes = kids
    .filter((kid): kid is Exclude<MakeChild, null | undefined | false> => Boolean(kid))
    .map((kid) => (kid instanceof Node ? kid : document.createTextNode(String(kid))));
  host.append(...nodes);
}

/**
 * 空状态：一行说明 + 可选主按钮（P0 的空态 CTA，说明与行动按钮放同一处）。
 *
 * @param text - 说明文案。
 * @param action - 可选的行动按钮（文案 + 点击回调）。
 * @returns 空状态容器。
 */
export function emptyState(
  text: string,
  action?: { readonly label: string; readonly onClick: () => void },
): HTMLElement {
  return make('div', { class: 'emptyState' }, [
    make('p', { class: 'empty', text }),
    action
      ? make('button', { class: 'btn primary', type: 'button', text: action.label, onclick: action.onClick })
      : null,
  ]);
}

/** 一张带标题的卡，内部再挂子节点。 */
export function cardWith(title: string, hint: string | null | undefined, kids?: readonly MakeChild[]): HTMLElement {
  const head: MakeChild[] = [
    make('div', { class: 'cardHead' }, [make('h2', { class: 'cardTitle', text: title })]),
    hint ? make('p', { class: 'cardHint', text: hint }) : null,
  ];
  return make('div', { class: 'card' }, head.concat(kids ?? []));
}

/** 这张卡当前是否展开（重画后沿用）；没有记录时回落到调用方给的默认值。 */
const foldOpenState = new Map<string, boolean>();

/** 展开箭头：比文字三角更清楚，也更像系统设置里的 disclosure chevron。 */
export function chevronSvg(className = 'foldChevron'): SVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', 'M6.5 3.5 14 10l-7.5 6.5');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.8');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

/**
 * 可折叠卡片（P1，全设置页共用）：`<details class="card foldCard">` + 标题/说明摘要行。
 * 参考 Apple HIG disclosure / WinUI SettingsExpander：默认只显示标题与一句说明，点开才看内容。
 *
 * @param title - 卡片标题。
 * @param hint - 折叠时也能看到的一句说明。
 * @param kids - 展开后的内容。
 * @param opts - `open: true` 时默认展开（例如当前有待处理事项）。
 */
export function foldCard(
  title: string,
  hint: string | null | undefined,
  kids?: readonly MakeChild[],
  opts: { readonly open?: boolean } = {},
): HTMLElement {
  // 同标题的卡片在重画后记住用户的展开状态（例如点一次刷新不应该把刚打开的表单收起来）。
  const remembered = foldOpenState.get(title);
  const open = remembered === undefined ? opts.open === true : remembered;
  return make(
    'details',
    {
      class: 'card foldCard',
      ...(open ? { open: 'open' } : {}),
      ontoggle: (event: Event) => {
        const node = event.currentTarget as HTMLDetailsElement | null;
        if (node) foldOpenState.set(title, node.open);
      },
    },
    [
      make('summary', { class: 'foldSummary' }, [
        make('span', { class: 'foldText' }, [
          make('span', { class: 'foldTitle', text: title }),
          hint ? make('span', { class: 'foldDesc', text: hint }) : null,
        ]),
        chevronSvg(),
      ]),
      make('div', { class: 'foldBody' }, kids ?? []),
    ],
  );
}

/** 相对时间：给「最近一条」这类字段用，比裸时间戳好读。 */
export function sinceText(ts: unknown): string {
  const value = Number(ts) || 0;
  if (value <= 0) return '—';
  const diff = Date.now() - value;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return String(Math.round(diff / 60_000)) + ' 分钟前';
  if (diff < 86_400_000) return String(Math.round(diff / 3_600_000)) + ' 小时前';
  return String(Math.round(diff / 86_400_000)) + ' 天前';
}

/** 在目录里按 id 找展示名；找不到原样回 id（不猜）。服务商目录用 label，其余用 name。 */
export function nameIn(list: unknown, id: unknown): string {
  if (!Array.isArray(list) || !id) return '';
  const hit = (list as readonly { id?: unknown; name?: unknown; label?: unknown }[]).find(
    (item) => item && item.id === id,
  );
  if (!hit) return String(id);
  const name = typeof hit.name === 'string' ? hit.name : '';
  const label = typeof hit.label === 'string' ? hit.label : '';
  return name || label || String(id);
}
