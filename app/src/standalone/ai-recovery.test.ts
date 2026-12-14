/**
 * 桌面应用「密钥文件读不出来」的兜底契约：只改名、不删除、只碰这一个文件、失败不抛。
 *
 * 跑法：node --experimental-strip-types --test src/standalone/ai-recovery.test.ts
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import {
  AI_SETTINGS_FILE,
  listBrokenAiSettings,
  probeAiSettings,
  quarantineBrokenAiSettings,
  restoreBrokenAiSettings,
} from './ai-recovery.ts';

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

describe('restoreBrokenAiSettings', () => {
  test('解得开就恢复成正式配置：返回原文件名，正式文件就位、被隔离那份不再占位', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-recovery-restore-'));
    try {
      const broken = AI_SETTINGS_FILE + '.broken-2026-12-13T17-01-02-846Z';
      writeFileSync(join(dir, broken), '{"cipher":"x","data":"y"}', 'utf8');
      const restored = await restoreBrokenAiSettings(dir, async () => ({ value: {} }));
      assert.equal(restored, broken);
      assert.equal(existsSync(join(dir, AI_SETTINGS_FILE)), true, '成了正式配置');
      assert.equal(existsSync(join(dir, broken)), false, '被隔离的那份不再留');
      assert.equal(readFileSync(join(dir, AI_SETTINGS_FILE), 'utf8'), '{"cipher":"x","data":"y"}');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('最新的先试；最新的解不开就试更早的，解不开的原样放回', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-recovery-restore2-'));
    try {
      const older = AI_SETTINGS_FILE + '.broken-2026-01-01T00-00-00-000Z';
      const newer = AI_SETTINGS_FILE + '.broken-2026-02-01T00-00-00-000Z';
      writeFileSync(join(dir, older), '{"cipher":"old","data":"y"}', 'utf8');
      writeFileSync(join(dir, newer), '{"cipher":"new","data":"y"}', 'utf8');
      const tries: string[] = [];
      const restored = await restoreBrokenAiSettings(dir, async () => {
        const now = readFileSync(join(dir, AI_SETTINGS_FILE), 'utf8');
        tries.push(now.includes('"new"') ? 'newest' : 'older');
        if (now.includes('"new"')) throw new Error('decrypt-failed');
        return { value: {} };
      });
      assert.deepEqual(tries, ['newest', 'older'], '新的先试');
      assert.equal(restored, older);
      assert.equal(existsSync(join(dir, newer)), true, '解不开的那份放回原名');
      assert.match(readFileSync(join(dir, newer), 'utf8'), /"new"/);
      assert.match(readFileSync(join(dir, AI_SETTINGS_FILE), 'utf8'), /"old"/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('已经有正式配置：不动被隔离的文件', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-recovery-restore3-'));
    try {
      writeFileSync(join(dir, AI_SETTINGS_FILE), '{"ok":1}', 'utf8');
      writeFileSync(join(dir, AI_SETTINGS_FILE + '.broken-2026-01-01'), '{"old":1}', 'utf8');
      let called = 0;
      const restored = await restoreBrokenAiSettings(dir, async () => {
        called += 1;
        return { value: {} };
      });
      assert.equal(restored, undefined);
      assert.equal(called, 0, '有正式配置时不该去试探');
      assert.equal(existsSync(join(dir, AI_SETTINGS_FILE + '.broken-2026-01-01')), true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('一个都解不开：全部放回原名，不留正式文件', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-recovery-restore4-'));
    try {
      writeFileSync(join(dir, AI_SETTINGS_FILE + '.broken-2026-01-01'), '{}', 'utf8');
      const restored = await restoreBrokenAiSettings(dir, async () => {
        throw new Error('decrypt-failed');
      });
      assert.equal(restored, undefined);
      assert.equal(existsSync(join(dir, AI_SETTINGS_FILE)), false);
      assert.equal(existsSync(join(dir, AI_SETTINGS_FILE + '.broken-2026-01-01')), true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('probeAiSettings', () => {
  test('什么都没存 → absent', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ai-probe-absent-'));
    try {
      assert.equal(await probeAiSettings(home), 'absent');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('有正式文件且读得出来 → ok；解不开 → unreadable', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ai-probe-'));
    const dataDir = join(home, 'pet-xiaobai');
    try {
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(join(dataDir, AI_SETTINGS_FILE), '{"model":"x"}', 'utf8');
      assert.equal(await probeAiSettings(home), 'ok', '明文配置直接可读');
      // 密文 + 只会抛的解密接缝 = 解不开
      writeFileSync(
        join(dataDir, AI_SETTINGS_FILE),
        JSON.stringify({ format: 'pet-xiaobai-secret', version: 2, cipher: 'c', data: 'xx' }),
        'utf8',
      );
      const failing = {
        id: 'c',
        encrypt: (plain: string) => plain,
        decrypt: async (): Promise<string> => {
          throw new Error('nope');
        },
      };
      assert.equal(await probeAiSettings(home, failing), 'unreadable');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('正式文件不在但有被隔离的 → broken-only', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ai-probe-broken-'));
    const dataDir = join(home, 'pet-xiaobai');
    try {
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(join(dataDir, AI_SETTINGS_FILE + '.broken-2026-01-01'), '{}', 'utf8');
      assert.equal(await probeAiSettings(home), 'broken-only');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
