/**
 * `app/widgets.ts` + `app/overlay.ts` 的单测。
 *
 * 用共享的假 DOM（`testing/fake-dom.ts`）：断言的是「节点怎么拼、回调怎么触发」，
 * 不是像素——像素归 `scripts/dev/settings-shot.mjs` 的九分区截图对比。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FakeNode, installFakeDom } from './testing/fake-dom.ts';

const dom = installFakeDom();
const widgets = await import('./widgets.ts');
const overlay = await import('./overlay.ts');
const core = await import('./core.ts');

/** 把假 DOM 的脏标记节点挂上，好断言 `markDirty` 的效果。 */
function registerDirtyBadge(): FakeNode {
  const badge = new FakeNode('span');
  badge.hidden = true;
  dom.byId.set('dirty', badge);
  return badge;
}

test('fieldRow：标签 + 控件 + 说明；没有说明就不出那一行', () => {
  const control = new FakeNode('input');
  const withHint = widgets.fieldRow('a', '标题', control as unknown as HTMLElement, '说明') as unknown as FakeNode;
  assert.equal(withHint.className, 'field');
  assert.equal(withHint.children.length, 3);
  assert.equal(withHint.children[0]?.tag, 'label');
  assert.equal(withHint.children[0]?.textContent, '标题');
  assert.equal(withHint.children[1], control);
  assert.equal(withHint.children[2]?.className, 'fieldHint');

  const withoutHint = widgets.fieldRow('b', '标题', control as unknown as HTMLElement) as unknown as FakeNode;
  assert.equal(withoutHint.children.length, 2);
});

test('textField：输入触发 onChange 与脏标记；secret 走 password', () => {
  const badge = registerDirtyBadge();
  const seen: string[] = [];
  const row = widgets.textField('apiKey', 'API 密钥', 'stored', (value) => seen.push(value), {
    secret: true,
    maxLength: 8192,
    placeholder: '留空保留',
    hint: '不会回显',
  }) as unknown as FakeNode;
  const input = row.children[1] as FakeNode;
  assert.equal(input.tag, 'input');
  assert.equal(input.type, 'password');
  assert.equal(input.autocomplete, 'new-password');
  assert.equal(input.maxLength, 8192);
  assert.equal(input.placeholder, '留空保留');

  input.value = 'new-key';
  input.fire('input');
  assert.deepEqual(seen, ['new-key']);
  assert.equal(badge.hidden, false, '改过值就要显示未保存标记');
});

test('numberField：空值与非法值不回写，合法值才回调', () => {
  registerDirtyBadge();
  const seen: number[] = [];
  const row = widgets.numberField('interval', '间隔', 300, (value) => seen.push(value), {
    min: 30,
    max: 3600,
    step: 30,
  }) as unknown as FakeNode;
  const wrap = row.children[1] as FakeNode;
  assert.equal(wrap.className, 'numberStepper');
  const input = wrap.children[1] as FakeNode;
  assert.equal(input.min, '30');
  assert.equal(input.max, '3600');
  assert.equal(input.step, '30');
  assert.equal(input.value, '300');

  for (const bad of ['', 'abc']) {
    input.value = bad;
    input.fire('input');
  }
  assert.deepEqual(seen, [], '空值/非数字不能回调');
  input.value = '600';
  input.fire('input');
  assert.deepEqual(seen, [600]);
});

test('toggleRow：勾选状态回传，标题与说明各就各位', () => {
  registerDirtyBadge();
  const seen: boolean[] = [];
  const row = widgets.toggleRow('notify', '系统通知', '对话完成时提醒', true, (value) =>
    seen.push(value),
  ) as unknown as FakeNode;
  const box = row.children[0] as FakeNode;
  assert.equal(box.checked, true);
  box.checked = false;
  box.fire('change');
  assert.deepEqual(seen, [false]);
  const text = row.children[1] as FakeNode;
  assert.equal(text.children[0]?.textContent, '系统通知');
  assert.equal(text.children[1]?.textContent, '对话完成时提醒');
});

test('card / button / tabButton：结构与可访问性属性', () => {
  const card = widgets.card('外观', '只影响设置页', [widgets.button('保存', () => undefined)]) as unknown as FakeNode;
  assert.equal(card.className, 'card');
  assert.equal(card.children[0]?.children[0]?.textContent, '外观');
  assert.equal(card.children[1]?.textContent, '只影响设置页');
  assert.equal(card.children[2]?.className, 'btn');

  let clicks = 0;
  const danger = widgets.button('删除', () => (clicks += 1), { danger: true }) as unknown as FakeNode;
  assert.equal(danger.className, 'btn ghost');
  danger.fire('click');
  assert.equal(clicks, 1);

  const tab = widgets.tabButton('设置', true, () => undefined) as unknown as FakeNode;
  assert.equal(tab.attributes.role, 'tab');
  assert.equal(tab.attributes['aria-selected'], 'true');
  assert.equal(
    (widgets.tabButton('宠物', false, () => undefined) as unknown as FakeNode).attributes['aria-selected'],
    'false',
  );
});

test('文案与数值助手', () => {
  assert.equal(widgets.cornerLabel('top-left'), '左上角');
  assert.equal(widgets.cornerLabel('bottom-right'), '右下角');
  assert.equal(widgets.displayLabel('web'), '仅浏览器（宠物页 /pet/）');
  assert.equal(widgets.displayLabel('both'), '两者都显示');
  assert.equal(widgets.displayLabel('nope'), '都不显示');
  assert.equal(widgets.clampNumber('42', 1, 10, 5), 10);
  assert.equal(widgets.clampNumber(0, 1, 10, 5), 1);
  assert.equal(widgets.clampNumber('abc', 1, 10, 5), 5);
});

test('selectField + createSelect：点开菜单、选中回写、脏标记', () => {
  registerDirtyBadge();
  const seen: string[] = [];
  const row = widgets.selectField(
    'voice',
    '音色',
    'a',
    [
      { value: 'a', label: '音色 A' },
      { value: 'b', label: '音色 B' },
    ],
    (value) => seen.push(value),
    '选一个音色',
  ) as unknown as FakeNode;
  const selectRoot = row.children[1] as FakeNode;
  const trigger = selectRoot.children[0] as FakeNode;
  assert.equal(selectRoot.className, 'select');
  assert.equal(trigger.className, 'selectTrigger');
  assert.equal(trigger.children[0]?.textContent, '音色 A', '初始值要画在选择器上');

  // 点开菜单：菜单挂到 body 上，当前项高亮
  trigger.fire('click');
  const menu = dom.body.children.find((node) => node.className === 'selectMenu');
  assert.ok(menu, '菜单应该挂到 body 上');
  assert.equal(trigger.attributes['aria-expanded'], 'true');
  // 菜单结构：[候选项A, 候选项B, 「没有匹配的模型」占位行]
  assert.equal(menu?.children[0]?.attributes['aria-selected'], 'true');
  assert.equal(menu?.children[1]?.attributes['aria-selected'], 'false');
  assert.equal(menu?.children[2]?.className, 'selectEmpty');

  // 选第二项：回调、选择器文案、脏标记、菜单收起
  menu?.children[1]?.fire('click');
  assert.deepEqual(seen, ['b']);
  assert.equal(trigger.children[0]?.textContent, '音色 B');
  assert.equal(trigger.attributes['aria-expanded'], 'false');
  assert.equal(dom.byId.get('dirty')?.hidden, false);
});

test('createSelect：只有一个候选时禁用触发按钮；setValue 不回调', () => {
  const seen: string[] = [];
  const handle = overlay.createSelect([{ value: 'only', label: '唯一' }], 'only', (value) => seen.push(value));
  const trigger = (handle.root as unknown as FakeNode).children[0] as FakeNode;
  assert.equal(trigger.disabled, true);
  handle.setValue('other');
  assert.equal(handle.getValue(), 'other');
  assert.deepEqual(seen, []);
  handle.setOptions([
    { value: 'only', label: '唯一' },
    { value: 'other', label: '另一个' },
  ]);
  assert.equal(trigger.disabled, false);
});

test('confirmDialog：确认返回 true，取消按钮返回 false', async () => {
  const ok = overlay.confirmDialog({ title: '覆盖保存', text: '会重建文件', confirmLabel: '覆盖' });
  const mask = dom.body.children[dom.body.children.length - 1] as FakeNode;
  const panel = mask.children[0] as FakeNode;
  const actions = panel.children[2] as FakeNode;
  actions.children[1]?.fire('click');
  assert.equal(await ok, true);
  assert.equal(dom.body.children.includes(mask), false, '确认后遮罩要移除');

  const denied = overlay.confirmDialog({ cancelLabel: '取消' });
  const mask2 = dom.body.children[dom.body.children.length - 1] as FakeNode;
  const actions2 = (mask2.children[0] as FakeNode).children[2] as FakeNode;
  actions2.children[0]?.fire('click');
  assert.equal(await denied, false);
});

test('closeMenu 幂等；core 的 make 不接受 HTML 字符串子节点', () => {
  overlay.closeMenu();
  overlay.closeMenu();
  const node = core.make('div', {}, ['<b>x</b>']) as unknown as FakeNode;
  const child = node.children[0] as FakeNode;
  assert.equal(child.tag, '#text', '字符串一律进文本节点，不会被当成标记');
  assert.equal(child.textContent, '<b>x</b>');
});

test('numberField：− / + 步进按 min/max 夹取；Shift/Option + 方向键一次 10 步', () => {
  registerDirtyBadge();
  const seen: number[] = [];
  const row = widgets.numberField('step-check', '间隔', 30, (value) => seen.push(value), {
    min: 30,
    max: 100,
    step: 10,
  }) as unknown as FakeNode;
  const wrap = row.children[1] as FakeNode;
  const [minus, input, plus] = wrap.children as FakeNode[];
  assert.equal(minus.tag, 'button');
  assert.equal(plus.tag, 'button');
  assert.equal(minus.textContent, '−');
  assert.equal(plus.textContent, '+');

  minus.fire('click');
  assert.deepEqual(seen, [], '已在最小值时点减号不触发改动');
  plus.fire('click');
  assert.deepEqual(seen, [40]);
  assert.equal(input.value, '40');

  input.fire('keydown', { key: 'ArrowUp', shiftKey: true, altKey: false, preventDefault() {} });
  assert.deepEqual(seen, [40, 100], 'Shift + ↑ 一次 10 步并夹到上限');
  plus.fire('click');
  assert.deepEqual(seen, [40, 100], '已在最大值时点加号不触发改动');
  input.fire('keydown', { key: 'ArrowDown', shiftKey: false, altKey: true, preventDefault() {} });
  assert.equal(seen[seen.length - 1], 30, 'Option/Alt + ↓ 一次 10 步并夹到下限');
});
