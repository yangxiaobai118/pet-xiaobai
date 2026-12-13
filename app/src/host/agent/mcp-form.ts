/**
 * 面板「服务清单」的读写：把 `<数据根>/mcp.json` 读成脱敏视图，把表单提交的整份清单校验后落盘。
 *
 * 三条硬约定：
 * 1. **整份拒绝**：任何一行不合规都不写文件（半份清单会让工具引用对不上），逐行给出原因；
 * 2. **密钥不回显**：`env` / `headers` 只回键名，值永远不进响应；
 * 3. **改一行不抹掉别的**：表单不编辑 env / headers，所以同名条目没带这两个字段时沿用文件里的值；
 *    显式带 `{}` 才是清空。
 *
 * 现有 `mcp.json` 解析不了时**不静默覆盖**：要调用方显式带 `overwrite: true` 才写（面板据此给二次确认）。
 *
 * 不负责重挂（归 `agent/mcp-manager`）与 HTTP 面（归 `routes/agent`）。
 * @module pet-xiaobai/src/host/agent/mcp-form
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { parseMcpConfig, runnerAllowed, type McpServerConfig } from './mcp-config.ts';

/** 表单里的一行：只给展示需要的字段，env / headers 只回键名。 */
export interface McpServerView {
  readonly name: string;
  readonly type: 'stdio' | 'http';
  readonly command?: string;
  readonly args?: readonly string[];
  readonly url?: string;
  readonly envKeys?: readonly string[];
  readonly headerKeys?: readonly string[];
}

/** `GET /agent/mcp/servers` 的数据（不含 HTTP 层的 ok / file）。 */
export interface McpFormView {
  readonly servers: McpServerView[];
  /** 非空表示文件现在读不出来（不是合法 JSON / 清单不合规），面板要显眼提示。 */
  readonly problem?: string;
}

/** 一条不合规的行。`index` 与请求体 `servers` 数组的下标对齐，面板据此标红。 */
export interface McpFormIssue {
  readonly index: number;
  readonly message: string;
}

/** 写入结论：成功给规范化后的清单；失败给整体说明与逐行原因（整份拒绝）。 */
export type McpFormWriteResult =
  | { readonly ok: true; readonly servers: readonly McpServerConfig[] }
  | {
      readonly ok: false;
      readonly message: string;
      readonly issues: readonly McpFormIssue[];
      /** 现有文件解析失败、需要显式确认覆盖时才有。 */
      readonly needOverwrite?: boolean;
    };

/** 写入选项。 */
export interface McpFormWriteOptions {
  /** 现有 `mcp.json` 解析失败时是否允许覆盖（默认拒绝，避免手写内容被一次保存抹掉）。 */
  readonly overwrite?: boolean;
}

/** 判断一个未知值是不是普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 单条校验的错误文案前缀（parseMcpConfig 是按整份清单编号的，单条校验后要剥掉）。 */
const SINGLE_PREFIX = 'servers[0].';

/** 剥掉单条校验的编号前缀；没有前缀原样返回。 */
function rowMessage(message: string): string {
  return message.startsWith(SINGLE_PREFIX) ? message.slice(SINGLE_PREFIX.length) : message;
}

/** 配置里的 env / headers 只留键名（值不回显）。 */
function keysOf(map: Readonly<Record<string, string>> | undefined): string[] | undefined {
  if (map === undefined) return undefined;
  const keys = Object.keys(map);
  return keys.length === 0 ? undefined : keys;
}

/** 一条配置 → 表单视图。 */
function viewOf(server: McpServerConfig): McpServerView {
  if (server.type === 'stdio') {
    const envKeys = keysOf(server.env);
    return {
      name: server.name,
      type: 'stdio',
      command: server.command,
      ...(server.args === undefined ? {} : { args: server.args }),
      ...(envKeys === undefined ? {} : { envKeys }),
    };
  }
  const headerKeys = keysOf(server.headers);
  return {
    name: server.name,
    type: 'http',
    url: server.url,
    ...(headerKeys === undefined ? {} : { headerKeys }),
  };
}

/** 读现有文件：文件不存在时按空清单；解析不了时带上原因。 */
function readExisting(file: string): {
  base: Record<string, unknown>;
  servers: readonly McpServerConfig[];
  problem?: string;
} {
  if (!existsSync(file)) return { base: {}, servers: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    return {
      base: {},
      servers: [],
      problem: 'mcp.json 不是合法 JSON：' + (error instanceof Error ? error.message : String(error)),
    };
  }
  if (!isRecord(raw)) return { base: {}, servers: [], problem: 'mcp.json 顶层必须是对象' };
  const parsed = parseMcpConfig(raw);
  if (!parsed.ok) return { base: {}, servers: [], problem: 'mcp.json 未生效：' + parsed.message };
  return { base: raw, servers: parsed.servers };
}

/**
 * 读表单视图（脱敏）。
 *
 * 文件不存在是「还没配」，不是错误：返回空清单且没有 problem。
 *
 * @param file - `mcp.json` 的绝对路径。
 * @returns 脱敏后的清单；文件读不出来时 `problem` 说明原因。
 */
export function readMcpForm(file: string): McpFormView {
  const existing = readExisting(file);
  if (existing.problem !== undefined) return { servers: [], problem: existing.problem };
  return { servers: existing.servers.map(viewOf) };
}

/**
 * 把同一 name 的旧条目里「表单不管的字段」继承到新条目上。
 *
 * 表单只编辑 name / type / command / args / url，env / headers / cwd 只能手写文件；
 * 保存时若新条目没带，就沿用旧值——否则改一次命令就把密钥全抹了。
 *
 * @param next - 表单提交并已通过单条校验的条目。
 * @param previous - 文件里同名条目（没有就不继承）。
 * @returns 合并后的条目。
 */
function inheritHidden(next: McpServerConfig, previous: McpServerConfig | undefined): McpServerConfig {
  if (previous === undefined) return next;
  if (next.type === 'stdio' && previous.type === 'stdio') {
    return {
      ...next,
      ...(next.env === undefined && previous.env !== undefined ? { env: previous.env } : {}),
      ...(next.cwd === undefined && previous.cwd !== undefined ? { cwd: previous.cwd } : {}),
    };
  }
  if (next.type === 'http' && previous.type === 'http') {
    return {
      ...next,
      ...(next.headers === undefined && previous.headers !== undefined ? { headers: previous.headers } : {}),
    };
  }
  return next;
}

/** 落盘：先写同目录临时文件再 rename，避免半个 JSON 留在磁盘上。 */
function writeFileAtomic(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const temp = file + '.' + String(process.pid) + '.tmp';
  writeFileSync(temp, text, 'utf8');
  renameSync(temp, file);
}

/**
 * 校验并整份写入 `mcp.json`。
 *
 * 校验口径 = `parseMcpConfig`（与加载期完全一致）+ 命令白名单 `main.mcp.allowedRunners`。
 * 任何一行不合规都**不写文件**，把全部原因一次回给调用方。
 *
 * @param file - `mcp.json` 的绝对路径。
 * @param raw - 请求体（应为 `{ servers: [...] }`；本函数只看 `servers`）。
 * @param runners - 命令白名单（配置 `main.mcp.allowedRunners`）。
 * @param options - 覆盖开关（现有文件解析失败时才需要）。
 * @returns 规范化后的清单，或整份拒绝的说明与逐行原因。
 * @throws 写文件失败（磁盘/权限）时抛出，由路由层归为 internal-error。
 */
export function writeMcpForm(
  file: string,
  raw: unknown,
  runners: readonly string[],
  options: McpFormWriteOptions = {},
): McpFormWriteResult {
  if (!isRecord(raw) || !Array.isArray(raw.servers)) {
    return { ok: false, message: '请求体需要 { servers: [...] }', issues: [] };
  }
  const existing = readExisting(file);
  if (existing.problem !== undefined && options.overwrite !== true) {
    return {
      ok: false,
      message: existing.problem + '。为免覆盖手写内容，保存被拒绝；确认要覆盖请带 overwrite: true 重试。',
      issues: [],
      needOverwrite: true,
    };
  }
  const previous = new Map(existing.servers.map((one) => [one.name, one]));
  const issues: McpFormIssue[] = [];
  const servers: McpServerConfig[] = [];
  const seen = new Set<string>();

  for (const [index, entry] of raw.servers.entries()) {
    const parsed = parseMcpConfig({ servers: [entry] });
    if (!parsed.ok) {
      issues.push({ index, message: rowMessage(parsed.message) });
      continue;
    }
    const one = inheritHidden(parsed.servers[0], previous.get(parsed.servers[0].name));
    if (seen.has(one.name)) {
      issues.push({ index, message: 'name 重复：' + one.name });
      continue;
    }
    // 继承来的 env / headers 也要再校验一次：文件可能被手工改坏。
    const rechecked = parseMcpConfig({ servers: [one] });
    if (!rechecked.ok) {
      issues.push({ index, message: rowMessage(rechecked.message) });
      continue;
    }
    const server = rechecked.servers[0];
    if (server.type === 'stdio' && !runnerAllowed(server.command, runners)) {
      issues.push({
        index,
        message: 'command 不在 main.mcp.allowedRunners 里：' + server.command + '（面板不接受名单外的命令）',
      });
      continue;
    }
    seen.add(server.name);
    servers.push(server);
  }

  if (issues.length > 0) {
    return { ok: false, message: '清单有 ' + String(issues.length) + ' 处不合规，整份未写入。', issues };
  }
  // 保留文件里的其它顶层键（用户可能手写了额外字段）；覆盖模式下旧内容不可信，从空对象开始。
  const base = existing.problem === undefined ? existing.base : {};
  writeFileAtomic(file, JSON.stringify({ ...base, servers }, null, 2) + '\n');
  return { ok: true, servers };
}
