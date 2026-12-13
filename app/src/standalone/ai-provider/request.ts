/**
 * 请求解析与取消：把外部输入收成已校验的对象，并让模型调用可中止。
 *
 * 不发起网络请求；只负责解析与把 AbortSignal 接到 Promise 上。
 * 必须始终成立：解析失败必须有明确错误，不返回半成品。
 * @module pet-xiaobai/src/standalone/ai-provider/request
 */
import { type AiContentPart, type AiRequest, type AiTextMessage } from '../ai-transport.ts';
import { MAX_INPUT_CHARS, inputSchema, textBlock } from './limits.ts';

/**
 * 把调用方输入收敛为纯文本消息。
 * @param options - 调用方请求。
 * @param model - 当前选中的模型。
 * @returns 规范化请求与可选的取消信号。
 * @throws 输入越界、角色顺序不合法或模型不匹配时抛出。
 */
/**
 * 读一张附件的字节（base64）。独立模式由 ai-provider 注入：附件目录是确定的
 * `<数据根>/attachments/<sha256>`，不需要宿主对象。
 */
export type ImageReader = (attachmentId: string) => Promise<string | undefined>;

/**
 * 模型只收文本时的占位文本（措辞与 DSH 的 dsh-llm 一致：不静默丢图，留一条可追溯的痕迹）。
 *
 * @param attachmentId - 附件引用（`sha256:<64 位>`）。
 * @returns 占位文本。
 */
export function imageOmittedText(attachmentId: string): string {
  const digest = attachmentId.slice('sha256:'.length, 'sha256:'.length + 8);
  return '[image omitted because this model accepts text only; attachment sha256:' + digest + ']';
}

export async function parseRequest(
  options: unknown,
  model: string,
  readImage?: ImageReader,
): Promise<{ request: AiRequest; signal?: AbortSignal }> {
  const parsed = inputSchema.safeParse(options);
  if (!parsed.success || parsed.data.model !== model)
    throw new Error('Invalid standalone AI model selection or input.');
  const { data } = parsed;
  const messages: AiTextMessage[] = [];
  for (const message of data.messages) {
    if (typeof message.content === 'string') {
      if (message.content.trim() !== '') messages.push({ role: message.role, content: message.content });
      continue;
    }
    const parts: AiContentPart[] = [];
    for (const block of message.content) {
      if (typeof block !== 'object' || block === null || !('type' in block)) continue;
      if (block.type === 'text') {
        const parsedBlock = textBlock.safeParse(block);
        if (!parsedBlock.success) throw new Error('Invalid standalone AI text input.');
        parts.push({ type: 'text', text: parsedBlock.data.text });
        continue;
      }
      // 图片：能读到字节就换成 data URL，读不到就留 DSH 那句占位文本——
      // 都不静默丢（静默丢的后果是「模型看不到图却照常回答」）。
      if (block.type !== 'image') continue;
      const ref = (block as { attachment?: { attachmentId?: unknown; mediaType?: unknown } }).attachment;
      const id = typeof ref?.attachmentId === 'string' ? ref.attachmentId : '';
      const mediaType = typeof ref?.mediaType === 'string' ? ref.mediaType : 'image/png';
      const base64 = id === '' || readImage === undefined ? undefined : await readImage(id);
      parts.push(
        base64 === undefined
          ? { type: 'text', text: imageOmittedText(id === '' ? 'sha256:' + '0'.repeat(64) : id) }
          : { type: 'image_url', image_url: { url: 'data:' + mediaType + ';base64,' + base64 } },
      );
    }
    const textOnly = parts.map((one) => (one.type === 'text' ? one.text : '')).join('');
    const hasImage = parts.some((one) => one.type === 'image_url');
    if (textOnly.trim() === '' && !hasImage) continue;
    // 没有图就仍然发**纯字符串**：请求体与加多模态之前逐字一致（回归测试钉的就是这条）
    messages.push({ role: message.role, content: hasImage ? parts : textOnly });
  }
  const system = data.system ?? '';
  const size = system.length + messages.reduce((sum, message) => sum + message.content.length, 0);
  if (
    size > MAX_INPUT_CHARS ||
    messages.length === 0 ||
    messages[0].role !== 'user' ||
    messages[messages.length - 1]?.role !== 'user'
  ) {
    throw new Error('Standalone AI input is empty or exceeds limits.');
  }
  return {
    request: { system, messages, ...(data.tools === undefined ? {} : { tools: data.tools }) },
    signal: data.signal,
  };
}

/** 让等待中的读取也能响应取消。 */
export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('Standalone AI request cancelled.'));
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new Error('Standalone AI request cancelled.'));
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
