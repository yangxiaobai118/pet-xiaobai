/**
 * 工作区文件访问闸门（M3-3，8.5 硬规则 3）：
 * 文件访问限定在工作区根目录白名单内，解析前 `realpath` 归一，拒绝 `..`、符号链接逃逸与 UNC 路径。
 *
 * 为什么单独一层：路径校验最容易被写「看起来对」的形式（比如只在字符串上查 `..`），
 * 而真正决定能否逃出去的是**解析后的真实路径**。这里只在 realpath 之后做包含判断，
 * 并且把「绝对路径 / 反斜杠 / UNC / 盘符」这些入口形态明确拒掉，避免下游各写一份。
 *
 * 不负责权限（那是宿主的事）、不递归列目录：只有「把一段相对路径安全地变成工作区内的真实路径」。
 * @module pet-xiaobai/src/host/agent/fs-guard
 */
import { closeSync, fstatSync, openSync, readSync, realpathSync, statSync, constants } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** 拒绝原因：调用方据此给可操作提示，且不泄露宿主真实路径。 */
export type FsDenyReason = 'absolute' | 'unc' | 'traversal' | 'escape' | 'missing' | 'not-file' | 'too-large';

/** 文件访问被拒。 */
export class FsGuardError extends Error {
  /** 拒绝原因。 */
  readonly reason: FsDenyReason;

  /**
   * @param reason - 拒绝原因。
   */
  constructor(reason: FsDenyReason) {
    super('fs-guard: ' + reason);
    this.name = 'FsGuardError';
    this.reason = reason;
  }
}

/** 读取一个工作区文件的结论。 */
export interface WorkspaceRead {
  /** 文本正文（UTF-8）。 */
  readonly text: string;
  /** 实际读到的字节数。 */
  readonly bytes: number;
  /** 是否因为超过上限被截断。 */
  readonly truncated: boolean;
}

/** 默认单次读取上限：16 MiB（再大也不该整份塞进模型上下文）。 */
export const DEFAULT_READ_LIMIT_BYTES = 16 * 1024 * 1024;

/**
 * 把一段**相对**路径解析成工作区内的真实路径（硬规则 3 的唯一入口）。
 *
 * @param root - 工作区根（绝对路径）。
 * @param candidate - 相对路径；绝对路径、UNC、含 `..` 的路径一律拒绝。
 * @returns 归一后的真实绝对路径。
 * @throws {FsGuardError} 越权形态或目标不存在时。
 */
export function resolveWorkspacePath(root: string, candidate: string): string {
  if (typeof candidate !== 'string' || candidate.trim() === '') throw new FsGuardError('missing');
  // UNC 先判：`\\server\share` 在 Windows 上是网络路径，允许它等于把工作区边界交给别人。
  if (candidate.startsWith('\\\\') || candidate.startsWith('//')) throw new FsGuardError('unc');
  if (isAbsolute(candidate) || /^[a-zA-Z]:/.test(candidate)) throw new FsGuardError('absolute');
  // 统一分隔符后再看 `..`：Windows 上 `..\` 与 `../` 都能逃，而 `isAbsolute` 管不到。
  const normalized = candidate.replace(/\\/g, '/');
  if (normalized.split('/').includes('..')) throw new FsGuardError('traversal');

  const realRoot = realpathSync(resolve(root));
  const target = resolve(realRoot, candidate);
  let realTarget: string;
  try {
    realTarget = realpathSync(target);
  } catch {
    throw new FsGuardError('missing');
  }
  // 包含判断在 realpath 之后做：符号链接指到工作区外时，这里会看到真实落点并拒绝。
  const rel = relative(realRoot, realTarget);
  if (rel === '') return realRoot;
  if (rel.startsWith('..') || isAbsolute(rel) || rel.split(sep).includes('..')) throw new FsGuardError('escape');
  return realTarget;
}

/**
 * 把一段相对路径解析成工作区内**将要写入**的位置（目标可以还不存在）。
 *
 * 与 {@link resolveWorkspacePath} 的差别只有一处：目标不存在时不再拒绝，而是先 realpath
 * 它的**父目录**、确认父目录在工作区内，再拼回文件名。这样既保住「逃逸判在解析之后」这条，
 * 也让「写一个新文件」成为可能——否则写入工具永远只能覆盖已有文件。
 *
 * @param root - 工作区根（绝对路径）。
 * @param candidate - 相对路径；绝对路径、UNC、含 `..` 的路径一律拒绝。
 * @returns 目标绝对路径（可能尚不存在）。
 * @throws {FsGuardError} 路径形态非法、父目录不存在或解析后跑出工作区时。
 */
export function resolveWorkspaceTarget(root: string, candidate: string): string {
  if (typeof candidate !== 'string' || candidate.trim() === '') throw new FsGuardError('missing');
  if (candidate.startsWith('\\\\') || candidate.startsWith('//')) throw new FsGuardError('unc');
  if (isAbsolute(candidate) || /^[a-zA-Z]:/.test(candidate)) throw new FsGuardError('absolute');
  const normalized = candidate.replace(/\\/g, '/');
  if (normalized.split('/').includes('..')) throw new FsGuardError('traversal');

  const realRoot = realpathSync(resolve(root));
  const target = resolve(realRoot, candidate);
  const parent = dirname(target);
  let realParent: string;
  try {
    realParent = realpathSync(parent);
  } catch {
    // 父目录都不存在：不是「新文件」，是调用方编了一条路径
    throw new FsGuardError('missing');
  }
  const rel = relative(realRoot, realParent);
  if (rel !== '' && (rel.startsWith('..') || isAbsolute(rel) || rel.split(sep).includes('..'))) {
    throw new FsGuardError('escape');
  }
  // 已存在的目标要按真实落点判（符号链接指到工作区外时必须拒绝）；不存在的按父目录 + 文件名判
  try {
    const realTarget = realpathSync(target);
    const targetRel = relative(realRoot, realTarget);
    if (
      targetRel !== '' &&
      (targetRel.startsWith('..') || isAbsolute(targetRel) || targetRel.split(sep).includes('..'))
    ) {
      throw new FsGuardError('escape');
    }
    return realTarget;
  } catch (error) {
    if (error instanceof FsGuardError) throw error;
    return join(realParent, basename(target));
  }
}

/**
 * 读取工作区内的一个文件。
 *
 * @param root - 工作区根。
 * @param candidate - 相对路径。
 * @param options - `limitBytes` 覆盖单次读取上限。
 * @returns 正文、字节数与截断标记。
 * @throws {FsGuardError} 路径越权、目标不是普通文件或读取超限时。
 */
export function readWorkspaceFile(
  root: string,
  candidate: string,
  options: { limitBytes?: number } = {},
): WorkspaceRead {
  const limit = options.limitBytes ?? DEFAULT_READ_LIMIT_BYTES;
  const real = resolveWorkspacePath(root, candidate);
  const stat = statSync(real, { throwIfNoEntry: false });
  if (stat === undefined) throw new FsGuardError('missing');
  if (!stat.isFile()) throw new FsGuardError('not-file');
  // 打开后再 fstat 一次：避免「stat 之后被换成别的文件」的窗口。
  const fd = openSync(real, constants.O_RDONLY);
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile()) throw new FsGuardError('not-file');
    const take = Math.min(opened.size, limit);
    const buffer = Buffer.alloc(take);
    const bytes = take === 0 ? 0 : readSync(fd, buffer, 0, take, 0);
    return { text: buffer.subarray(0, bytes).toString('utf8'), bytes, truncated: opened.size > limit };
  } finally {
    closeSync(fd);
  }
}
