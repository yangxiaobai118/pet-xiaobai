/**
 * MCP 的两种传输层：`stdio`（本地子进程）与 `http`（远端地址）。
 *
 * 与 mcp-client 的分工：那边只管协议（initialize / tools/list / tools/call），这边只管
 * 「怎么把一条 JSON-RPC 送出去、怎么把响应配回来」。两种形态各自实现一遍，上层完全不知道差别。
 *
 * 必须始终成立：
 * - 每条请求都有超时，且超时会被**分类成 timeout**（上层据此区分「服务慢」与「服务挂了」）；
 * - 子进程退出 / 连接断开要让所有等待中的请求**立刻失败**，不能挂到超时；
 * - 不把命令与鉴权头写进日志。
 *
 * @module pet-xiaobai/src/host/agent/mcp-transport
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

import { MCP_REQUEST_TIMEOUT_MS, type McpTransport } from './mcp-client.ts';

/** stdio 传输层的配置。 */
export interface StdioConfig {
  /** 可执行文件（`npx` / `node` / 绝对路径）。 */
  readonly command: string;
  /** 参数。 */
  readonly args?: readonly string[];
  /** 追加的环境变量（与父进程环境合并）。 */
  readonly env?: Record<string, string>;
  /** 工作目录。 */
  readonly cwd?: string;
  /** 单条请求超时；缺省 30s。 */
  readonly timeoutMs?: number;
}

/** http 传输层的配置。 */
export interface HttpConfig {
  /** JSON-RPC 端点（streamable HTTP 或 SSE 都可）。 */
  readonly url: string;
  /** 附加请求头（鉴权放这里；不要写进日志）。 */
  readonly headers?: Record<string, string>;
  /** 单条请求超时；缺省 30s。 */
  readonly timeoutMs?: number;
}

/** 一条 JSON-RPC 响应（只取我们需要判断的字段）。 */
interface JsonRpcResponse {
  readonly id?: unknown;
  readonly result?: unknown;
  readonly error?: { readonly message?: unknown };
}

/** 生成一个请求 id（进程内唯一即可）。 */
function idOf(seq: number): string {
  return 'r' + String(seq);
}

/** 把 JSON-RPC 的 error 折成异常。 */
function errorOf(body: JsonRpcResponse): Error | undefined {
  if (body.error === undefined || body.error === null) return undefined;
  const message = typeof body.error.message === 'string' ? body.error.message : 'server error';
  return new Error(message);
}

/**
 * 造一个 stdio 传输层：把子进程的 stdout 按行当作 JSON-RPC 响应流。
 *
 * @param config - 命令、参数、环境、超时。
 * @returns 传输层；`close()` 会结束子进程。
 */
export function createStdioTransport(config: StdioConfig): McpTransport {
  const timeoutMs = config.timeoutMs ?? MCP_REQUEST_TIMEOUT_MS;
  const child: ChildProcessWithoutNullStreams = spawn(config.command, [...(config.args ?? [])], {
    ...(config.cwd === undefined ? {} : { cwd: config.cwd }),
    env: { ...process.env, ...(config.env ?? {}) },
    stdio: ['pipe', 'pipe', 'pipe'],
    // Windows 上 `npx` 这类裸命令是 .cmd 包装，必须走 shell；绝对路径不要走 shell
    // （路径里有空格时 shell 会把 argv 拆坏，表现成「子进程立刻退出」）。
    shell: process.platform === 'win32' && !config.command.includes('/') && !config.command.includes('\\'),
  });
  const pending = new Map<
    string,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();
  let buffer = '';
  let closed = false;
  let seq = 0;

  /** 所有等待中的请求立刻失败（子进程退出 / 主动关闭）。 */
  const failAll = (why: string): void => {
    for (const [id, one] of pending) {
      clearTimeout(one.timer);
      pending.delete(id);
      one.reject(new Error(why));
    }
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    let index = buffer.indexOf('\n');
    while (index >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf('\n');
      if (line === '') continue;
      let body: JsonRpcResponse;
      try {
        body = JSON.parse(line) as JsonRpcResponse;
      } catch {
        continue; // 子进程偶尔打日志到 stdout：不是协议帧就跳过
      }
      const id = typeof body.id === 'string' ? body.id : undefined;
      if (id === undefined) continue; // 通知，忽略
      const one = pending.get(id);
      if (one === undefined) continue;
      pending.delete(id);
      clearTimeout(one.timer);
      const error = errorOf(body);
      if (error !== undefined) one.reject(new Error('server error: ' + error.message));
      else one.resolve(body.result);
    }
  });
  child.on('exit', () => {
    closed = true;
    failAll('mcp: connection closed');
  });
  child.on('error', () => {
    closed = true;
    failAll('mcp: connection closed');
  });

  return {
    request(method, params): Promise<unknown> {
      if (closed) return Promise.reject(new Error('mcp: connection closed'));
      const id = idOf((seq += 1));
      return new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error('mcp: request timeout (' + method + ')'));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        try {
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
        } catch {
          clearTimeout(timer);
          pending.delete(id);
          reject(new Error('mcp: connection closed'));
        }
      });
    },
    notify(method, params): void {
      if (closed) return;
      try {
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
      } catch {
        // 子进程已退出：通知没有回执，丢了就丢了
      }
    },
    close(): void {
      closed = true;
      failAll('mcp: connection closed');
      child.kill();
    },
  };
}

/**
 * 造一个 http 传输层：一次请求一个 POST，响应可以是 JSON 也可以是 SSE。
 *
 * @param config - 端点、附加头、超时。
 * @returns 传输层；`close()` 无副作用（HTTP 无长连接状态）。
 */
export function createHttpTransport(config: HttpConfig): McpTransport {
  const timeoutMs = config.timeoutMs ?? MCP_REQUEST_TIMEOUT_MS;
  let seq = 0;
  let closed = false;

  return {
    async request(method, params): Promise<unknown> {
      if (closed) throw new Error('mcp: connection closed');
      const id = idOf((seq += 1));
      let response: Response;
      try {
        response = await fetch(config.url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            ...(config.headers ?? {}),
          },
          body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const why = /abort|timeout/i.test(message) ? 'mcp: request timeout (' + method + ')' : 'mcp: connection closed';
        throw new Error(why, { cause: error });
      }
      const contentType = response.headers.get('content-type') ?? '';
      const text = await response.text();
      if (!response.ok) throw new Error('server error: HTTP ' + String(response.status));
      // SSE 响应：取第一条带 result/error 的 data 帧
      if (contentType.includes('text/event-stream')) {
        for (const line of text.split('\n')) {
          if (!line.startsWith('data:')) continue;
          try {
            const body = JSON.parse(line.slice(5).trim()) as JsonRpcResponse;
            const error = errorOf(body);
            if (error !== undefined) throw new Error('server error: ' + error.message);
            if (body.result !== undefined) return body.result;
          } catch (error) {
            if (error instanceof Error && error.message.startsWith('server error')) throw error;
          }
        }
        throw new Error('server error: SSE 响应里没有结果帧');
      }
      let body: JsonRpcResponse;
      try {
        body = JSON.parse(text) as JsonRpcResponse;
      } catch {
        throw new Error('server error: 响应不是 JSON');
      }
      const error = errorOf(body);
      if (error !== undefined) throw new Error('server error: ' + error.message);
      return body.result;
    },
    notify(): void {
      // HTTP 形态下的通知没有回执通道：协议允许不发，服务端会在下次请求里看到新会话
    },
    close(): void {
      closed = true;
    },
  };
}
