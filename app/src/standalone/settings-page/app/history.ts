/**
 * 「聊天」分区的两个视图：对话面板（既有）与工具执行 / 审批记录（A1 迁移：`script/history.ts` 的真模块版）。
 *
 * 记录来自 `GET /agent/history`：条目与审计同源（参数已脱敏、正文永不入库），只在进程内保留最近 200 条。
 * 这里只读；能回应的审批在「助理」或 `/agent/approvals` 那套里，不在历史里再开一个入口。
 * @module pet-xiaobai/src/standalone/settings-page/app/history
 */

import { byId, callApi, make } from './core.ts';
import { badge, mount, sinceText, foldCard } from './rows.ts';

/** 一条执行记录 / 审批记录（字段与审计条目一致，缺的就不显示）。 */
export interface HistoryEntry {
  readonly kind?: string;
  readonly tool?: string;
  readonly ok?: boolean;
  readonly reason?: string;
  readonly riskLabel?: string;
  readonly inputOrigin?: string;
  readonly durationMs?: number;
  readonly approval?: string;
  readonly argsSummary?: string;
  readonly verdict?: string;
  readonly at?: number;
}

/** 执行记录的游标与缓存。 */
export const historyView: {
  entries: HistoryEntry[];
  next: number;
  loading: boolean;
  error: string;
  view: 'dialog' | 'history';
} = { entries: [], next: 0, loading: false, error: '', view: 'dialog' };

/** 审批终态的说法。 */
export function historyVerdictLabel(verdict: string | undefined): string {
  if (verdict === 'approved') return '已批准';
  if (verdict === 'denied') return '已拒绝';
  if (verdict === 'timeout') return '已超时';
  if (verdict === 'cancelled') return '已作废';
  return '等待中';
}

/** 一条记录压成一行：工具执行说「哪个工具 + 参数摘要 + 结果」，审批说「哪个工具 + 结论」。 */
export function historyRow(entry: HistoryEntry): HTMLElement {
  const isTool = entry.kind === 'tool';
  const title = isTool
    ? String(entry.tool ?? '—') +
      (entry.ok === false ? ' · 失败' : '') +
      (entry.reason ? '（' + String(entry.reason) + '）' : '')
    : String(entry.tool ?? '—') + ' · ' + String(entry.riskLabel ?? '');
  const meta = isTool
    ? '来源 ' +
      String(entry.inputOrigin ?? '—') +
      ' · ' +
      String(Number(entry.durationMs) || 0) +
      'ms' +
      (entry.approval ? ' · 审批 ' + historyVerdictLabel(entry.approval) : '')
    : '参数 ' + String(entry.argsSummary ?? '');
  const desc = isTool ? String(entry.argsSummary ?? '') : String(entry.reason ?? '');
  const state = isTool
    ? badge(entry.ok === false ? 'warn' : 'ok', entry.ok === false ? '失败' : '成功')
    : badge(
        entry.verdict === 'approved' ? 'ok' : entry.verdict === 'pending' ? 'warn' : 'off',
        historyVerdictLabel(entry.verdict),
      );
  return make('div', { class: 'rowItem' }, [
    make('span', { class: 'rowIcon', text: isTool ? '⚙' : '!' }),
    make('div', { class: 'rowMain' }, [
      make('span', { class: 'rowTitle', text: title }),
      make('span', { class: 'rowDesc', text: desc || '（无参数）' }),
      make('span', { class: 'rowMeta', text: meta + ' · ' + sinceText(entry.at) }),
    ]),
    state,
  ]);
}

/** 拉执行记录（默认拿最近 50 条）。 */
export async function loadHistory(): Promise<void> {
  historyView.loading = true;
  historyView.error = '';
  renderHistory();
  try {
    const result = await callApi<{ entries?: unknown; next?: unknown }>('GET', '/agent/history?limit=50');
    historyView.entries = Array.isArray(result?.entries) ? (result.entries as HistoryEntry[]).slice().reverse() : [];
    historyView.next = Number(result?.next) || 0;
  } catch (error) {
    historyView.error = error instanceof Error ? error.message : String(error);
  } finally {
    historyView.loading = false;
    renderHistory();
  }
}

/** 切「对话 / 执行记录」两个视图：只切显隐，不重挂对话面板（它有自己的状态）。 */
export function selectChatView(view: string): void {
  historyView.view = view === 'history' ? 'history' : 'dialog';
  const dialog = byId('pet-chat-root');
  const records = byId('chat-history');
  const dialogBtn = byId('chat-view-dialog');
  const historyBtn = byId('chat-view-history');
  if (dialog) dialog.hidden = historyView.view !== 'dialog';
  if (records) records.hidden = historyView.view !== 'history';
  if (dialogBtn) dialogBtn.setAttribute('aria-pressed', historyView.view === 'dialog' ? 'true' : 'false');
  if (historyBtn) historyBtn.setAttribute('aria-pressed', historyView.view === 'history' ? 'true' : 'false');
  if (historyView.view === 'history') void loadHistory();
}

/** 画执行记录。 */
export function renderHistory(): void {
  const host = byId('history-cards');
  if (!host) return;
  if (historyView.loading) {
    mount(host, [make('p', { class: 'empty', text: '正在读取执行记录…' })]);
    return;
  }
  if (historyView.error !== '') {
    mount(host, [make('p', { class: 'note warn', text: '读取失败：' + historyView.error })]);
    return;
  }
  const rows = historyView.entries.map(historyRow);
  mount(host, [
    foldCard(
      '工具执行与审批记录',
      rows.length === 0
        ? '还没有记录（让桌宠用一次工具就有了）'
        : '共 ' + String(rows.length) + ' 条 · 参数已脱敏；本次运行只保留最近 200 条',
      [
        rows.length === 0
          ? make('p', { class: 'empty', text: '还没有记录（让桌宠用一次工具就有了）。' })
          : make('div', { class: 'rowList' }, rows),
        make('div', { class: 'testRow' }, [
          make('button', { class: 'btn ghost', type: 'button', text: '刷新', onclick: () => void loadHistory() }),
          make('span', { class: 'status', text: '游标 next = ' + String(historyView.next) }),
        ]),
      ],
    ),
  ]);
}
