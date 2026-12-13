/**
 * 模型调用的失败分类（M2 门禁「模型失败有错误码」）：把千奇百怪的上游报错收成一组**稳定、可分支**的码。
 *
 * 为什么需要：调用方（设置页、气泡、排障日志）此前只能拿到 `generate-error` 一句话，
 * 于是「密钥填错了」和「余额用完了」和「网络断了」在界面上长得一模一样，用户不知道该改哪儿。
 *
 * 口径：
 * - 只做分类，不改写错误内容：`message` 仍由生成侧给（可能含上游原文），这里只补 `code`。
 * - 上游的码/状态码优先，其次才看文案特征；两处都不认识就归 `unknown`，绝不猜。
 * - 纯函数、无网络无 IO，单测可覆盖全矩阵。
 * @module pet-xiaobai/src/host/llm-failure
 */

/** 失败码：稳定词汇表，新增取值等同接口变更（见 API.md 与 openapi 的 code 枚举）。 */
export type ModelFailureCode =
  | 'not-configured'
  | 'auth'
  | 'quota'
  | 'rate-limit'
  | 'busy'
  | 'timeout'
  | 'aborted'
  | 'network'
  | 'upstream'
  | 'bad-request'
  | 'empty-response'
  | 'max-tokens'
  | 'unknown';

/** 分类时可用的上下文提示：只有调用侧知道「这次是超时还是用户取消」。 */
export interface ModelFailureHint {
  /** 调用方主动取消（用户点了停止 / 页面走了）。 */
  readonly abortedByCaller?: boolean;
  /** 触发了本次调用的超时预算。 */
  readonly timedOut?: boolean;
}

/** 每个码的中文短标签：日志与界面用同一份，避免两处各写一遍。 */
const LABELS: Readonly<Record<ModelFailureCode, string>> = {
  'not-configured': '未配置模型或密钥',
  auth: '鉴权失败（密钥无效或权限不足）',
  quota: '额度或余额不足',
  'rate-limit': '触发限流，请稍后再试',
  busy: '上一次生成还没结束',
  timeout: '请求超时',
  aborted: '生成已取消',
  network: '网络不可达',
  upstream: '上游服务异常',
  'bad-request': '请求被上游拒绝（模型不存在或参数不合法）',
  'empty-response': '模型没有返回正文',
  'max-tokens': '输出达到上限，未产出正文',
  unknown: '未识别的失败原因',
};

/**
 * 取失败码对应的中文短标签。
 * @param code - 失败码。
 * @returns 可直接进日志或界面的短句。
 */
export function failureCodeLabel(code: ModelFailureCode): string {
  return LABELS[code] ?? LABELS.unknown;
}

/** 从错误对象里取一个数字状态码（`status` / `statusCode` / 数字型 `code`）。 */
function statusOf(record: Record<string, unknown>): number | undefined {
  for (const key of ['status', 'statusCode', 'httpStatus']) {
    const value = record[key];
    if (typeof value === 'number' && value >= 100 && value <= 599) return value;
  }
  // 有些 SDK 把 HTTP 状态塞进 code（如 openai 的 429）
  const code = record.code;
  if (typeof code === 'number' && code >= 100 && code <= 599) return code;
  return undefined;
}

/** 按 HTTP 状态码分类；不认识返回 undefined。 */
function classifyStatus(status: number): ModelFailureCode | undefined {
  if (status === 401 || status === 403) return 'auth';
  if (status === 402) return 'quota';
  if (status === 408) return 'timeout';
  if (status === 429) return 'rate-limit';
  if (status === 400 || status === 404 || status === 422) return 'bad-request';
  if (status >= 500) return 'upstream';
  return undefined;
}

/** 按上游字符串码分类（dsh-llm 的 `LLM_FAILURE_CODES` 与各 SDK 的常见码）；不认识返回 undefined。 */
function classifyCode(code: string): ModelFailureCode | undefined {
  const upper = code.toUpperCase();
  if (/CREDENTIAL|AUTH|API_?KEY|UNAUTHORIZED|FORBIDDEN/.test(upper)) return 'auth';
  if (/QUOTA|INSUFFICIENT|BALANCE|BILLING/.test(upper)) return 'quota';
  if (/RATE_?LIMIT|TOO_MANY|RETRY|BUSY|CONCURREN/.test(upper)) return 'rate-limit';
  if (/TIMEOUT|ETIMEDOUT|DEADLINE/.test(upper)) return 'timeout';
  if (/ABORT|CANCEL/.test(upper)) return 'aborted';
  if (/EMPTY/.test(upper)) return 'empty-response';
  if (/CONTEXT_WINDOW|INVALID_REQUEST|BAD_REQUEST|NOT_FOUND|MODEL_NOT|UNSUPPORTED/.test(upper)) return 'bad-request';
  if (/NETWORK|ECONN|ENOTFOUND|EAI_AGAIN|SOCKET|DNS/.test(upper)) return 'network';
  if (/UNAVAILABLE|OVERLOAD|SERVER_ERROR|BAD_GATEWAY/.test(upper)) return 'upstream';
  return undefined;
}

/** 按文案特征分类：只认确定性强的那几类，避免误判。 */
function classifyMessage(message: string): ModelFailureCode | undefined {
  const text = message.toLowerCase();
  if (/not ready|configure and enable|未配置|没有配置|缺少模型/.test(text)) return 'not-configured';
  if (/authentication failed|unauthorized|invalid api key|鉴权|密钥无效|密钥不正确/.test(text)) return 'auth';
  if (/rate limit|too many requests|限流/.test(text)) return 'rate-limit';
  if (/quota|insufficient|out of credit|额度|余额不足/.test(text)) return 'quota';
  if (/busy|in flight|还没结束|并发/.test(text)) return 'busy';
  if (/timed? ?out|timeout|超时/.test(text)) return 'timeout';
  if (/cancel|abort|已取消/.test(text)) return 'aborted';
  if (/fetch failed|econnrefused|enotfound|eai_again|socket hang up|network|网络/.test(text)) return 'network';
  if (/returned no text|no text|empty response|没有返回正文|空正文/.test(text)) return 'empty-response';
  if (/bad gateway|service unavailable|internal server error|上游服务/.test(text)) return 'upstream';
  return undefined;
}

/**
 * 把一个抛出来的错误分类。
 *
 * @param error - 生成侧捕获到的异常（未知形状）。
 * @param hint - 调用侧的上下文提示（是否超时 / 是否用户取消），优先级最高。
 * @returns 稳定的失败码。
 */
export function classifyModelFailure(error: unknown, hint: ModelFailureHint = {}): ModelFailureCode {
  if (hint.timedOut === true) return 'timeout';
  if (hint.abortedByCaller === true) return 'aborted';
  if (error === null || error === undefined) return 'unknown';

  if (typeof error === 'string') return classifyMessage(error) ?? 'unknown';
  if (typeof error !== 'object') return 'unknown';

  const record = error as Record<string, unknown>;
  const message = typeof record.message === 'string' ? record.message : '';
  // AbortError 分两种：预算到点（时间流逝）还是有人主动取消。消息里没有线索时按取消算。
  if (record.name === 'AbortError' || record.name === 'TimeoutError') {
    if (/timeout|timed out|超时/i.test(message)) return 'timeout';
    return 'aborted';
  }

  const status = statusOf(record);
  if (status !== undefined) {
    const byStatus = classifyStatus(status);
    if (byStatus !== undefined) return byStatus;
  }
  if (typeof record.code === 'string' && record.code !== '') {
    const byCode = classifyCode(record.code);
    if (byCode !== undefined) return byCode;
  }
  // cause 链也要看：standalone 传输层会把 SDK 错误包一层（只保留固定文案），真因在 cause 里。
  const cause = record.cause;
  if (cause !== undefined && cause !== error) {
    const fromCause = classifyModelFailure(cause);
    if (fromCause !== 'unknown') return fromCause;
  }
  return classifyMessage(message) ?? 'unknown';
}

/**
 * 把流的终止块分类（「没有正文」那条路：dsh-llm 把适配器错误折进 finish，而不是抛出）。
 *
 * @param finish - `assembler.finish`（`{ kind, failure? }`）。
 * @returns 稳定的失败码；`kind` 不是 error 时按 `empty-response` / `aborted` / `max-tokens` 判。
 */
export function classifyFinish(finish: unknown): ModelFailureCode {
  const { kind, failure } = (finish ?? {}) as { kind?: unknown; failure?: unknown };
  if (kind === 'aborted') return 'aborted';
  if (kind === 'max-tokens') return 'max-tokens';
  if (kind !== 'error') return 'empty-response';
  // 终止块里带了上游错误：按它分类；认不出来时归「上游异常」——模型是有响应但失败了，不可能是 unknown 没发生。
  const code = classifyModelFailure(failure);
  return code === 'unknown' ? 'upstream' : code;
}
