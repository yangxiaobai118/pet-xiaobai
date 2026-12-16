/**
 * 设置页表单控件（A1 迁移：`script/widgets.ts` 的真模块版）。
 *
 * 只造 DOM 并把编辑回调交回调用方，不持有状态、不发请求——状态归各面板。
 * 所有文本都走 `textContent`，页面里不拼 HTML 字符串，避免配置值被当成标记执行。
 * @module pet-xiaobai/src/standalone/settings-page/app/widgets
 */

import { make, markDirty, type MakeChild } from './core.ts';
import { createSelect, type SelectOption } from './overlay.ts';

/** 文本 / 数字输入框的可选项。 */
export interface InputOptions {
  readonly maxLength?: number;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly readOnly?: boolean;
  readonly secret?: boolean;
  readonly hint?: string;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
}

/** 按钮的可选项。 */
export interface ButtonOptions {
  readonly danger?: boolean;
}

/** 一行「标签 + 控件 + 说明」。 */
export function fieldRow(id: string, label: string, control: HTMLElement | SVGElement, hint?: string): HTMLElement {
  return make('div', { class: 'field' }, [
    make('label', { for: id, text: label }),
    control,
    hint ? make('p', { class: 'fieldHint', text: hint }) : null,
  ]);
}

/** 文本输入框 + 标签。 */
export function textField(
  id: string,
  label: string,
  value: string,
  onChange: (value: string) => void,
  opts?: InputOptions,
): HTMLElement {
  const input = make('input', { type: 'text', id, value });
  if (opts && opts.maxLength) input.maxLength = opts.maxLength;
  if (opts && opts.disabled) input.disabled = true;
  if (opts && opts.placeholder) input.placeholder = opts.placeholder;
  if (opts && opts.secret) {
    input.type = 'password';
    input.autocomplete = 'new-password';
  }
  input.addEventListener('input', () => {
    onChange(input.value);
    markDirty(true);
  });
  return fieldRow(id, label, input, opts && opts.hint);
}

/** 数字输入框 + 标签（空值与非法值不回写，避免把输入清成 0）。 */
export function numberField(
  id: string,
  label: string,
  value: number,
  onChange: (value: number) => void,
  opts?: InputOptions,
): HTMLElement {
  const input = make('input', { type: 'number', id, value: String(value) });
  if (opts) {
    if (opts.min !== undefined) input.min = String(opts.min);
    if (opts.max !== undefined) input.max = String(opts.max);
    if (opts.step !== undefined) input.step = String(opts.step);
    if (opts.disabled) input.disabled = true;
    if (opts.readOnly) {
      input.readOnly = true;
      input.tabIndex = -1;
    }
  }
  input.addEventListener('input', () => {
    const parsed = Number(input.value);
    if (input.value === '' || !Number.isFinite(parsed)) return;
    onChange(parsed);
    markDirty(true);
  });
  // 数字框配 − / + 步进按钮；Shift 或 Option(Alt) 一次走 10 步（与键盘 ↑↓ 配合）。
  const locked = !!(opts && (opts.disabled || opts.readOnly));
  const stepBy = (direction: number, big: boolean): void => {
    if (locked) return;
    const rawStep = Number(input.step);
    const step = Number.isFinite(rawStep) && rawStep > 0 ? rawStep : 1;
    const rawCurrent = Number(input.value);
    const current =
      input.value === '' || !Number.isFinite(rawCurrent)
        ? input.min !== '' && Number.isFinite(Number(input.min))
          ? Number(input.min)
          : 0
        : rawCurrent;
    let next = current + direction * step * (big ? 10 : 1);
    const decimals = Math.min(6, (String(step).split('.')[1] ?? '').length + (big ? 1 : 0));
    next = Number(next.toFixed(decimals));
    if (input.min !== '' && Number.isFinite(Number(input.min))) next = Math.max(Number(input.min), next);
    if (input.max !== '' && Number.isFinite(Number(input.max))) next = Math.min(Number(input.max), next);
    input.value = String(next);
    if (next === current) return;
    onChange(next);
    markDirty(true);
  };
  const minus = make('button', {
    class: 'btn stepBtn',
    type: 'button',
    text: '−',
    'aria-label': '减少' + label,
    disabled: locked,
  });
  const plus = make('button', {
    class: 'btn stepBtn',
    type: 'button',
    text: '+',
    'aria-label': '增加' + label,
    disabled: locked,
  });
  minus.addEventListener('click', () => stepBy(-1, false));
  plus.addEventListener('click', () => stepBy(1, false));
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    // 不按修饰键时交给 type=number 的原生步进；带 Shift/Alt 时一次走 10 步。
    if (!event.shiftKey && !event.altKey) return;
    event.preventDefault();
    stepBy(event.key === 'ArrowUp' ? 1 : -1, true);
  });
  return fieldRow(id, label, make('div', { class: 'numberStepper' }, [minus, input, plus]), opts && opts.hint);
}

/** 下拉选择 + 标签（选择器实现见 overlay 的 createSelect）。 */
export function selectField(
  id: string,
  label: string,
  value: string,
  options: readonly SelectOption[],
  onChange: (value: string) => void,
  hint?: string,
): HTMLElement {
  const select = createSelect(options, value, (picked) => {
    onChange(picked);
    markDirty(true);
  });
  select.root.id = id;
  const labelId = id + '-label';
  select.root.firstElementChild?.setAttribute('aria-labelledby', labelId);
  return make('div', { class: 'field' }, [
    make('span', { class: 'fieldLabel', id: labelId, text: label }),
    select.root,
    hint ? make('p', { class: 'fieldHint', text: hint }) : null,
  ]);
}

/** 勾选行（标题 + 说明）。 */
export function toggleRow(
  id: string,
  title: string,
  hint: string | null | undefined,
  checked: boolean,
  onChange: (checked: boolean) => void,
): HTMLElement {
  const box = make('input', { type: 'checkbox', id, checked });
  box.addEventListener('change', () => {
    onChange(box.checked);
    markDirty(true);
  });
  return make('label', { class: 'rowCheck' }, [
    box,
    make('span', { class: 'rowCheckText' }, [
      make('span', { class: 'rowCheckTitle', text: title }),
      hint ? make('span', { class: 'rowCheckHint', text: hint }) : null,
    ]),
  ]);
}

/** 一张带标题的卡。 */
export function card(title: string, hint: string | null | undefined, kids?: readonly MakeChild[]): HTMLElement {
  const head: MakeChild[] = [
    make('div', { class: 'cardHead' }, [make('h2', { class: 'cardTitle', text: title })]),
    hint ? make('p', { class: 'cardHint', text: hint }) : null,
  ];
  return make('div', { class: 'card' }, head.concat(kids ?? []));
}

/** 普通按钮；`danger` 走危险样式。 */
export function button(text: string, onClick: () => void, opts?: ButtonOptions): HTMLButtonElement {
  const node = make('button', { type: 'button', class: opts && opts.danger ? 'btn ghost' : 'btn', text });
  node.addEventListener('click', onClick);
  return node;
}

/** 分区页签。 */
export function tabButton(text: string, selected: boolean, onClick: () => void): HTMLButtonElement {
  const node = make('button', { type: 'button', class: 'tab', text });
  node.setAttribute('role', 'tab');
  node.setAttribute('aria-selected', selected ? 'true' : 'false');
  node.addEventListener('click', onClick);
  return node;
}

/** 停靠角落的中文名。 */
export function cornerLabel(corner: string): string {
  if (corner === 'top-left') return '左上角';
  if (corner === 'top-right') return '右上角';
  if (corner === 'bottom-left') return '左下角';
  return '右下角';
}

/**
 * 显示位置的文案。
 *
 * 独立应用的「浏览器」端就是它自己提供的宠物页 /pet/（没有 DSH 那样的宿主页面）；
 * 只写「仅浏览器」而不说清是哪个页面，用户会以为宠物该出现在任意网页里。
 */
export function displayLabel(display: string): string {
  if (display === 'web') return '仅浏览器（宠物页 /pet/）';
  if (display === 'desktop') return '仅桌面小窗';
  if (display === 'both') return '两者都显示';
  return '都不显示';
}

/** 把任意输入夹到 `[min, max]`；非法值用 `fallback`。 */
export function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}
