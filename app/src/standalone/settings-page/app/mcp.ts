/**
 * 「MCP」分区（A1 迁移：`script/mcp.ts`）：服务连接状态、已挂工具与风险等级、服务清单表单、重读重挂。
 *
 * 状态卡数据来自 `GET /agent/mcp`；「服务清单」表单来自 `GET /agent/mcp/servers`（脱敏：env / headers
 * 只回键名），保存走 `PUT /agent/mcp/servers`——整份替换 + 校验 + 自动重连，不合规整份拒绝并逐行标红。
 * 权限覆盖与免审白名单属 P3：改的是 `state.globals.mcp.permissions`，保存复用「保存宠物配置」那条链路。
 *
 * 与旧片段的差别：写入只读数据走 `setOverviewData`（模块级 let 不能从外部赋值），其余逐字对齐。
 * @module pet-xiaobai/src/standalone/settings-page/app/mcp
 */

import { byId, callApi, make, markDirty, showToast, state } from './core.ts';
import { confirmDialog, createSelect } from './overlay.ts';
import { overview, setOverviewData } from './overview.ts';
import { savePets } from './pets.ts';
import { badge, cardWith, emptyState, mount, sinceText, chevronSvg } from './rows.ts';
import { clampNumber, numberField } from './widgets.ts';

/** 草稿里的一台服务。 */
interface McpRow {
  name: string;
  type: 'stdio' | 'http';
  command: string;
  args: string;
  url: string;
  headers: string;
  headerKeys: string[];
  envKeys: string[];
}

/** 单行「测试连接」的结果。 */
interface McpProbe {
  state: 'ok' | 'bad' | 'pending';
  text: string;
}

/** 服务端返回的状态快照里的一台服务。 */
interface McpServerStatus {
  name?: string;
  type?: string;
  state?: string;
  tools?: number;
  at?: number;
  error?: string;
}

/** 脱敏清单（`GET /agent/mcp/servers`）。 */
interface McpServerConfig {
  servers?: {
    name?: string;
    type?: string;
    command?: string;
    args?: unknown[];
    url?: string;
    headerKeys?: string[];
    envKeys?: string[];
  }[];
  problem?: string;
}

/** 重挂与保存的进行态（按钮据此禁用，避免连点起两轮）。 */
export const mcpView: {
  reloading: boolean;
  error: string;
  at: number;
  saving: boolean;
  overwrite: boolean;
  draft: McpRow[] | null;
  savedNames: Set<string> | null;
  signature: string;
  dirty: boolean;
  issues: Record<number, string>;
  probes: Record<number, McpProbe>;
  probing: Record<number, boolean>;
  note: string;
  noteBad: boolean;
  loadingConfig: boolean;
  configError: string;
  /** 分区内页签：服务 / 工具 / 高级（内存态，刷新回到服务）。 */
  tab: 'servers' | 'tools' | 'advanced';
  /** 展开的服务行下标（同一时刻只开一台；null = 全部收起）。 */
  openServer: number | null;
  /** 工具页签的搜索 / 筛选 / 分页 / 展开态（都只放内存，不落浏览器存储）。 */
  toolQuery: string;
  toolFilter: 'all' | 'readonly' | 'changed';
  toolLimit: number;
  openGroups: Set<string>;
  openTools: Set<string>;
} = {
  reloading: false,
  error: '',
  at: 0,
  saving: false,
  overwrite: false,
  draft: null,
  savedNames: null,
  signature: '',
  dirty: false,
  issues: {},
  probes: {},
  probing: {},
  note: '',
  noteBad: false,
  loadingConfig: false,
  configError: '',
  tab: 'servers',
  openServer: null,
  toolQuery: '',
  toolFilter: 'all',
  toolLimit: 12,
  openGroups: new Set<string>(),
  openTools: new Set<string>(),
};

/** 把当前只读数据换成「换掉某几段」的版本。 */
function patchOverview(patch: Record<string, unknown>): void {
  setOverviewData({ ...(overview ?? emptyOverview()), ...patch } as Parameters<typeof setOverviewData>[0]);
}

/** 只读数据的空壳（只在 overview 为 null 时兜底）。 */
function emptyOverview(): Record<string, unknown> {
  return {
    runs: null,
    approvals: null,
    stats: null,
    memoryOverview: null,
    ai: null,
    voices: null,
    hear: null,
    memoryProviders: null,
    balanceProviders: null,
    channels: null,
    sessions: null,
    outbox: null,
    todos: null,
    notes: null,
    snapshot: null,
    latency: null,
    mcp: null,
  };
}

/** 脱敏清单 → 可编辑草稿；headers 的值永远不从服务端拉。 */
export function mcpDraftFrom(config: McpServerConfig | null): McpRow[] {
  const servers = config && Array.isArray(config.servers) ? config.servers : [];
  return servers.map((server) => ({
    name: String(server.name || ''),
    type: server.type === 'http' ? 'http' : 'stdio',
    command: String(server.command || ''),
    args: Array.isArray(server.args) ? server.args.join(' ') : '',
    url: String(server.url || ''),
    headers: '',
    headerKeys: Array.isArray(server.headerKeys) ? server.headerKeys : [],
    envKeys: Array.isArray(server.envKeys) ? server.envKeys : [],
  }));
}

/** 一串「看着就是密钥」的裸 token（只有 token 常见字符，8 位以上；不是 JSON，也不是报错文案）。 */
function bareToken(text: string): string | undefined {
  return /^[A-Za-z0-9._~+/=-]{8,4096}$/.test(text) ? text : undefined;
}

/** headers 输入框的提示：JSON 对象为准，只贴一串密钥也行（按 Authorization: Bearer 发）。 */
export const HEADERS_EXAMPLE = '{"Authorization":"Bearer <你的密钥>"}';

/** headers 输入框是 JSON 对象；空 = 沿用文件里已存的（值不回显）。
 *  只贴一串 API 密钥（不是 JSON）时按最常见的 `Authorization: Bearer <key>` 发送——
 *  很多服务商只发一串 token，逼着用户手写 JSON 才肯收是白添一步（2026-12-14 用户报「填了地址和
 *  API 密钥为什么不行」）。服务端要别的头（如 `X-API-Key`）就写完整 JSON。 */
export function mcpRowHeaders(row: McpRow): { value?: Record<string, string>; error?: string } {
  const text = String(row.headers || '').trim();
  if (text === '') return {};
  let parsed: unknown;
  let parsedOk = true;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsedOk = false;
  }
  const isObject = parsedOk && parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed);
  if (!isObject) {
    const token = bareToken(text);
    if (token !== undefined) return { value: { Authorization: 'Bearer ' + token } };
    return { error: 'headers 必须是 JSON 对象（例：' + HEADERS_EXAMPLE + '），或者只贴一串密钥' };
  }
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value !== 'string') return { error: 'headers 的值必须是字符串：' + key };
  }
  return { value: parsed as Record<string, string> };
}

/** 一行草稿 → 提交体；空字段不提交（args 按空格切，headers 留空表示沿用）。 */
export function mcpRowBody(row: McpRow): { value?: Record<string, unknown>; error?: string } {
  const name = String(row.name || '');
  if (row.type === 'http') {
    const headers = mcpRowHeaders(row);
    if (headers.error) return { error: headers.error };
    return {
      value: {
        name,
        type: 'http',
        url: String(row.url || '').trim(),
        ...(headers.value ? { headers: headers.value } : {}),
      },
    };
  }
  const argsText = String(row.args || '').trim();
  return {
    value: {
      name,
      type: 'stdio',
      command: String(row.command || '').trim(),
      ...(argsText === '' ? {} : { args: argsText.split(/\s+/) }),
    },
  };
}

/** 全部草稿 → 提交体。行的下标与数组下标一一对应，服务端的 issues 才能回指到行。 */
export function mcpDraftBody(): { servers: Record<string, unknown>[]; issues: Record<number, string> } {
  const rows = Array.isArray(mcpView.draft) ? mcpView.draft : [];
  const servers: Record<string, unknown>[] = [];
  const issues: Record<number, string> = {};
  rows.forEach((row, index) => {
    const built = mcpRowBody(row);
    if (built.error) issues[index] = built.error;
    else if (built.value) servers.push(built.value);
  });
  return { servers, issues };
}

/** 拉脱敏清单（失败只留一条提示，不挡住状态卡）。 */
export async function loadMcpConfig(): Promise<McpServerConfig | null> {
  try {
    const config = await callApi<McpServerConfig>('GET', '/agent/mcp/servers');
    if (config && Array.isArray(config.servers)) {
      patchOverview({ mcpServers: config });
      mcpView.configError = '';
      return config;
    }
    mcpView.configError = '读不到服务清单。';
  } catch (error) {
    mcpView.configError = error instanceof Error ? error.message : String(error);
  }
  return null;
}

/** 保存清单（整份替换 + 自动重连）。服务端不合规时把 issues 按行标红；需要覆盖时多给一个按钮。 */
export async function saveMcpServers(overwrite?: boolean, successNote?: string): Promise<void> {
  if (mcpView.saving) return;
  const collected = mcpDraftBody();
  const localIssues = Object.keys(collected.issues);
  if (localIssues.length > 0) {
    mcpView.issues = collected.issues;
    mcpView.note = '有 ' + String(localIssues.length) + ' 行填得不对，未提交。';
    mcpView.noteBad = true;
    showToast(mcpView.note, 'error');
    renderMcp();
    return;
  }
  mcpView.saving = true;
  mcpView.note = '';
  mcpView.noteBad = false;
  mcpView.issues = {};
  renderMcp();
  try {
    const payload =
      overwrite === true ? { servers: collected.servers, overwrite: true } : { servers: collected.servers };
    const result = await callApi<{
      ok?: boolean;
      issues?: { index?: number; message?: string }[];
      needOverwrite?: boolean;
      message?: string;
      servers?: unknown;
    }>('PUT', '/agent/mcp/servers', payload);
    if (result && result.ok === false) {
      const issues: Record<number, string> = {};
      if (Array.isArray(result.issues)) {
        for (const issue of result.issues) {
          if (issue && typeof issue.index === 'number') issues[issue.index] = String(issue.message || '');
        }
      }
      mcpView.issues = issues;
      mcpView.overwrite = result.needOverwrite === true;
      mcpView.note = String(result.message || '保存失败。');
      mcpView.noteBad = true;
      showToast(mcpView.note, 'error');
      return;
    }
    if (result && Array.isArray(result.servers)) {
      patchOverview({ mcp: result });
      mcpView.overwrite = false;
      mcpView.dirty = false;
      mcpView.at = Date.now();
      mcpView.note = successNote || '已保存并重连。';
      mcpView.noteBad = false;
      showToast(mcpView.note, 'ok');
      // 重新拉一次脱敏清单：草稿回到「文件里是什么」，headers 输入框清空（不回显刚保存的值）。
      const saved = await loadMcpConfig();
      if (saved) {
        mcpView.draft = mcpDraftFrom(saved);
        mcpView.signature = JSON.stringify(saved);
        mcpView.probes = {};
        mcpView.probing = {};
        const savedServers = Array.isArray(saved.servers) ? saved.servers : [];
        mcpView.savedNames = new Set(savedServers.map((one) => String(one.name || '')));
      }
    }
  } catch (error) {
    mcpView.note = error instanceof Error ? error.message : String(error);
    mcpView.noteBad = true;
    showToast(mcpView.note, 'error');
  } finally {
    mcpView.saving = false;
    renderMcp();
  }
}

/** 改一行草稿（不重画：每次按键重画会把焦点顶掉）。 */
export function setMcpRow(index: number, key: keyof McpRow, value: string): void {
  if (!Array.isArray(mcpView.draft)) return;
  const row = mcpView.draft[index];
  if (!row) return;
  row[key] = value as never;
  mcpView.dirty = true;
  delete mcpView.issues[index];
}

/** 改类型要重画（stdio / http 的字段不同）。 */
export function setMcpType(index: number, value: string): void {
  if (!Array.isArray(mcpView.draft)) return;
  const row = mcpView.draft[index];
  if (!row) return;
  row.type = value === 'http' ? 'http' : 'stdio';
  mcpView.dirty = true;
  renderMcp();
}

/** 加一行空草稿（加完把光标放到「名称」上：新行在列表末尾，不聚焦等于让人自己找）。 */
export function addMcpRow(): void {
  if (!Array.isArray(mcpView.draft)) mcpView.draft = [];
  mcpView.draft.push({
    name: '',
    type: 'stdio',
    command: '',
    args: '',
    url: '',
    headers: '',
    headerKeys: [],
    envKeys: [],
  });
  // 新行自动展开并聚焦（折叠行里看不到输入框 → 不展开等于让人自己找）。
  mcpView.openServer = mcpView.draft.length - 1;
  mcpView.tab = 'servers';
  mcpView.dirty = true;
  mcpView.probes = {};
  mcpView.probing = {};
  mcpView.noteBad = false;
  mcpView.note = '已加一台服务：填完名字与命令后点「保存并重连」才会真的连。';
  renderMcp();
  const first = byId('mcp-name-' + String((mcpView.draft?.length ?? 1) - 1));
  if (first) {
    first.scrollIntoView({ block: 'center' });
    first.focus();
  }
}

/**
 * 测一行：按草稿里的这一台去握手 + 列工具（不保存、不注册、不动正在跑的服务）。
 * 成功报工具数与名字，失败报传输层/协议层的原因；结果只留在这一行的下方。
 */
export async function testMcpRow(index: number): Promise<void> {
  const rows = mcpView.draft;
  if (!Array.isArray(rows) || !rows[index] || mcpView.probing[index] === true) return;
  const built = mcpRowBody(rows[index] as McpRow);
  if (built.error) {
    mcpView.probes[index] = { state: 'bad', text: built.error };
    renderMcp();
    return;
  }
  mcpView.probing[index] = true;
  mcpView.probes[index] = { state: 'pending', text: '正在连接…' };
  renderMcp();
  try {
    const result = await callApi<{ ok?: boolean; tools?: unknown[]; durationMs?: number; message?: string }>(
      'POST',
      '/agent/mcp/test',
      { server: built.value },
    );
    if (result && result.ok === true) {
      const names = Array.isArray(result.tools) ? result.tools.map(String) : [];
      const shown = names.slice(0, 6).join('、') + (names.length > 6 ? ' 等' : '');
      mcpView.probes[index] = {
        state: 'ok',
        text:
          '已连上：' +
          String(names.length) +
          ' 个工具' +
          (names.length === 0 ? '' : '（' + shown + '）') +
          ' · ' +
          String(Number(result.durationMs) || 0) +
          'ms',
      };
    } else {
      mcpView.probes[index] = { state: 'bad', text: String(result?.message || '连不上') };
    }
  } catch (error) {
    mcpView.probes[index] = { state: 'bad', text: error instanceof Error ? error.message : String(error) };
  } finally {
    mcpView.probing[index] = false;
    renderMcp();
  }
}

/**
 * 删一行。
 *
 * 草稿里新加的那台直接移除；**文件里已有的那台要立刻写回并重连**——只从草稿里划掉、
 * 等用户再点保存，看起来就像「删了没删掉」。保存失败时保留「已移除」的草稿并把原因写出来。
 */
export async function removeMcpRow(index: number): Promise<void> {
  const rows = mcpView.draft;
  if (!Array.isArray(rows)) return;
  const row = rows[index];
  if (!row) return;
  const name = String(row.name || '');
  const saved = name !== '' && mcpView.savedNames !== null && mcpView.savedNames.has(name);
  if (saved) {
    const ok = await confirmDialog({
      title: '删除服务「' + name + '」？',
      text: '会立即写回 mcp.json 并重连：它的工具会从注册表里摘掉，正在等审批的那一轮会按失败收尾。',
      confirmLabel: '确认删除',
      danger: true,
    });
    if (!ok) return;
  }
  rows.splice(index, 1);
  if (mcpView.openServer === index) mcpView.openServer = null;
  else if (mcpView.openServer !== null && mcpView.openServer > index) mcpView.openServer -= 1;
  mcpView.dirty = true;
  mcpView.issues = {};
  mcpView.probes = {};
  mcpView.probing = {};
  if (saved) {
    mcpView.note = '已删除「' + name + '」，正在保存并重连…';
    renderMcp();
    await saveMcpServers(false, '已删除「' + name + '」并重连。');
    // 没写成功（网络 / 别的行不合规）：把这条放回草稿——文件里还在，界面不能显示成已删除。
    if (mcpView.noteBad) {
      rows.splice(index, 0, row);
      mcpView.openServer = index;
      mcpView.dirty = true;
      renderMcp();
    }
    return;
  }
  mcpView.note = '已从草稿移除；点「保存并重连」后生效。';
  renderMcp();
}

/** 服务状态的中文说法与胶囊颜色。 */
export function mcpStateBadge(state: string | undefined): HTMLElement {
  if (state === 'connected') return badge('ok', '已连接');
  if (state === 'failed') return badge('warn', '连接失败');
  // configured = 正在连（管理器先写状态再连）：显式说「连接中」，别让人以为没启用。
  if (state === 'configured') return badge('warn', '连接中…');
  return badge('off', '未启用');
}

/** 重读 mcp.json 并重挂（会关旧子进程、摘旧工具）；成功后表单也按磁盘重来。 */
export async function reloadMcp(): Promise<void> {
  if (mcpView.reloading) return;
  mcpView.reloading = true;
  mcpView.error = '';
  renderMcp();
  try {
    const result = await callApi<{ servers?: unknown }>('POST', '/agent/mcp/reload');
    if (result && result.servers) {
      patchOverview({ mcp: result });
      mcpView.at = Date.now();
      const reloaded = await loadMcpConfig();
      if (reloaded) {
        mcpView.draft = mcpDraftFrom(reloaded);
        mcpView.signature = JSON.stringify(reloaded);
      }
      mcpView.dirty = false;
    }
  } catch (error) {
    mcpView.error = error instanceof Error ? error.message : String(error);
  } finally {
    mcpView.reloading = false;
    renderMcp();
  }
}

/** 工具列表「显示更多」一次加多少条。 */
export const MCP_TOOL_PAGE_SIZE = 12;

/** 画 MCP 分区：顶部摘要常驻；服务 / 工具 / 高级 三个页签按需只画当前那个。 */
export function renderMcp(): void {
  const host = byId('mcp-cards');
  if (!host || !overview) return;
  const mcp = (overview.mcp ?? null) as { servers?: McpServerStatus[]; tools?: McpToolInfo[]; file?: string } | null;
  const servers = mcp && Array.isArray(mcp.servers) ? mcp.servers : [];
  const tools = mcp && Array.isArray(mcp.tools) ? mcp.tools : [];

  // 表单数据源：脱敏清单。第一次进分区时拉一次；用户正在编辑（dirty）时不覆盖草稿。
  const config = (overview.mcpServers ?? null) as McpServerConfig | null;
  if (config === null) {
    if (!mcpView.loadingConfig && mcpView.configError === '') {
      mcpView.loadingConfig = true;
      void loadMcpConfig().then(() => {
        mcpView.loadingConfig = false;
        renderMcp();
      });
    }
  } else {
    const signature = JSON.stringify(config);
    if (!mcpView.dirty && mcpView.signature !== signature) {
      mcpView.draft = mcpDraftFrom(config);
      mcpView.signature = signature;
      mcpView.issues = {};
      mcpView.overwrite = false;
      mcpView.probes = {};
      mcpView.probing = {};
      const savedServers = Array.isArray(config.servers) ? config.servers : [];
      mcpView.savedNames = new Set(savedServers.map((one) => String(one.name || '')));
      if (mcpView.openServer !== null && (mcpView.draft?.length ?? 0) <= mcpView.openServer) {
        mcpView.openServer = null;
      }
    }
  }

  const rows = Array.isArray(mcpView.draft) ? mcpView.draft : [];
  const connected = servers.filter((one) => one && one.state === 'connected').length;
  const readOnly = tools.filter((one) => one && one.readOnlyHint === true).length;
  const customPermissions = Object.keys(mcpPermissionAll()).length;
  const file = mcp && mcp.file ? String(mcp.file) : '<数据根>/mcp.json';
  const statusByName = new Map<string, McpServerStatus>();
  for (const server of servers) {
    if (server) statusByName.set(String(server.name || ''), server);
  }

  const summary = make('div', { class: 'card summaryCard' }, [
    make('div', { class: 'summaryMain' }, [
      make('p', {
        class: 'summaryLine',
        id: 'mcp-live',
        text: '当前已连接 ' + String(connected) + ' 台 / 清单 ' + String(rows.length) + ' 台（保存后这里会刷新）',
      }),
      make('p', {
        class: 'summaryLine',
        text:
          '工具 ' +
          String(tools.length) +
          ' · 声明只读 ' +
          String(readOnly) +
          ' · 自定义权限 ' +
          String(customPermissions),
      }),
      make('p', { class: 'summaryFile', title: file, text: '配置：' + file }),
    ]),
    make('div', { class: 'summaryActions' }, [
      make('button', {
        class: 'btn',
        type: 'button',
        text: mcpView.reloading ? '正在重挂…' : '重读 mcp.json',
        disabled: mcpView.reloading,
        onclick: () => void reloadMcp(),
      }),
      make('span', {
        class: 'status',
        'data-error': mcpView.error === '' ? 'false' : 'true',
        text:
          mcpView.error === ''
            ? mcpView.at
              ? '重挂完成 · ' + sinceText(mcpView.at)
              : '改完配置点这里，不必重启'
            : mcpView.error,
      }),
    ]),
  ]);

  const tabOf = (key: 'servers' | 'tools' | 'advanced', id: string, text: string): HTMLElement =>
    make('button', {
      class: 'chip',
      type: 'button',
      id,
      'aria-pressed': mcpView.tab === key ? 'true' : 'false',
      text,
      onclick: () => {
        mcpView.tab = key;
        renderMcp();
      },
    });
  const tabs = make('div', { class: 'sectionTabs', role: 'group', 'aria-label': 'MCP 视图' }, [
    tabOf('servers', 'mcp-view-servers', '服务（' + String(rows.length) + '）'),
    tabOf('tools', 'mcp-view-tools', '工具（' + String(tools.length) + '）'),
    tabOf('advanced', 'mcp-view-advanced', '高级'),
  ]);

  const panel =
    mcpView.tab === 'tools'
      ? mcpToolsPanel(tools)
      : mcpView.tab === 'advanced'
        ? mcpAdvancedPanel(tools)
        : mcpServersCard(statusByName);
  mount(host, [summary, tabs, panel]);
}

/** 一条 MCP 工具的权限草稿（读写 state.globals.mcp.permissions）。 */
export function mcpPermissionOf(ref: string): { risk?: number; allow?: boolean } {
  const block: Record<string, { risk?: number; allow?: boolean }> = state.globals?.mcp?.permissions ?? {};
  const entry = block[ref];
  return entry && typeof entry === 'object' ? entry : {};
}

/** 读「IM 里只读 MCP 工具免审」开关。 */
export function mcpAutoApproveReadOnly(): boolean {
  return state.globals?.mcp?.autoApproveReadOnly === true;
}

/** 写「IM 里只读 MCP 工具免审」开关，并标脏。 */
export function setMcpAutoApproveReadOnly(value: boolean): void {
  const globals = state.globals;
  if (!globals) return;
  if (!globals.mcp) {
    globals.mcp = { permissions: {}, autoApproveReadOnly: false, approvalTimeoutSec: 30, allowedRunners: null };
  }
  globals.mcp.autoApproveReadOnly = value;
  markDirty(true);
}

/** 读审批等待秒数（缺省 30）。 */
export function mcpApprovalTimeoutSec(): number {
  const value = state.globals?.mcp?.approvalTimeoutSec;
  return typeof value === 'number' && Number.isFinite(value) ? value : 30;
}

/** 写审批等待秒数（夹到 5–300，取整），并标脏。 */
export function setMcpApprovalTimeoutSec(value: number): void {
  const globals = state.globals;
  if (!globals) return;
  if (!globals.mcp) {
    globals.mcp = { permissions: {}, autoApproveReadOnly: false, approvalTimeoutSec: 30, allowedRunners: null };
  }
  globals.mcp.approvalTimeoutSec = Math.round(clampNumber(value, 5, 300, 30));
  markDirty(true);
}

/** 写回一条权限草稿（risk 为空 + allow 关闭时把整条删掉，保持配置干净）。 */
export function setMcpPermission(ref: string, patch: { risk?: number; allow?: boolean }): void {
  const globals = state.globals;
  if (!globals) return;
  if (!globals.mcp) {
    globals.mcp = { permissions: {}, autoApproveReadOnly: false, approvalTimeoutSec: 30, allowedRunners: null };
  }
  const block = globals.mcp.permissions ?? {};
  const next: { risk?: number; allow?: boolean } = { ...(block[ref] ?? {}), ...patch };
  if (next.risk === undefined) delete next.risk;
  if (next.allow !== true) delete next.allow;
  if (next.risk === undefined && next.allow === undefined) delete block[ref];
  else block[ref] = next;
  globals.mcp.permissions = block;
  markDirty(true);
}

/** 一行表单字段：标签 + 控件。 */
export function mcpField(label: string, input: HTMLElement): HTMLElement {
  return make('div', { class: 'field' }, [make('label', { for: input.id, text: label }), input as unknown as Node]);
}

/**
 * 服务页签：服务行默认折叠成一行摘要，点开才显示表单；同一时刻只展开一台。
 *
 * @param statusByName - 运行时状态快照（`overview.mcp.servers`）按名字索引；没有就只显示草稿摘要。
 */
export function mcpServersCard(statusByName: ReadonlyMap<string, McpServerStatus> = new Map()): HTMLElement {
  const config = (overview?.mcpServers ?? null) as McpServerConfig | null;
  const rows = Array.isArray(mcpView.draft) ? mcpView.draft : [];
  const problem = config && config.problem ? String(config.problem) : '';
  const head: HTMLElement[] = [];
  if (problem !== '') {
    head.push(
      make('p', {
        class: 'fieldHint',
        'data-error': 'true',
        text: '现有 mcp.json 未生效：' + problem + '。保存会整份覆盖它，需要再点一次「确认覆盖并保存」。',
      }),
    );
  }
  if (mcpView.configError !== '') {
    head.push(make('p', { class: 'fieldHint', 'data-error': 'true', text: '读服务清单失败：' + mcpView.configError }));
    head.push(
      make('button', {
        class: 'btn ghost',
        type: 'button',
        text: '重试',
        onclick: () => {
          mcpView.configError = '';
          void loadMcpConfig().then(() => renderMcp());
        },
      }),
    );
  }
  if (config === null && mcpView.configError === '') {
    head.push(make('p', { class: 'empty', text: '正在读服务清单…' }));
  }

  const body: HTMLElement[] =
    rows.length === 0
      ? [
          emptyState('清单是空的。加第一台服务，填好名字与命令后保存会自动重连。', {
            label: '增加一台服务',
            onClick: () => addMcpRow(),
          }),
        ]
      : rows.map((row, index) => {
          const id = (key: string): string => 'mcp-' + key + '-' + String(index);
          const open = mcpView.openServer === index;
          const status = statusByName.get(String(row.name || ''));
          const saved = row.name !== '' && mcpView.savedNames !== null && mcpView.savedNames.has(row.name);
          const where = row.type === 'http' ? row.url || '未填地址' : row.command || '未填命令';
          const extra = saved
            ? status && status.error
              ? String(status.error)
              : status
                ? String(Number(status.tools) || 0) + ' 个工具'
                : ''
            : row.name === ''
              ? '未命名'
              : '未保存';
          const summary = [where, extra].filter((one) => one !== '').join(' · ');
          const stateNode = saved
            ? mcpStateBadge(status?.state)
            : row.name === ''
              ? badge('warn', '未命名')
              : badge('warn', '未保存');
          const issue = mcpView.issues[index];
          const hints: string[] = [];
          if (Array.isArray(row.envKeys) && row.envKeys.length > 0) {
            hints.push('文件里已有 env：' + row.envKeys.join('、') + '（值不回显，保存时沿用）。');
          }
          if (Array.isArray(row.headerKeys) && row.headerKeys.length > 0) {
            hints.push('文件里已有 headers：' + row.headerKeys.join('、') + '（值不回显，保存时沿用）。');
          }
          const fields: HTMLElement[] = open
            ? [
                mcpField(
                  '名字（进工具引用，小写字母/数字/_/-）',
                  make('input', {
                    id: id('name'),
                    type: 'text',
                    value: row.name,
                    maxlength: 32,
                    oninput: (event: Event) => setMcpRow(index, 'name', inputValue(event)),
                  }),
                ),
                mcpField(
                  '类型',
                  (() => {
                    // 用面板自己的下拉（overlay 的 createSelect）：只有两项，直接给可点的菜单。
                    const select = createSelect(
                      [
                        { value: 'stdio', label: 'stdio（本地命令）' },
                        { value: 'http', label: 'http（远程地址）' },
                      ],
                      row.type,
                      (picked) => setMcpType(index, picked),
                    );
                    select.root.id = id('type');
                    return select.root;
                  })(),
                ),
              ]
            : [];
          if (open) {
            if (row.type === 'http') {
              fields.push(
                mcpField(
                  '地址（http/https）',
                  make('input', {
                    id: id('url'),
                    type: 'url',
                    value: row.url,
                    placeholder: 'https://example.com/mcp',
                    oninput: (event: Event) => setMcpRow(index, 'url', inputValue(event)),
                  }),
                ),
                mcpField(
                  'headers（JSON，或直接贴 API 密钥；留空沿用文件里的）',
                  make('input', {
                    id: id('headers'),
                    type: 'text',
                    value: row.headers,
                    placeholder: HEADERS_EXAMPLE + '（不回显已存的值）',
                    oninput: (event: Event) => setMcpRow(index, 'headers', inputValue(event)),
                  }),
                ),
                make('p', {
                  class: 'fieldHint',
                  text:
                    '填法：' +
                    HEADERS_EXAMPLE +
                    '；只贴一串密钥也行，会按 Authorization: Bearer 发送。远端要别的请求头（如 X-API-Key）时才需要手写 JSON。',
                }),
              );
            } else {
              fields.push(
                mcpField(
                  '命令（须在 main.mcp.allowedRunners 里）',
                  make('input', {
                    id: id('command'),
                    type: 'text',
                    value: row.command,
                    placeholder: 'npx',
                    oninput: (event: Event) => setMcpRow(index, 'command', inputValue(event)),
                  }),
                ),
                mcpField(
                  '参数（空格分隔）',
                  make('input', {
                    id: id('args'),
                    type: 'text',
                    value: row.args,
                    placeholder: '-y @modelcontextprotocol/server-filesystem D:/work',
                    oninput: (event: Event) => setMcpRow(index, 'args', inputValue(event)),
                  }),
                ),
              );
            }
            if (hints.length > 0) fields.push(make('p', { class: 'fieldHint', text: hints.join(' ') }));
            if (issue) fields.push(make('p', { class: 'fieldHint', 'data-error': 'true', text: issue }));
            // 「测试连接」的结果留在展开区：绿字说明连上了几个工具，红字说为什么连不上。
            const probe = mcpView.probes[index];
            if (probe) {
              fields.push(
                make('p', {
                  class: 'fieldHint',
                  ...(probe.state === 'ok' ? { 'data-ok': 'true' } : {}),
                  ...(probe.state === 'bad' ? { 'data-error': 'true' } : {}),
                  text: (probe.state === 'ok' ? '✓ ' : probe.state === 'bad' ? '✗ ' : '… ') + String(probe.text),
                }),
              );
            }
          }
          return make('div', { class: 'rowItem tall serverRow' }, [
            make('span', { class: 'rowIcon' }, [chevronSvg('expanderChevron' + (open ? ' isOpen' : ''))]),
            make(
              'button',
              {
                class: 'rowMain serverHead',
                type: 'button',
                'aria-expanded': open ? 'true' : 'false',
                'aria-controls': id('fields'),
                onclick: () => {
                  mcpView.openServer = open ? null : index;
                  renderMcp();
                },
              },
              [
                make('span', { class: 'rowTitle', text: row.name === '' ? '（未命名）' : row.name }),
                make('span', { class: 'rowDesc', text: summary === '' ? '点开编辑' : summary }),
              ],
            ),
            make('span', { class: 'rowActions' }, [
              stateNode,
              ...(issue ? [badge('warn', '有错')] : []),
              make('button', {
                class: 'btn ghost',
                type: 'button',
                text: mcpView.probing[index] === true ? '测试中…' : '测试连接',
                disabled: mcpView.probing[index] === true,
                onclick: () => void testMcpRow(index),
              }),
              make('button', {
                class: 'btn ghost',
                type: 'button',
                text: '删除',
                onclick: () => void removeMcpRow(index),
              }),
            ]),
            open ? make('div', { class: 'serverFields', id: id('fields') }, fields) : null,
          ]);
        });

  const actions: (HTMLElement | null)[] = [
    make('button', {
      class: 'btn primary',
      type: 'button',
      text: mcpView.saving ? '正在保存…' : '保存并重连',
      disabled: mcpView.saving || config === null,
      onclick: () => void saveMcpServers(false),
    }),
    mcpView.overwrite
      ? make('button', {
          class: 'btn',
          type: 'button',
          text: '确认覆盖并保存',
          disabled: mcpView.saving,
          onclick: () => void saveMcpServers(true),
        })
      : null,
    rows.length > 0
      ? make('button', { class: 'btn', type: 'button', text: '增加一台服务', onclick: () => addMcpRow() })
      : null,
    mcpView.dirty ? make('span', { class: 'fieldHint', 'data-error': 'true', text: '有未保存的改动' }) : null,
    make('span', { class: 'status', 'data-error': mcpView.noteBad ? 'true' : 'false', text: mcpView.note }),
  ];

  return cardWith(
    '服务',
    '保存会整份替换 mcp.json（其它顶层键保留）并立刻重连；命令须在 main.mcp.allowedRunners 里；env / headers 的值不回显——留空沿用文件里的，填了就替换。',
    [make('div', {}, head), make('div', { class: 'testRow' }, actions), make('div', { class: 'rowList' }, body)],
  );
}

/** 全部权限覆盖草稿（读 `state.globals.mcp.permissions` 的快照）。 */
function mcpPermissionAll(): Record<string, { risk?: number; allow?: boolean }> {
  const block = state.globals?.mcp?.permissions;
  return block && typeof block === 'object' ? block : {};
}

/** 工具筛选口径：全部 / 宿主判定的只读 / 写（需确认）/ 有自定义权限。 */
export type McpToolFilter = 'all' | 'readonly' | 'changed';

/**
 * 过滤工具：搜索名 / 描述 / 服务名（不区分大小写）；筛选与搜索同时成立。
 *
 * @param tools - `GET /agent/mcp` 的 tools 段。
 * @param query - 搜索词。
 * @param filter - 筛选口径。
 * @param permissions - 权限覆盖草稿（缺省 = 没有自定义权限）。
 * @returns 保序过滤后的工具。
 */
export function filterMcpTools(
  tools: readonly McpToolInfo[],
  query: string,
  filter: McpToolFilter,
  permissions: Record<string, { risk?: number; allow?: boolean }> = {},
): McpToolInfo[] {
  const needle = query.trim().toLowerCase();
  return tools.filter((tool) => {
    if (filter === 'readonly' && tool.readOnlyHint !== true) return false;
    if (filter === 'changed') {
      const draft = permissions[String(tool.ref || '')];
      if (!draft || (draft.risk === undefined && draft.allow !== true)) return false;
    }
    if (needle === '') return true;
    return (
      String(tool.ref ?? '')
        .toLowerCase()
        .includes(needle) ||
      String(tool.description ?? '')
        .toLowerCase()
        .includes(needle) ||
      String(tool.server ?? '')
        .toLowerCase()
        .includes(needle)
    );
  });
}

/** 折叠 / 展开的小箭头（与全页 foldCard 同一个 SVG chevron）。 */
function expanderChevron(open: boolean): HTMLElement {
  return chevronSvg('expanderChevron' + (open ? ' isOpen' : '')) as unknown as HTMLElement;
}

/** 工具页签：搜索 + 筛选 + 按服务分组（默认折叠）+ 前 12 条 + 展开后的描述与权限覆盖。 */
export function mcpToolsPanel(tools: McpToolInfo[]): HTMLElement {
  const filterButton = (filter: McpToolFilter, id: string, text: string): HTMLElement =>
    make('button', {
      class: 'chip',
      type: 'button',
      id,
      'aria-pressed': mcpView.toolFilter === filter ? 'true' : 'false',
      text,
      onclick: () => {
        mcpView.toolFilter = filter;
        mcpView.toolLimit = MCP_TOOL_PAGE_SIZE;
        renderMcp();
      },
    });
  const search = make('input', {
    class: 'toolSearch',
    id: 'mcp-tool-search',
    type: 'text',
    value: mcpView.toolQuery,
    placeholder: '搜索工具名 / 描述 / 服务…',
    spellcheck: 'false',
    autocomplete: 'off',
    oninput: (event: Event) => {
      mcpView.toolQuery = inputValue(event);
      mcpView.toolLimit = MCP_TOOL_PAGE_SIZE;
      refreshMcpToolResults(tools);
    },
  });
  return cardWith(
    '工具与权限',
    '点一行展开描述与权限覆盖；「声明只读」筛出服务器声明 readOnlyHint 的工具。改动后底部保存条会出现「保存设置」。',
    [
      make('div', { class: 'toolFilters' }, [
        search,
        filterButton('all', 'mcp-tool-filter-all', '全部'),
        filterButton('readonly', 'mcp-tool-filter-readonly', '声明只读'),
        filterButton('changed', 'mcp-tool-filter-changed', '已改'),
      ]),
      make('div', { id: 'mcp-tool-results' }, buildMcpToolResults(tools)),
    ],
  );
}

/** 只重画工具结果区（搜索输入在打字时不重画整页，IME 与焦点不丢）。 */
function refreshMcpToolResults(tools: McpToolInfo[]): void {
  const host = byId('mcp-tool-results');
  if (!host) return;
  mount(host, buildMcpToolResults(tools));
}

/** 工具结果：计数 + 按服务分组的折叠组 + 每组的「显示更多」。 */
function buildMcpToolResults(tools: McpToolInfo[]): HTMLElement[] {
  const permissions = mcpPermissionAll();
  const filtered = filterMcpTools(tools, mcpView.toolQuery, mcpView.toolFilter, permissions);
  const filtering = mcpView.toolQuery.trim() !== '' || mcpView.toolFilter !== 'all';
  const groups = new Map<string, McpToolInfo[]>();
  for (const tool of filtered) {
    const server = String(tool.server || '未知服务');
    const list = groups.get(server);
    if (list) list.push(tool);
    else groups.set(server, [tool]);
  }
  const out: HTMLElement[] = [];
  let visible = 0;
  for (const [server, list] of groups) {
    const open = filtering || mcpView.openGroups.has(server);
    const shown = open ? list.slice(0, mcpView.toolLimit) : [];
    visible += shown.length;
    const slug = server.replace(/[^a-z0-9]+/gi, '-');
    out.push(
      make('div', { class: 'toolGroup' }, [
        make(
          'button',
          {
            class: 'toolGroupHead',
            type: 'button',
            id: 'mcp-tool-group-' + slug,
            'aria-expanded': open ? 'true' : 'false',
            onclick: () => {
              if (mcpView.openGroups.has(server)) mcpView.openGroups.delete(server);
              else mcpView.openGroups.add(server);
              renderMcp();
            },
          },
          [
            expanderChevron(open),
            make('span', { class: 'toolGroupName', text: server }),
            make('span', { class: 'toolGroupCount', text: String(list.length) }),
          ],
        ),
        ...shown.map((tool) => mcpToolRow(tool, permissions)),
        open && list.length > shown.length
          ? make('button', {
              class: 'btn ghost toolMore',
              type: 'button',
              text: '显示剩余 ' + String(list.length - shown.length) + ' 个',
              onclick: () => {
                mcpView.toolLimit += MCP_TOOL_PAGE_SIZE;
                renderMcp();
              },
            })
          : null,
      ]),
    );
  }
  const head = make('p', {
    class: 'fieldHint mcpToolCount',
    id: 'mcp-tool-count',
    text:
      '显示 ' +
      String(visible) +
      ' / ' +
      String(filtered.length) +
      ' 个（共 ' +
      String(tools.length) +
      ' 个' +
      (filtering ? '，已筛选' : '') +
      '）',
  });
  if (filtered.length === 0) {
    out.push(
      emptyState(
        tools.length === 0 ? '还没有挂上 MCP 工具，等「服务」连上再来配。' : '没有匹配的工具。',
        tools.length === 0
          ? undefined
          : {
              label: '清空筛选',
              onClick: () => {
                mcpView.toolQuery = '';
                mcpView.toolFilter = 'all';
                mcpView.toolLimit = MCP_TOOL_PAGE_SIZE;
                renderMcp();
              },
            },
      ),
    );
    return [head, ...out];
  }
  return [head, ...out];
}

/** 一个工具行：折叠时一行摘要（名字 + 徽标），点开才给描述与权限控件。 */
function mcpToolRow(tool: McpToolInfo, permissions: Record<string, { risk?: number; allow?: boolean }>): HTMLElement {
  const ref = String(tool.ref || '');
  const open = mcpView.openTools.has(ref);
  const draft = permissions[ref] ?? {};
  const slug = ref.replace(/[^a-z0-9]+/gi, '-');
  const detailId = 'mcp-tool-detail-' + slug;
  const changed = draft.risk !== undefined || draft.allow === true;
  const head = make(
    'button',
    {
      class: 'toolHead',
      type: 'button',
      'aria-expanded': open ? 'true' : 'false',
      'aria-controls': detailId,
      title: String(tool.description || ''),
      onclick: () => {
        if (open) mcpView.openTools.delete(ref);
        else mcpView.openTools.add(ref);
        renderMcp();
      },
    },
    [
      expanderChevron(open),
      make('span', { class: 'toolName', text: ref }),
      ...(changed ? [badge('off', '已改')] : []),
      ...(tool.readOnlyHint === true ? [badge('off', '声明只读')] : []),
      badge(tool.readOnly ? 'off' : 'warn', 'L' + String(tool.riskLevel) + (tool.readOnly ? ' · 只读' : ' · 需确认')),
    ],
  );
  const children: HTMLElement[] = [head];
  if (open) {
    const effectiveRisk = Number(draft.risk === undefined ? tool.riskLevel : draft.risk);
    const select = createSelect(
      [
        { value: '', label: '默认（L' + String(tool.riskLevel) + '）' },
        { value: '0', label: 'L0 只读' },
        { value: '1', label: 'L1 低风险' },
        { value: '2', label: 'L2 需确认' },
        { value: '3', label: 'L3 高风险' },
      ],
      draft.risk === undefined ? '' : String(draft.risk),
      (picked) => {
        setMcpPermission(ref, picked === '' ? { risk: undefined } : { risk: Number(picked) });
        renderMcp();
      },
    );
    select.root.id = 'mcp-risk-' + slug;
    const allowId = 'mcp-allow-' + slug;
    const allow = make('input', { type: 'checkbox', id: allowId, checked: draft.allow === true });
    allow.addEventListener('change', () => {
      setMcpPermission(ref, { allow: allow.checked });
      renderMcp();
    });
    children.push(
      make('div', { class: 'toolDetail', id: detailId }, [
        make('p', { class: 'toolDesc', text: tool.description ? String(tool.description) : '（没有描述）' }),
        make('div', { class: 'toolPerm' }, [
          make('span', { class: 'fieldLabel', text: '风险等级' }),
          select.root,
          make('label', { class: 'rowCheck', for: allowId }, [
            allow,
            make('span', { class: 'rowCheckTitle', text: '免审' }),
          ]),
          make('span', {
            class: 'fieldHint',
            text:
              '来源 ' +
              String(tool.server || '—') +
              (tool.readOnlyHint === true ? ' · 服务器声明只读' : '') +
              (draft.allow === true && effectiveRisk <= 1 ? ' · 已免审（只对 L0/L1 生效）' : '') +
              ' · 改完点下面的「保存权限」或底部保存条',
          }),
        ]),
      ]),
    );
  }
  return make('div', { class: 'toolRow' }, children);
}

/** 高级页签：全局审批策略（逐工具的覆盖在「工具」页签里点开）。 */
export function mcpAdvancedPanel(tools: McpToolInfo[]): HTMLElement {
  const readOnlyCount = tools.filter((tool) => tool && tool.readOnlyHint === true).length;
  const autoId = 'mcp-auto-readonly';
  const auto = make('input', { type: 'checkbox', id: autoId, checked: mcpAutoApproveReadOnly() });
  auto.addEventListener('change', () => {
    setMcpAutoApproveReadOnly(auto.checked);
    renderMcp();
  });
  const autoRow = make('div', { class: 'rowItem' }, [
    make('span', { class: 'rowIcon', text: '⚙' }),
    make('div', { class: 'rowMain' }, [
      make('span', { class: 'rowTitle', text: 'IM 里只读 MCP 工具免审' }),
      make('span', {
        class: 'rowDesc',
        text:
          '当前 ' +
          String(readOnlyCount) +
          ' 个工具声明只读（readOnlyHint）；只对 IM 来源生效，写工具和声明了破坏性的工具仍要确认。',
      }),
    ]),
    make('span', { class: 'rowActions' }, [
      make('label', { class: 'rowCheck', for: autoId }, [auto, make('span', { class: 'rowCheckTitle', text: '启用' })]),
    ]),
  ]);

  const timeoutField = numberField(
    'mcp-approval-timeout',
    '审批等待超时（秒）',
    mcpApprovalTimeoutSec(),
    (value) => setMcpApprovalTimeoutSec(value),
    {
      min: 5,
      max: 300,
      step: 1,
      hint: '本机与 IM 的确认卡片通用；到点未回应按未批准处理。默认 30，范围 5–300。',
    },
  );
  return cardWith(
    '高级',
    '审批等待超时与 IM 只读免审在这里；按工具覆盖风险等级 / 免审 → 到「工具」页签点开某个工具。',
    [
      timeoutField,
      make('div', { class: 'rowList' }, [autoRow]),
      make('div', { class: 'footer' }, [
        make('p', { class: 'status', id: 'mcp-status', role: 'status', 'aria-live': 'polite' }),
        make('button', {
          class: 'btn primary',
          type: 'button',
          id: 'mcp-save',
          text: '保存权限',
          onclick: () => void savePets('mcp-status'),
        }),
      ]),
    ],
  );
}

/** 工具清单里的一条（`GET /agent/mcp` 的 tools 段）。 */
export interface McpToolInfo {
  ref?: string;
  description?: string;
  server?: string;
  riskLevel?: number;
  readOnly?: boolean;
  /** MCP 服务器声明的只读提示（/agent/mcp 快照）。 */
  readOnlyHint?: boolean;
}

/** 从事件里取输入框的当前值。 */
function inputValue(event: Event): string {
  return String((event.target as HTMLInputElement | null)?.value ?? '');
}
