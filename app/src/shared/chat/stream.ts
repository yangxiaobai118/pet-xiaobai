/**
 * 对话事件流的客户端（M4-3/6.2 的 ChatEvent）：把 `/chat/stream` 的 SSE 读成事件回调。
 *
 * 为什么单独一层：`response.body` 是**字节流**，一帧可能被切成几块、一块里也可能有好几帧；
 * 把「切帧」和「业务」混在面板里，出错时很难说清是解析错了还是宿主发错了。
 *
 * 只做三件事：发请求、切帧、把事件按类型回调。不做状态、不碰 DOM。
 *
 * @module pet-xiaobai/src/shared/chat/stream
 */
import { type ChatOrigin } from './send.ts';

/** 一条事件（与宿主的 ChatEvent 同形；这里只声明客户端会用到的那部分）。 */
export type ChatStreamEvent =
  | { readonly type: 'start'; readonly runId: string; readonly model: string }
  | { readonly type: 'text-delta'; readonly delta: string }
  | { readonly type: 'tool-call'; readonly callId: string; readonly tool: string; readonly args: unknown }
  | {
      readonly type: 'tool-result';
      readonly callId: string;
      readonly ok: boolean;
      readonly preview: string;
      readonly origin: string;
    }
  | { readonly type: 'done'; readonly finishReason: string }
  | { readonly type: 'error'; readonly code: string; readonly message: string; readonly retryable: boolean };

/** 一次流式对话的结论。 */
export type ChatStreamState =
  | { ok: true }
  | { ok: false; reason: 'bad-request' | 'generate-error' | 'provider-missing' | 'aborted'; message?: string };

/** 流式对话的可选依赖。 */
export interface StreamChatOptions {
  /** 每个事件到达时回调一次（顺序与宿主一致）。 */
  readonly onEvent?: (event: ChatStreamEvent) => void;
  /** 取消信号（用户关面板 / 换宠物时用）。 */
  readonly signal?: AbortSignal;
}

/**
 * 让出一拍（宏任务）。
 *
 * 用它而不是 `Promise.resolve()`：微任务不会给浏览器绘制的机会，一批同步更新照样合并成一次渲染。
 *
 * @returns 下一个宏任务开始时 resolve。
 */
function nextFrame(): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

/** 收窄一条事件：不认识的类型返回 undefined（宿主将来加事件时不会把客户端弄挂）。 */
export function toChatStreamEvent(raw: unknown): ChatStreamEvent | undefined {
  if (raw === null || typeof raw !== 'object') return undefined;
  const record = raw as Record<string, unknown>;
  const type = record.type;
  if (type === 'start' && typeof record.runId === 'string' && typeof record.model === 'string') {
    return { type: 'start', runId: record.runId, model: record.model };
  }
  if (type === 'text-delta' && typeof record.delta === 'string') return { type: 'text-delta', delta: record.delta };
  if (type === 'tool-call' && typeof record.tool === 'string' && typeof record.callId === 'string') {
    return { type: 'tool-call', callId: record.callId, tool: record.tool, args: record.args };
  }
  if (type === 'tool-result' && typeof record.callId === 'string') {
    return {
      type: 'tool-result',
      callId: record.callId,
      ok: record.ok === true,
      preview: typeof record.preview === 'string' ? record.preview : '',
      origin: typeof record.origin === 'string' ? record.origin : '',
    };
  }
  if (type === 'done') {
    return { type: 'done', finishReason: typeof record.finishReason === 'string' ? record.finishReason : 'stop' };
  }
  if (type === 'error') {
    return {
      type: 'error',
      code: typeof record.code === 'string' ? record.code : 'PROVIDER_ERROR',
      message: typeof record.message === 'string' ? record.message : '',
      retryable: record.retryable === true,
    };
  }
  return undefined;
}

/**
 * 把 SSE 字节流切成事件。
 *
 * 分帧规则按 SSE 规范的最小子集：空行分帧、`data:` 前缀取载荷、其余字段（`event:` / `id:` /
 * 注释行）忽略。**跨块的半帧**要留在缓冲里等下一块——这正是手写解析最容易漏掉的一处。
 *
 * @param body - 响应体字节流。
 * @param onEvent - 每帧回调一次。
 * @param signal - 取消信号：中止后不再读取。
 */
export async function readEventStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: ChatStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      if (signal?.aborted === true) return;
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index = buffer.indexOf('\n\n');
      while (index >= 0) {
        const frame = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const payload = frame
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n');
        if (payload !== '') {
          try {
            const event = toChatStreamEvent(JSON.parse(payload));
            if (event !== undefined) {
              onEvent(event);
              // 让出一拍再处理下一帧：一次 read() 里可能装着好几帧（对端把它们连在一起发），
              // 同步连发会让同一批更新落进同一次渲染——用户看到的就是「整段一下出现」。
              await nextFrame();
            }
          } catch {
            // 单帧坏掉不该让整条流停下：丢掉它，后面的帧照常处理
          }
        }
        index = buffer.indexOf('\n\n');
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/**
 * 发一句对话并消费事件流。
 *
 * @param baseUrl - 已含 `?pet=&surface=` 的 `/chat/stream` 完整地址。
 * @param text - 用户正文（宿主 trim 并校验 2000 字上限）。
 * @param origin - 本轮来源（`user-typed` 不上报，与 `/chat` 同一口径）。
 * @param options - 事件回调与取消信号。
 * @returns 成功回执，或可展示的失败原因。
 * @throws 网络中断或响应体不可读时。
 */
export async function streamChat(
  baseUrl: string,
  text: string,
  origin: ChatOrigin | undefined,
  options: StreamChatOptions = {},
): Promise<ChatStreamState> {
  const withOrigin = origin !== undefined && origin !== 'user-typed';
  const res = await fetch(baseUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, ...(withOrigin ? { origin } : {}) }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  const contentType = res.headers.get('content-type') ?? '';
  // 参数错误走的是普通 JSON（宿主在开流之前就回绝）：这里要把它读成结构化失败，
  // 而不是当作一条没有事件流的「成功」。
  if (!contentType.includes('text/event-stream')) {
    const raw: unknown = await res.json().catch(() => null);
    const record = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const reason = record.reason === 'provider-missing' ? 'provider-missing' : 'bad-request';
    return {
      ok: false,
      reason,
      ...(typeof record.message === 'string' ? { message: record.message } : {}),
    };
  }
  if (res.body === null) throw new Error('pet-xiaobai: 响应没有可读的事件流');
  let failed: { code: string; message: string } | undefined;
  await readEventStream(
    res.body,
    (event) => {
      if (event.type === 'error') {
        failed = { code: event.code, message: event.message };
        return;
      }
      options.onEvent?.(event);
    },
    options.signal,
  );
  // 调用方自己掐断（停止键）：连接会被 abort 掉，流就此结束 —— 这不是「成功」，
  // 也不能当成失败去报错，交给调用方按「已停止」收场。
  if (options.signal?.aborted === true) return { ok: false, reason: 'aborted' };
  if (failed !== undefined) {
    const aborted = failed.code === 'ABORTED';
    return {
      ok: false,
      reason: aborted ? 'aborted' : 'generate-error',
      message: failed.message,
    };
  }
  return { ok: true };
}
