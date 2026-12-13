/**
 * 审计日志（M3-3，8.5 硬规则 6）：谁、在哪个会话/run、做了什么、依据什么授权、结果如何。
 *
 * 方案要求「保留 90 天」并可按会话回溯。这里落成 **JSONL 追加文件**（一行一条事实），
 * 而不是数据库——M3 阶段还没有数据库（见 `docs/audit/M3-SCOPE.md` 第五节），
 * 追加写 + 按大小滚动 + 按时间清理足以覆盖验收；M6 迁库时只需换掉 {@link AuditSink} 的实现。
 *
 * 铁律：
 * - **只记摘要**：参数摘要走 `summarizeArgs`（敏感键脱敏），正文与密钥永不入审计；
 * - 写失败只记警告，绝不让审计把业务搞挂；
 * - 条目是追加的，不做原地改写（审计的价值在于不可回头改）。
 * @module pet-xiaobai/src/host/agent/audit
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { ApprovalVerdict } from './approval-gate.ts';

/** 审计保留天数（8.5 硬规则 6）。 */
export const AUDIT_RETENTION_DAYS = 90;

/** 单个审计文件的滚动上限（字节）：超过就换下一个序号，避免一个文件无限长。 */
export const AUDIT_FILE_MAX_BYTES = 8 * 1024 * 1024;

/** 一条审计事实。 */
export interface AuditEntry {
  /** 发生时刻（epoch ms）。 */
  readonly ts: number;
  /** 会话 id。 */
  readonly sessionId: string;
  /** run id。 */
  readonly runId: string;
  /** 做了什么：`tool` 调用或 `run` 生命周期。 */
  readonly action: 'tool' | 'run';
  /** 工具引用（`action === 'tool'` 时）。 */
  readonly tool?: string;
  /** 参数摘要（已脱敏，`action === 'tool'` 时）。 */
  readonly argsSummary?: string;
  /** 触发这次调用的输入来源（决定是否可信，8.5 硬规则 2）。 */
  readonly inputOrigin?: string;
  /** 审批结果（需要审批时）。 */
  readonly approval?: ApprovalVerdict;
  /** 结果。 */
  readonly ok: boolean;
  /** 失败/终止原因（错误码或 finishReason）。 */
  readonly reason?: string;
  /** 耗时（ms）。 */
  readonly durationMs?: number;
}

/** 审计落点：默认写文件，测试可注入内存实现。 */
export interface AuditSink {
  /**
   * 写一条。
   * @param entry - 审计事实。
   */
  write(entry: AuditEntry): void;
  /** 清理过期文件（按 90 天）。 */
  prune?(nowMs?: number): number;
}

/** 文件审计：按天分文件 `audit-YYYY-MM-DD.jsonl`，按大小滚动到 `-2.jsonl`。 */
export interface FileAuditOptions {
  /** 目录（通常是插件数据根）。 */
  readonly dir: string;
  /** 保留天数；缺省 90。 */
  readonly retentionDays?: number;
  /** 单文件上限；缺省 8MB。 */
  readonly maxBytesPerFile?: number;
  /** 写失败时的告警出口（默认吞掉，绝不抛）。 */
  readonly onError?: (message: string) => void;
}

/** 取某天对应的审计文件名。 */
function fileNameFor(nowMs: number): string {
  return 'audit-' + new Date(nowMs).toISOString().slice(0, 10) + '.jsonl';
}

/**
 * 造一个文件审计落点。
 *
 * @param options - 目录、保留天数与单文件上限。
 * @returns 审计落点（写失败只回调告警）。
 */
export function createFileAuditSink(options: FileAuditOptions): AuditSink {
  const retentionDays = options.retentionDays ?? AUDIT_RETENTION_DAYS;
  const maxBytes = options.maxBytesPerFile ?? AUDIT_FILE_MAX_BYTES;
  const warn = options.onError ?? (() => {});
  // 本次运行内的滚动序号：同一进程里避开「每次都 stat 一遍」。
  let rollover = 0;
  let rolloverDay = '';

  /** 选一个可写的文件路径：超上限就换序号。 */
  const pathFor = (entry: AuditEntry): string => {
    const day = new Date(entry.ts).toISOString().slice(0, 10);
    if (day !== rolloverDay) {
      rolloverDay = day;
      rollover = 0;
    }
    const base = join(options.dir, fileNameFor(entry.ts));
    let candidate = rollover === 0 ? base : base.replace(/\.jsonl$/, '-' + (rollover + 1) + '.jsonl');
    try {
      if (existsSync(candidate) && statSync(candidate).size >= maxBytes) {
        rollover += 1;
        candidate = base.replace(/\.jsonl$/, '-' + (rollover + 1) + '.jsonl');
      }
    } catch {
      /* stat 失败就按原路径写，写的时候还会再兜一次 */
    }
    return candidate;
  };

  return {
    write(entry) {
      try {
        mkdirSync(options.dir, { recursive: true });
        const path = pathFor(entry);
        mkdirSync(dirname(path), { recursive: true });
        appendFileSync(path, JSON.stringify(entry) + '\n', { encoding: 'utf8' });
      } catch (error) {
        warn('审计写入失败：' + (error instanceof Error ? error.message : String(error)));
      }
    },
    prune(nowMs = Date.now()) {
      if (!existsSync(options.dir)) return 0;
      const cutoff = nowMs - retentionDays * 24 * 60 * 60 * 1000;
      let removed = 0;
      for (const name of readdirSync(options.dir)) {
        if (!/^audit-.*\.jsonl$/.test(name)) continue;
        const full = join(options.dir, name);
        try {
          if (statSync(full).mtimeMs < cutoff) {
            unlinkSync(full);
            removed += 1;
          }
        } catch {
          /* 删不掉就留着，下次再说 */
        }
      }
      return removed;
    },
  };
}

/** 内存审计（测试与临时装配用）。 */
export function createMemoryAuditSink(): AuditSink & { entries: AuditEntry[] } {
  const entries: AuditEntry[] = [];
  return {
    entries,
    write(entry) {
      entries.push(entry);
    },
  };
}
