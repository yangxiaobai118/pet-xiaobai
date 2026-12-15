/**
 * 把 `mcp.json` 里的 server 挂到工具运行时上（M4：MCP 的最后一根线）。
 *
 * 通用性要求：这里不认识任何具体服务——只做「按 type 建传输 → 握手 → 列工具 → 逐个注册成
 * `mcp:<server>:<tool>`」。飞书、Telegram、filesystem 的差别全在配置里。
 *
 * 本模块只管**单台**连接的接线；重挂（收掉旧传输、摘旧工具、再连）归 ./mcp-manager。
 * 下面三个硬约束对两条路都成立：
 * 1. **外部来源的风险等级由宿主决定**：注册表会把 `mcp:` 的最低风险抬到 L2（`RISK_FLOOR`），
 *    外部若声明 L0/L1 也无效——否则「我自己说我很安全」就成了绕过审批的路；
 * 2. **一个 server 连不上不能拖垮别人**：逐个连、逐个报错，失败的只记日志并跳过；
 * 3. **只读与否取保守值**：MCP 的工具也能写东西，默认按「写」处理（执行器会串行化）。
 *
 * @module pet-xiaobai/src/host/agent/mcp-runtime
 */
import { existsSync, readFileSync } from 'node:fs';

import { parseMcpConfig, type McpServerConfig } from './mcp-config.ts';
import { createMcpClient, type McpClient, type McpToolInfo, type McpTransport } from './mcp-client.ts';
import { createHttpTransport, createStdioTransport } from './mcp-transport.ts';
import type { PetToolRuntime } from './tool-calls.ts';

/** 连接结果（给日志与调用方看，不参与工具判定）。 */
export interface McpAttachResult {
  readonly connected: readonly { readonly name: string; readonly tools: number }[];
  readonly failed: readonly { readonly name: string; readonly message: string }[];
}

/** 一次挂载需要的可注入依赖（单测替换掉进程与网络）。 */
export interface AttachDeps {
  /** 建传输层；缺省按配置里的 type 选 stdio / http。 */
  readonly transportOf?: (config: McpServerConfig) => McpTransport;
  /** 建客户端；缺省走 createMcpClient。 */
  readonly clientOf?: (transport: McpTransport) => Promise<McpClient>;
  /** 告警/信息出口。 */
  readonly log?: (level: 'info' | 'warn', message: string) => void;
}

/** 由配置建传输层。 */
function transportFor(config: McpServerConfig): McpTransport {
  if (config.type === 'http') {
    return createHttpTransport({
      url: config.url,
      ...(config.headers === undefined ? {} : { headers: { ...config.headers } }),
    });
  }
  return createStdioTransport({
    command: config.command,
    ...(config.args === undefined ? {} : { args: [...config.args] }),
    ...(config.env === undefined ? {} : { env: { ...config.env } }),
    ...(config.cwd === undefined ? {} : { cwd: config.cwd }),
  });
}

/** 一次已经握手的连接：管理重挂时靠 `transport` 收掉旧子进程。 */
export interface McpConnection {
  readonly config: McpServerConfig;
  readonly transport: McpTransport;
  readonly client: McpClient;
}

/** 收掉一个传输层：关失败只说明它已经没了，不能盖掉真正的错误。 */
export function closeQuietly(transport: McpTransport): void {
  try {
    transport.close();
  } catch {
    /* 收尾失败不影响调用方 */
  }
}

/**
 * 建传输层并完成握手。
 *
 * 握手失败时**必须**把传输层关掉再抛：stdio 传输已经起了子进程，不关就是孤儿进程。
 * 列工具不在这里做——那一步失败要由调用方决定怎么收尾（见 {@link registerMcpTools} 的注释）。
 *
 * @param config - 一台 server 的配置。
 * @param deps - 可注入的传输/客户端（单测用）。
 * @returns 已握手的连接。
 * @throws 传输层起不来或握手失败时（原始错误）。
 */
export async function connectMcpServer(config: McpServerConfig, deps: AttachDeps = {}): Promise<McpConnection> {
  const transport = (deps.transportOf ?? transportFor)(config);
  try {
    const client = await (deps.clientOf ?? ((one) => createMcpClient(one)))(transport);
    return { config, transport, client };
  } catch (error) {
    closeQuietly(transport);
    throw error;
  }
}

/**
 * 把一台 server 的工具逐个注册成 `mcp:<server>:<tool>`。
 *
 * 半批失败会把已注册的收掉再抛（例如 server 列了两个同名工具）：重挂时不能留下
 * 「一半新一半旧」的工具表，否则下一次 reload 摘不干净。
 *
 * @param runtime - 工具运行时。
 * @param serverName - server 名（工具引用的一段）。
 * @param client - 已握手的客户端。
 * @param tools - `listTools` 的结果。
 * @returns 注册成功的引用列表（按注册顺序）。
 */
export function registerMcpTools(
  runtime: PetToolRuntime,
  serverName: string,
  client: McpClient,
  tools: readonly McpToolInfo[],
): string[] {
  const refs: string[] = [];
  try {
    for (const tool of tools) {
      const ref = 'mcp:' + serverName + ':' + tool.name;
      runtime.register(
        {
          ref,
          name: tool.name,
          ...(tool.description === undefined ? {} : { description: tool.description }),
          ...(tool.inputSchema === undefined ? {} : { inputSchema: tool.inputSchema }),
          // 服务器声明的只读提示：只给用户显式打开的 IM 只读免审用，不改风险 / 并发
          ...(tool.readOnlyHint === true ? { readOnlyHint: true } : {}),
          // 建议风险给 L2；注册表对 mcp 来源还有下限，宿主说了算
          suggestedRisk: 2,
          // 外部工具可能写东西：一律按「写」处理（执行器据此串行化）
          readOnly: false,
        },
        (args) => client.callTool(tool.name, args),
      );
      refs.push(ref);
    }
    return refs;
  } catch (error) {
    for (const ref of refs) runtime.remove(ref);
    throw error;
  }
}

/**
 * 逐个连接 server 并把工具注册进运行时。
 *
 * @param runtime - 工具运行时（`register` 是运行期追加工具的入口）。
 * @param servers - 已通过 `parseMcpConfig` 校验的清单。
 * @param deps - 可注入的传输/客户端/日志（单测用）。
 * @returns 每个 server 的连接结果。
 */
export async function attachMcpServers(
  runtime: PetToolRuntime,
  servers: readonly McpServerConfig[],
  deps: AttachDeps = {},
): Promise<McpAttachResult> {
  const connected: { name: string; tools: number }[] = [];
  const failed: { name: string; message: string }[] = [];
  const log = deps.log ?? (() => undefined);

  for (const config of servers) {
    let connection: McpConnection;
    try {
      connection = await connectMcpServer(config, deps);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // 一个 server 挂了只影响它自己：其余照常连，桌宠照常能聊天
      failed.push({ name: config.name, message });
      log('warn', '[pet-xiaobai] MCP server 连接失败 name=' + config.name + '：' + message);
      continue;
    }
    let tools: number;
    try {
      const listed = await connection.client.listTools();
      tools = registerMcpTools(runtime, config.name, connection.client, listed).length;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // 列工具失败的连接也收掉：stdio 那边是已起的子进程，留着就是孤儿
      closeQuietly(connection.transport);
      failed.push({ name: config.name, message });
      log('warn', '[pet-xiaobai] MCP 列工具失败 name=' + config.name + '：' + message);
      continue;
    }
    connected.push({ name: config.name, tools });
    log('info', '[pet-xiaobai] MCP server 已连接 name=' + config.name + '，工具 ' + String(tools) + ' 个');
  }

  return { connected, failed };
}

/**
 * 读 `<用户数据根>/mcp.json` 并把里面的 server 挂上。
 *
 * 三种"没有"都按无事发生处理（不报错、不影响启动）：文件不存在、JSON 解析失败、清单为空。
 * 只有「文件写了但内容不合规」才记 warn —— 那种是用户改错了，沉默会让人以为连上了。
 *
 * @param runtime - 工具运行时。
 * @param file - 配置文件绝对路径。
 * @param deps - 可注入的传输/客户端/日志（单测用）。
 * @returns 挂载结果；文件不存在或内容为空时 undefined。
 */
export async function attachMcpConfigFile(
  runtime: PetToolRuntime,
  file: string,
  deps: AttachDeps = {},
): Promise<McpAttachResult | undefined> {
  const log = deps.log ?? (() => undefined);
  if (!existsSync(file)) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    log('warn', '[pet-xiaobai] mcp.json 不是合法 JSON：' + (error instanceof Error ? error.message : String(error)));
    return undefined;
  }
  const parsed = parseMcpConfig(raw);
  if (!parsed.ok) {
    log('warn', '[pet-xiaobai] mcp.json 未生效：' + parsed.message);
    return { connected: [], failed: [{ name: 'config', message: parsed.message }] };
  }
  if (parsed.servers.length === 0) return undefined;
  return attachMcpServers(runtime, parsed.servers, deps);
}
