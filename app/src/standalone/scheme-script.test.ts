/**
 * 首屏 scheme.js：把 data-scheme-pref 解析成 data-scheme（light / dark），system 跟随
 * prefers-color-scheme 并监听变化——CSS 只认 data-scheme，避免先闪一帧浅色。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

import { schemeScript } from './settings-page.ts';

interface FakeRoot {
  attrs: Record<string, string>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
}

/** 在沙箱里跑一遍首屏脚本；返回根节点属性、媒体查询开关与触发监听器的方式。 */
function run(pref: string, dark: boolean): { attrs: Record<string, string>; setDark(value: boolean): void } {
  const attrs: Record<string, string> = { 'data-scheme-pref': pref };
  let matches = dark;
  let listener: (() => void) | null = null;
  const root: FakeRoot = {
    attrs,
    getAttribute: (name) => attrs[name] ?? null,
    setAttribute: (name, value) => {
      attrs[name] = String(value);
    },
  };
  const window = {
    matchMedia: () => ({
      get matches() {
        return matches;
      },
      addEventListener: (_event: string, callback: () => void) => {
        listener = callback;
      },
    }),
  };
  runInNewContext(schemeScript, { document: { documentElement: root }, window });
  return {
    attrs,
    setDark(value: boolean) {
      matches = value;
      listener?.();
    },
  };
}

test('scheme.js：light / dark 固定解析，system 跟随系统并可实时响应变化', () => {
  assert.equal(run('light', true).attrs['data-scheme'], 'light');
  assert.equal(run('dark', false).attrs['data-scheme'], 'dark');

  const system = run('system', false);
  assert.equal(system.attrs['data-scheme'], 'light');
  system.setDark(true);
  assert.equal(system.attrs['data-scheme'], 'dark', '系统切深色时同步');
  system.setDark(false);
  assert.equal(system.attrs['data-scheme'], 'light');

  assert.equal(run('bogus', true).attrs['data-scheme'], 'light', '未知偏好回落浅色');
});
