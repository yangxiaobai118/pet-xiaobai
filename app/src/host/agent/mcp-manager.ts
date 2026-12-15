/**
 * MCP 的进程内管理器（P2 控制面板）：只读状态快照 + 可重挂。
 *
 * 接管原先 `mcp-runtime.attachMcpConfigFile` 的一次性挂载：启动时与面板点「重连」时都走
 * {@link McpManager.reload}，语义是**先收尾再连新的**——关掉旧传输（stdio 会结束子进程，
 * 不留孤儿）、从工具运行时摘掉全部 `mcp:*` 工具，再按当前 `mcp.json` 重新连接。
 *
 * 状态口径（面板会照它显示）：
 * - `connected`：这次连上并列到了工具（`tools` 是实际注册的条数，`at` 是完成时刻）；
 * - `failed`：这次尝试了但失败（`error` 是原始原因，`at` 是失败时刻）；逐台隔离，一台失败不影响别的；
 * - `configured`：配置里有、但**还没有本次连接结论**——只出现在 reload 进行中（或文件刚读完、
 *   第一台还没连完），`at` 为 0。reload 结束后不会停留在这一档。
 *
 * 文件不存在/不是合法 JSON/清单不合规都按「没有 server」处理（不是错误），只记日志：
 * 面板拿到的是一份空快照，而不是一个需要它理解的新失败码。
 * @module pet-xiaobai/src/host/agent/mcp-manager
 */
import { existsSync, readFileSync } from 'node:fs';

import type { RiskLevel } from './contracts.ts';
import type { McpTransport } from './mcp-client.ts';
import { parseMcpConfig, type McpServerConfig } from './mcp-config.ts';
import { closeQuietly, connectMcpServer, registerMcpTools, type AttachDeps } from './mcp-runtime.ts';
import type { PetToolRuntime } from './tool-calls.ts';

/** 一台 server 在快照里的状态（见模块头的口径说明）。 */
export type McpServerState = 'connected' | 'failed' | 'configured';

/** 一台 server 的对外状态。 */
export interface McpServerStatus {
  readonly name: string;
  readonly type: 'stdio' | 'http';
  readonly state: McpServerState;
  /** 已注册的工具数（failed / configured 恒为 0）。 */
  readonly tools: number;
  /** 失败原因（只有 failed 才有）。 */
  readonly error?: string;
  /** 本次结果的时刻（毫秒）；configured 为 0。 */
  readonly at: number;
}

/** 一个已注册的 MCP 工具。 */
export interface McpToolStatus {
  readonly ref: string;
  /** 由 `mcp:<server>:<tool>` 解析出来的 server 名。 */
  readonly server: string;
  readonly riskLevel: RiskLevel;
  readonly readOnly: boolean;
  /** 服务器声明的只读提示（MCP annotations.readOnlyHint）；缺省表示没声明或声明了破坏性。 */
  readonly readOnlyHint?: boolean;
  /** 上游描述（不可信文本，仅展示）。 */
  readonly description: string;
}

/** `GET /agent/mcp` 的快照（不含 `ok`）。 */
export interface McpSnapshot {
  /** 配置文件绝对路径。 */
  readonly file: string;
  readonly servers: McpServerStatus[];
  readonly tools: McpToolStatus[];
}

/** 管理器接口。 */
export interface McpManager {
  /** 当前快照：servers 来自最近一次 reload，tools 直接读工具运行时（永远与注册表一致）。 */
  snapshot(): McpSnapshot;
  /** 收尾旧连接与旧工具后按当前文件重挂；并发调用复用同一次在途挂载。 */
  reload(): Promise<McpSnapshot>;
  /** 插件卸载：关掉所有传输并摘掉 `mcp:*` 工具。 */
  dispose(): void;
}

/** 构造依赖：运行时、配置文件路径、可注入的传输/客户端与日志（单测用后者）。 */
export interface McpManagerOptions extends AttachDeps {
  readonly runtime: PetToolRuntime;
  readonly file: string;
  /**
   * 额外来源（P4 插件包）：已启用插件贡献的 server 定义。
   *
   * 每次重挂现算——启用/禁用插件之后调一次 `reload()` 就生效。与 `mcp.json` 里的同名 server
   * **以手写配置为准**（用户写的优先），重复的记一行 warn 跳过。
   */
  readonly extraServers?: () => readonly McpServerConfig[];
  /** 时刻注入（测试用）；缺省 Date.now。 */
  readonly now?: () => number;
}

/** 从 `mcp:<server>:<tool>` 里取 server 名；引用不合语法时回空串（调用方不猜）。 */
function serverOf(ref: string): string {
  const parts = ref.split(':');
  return parts[0] === 'mcp' ? (parts[1] ?? '') : '';
}

/**
 * 合并两组 server 定义：手写配置优先，同名后者跳过并告警。
 *
 * @param primary - `mcp.json` 里的（优先）。
 * @param extra - 插件包贡献的。
 * @param log - 告警出口。
 * @returns 去重后的清单（顺序：先手写、后插件）。
 */
function mergeServerSources(
  primary: readonly McpServerConfig[],
  extra: readonly McpServerConfig[],
  log: (level: 'info' | 'warn', message: string) => void,
): readonly McpServerConfig[] {
  const seen = new Set(primary.map((one) => one.name));
  const out: McpServerConfig[] = [...primary];
  for (const config of extra) {
    if (seen.has(config.name)) {
      log('warn', '[pet-xiaobai] MCP server 重名，插件那份被忽略：' + config.name);
      continue;
    }
    seen.add(config.name);
    out.push(config);
  }
  return out;
}

/**
 * 造一个 MCP 管理器。
 *
 * @param options - 运行时、文件路径与可注入依赖。
 * @returns 快照 / 重挂 / 卸载。
 */
export function createMcpManager(options: McpManagerOptions): McpManager {
  const { runtime, file } = options;
  const log = options.log ?? (() => undefined);
  const now = options.now ?? Date.now;
  /** 当前这一代已连上的传输层：下一次 reload / dispose 时先收掉它们。 */
  let transports: McpTransport[] = [];
  let servers: McpServerStatus[] = [];
  /** 在途的挂载：面板连点「重连」只跑一次，后来者拿同一份结果。 */
  let inFlight: Promise<McpSnapshot> | undefined;
  /** 卸载后不再接受新连接：否则 dispose 期间在途的那台会连出一个没人收的子进程。 */
  let disposed = false;

  /** 读配置；三种「没有」都回空清单（只记日志，不抛）。 */
  const readConfiguredServers = (): readonly McpServerConfig[] => {
    if (!existsSync(file)) return [];
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      log('warn', '[pet-xiaobai] mcp.json 读取失败：' + (error instanceof Error ? error.message : String(error)));
      return [];
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (error) {
      log('warn', '[pet-xiaobai] mcp.json 不是合法 JSON：' + (error instanceof Error ? error.message : String(error)));
      return [];
    }
    const parsed = parseMcpConfig(raw);
    if (!parsed.ok) {
      log('warn', '[pet-xiaobai] mcp.json 未生效：' + parsed.message);
      return [];
    }
    return parsed.servers;
  };

  /** 改一台 server 的状态（按 name 就地替换，顺序保持配置顺序）。 */
  const setStatus = (name: string, patch: Partial<McpServerStatus>): void => {
    servers = servers.map((one) => (one.name === name ? { ...one, ...patch } : one));
  };

  /** 收掉旧连接：先关传输（结束子进程），再摘全部 `mcp:*` 工具。 */
  const teardown = (): void => {
    for (const transport of transports) closeQuietly(transport);
    transports = [];
    for (const tool of runtime.registry.list()) {
      if (tool.ref.startsWith('mcp:')) runtime.remove(tool.ref);
    }
  };

  const snapshot = (): McpSnapshot => ({
    file,
    servers: servers.map((one) => ({ ...one })),
    tools: runtime.registry
      .list()
      .filter((tool) => tool.ref.startsWith('mcp:'))
      .map((tool) => ({
        ref: tool.ref,
        server: serverOf(tool.ref),
        riskLevel: tool.riskLevel,
        readOnly: tool.readOnly,
        ...(tool.readOnlyHint === true ? { readOnlyHint: true } : {}),
        description: tool.description,
      })),
  });

  /** 真正干活的挂载：不可重入（调用方已保证）。 */
  const doReload = async (): Promise<McpSnapshot> => {
    if (disposed) return snapshot();
    teardown();
    const configs = mergeServerSources(readConfiguredServers(), options.extraServers?.() ?? [], log);
    // 先把全部写成 configured：连接期间面板能看到「已配置、还没结果」
    servers = configs.map((config) => ({
      name: config.name,
      type: config.type,
      state: 'configured',
      tools: 0,
      at: 0,
    }));
    for (const config of configs) {
      try {
        const connection = await connectMcpServer(config, options);
        // 连的这段时间里插件可能已经被卸载：这时新连接没人收，必须当场关掉
        if (disposed) {
          closeQuietly(connection.transport);
          return snapshot();
        }
        let refs: string[];
        try {
          refs = registerMcpTools(runtime, config.name, connection.client, await connection.client.listTools());
        } catch (error) {
          // 列工具/注册半途失败：这台连接也不能留（stdio 还挂着子进程）
          closeQuietly(connection.transport);
          throw error;
        }
        if (disposed) {
          // 列工具期间被卸载：新连上的与刚注册的都得当场收掉
          closeQuietly(connection.transport);
          for (const ref of refs) runtime.remove(ref);
          return snapshot();
        }
        transports.push(connection.transport);
        setStatus(config.name, { state: 'connected', tools: refs.length, at: now() });
        log('info', '[pet-xiaobai] MCP server 已连接 name=' + config.name + '，工具 ' + String(refs.length) + ' 个');
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // 逐台隔离：这一台失败只改它自己的状态，其余照连
        setStatus(config.name, { state: 'failed', tools: 0, error: message, at: now() });
        log('warn', '[pet-xiaobai] MCP server 挂载失败 name=' + config.name + '：' + message);
      }
    }
    return snapshot();
  };

  return {
    snapshot,

    reload(): Promise<McpSnapshot> {
      if (inFlight !== undefined) return inFlight;
      const run = doReload().finally(() => {
        inFlight = undefined;
      });
      inFlight = run;
      return run;
    },

    dispose(): void {
      disposed = true;
      teardown();
      servers = [];
    },
  };
}
