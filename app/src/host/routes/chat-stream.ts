/**
 * `POST /chat/stream`：把一次对话生成变成 ChatEvent 事件流（SSE）。
 *
 * 与 `POST /chat` 是**同一条业务链路**（配置校验、记忆写回、气泡、动作全一样），差别只在
 * 「怎么把结果交给调用方」：那边等生成完再一次回整段文本，这边边生成边发事件。所以这里不
 * 重新实现对话——它只把 `chatWithPet` 的钩子（runId / 正文增量）翻译成事件帧。
 *
 * 事件顺序（方案 6.2 的 7 类里当前用得到的 4 类）：
 * `start` → `text-delta`* → `done`（或 `error`）。
 *
 * 刻意不做的事：
 * - 不发 `usage`：本仓库的生成侧不逐条回报 token 用量（账本里 `known:false`），
 *   编一个 0 出来只会让调用方以为「这轮没花钱」；
 * - 不支持带图（`attachment`）：图片准入要先落盘再读，属 `/chat` 的既有路径，混进来会让
 *   这条流在「第一帧之前」多一段不确定的等待，调用方无从判断是慢还是错；
 * - 不自己做超时与取消：超时在生成侧（`CHAT_TIMEOUT_MS`），取消走 `POST /agent/run/:id/cancel`。
 *
 * @module pet-xiaobai/src/host/routes/chat-stream
 */
import type { AgentErrorCode, ChatEvent, FinishReason, Origin } from '../agent/contracts.ts';
import { agentErrorCodeOf, isRetryableCode } from '../agent/contracts.ts';
import type { ChatStreamHooks } from '../chat.ts';
import type { StreamResult } from '../http.ts';
import type { GeneratedReply, PetRouteDeps } from './types.ts';

/** SSE 帧：`data: {json}` + 空行。事件类型由 JSON 里的 `type` 判别，不再另发 `event:` 行。 */
function frame(event: ChatEvent): string {
  return 'data: ' + JSON.stringify(event) + '\n\n';
}

/**
 * 把钩子收到的增量攒成一个「可被拉取的事件队列」。
 *
 * 生成是推（模型在推数据），HTTP 是拉（写完一帧再要下一帧），这里就是两者的桥：
 * 生产侧 push，消费侧在队列空时等一个 promise。单消费者，因此不设上限、不做背压——
 * 真正的背压由 HTTP 层的写回压（`res.write` 返回 false 时内核会积压，但对话增量是几十字节级）。
 */
class EventQueue<T> {
  private readonly items: T[] = [];
  private wake: (() => void) | undefined;
  private closed = false;

  /** 入队一条；有等待者就立刻叫醒。 */
  push(item: T): void {
    if (this.closed) return;
    this.items.push(item);
    this.signal();
  }

  /** 关队：取完剩余项后让消费侧结束。 */
  close(): void {
    this.closed = true;
    this.signal();
  }

  /** 取一批（至少一条，除非已关队且空）。 */
  async next(): Promise<T[] | undefined> {
    for (;;) {
      if (this.items.length > 0) return this.items.splice(0, this.items.length);
      if (this.closed) return undefined;
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
  }

  private signal(): void {
    const wake = this.wake;
    this.wake = undefined;
    wake?.();
  }
}

/** 一次生成的结果 → 终止事件。 */
function terminalEvent(result: GeneratedReply): ChatEvent {
  if (result.ok) {
    // 对话链路只产出完整回复：没有工具调用、也没有「被长度截断」的分支可判，终止原因恒为 stop。
    const finishReason: FinishReason = 'stop';
    return { type: 'done', finishReason };
  }
  const code: AgentErrorCode = agentErrorCodeOf(result.code ?? 'unknown');
  // 重试性只认 6.6 的那两个码（429 / 5xx）：取消、超时、鉴权重试同一个请求都没有意义。
  const retryable = isRetryableCode(code);
  return { type: 'error', code, message: result.message ?? result.reason, retryable };
}

/**
 * 造一个流式应答：迭代它才会真正开始生成（惰性，见 {@link StreamResult}）。
 *
 * @param deps - 路由依赖（只用 `chatWithPet`）。
 * @param petId - 已校验存在的宠物 id。
 * @param text - 用户正文（已 trim、已校验长度）。
 * @param origin - 来源（决定模型侧是否按不可信数据处理）。
 * @returns 可直接交给 HTTP 层的流式应答。
 */
export function chatStreamResult(
  deps: Pick<PetRouteDeps, 'chatWithPet'>,
  petId: string,
  text: string,
  origin: Origin,
): StreamResult {
  const queue = new EventQueue<string>();
  const hooks: ChatStreamHooks = {
    onRun: ({ runId, model }) => queue.push(frame({ type: 'start', runId, model })),
    onDelta: (delta) => queue.push(frame({ type: 'text-delta', delta })),
    // 工具往返原样转成事件：调用方据此渲染「正在用某工具」与结果，不必等正文
    onTool: (event) => queue.push(frame(event as ChatEvent)),
  };
  // 生成与消费并行：生成侧把结果塞进队列，消费侧（HTTP）按序取出。返回的 promise 只负责
  // 收尾（关队），因此这里不 await——await 会把「边生成边下发」变回「等完再发」。
  void deps
    .chatWithPet(petId, text, undefined, origin, hooks)
    .then((result) => queue.push(frame(terminalEvent(result))))
    .catch((error: unknown) => {
      // 生成侧抛错（正常路径都是结构化失败，这里是兜底）：照样收成一帧 error，不让连接裸断。
      queue.push(
        frame({
          type: 'error',
          code: 'PROVIDER_ERROR',
          message: error instanceof Error ? error.message : String(error),
          retryable: true,
        }),
      );
    })
    .finally(() => queue.close());

  return {
    kind: 'stream',
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
    chunks: {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          const batch = await queue.next();
          if (batch === undefined) return;
          for (const item of batch) yield item;
        }
      },
    },
  };
}
