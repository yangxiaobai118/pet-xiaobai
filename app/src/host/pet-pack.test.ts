/**
 * 宠物包（导出 / 导入）的单元测试：文件布局、覆盖与回收、清单不可信时的拒绝路径。
 *
 * 验收关注四点：① 一套文件宠物（配置 + 表情包 + 动画 + 角色图）能原样导出再导回；
 * ② 目标已存在时**不**动现有文件，除非显式覆盖，且覆盖前旧那套进了回收目录；
 * ③ 清单不可信：路径逃逸、缺文件、非普通文件、超上限一律拒，坏包不静默消失；
 * ④ 包目录与素材根都当路径片段校验（分隔符、`..`）。
 *
 * 跑法：node --experimental-strip-types --test src/host/pet-pack.test.ts
 */
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import {
  createPetPackStore,
  MAX_PACK_FILES,
  PET_PACK_KIND,
  PET_PACK_MANIFEST,
  PET_PACK_SCHEMA,
  PetPackConflictError,
} from './pet-pack.ts';
import type { PetPackStore } from './pet-pack.ts';

/** 固定时间：包目录名要可断言（`<素材根>-YYYYMMDD-HHMMSS`）。 */
const NOW = Date.UTC(2024, 0, 2, 3, 4, 5);

let root = '';
let petDir = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pet-pack-'));
  petDir = join(root, 'pet');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** 造一套文件宠物：配置 + 表情包目录 + 角色图。 */
function seedPet(entry = 'weather-pack', ext = '.json'): void {
  mkdirSync(petDir, { recursive: true });
  writeFileSync(join(petDir, entry + '-config' + ext), JSON.stringify({ pets: [{ id: 'wx', name: '天气' }] }), 'utf8');
  mkdirSync(join(petDir, entry + '-memes'), { recursive: true });
  writeFileSync(join(petDir, entry + '-memes', 'happy.png'), Buffer.alloc(4, 1));
  writeFileSync(join(petDir, entry + '-character.png'), Buffer.alloc(3, 2));
}

/** 在包目录里塞一份手写清单（用来构造不可信的包）。 */
function writePack(name: string, manifest: unknown): string {
  const dir = join(root, 'pet-packs', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, PET_PACK_MANIFEST), JSON.stringify(manifest), 'utf8');
  return dir;
}

const makeStore = (warned: string[] = []): PetPackStore =>
  createPetPackStore({ root, petDir, now: () => NOW, log: { warn: (message) => warned.push(message) } });

describe('导出', () => {
  test('把配置、表情包与角色图打进一个包，并写清单', () => {
    seedPet();
    const store = makeStore();
    const pack = store.create('weather-pack');

    assert.equal(pack.name, 'weather-pack-20240102-030405');
    assert.equal(pack.entry, 'weather-pack');
    assert.equal(pack.files, 3);
    assert.equal(pack.bytes, 4 + 3 + Buffer.byteLength(JSON.stringify({ pets: [{ id: 'wx', name: '天气' }] }), 'utf8'));

    const dir = join(store.dir, pack.name);
    const manifest = JSON.parse(readFileSync(join(dir, PET_PACK_MANIFEST), 'utf8')) as {
      kind: string;
      schema: number;
      entry: string;
      createdAt: string;
      files: { path: string; bytes: number }[];
    };
    assert.equal(manifest.kind, PET_PACK_KIND);
    assert.equal(manifest.schema, PET_PACK_SCHEMA);
    assert.equal(manifest.entry, 'weather-pack');
    assert.equal(manifest.createdAt, new Date(NOW).toISOString());
    assert.deepEqual(manifest.files.map((file) => file.path).sort(), [
      'weather-pack-character.png',
      'weather-pack-config.json',
      'weather-pack-memes/happy.png',
    ]);
    assert.equal(existsSync(join(dir, 'weather-pack-memes/happy.png')), true);
    assert.deepEqual(
      store.list().map((one) => one.name),
      [pack.name],
    );
  });

  test('同一秒再导出加序号，两个包都在', () => {
    seedPet();
    const store = makeStore();
    const first = store.create('weather-pack');
    const second = store.create('weather-pack');
    assert.equal(first.name, 'weather-pack-20240102-030405');
    assert.equal(second.name, 'weather-pack-20240102-030405-2');
    assert.deepEqual(
      store
        .list()
        .map((one) => one.name)
        .sort(),
      [first.name, second.name].sort(),
    );
  });

  test('不是文件宠物（main / 不存在）不打包，素材根含分隔符直接拒', () => {
    seedPet();
    const store = makeStore();
    assert.throws(() => store.create('main'), /没有这个文件宠物/);
    assert.throws(() => store.create('nope'), /没有这个文件宠物/);
    assert.throws(() => store.create('../etc'), /不合法/);
    assert.throws(() => store.create('a/b'), /不合法/);
  });

  test('两种扩展名并存时打包生效的 .jsonc', () => {
    seedPet('dup', '.jsonc');
    writeFileSync(join(petDir, 'dup-config.json'), '{"pets":[]}', 'utf8');
    const pack = makeStore().create('dup');
    const manifest = JSON.parse(readFileSync(join(root, 'pet-packs', pack.name, PET_PACK_MANIFEST), 'utf8')) as {
      files: { path: string }[];
    };
    assert.equal(manifest.files[0]?.path, 'dup-config.jsonc');
  });

  test('符号链接不进包，只留一条告警', { skip: process.platform === 'win32' }, () => {
    seedPet();
    symlinkSync(join(petDir, 'weather-pack-character.png'), join(petDir, 'weather-pack-memes', 'link.png'));
    const warned: string[] = [];
    const pack = makeStore(warned).create('weather-pack');
    assert.equal(pack.files, 3);
    assert.equal(existsSync(join(root, 'pet-packs', pack.name, 'weather-pack-memes', 'link.png')), false);
    assert.equal(warned.length, 1);
    assert.match(warned[0] ?? '', /符号链接/);
  });
});

describe('导入', () => {
  test('导回来：文件与字节一致，清单摘要与导出时相同', () => {
    seedPet();
    const store = makeStore();
    const pack = store.create('weather-pack');
    const configBytes = readFileSync(join(petDir, 'weather-pack-config.json'));

    rmSync(petDir, { recursive: true, force: true });
    const restored = store.restore(pack.name);

    assert.equal(restored.entry, 'weather-pack');
    assert.equal(restored.files, 3);
    assert.equal(restored.trashed, undefined);
    assert.deepEqual(readFileSync(join(petDir, 'weather-pack-config.json')), configBytes);
    assert.equal(readFileSync(join(petDir, 'weather-pack-memes', 'happy.png')).length, 4);
    assert.equal(readFileSync(join(petDir, 'weather-pack-character.png')).length, 3);
  });

  test('目标已存在且没要覆盖：抛冲突、现有文件一个字节都不动', () => {
    seedPet();
    const store = makeStore();
    const pack = store.create('weather-pack');
    writeFileSync(join(petDir, 'weather-pack-config.json'), '{"pets":[]}', 'utf8');

    assert.throws(
      () => store.restore(pack.name),
      (error: unknown) => {
        assert.ok(error instanceof PetPackConflictError);
        assert.equal(error.needOverwrite, true);
        return true;
      },
    );
    assert.equal(readFileSync(join(petDir, 'weather-pack-config.json'), 'utf8'), '{"pets":[]}');
    assert.equal(existsSync(join(root, 'pet-trash')), false);
  });

  test('覆盖导入：旧那套进 pet-trash，新内容生效', () => {
    seedPet();
    const store = makeStore();
    const pack = store.create('weather-pack');
    writeFileSync(join(petDir, 'weather-pack-config.json'), '{"pets":[]}', 'utf8');
    const stale = readFileSync(join(petDir, 'weather-pack-config.json'), 'utf8');

    const restored = store.restore(pack.name, { overwrite: true });
    assert.match(restored.trashed ?? '', /pet-trash/);
    assert.equal(
      readFileSync(join(petDir, 'weather-pack-config.json'), 'utf8'),
      JSON.stringify({ pets: [{ id: 'wx', name: '天气' }] }),
    );
    const trashed = readFileSync(join(restored.trashed ?? '', 'weather-pack-config.json'), 'utf8');
    assert.equal(trashed, stale);
  });

  test('包名不合法或不存在都拒（不拼出目录之外的路径）', () => {
    const store = makeStore();
    assert.throws(() => store.restore('../evil'), /不合法/);
    assert.throws(() => store.restore('a/b'), /不合法/);
    assert.throws(() => store.restore('none'), /没有这个宠物包/);
  });

  test('缺清单 / 清单不是 JSON / kind 不对 → 包不可用', () => {
    const store = makeStore();
    mkdirSync(join(root, 'pet-packs', 'empty'), { recursive: true });
    assert.throws(() => store.restore('empty'), /缺少 pet-pack\.json/);

    const broken = join(root, 'pet-packs', 'broken');
    mkdirSync(broken, { recursive: true });
    writeFileSync(join(broken, PET_PACK_MANIFEST), '{oops', 'utf8');
    assert.throws(() => store.restore('broken'), /不是合法 JSON/);

    writePack('kind', { kind: 'other', schema: PET_PACK_SCHEMA, entry: 'x', files: [] });
    assert.throws(() => store.restore('kind'), /不是宠物包/);

    writePack('schema', { kind: PET_PACK_KIND, schema: 99, entry: 'x', files: [] });
    assert.throws(() => store.restore('schema'), /结构版本不支持/);

    writePack('noconfig', {
      kind: PET_PACK_KIND,
      schema: PET_PACK_SCHEMA,
      entry: 'x',
      files: [{ path: 'x-memes/a.png', bytes: 1 }],
    });
    assert.throws(() => store.restore('noconfig'), /没有 <素材根>-config\.json/);
  });

  test('清单只能带这只宠物自己的东西：别人的配置、别人的文件、两份配置都拒', () => {
    const store = makeStore();
    writePack('foreign-config', {
      kind: PET_PACK_KIND,
      schema: PET_PACK_SCHEMA,
      entry: 'x',
      files: [{ path: 'y-config.json', bytes: 2 }],
    });
    assert.throws(() => store.restore('foreign-config'), /配置文件不属于这只宠物/);

    writePack('foreign-file', {
      kind: PET_PACK_KIND,
      schema: PET_PACK_SCHEMA,
      entry: 'x',
      files: [
        { path: 'x-config.json', bytes: 2 },
        { path: 'y-memes/a.png', bytes: 2 },
      ],
    });
    assert.throws(() => store.restore('foreign-file'), /文件不属于这只宠物/);

    writePack('two-configs', {
      kind: PET_PACK_KIND,
      schema: PET_PACK_SCHEMA,
      entry: 'x',
      files: [
        { path: 'x-config.json', bytes: 2 },
        { path: 'x-config.jsonc', bytes: 2 },
      ],
    });
    assert.throws(() => store.restore('two-configs'), /不止一份配置文件/);
  });

  test('清单里的路径逃出包目录 / 不在包里 / 不是普通文件 → 一律拒', () => {
    const store = makeStore();
    writePack('escape', {
      kind: PET_PACK_KIND,
      schema: PET_PACK_SCHEMA,
      entry: 'x',
      files: [
        { path: 'x-config.json', bytes: 2 },
        { path: '../x-config.json', bytes: 2 },
      ],
    });
    assert.throws(() => store.restore('escape'), /文件路径不合法/);

    writePack('missing', {
      kind: PET_PACK_KIND,
      schema: PET_PACK_SCHEMA,
      entry: 'x',
      files: [{ path: 'x-config.json', bytes: 2 }],
    });
    assert.throws(() => store.restore('missing'), /在包里不存在/);

    // 目录冒充文件：清单说这里有配置文件，磁盘上却是个目录——同样拒（符号链接那条在 win32 上会 skip，
    // 用目录这一例把「不是普通文件」的分支在所有平台都钉住）。
    const dirPacked = writePack('dir-as-file', {
      kind: PET_PACK_KIND,
      schema: PET_PACK_SCHEMA,
      entry: 'x',
      files: [{ path: 'x-config.json', bytes: 2 }],
    });
    mkdirSync(join(dirPacked, 'x-config.json'), { recursive: true });
    assert.throws(() => store.restore('dir-as-file'), /不是普通文件/);
  });

  test('清单里的文件是符号链接 → 拒（Windows 默认不让建，跳过）', { skip: process.platform === 'win32' }, () => {
    const store = makeStore();
    const linked = writePack('linked', {
      kind: PET_PACK_KIND,
      schema: PET_PACK_SCHEMA,
      entry: 'x',
      files: [{ path: 'x-config.json', bytes: 2 }],
    });
    writeFileSync(join(root, 'outside.json'), '{}', 'utf8');
    symlinkSync(join(root, 'outside.json'), join(linked, 'x-config.json'));
    assert.throws(() => store.restore('linked'), /不是普通文件/);
  });

  test('文件数超过上限就拒（不先复制一半）', () => {
    seedPet();
    const store = makeStore();
    const files = [{ path: 'weather-pack-config.json', bytes: 1 }];
    for (let index = 0; index <= MAX_PACK_FILES; index++)
      files.push({ path: 'weather-pack-memes/m' + index + '.png', bytes: 1 });
    const dir = writePack('toomany', { kind: PET_PACK_KIND, schema: PET_PACK_SCHEMA, entry: 'weather-pack', files });
    for (const file of files) {
      mkdirSync(join(dir, 'weather-pack-memes'), { recursive: true });
      writeFileSync(join(dir, file.path), 'x', 'utf8');
    }
    assert.throws(() => store.restore('toomany'), /超过单个宠物包上限/);
  });

  test('坏包在清单里带 problem，不让它静默消失', () => {
    writePack('broken', { kind: 'other', schema: PET_PACK_SCHEMA, entry: 'x', files: [] });
    const packs = makeStore().list();
    assert.equal(packs.length, 1);
    assert.match(packs[0]?.problem ?? '', /不是宠物包/);
    assert.deepEqual(readdirSync(join(root, 'pet-packs')).sort(), ['broken']);
  });
});
