/**
 * 自绘的弹窗与下拉选择器（A1 迁移：`script/overlay.ts` 的真模块版）。
 *
 * 两者都挂在 body 上并用 fixed 定位，避免被面板的滚动容器裁掉；关闭路径统一走 capture 监听，
 * 打开新菜单前一定先关掉旧的。选择器不持有业务状态，值由调用方的 onChange 收走。
 * 需要搜索的菜单（上百个模型）在顶部固定一个输入框，过滤只影响可见项，不改变候选顺序。
 *
 * 与旧片段的行为**逐字对齐**：本模块只是把同一份代码从字符串变成可类型检查、可单测的模块。
 * @module pet-xiaobai/src/standalone/settings-page/app/overlay
 */

import { make } from './core.ts';

/** 当前打开着的菜单的关闭函数；同一时刻只允许一个。 */
let openMenu: (() => void) | null = null;

/** 关掉当前打开的菜单（没有就什么都不做）。 */
export function closeMenu(): void {
  if (!openMenu) return;
  const dispose = openMenu;
  openMenu = null;
  dispose();
}

/** 下拉右侧的小箭头。 */
export function chevron(): SVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', 'selectChevron');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', 'M4 6.5 8 10.5 12 6.5');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.4');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

/**
 * 把菜单摆到触发按钮下方（下面放不开就翻到上方）。
 *
 * @param menu - 菜单根节点。
 * @param trigger - 触发按钮。
 * @param widthOf - 对齐宽度的参照元素；缺省与 trigger 同宽（触发按钮比菜单窄的组合框用它）。
 */
export function placeMenu(menu: HTMLElement, trigger: HTMLElement, widthOf?: HTMLElement | null): void {
  const rect = trigger.getBoundingClientRect();
  const span = widthOf ? widthOf.getBoundingClientRect() : rect;
  const below = window.innerHeight - rect.bottom;
  const height = Math.min(260, Math.max(120, below > 200 ? below - 16 : rect.top - 16));
  menu.style.left = Math.round(span.left) + 'px';
  menu.style.width = Math.round(span.width) + 'px';
  menu.style.maxHeight = Math.round(height) + 'px';
  if (below > 200 || rect.top < 220) menu.style.top = Math.round(rect.bottom + 4) + 'px';
  else menu.style.top = Math.round(rect.top - height - 4) + 'px';
}

/** 下拉候选项：`group` 相同的连续项会插一条分组标题。 */
export interface SelectOption {
  readonly value: string;
  readonly label: string;
  readonly group?: string;
}

/** 菜单里的一项（渲染节点 + 它的值）。 */
interface MenuItem {
  node: HTMLLIElement;
  value: string;
}

/**
 * 打开一个下拉菜单。
 *
 * @param trigger - 触发按钮，用来定位、判断「点外面」与标记展开状态。
 * @param options - 候选项。
 * @param current - 当前值（决定初始高亮）。
 * @param onPick - 选中回调。
 * @param widthOf - 菜单对齐宽度的参照元素；缺省与 trigger 同宽。
 * @param search - 搜索框占位文案；给出时菜单顶部固定一个过滤输入框。
 */
export function openSelectMenu(
  trigger: HTMLButtonElement,
  options: readonly SelectOption[],
  current: string,
  onPick: (value: string) => void,
  widthOf?: HTMLElement | null,
  search?: string,
): void {
  closeMenu();
  const menu = make('ul', { class: 'selectMenu' });
  menu.setAttribute('role', 'listbox');
  const items: MenuItem[] = [];
  // 分组标题只是分隔行：不进 items，键盘索引与高亮完全不受影响
  let prevGroup: string | undefined;
  // 搜索框必须先插进菜单，再插候选项，保证它固定在最上面
  let searchInput: HTMLInputElement | null = null;
  if (search) {
    const row = make('li', { class: 'selectSearchRow' });
    row.setAttribute('role', 'presentation');
    searchInput = make('input', { type: 'search', class: 'selectSearch', placeholder: search });
    searchInput.setAttribute('aria-label', search);
    row.append(searchInput);
    menu.append(row);
  }
  for (const option of options) {
    if (option.group && option.group !== prevGroup) {
      const title = make('li', { class: 'selectGroup', text: option.group });
      title.setAttribute('role', 'presentation');
      menu.append(title);
      prevGroup = option.group;
    }
    const item = make('li', { class: 'selectItem', text: option.label });
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', option.value === current ? 'true' : 'false');
    item.addEventListener('click', () => pick(option.value));
    menu.append(item);
    items.push({ node: item, value: option.value });
  }
  // 过滤后一个都不剩时的说明行；没有搜索框时永远隐藏
  const emptyRow = make('li', { class: 'selectEmpty', text: '没有匹配的模型' });
  emptyRow.setAttribute('role', 'presentation');
  emptyRow.hidden = true;
  menu.append(emptyRow);
  document.body.append(menu);
  placeMenu(menu, trigger, widthOf);
  trigger.setAttribute('aria-expanded', 'true');
  // 可见项：没有搜索框时就是全部；过滤后只留命中的那些
  let visible: MenuItem[] = items.slice();
  let active = 0;
  const start = visible.findIndex((entry) => entry.value === current);
  highlight(start < 0 ? 0 : start);

  function highlight(index: number): void {
    if (visible.length === 0) {
      active = 0;
      return;
    }
    active = (index + visible.length) % visible.length;
    visible.forEach((entry, position) => {
      const on = position === active;
      entry.node.classList.toggle('active', on);
      if (on) entry.node.scrollIntoView({ block: 'nearest' });
    });
  }

  function applyFilter(): void {
    const query = searchInput ? searchInput.value.trim().toLowerCase() : '';
    visible = [];
    for (const entry of items) {
      // 命中判定用渲染出来的文字：id 与显示名都在里面，搜哪个都行
      const hit = query === '' || (entry.node.textContent ?? '').toLowerCase().indexOf(query) >= 0;
      entry.node.hidden = !hit;
      if (hit) visible.push(entry);
    }
    // 搜索期间分组标题只会挡路，有查询词时一并藏起来
    for (const title of menu.querySelectorAll<HTMLElement>('.selectGroup')) title.hidden = query !== '';
    emptyRow.hidden = visible.length > 0;
    highlight(0);
  }

  function pick(value: string): void {
    dispose();
    onPick(value);
  }

  function onKey(event: KeyboardEvent): void {
    // 搜索框里的空格是输入，不能被当成「选中当前项」
    const inSearch = searchInput !== null && event.target === searchInput;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      dispose();
      trigger.focus();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      highlight(active + (event.key === 'ArrowDown' ? 1 : -1));
    } else if (event.key === ' ' && inSearch) {
      // 交给输入框
    } else if (event.key === 'Enter' || event.key === ' ') {
      const currentEntry = visible[active];
      if (visible.length === 0 || !currentEntry) return;
      event.preventDefault();
      pick(currentEntry.value);
      trigger.focus();
    } else if (event.key === 'Tab') {
      dispose();
    }
  }

  function onPointer(event: Event): void {
    const target = event.target as Node | null;
    if (menu.contains(target) || trigger.contains(target)) return;
    dispose();
  }

  function onReflow(): void {
    placeMenu(menu, trigger, widthOf);
  }

  function dispose(): void {
    if (!menu.isConnected) return;
    menu.remove();
    trigger.setAttribute('aria-expanded', 'false');
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('pointerdown', onPointer, true);
    window.removeEventListener('scroll', onReflow, true);
    window.removeEventListener('resize', onReflow);
    if (openMenu === dispose) openMenu = null;
  }

  document.addEventListener('keydown', onKey as EventListener, true);
  document.addEventListener('pointerdown', onPointer, true);
  window.addEventListener('scroll', onReflow, true);
  window.addEventListener('resize', onReflow);
  openMenu = dispose;
  if (searchInput) {
    searchInput.addEventListener('input', applyFilter);
    searchInput.focus();
  }
}

/** 下拉选择器的句柄：根节点、读写当前值、替换候选项。 */
export interface SelectHandle {
  readonly root: HTMLElement;
  getValue(): string;
  setValue(next: string): void;
  setOptions(next: readonly SelectOption[]): void;
  redraw(): void;
}

/**
 * 造一个下拉选择器。
 *
 * @param initialOptions - 候选项。
 * @param value - 初始值。
 * @param onChange - 用户选择后回调。
 * @returns 根节点与读写当前值、替换选项的方法。
 */
export function createSelect(
  initialOptions: readonly SelectOption[],
  value: string,
  onChange: (value: string) => void,
): SelectHandle {
  const root = make('div', { class: 'select' });
  const trigger = make('button', { type: 'button', class: 'selectTrigger' });
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  const label = make('span', { class: 'selectValue' });
  trigger.append(label, chevron());
  root.append(trigger);
  let options = initialOptions;
  let current = value;

  function paint(): void {
    const hit = options.find((option) => option.value === current);
    label.textContent = hit ? hit.label : current;
    trigger.disabled = options.length <= 1;
  }

  trigger.addEventListener('click', () => {
    if (openMenu) {
      closeMenu();
      return;
    }
    openSelectMenu(trigger, options, current, (picked) => {
      current = picked;
      paint();
      onChange(picked);
    });
  });

  paint();
  return {
    root,
    getValue: () => current,
    setValue: (next: string) => {
      current = next;
      paint();
    },
    setOptions: (next: readonly SelectOption[]) => {
      options = next;
      paint();
    },
    redraw: paint,
  };
}

/** 确认框参数。`cancelLabel: null` 表示只提示、不给取消。 */
export interface ConfirmOptions {
  readonly title?: string;
  readonly text?: string;
  readonly confirmLabel?: string;
  readonly cancelLabel?: string | null;
  readonly danger?: boolean;
}

/**
 * 弹出确认框。
 *
 * @param options - 标题、正文、按钮文案与是否危险操作。
 * @returns 用户确认时为 true。
 */
export function confirmDialog(options?: ConfirmOptions): Promise<boolean> {
  const config = options ?? {};
  return new Promise<boolean>((resolve) => {
    const mask = make('div', { class: 'dialogMask' });
    const panel = make('div', { class: 'dialog' });
    panel.setAttribute('role', 'alertdialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-label', config.title || '确认');
    const text = make('p', { class: 'dialogText', text: config.text || '' });
    // cancelLabel 传 null 表示只提示、不给取消：用于「不能删除最后一只」这类纯说明。
    const cancel =
      config.cancelLabel === null
        ? null
        : make('button', { type: 'button', class: 'btn', text: config.cancelLabel || '取消' });
    const confirm = make('button', {
      type: 'button',
      class: 'btn ' + (config.danger ? 'danger' : 'primary'),
      text: config.confirmLabel || '确定',
    });
    const actions = make('div', { class: 'dialogActions' }, cancel ? [cancel, confirm] : [confirm]);
    panel.append(make('h2', { class: 'dialogTitle', text: config.title || '确认' }), text, actions);
    mask.append(panel);
    document.body.append(mask);

    function close(result: boolean): void {
      document.removeEventListener('keydown', onKey as EventListener, true);
      mask.remove();
      resolve(result);
    }

    function onKey(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close(false);
        return;
      }
      if (event.key !== 'Tab' || !cancel) return;
      event.preventDefault();
      (document.activeElement === confirm ? cancel : confirm).focus();
    }

    if (cancel) cancel.addEventListener('click', () => close(false));
    confirm.addEventListener('click', () => close(true));
    mask.addEventListener('pointerdown', (event) => {
      if (event.target === mask) close(false);
    });
    document.addEventListener('keydown', onKey as EventListener, true);
    confirm.focus();
  });
}
