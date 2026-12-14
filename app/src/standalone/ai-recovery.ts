/**
 * 桌面应用启动时「密钥文件读不出来」的兜底：改名保留，让应用能用空配置继续起。
 *
 * 为什么需要它：`standalone-ai.json` 是用 Electron `safeStorage` 加密的（信封里写着
 * `electron-safe-storage-v1`），密钥由 Electron 的 userData 决定。换机、清过 `%APPDATA%`、
 * 用别的 Electron 应用写过这个文件之后，本机就再也解不开了。原来的处理是 `app.exit(1)`——
 * 双击之后**没有任何窗口**，用户只能看到「没反应」，连去设置页重填密钥的入口都没有。
 *
 * 三条边界：
 * - **只改名、不删除、不读内容**：原文件原样保留（`standalone-ai.json.broken-<时间戳>`），
 *   要排查或找回都还在；
 * - **只碰这一个文件**：同目录的 `main-config.jsonc`、`mcp.json`、附件等一律不动；
 * - **失败不抛**：没有文件、改名失败都返回 `undefined`，调用方按「AI 暂不可用」继续。
 *
 * 注意：这是**桌面应用**的恢复策略。独立 CLI（纯 Node、没有系统密钥）读到密文文件时仍然
 * 明确失败（`needs-cipher`）且不改动文件——那条不变量在 `ai-storage` 里，别在这里顺手改掉。
 * @module pet-xiaobai/src/standalone/ai-recovery
 */
import { existsSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { readAiSettings, type SecretCipher } from './ai-storage.ts';
import { currentPetDataDir } from '../host/pet-data-location.ts';

/** 密钥文件名（与 `standalone/ai-storage` 的落盘名一致）。 */
export const AI_SETTINGS_FILE = 'standalone-ai.json';

/** 生成文件名里的时间戳：去掉 Windows 不允许的 `:` 与 `.`。 */
function stampOf(now: Date): string {
  return now.toISOString().replace(/[:.]/g, '-');
}

/**
 * 列出数据根里已被隔离的旧密钥文件（只回文件名，不读内容）。
 *
 * 设置页据此提示「旧密钥解不开、已改名保留，请重新填写」——否则用户只会看到
 * 「还没有密钥」，以为配置被应用清掉了。
 *
 * @param dataDir - 数据根。
 * @param limit - 最多列几个（提示条放不下更多，默认 5）。
 * @returns 按名字排序的文件名；目录读不出来时为空数组。
 */
export function listBrokenAiSettings(dataDir: string, limit = 5): string[] {
  let names: string[];
  try {
    names = readdirSync(dataDir);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.startsWith(AI_SETTINGS_FILE + '.broken-'))
    .sort()
    .slice(0, limit);
}

/**
 * 把读不出的密钥文件改名保存，给应用让出一条能启动的路。
 *
 * @param dataDir - 数据根（`currentPetDataDir()` 的结果；密钥文件就在它下面）。
 * @param now - 时间戳来源（测试注入）；缺省当前时间。
 * @returns 改名后的绝对路径；文件不存在或改名失败时为 `undefined`。
 */
export function quarantineBrokenAiSettings(dataDir: string, now: Date = new Date()): string | undefined {
  const source = join(dataDir, AI_SETTINGS_FILE);
  if (!existsSync(source)) return undefined;
  const target = source + '.broken-' + stampOf(now);
  try {
    renameSync(source, target);
    return target;
  } catch {
    // 目录只读 / 文件被占用：调用方继续用「AI 不可用」跑，下一次启动会再试一次。
    return undefined;
  }
}

/**
 * 把被隔离的密钥文件试着恢复成正式配置（**解得开才恢复**）。
 *
 * 为什么要有这一步：隔离是为了让应用起得来，但隔离之后用户看到的就是「密钥没了」。
 * 只要解密条件恢复（最典型的是换回旧 Electron profile 的主密钥，见 `app/legacy-profile`），
 * 那份文件里还是完整的用户密钥——能解开就该还给他，而不是让他重新填一遍。
 *
 * 顺序与边界：
 * - 已有 `standalone-ai.json` 就不动（有正式配置时不做任何试探）；
 * - 从**最新**的被隔离文件往前试，每次「改名 → 试着读 → 读不出就改回去」；
 * - 读得出 = 它就是正式配置，保留在正式文件名上；一个都读不出 = 全部放回原名。
 *
 * @param dataDir - 数据根（被隔离文件所在目录）。
 * @param tryRead - 用当前解密接缝读一次正式文件；能读出来就正常返回，读不出就抛。
 * @returns 被恢复的那个文件名；没有可恢复的（或都解不开）时为 `undefined`。
 */
export async function restoreBrokenAiSettings(
  dataDir: string,
  tryRead: () => Promise<unknown>,
): Promise<string | undefined> {
  const canonical = join(dataDir, AI_SETTINGS_FILE);
  if (existsSync(canonical)) return undefined;
  const candidates = listBrokenAiSettings(dataDir, 20).reverse();
  for (const name of candidates) {
    const source = join(dataDir, name);
    try {
      renameSync(source, canonical);
    } catch {
      continue;
    }
    try {
      await tryRead();
      return name;
    } catch {
      // 还是解不开：原样改回被隔离的名字，下一次（换了主密钥之后）再试。
      try {
        renameSync(canonical, source);
      } catch {
        /* 改不回去就留在正式文件名上，下次启动 quarantine 会再判一次 */
      }
    }
  }
  return undefined;
}

/**
 * 当前解密接缝能读到什么程度——启动时用它决定「要不要沿用旧 Electron profile 的主密钥」。
 *
 * - `ok`：正式文件读得出来，当前主密钥是对的；
 * - `unreadable`：正式文件在，但解不开（密文与当前主密钥不配对）；
 * - `broken-only`：正式文件不在，但有被隔离的旧文件（密钥可能就在里面，只是当前解不开）；
 * - `absent`：什么文件都没有，没有需要保护的东西。
 */
export type AiSettingsProbe = 'ok' | 'unreadable' | 'broken-only' | 'absent';

/**
 * 探测本机 AI 配置能不能用当前解密接缝读出来（只读，不改任何文件）。
 *
 * @param home - DSH_HOME。
 * @param cipher - 解密接缝；独立 CLI（无系统密钥）传 undefined。
 * @returns 见 {@link AiSettingsProbe}。
 */
export async function probeAiSettings(home: string, cipher?: SecretCipher): Promise<AiSettingsProbe> {
  const dataDir = currentPetDataDir(home);
  if (!existsSync(join(dataDir, AI_SETTINGS_FILE))) {
    return listBrokenAiSettings(dataDir, 1).length > 0 ? 'broken-only' : 'absent';
  }
  try {
    await readAiSettings(home, cipher);
    return 'ok';
  } catch {
    return 'unreadable';
  }
}
