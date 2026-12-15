/**
 * 独立模式的模型传输层：封装 OpenAI 兼容与 Anthropic 两种协议的流式调用。
 *
 * 不负责设置校验与限流（见 ai-provider），也不负责选择模型。
 * 必须始终成立：请求只能发往配置推导出的那个端点；鉴权头由本层重建，
 * 绝不沿用 SDK 从环境或配置目录推断出的凭据。
 * @module pet-xiaobai/src/standalone/ai-transport
 */
import OpenAI from 'openai';
import Anthropic from '@anthropic-ai/sdk';
import { randomUUID } from 'node:crypto';
import type { StandaloneAiSettings } from './ai-config.ts';
import { BUILTIN_SERVICES, sameEndpoint } from './services.ts';

/** fetch 的形状，便于测试替换。 */
export type AiFetch = typeof globalThis.fetch;
/** 一条消息的内容块：文本，或一张已经转成 data URL 的图片。 */
export type AiContentPart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image_url'; readonly image_url: { readonly url: string } };

/** 一条消息：内容是纯文本，或若干内容块（带图时用后者）。 */
export interface AiTextMessage {
  role: 'user' | 'assistant';
  content: string | readonly AiContentPart[];
}
/** 一次请求的系统提示与消息序列。 */
export interface AiRequest {
  system: string;
  messages: AiTextMessage[];
  /**
   * 原生工具定义。宿主侧（chat）给的是 DSH 的 `ToolSchema` 形状（`{name,description,parameters}`），
   * 也兼容已经转好的 OpenAI `tools[]` 形状；发请求前由 {@link openAiToolDefs} 统一成后者。
   * 缺省 = 走提示词标记协议。
   */
  tools?: readonly unknown[];
}
/** 传输事件：正文增量、拒绝标记，以及原生 tool_calls 的增量块。 */
export type AiTransportEvent = { text?: string; refusal?: boolean; toolCalls?: unknown };
/** SDK 的静默 logger，避免把请求细节写进日志。 */
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/** 会话 ID：进程内只生成一次，保证同一家服务商的每个请求都带同一个值。 */
let sessionId: string | undefined;

/**
 * 目标地址要求的额外请求头。
 *
 * 只有名录里声明了 `sessionHeader` 的服务商才会带；opencode Go 缺这个头会 400（无法路由）。
 * @param baseUrl - 本次请求的地址。
 * @returns 需要附加的头；不需要时为空对象。
 */
export function serviceHeaders(baseUrl: string): Record<string, string> {
  // 先按整条地址匹配；用户手改过路径（比如换成 zen 地址）时，同源也算命中——
  // 这个头是 opencode 侧的入口要求，跟具体路径无关。
  const def = BUILTIN_SERVICES.find((entry) => {
    if (!entry.sessionHeader) return false;
    if (sameEndpoint(baseUrl, entry.baseUrl)) return true;
    try {
      return new URL(baseUrl).origin === new URL(entry.baseUrl).origin;
    } catch {
      return false;
    }
  });
  if (!def?.sessionHeader) return {};
  sessionId ??= randomUUID();
  return { [def.sessionHeader]: sessionId };
}

/**
 * 重建请求目标与鉴权头的 fetch 包装。
 * @param settings - 成品配置。
 * @param fetcher - 底层 fetch。
 * @returns 只允许配置端点通过的 fetch。
 */
export function isolatedFetch(settings: Readonly<StandaloneAiSettings>, fetcher: AiFetch): AiFetch {
  // 端点由配置推导，SDK 拼出的地址必须逐一命中，否则拒绝发出。
  const base = settings.baseUrl.replace(/\/+$/, '');
  const expected = base + (settings.protocol === 'anthropic' ? '/v1/messages' : '/chat/completions');
  return async (url, init) => {
    const beta =
      settings.protocol === 'anthropic' &&
      new URL(base).origin === 'https://api.anthropic.com' &&
      settings.model === 'claude-opus-5-5';
    const urlStr = String(url);
    const validOpenAi =
      settings.protocol === 'openai-compatible' &&
      (urlStr === expected || urlStr === base + '/chat/completions' || urlStr === base + '/v1/chat/completions');
    const validAnthropic =
      settings.protocol === 'anthropic' &&
      (urlStr === expected + (beta ? '?beta=true' : '') ||
        urlStr === base + '/messages' ||
        urlStr === base + '/v1/messages' + (beta ? '?beta=true' : ''));
    if (!validOpenAi && !validAnthropic) throw new Error('Unexpected standalone AI endpoint.');
    // 所有头都由本层重建：SDK 可能从环境继承自定义鉴权头，即使已经给出显式密钥。
    // 服务商要求的会话头也在这里补上，缺它会被直接判 400。
    const headers = new Headers({
      'content-type': 'application/json',
      accept: 'application/json',
      ...serviceHeaders(base),
    });
    if (settings.protocol === 'anthropic') {
      headers.set('x-api-key', settings.apiKey);
      headers.set('anthropic-version', '2023-06-01');
      if (new URL(base).origin === 'https://api.anthropic.com' && settings.model === 'claude-opus-5-5') {
        // 只有第一方 Opus 才启用服务端回退 beta，第三方端点不应收到这个头。
        headers.set('anthropic-beta', 'server-side-fallback-2026-07-01');
      }
    } else headers.set('authorization', `Bearer ${settings.apiKey}`);
    return fetcher(url, { method: 'POST', body: init?.body, headers, signal: init?.signal, redirect: 'error' });
  };
}

/**
 * 把工具定义统一成 OpenAI chat.completions 的 `tools[]` 形状。
 *
 * DSH `ToolSchema` 是 `{name, description, parameters}`；OpenAI 是
 * `{type:'function', function:{name, description, parameters}}`。两者都收，已经是 OpenAI 形状的原样放行
 * （回归：以前的调用方直接传 OpenAI 形状）。形状不认识的条目也原样放行，让服务商去报错，不在本地吞。
 *
 * @param tools - 宿主传来的工具定义。
 * @returns 可直接放进 chat.completions 请求的 tools 数组。
 */
export function openAiToolDefs(tools: readonly unknown[]): unknown[] {
  return tools.map((tool) => {
    if (tool === null || typeof tool !== 'object' || Array.isArray(tool)) return tool;
    const record = tool as Record<string, unknown>;
    if (record.type === 'function') return tool;
    if (typeof record.name !== 'string' || record.name === '') return tool;
    const description = typeof record.description === 'string' ? record.description : '';
    const declared = record.parameters;
    const parameters =
      declared !== null && typeof declared === 'object' && !Array.isArray(declared)
        ? declared
        : { type: 'object', additionalProperties: true };
    return { type: 'function', function: { name: record.name, description, parameters } };
  });
}

/**
 * 按协议调用官方 SDK，产出文本增量与拒绝事件。
 * @param settings - 成品配置。
 * @param request - 规范化后的请求。
 * @param signal - 取消信号。
 * @param fetcher - 底层 fetch。
 * @returns 文本增量的异步序列。
 * @throws 端点不符或 SDK 调用失败时抛出。
 */
export async function* sdkTextStream(
  settings: Readonly<StandaloneAiSettings>,
  request: AiRequest,
  signal: AbortSignal,
  fetcher: AiFetch,
): AsyncIterable<AiTransportEvent> {
  // SDK 自带的重试与日志会绕过本层的边界控制，全部关掉。
  const shared = {
    apiKey: settings.apiKey,
    baseURL: settings.baseUrl.replace(/\/+$/, ''),
    maxRetries: 0,
    timeout: settings.timeoutMs,
    fetch: isolatedFetch(settings, fetcher),
    logger: quiet,
    logLevel: 'off' as const,
  };
  if (settings.protocol === 'openai-compatible') {
    const client = new OpenAI({ ...shared, organization: null, project: null, webhookSecret: null });
    // 内容可能是纯文本，也可能是 parts 数组（带图）；SDK 两种都认，这里只做形状断言
    const messages = [
      ...(request.system ? [{ role: 'system' as const, content: request.system }] : []),
      ...request.messages.map((message) => ({
        role: message.role,
        content: message.content,
      })),
    ] as OpenAI.Chat.Completions.ChatCompletionMessageParam[];
    const stream = await client.chat.completions.create(
      {
        model: settings.model,
        messages,
        stream: true,
        max_tokens: settings.maxTokens,
        n: 1,
        // 有原生工具定义就按 tool_calls 协议跑；没有就仍是提示词标记那条路
        ...(request.tools === undefined || request.tools.length === 0
          ? {}
          : { tools: openAiToolDefs(request.tools) as never, tool_choice: 'auto' as const }),
      },
      { signal },
    );
    for await (const event of stream) {
      const delta = event.choices.find((choice) => choice.index === 0)?.delta;
      if (delta?.refusal) yield { refusal: true };
      if (delta?.content) yield { text: delta.content };
      // 原生工具调用是分片到达的：原样把这一块的 tool_calls 交出去，折叠由上层做
      if (Array.isArray(delta?.tool_calls) && delta.tool_calls.length > 0) yield { toolCalls: delta.tool_calls };
    }
    return;
  }
  // 显式置空 authToken，阻断 SDK 从环境、OAuth 或配置目录解析凭据。
  const client = new Anthropic({ ...shared, authToken: null, webhookKey: null });
  const opus = settings.model === 'claude-opus-5-5';
  const firstParty = new URL(settings.baseUrl).origin === 'https://api.anthropic.com';
  // Anthropic 这条分支只发文本：带图时把图片块折成占位（DSH 的 dsh-llm 也是这套降级口径）
  const anthropicMessages = request.messages.map((message) => ({
    role: message.role,
    content:
      typeof message.content === 'string'
        ? message.content
        : message.content
            .map((part) => (part.type === 'text' ? part.text : '[image omitted for this provider]'))
            .join('\n'),
  }));
  const parameters = {
    model: settings.model,
    max_tokens: settings.maxTokens,
    system: request.system,
    messages: anthropicMessages,
    stream: true as const,
    ...(opus ? { thinking: { type: 'adaptive' as const }, output_config: { effort: 'low' as const } } : {}),
  };
  const stream =
    opus && firstParty
      ? await client.beta.messages.create(
          { ...parameters, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' },
          { signal },
        )
      : await client.messages.create(parameters, { signal });
  for await (const event of stream) {
    if (event.type === 'message_delta' && event.delta.stop_reason === 'refusal') yield { refusal: true };
    // 只转发增量文本：累计内容与思考块重复转发会让调用方拿到重复文本。
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') yield { text: event.delta.text };
  }
}

/** 判断是否为鉴权失败。 */
export function isAuthenticationFailure(error: unknown): boolean {
  return (
    error instanceof OpenAI.AuthenticationError ||
    error instanceof OpenAI.PermissionDeniedError ||
    error instanceof Anthropic.AuthenticationError ||
    error instanceof Anthropic.PermissionDeniedError
  );
}
/** 判断是否为限流失败。 */
export function isRateLimitFailure(error: unknown): boolean {
  return error instanceof OpenAI.RateLimitError || error instanceof Anthropic.RateLimitError;
}
