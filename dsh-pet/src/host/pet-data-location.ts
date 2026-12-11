/**
 * 插件数据位置的开关：本地标记的读写与本次启动的数据根解析。
 *
 * 独立模式的两个入口启动时按标记算出数据根写进 DSH_PET_DATA_DIR，宿主据此装配路径；
 * DSH 内的插件不设这两个变量，所以始终用默认目录——否则数据会被搬进 node_modules，重装即丢。
 * 标记存在即启用，因此没有「先读配置才知道去哪」的循环依赖。
 * @module pet-xiaobai/src/host/pet-data-location
 */
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { petDataDir } from './dsh-home.ts';

/** 启用本地数据目录的标记名；存在即启用。 */
const LOCAL_MARKER_NAME = '.enabled';

/**
 * 独立模式的产品数据目录名。
 *
 * 与 DSH 主目录完全分开：独立产品不该把数据写进别的工具的目录，卸载 DSH 也不该带走它。
 */
const APP_DATA_DIR_NAME = 'independent-ai-pet';

/** 启动期数据根覆盖：独立模式入口写入，宿主只读。 */
export const DATA_DIR_ENV = 'DSH_PET_DATA_DIR';

/** 本地候选目录：独立模式入口写入，托盘据此显示开关并定位标记。 */
export const LOCAL_DATA_DIR_ENV = 'DSH_PET_LOCAL_DATA_DIR';

/**
 * 标记文件路径。
 * @param localDir - 程序根下的本地数据目录。
 * @returns `<localDir>/.enabled`。
 */
export function localMarkerPath(localDir: string): string {
  return join(localDir, LOCAL_MARKER_NAME);
}

/**
 * 本地数据目录此刻是否启用。
 * @param localDir - 程序根下的本地数据目录。
 * @returns 标记存在时为 true。
 */
export function isLocalDataEnabled(localDir: string): boolean {
  return existsSync(localMarkerPath(localDir));
}

/**
 * 切换本地数据目录。
 *
 * 只增删标记，不移动也不删除已有数据：关掉后本地目录里那份配置原样保留，重新开启继续使用。
 * @param localDir - 程序根下的本地数据目录。
 * @param enabled - true 建标记并确保目录存在；false 删除标记。
 * @throws 开启时目录不可写，或关闭时删除失败。
 */
export function setLocalDataEnabled(localDir: string, enabled: boolean): void {
  const marker = localMarkerPath(localDir);
  if (!enabled) {
    try {
      rmSync(marker, { force: true });
    } catch (error) {
      throw new Error(`无法关闭本地数据目录：${marker} 删除失败`, { cause: error });
    }
    return;
  }
  try {
    mkdirSync(localDir, { recursive: true });
    writeFileSync(marker, '', 'utf8');
  } catch (error) {
    throw new Error(`数据目录不可用：${localDir} 不可写（是否安装在需要管理员权限的目录？）`, { cause: error });
  }
}

/**
 * 独立模式的产品数据根（配置、宠物素材、日志、AI 设置与运行状态的共同父目录）。
 *
 * 各平台按系统惯例放：Windows `%APPDATA%`、macOS `Application Support`、其余 `$XDG_DATA_HOME`
 * （缺省 `~/.local/share`）。**不再**落在 DSH 主目录下——那是插件形态的约定，独立产品沿用它
 * 会让「卸载 DSH」连用户数据一起带走，也让两套安装共用一份配置。
 *
 * @param env - 环境变量来源；显式传入以便测试注入，缺省用 `process.env`。
 * @param platform - 平台标识；缺省 `process.platform`。
 * @returns `<数据目录>/independent-ai-pet`；取不到环境变量时回落到用户主目录下的惯例位置。
 */
export function appDataDir(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): string {
  const home = env.HOME ?? env.USERPROFILE ?? '';
  let base: string;
  if (platform === 'win32') {
    const appData = env.APPDATA?.trim();
    base = appData !== undefined && appData !== '' ? appData : join(env.USERPROFILE ?? home, 'AppData', 'Roaming');
  } else if (platform === 'darwin') {
    base = join(home, 'Library', 'Application Support');
  } else {
    const xdg = env.XDG_DATA_HOME?.trim();
    base = xdg !== undefined && xdg !== '' ? xdg : join(home, '.local', 'share');
  }
  return join(base, APP_DATA_DIR_NAME);
}

/**
 * 按标记解析本次启动的数据根。
 *
 * 标记存在 → 程序根下的本地目录（便携模式，用户显式选的）；
 * 否则 → 产品数据目录 {@link appDataDir}。
 *
 * @param localDir - 程序根下的本地候选目录。
 * @returns 本次启动要用的数据根。
 */
export function resolveStartupDataDir(localDir: string): string {
  return isLocalDataEnabled(localDir) ? localDir : appDataDir();
}

/**
 * 把旧版默认目录里的数据搬一次到新目录。
 *
 * 两条硬规则：**目标已存在就跳过**（绝不覆盖用户数据），**源目录一律不删**（搬错还能找回）。
 * 只做一次的意义在于：用户在旧目录里可能还有宠物素材与头像，不迁会表现为「宠物没了」。
 *
 * @param legacyDir - 旧默认目录（`<DSH 主目录>/dsh-pet`）。
 * @param targetDir - 新数据根。
 * @returns `migrated` 已复制；`skipped` 源不存在或目标已有内容；`failed` 复制中途出错（已在返回里吞掉异常，由调用方决定怎么报）。
 */
export function migrateLegacyDataDir(legacyDir: string, targetDir: string): 'migrated' | 'skipped' | 'failed' {
  if (legacyDir === targetDir) return 'skipped';
  if (!existsSync(legacyDir)) return 'skipped';
  // 目标已存在且非空 → 视为已经在用新目录，不碰
  if (existsSync(targetDir) && readdirSync(targetDir).length > 0) return 'skipped';
  try {
    cpSync(legacyDir, targetDir, { recursive: true });
    return 'migrated';
  } catch {
    return 'failed';
  }
}

/**
 * 当前生效的插件数据根。
 *
 * 独立模式入口启动时把解析结果写进 {@link DATA_DIR_ENV}；没有参数通道可用的模块（宿主装配、
 * 独立模式的设置与运行状态）经这里取值，保证「配置读哪个目录」与「日志写哪个目录」不会分叉。
 * @param home - DSH 主目录；未被覆盖时用它推默认目录（插件形态用）。
 * @returns 覆盖值，或 `<home>/dsh-pet`。
 */
export function currentPetDataDir(home: string): string {
  return process.env[DATA_DIR_ENV] || petDataDir(home);
}
