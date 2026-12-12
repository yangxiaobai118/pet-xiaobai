/**
 * 独立模式的本机密钥文件读写：权限、原子替换、大小上限，以及可选的**整文件加密**。
 *
 * 不负责设置语义与校验（见 ai-config），也不决定文件该放在哪个目录。
 *
 * 两种形态：
 * - **有 cipher**（Electron 应用，`safeStorage` → Windows DPAPI）：文件是信封
 *   `{ format, version, cipher, data }`，`data` 是密文；磁盘上搜不到任何明文密钥。
 * - **无 cipher**（独立 CLI，没有 Electron）：保持明文 JSON + 文件权限（0600 / 仅当前 SID）。
 *
 * 必须始终成立：写入先在空临时文件上收紧权限再原子替换；读取拒绝符号链接、超限文件与过宽的 ACL；
 * 加密文件在没有 cipher 时**明确失败**，绝不静默重置成默认配置（那等于悄悄丢掉用户的密钥）。
 *
 * 读写 API 是异步的，只因为加密接缝可能是异步的（Electron 45+ 的 `safeStorage` 异步接口，
 * 同步那条每次调用都会打一条 deprecation 警告）；盘上形态与失败分类不因此改变。
 * @module pet-xiaobai/src/standalone/ai-storage
 */
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  constants,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

import { currentPetDataDir } from '../host/pet-data-location.ts';

/** 明文配置（解密后的 JSON）的字节上限。 */
const MAX_CONFIG_BYTES = 32_768;

/** 信封文件的字节上限：base64 会把载荷放大 4/3，留一倍余量。 */
const MAX_ENVELOPE_BYTES = MAX_CONFIG_BYTES * 2;

/** 信封里的格式标识：只有本模块写的文件才会带它。 */
const ENVELOPE_FORMAT = 'pet-xiaobai-secret';

/** 信封版本：换结构时递增，旧版本按「读不懂」处理。 */
const ENVELOPE_VERSION = 2;

/**
 * 加密接缝：由运行形态注入（Electron 的 `safeStorage`，或测试替身）。
 *
 * 为什么要有这一层：`safeStorage` 只在 Electron 主进程里可用，而设置存储还要在
 * 纯 Node 的独立 CLI 与单测里跑。接缝让「怎么加密」成为注入项，存储层本身不依赖 Electron。
 */
export interface SecretCipher {
  /** 实现标识，写进文件头；本运行时与文件里的标识不一致时按「解不开」处理。 */
  readonly id: string;
  /**
   * 加密一段明文。
   *
   * 允许返回 Promise：Electron 45+ 的 `safeStorage.encryptStringAsync` 是异步的，而同步那条
   * 每次调用都会打一条 deprecation 警告。存储层不替实现决定同步还是异步，但**必须始终成立**：
   * 调用方一律 `await` 结果，绝不假设它已经是字符串。
   * @param plain - 待加密的 JSON 文本。
   * @returns 可直接进 JSON 文件的字符串（通常是 base64），或它的 Promise。
   */
  encrypt(plain: string): string | Promise<string>;
  /**
   * 解密一段密文。
   *
   * 与 {@link encrypt} 同一口径：可能是 Promise，调用方必须 `await`。
   * @param payload - {@link encrypt} 交出的字符串。
   * @returns 原始 JSON 文本，或它的 Promise。
   * @throws 密钥换了、文件被改过或换了机器时抛出（异步实现以 Promise 拒绝的形式抛出）。
   */
  decrypt(payload: string): string | Promise<string>;
}

/** 失败类型：只用于日志与诊断，绝不含文件内容。 */
export type SecretStorageFailure = 'unsafe' | 'oversize' | 'needs-cipher' | 'decrypt-failed' | 'invalid-content';

/**
 * 密钥文件的失败：调用方据此给用户**可操作**的提示，同时保证日志里不出现任何密钥内容。
 */
export class SecretStorageError extends Error {
  /** 失败类型；只用于日志与提示，不含文件内容。 */
  readonly failure: SecretStorageFailure;

  /**
   * @param failure - 失败类型。
   */
  constructor(failure: SecretStorageFailure) {
    super('secret storage: ' + failure);
    this.name = 'SecretStorageError';
    // 不用 TS 的参数属性：本仓库的测试跑在 `--experimental-strip-types`（strip-only）下，
    // 参数属性属于需要代码生成的语法，会在加载期直接报 ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX。
    this.failure = failure;
  }
}

/** 一次读取的结果：值 + 是否来自加密文件（迁移用）。 */
export interface SecretFileReading {
  /** 解析后的配置值。 */
  readonly value: unknown;
  /** 读到的文件是否加密（信封）。 */
  readonly encrypted: boolean;
}

/** 加密文件的信封。 */
interface SecretEnvelope {
  readonly format: typeof ENVELOPE_FORMAT;
  readonly version: typeof ENVELOPE_VERSION;
  readonly cipher: string;
  readonly data: string;
}

/** 判断一个解析结果是不是本模块写的信封。 */
function isEnvelope(value: unknown): value is SecretEnvelope {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    record.format === ENVELOPE_FORMAT &&
    record.version === ENVELOPE_VERSION &&
    typeof record.cipher === 'string' &&
    typeof record.data === 'string'
  );
}

/** 只把权限授给当前用户；绝不把 shell 命令、账户名或未校验的 SID 交给 icacls。 */
function restrictFile(path: string): void {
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

/** 解析并准备配置目录，拒绝符号链接。 */
function configPath(home: string): string {
  const directory = currentPetDataDir(home);
  if (!existsSync(directory)) mkdirSync(directory, { recursive: true, mode: 0o700 });
  const info = lstatSync(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Unsafe settings directory');
  return join(directory, 'standalone-ai.json');
}

/**
 * 读取本机 AI 配置（含可选的解密）。
 *
 * 安全口径：先做路径 / 大小 / ACL 检查并收紧权限，再读内容；加密文件在没有 cipher 时
 * **明确失败**——静默当空文件处理会让用户以为密钥丢了，进而覆盖掉还没备份的那份。
 *
 * 为什么是异步的：解密接缝允许异步（Electron 45+ 的 `safeStorage.decryptStringAsync`），
 * 而同步那条每次读加密配置都会打一条 deprecation 警告。除了 `await` 解密结果，盘上逻辑
 * （检查、收紧权限、打开方式）与失败分类一律不变。
 *
 * @param home - DSH_HOME。
 * @param cipher - 可选的解密实现（Electron 应用传 safeStorage）。
 * @returns 配置值与「是否加密」；文件不存在时返回 undefined。
 * @throws {SecretStorageError} 路径、大小、权限不安全，或加密文件无法解密时。
 */
export async function readAiSettings(home: string, cipher?: SecretCipher): Promise<SecretFileReading | undefined> {
  const path = configPath(home);
  if (!existsSync(path)) return undefined;
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_ENVELOPE_BYTES) throw new SecretStorageError('unsafe');
  // 显式宽权限比读不到更危险：先拒绝，再由 restrictFile 收紧到当前 SID。
  // 这里创建的文件除当前 SID 外不应有任何显式授权。
  if (process.platform === 'win32') {
    const acl = execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe'), [path], {
      encoding: 'utf8',
      windowsHide: true,
    });
    if (/\b(?:Everyone|BUILTIN\\Users|Authenticated Users)\s*:/i.test(acl)) throw new SecretStorageError('unsafe');
  }
  restrictFile(path);
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let raw: string;
  try {
    if (fstatSync(fd).size > MAX_ENVELOPE_BYTES) throw new SecretStorageError('oversize');
    raw = readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new SecretStorageError('invalid-content');
  }
  if (!isEnvelope(parsed)) return { value: parsed, encrypted: false };

  if (cipher === undefined) throw new SecretStorageError('needs-cipher');
  // 换过实现标识的文件不硬解：宁可明确报错，也不要把乱码当配置。
  if (parsed.cipher !== cipher.id) throw new SecretStorageError('decrypt-failed');
  let plain: string;
  try {
    plain = await cipher.decrypt(parsed.data);
  } catch {
    throw new SecretStorageError('decrypt-failed');
  }
  if (Buffer.byteLength(plain, 'utf8') > MAX_CONFIG_BYTES) throw new SecretStorageError('oversize');
  try {
    return { value: JSON.parse(plain) as unknown, encrypted: true };
  } catch {
    throw new SecretStorageError('invalid-content');
  }
}

/**
 * 原子写入 AI 配置。
 *
 * 为什么是异步的：加密接缝允许异步（Electron 45+ 的 `safeStorage.encryptStringAsync`），
 * 而同步那条每次保存都会打一条 deprecation 警告。除了 `await` 加密结果，信封结构与编码
 * （`cipher` 标识 + base64 的 `data`）必须一字不动：已存在的密钥文件要照样解得开。
 *
 * @param home - DSH_HOME。
 * @param settings - 待持久化的成品配置。
 * @param cipher - 可选的加密实现；给了就写信封密文，不给就写明文 JSON（独立 CLI）。
 * @throws {SecretStorageError} 目录或权限不安全，或加密失败时。
 */
export async function writeAiSettings(home: string, settings: unknown, cipher?: SecretCipher): Promise<void> {
  const path = configPath(home);
  if (cipher === undefined) {
    writePrivateJson(path, settings);
    return;
  }
  let data: string;
  try {
    data = await cipher.encrypt(JSON.stringify(settings));
  } catch {
    // 加密失败（系统密钥不可用等）绝不能退回明文——那等于悄悄降级了安全承诺。
    throw new SecretStorageError('decrypt-failed');
  }
  const envelope: SecretEnvelope = { format: ENVELOPE_FORMAT, version: ENVELOPE_VERSION, cipher: cipher.id, data };
  writePrivateJson(path, envelope);
}

/**
 * 把 JSON 原子写入受信任目录。
 * @param path - 目标文件。
 * @param settings - 待写入的 JSON 值。
 * @throws 目录是符号链接或写入失败时抛出。
 */
export function writePrivateJson(path: string, settings: unknown): void {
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
    writeFileSync(fd, JSON.stringify(settings), { encoding: 'utf8' });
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
