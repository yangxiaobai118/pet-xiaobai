/**
 * 产品改名（`dsh-pet` → `pet-xiaobai`）之后，把旧 Electron profile 的加密主密钥接过来。
 *
 * 为什么必须做：`safeStorage` 在 Windows 上走 DPAPI，主密钥存在
 * `<userData>/Local State` 的 `os_crypt.encrypted_key` 里，而 `userData` 的目录名是产品名。
 * 产品名一改，Electron 会在新目录里**自己生成一把新主密钥**，用旧主密钥加密的
 * `standalone-ai.json` 于是再也解不开，被 `quarantineBrokenAiSettings` 改名隔离——
 * 用户看到的就是「密钥全没了，碎碎念/配图点不动」（2026-12-14 的真实事故）。
 *
 * 判定口径刻意保守：**只有在当前主密钥确实读不出已保存的配置时才动**
 * （`probe` 给出 `unreadable` / `broken-only`）。已经能读、或者根本没有配置文件的机器，
 * 一律保持现状——换主密钥是不可逆操作，宁可不动也不能猜。
 *
 * 换过主密钥之后必须**重启一次**：OSCrypt 的主密钥在进程启动时就读进内存了，本进程里换文件没用。
 * @module pet-xiaobai/src/app/legacy-profile
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import type { AiSettingsProbe } from '../standalone/ai-recovery.ts';

/** 旧产品名下的 Electron profile 目录名（改了产品名之后这里只是「去哪儿找旧主密钥」）。 */
export const LEGACY_PROFILE_DIR_NAME = 'dsh-pet';

/** Electron 存加密主密钥的文件名（Chromium 的 Local State）。 */
const LOCAL_STATE_FILE = 'Local State';

/**
 * 读一个 profile 里的加密主密钥（只读，不改文件）。
 *
 * @param profileDir - profile 目录（`app.getPath('userData')` 的取值）。
 * @returns `os_crypt.encrypted_key` 原样字符串；文件缺失、坏 JSON、字段缺失时为 `undefined`。
 */
export function readProfileMasterKey(profileDir: string): string | undefined {
  const path = join(profileDir, LOCAL_STATE_FILE);
  if (!existsSync(path)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (parsed === null || typeof parsed !== 'object') return undefined;
    const crypt = (parsed as Record<string, unknown>).os_crypt;
    if (crypt === null || typeof crypt !== 'object') return undefined;
    const key = (crypt as Record<string, unknown>).encrypted_key;
    return typeof key === 'string' && key !== '' ? key : undefined;
  } catch {
    return undefined;
  }
}

/** 沿用旧主密钥的输入。 */
export interface AdoptLegacyProfileOptions {
  /** `app.getPath('appData')`（`%APPDATA%`）。 */
  readonly appData: string;
  /** `app.getPath('userData')`（当前产品名下的 profile 目录）。 */
  readonly userData: string;
  /** 当前主密钥能读到什么程度（由调用方用 safeStorage 探一次，见 `probeAiSettings`）。 */
  readonly probe: AiSettingsProbe;
  /** 旧 profile 目录名（测试注入）；缺省 {@link LEGACY_PROFILE_DIR_NAME}。 */
  readonly legacyName?: string;
  /** 备份文件名里的时间戳来源（测试注入）。 */
  readonly now?: Date;
}

/** 沿用旧主密钥的结果。 */
export interface AdoptLegacyProfileOutcome {
  /** `adopted` = 已经把旧主密钥拷进当前 profile（需要重启）；其余为没动。 */
  readonly action: 'adopted' | 'kept' | 'skipped';
  /** 一句中文原因，直接进启动日志（排障时一眼看得出为什么）。 */
  readonly reason: string;
  /** 换过主密钥，必须重启一次才生效。 */
  readonly restart: boolean;
}

/**
 * 需要时把旧 profile 的加密主密钥搬进当前 profile。
 *
 * @param options - 见 {@link AdoptLegacyProfileOptions}。
 * @returns 动作、原因与是否需要重启；任何失败都不抛（保留当前 profile 原样）。
 */
export function adoptLegacyProfileKey(options: AdoptLegacyProfileOptions): AdoptLegacyProfileOutcome {
  const legacyName = options.legacyName ?? LEGACY_PROFILE_DIR_NAME;
  const legacyDir = join(options.appData, legacyName);
  if (resolve(legacyDir) === resolve(options.userData)) {
    return { action: 'skipped', reason: '新旧 profile 是同一个目录', restart: false };
  }
  // 当前配置读得出来（或压根没有配置）：没有任何需要抢救的东西，不动主密钥。
  if (options.probe === 'ok' || options.probe === 'absent') {
    return {
      action: 'kept',
      reason: options.probe === 'ok' ? '当前主密钥读得出已保存的配置' : '没有已保存的密钥文件',
      restart: false,
    };
  }
  const legacyKey = readProfileMasterKey(legacyDir);
  if (legacyKey === undefined) {
    return { action: 'skipped', reason: '旧 profile 里没有可用的主密钥', restart: false };
  }
  if (readProfileMasterKey(options.userData) === legacyKey) {
    return { action: 'kept', reason: '当前主密钥已经是旧版本那把', restart: false };
  }
  const target = join(options.userData, LOCAL_STATE_FILE);
  try {
    mkdirSync(options.userData, { recursive: true });
    if (existsSync(target)) {
      // 换之前留一份：万一新 profile 下已经存过别的东西，出问题还能换回去。
      copyFileSync(target, target + '.before-legacy-' + stampOf(options.now ?? new Date()));
    }
    copyFileSync(join(legacyDir, LOCAL_STATE_FILE), target);
  } catch {
    return { action: 'skipped', reason: '拷贝旧主密钥失败（权限或文件被占用）', restart: false };
  }
  return {
    action: 'adopted',
    reason: '已沿用旧 profile 的加密主密钥（' + legacyName + ' → 当前 profile）',
    restart: true,
  };
}

/** 备份文件名里的时间戳：去掉 Windows 不允许的 `:` 与 `.`。 */
function stampOf(now: Date): string {
  return now.toISOString().replace(/[:.]/g, '-');
}
