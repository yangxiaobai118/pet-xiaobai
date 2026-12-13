/**
 * 控制面板的只读数据层：一次并发拉齐，四个分区（首页 / 助理 / 模型 / 记忆）共读同一份
 * （A1 迁移：`script/overview.ts` 的数据部分）。
 *
 * 数据全部来自宿主已有端点，外加 P1 新增的 `GET /agent/stats`（计数）与 `GET /memory/overview`
 * （每宠物记忆概览）。分区切换时再刷一次；同一个 Promise 复用，连点不会打出一串重复请求。
 * 不写任何东西：这里的每个数字都能在别的分区或接口里找到出处，没有的就显示「未实现 / 未配置」。
 *
 * 与旧片段的差别：数据到齐后不再直接调 `renderDash()` 这批名字，改成走面板注册表（见 `./registry`）。
 * @module pet-xiaobai/src/standalone/settings-page/app/overview
 */

import { callApi, TOKEN } from './core.ts';
import { panels } from './registry.ts';

/** `/standalone-ai/settings` 的地址（与 `/config` 是两套，别混）。 */
const AI_SETTINGS_URL = '/standalone-ai/settings';

/** 一次并发拉齐的只读数据；字段缺失一律是 `null`（对应端点失败）。 */
export interface OverviewData {
  runs: unknown;
  approvals: unknown;
  stats: unknown;
  memoryOverview: unknown;
  ai: unknown;
  voices: unknown;
  hear: unknown;
  memoryProviders: unknown;
  balanceProviders: unknown;
  channels: unknown;
  sessions: unknown;
  outbox: unknown;
  todos: unknown;
  notes: unknown;
  snapshot: unknown;
  latency: unknown;
  mcp: unknown;
  /** 脱敏后的 MCP 服务清单（`GET /agent/mcp/servers`，与状态快照 `mcp` 分开存）。 */
  mcpServers?: unknown;
}

/** 最近一次拉到的只读数据；null = 还没拉过。 */
export let overview: OverviewData | null = null;

/** 写入只读数据（`loadOverview` 与单测共用；模块内 `let` 不能从外部直接赋值）。 */
export function setOverviewData(next: OverviewData | null): void {
  overview = next;
}

/** 在途的那次加载（并发点击复用同一个）。 */
let overviewLoading: Promise<OverviewData> | null = null;

/**
 * 读 AI 设置：走独立地址、禁跟随重定向（读到别处去了要当失败），错误换成能照做的文案。
 */
async function aiRequest(method: string, body?: unknown): Promise<unknown> {
  const response = await fetch(AI_SETTINGS_URL, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    headers: body
      ? { 'X-Pet-Xiaobai-Token': TOKEN, 'Content-Type': 'application/json' }
      : { 'X-Pet-Xiaobai-Token': TOKEN },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    if (response.status === 403) throw new Error('打开凭据已失效。请从桌宠菜单重新打开设置。');
    const data: unknown = await response.json().catch(() => null);
    const record = (data ?? {}) as { message?: unknown; error?: unknown };
    throw new Error(
      (typeof record.message === 'string' ? record.message : '') ||
        (typeof record.error === 'string' ? record.error : '') ||
        '本机接口暂时无法处理请求',
    );
  }
  return response.json().catch(() => null);
}

/**
 * 拉一批只读数据（失败的分区各自留空，不拖垮整页）。
 *
 * @returns 本次的只读数据（并发调用返回同一个 Promise）。
 */
export function loadOverview(): Promise<OverviewData> {
  if (overviewLoading !== null) return overviewLoading;
  overviewLoading = (async () => {
    const [
      runs,
      approvals,
      stats,
      memoryOverview,
      ai,
      voices,
      hear,
      memoryProviders,
      balanceProviders,
      channels,
      sessions,
      outbox,
      todos,
      notes,
      snapshot,
      latency,
      mcp,
    ] = await Promise.all([
      callApi<unknown>('GET', '/agent/runs').catch(() => null),
      callApi<unknown>('GET', '/agent/approvals').catch(() => null),
      callApi<unknown>('GET', '/agent/stats').catch(() => null),
      callApi<unknown>('GET', '/memory/overview').catch(() => null),
      aiRequest('GET').catch(() => null),
      callApi<unknown>('GET', '/voice/voices').catch(() => null),
      callApi<unknown>('GET', '/voice/hear-providers').catch(() => null),
      callApi<unknown>('GET', '/memory/providers').catch(() => null),
      callApi<unknown>('GET', '/balance/providers').catch(() => null),
      callApi<unknown>('GET', '/assistant/channels').catch(() => null),
      callApi<unknown>('GET', '/assistant/sessions').catch(() => null),
      callApi<unknown>('GET', '/assistant/outbox?after=0').catch(() => null),
      callApi<unknown>('GET', '/todos').catch(() => null),
      callApi<unknown>('GET', '/notes').catch(() => null),
      callApi<unknown>('GET', '/state').catch(() => null),
      callApi<unknown>('GET', '/llm-latency').catch(() => null),
      callApi<unknown>('GET', '/agent/mcp').catch(() => null),
    ]);
    const data: OverviewData = {
      runs,
      approvals,
      stats,
      memoryOverview,
      ai,
      voices,
      hear,
      memoryProviders,
      balanceProviders,
      channels,
      sessions,
      outbox,
      todos,
      notes,
      snapshot,
      latency,
      mcp,
    };
    setOverviewData(data);
    overviewLoading = null;
    renderReadOnlySections();
    return data;
  })();
  return overviewLoading;
}

/** 数据到齐后重画四个只读/半只读分区（没登记的面板跳过）。 */
export function renderReadOnlySections(): void {
  const current = panels();
  current.renderDash?.();
  current.renderAssistant?.();
  current.renderModelStatus?.();
  current.renderMemory?.();
  current.renderMcp?.();
}

/** 最近一轮 run（没跑过就是 null）。 */
export function latestRun(): { status?: string; model?: string; startedAt?: number } | null {
  const runs = overview && isRecord(overview.runs) && Array.isArray(overview.runs.runs) ? overview.runs.runs : [];
  if (runs.length === 0) return null;
  const last = runs[runs.length - 1];
  return isRecord(last) ? (last as { status?: string; model?: string; startedAt?: number }) : null;
}

/** 记录判定（只处理 `{}`，其余当 null）。 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
