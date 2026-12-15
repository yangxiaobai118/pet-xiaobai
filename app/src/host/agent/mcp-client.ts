/**
 * 通用 MCP 客户端（M4：把外部 MCP server 的工具接进工具循环）。
 *
 * 刻意**不绑定任何具体服务**：飞书、Telegram、filesystem 都只是「一个 server + 一组工具」，
 * 由配置决定连哪些、连上之后暴露成 `mcp:<server>:<tool>` 引用。这样"想用什么自己绑"，
 * 插件侧不需要为每个服务写适配。
 *
 * 协议只实现最小子集（JSON-RPC over stdio）：
 * `initialize` → `notifications/initialized` → `tools/list` → `tools/call`；
 * 其余通知（进度、日志）一律忽略——多实现一分就多一分跟不上规范的风险。
 *
 * @module pet-xiaobai/src/host/agent/mcp-client
 */

/** 一条从 server 拿到的工具描述（只取我们需要的那几项）。 */
export interface McpToolInfo {
  readonly name: string;
  readonly description?: string;
  /** server 自己声明的入参 schema；原样透传，不猜。 */
  readonly inputSchema?: unknown;
  /**
   * server 在 annotations 里声明只读（readOnlyHint=true）且没声明 destructiveHint=true。
   * 只是声明：宿主仍然把风险抬到 L2；只有用户显式开启「IM 只读工具免审」才用它放行。
   */
  readonly readOnlyHint?: boolean;
}

/** 传输层：发一条 JSON-RPC 请求，等它的响应。 */
export interface McpTransport {
  request(method: string, params: unknown): Promise<unknown>;
  /** 发一条通知（不等响应）。 */
  notify?(method: string, params: unknown): void;
  close(): void;
}

/** 一次调用失败的分类：让上层能区分「参数错」「超时」「server 挂了」。 */
export type McpFailure = 'timeout' | 'protocol' | 'server' | 'closed';

/** 调用失败。 */
export class McpError extends Error {
  readonly failure: McpFailure;

  /**
   * @param failure - 失败分类。
   * @param message - 给人看的原因。
   */
  constructor(failure: McpFailure, message: string) {
    super('mcp: ' + message);
    this.name = 'McpError';
    this.failure = failure;
  }
}

/** MCP 客户端。 */
export interface McpClient {
  /** 握手后的 server 信息（name / version）。 */
  readonly server: { readonly name: string; readonly version: string };
  /** 列工具。 */
  listTools(): Promise<readonly McpToolInfo[]>;
  /** 调一个工具；返回**文本**（多条内容拼起来，图片等非文本块只留占位）。 */
  callTool(name: string, args: unknown): Promise<string>;
}

/** 一次 JSON-RPC 请求的超时（工具调用本身由执行器再兜一层）。 */
export const MCP_REQUEST_TIMEOUT_MS = 30_000;

/** 把 `tools/call` 的结果折成一段文本：文本块拼接，非文本块给占位。 */
export function resultTextOf(raw: unknown): string {
  const content = (raw as { content?: unknown } | null)?.content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    const record = block !== null && typeof block === 'object' ? (block as Record<string, unknown>) : {};
    if (record.type === 'text' && typeof record.text === 'string') parts.push(record.text);
    else parts.push('[' + String(record.type ?? 'unknown') + ' 内容]');
  }
  return parts.join('\n');
}

/** 把 JSON-RPC 错误折成分类。 */
function failureOf(error: unknown): McpFailure {
  const message = error instanceof Error ? error.message : String(error);
  if (/timeout/i.test(message)) return 'timeout';
  if (/closed|disconnect/i.test(message)) return 'closed';
  return 'server';
}

/**
 * 建一个 MCP 客户端并完成握手。
 *
 * @param transport - 已连上的传输层（单测注入假实现）。
 * @param options - 客户端自称的名字与版本。
 * @returns 可用客户端。
 * @throws {McpError} 握手失败或 server 不认这套协议时。
 */
export async function createMcpClient(
  transport: McpTransport,
  options: { name?: string; version?: string } = {},
): Promise<McpClient> {
  const clientInfo = { name: options.name ?? 'pet-xiaobai', version: options.version ?? '0.0.0' };
  let init: unknown;
  try {
    init = await transport.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo,
    });
  } catch (error) {
    throw new McpError(failureOf(error), '握手失败：' + (error instanceof Error ? error.message : String(error)));
  }
  transport.notify?.('notifications/initialized', {});
  const info = (init as { serverInfo?: { name?: unknown; version?: unknown } } | null)?.serverInfo;
  const server = {
    name: typeof info?.name === 'string' ? info.name : 'unknown',
    version: typeof info?.version === 'string' ? info.version : '0.0.0',
  };

  return {
    server,
    async listTools(): Promise<readonly McpToolInfo[]> {
      let listed: unknown;
      try {
        listed = await transport.request('tools/list', {});
      } catch (error) {
        throw new McpError(failureOf(error), '列工具失败：' + (error instanceof Error ? error.message : String(error)));
      }
      const tools = (listed as { tools?: unknown } | null)?.tools;
      if (!Array.isArray(tools)) return [];
      const out: McpToolInfo[] = [];
      for (const one of tools) {
        const record = one !== null && typeof one === 'object' ? (one as Record<string, unknown>) : {};
        if (typeof record.name !== 'string' || record.name === '') continue;
        const annotations =
          record.annotations !== null && typeof record.annotations === 'object' && !Array.isArray(record.annotations)
            ? (record.annotations as Record<string, unknown>)
            : {};
        const readOnlyHint = annotations.readOnlyHint === true && annotations.destructiveHint !== true;
        out.push({
          name: record.name,
          ...(typeof record.description === 'string' ? { description: record.description } : {}),
          ...(record.inputSchema === undefined ? {} : { inputSchema: record.inputSchema }),
          ...(readOnlyHint ? { readOnlyHint: true } : {}),
        });
      }
      return out;
    },
    async callTool(name: string, args: unknown): Promise<string> {
      let result: unknown;
      try {
        result = await transport.request('tools/call', { name, arguments: args });
      } catch (error) {
        throw new McpError(
          failureOf(error),
          '调用 ' + name + ' 失败：' + (error instanceof Error ? error.message : String(error)),
        );
      }
      // server 把业务失败放在 result.isError 里（协议层仍是成功响应），这里如实回给模型
      if ((result as { isError?: unknown } | null)?.isError === true) {
        return '（工具报告失败）' + resultTextOf(result);
      }
      return resultTextOf(result);
    },
  };
}
