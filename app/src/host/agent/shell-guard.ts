/**
 * Shell 执行闸门（M3-3，8.5 硬规则 4）：**默认关闭**；开启后仅允许命令白名单 + 固定工作目录 + 超时 + 输出截断。
 *
 * 反模式清单里明确写着「用字符串拼接构造 Shell 命令」是设计缺陷。这里的做法是
 * `spawn(command, args)` 且 `shell: false`——参数按数组传递，`;`、`|`、`$()` 在子进程里
 * 只是普通字符串，不存在被解释成第二条命令的路径。
 *
 * 不负责授权（审批在 ApprovalGate）、不负责脱敏（审计侧只记参数摘要）。
 * @module pet-xiaobai/src/host/agent/shell-guard
 */
import { spawn } from 'node:child_process';
import { basename, isAbsolute } from 'node:path';

/** 默认策略：关闭。要开必须显式给白名单与工作目录。 */
export interface ShellPolicy {
  /** 是否允许执行；缺省 false（硬规则 4：默认关闭）。 */
  readonly enabled: boolean;
  /** 允许执行的命令（可执行文件名白名单，不含路径）。 */
  readonly allowedCommands: readonly string[];
  /** 固定工作目录（绝对路径）。 */
  readonly cwd: string;
  /** 单次超时（ms）；缺省 60s（与 6.6 的工具超时一致）。 */
  readonly timeoutMs?: number;
  /** 输出上限（字节，stdout 与 stderr 各自）；缺省 8KB（与工具结果预算一致）。 */
  readonly maxOutputBytes?: number;
}

/** 拒绝原因。 */
export type ShellDenyReason = 'disabled' | 'not-allowed' | 'bad-cwd' | 'bad-arg';

/** Shell 执行被拒。 */
export class ShellGuardError extends Error {
  /** 拒绝原因。 */
  readonly reason: ShellDenyReason;

  /**
   * @param reason - 拒绝原因。
   */
  constructor(reason: ShellDenyReason) {
    super('shell-guard: ' + reason);
    this.name = 'ShellGuardError';
    this.reason = reason;
  }
}

/** 一次执行的结论。 */
export interface ShellRun {
  /** 退出码；被超时杀掉时为 null。 */
  readonly code: number | null;
  /** 标准输出（已截断）。 */
  readonly stdout: string;
  /** 标准错误（已截断）。 */
  readonly stderr: string;
  /** 输出是否被截断。 */
  readonly truncated: boolean;
  /** 是否因为超时被中止。 */
  readonly timedOut: boolean;
}

/** 默认输出上限。 */
export const DEFAULT_SHELL_OUTPUT_BYTES = 8 * 1024;
/** 默认超时。 */
export const DEFAULT_SHELL_TIMEOUT_MS = 60_000;

/**
 * 校验一条命令是否允许执行。
 *
 * @param policy - 策略。
 * @param command - 命令（可执行文件名，不含路径）。
 * @param args - 参数数组。
 * @returns 无；不允许时抛 {@link ShellGuardError}。
 */
export function assertAllowed(policy: ShellPolicy, command: string, args: readonly string[]): void {
  if (policy.enabled !== true) throw new ShellGuardError('disabled');
  if (!isAbsolute(policy.cwd)) throw new ShellGuardError('bad-cwd');
  // 命令只能是裸名字：带路径的命令等于绕过白名单（`/tmp/evil/node` 的 basename 也是 node）。
  if (command.trim() === '' || command !== basename(command) || command.includes('/') || command.includes('\\')) {
    throw new ShellGuardError('not-allowed');
  }
  const allowed = new Set(policy.allowedCommands.map((item) => item.toLowerCase()));
  if (!allowed.has(command.toLowerCase())) throw new ShellGuardError('not-allowed');
  for (const arg of args) {
    // NUL 会截断 C 字符串，是明确的注入面；其余字符按数组传递不会被 shell 解释。
    if (arg.includes('\u0000')) throw new ShellGuardError('bad-arg');
  }
}

/**
 * 执行一条被闸门允许的命令。
 *
 * @param policy - 策略（白名单、固定 cwd、超时、输出上限）。
 * @param command - 命令名。
 * @param args - 参数数组（**不经过 shell**）。
 * @returns 退出码与截断后的输出。
 * @throws {ShellGuardError} 策略不允许时（拒绝发生在 spawn 之前）。
 */
export function runGuardedCommand(
  policy: ShellPolicy,
  command: string,
  args: readonly string[] = [],
): Promise<ShellRun> {
  assertAllowed(policy, command, args);
  const timeoutMs = policy.timeoutMs ?? DEFAULT_SHELL_TIMEOUT_MS;
  const maxBytes = policy.maxOutputBytes ?? DEFAULT_SHELL_OUTPUT_BYTES;

  return new Promise<ShellRun>((resolveResult) => {
    const child = spawn(command, [...args], {
      cwd: policy.cwd,
      // 硬规则 4 的核心：不经过 shell。字符串拼接式命令在这里根本无法成立。
      shell: false,
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let truncated = false;
    let timedOut = false;

    const collect = (chunk: Buffer, target: 'out' | 'err'): void => {
      const text = chunk.toString('utf8');
      const current = target === 'out' ? stdout : stderr;
      if (current.length >= maxBytes) {
        truncated = true;
        return;
      }
      const room = maxBytes - current.length;
      const piece = text.length > room ? text.slice(0, room) : text;
      if (piece.length < text.length) truncated = true;
      if (target === 'out') stdout += piece;
      else stderr += piece;
    };

    child.stdout.on('data', (chunk: Buffer) => collect(chunk, 'out'));
    child.stderr.on('data', (chunk: Buffer) => collect(chunk, 'err'));

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    child.on('error', (error) => {
      clearTimeout(timer);
      resolveResult({ code: null, stdout, stderr: stderr + String(error.message), truncated, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolveResult({ code, stdout, stderr, truncated, timedOut });
    });
  });
}
