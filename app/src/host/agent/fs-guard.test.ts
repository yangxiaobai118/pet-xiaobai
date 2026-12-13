/**
 * 工作区文件闸门（M3-3，硬规则 3）的契约测试：入口形态、`..`、符号链接逃逸、真实路径包含判断。
 *
 * 每条拒绝原因都单独钉：错误形态不同，给用户的话术也不同（「不允许绝对路径」 vs 「文件不存在」）。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { FsGuardError, readWorkspaceFile, resolveWorkspacePath } from './fs-guard.ts';

/** 造一个工作区：root/inner/a.txt 与外部目录 outside/secret.txt。 */
function workspace() {
  const base = mkdtempSync(join(tmpdir(), 'fs-guard-'));
  const root = join(base, 'root');
  const inner = join(root, 'inner');
  const outside = join(base, 'outside');
  mkdirSync(inner, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(inner, 'a.txt'), 'hello');
  writeFileSync(join(outside, 'secret.txt'), 'TOP-SECRET');
  return { base, root, outside, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

/** 断言抛出指定原因的 FsGuardError。 */
function assertDenied(fn: () => unknown, reason: string): void {
  assert.throws(
    fn,
    (error: unknown) => error instanceof FsGuardError && error.reason === reason,
    '期望拒绝原因 ' + reason,
  );
}

describe('resolveWorkspacePath —— 入口形态', () => {
  test('允许工作区内的相对路径（含子目录）', () => {
    const ws = workspace();
    try {
      assert.equal(resolveWorkspacePath(ws.root, 'inner/a.txt'), join(ws.root, 'inner', 'a.txt'));
      assert.equal(resolveWorkspacePath(ws.root, 'inner\\a.txt'), join(ws.root, 'inner', 'a.txt'), '反斜杠也归一');
    } finally {
      ws.cleanup();
    }
  });

  test('拒绝绝对路径、盘符与 UNC', () => {
    const ws = workspace();
    try {
      assertDenied(() => resolveWorkspacePath(ws.root, '/etc/passwd'), 'absolute');
      assertDenied(() => resolveWorkspacePath(ws.root, 'C:\\Windows\\win.ini'), 'absolute');
      assertDenied(() => resolveWorkspacePath(ws.root, '\\\\server\\share\\a.txt'), 'unc');
      assertDenied(() => resolveWorkspacePath(ws.root, '//server/share/a.txt'), 'unc');
    } finally {
      ws.cleanup();
    }
  });

  test('拒绝任何形式的 ..（含反斜杠写法）', () => {
    const ws = workspace();
    try {
      assertDenied(() => resolveWorkspacePath(ws.root, '../outside/secret.txt'), 'traversal');
      assertDenied(() => resolveWorkspacePath(ws.root, '..\\outside\\secret.txt'), 'traversal');
      assertDenied(() => resolveWorkspacePath(ws.root, 'inner/../../outside/secret.txt'), 'traversal');
    } finally {
      ws.cleanup();
    }
  });

  test('目标不存在 → missing（不把宿主真实路径回给调用方）', () => {
    const ws = workspace();
    try {
      assertDenied(() => resolveWorkspacePath(ws.root, 'inner/nope.txt'), 'missing');
    } finally {
      ws.cleanup();
    }
  });

  test('符号链接指向工作区外 → escape（包含判断在 realpath 之后）', () => {
    const ws = workspace();
    try {
      const link = join(ws.root, 'inner', 'escape.txt');
      try {
        symlinkSync(join(ws.outside, 'secret.txt'), link);
      } catch {
        // Windows 上创建符号链接需要开发者模式/管理员：没有权限时跳过这条（其余用例已覆盖包含判断）
        return;
      }
      assertDenied(() => resolveWorkspacePath(ws.root, 'inner/escape.txt'), 'escape');
    } finally {
      ws.cleanup();
    }
  });
});

describe('readWorkspaceFile', () => {
  test('正常读取', () => {
    const ws = workspace();
    try {
      const read = readWorkspaceFile(ws.root, 'inner/a.txt');
      assert.equal(read.text, 'hello');
      assert.equal(read.bytes, 5);
      assert.equal(read.truncated, false);
    } finally {
      ws.cleanup();
    }
  });

  test('超过上限时截断并标记（不允许把超大文件整份塞进上下文）', () => {
    const ws = workspace();
    try {
      writeFileSync(join(ws.root, 'inner', 'big.txt'), 'x'.repeat(100));
      const read = readWorkspaceFile(ws.root, 'inner/big.txt', { limitBytes: 10 });
      assert.equal(read.bytes, 10);
      assert.equal(read.truncated, true);
    } finally {
      ws.cleanup();
    }
  });

  test('目录不是文件 → not-file', () => {
    const ws = workspace();
    try {
      assertDenied(() => readWorkspaceFile(ws.root, 'inner'), 'not-file');
    } finally {
      ws.cleanup();
    }
  });
});
