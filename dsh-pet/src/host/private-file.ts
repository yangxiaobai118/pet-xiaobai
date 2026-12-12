/**
 * 私密 JSON 文件的原子写与权限收紧：先建空临时文件、把权限收到当前用户，再写内容并原子替换。
 *
 * 两个使用方：
 * - 独立模式的 AI 密钥文件（`standalone/ai-storage`，可再套一层 safeStorage 加密）；
 * - 助理通道的密钥文件（`assistant/channel-config`）。
 *
 * Windows 上不把未校验的账户名交给 icacls：先 `whoami /user` 拿到 SID，再只授这个 SID。
 * 非 Windows 走 `chmod 0600`。目录必须是普通目录（拒绝符号链接），否则写入等于把密钥放到别处。
 *
 * @module pet-xiaobai/src/host/private-file
 */
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  lstatSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

/**
 * 只把权限授给当前用户；绝不把 shell 命令、账户名或未校验的 SID 交给 icacls。
 *
 * @param path - 已经存在的文件。
 * @throws 无法识别当前用户 SID 或 icacls 失败时抛出。
 */
export function restrictFile(path: string): void {
  if (process.platform !== 'win32') {
    chmodSync(path, 0o600);
    return;
  }
  const identity = execFileSync(
    join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe'),
    ['/user', '/fo', 'csv', '/nh'],
    { encoding: 'utf8', windowsHide: true },
  );
  const sid = identity.match(/\bS-1-\d+(?:-\d+)+\b/)?.[0];
  if (!sid) throw new Error('Cannot identify file owner');
  execFileSync(
    join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe'),
    [path, '/inheritance:r', '/grant:r', `*${sid}:F`],
    { stdio: 'pipe', windowsHide: true },
  );
}

/**
 * 把 JSON 原子写入受信任目录（先收紧权限再写内容）。
 *
 * @param path - 目标文件（目录必须已存在且是普通目录）。
 * @param value - 待写入的 JSON 值。
 * @throws 目录/文件是符号链接，或写入失败时抛出。
 */
export function writePrivateJson(path: string, value: unknown): void {
  // 先确认目录是普通目录，避免被符号链接带到别处。
  const directory = lstatSync(dirname(path));
  if (!directory.isDirectory() || directory.isSymbolicLink()) throw new Error('Unsafe private file directory');
  if (existsSync(path) && (!lstatSync(path).isFile() || lstatSync(path).isSymbolicLink()))
    throw new Error('Unsafe settings file');
  const temporary = `${path}.${randomUUID()}.tmp`;
  // 先建空临时文件并收紧权限，再写入任何密钥，避免密钥短暂落进宽权限文件。
  const fd = openSync(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
  try {
    restrictFile(temporary);
    writeFileSync(fd, JSON.stringify(value), { encoding: 'utf8' });
    fsyncSync(fd);
    closeSync(fd);
  } catch (error) {
    closeSync(fd);
    unlinkSync(temporary);
    throw error;
  }
  try {
    renameSync(temporary, path);
  } catch (error) {
    unlinkSync(temporary);
    throw error;
  }
}
