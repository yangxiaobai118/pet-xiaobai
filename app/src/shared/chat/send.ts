/**
 * 对话发送：把一句输入交给宿主 `POST /chat`，只回执成败。
 * 正文展示不走这里——回复统一从 `/state` 的 `pets.<id>.say` 读。
 * @module pet-xiaobai/src/shared/chat/send
 */

/**
 * 本轮文本的来源（与宿主 6.2 的 `Origin` 同值域）。
 *
 * 定义在发送侧而不是直接引宿主的契约类型：这是客户端与宿主之间的**线上字段**，
 * 两端各自声明、由接口测试对齐，比跨层引类型更能保住「字段本身不能悄悄消失」。
 */
export type ChatOrigin = 'user-typed' | 'user-pasted' | 'attachment' | 'tool' | 'memory' | 'plugin';

/** 随消息发送的一张图片：`data` 是规范 base64（不带 data: 前缀）。 */
export interface ChatAttachment {
  readonly mediaType: string;
  readonly data: string;
}

/** 发送回执：本类型只声明消费方用到的 ok，正文展示一律走 /state 的 pets.<id>.say。 */
export type ChatSendState =
  | { ok: true }
  | { ok: false; reason: 'provider-missing' | 'generate-error' | 'config-error' | 'bad-request'; message?: string };

/** 对话要等 LLM 生成回复，比碎碎念（30s）放宽一倍 */
const SEND_TIMEOUT_MS = 60_000;

/**
 * 发送一句对话（携带记忆去宿主生成回复并写入记忆）。
 * 网络或解析失败显式抛错，调用方决定报错方式，绝不静默伪造回复。
 *
 * @param baseUrl - 已含 `?pet=&surface=` 的完整对话地址。
 * @param text - 用户输入正文（宿主会 trim 并校验 2000 字上限）。
 * @param attachment - 可选的一张图片；不传时请求体只有 `text`，与旧版逐字一致。
 * @param origin - 可选的本轮来源；`user-typed`（缺省语义）不进请求体，保持旧版请求逐字一致。
 *   非键盘来源由宿主包成数据块再进模型上下文（硬规则 1），这里只负责如实上报。
 * @returns 成功，或归一化后的失败原因与文案。
 * @throws 响应不是 JSON 对象时。
 */
export async function sendChat(
  baseUrl: string,
  text: string,
  attachment?: ChatAttachment,
  origin?: ChatOrigin,
  /** 多图（与 `attachment` 二选一；给了它就忽略 `attachment`）。 */
  attachments?: readonly ChatAttachment[],
): Promise<ChatSendState> {
  // 只在有非缺省来源时才加字段：不粘贴的那条路与加字段前逐字一致（回归测试钉的是这条）
  const withOrigin = origin !== undefined && origin !== 'user-typed';
  // 多图走 `attachments`，单图还是老字段——两条路都保留，旧调用方一个字都不用改
  const body = {
    text,
    ...(attachments !== undefined && attachments.length > 0 ? { attachments } : attachment ? { attachment } : {}),
    ...(withOrigin ? { origin } : {}),
  };
  const res = await fetch(baseUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
  const raw: unknown = await res.json().catch(() => null);
  if (!raw || typeof raw !== 'object') {
    // 413 / 5xx 这类不是业务失败，而是请求本身被拒：原样报状态码，别糊成「响应非法」
    throw new Error('pet-xiaobai: 对话响应非法（HTTP ' + String(res.status) + '）');
  }
  if (res.status === 413) {
    // 带图时最可能是请求体超限：直说，用户才知道该少贴几张或压缩
    return { ok: false, reason: 'bad-request', message: '这一次的图片太大或太多，请少发几张或压缩后再试' };
  }
  const o = raw as Record<string, unknown>;
  if (o.ok !== true) {
    return {
      ok: false,
      reason:
        o.reason === 'provider-missing' || o.reason === 'generate-error' || o.reason === 'config-error'
          ? o.reason
          : 'bad-request',
      message: typeof o.message === 'string' ? o.message : undefined,
    };
  }
  return { ok: true };
}
