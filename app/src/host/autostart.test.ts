/**
 * 独立模式开机自启的单元测试：三个平台各走一遍「读状态 → 打开 → 关掉」，不碰真实启动项。
 *
 * 验收关注三点：① 写进去的命令行里可执行文件与入口都在且带引号；② 关掉只删自己那条；
 * ③ 平台命令失败（值不存在）不当作错误——幂等。
 *
 * 跑法：node --experimental-strip-types --test src/host/autostart.test.ts
 */
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { AUTOSTART_NAME, createAutostart } from './autostart.ts';

let home = '';

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'pet-autostart-'));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

describe('Linux：XDG autostart 文件', () => {
  test('打开写 .desktop，关掉删掉，且幂等', () => {
    const autostart = createAutostart({
      platform: 'linux',
      home,
      execPath: '/usr/bin/node',
      entry: '/opt/pet/lib/standalone.js',
    });
    assert.equal(autostart.state().enabled, false);

    const enabled = autostart.enable();
    assert.equal(enabled.enabled, true);
    const file = join(home, '.config', 'autostart', AUTOSTART_NAME + '.desktop');
    assert.equal(existsSync(file), true);
    const text = readFileSync(file, 'utf8');
    assert.match(text, /^\[Desktop Entry\]/);
    assert.match(text, /Exec="\/usr\/bin\/node" "\/opt\/pet\/lib\/standalone\.js"/);

    assert.equal(autostart.enable().enabled, true, '重复打开是幂等的');
    assert.equal(autostart.disable().enabled, false);
    assert.equal(existsSync(file), false);
    assert.equal(autostart.disable().enabled, false, '已经关着再关也不报错');
  });
});

describe('macOS：LaunchAgent plist', () => {
  test('打开写 plist（RunAtLoad + 参数数组），关掉删掉', () => {
    const autostart = createAutostart({
      platform: 'darwin',
      home,
      execPath: '/Applications/pet-xiaobai',
      entry: '',
    });
    assert.equal(autostart.enable().enabled, true);
    const file = join(home, 'Library', 'LaunchAgents', 'com.' + AUTOSTART_NAME + '.standalone.plist');
    const text = readFileSync(file, 'utf8');
    assert.match(text, /<key>RunAtLoad<\/key><true\/>/);
    assert.match(text, /<string>\/Applications\/pet-xiaobai<\/string>/);
    assert.equal(autostart.disable().enabled, false);
    assert.equal(existsSync(file), false);
  });
});

describe('Windows：HKCU Run 值', () => {
  /** 记录 reg 调用并按脚本回话的假执行器。 */
  function fakeReg(state: { value?: string }) {
    const calls: string[][] = [];
    const run = (file: string, args: readonly string[]): string => {
      calls.push([file, ...args]);
      assert.equal(file, 'reg');
      if (args[0] === 'query') {
        if (state.value === undefined) throw new Error('value not found');
        return '    ' + AUTOSTART_NAME + '    REG_SZ    ' + state.value + '\n';
      }
      if (args[0] === 'add') {
        // /d <命令> /f
        const index = args.indexOf('/d');
        state.value = String(args[index + 1] ?? '');
        return '';
      }
      if (args[0] === 'delete') {
        if (state.value === undefined) throw new Error('value not found');
        state.value = undefined;
        return '';
      }
      throw new Error('未知 reg 子命令：' + String(args[0]));
    };
    return { calls, run, state };
  }

  test('打开写 Run 值（命令行带引号），关掉删值；值不存在时关掉不抛', () => {
    const reg = fakeReg({});
    const autostart = createAutostart({
      platform: 'win32',
      execPath: 'C:\\Program Files\\nodejs\\node.exe',
      entry: 'C:\\pet\\lib\\standalone.js',
      run: reg.run,
    });
    assert.equal(autostart.state().enabled, false, '值不存在时按关闭');

    const enabled = autostart.enable();
    assert.equal(enabled.enabled, true);
    assert.equal(
      reg.state.value,
      '"C:\\Program Files\\nodejs\\node.exe" "C:\\pet\\lib\\standalone.js"',
      '路径带空格也必须带引号',
    );
    const add = reg.calls.find((call) => call[1] === 'add');
    assert.deepEqual(add?.slice(2, 7), [
      'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
      '/v',
      AUTOSTART_NAME,
      '/t',
      'REG_SZ',
    ]);

    assert.equal(autostart.disable().enabled, false);
    assert.equal(reg.state.value, undefined);
    assert.equal(autostart.disable().enabled, false, '再关一次也不抛（值本来就不存在）');
  });
});

describe('拿不到可执行文件路径时明确说不支持', () => {
  test('execPath 为空 → supported:false，且打开/关闭什么都不做', () => {
    const autostart = createAutostart({ platform: 'linux', home, execPath: '', entry: '' });
    const state = autostart.state();
    assert.equal(state.supported, false);
    assert.match(String(state.message), /可执行文件/);
    assert.equal(autostart.enable().supported, false);
    assert.equal(existsSync(join(home, '.config', 'autostart', AUTOSTART_NAME + '.desktop')), false);
  });
});
