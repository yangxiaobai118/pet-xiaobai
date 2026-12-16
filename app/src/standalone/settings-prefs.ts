/**
 * 设置页的本地界面偏好：目前只记「上次打开的分区」。
 *
 * 不占 `main-config.jsonc`：这是界面偏好而不是用户配置，单写数据根里的 `settings-prefs.json`，
 * 不参与配置合并 / 保存 / 导入导出，也不会因为保存设置被覆盖。禁止使用浏览器 localStorage。
 * @module pet-xiaobai/src/standalone/settings-prefs
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { dshHomeDir } from '../host/helper-process.ts';
import { currentPetDataDir } from '../host/pet-data-location.ts';

/** 九个设置分区（与 chrome 的 data-tab 一一对应；这里是服务端白名单，防止任意串落盘）。 */
export const SETTINGS_TAB_IDS = [
  'dash',
  'chat',
  'assistant',
  'model',
  'mcp',
  'plugins',
  'pets',
  'memory',
  'settings',
] as const;

/** 一个合法的设置分区 id。 */
export type SettingsTabId = (typeof SETTINGS_TAB_IDS)[number];

/** 落盘的偏好形状（目前只有一项；以后加字段时向下兼容）。 */
export interface SettingsPrefs {
  tab?: SettingsTabId;
}

/** 写偏好的结果：成功带规范化后的 tab，失败带中文原因。 */
export type WriteSettingsPrefsResult = { ok: true; tab: SettingsTabId } | { ok: false; message: string };

/**
 * 判断任意值是不是九个分区 id 之一。
 *
 * @param value - 请求体里的原始值。
 * @returns 是合法分区 id 时为真。
 */
export function isSettingsTab(value: unknown): value is SettingsTabId {
  return typeof value === 'string' && (SETTINGS_TAB_IDS as readonly string[]).includes(value);
}

/** 当前数据根下的偏好文件路径（测试可改用 readSettingsPrefsAt / writeSettingsPrefsAt 指定临时文件）。 */
export function settingsPrefsFilePath(): string {
  return join(currentPetDataDir(dshHomeDir()), 'settings-prefs.json');
}

/**
 * 从指定文件读偏好；文件缺失 / 损坏 / 分区非法时一律当没有。
 *
 * @param file - 偏好文件路径。
 * @returns 读到的偏好（只保留合法字段）。
 */
export function readSettingsPrefsAt(file: string): SettingsPrefs {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const tab = (raw as { tab?: unknown }).tab;
    return isSettingsTab(tab) ? { tab } : {};
  } catch {
    return {};
  }
}

/** 读当前数据根的界面偏好。 */
export function readSettingsPrefs(): SettingsPrefs {
  return readSettingsPrefsAt(settingsPrefsFilePath());
}

/**
 * 把请求体写成偏好文件（保留文件里其它未知键，方便以后扩展）。
 *
 * @param file - 目标文件路径。
 * @param input - 请求体，期望是 `{ tab: 九个 id 之一 }`。
 * @returns 成功时带规范化后的 tab；非法输入或写盘失败时给出原因。
 */
export function writeSettingsPrefsAt(file: string, input: unknown): WriteSettingsPrefsResult {
  const raw =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as { tab?: unknown })
      : ({} as { tab?: unknown });
  if (!isSettingsTab(raw.tab)) return { ok: false, message: '未知的设置分区' };
  try {
    const previous = readSettingsPrefsAt(file) as Record<string, unknown>;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ ...previous, tab: raw.tab }, null, 2) + '\n', 'utf8');
    return { ok: true, tab: raw.tab };
  } catch {
    return { ok: false, message: '界面偏好没有写入成功' };
  }
}

/** 把请求体写到当前数据根的偏好文件。 */
export function writeSettingsPrefs(input: unknown): WriteSettingsPrefsResult {
  return writeSettingsPrefsAt(settingsPrefsFilePath(), input);
}
