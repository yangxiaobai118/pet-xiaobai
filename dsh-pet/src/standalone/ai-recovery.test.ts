/**
 * 桌面应用「密钥文件读不出来」的兜底契约：只改名、不删除、只碰这一个文件、失败不抛。
 *
 * 跑法：node --experimental-strip-types --test src/standalone/ai-recovery.test.ts
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { AI_SETTINGS_FILE, listBrokenAiSettings, quarantineBrokenAiSettings } from './ai-recovery.ts';

/** 造一份带密钥文件的临时数据根。 */
function harness(content = '{"format":"pet-xiaobai-secret"}'): { dir: string; file: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'ai-recovery-'));
  const file = join(dir, AI_SETTINGS_FILE);
  writeFileSync(file, content, 'utf8');
  return { dir, file, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

describe('quarantineBrokenAiSettings', () => {
  test('改名成 .broken-<时间戳>：原文件消失、内容原样保留、返回新路径', () => {
    const h = harness('{"cipher":"electron-safe-storage-v1","data":"xx"}');
    try {
      const moved = quarantineBrokenAiSettings(h.dir, new Date('2026-12-13T01:02:03.456Z'));
      assert.equal(moved, h.file + '.broken-2026-12-13T01-02-03-456Z');
      assert.equal(existsSync(h.file), false, '原文件不再占位');
      assert.equal(existsSync(String(moved)), true);
      assert.equal(readFileSync(String(moved), 'utf8'), '{"cipher":"electron-safe-storage-v1","data":"xx"}');
    } finally {
      h.cleanup();
    }
  });

  test('没有密钥文件：返回 undefined，不抛', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-recovery-empty-'));
    try {
      assert.equal(quarantineBrokenAiSettings(dir), undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('只碰这一个文件：同目录的其它文件原样不动；第二次调用返回 undefined', () => {
    const h = harness();
    const other = join(h.dir, 'main-config.jsonc');
    writeFileSync(other, '{"pets":[]}', 'utf8');
    try {
      assert.ok(quarantineBrokenAiSettings(h.dir) !== undefined);
      assert.equal(existsSync(other), true);
      assert.equal(readFileSync(other, 'utf8'), '{"pets":[]}');
      assert.equal(quarantineBrokenAiSettings(h.dir), undefined, '已经搬过一次，不再重复');
    } finally {
      h.cleanup();
    }
  });

  test('文件名里的时间戳不含 Windows 不允许的冒号', () => {
    const h = harness();
    try {
      const moved = String(quarantineBrokenAiSettings(h.dir));
      const name = moved.slice(h.dir.length + 1);
      assert.equal(name.includes(':'), false, name);
    } finally {
      h.cleanup();
    }
  });
});

describe('listBrokenAiSettings', () => {
  test('只列隔离出来的密钥文件，按名字排序，其它文件不混进来', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-recovery-list-'));
    try {
      writeFileSync(join(dir, AI_SETTINGS_FILE + '.broken-2026-01-02'), '{}', 'utf8');
      writeFileSync(join(dir, AI_SETTINGS_FILE + '.broken-2026-01-01'), '{}', 'utf8');
      writeFileSync(join(dir, 'main-config.jsonc'), '{}', 'utf8');
      assert.deepEqual(listBrokenAiSettings(dir), [
        AI_SETTINGS_FILE + '.broken-2026-01-01',
        AI_SETTINGS_FILE + '.broken-2026-01-02',
      ]);
      assert.deepEqual(listBrokenAiSettings(dir, 1), [AI_SETTINGS_FILE + '.broken-2026-01-01']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('目录不存在时回空数组，不抛', () => {
    assert.deepEqual(listBrokenAiSettings(join(tmpdir(), 'no-such-dir-for-ai-recovery-' + String(Date.now()))), []);
  });
});
