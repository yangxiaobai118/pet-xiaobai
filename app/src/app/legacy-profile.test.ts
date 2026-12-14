/**
 * 产品改名之后「旧 Electron profile 的加密主密钥」的接管契约。
 *
 * 钉住四件事：只在当前主密钥确实读不出配置时才动、只拷 `Local State`、换之前留备份、
 * 说得清为什么动（原因要能直接进启动日志）。真实事故：产品名 dsh-pet → pet-xiaobai 后
 * userData 换目录，safeStorage 主密钥跟着换，用户保存的 API 密钥文件全部解不开。
 *
 * 跑法：node --experimental-strip-types --test src/app/legacy-profile.test.ts
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { adoptLegacyProfileKey, readProfileMasterKey } from './legacy-profile.ts';

/** 造两个 profile 目录（旧版 dsh-pet + 当前 pet-xiaobai），各自带一份 Local State。 */
function harness(options: { legacyKey?: string; currentKey?: string } = {}) {
  const appData = mkdtempSync(join(tmpdir(), 'legacy-profile-'));
  const legacyDir = join(appData, 'dsh-pet');
  const userData = join(appData, 'pet-xiaobai');
  mkdirSync(legacyDir, { recursive: true });
  mkdirSync(userData, { recursive: true });
  const legacyKey = 'legacyKey' in options ? options.legacyKey : 'KEY-OLD';
  const currentKey = 'currentKey' in options ? options.currentKey : 'KEY-NEW';
  if (legacyKey !== undefined) {
    writeFileSync(join(legacyDir, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: legacyKey } }), 'utf8');
  }
  if (currentKey !== undefined) {
    writeFileSync(join(userData, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: currentKey } }), 'utf8');
  }
  return {
    appData,
    legacyDir,
    userData,
    cleanup: () => rmSync(appData, { recursive: true, force: true }),
  };
}

describe('readProfileMasterKey', () => {
  test('读得出 os_crypt.encrypted_key', () => {
    const h = harness();
    try {
      assert.equal(readProfileMasterKey(h.legacyDir), 'KEY-OLD');
    } finally {
      h.cleanup();
    }
  });

  test('文件缺失 / 坏 JSON / 没有该字段：一律 undefined，不抛', () => {
    const dir = mkdtempSync(join(tmpdir(), 'legacy-profile-bad-'));
    try {
      assert.equal(readProfileMasterKey(dir), undefined, '文件缺失');
      writeFileSync(join(dir, 'Local State'), '{不是 JSON', 'utf8');
      assert.equal(readProfileMasterKey(dir), undefined, '坏 JSON');
      writeFileSync(join(dir, 'Local State'), JSON.stringify({ os_crypt: {} }), 'utf8');
      assert.equal(readProfileMasterKey(dir), undefined, '字段缺失');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('adoptLegacyProfileKey', () => {
  test('当前主密钥读不出配置：接管旧主密钥、备份新的、要求重启', () => {
    const h = harness();
    try {
      const out = adoptLegacyProfileKey({
        appData: h.appData,
        userData: h.userData,
        probe: 'unreadable',
        now: new Date('2026-12-14T01:02:03.456Z'),
      });
      assert.equal(out.action, 'adopted');
      assert.equal(out.restart, true);
      assert.equal(readProfileMasterKey(h.userData), 'KEY-OLD', '当前 profile 现在用的是旧主密钥');
      const backup = join(h.userData, 'Local State.before-legacy-2026-12-14T01-02-03-456Z');
      assert.equal(existsSync(backup), true, '换之前留备份');
      assert.match(readFileSync(backup, 'utf8'), /KEY-NEW/);
      assert.match(out.reason, /旧 profile/);
    } finally {
      h.cleanup();
    }
  });

  test('只有被隔离的文件（broken-only）：同样接管——密钥可能就锁在那份文件里', () => {
    const h = harness();
    try {
      const out = adoptLegacyProfileKey({ appData: h.appData, userData: h.userData, probe: 'broken-only' });
      assert.equal(out.action, 'adopted');
      assert.equal(out.restart, true);
    } finally {
      h.cleanup();
    }
  });

  test('当前配置读得出来：不动主密钥（换主密钥是不可逆操作）', () => {
    const h = harness();
    try {
      const out = adoptLegacyProfileKey({ appData: h.appData, userData: h.userData, probe: 'ok' });
      assert.equal(out.action, 'kept');
      assert.equal(out.restart, false);
      assert.equal(readProfileMasterKey(h.userData), 'KEY-NEW');
      assert.deepEqual(
        readdirSync(h.userData).filter((name) => name.includes('before-legacy')),
        [],
        '没动就不该留备份',
      );
    } finally {
      h.cleanup();
    }
  });

  test('根本没有配置文件：不动', () => {
    const h = harness();
    try {
      const out = adoptLegacyProfileKey({ appData: h.appData, userData: h.userData, probe: 'absent' });
      assert.equal(out.action, 'kept');
      assert.equal(readProfileMasterKey(h.userData), 'KEY-NEW');
    } finally {
      h.cleanup();
    }
  });

  test('旧 profile 不存在 / 没有主密钥：跳过，不抛', () => {
    const h = harness({ legacyKey: undefined });
    try {
      const out = adoptLegacyProfileKey({ appData: h.appData, userData: h.userData, probe: 'unreadable' });
      assert.equal(out.action, 'skipped');
      assert.equal(out.restart, false);
      assert.equal(readProfileMasterKey(h.userData), 'KEY-NEW');
    } finally {
      h.cleanup();
    }
  });

  test('当前已经是旧主密钥（重启后的第二趟）：不再动，不会再重启', () => {
    const h = harness({ legacyKey: 'SAME', currentKey: 'SAME' });
    try {
      const out = adoptLegacyProfileKey({ appData: h.appData, userData: h.userData, probe: 'broken-only' });
      assert.equal(out.action, 'kept');
      assert.equal(out.restart, false);
      assert.match(out.reason, /已经是旧版本那把/);
    } finally {
      h.cleanup();
    }
  });

  test('当前 profile 目录就是旧目录（没改名）：跳过', () => {
    const h = harness();
    try {
      const out = adoptLegacyProfileKey({
        appData: h.appData,
        userData: h.legacyDir,
        probe: 'unreadable',
      });
      assert.equal(out.action, 'skipped');
      assert.match(out.reason, /同一个目录/);
    } finally {
      h.cleanup();
    }
  });
});
