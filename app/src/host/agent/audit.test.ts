/**
 * 审计落点（M3-3）的契约测试：JSONL 追加、按天分文件、按大小滚动、90 天清理、写失败不炸业务。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { AUDIT_RETENTION_DAYS, createFileAuditSink, createMemoryAuditSink, type AuditEntry } from './audit.ts';

/** 造一条审计事实。 */
function entry(overrides: Partial<AuditEntry> = {}): AuditEntry {
  return {
    ts: Date.parse('2026-03-04T05:06:07Z'),
    sessionId: 'sess-1',
    runId: 'run-1',
    action: 'tool',
    tool: 'builtin:file.read',
    argsSummary: '{"path":"a.txt"}',
    inputOrigin: 'user-typed',
    ok: true,
    ...overrides,
  };
}

describe('内存审计', () => {
  test('按写入顺序累积', () => {
    const sink = createMemoryAuditSink();
    sink.write(entry());
    sink.write(entry({ ok: false, reason: 'TOOL_FAILED' }));
    assert.equal(sink.entries.length, 2);
    assert.equal(sink.entries[1]!.reason, 'TOOL_FAILED');
  });
});

describe('文件审计', () => {
  test('按天分文件、一行一条 JSONL', () => {
    const dir = mkdtempSync(join(tmpdir(), 'audit-'));
    try {
      const sink = createFileAuditSink({ dir });
      sink.write(entry());
      sink.write(entry({ runId: 'run-2' }));
      const files = readdirSync(dir);
      assert.deepEqual(files, ['audit-2026-03-04.jsonl']);
      const lines = readFileSync(join(dir, files[0]!), 'utf8').trim().split('\n');
      assert.equal(lines.length, 2);
      assert.equal((JSON.parse(lines[0]!) as AuditEntry).runId, 'run-1');
      assert.equal((JSON.parse(lines[1]!) as AuditEntry).runId, 'run-2');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('超过单文件上限就滚动到下一个序号', () => {
    const dir = mkdtempSync(join(tmpdir(), 'audit-'));
    try {
      const sink = createFileAuditSink({ dir, maxBytesPerFile: 200 });
      for (let i = 0; i < 10; i += 1) sink.write(entry({ runId: 'run-' + i, argsSummary: 'x'.repeat(120) }));
      const files = readdirSync(dir).sort();
      assert.ok(files.length > 1, '应当滚动出多个文件：' + files.join(', '));
      assert.ok(files.includes('audit-2026-03-04.jsonl'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('清理：超过 90 天的文件被删，新的保留', () => {
    const dir = mkdtempSync(join(tmpdir(), 'audit-'));
    try {
      const old = join(dir, 'audit-2025-01-01.jsonl');
      const fresh = join(dir, 'audit-2026-03-04.jsonl');
      writeFileSync(old, '{}\n');
      writeFileSync(fresh, '{}\n');
      const now = Date.parse('2026-03-04T00:00:00Z');
      const tooOld = now - (AUDIT_RETENTION_DAYS + 1) * 24 * 60 * 60 * 1000;
      utimesSync(old, new Date(tooOld), new Date(tooOld));
      const removed = createFileAuditSink({ dir }).prune?.(now);
      assert.equal(removed, 1);
      assert.equal(existsSync(old), false);
      assert.equal(existsSync(fresh), true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('写失败只回调告警，绝不抛（审计不能把业务搞挂）', () => {
    const messages: string[] = [];
    // 指向一个不可能写成目录的路径：用文件当父目录
    const dir = mkdtempSync(join(tmpdir(), 'audit-'));
    try {
      const fileAsDir = join(dir, 'not-a-dir');
      writeFileSync(fileAsDir, '');
      const sink = createFileAuditSink({ dir: join(fileAsDir, 'audit'), onError: (m) => messages.push(m) });
      assert.doesNotThrow(() => sink.write(entry()));
      assert.equal(messages.length, 1);
      assert.match(messages[0]!, /审计写入失败/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
