/**
 * MCP 服务的「测试连接」：按面板里**正在编辑**的一份配置握一次手、列一次工具，然后收掉。
 *
 * 三条边界（与保存不同，别混）：
 * - **不写文件、不注册工具**：它只回答「这样配能不能连上、能拿到哪些工具」；
 * - **超时兜底**：握手 + 列工具共用 `timeoutMs`（默认 10s），到点先关传输（stdio 会杀子进程）再报超时；
 * - **不打印密钥**：失败信息只来自传输层/协议层，headers 值不进日志。
 *
 * 与保存共用同一套校验口径：`parseMcpConfig` + 命令白名单；同名条目没带的 env / headers / cwd
 * 沿用文件里的（与 `writeMcpForm` 的「留空 = 保持」一致），否则测试一台已存好的 server 会因缺 headers 而假失败。
 * @module pet-xiaobai/src/host/agent/mcp-probe
 */
import { readFileSync } from 'node:fs';

import { createMcpClient, type McpClient, type McpTransport } from './mcp-client.ts';
import { parseMcpConfig, runnerAllowed, type McpServerConfig } from './mcp-config.ts';
import { closeQuietly } from './mcp-runtime.ts';
import { createHttpTransport, createStdioTransport } from './mcp-transport.ts';

/** 一次探测的默认上限（握手 + 列工具）。 */
export const MCP_PROBE_TIMEOUT_MS = 10_000;

/** 探测结论：成功给工具名与 server 自报的身份，失败给一句能照做的说明。 */
export interface McpProbeResult {
  readonly ok: boolean;
  /** 从建传输层到拿完结果的耗时。 */
  readonly durationMs: number;
  /** 成功时：这次列到的工具名（只给名字，不注册）。 */
  readonly tools?: readonly string[];
  /** 成功时：server 在 initialize 里自报的 name / version。 */
  readonly server?: { readonly name: string; readonly version: string };
  /** 失败时：给人看的原因（传输层 / 协议层原话）。 */
  readonly message?: string;
}

/** 可注入依赖（单测用）：传输层与客户端工厂。 */
export interface McpProbeOptions {
  /** 单次探测上限；缺省 {@link MCP_PROBE_TIMEOUT_MS}。 */
  readonly timeoutMs?: number;
  /** 由配置建传输层；缺省按 type 选 stdio / http（并带同一个超时）。 */
  readonly transportOf?: (config: McpServerConfig, timeoutMs: number) => McpTransport;
  /** 建客户端；缺省 `createMcpClient`。 */
  readonly clientOf?: (transport: McpTransport) => Promise<McpClient>;
}

/** 准备探测的结论：校验通过给规范化后的配置，否则给一句原因。 */
export type McpProbePrepareResult =
  { readonly ok: true; readonly server: McpServerConfig } | { readonly ok: false; readonly message: string };

/** 判断一个未知值是不是普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 读文件里现有的 server 清单（读不到 / 解析不了都按「没有」处理，不抛）。 */
function configuredServers(file: string): readonly McpServerConfig[] {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return [];
  }
  const parsed = parseMcpConfig(raw);
  return parsed.ok ? parsed.servers : [];
}

/** 同名条目里没带的隐藏字段沿用文件里的值（与保存时的口径一致）。 */
function inherit(next: McpServerConfig, previous: McpServerConfig | undefined): McpServerConfig {
  if (previous === undefined || previous.type !== next.type) return next;
  if (next.type === 'http' && previous.type === 'http') {
    return {
      ...next,
      ...(next.headers === undefined && previous.headers !== undefined ? { headers: previous.headers } : {}),
    };
  }
  if (next.type === 'stdio' && previous.type === 'stdio') {
    return {
      ...next,
      ...(next.env === undefined && previous.env !== undefined ? { env: previous.env } : {}),
      ...(next.cwd === undefined && previous.cwd !== undefined ? { cwd: previous.cwd } : {}),
    };
  }
  return next;
}

/**
 * 把面板提交的一行整理成可探测的配置。
 *
 * 名字没填不算错（测试连接不需要它）：内部用 `probe` 占位，面板上的名字留空照样能测。
 *
 * @param file - `mcp.json` 的绝对路径（用于继承同名条目的 env / headers / cwd）。
 * @param entry - 面板提交的那一行（形状同保存接口）。
 * @param runners - 命令白名单（`main.mcp.allowedRunners`）。
 * @returns 规范化后的配置，或一句原因。
 */
export function prepareMcpServerForProbe(
  file: string,
  entry: unknown,
  runners: readonly string[],
): McpProbePrepareResult {
  const named =
    isRecord(entry) && (typeof entry.name !== 'string' || entry.name.trim() === '')
      ? { ...entry, name: 'probe' }
      : entry;
  const parsed = parseMcpConfig({ servers: [named] });
  if (!parsed.ok) return { ok: false, message: parsed.message };
  const first = parsed.servers[0];
  const inherited = inherit(
    first,
    configuredServers(file).find((one) => one.name === first.name),
  );
  // 继承来的 env / headers 也要再校验一次：文件可能被手工改坏。
  const rechecked = parseMcpConfig({ servers: [inherited] });
  if (!rechecked.ok) return { ok: false, message: rechecked.message };
  const server = rechecked.servers[0];
  if (server.type === 'stdio' && !runnerAllowed(server.command, runners)) {
    return { ok: false, message: 'command 不在 main.mcp.allowedRunners 里：' + server.command };
  }
  return { ok: true, server };
}

/** 由配置建一个带超时的传输层。 */
function transportForProbe(config: McpServerConfig, timeoutMs: number): McpTransport {
  if (config.type === 'http') {
    return createHttpTransport({
      url: config.url,
      ...(config.headers === undefined ? {} : { headers: { ...config.headers } }),
      timeoutMs,
    });
  }
  return createStdioTransport({
    command: config.command,
    ...(config.args === undefined ? {} : { args: [...config.args] }),
    ...(config.env === undefined ? {} : { env: { ...config.env } }),
    ...(config.cwd === undefined ? {} : { cwd: config.cwd }),
    timeoutMs,
  });
}

/**
 * 探测一台 MCP server：握手 + 列工具，结束后一定收掉连接。
 *
 * @param config - 已校验过的配置。
 * @param options - 超时与可注入的传输/客户端。
 * @returns 成功给工具名与 server 身份；失败给一句原因（不抛）。
 */
export async function probeMcpServer(config: McpServerConfig, options: McpProbeOptions = {}): Promise<McpProbeResult> {
  const timeoutMs = options.timeoutMs ?? MCP_PROBE_TIMEOUT_MS;
  const startedAt = Date.now();
  const transport = (options.transportOf ?? transportForProbe)(config, timeoutMs);
  const work = (async () => {
    const client = await (options.clientOf ?? createMcpClient)(transport);
    const tools = await client.listTools();
    return { client, tools };
  })();
  // 超时分支会关掉传输层，那时 work 也会 reject；先挂一个处理器，别让它变成未处理拒绝。
  work.catch(() => undefined);
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      closeQuietly(transport);
      reject(new Error('测试超时（' + String(timeoutMs) + 'ms）'));
    }, timeoutMs);
  });
  try {
    const { client, tools } = await Promise.race([work, deadline]);
    return {
      ok: true,
      durationMs: Date.now() - startedAt,
      tools: tools.map((one) => one.name),
      server: { name: client.server.name, version: client.server.version },
    };
  } catch (error) {
    return {
      ok: false,
      durationMs: Date.now() - startedAt,
      message: error instanceof Error ? error.message : String(error),
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    closeQuietly(transport);
  }
}
