/**
 * Shell 闸门（M3-3，硬规则 4）的契约测试：默认关闭、白名单、不经 shell、超时、截断。
 *
 * 全部用 `process.execPath`（Node 自己）当被允许命令，不依赖系统里的其他可执行文件。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import {
  DEFAULT_SHELL_OUTPUT_BYTES,
  DEFAULT_SHELL_TIMEOUT_MS,
  ShellGuardError,
  runGuardedCommand,
} from './shell-guard.ts';

/** 造一份「允许 node」的策略。 */
function policy(overrides: Record<string, unknown> = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'shell-guard-'));
  return {
    cwd,
    cleanup: () => rmSync(cwd, { recursive: true, force: true }),
    value: { enabled: true, allowedCommands: ['node'], cwd, ...overrides },
  };
}

/** 断言拒绝原因。 */
function assertDenied(fn: () => unknown, reason: string): void {
  assert.throws(
    fn,
    (error: unknown) => error instanceof ShellGuardError && error.reason === reason,
    '期望拒绝原因 ' + reason,
  );
}

describe('runGuardedCommand —— 默认关闭与白名单', () => {
  test('默认关闭：不给策略就是拒绝', async () => {
    const ctx = policy({ enabled: false });
    try {
      assertDenied(
        () => runGuardedCommand({ enabled: false, allowedCommands: ['node'], cwd: ctx.cwd }, 'node'),
        'disabled',
      );
    } finally {
      ctx.cleanup();
    }
  });

  test('不在白名单的命令被拒（拒绝发生在 spawn 之前）', () => {
    const ctx = policy();
    try {
      assertDenied(() => runGuardedCommand(ctx.value, 'powershell', ['-Command', 'rm -rf /']), 'not-allowed');
      assertDenied(() => runGuardedCommand(ctx.value, 'cmd', ['/c', 'dir']), 'not-allowed');
    } finally {
      ctx.cleanup();
    }
  });

  test('带路径的命令被拒（basename 相同也不行，否则等于绕过白名单）', () => {
    const ctx = policy();
    try {
      assertDenied(() => runGuardedCommand(ctx.value, '/usr/bin/node', []), 'not-allowed');
      assertDenied(() => runGuardedCommand(ctx.value, '.\\node', []), 'not-allowed');
    } finally {
      ctx.cleanup();
    }
  });

  test('工作目录必须是绝对路径', () => {
    const ctx = policy();
    try {
      assertDenied(() => runGuardedCommand({ ...ctx.value, cwd: 'relative/dir' }, 'node', []), 'bad-cwd');
    } finally {
      ctx.cleanup();
    }
  });

  test('参数里的 NUL 被拒（明确的注入面）', () => {
    const ctx = policy();
    try {
      assertDenied(() => runGuardedCommand(ctx.value, 'node', ['-e', 'x\u0000y']), 'bad-arg');
    } finally {
      ctx.cleanup();
    }
  });
});

describe('runGuardedCommand —— 执行', () => {
  test('正常执行：退出码与输出', async () => {
    const ctx = policy();
    try {
      const run = await runGuardedCommand(ctx.value, 'node', ['-e', 'process.stdout.write("hi")']);
      assert.equal(run.code, 0);
      assert.equal(run.stdout, 'hi');
      assert.equal(run.timedOut, false);
    } finally {
      ctx.cleanup();
    }
  });

  test('硬规则 4：不经 shell —— 元字符只是普通参数', async () => {
    const ctx = policy();
    try {
      // 若经过 shell，这行会被解释成两条命令（第二条会写文件）；按数组传递则原样回显。
      const payload = 'a; echo HACKED';
      const run = await runGuardedCommand(ctx.value, 'node', ['-e', 'process.stdout.write(process.argv[1])', payload]);
      assert.equal(run.stdout, payload, '参数应原样到达，不被 shell 解释');
      assert.equal(run.stdout.includes('HACKED\n'), false);
    } finally {
      ctx.cleanup();
    }
  });

  test('超时：杀掉子进程并标记 timedOut', async () => {
    const ctx = policy();
    try {
      const run = await runGuardedCommand({ ...ctx.value, timeoutMs: 50 }, 'node', [
        '-e',
        'setTimeout(() => process.stdout.write("late"), 5000)',
      ]);
      assert.equal(run.timedOut, true);
      assert.equal(run.stdout, '', '超时前不该有输出');
    } finally {
      ctx.cleanup();
    }
  });

  test('输出超过上限按字节截断并标记', async () => {
    const ctx = policy();
    try {
      const run = await runGuardedCommand({ ...ctx.value, maxOutputBytes: 8 }, 'node', [
        '-e',
        'process.stdout.write("x".repeat(100))',
      ]);
      assert.equal(run.truncated, true);
      assert.ok(run.stdout.length <= 8, '输出应被截到 8 字节：' + run.stdout.length);
    } finally {
      ctx.cleanup();
    }
  });
});

describe('默认预算', () => {
  test('与 6.6 对齐：60s 超时、8KB 输出上限', () => {
    assert.equal(DEFAULT_SHELL_TIMEOUT_MS, 60_000);
    assert.equal(DEFAULT_SHELL_OUTPUT_BYTES, 8 * 1024);
  });
});
