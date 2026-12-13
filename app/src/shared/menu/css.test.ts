/**
 * 菜单主题 CSS 的不变量：液态玻璃在没有 backdrop-filter 的平台必须退成纯色。
 *
 * 背景：玻璃面板是半透明 + 模糊；不支持模糊时保留半透明会露出底下的宠物与页面，
 * 文字对比度也会掉。设置页的玻璃降级已有覆盖，菜单这份必须同口径。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { MENU_CSS } from './css.ts';

describe('MENU_CSS —— 液态玻璃降级', () => {
  test('不支持 backdrop-filter 时菜单列退成高不透明度纯色', () => {
    assert.match(
      MENU_CSS,
      /@supports not \(\(backdrop-filter:blur\(1px\)\) or \(-webkit-backdrop-filter:blur\(1px\)\)\)/,
    );
    assert.match(MENU_CSS, /\[data-appearance=glass\] \.pet-xiaobai-menu-column\{background:#ffffffd9\}/);
  });
});
