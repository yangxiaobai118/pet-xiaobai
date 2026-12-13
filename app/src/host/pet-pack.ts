/**
 * 宠物包（Pet Pack）的本机存储：把一套「文件宠物」的配置与素材导出成可搬移的目录，再导回来。
 *
 * 一套文件宠物在磁盘上就是 `pet/` 里的几个同名项（前缀 = 素材根 = 条目 key）：
 * `<根>-config.json(c)`（配置）、`<根>-memes/`（它自己的表情包）、`<根>-animation/`（手工放的动画）、
 * `<根>-character.<ext>`（角色参考图）。所以「宠物包」= 这几项原样复制到一个目录，外加一份清单。
 *
 * 三条硬约定：
 * 1. **只搬本机自己的东西**：导出只读 `<数据根>/pet/`，导入只认 `<数据根>/pet-packs/` 下的目录，
 *    不接受任意外部路径——这条链路没有「从网上下载压缩包」这种入口，越界路径一律拒；
 * 2. **可恢复**：覆盖导入前把目标那套文件移到 `<数据根>/pet-trash/<根>-<时间>/`，不是 `rm`；
 * 3. **不信清单**：清单里的每个相对路径都要落在包目录内、必须是普通文件（符号链接与非常规项跳过），
 *    字节数、文件数重新统计后再按上限判定，清单只用于比对，不用于放行。
 *
 * 不负责：读配置（归 config/read）、HTTP 面（归 routes/pet-packs）、界面。
 * @module pet-xiaobai/src/host/pet-pack
 */
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { isValidPetId } from './config.ts';

/** 清单文件名：包目录里必须有它，缺了就不是宠物包。 */
export const PET_PACK_MANIFEST = 'pet-pack.json';

/** 清单的 kind 固定值：用来区分「宠物包」与别的目录。 */
export const PET_PACK_KIND = 'pet-xiaobai-pet-pack';

/** 清单结构版本：结构变了要加 1，导入侧只认等于它的包。 */
export const PET_PACK_SCHEMA = 1;

/** 一个包最多多少个文件（含配置与素材）。 */
export const MAX_PACK_FILES = 200;

/** 一个包最多多少字节（配置很小，大头是素材；超过就让人自己压一压）。 */
export const MAX_PACK_BYTES = 64 * 1024 * 1024;

/** 角色图扩展名白名单（与 routes/character 同一份口径，顺序只影响多份并存时取哪一份）。 */
const CHARACTER_EXTS: readonly string[] = ['.png', '.jpg', '.jpeg', '.webp', '.gif'];

/** 包里的一项：相对路径（`/` 分隔）与字节数。 */
export interface PetPackFile {
  readonly path: string;
  readonly bytes: number;
}

/** 清单：包目录里的 `pet-pack.json` 原文结构。 */
export interface PetPackManifest {
  readonly kind: typeof PET_PACK_KIND;
  readonly schema: number;
  /** 素材根（= 文件宠物条目 key） */
  readonly entry: string;
  /** 导出时刻（ISO 串） */
  readonly createdAt: string;
  readonly files: readonly PetPackFile[];
}

/** 界面上看到的一个包：清单摘要 + 目录 + 不可用的原因。 */
export interface PetPackSummary {
  /** 包目录名（`<素材根>-<时间戳>`，导入时按它定位） */
  readonly name: string;
  /** 素材根 */
  readonly entry: string;
  readonly createdAt: string;
  readonly files: number;
  readonly bytes: number;
  readonly dir: string;
  /** 清单读不懂 / 结构不对的原因；有值时这个包导不进来。 */
  readonly problem?: string;
  /** 覆盖导入时，旧那套文件被挪到了哪里（没覆盖就没有这一项）。 */
  readonly trashed?: string;
}

/** 冲突：目标宠物已存在。带上标记让界面能直接问「要不要覆盖」，不必解析文案。 */
export class PetPackConflictError extends Error {
  /** 固定 true：调用方据此弹覆盖确认。 */
  readonly needOverwrite = true;
}

/** 存储依赖。 */
export interface PetPackStoreOptions {
  /** 用户数据根（`pet/`、`pet-packs/`、`pet-trash/` 都在它下面）。 */
  readonly root: string;
  /** 文件宠物目录（配置与素材的读写地）。 */
  readonly petDir: string;
  /** 时间来源（测试注入）。 */
  readonly now?: () => number;
  /** 告警出口。 */
  readonly log?: { warn(message: string): void };
}

/** 宠物包存储。 */
export interface PetPackStore {
  /** 包目录（`<数据根>/pet-packs`）。 */
  readonly dir: string;
  /** 已导出的包（按目录名降序，最新在前）。 */
  list(): PetPackSummary[];
  /** 导出一套文件宠物，返回新包摘要。 */
  create(entry: string): PetPackSummary;
  /** 把一个包导回来；目标已存在且没给 overwrite 时抛 {@link PetPackConflictError}。 */
  restore(name: string, options?: { readonly overwrite?: boolean }): PetPackSummary;
}

/** 判断目标路径是否在某个目录之内（含等于）。 */
function inside(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel));
}

/** 包目录名的形状：字母数字开头，允许 `-` `_` `.`，不许路径分隔符。 */
const PACK_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** 校验素材根，顺带挡住路径穿越。 */
function assertEntry(entry: string): void {
  if (!isValidPetId(entry)) throw new Error('宠物素材根不合法：' + entry);
}

/** 清单里的相对路径能不能用：非空、不是绝对路径、没有空段与 `.`/`..` 段。 */
function relativePathOk(path: string): boolean {
  if (path === '' || isAbsolute(path) || path.startsWith('/') || path.startsWith('\\')) return false;
  return path.split(/[\\/]/).every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

/** 时间戳目录后缀：`YYYYMMDD-HHMMSS`（同秒重复由调用方加序号）。 */
function stampOf(now: number): string {
  const iso = new Date(now).toISOString();
  return iso.slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
}

const isDir = (path: string): boolean => {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
};

const isFile = (path: string): boolean => {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
};

/**
 * `pet/` 里这套宠物的配置文件：`<根>-config.jsonc` 优先于 `.json`。
 *
 * 优先级与读取侧一致——`scanPetFiles` 按文件名排序后逐个合并，`.jsonc` 排在 `.json` 后面，
 * 两种扩展名并存时生效的是 `.jsonc`。导出必须打包生效的那一份，否则搬过去的是旧配置。
 */
function configNameOf(petDir: string, entry: string): string | undefined {
  if (!existsSync(petDir)) return undefined;
  const names = new Set(
    readdirSync(petDir, { withFileTypes: true })
      .filter((one) => one.isFile())
      .map((one) => one.name),
  );
  for (const ext of ['.jsonc', '.json']) {
    const name = entry + '-config' + ext;
    if (names.has(name)) return name;
  }
  return undefined;
}

/** 是不是配置文件（导入时排到最后复制；清单校验也用它判断「包里有没有一只宠物」）。 */
function isConfigPath(path: string): boolean {
  return /^.+?-config\.(json|jsonc)$/.test(path.split('/').pop() ?? '');
}

/** 递归收集目录下的普通文件（符号链接与非常规项跳过），相对路径用 `/` 分隔。 */
function collectDir(dir: string, prefix: string, out: PetPackFile[], skipped: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name);
    const rel = prefix === '' ? entry.name : prefix + '/' + entry.name;
    if (entry.isDirectory()) {
      collectDir(full, rel, out, skipped);
      continue;
    }
    if (!entry.isFile()) {
      // 符号链接按「跳过」处理：导出会把链接原样带出去，导入侧又不能信它指向哪。
      skipped.push(rel);
      continue;
    }
    out.push({ path: rel, bytes: lstatSync(full).size });
  }
}

/** 统计并判断上限：超了就直接拒，等复制完再说等于已经写了一半。 */
function assertWithinLimits(files: readonly PetPackFile[]): number {
  if (files.length > MAX_PACK_FILES) {
    throw new Error('这套宠物有 ' + files.length + ' 个文件，超过单个宠物包上限 ' + MAX_PACK_FILES + ' 个');
  }
  const bytes = files.reduce((sum, file) => sum + file.bytes, 0);
  if (bytes > MAX_PACK_BYTES) {
    throw new Error(
      '这套宠物共 ' +
        Math.round(bytes / 1024 / 1024) +
        ' MB，超过单个宠物包上限 ' +
        MAX_PACK_BYTES / 1024 / 1024 +
        ' MB',
    );
  }
  return bytes;
}

/**
 * 造一个宠物包存储。
 *
 * @param options - 数据根、文件宠物目录、时间与日志。
 * @returns 列表 / 导出 / 导入三个动作。
 */
export function createPetPackStore(options: PetPackStoreOptions): PetPackStore {
  const dir = join(options.root, 'pet-packs');
  const trash = join(options.root, 'pet-trash');
  const petDir = options.petDir;
  const now = options.now ?? Date.now;
  const warn = options.log?.warn ?? (() => undefined);

  /** 读一个包目录的清单；读不到或结构不对给 problem。 */
  const readManifest = (packDir: string): { manifest?: PetPackManifest; problem?: string } => {
    const file = join(packDir, PET_PACK_MANIFEST);
    if (!existsSync(file)) return { problem: '缺少 ' + PET_PACK_MANIFEST };
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      return {
        problem: PET_PACK_MANIFEST + ' 不是合法 JSON：' + (error instanceof Error ? error.message : String(error)),
      };
    }
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { problem: '清单必须是 JSON 对象' };
    const body = raw as Record<string, unknown>;
    if (body.kind !== PET_PACK_KIND) return { problem: '不是宠物包（kind 不对）' };
    if (body.schema !== PET_PACK_SCHEMA) {
      return { problem: '宠物包结构版本不支持：需要 ' + PET_PACK_SCHEMA + '，实际 ' + String(body.schema) };
    }
    if (typeof body.entry !== 'string' || !isValidPetId(body.entry)) return { problem: '清单里的素材根不合法' };
    const entry = body.entry;
    if (!Array.isArray(body.files) || body.files.length === 0) return { problem: '清单没有列出任何文件' };
    const files: PetPackFile[] = [];
    const configNames = entry + '-config.jsonc';
    const configNamesJson = entry + '-config.json';
    let configCount = 0;
    for (const item of body.files as unknown[]) {
      if (item === null || typeof item !== 'object' || Array.isArray(item))
        return { problem: '清单里的文件项结构不对' };
      const one = item as Record<string, unknown>;
      if (typeof one.path !== 'string' || !relativePathOk(one.path)) return { problem: '清单里的文件路径不合法' };
      if (one.path === PET_PACK_MANIFEST) return { problem: '清单不能把自己列进文件表' };
      // 只许带「这只宠物自己的东西」：配置文件必须正好是 `<素材根>-config.json(c)`，其余项必须与它同前缀。
      // 不这么卡，一个手改过的包就能借 import 写别的宠物的配置（冲突检查也只盯着自己的素材根）。
      if (isConfigPath(one.path)) {
        if (one.path !== configNames && one.path !== configNamesJson) {
          return { problem: '清单里的配置文件不属于这只宠物：' + one.path };
        }
        configCount += 1;
      } else if (!one.path.startsWith(entry + '-')) {
        return { problem: '清单里的文件不属于这只宠物：' + one.path };
      }
      files.push({ path: one.path, bytes: typeof one.bytes === 'number' ? one.bytes : 0 });
    }
    // 没有配置文件 = 导进来也不会多出一只宠物；两份配置 = 生效哪一份说不清，都判坏包。
    if (configCount === 0) return { problem: '包里没有 <素材根>-config.json' };
    if (configCount > 1) return { problem: '包里有不止一份配置文件，不知道哪份生效' };
    const createdAt = typeof body.createdAt === 'string' ? body.createdAt : '';
    return { manifest: { kind: PET_PACK_KIND, schema: PET_PACK_SCHEMA, entry, createdAt, files } };
  };

  /** 目录名 → 绝对路径（先校验形状与归属，再拼路径）。 */
  const packDirOf = (name: string): string => {
    if (!PACK_NAME.test(name)) throw new Error('宠物包名不合法：' + name);
    const target = resolve(dir, name);
    if (!inside(dir, target)) throw new Error('宠物包指向了目录之外：' + name);
    if (!existsSync(target) || !isDir(target)) throw new Error('没有这个宠物包：' + name);
    return target;
  };

  /** 按清单逐个核对包内文件：每个都要在包目录内、都是普通文件；字节数重新统计。 */
  const verifiedFiles = (packDir: string, files: readonly PetPackFile[]): PetPackFile[] => {
    const out: PetPackFile[] = [];
    for (const file of files) {
      const target = resolve(packDir, file.path);
      if (!inside(packDir, target)) throw new Error('清单里的文件逃出了包目录：' + file.path);
      let stat;
      try {
        stat = lstatSync(target);
      } catch {
        throw new Error('清单里的文件在包里不存在：' + file.path);
      }
      if (!stat.isFile()) throw new Error('清单里的文件不是普通文件（符号链接或目录）：' + file.path);
      out.push({ path: file.path, bytes: stat.size });
    }
    return out;
  };

  /** 目标那套文件（配置两种扩展名 + 素材目录 + 角色图），覆盖导入前要整体挪走。 */
  const existingItems = (entry: string): string[] => {
    const items: string[] = [];
    for (const ext of ['.json', '.jsonc']) {
      const file = join(petDir, entry + '-config' + ext);
      if (isFile(file)) items.push(file);
    }
    for (const suffix of ['-memes', '-animation']) {
      const sub = join(petDir, entry + suffix);
      if (isDir(sub)) items.push(sub);
    }
    for (const ext of CHARACTER_EXTS) {
      const file = join(petDir, entry + '-character' + ext);
      if (isFile(file)) items.push(file);
    }
    return items;
  };

  /** 挪到回收目录（可恢复）；同一秒重复覆盖时加序号。 */
  const trashExisting = (entry: string, items: readonly string[]): string | undefined => {
    if (items.length === 0) return undefined;
    mkdirSync(trash, { recursive: true });
    const stamp = stampOf(now());
    let target = join(trash, entry + '-' + stamp);
    for (let index = 2; existsSync(target); index++) target = join(trash, entry + '-' + stamp + '-' + index);
    mkdirSync(target, { recursive: true });
    for (const item of items) renameSync(item, join(target, basename(item)));
    return target;
  };

  /** 新包目录名：`<素材根>-<时间戳>`，同秒再导出加序号。 */
  const uniquePackName = (entry: string): string => {
    const base = entry + '-' + stampOf(now());
    let name = base;
    for (let index = 2; existsSync(join(dir, name)); index++) name = base + '-' + index;
    return name;
  };

  const summarize = (name: string, packDir: string): PetPackSummary => {
    const { manifest, problem } = readManifest(packDir);
    if (manifest === undefined) {
      return { name, entry: name, createdAt: '', files: 0, bytes: 0, dir: packDir, problem: problem ?? '清单不可用' };
    }
    return {
      name,
      entry: manifest.entry,
      createdAt: manifest.createdAt,
      files: manifest.files.length,
      bytes: manifest.files.reduce((sum, file) => sum + file.bytes, 0),
      dir: packDir,
    };
  };

  return {
    dir,
    list(): PetPackSummary[] {
      if (!existsSync(dir)) return [];
      return readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
        .map((entry) => summarize(entry.name, join(dir, entry.name)))
        .sort((a, b) => b.name.localeCompare(a.name));
    },
    create(entry: string): PetPackSummary {
      assertEntry(entry);
      const configName = configNameOf(petDir, entry);
      if (configName === undefined) throw new Error('没有这个文件宠物：' + entry + '（只有 pet/ 里的文件宠物能打包）');

      // 收集：配置文件 → 表情包目录 → 动画目录 → 角色图。顺序只影响清单可读性。
      const files: PetPackFile[] = [{ path: configName, bytes: lstatSync(join(petDir, configName)).size }];
      const skipped: string[] = [];
      for (const suffix of ['-memes', '-animation']) {
        const sub = join(petDir, entry + suffix);
        if (isDir(sub)) collectDir(sub, entry + suffix, files, skipped);
      }
      for (const ext of CHARACTER_EXTS) {
        const file = join(petDir, entry + '-character' + ext);
        if (isFile(file)) {
          files.push({ path: entry + '-character' + ext, bytes: lstatSync(file).size });
          break;
        }
      }
      assertWithinLimits(files);
      for (const one of skipped) warn('[pet-xiaobai] 宠物包跳过非常规文件（符号链接等）：' + one);

      mkdirSync(dir, { recursive: true });
      const name = uniquePackName(entry);
      const temp = join(dir, '.tmp-' + name);
      const target = join(dir, name);
      mkdirSync(temp, { recursive: true });
      try {
        for (const file of files) {
          const to = join(temp, file.path);
          mkdirSync(dirname(to), { recursive: true });
          copyFileSync(join(petDir, file.path), to);
        }
        const manifest: PetPackManifest = {
          kind: PET_PACK_KIND,
          schema: PET_PACK_SCHEMA,
          entry,
          createdAt: new Date(now()).toISOString(),
          files,
        };
        writeFileSync(join(temp, PET_PACK_MANIFEST), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
        renameSync(temp, target);
      } catch (error) {
        // 半成品包不许留在列表里：目录先整体清掉再抛。
        rmSync(temp, { recursive: true, force: true });
        throw error;
      }
      return summarize(name, target);
    },
    restore(name: string, restoreOptions?: { readonly overwrite?: boolean }): PetPackSummary {
      const packDir = packDirOf(name);
      const { manifest, problem } = readManifest(packDir);
      if (manifest === undefined) throw new Error('宠物包不可用：' + (problem ?? '未知原因'));
      const entry = manifest.entry;
      const files = verifiedFiles(packDir, manifest.files);
      const bytes = assertWithinLimits(files);

      const target = existingItems(entry);
      if (target.length > 0 && restoreOptions?.overwrite !== true) {
        throw new PetPackConflictError(
          '已经有一只叫「' + entry + '」的文件宠物（先在设置页里导出或手动移走，再覆盖导入）',
        );
      }
      const trashed = trashExisting(entry, target);

      mkdirSync(petDir, { recursive: true });
      // 配置文件放最后复制：它一出现这只宠物就算「装上了」，中途失败不会留下半只。
      const ordered = [...files].sort((a, b) => Number(isConfigPath(a.path)) - Number(isConfigPath(b.path)));
      for (const file of ordered) {
        const to = join(petDir, file.path);
        mkdirSync(dirname(to), { recursive: true });
        copyFileSync(join(packDir, file.path), to);
      }
      return {
        name,
        entry,
        createdAt: manifest.createdAt,
        files: files.length,
        bytes,
        dir: packDir,
        ...(trashed === undefined ? {} : { trashed }),
      };
    },
  };
}
