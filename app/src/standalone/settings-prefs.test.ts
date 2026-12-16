/**
 * 设置页界面偏好（settings-prefs.json）：合法分区读写、非法输入拒绝、损坏文件回落。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { isSettingsTab, readSettingsPrefsAt, writeSettingsPrefsAt } from './settings-prefs.ts';

test('偏好：九个分区白名单、写入后读回、非法输入不落盘、坏 JSON 回落空对象', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pet-xiaobai-prefs-'));
  const file = join(dir, 'settings-prefs.json');
  try {
    assert.equal(isSettingsTab('model'), true);
    assert.equal(isSettingsTab('settings'), true);
    assert.equal(isSettingsTab('nope'), false);
    assert.equal(isSettingsTab(3), false);
    assert.deepEqual(readSettingsPrefsAt(file), {}, '文件不存在当没有');

    assert.deepEqual(writeSettingsPrefsAt(file, { tab: 'model' }), { ok: true, tab: 'model' });
    assert.deepEqual(readSettingsPrefsAt(file), { tab: 'model' });
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).tab, 'model');

    const bad = writeSettingsPrefsAt(file, { tab: '../../etc' });
    assert.equal(bad.ok, false);
    assert.deepEqual(readSettingsPrefsAt(file), { tab: 'model' }, '非法输入不覆盖旧值');

    writeFileSync(file, '{broken', 'utf8');
    assert.deepEqual(readSettingsPrefsAt(file), {}, '损坏文件按没有偏好处理');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
