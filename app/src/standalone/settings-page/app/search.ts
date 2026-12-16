/**
 * 设置页搜索（P1）：Ctrl/⌘+K 聚焦；跨九个分区搜分区名、卡片标题、行标题与字段标签。
 *
 * 结果是一层下拉列表；点一条会切到对应分区、展开所属折叠卡并滚到目标，短暂描边高亮。
 * 每次输入现扫 DOM（面板是按需重画的，不能用启动时建死的索引）。
 * @module pet-xiaobai/src/standalone/settings-page/app/search
 */
import { byId, make } from './core.ts';
import { mount } from './rows.ts';

/** 一条可搜索的设置项。 */
export interface SettingsSearchHit {
  /** 所属分区 id（`data-tab`）。 */
  readonly tab: string;
  /** 分区标题（首页 / 模型 / 设置…）。 */
  readonly tabTitle: string;
  /** 命中的卡片标题 / 行标题 / 字段标签原文。 */
  readonly title: string;
  /** 卡片说明、行说明或字段提示，用来补充命中。 */
  readonly hint: string;
  /** 所在折叠卡 / 卡片的标题；空串表示它就在分区根上。 */
  readonly card: string;
  readonly kind: 'tab' | 'card' | 'item';
}

/** 一行文字压成搜索比较用的形态（折叠空白、去首尾）。 */
function clean(value: string | null | undefined): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 节点文字（缺节点时为空串）。 */
function textOf(node: Element | null): string {
  return clean(node?.textContent ?? '');
}

/**
 * 过滤并排序搜索结果。
 *
 * 排名：标题完全相等 → 标题前缀 → 标题包含 → 分区名包含 → 说明包含 → 卡片标题包含；
 * 同级保持 DOM 顺序。空查询不返回结果。
 *
 * @param hits - 现扫出来的全部候选。
 * @param query - 用户输入（大小写不敏感）。
 * @param limit - 最多返回多少条。
 * @returns 按相关度排序的命中。
 */
export function filterSettingsHits(hits: readonly SettingsSearchHit[], query: string, limit = 24): SettingsSearchHit[] {
  const needle = clean(query).toLowerCase();
  if (needle === '') return [];
  const ranked: { hit: SettingsSearchHit; rank: number; index: number }[] = [];
  hits.forEach((hit, index) => {
    const title = hit.title.toLowerCase();
    const tab = hit.tabTitle.toLowerCase();
    const hint = hit.hint.toLowerCase();
    const card = hit.card.toLowerCase();
    let rank = -1;
    if (title === needle) rank = 0;
    else if (title.startsWith(needle)) rank = 1;
    else if (title.includes(needle)) rank = 2;
    else if (tab.includes(needle)) rank = 3;
    else if (hint.includes(needle)) rank = 4;
    else if (card.includes(needle)) rank = 5;
    if (rank >= 0) ranked.push({ hit, rank, index });
  });
  ranked.sort((a, b) => a.rank - b.rank || a.index - b.index);
  return ranked.slice(0, limit).map((one) => one.hit);
}

/**
 * 扫描整页可搜索项（九个分区都在 DOM 里，隐藏分区的卡片也能被搜到）。
 *
 * @param doc - 文档对象；缺省用全局 `document`（测试可注入假 DOM）。
 * @returns 去重后的候选项，保持分区与 DOM 顺序。
 */
export function collectSettingsHits(doc: Document = document): SettingsSearchHit[] {
  const out: SettingsSearchHit[] = [];
  const seen = new Set<string>();
  const push = (
    tab: string,
    tabTitle: string,
    rawTitle: string,
    rawHint: string,
    rawCard: string,
    kind: SettingsSearchHit['kind'],
  ): void => {
    const title = clean(rawTitle);
    if (title === '' || title.length > 100) return;
    const hint = clean(rawHint);
    const card = clean(rawCard);
    const key = [tab, kind, card, title, hint].join('\u0000');
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ tab, tabTitle, title, hint, card, kind });
  };

  const tabTitles = new Map<string, string>();
  for (const cell of Array.from(doc.querySelectorAll<HTMLElement>('[data-tab]'))) {
    const tab = cell.dataset.tab ?? '';
    const tabTitle = clean(cell.dataset.title ?? textOf(cell));
    if (tab === '' || tabTitle === '') continue;
    tabTitles.set(tab, tabTitle);
    push(tab, tabTitle, tabTitle, '分区', '', 'tab');
  }

  for (const panel of Array.from(doc.querySelectorAll<HTMLElement>('.panel'))) {
    const panelId = panel.id ?? '';
    if (!panelId.startsWith('panel-')) continue;
    const tab = panelId.slice('panel-'.length);
    const tabTitle = tabTitles.get(tab) ?? tab;

    // 卡片标题：折叠卡用 foldTitle，普通卡用 cardTitle；说明取各自的第一段 hint。
    for (const titleNode of Array.from(panel.querySelectorAll<HTMLElement>('.foldTitle, .cardTitle'))) {
      const holder = titleNode.closest('details.foldCard, .card') as HTMLElement | null;
      const hintNode = holder?.querySelector('.foldDesc, .cardHint') ?? null;
      push(tab, tabTitle, textOf(titleNode), textOf(hintNode), textOf(titleNode), 'card');
    }

    // 行标题 / 开关标题 / 工具名 / 字段标签。
    const itemNodes = Array.from(
      panel.querySelectorAll<HTMLElement>('.rowTitle, .rowCheckTitle, .toolName, .field > label, .fieldLabel'),
    );
    for (const node of itemNodes) {
      let hint = '';
      if (node.classList.contains('rowTitle')) {
        const main = node.closest('.rowMain') as HTMLElement | null;
        hint = textOf(main?.querySelector('.rowDesc') ?? null);
      } else if (node.classList.contains('rowCheckTitle')) {
        const wrap = node.closest('.rowCheckText') as HTMLElement | null;
        hint = textOf(wrap?.querySelector('.rowCheckHint') ?? null);
      } else if (node.classList.contains('toolName')) {
        const head = node.closest('.toolHead') as HTMLElement | null;
        hint = clean(head?.getAttribute('title') ?? '');
      }
      const holder = node.closest('details.foldCard, .card') as HTMLElement | null;
      const cardTitleNode = holder?.querySelector('.foldTitle, .cardTitle') ?? null;
      push(tab, tabTitle, textOf(node), hint, textOf(cardTitleNode), 'item');
    }
  }
  return out;
}

/** 把匹配到的子串包成 `<mark>`（不拼 HTML 字符串）。 */
function appendHighlighted(parent: HTMLElement, text: string, query: string): void {
  const needle = clean(query).toLowerCase();
  if (needle === '') {
    parent.append(text);
    return;
  }
  const lower = text.toLowerCase();
  let cursor = 0;
  let found = lower.indexOf(needle, cursor);
  while (found >= 0) {
    if (found > cursor) parent.append(text.slice(cursor, found));
    parent.append(make('mark', { text: text.slice(found, found + needle.length) }));
    cursor = found + needle.length;
    found = lower.indexOf(needle, cursor);
  }
  if (cursor < text.length) parent.append(text.slice(cursor));
}

/** 展开目标所在的折叠卡（点 summary 走原生 toggle，顺带写进折叠状态记忆）。 */
function openAround(node: HTMLElement): void {
  let cursor: HTMLElement | null = node;
  while (cursor) {
    if (cursor.tagName === 'DETAILS') {
      const details = cursor as HTMLDetailsElement;
      if (!details.open) {
        const summary = details.querySelector('summary');
        if (summary instanceof HTMLElement) summary.click();
        else details.open = true;
      }
      return;
    }
    cursor = cursor.parentElement;
  }
}

/** 定位分区面板。 */
function panelOf(tab: string): HTMLElement | null {
  return byId('panel-' + tab);
}

/** 按标题找卡片标题节点。 */
function findCardTitle(panel: HTMLElement, card: string): HTMLElement | null {
  const wanted = clean(card);
  if (wanted === '') return null;
  return (
    Array.from(panel.querySelectorAll<HTMLElement>('.foldTitle, .cardTitle')).find((node) => textOf(node) === wanted) ??
    null
  );
}

/** 切完分区后展开卡片、滚到目标并短暂描边。 */
function revealHit(hit: SettingsSearchHit): void {
  const panel = panelOf(hit.tab);
  if (!panel) return;
  if (hit.kind === 'tab') {
    const scroller = panel.querySelector('.scroll') as HTMLElement | null;
    if (scroller && typeof scroller.scrollTo === 'function') scroller.scrollTo({ top: 0 });
    return;
  }
  const selector = '.foldTitle, .cardTitle, .rowTitle, .rowCheckTitle, .toolName, .field > label, .fieldLabel';
  const candidates = Array.from(panel.querySelectorAll<HTMLElement>(selector));
  let target: HTMLElement | null;
  if (hit.kind === 'card') {
    target = findCardTitle(panel, hit.title);
  } else {
    const cardNode = hit.card === '' ? null : findCardTitle(panel, hit.card);
    const withinCard = cardNode
      ? candidates.filter((node) => cardNode.closest('.card, details.foldCard')?.contains(node))
      : [];
    target = (withinCard.length > 0 ? withinCard : candidates).find((node) => textOf(node) === hit.title) ?? null;
  }
  if (!target) target = hit.card === '' ? null : findCardTitle(panel, hit.card);
  if (target) openAround(target);
  else if (hit.card !== '') {
    const cardNode = findCardTitle(panel, hit.card);
    if (cardNode) openAround(cardNode);
  }
  const scrollTarget = target ?? (hit.card === '' ? null : findCardTitle(panel, hit.card));
  if (!scrollTarget) return;
  if (typeof scrollTarget.scrollIntoView === 'function') {
    scrollTarget.scrollIntoView({ block: 'center', inline: 'nearest' });
  }
  scrollTarget.classList.add('searchFlash');
  window.setTimeout(() => scrollTarget.classList.remove('searchFlash'), 1800);
}

/**
 * 给顶栏搜索框接线（boot 调用一次）。
 *
 * @param selectTab - 已有分区切换函数（boot 注入，避免与 boot 互相 import）。
 */
export function installSettingsSearch(selectTab: (tab: string) => void): void {
  const input = byId('settings-search') as HTMLInputElement | null;
  const results = byId('settings-search-results');
  const box = byId('settings-search-box');
  if (!input || !results || !box) return;

  let current: SettingsSearchHit[] = [];
  let active = -1;

  const close = (): void => {
    results.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    mount(results, []);
    current = [];
    active = -1;
  };

  const choose = (hit: SettingsSearchHit | undefined): void => {
    if (!hit) return;
    input.value = '';
    close();
    input.blur();
    selectTab(hit.tab);
    // 等新面板显示 / 异步数据落位后再展开卡片并滚动；找不到时下次进分区仍可手动展开。
    window.setTimeout(() => revealHit(hit), 40);
  };

  const setActive = (next: number): void => {
    const items = Array.from(results.querySelectorAll<HTMLElement>('.searchItem'));
    if (items.length === 0) {
      active = -1;
      return;
    }
    active = (next + items.length) % items.length;
    items.forEach((node, index) => {
      const on = index === active;
      node.classList.toggle('active', on);
      node.setAttribute('aria-selected', on ? 'true' : 'false');
      if (on && typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'nearest' });
    });
  };

  const render = (): void => {
    const query = clean(input.value);
    if (query === '') {
      close();
      return;
    }
    current = filterSettingsHits(collectSettingsHits(), query);
    active = current.length > 0 ? 0 : -1;
    results.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    if (current.length === 0) {
      mount(results, [make('div', { class: 'searchEmpty', text: '没有找到匹配的设置' })]);
      return;
    }
    const nodes = current.map((hit, index) => {
      const title = make('span', { class: 'searchItemTitle' });
      appendHighlighted(title, hit.title, query);
      const head = make('span', { class: 'searchItemHead' }, [
        make('span', { class: 'searchItemTab', text: hit.tabTitle }),
        title,
      ]);
      const hint = make('span', { class: 'searchItemHint' });
      appendHighlighted(hint, hit.hint || hit.card || hit.tabTitle, query);
      const item = make(
        'button',
        {
          type: 'button',
          class: 'searchItem' + (index === 0 ? ' active' : ''),
          role: 'option',
          'aria-selected': index === 0 ? 'true' : 'false',
        },
        [head, hint],
      );
      item.addEventListener('click', () => choose(hit));
      return item;
    });
    mount(results, nodes);
  };

  input.addEventListener('input', render);
  input.addEventListener('focus', () => {
    if (clean(input.value) !== '') render();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive(active + 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive(active - 1);
    } else if (event.key === 'Enter') {
      if (current.length > 0) event.preventDefault();
      choose(active >= 0 ? current[active] : undefined);
    } else if (event.key === 'Escape') {
      input.value = '';
      close();
      input.blur();
    }
  });

  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      input.focus();
      if (typeof input.select === 'function') input.select();
    }
  });
  document.addEventListener('click', (event) => {
    const target = event.target as Node | null;
    if (target && typeof box.contains === 'function' && box.contains(target)) return;
    if (!results.hidden) close();
  });
}
