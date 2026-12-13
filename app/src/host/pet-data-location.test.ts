/**
 * 数据位置开关的单测：标记的存在与否就是唯一状态，读写错了会让配置与日志分叉到两个目录。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DATA_DIR_ENV,
  appDataDir,
  currentPetDataDir,
  isLocalDataEnabled,
  localMarkerPath,
  migrateLegacyDataDir,
  resolveStartupDataDir,
  setLocalDataEnabled,
} from './pet-data-location.ts';

/** 建一个临时目录并在结束时删除。 */
function withTempDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'pet-xiaobai-location-'));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('本地数据目录开关 —— 标记即状态', () => {
  test('未建标记：不启用，标记路径落在本地目录下', () => {
    withTempDir((dir) => {
      assert.equal(isLocalDataEnabled(dir), false);
      assert.equal(localMarkerPath(dir), join(dir, '.enabled'));
    });
  });

  test('开启：建出目录与标记，再次读取为启用', () => {
    withTempDir((dir) => {
      const local = join(dir, 'data');
      setLocalDataEnabled(local, true);
      assert.equal(isLocalDataEnabled(local), true);
      assert.ok(existsSync(local), '本地目录应该已创建');
    });
  });

  test('关闭：只删标记，本地目录里已有的数据原样保留', () => {
    withTempDir((dir) => {
      setLocalDataEnabled(dir, true);
      const kept = join(dir, 'main-config.jsonc');
      writeFileSync(kept, '{}', 'utf8');
      setLocalDataEnabled(dir, false);
      assert.equal(isLocalDataEnabled(dir), false);
      assert.equal(readFileSync(kept, 'utf8'), '{}', '关闭开关不得删除用户数据');
    });
  });

  test('关闭一个从未开启的目录：幂等，不抛错', () => {
    withTempDir((dir) => {
      setLocalDataEnabled(dir, false);
      assert.equal(isLocalDataEnabled(dir), false);
    });
  });

  test('目录不可建：抛错且不留下标记', () => {
    withTempDir((dir) => {
      const occupied = join(dir, 'data');
      writeFileSync(occupied, 'not a directory', 'utf8');
      assert.throws(() => setLocalDataEnabled(occupied, true), /数据目录不可用/);
      assert.equal(isLocalDataEnabled(occupied), false);
    });
  });
});

describe('appDataDir —— 各平台的产品数据根', () => {
  test('Windows：%APPDATA% 下，不碰用户主目录里的 .dsh', () => {
    assert.equal(
      appDataDir({ APPDATA: 'C:/Users/me/AppData/Roaming', USERPROFILE: 'C:/Users/me' } as never, 'win32'),
      join('C:/Users/me/AppData/Roaming', 'independent-ai-pet'),
    );
  });

  test('Windows 缺 APPDATA：回落到 %USERPROFILE%/AppData/Roaming', () => {
    assert.equal(
      appDataDir({ USERPROFILE: 'C:/Users/me' } as never, 'win32'),
      join('C:/Users/me', 'AppData', 'Roaming', 'independent-ai-pet'),
    );
  });

  test('macOS：Application Support 下', () => {
    assert.equal(
      appDataDir({ HOME: '/Users/me' } as never, 'darwin'),
      join('/Users/me', 'Library', 'Application Support', 'independent-ai-pet'),
    );
  });

  test('Linux：优先 XDG_DATA_HOME，缺省 ~/.local/share', () => {
    assert.equal(
      appDataDir({ HOME: '/home/me', XDG_DATA_HOME: '/x/data' } as never, 'linux'),
      join('/x/data', 'independent-ai-pet'),
    );
    assert.equal(
      appDataDir({ HOME: '/home/me' } as never, 'linux'),
      join('/home/me', '.local', 'share', 'independent-ai-pet'),
    );
  });
});

describe('resolveStartupDataDir —— 标记决定本次启动读哪个目录', () => {
  test('标记不存在：回落到产品数据目录（不再落在 DSH 主目录下）', () => {
    withTempDir((dir) => {
      const resolved = resolveStartupDataDir(join(dir, 'data'));
      assert.equal(resolved, appDataDir());
      assert.equal(resolved.includes(join('.dsh', 'pet-xiaobai')), false, '不得回落到 DSH 目录');
    });
  });

  test('标记存在：用本地目录', () => {
    withTempDir((dir) => {
      const local = join(dir, 'data');
      setLocalDataEnabled(local, true);
      assert.equal(resolveStartupDataDir(local), local);
    });
  });
});

describe('migrateLegacyDataDir —— 一次性搬迁，绝不覆盖、绝不删源', () => {
  test('源存在且目标为空：复制过去，源保留', () => {
    withTempDir((dir) => {
      const legacy = join(dir, 'legacy');
      const target = join(dir, 'target');
      mkdirSync(legacy, { recursive: true });
      writeFileSync(join(legacy, 'main-config.jsonc'), '{"a":1}', 'utf8');
      mkdirSync(join(legacy, 'pet'), { recursive: true });
      writeFileSync(join(legacy, 'pet', 'a.png'), 'x', 'utf8');
      assert.equal(migrateLegacyDataDir(legacy, target), 'migrated');
      assert.equal(readFileSync(join(target, 'main-config.jsonc'), 'utf8'), '{"a":1}');
      assert.equal(readFileSync(join(target, 'pet', 'a.png'), 'utf8'), 'x');
      assert.equal(existsSync(join(legacy, 'main-config.jsonc')), true, '源目录必须保留');
    });
  });

  test('目标已有内容：跳过，不覆盖用户正在用的配置', () => {
    withTempDir((dir) => {
      const legacy = join(dir, 'legacy');
      const target = join(dir, 'target');
      mkdirSync(legacy, { recursive: true });
      mkdirSync(target, { recursive: true });
      writeFileSync(join(legacy, 'main-config.jsonc'), 'old', 'utf8');
      writeFileSync(join(target, 'main-config.jsonc'), 'new', 'utf8');
      assert.equal(migrateLegacyDataDir(legacy, target), 'skipped');
      assert.equal(readFileSync(join(target, 'main-config.jsonc'), 'utf8'), 'new');
    });
  });

  test('源不存在：跳过（新装用户没有旧目录）', () => {
    withTempDir((dir) => {
      assert.equal(migrateLegacyDataDir(join(dir, 'nope'), join(dir, 'target')), 'skipped');
    });
  });

  test('源与目标同一个目录：跳过，不做自我复制', () => {
    withTempDir((dir) => {
      assert.equal(migrateLegacyDataDir(dir, dir), 'skipped');
    });
  });
});

describe('currentPetDataDir —— 环境变量优先，否则默认目录', () => {
  test('未设覆盖：回落到 <home>/pet-xiaobai', () => {
    const saved = process.env[DATA_DIR_ENV];
    delete process.env[DATA_DIR_ENV];
    try {
      assert.equal(currentPetDataDir('/home/.dsh'), join('/home/.dsh', 'pet-xiaobai'));
    } finally {
      if (saved !== undefined) process.env[DATA_DIR_ENV] = saved;
    }
  });

  test('设了覆盖：原样返回，不再拼默认子目录', () => {
    const saved = process.env[DATA_DIR_ENV];
    process.env[DATA_DIR_ENV] = join('/opt', 'pet-xiaobai', 'data');
    try {
      assert.equal(currentPetDataDir('/home/.dsh'), join('/opt', 'pet-xiaobai', 'data'));
    } finally {
      if (saved === undefined) delete process.env[DATA_DIR_ENV];
      else process.env[DATA_DIR_ENV] = saved;
    }
  });
});
