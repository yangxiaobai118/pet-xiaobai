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
