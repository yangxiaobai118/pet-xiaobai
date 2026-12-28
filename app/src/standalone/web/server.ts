/**
 * 公开网页宠物的网关：独立的 HTTP 监听器，只提供 `/web/*`。
 *
 * 它不转发主服务的任何路由，也不拿主服务的进程令牌；访客只有匿名会话 cookie，
 * 只能访问公开宠物配置、头像 / 待机动画、自己的会话历史与无工具的文字聊天。
 * 与主服务共用同一份配置与模型设置（管理员仍在设置页配置），但公网访客不接触
 * `/standalone-ai/`、`/agent/*`、`memory.json`、MCP 工具或任何写配置接口。
 *
 * 安全边界（必须保持）：
 * - 只监听 `127.0.0.1`，由可信反代暴露到 `pet.soulcold.com`；
 * - 允许的来源只有同源与 `main.web.allowedOrigins`；POST 需要 JSON 且带会话；
 * - 公开输入不进入本机 `chat-memory`，每次只读写匿名会话自己的历史（内存，TTL）。
 * @module pet-xiaobai/src/standalone/web/server
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ConfigPaths } from '../../host/config/constants.ts';
import type { StandaloneLogger } from '../../core/host-api/context.ts';
import { readWebConfig, originAllowed } from '../../host/config/web.ts';
import { sendFile, resolveAsset, resolveExisting } from '../../host/http.ts';
import { petAvatarFile } from '../../host/pet-avatar.ts';
import type { ChatGenerateResult } from '../../host/chat.ts';
import { readPetWidgetScript } from '../pet-widget-asset.ts';
import { webWidgetCss } from './widget-css.ts';
import { resolveWebPet, type WebPetTarget } from './pet.ts';
import { readCookie, SlidingWindowLimiter, WebSessionStore, WEB_SESSION_COOKIE, type WebSession } from './sessions.ts';
import type { WebChatRequest } from './chat.ts';

/** 公开网关选项。 */
export interface WebGatewayOptions {
  /** 读合并配置（每次现读，管理员改模型 / 来源白名单后下一句生效）。 */
  readonly readConfig: () => Record<string, Record<string, unknown>>;
  /** 无工具公开聊天实现（测试可注入假实现）。 */
  readonly chat: (request: WebChatRequest) => Promise<ChatGenerateResult>;
  readonly logger: StandaloneLogger;
  /** 配置文件路径集：只用来找 `pet/` 与用户动画目录。 */
  readonly configPaths: ConfigPaths;
  /** 包内 assets 目录（logo 与 webm）。 */
  readonly assetsDir: string;
  /** 端口覆盖（测试用 0 = 随机端口）；缺省取 main.web.port。 */
  readonly port?: number;
  /** 监听地址；必须是回环，默认 127.0.0.1。 */
  readonly host?: string;
  /** AI 服务是否就绪（设置页里的模型配置）；默认 true（测试）。 */
  readonly isModelReady?: () => boolean;
  /** widget 脚本读取口（测试可注入；默认读 lib/pet-widget.js）。 */
  readonly readWidgetScript?: () => string | undefined;
  /** widget 样式读取口（测试可注入；默认用内置字符串）。 */
  readonly readWidgetCss?: () => string | undefined;
  /** 注入时钟（测试用）。 */
  readonly now?: () => number;
  /** 最多保留的匿名会话数（测试可用小值）。 */
  readonly maxSessions?: number;
}

/** 已启动的公开网关。 */
export interface WebGatewayServer {
  readonly port: number;
  close(): Promise<void>;
}

/** 匿名会话 cookie 的会话行；`Set-Cookie` 在每次请求时刷新有效期。 */
function setSessionCookie(
  res: ServerResponse,
  session: WebSession,
  web: ReturnType<typeof readWebConfig>,
  secure: boolean,
) {
  res.setHeader(
    'set-cookie',
    `${WEB_SESSION_COOKIE}=${session.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${String(
      web.sessionTtlMin * 60,
    )}${secure ? '; Secure' : ''}`,
  );
}

/** 取请求头的第一段（数组与逗号分隔值都取第一个）。 */
function firstHeader(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
  return raw.split(',')[0]!.trim();
}

/** 请求的公开来源 / Host / 协议。`trustProxy` 只在可信反代后打开。 */
function originInfo(req: IncomingMessage, web: ReturnType<typeof readWebConfig>) {
  const trust = web.trustProxy;
  const forwardedHost = trust ? firstHeader(req.headers['x-forwarded-host']) : '';
  const host = forwardedHost !== '' ? forwardedHost : (req.headers.host ?? '');
  const forwardedProto = trust ? firstHeader(req.headers['x-forwarded-proto']) : '';
  const proto = forwardedProto === 'https' || forwardedProto === 'http' ? forwardedProto : 'http';
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  return { origin, host, proto };
}

/** 来源允许时补 CORS 头；不允许时返回 false（调用方回 403）。 */
function applyCors(req: IncomingMessage, res: ServerResponse, web: ReturnType<typeof readWebConfig>): boolean {
  const info = originInfo(req, web);
  if (!originAllowed(info.origin, web.allowedOrigins, info.host, info.proto)) return false;
  if (info.origin !== undefined && info.origin !== '') {
    res.setHeader('access-control-allow-origin', info.origin);
    res.setHeader('access-control-allow-credentials', 'true');
    res.setHeader('vary', 'Origin');
  }
  return true;
}

/** 客户端地址：只在可信反代后读转发头；否则用 socket 地址。 */
function clientIp(req: IncomingMessage, web: ReturnType<typeof readWebConfig>): string {
  if (web.trustProxy) {
    const cf = firstHeader(req.headers['cf-connecting-ip']);
    if (cf !== '') return cf;
    const forwarded = firstHeader(req.headers['x-forwarded-for']);
    if (forwarded !== '') return forwarded;
  }
  return req.socket.remoteAddress ?? 'unknown';
}

/** 写 JSON；不缓存。 */
function replyJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

/** 写静态文本资源。 */
function replyAsset(res: ServerResponse, body: string, contentType: string, cache = true): void {
  res.writeHead(200, {
    'content-type': contentType,
    'content-length': Buffer.byteLength(body),
    'cache-control': cache ? 'public, max-age=300' : 'no-store',
    'x-content-type-options': 'nosniff',
    'access-control-allow-origin': '*',
  });
  res.end(body);
}

/** 从 HTTP 响应里去掉换行，避免响应头注入；并给没有状态的产物补 CORS 头。 */
function setSecurityHeaders(res: ServerResponse): void {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
}

/** 读取有上限的 JSON 请求体；返回解析结果（空体 = {}）。 */
class BodyError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function readJsonBody(req: IncomingMessage, limit: number): Promise<unknown> {
  const length = req.headers['content-length'];
  if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > limit)) {
    throw new BodyError(413, '请求正文过大');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  let closed = false;
  await new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('aborted', onError);
    };
    const finish = (error?: Error): void => {
      cleanup();
      if (error) reject(error);
      else resolve();
    };
    const onData = (chunk: Buffer): void => {
      if (closed) return;
      size += chunk.length;
      if (size > limit) {
        closed = true;
        req.pause();
        finish(new BodyError(413, '请求正文过大'));
        return;
      }
      chunks.push(Buffer.from(chunk));
    };
    const onEnd = (): void => finish();
    const onError = (): void => finish(new BodyError(400, '请求正文读取失败'));
    req.on('data', onData);
    req.once('end', onEnd);
    req.once('error', onError);
    req.once('aborted', onError);
  });
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim() === '') return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new BodyError(400, '请求正文不是 JSON');
  }
}

/** 公开错误的稳定文案：绝不把服务商 / 文件路径细节带给匿名访客。 */
function publicChatError(result: Extract<ChatGenerateResult, { ok: false }>): string {
  if (result.code === 'not-configured') return '还没有配置可用的模型。';
  if (result.code === 'timeout') return '回答超时了，请稍后再试。';
  return '暂时无法回答，请稍后再试。';
}

/** 公开网关里哪只宠物可被看到：读当前配置并解析。 */
function targetOf(
  merged: Record<string, Record<string, unknown>>,
  web: ReturnType<typeof readWebConfig>,
): WebPetTarget | undefined {
  return resolveWebPet(merged, web);
}

/** 找公开宠物的头像；只找符合既有素材根规则的图片，不开放任意文件。 */
function avatarOf(target: WebPetTarget, options: WebGatewayOptions): { file: string; contentType: string } | undefined {
  if (target.entry !== 'main') {
    const own = petAvatarFile(options.configPaths.petDir, target.entry);
    if (own !== undefined) return own;
  }
  const logo = resolveExisting(options.assetsDir, 'logo.png');
  return logo === undefined ? undefined : { file: logo, contentType: 'image/png' };
}

/** 找公开宠物的待机动画（第一项）；找不到时返回 undefined。 */
function idleOf(target: WebPetTarget, options: WebGatewayOptions): string | undefined {
  const animations = target.conf.animations;
  if (!animations || typeof animations !== 'object' || Array.isArray(animations)) return undefined;
  const idle = (animations as Record<string, unknown>).idle;
  const name = Array.isArray(idle) && typeof idle[0] === 'string' ? idle[0].trim() : '';
  if (name === '') return undefined;
  // 与 host/routes/assets.ts 同一套归属规则：专属目录存在就只查专属目录，不回落主素材。
  const ownDir = resolveAsset(options.configPaths.petDir, target.entry + '-animation');
  const ownFile = ownDir !== undefined && existsSync(ownDir) ? resolveExisting(ownDir, name + '.webm') : undefined;
  if (ownDir !== undefined && existsSync(ownDir)) return ownFile;
  const userDir = join(dirname(options.configPaths.petDir), 'main-animation', 'webm');
  return resolveExisting(userDir, name + '.webm') ?? resolveExisting(join(options.assetsDir, 'webm'), name + '.webm');
}

/** 建一个请求处理器（带闭包的会话表 / 限流器）。 */
function createHandler(
  options: WebGatewayOptions,
  store: WebSessionStore,
  limiter: SlidingWindowLimiter,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const now = options.now ?? Date.now;
  const readScript = options.readWidgetScript ?? readPetWidgetScript;
  const readCss = options.readWidgetCss ?? (() => webWidgetCss);

  function ensureSession(req: IncomingMessage, res: ServerResponse, web: ReturnType<typeof readWebConfig>): WebSession {
    const token = readCookie(req.headers.cookie, WEB_SESSION_COOKIE);
    let session = store.get(token);
    const created = session === undefined;
    if (session === undefined) session = store.create();
    const info = originInfo(req, web);
    setSessionCookie(res, session, web, info.proto === 'https');
    if (created) options.logger.debug('新建公开网页匿名会话');
    return session;
  }

  return async (req, res) => {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');

    // 静态 widget 资源：无需读配置、不要求来源（经典脚本 / 样式可以跨站加载）。
    if (method === 'GET' || method === 'HEAD') {
      if (url.pathname === '/web/pet-widget.js') {
        const script = readScript();
        if (script === undefined) {
          replyJson(res, 404, { ok: false, code: 'not-built', message: 'pet-widget.js 尚未构建：pnpm run bundle' });
          return;
        }
        replyAsset(res, script, 'text/javascript; charset=utf-8');
        return;
      }
      if (url.pathname === '/web/pet-widget.css') {
        replyAsset(res, readCss() ?? webWidgetCss, 'text/css; charset=utf-8');
        return;
      }
    }

    let merged: Record<string, Record<string, unknown>>;
    let web: ReturnType<typeof readWebConfig>;
    try {
      merged = options.readConfig();
      web = readWebConfig(merged.main?.web);
    } catch {
      options.logger.error('公开网关读配置失败');
      replyJson(res, 503, { ok: false, code: 'config-error', message: '服务暂时不可用' });
      return;
    }
    setSecurityHeaders(res);

    if (method === 'OPTIONS') {
      if (!applyCors(req, res, web)) {
        replyJson(res, 403, { ok: false, code: 'forbidden-origin', message: '这个来源不在白名单里' });
        return;
      }
      res.writeHead(204, {
        'access-control-allow-methods': 'GET,POST,DELETE,OPTIONS',
        'access-control-allow-headers': 'content-type',
        'access-control-max-age': '600',
      });
      res.end();
      return;
    }
    if (!applyCors(req, res, web)) {
      replyJson(res, 403, { ok: false, code: 'forbidden-origin', message: '这个来源不在白名单里' });
      return;
    }

    const target = targetOf(merged, web);
    if (target === undefined) {
      if (url.pathname === '/web/config') {
        replyJson(res, 503, { ok: false, code: 'not-configured', message: '还没有可展示的宠物。' });
        return;
      }
      replyJson(res, 404, { ok: false, code: 'not-configured', message: '还没有可展示的宠物。' });
      return;
    }

    if (url.pathname === '/web/config' && (method === 'GET' || method === 'HEAD')) {
      const idle = idleOf(target, options);
      replyJson(res, 200, {
        ok: true,
        pet: { id: target.petId, name: target.name, size: target.size, entry: target.entry },
        avatarUrl: '/web/avatar',
        idleUrl: idle === undefined ? null : '/web/idle',
        chatAvailable: options.isModelReady?.() ?? true,
        notice: '内容由 AI 生成，请勿输入密码、密钥等敏感信息；每个访客的对话互不可见。',
        limits: { maxInputChars: web.maxInputChars, historyRounds: web.historyRounds },
        endpoints: {
          session: '/web/session',
          history: '/web/history',
          chat: '/web/chat',
          chatStream: '/web/chat/stream',
        },
      });
      return;
    }

    if ((url.pathname === '/web/avatar' || url.pathname === '/web/idle') && (method === 'GET' || method === 'HEAD')) {
      if (url.pathname === '/web/avatar') {
        const avatar = avatarOf(target, options);
        if (avatar === undefined) {
          replyJson(res, 404, { ok: false, code: 'no-avatar', message: '这只宠物还没有头像。' });
          return;
        }
        sendFile(req, res, avatar.file, avatar.contentType);
        return;
      }
      const idle = idleOf(target, options);
      if (idle === undefined) {
        replyJson(res, 404, { ok: false, code: 'no-idle', message: '这只宠物没有待机动画。' });
        return;
      }
      sendFile(req, res, idle, 'video/webm');
      return;
    }

    if (url.pathname === '/web/session' && method === 'POST') {
      const session = ensureSession(req, res, web);
      store.rollDay(session);
      replyJson(res, 200, {
        ok: true,
        expiresAt: now() + web.sessionTtlMin * 60_000,
        messages: store.history(session, web.historyRounds),
      });
      return;
    }

    if (url.pathname === '/web/history' && method === 'GET') {
      const session = ensureSession(req, res, web);
      replyJson(res, 200, {
        ok: true,
        messages: store.history(session, web.historyRounds),
        historyRounds: web.historyRounds,
      });
      return;
    }

    if (url.pathname === '/web/history' && method === 'DELETE') {
      const session = ensureSession(req, res, web);
      store.clearHistory(session);
      replyJson(res, 200, { ok: true });
      return;
    }

    if ((url.pathname === '/web/chat' || url.pathname === '/web/chat/stream') && method === 'POST') {
      const stream = url.pathname === '/web/chat/stream';
      const bodyLimit = Math.max(1024, web.maxInputChars * 8 + 1024);
      let body: unknown;
      try {
        if ((req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() !== 'application/json') {
          replyJson(res, 415, { ok: false, code: 'bad-content-type', message: '请用 JSON 发送消息。' });
          return;
        }
        body = await readJsonBody(req, bodyLimit);
      } catch (error) {
        const status = error instanceof BodyError ? error.status : 400;
        replyJson(res, status, { ok: false, code: 'bad-request', message: '消息格式不正确。' });
        return;
      }
      const rawText = body && typeof body === 'object' ? (body as { text?: unknown }).text : undefined;
      const text = typeof rawText === 'string' ? rawText.trim() : '';
      if (text === '') {
        replyJson(res, 400, { ok: false, code: 'empty-text', message: '先说点什么吧。' });
        return;
      }
      if (text.length > web.maxInputChars) {
        replyJson(res, 413, {
          ok: false,
          code: 'too-long',
          message: `这条消息太长了（最多 ${String(web.maxInputChars)} 字）。`,
        });
        return;
      }
      if (!limiter.take(clientIp(req, web))) {
        res.setHeader('retry-after', '60');
        replyJson(res, 429, { ok: false, code: 'rate-limited', message: '请求太频繁，请稍后再试。' });
        return;
      }
      const session = ensureSession(req, res, web);
      store.rollDay(session);
      if (session.messagesToday >= web.messagesPerDay) {
        replyJson(res, 429, { ok: false, code: 'daily-limit', message: '今天的对话次数已用完，明天再来吧。' });
        return;
      }
      if (session.busy) {
        replyJson(res, 429, { ok: false, code: 'busy', message: '上一条还在回答，请稍等。' });
        return;
      }
      session.busy = true;
      const controller = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) controller.abort();
      });
      let started = false;
      const startStream = (): void => {
        if (started || res.writableEnded || res.destroyed) return;
        started = true;
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        });
        res.flushHeaders?.();
        writeEvent({ type: 'start' });
      };
      const writeEvent = (event: unknown): void => {
        if (res.writableEnded || res.destroyed) return;
        try {
          res.write('data: ' + JSON.stringify(event) + '\n\n');
        } catch {
          controller.abort();
        }
      };
      try {
        if (stream) startStream();
        const history = store.history(session, web.historyRounds);
        const result = await options.chat({
          messages: history,
          text,
          signal: controller.signal,
          ...(stream
            ? {
                onDelta: (delta: string): void => {
                  writeEvent({ type: 'delta', text: delta });
                },
              }
            : {}),
        });
        if (controller.signal.aborted || res.destroyed) {
          if (stream && !res.writableEnded) res.end();
          return;
        }
        if (!result.ok) {
          options.logger.warn('公开网页对话失败：' + (result.code ?? result.reason));
          if (stream) {
            writeEvent({ type: 'error', code: 'generate-error', message: publicChatError(result) });
            if (!res.writableEnded) res.end();
          } else {
            replyJson(res, 503, { ok: false, code: 'generate-error', message: publicChatError(result) });
          }
          return;
        }
        if (controller.signal.aborted || res.destroyed) {
          if (stream && !res.writableEnded) res.end();
          return;
        }
        const ts = now();
        session.messages.push({ role: 'user', content: text, ts });
        if (result.text !== '') session.messages.push({ role: 'assistant', content: result.text, ts });
        store.trim(session);
        session.messagesToday += 1;
        if (stream) {
          writeEvent({ type: 'done', text: result.text });
          if (!res.writableEnded) res.end();
        } else {
          replyJson(res, 200, { ok: true, text: result.text });
        }
      } catch (error) {
        options.logger.error('公开网页对话处理失败：' + (error instanceof Error ? error.message : String(error)));
        if (stream) {
          if (!started) {
            replyJson(res, 500, { ok: false, code: 'internal-error', message: '暂时无法回答，请稍后再试。' });
          } else {
            writeEvent({ type: 'error', code: 'internal-error', message: '暂时无法回答，请稍后再试。' });
            if (!res.writableEnded) res.end();
          }
        } else {
          replyJson(res, 500, { ok: false, code: 'internal-error', message: '暂时无法回答，请稍后再试。' });
        }
      } finally {
        session.busy = false;
      }
      return;
    }

    replyJson(res, 404, { ok: false, code: 'not-found', message: '没有这个接口。' });
  };
}

/** 从首选端口起逐个尝试；只接受 EADDRINUSE 后继续。 */
async function bindFirstFree(
  server: ReturnType<typeof createServer>,
  preferred: number,
  host: string,
  logger: StandaloneLogger,
): Promise<number> {
  if (preferred === 0) {
    await new Promise<void>((accept, reject) => {
      server.once('error', reject);
      server.listen(0, host, () => {
        server.off('error', reject);
        accept();
      });
    });
    const address = server.address();
    return typeof address === 'object' && address !== null ? address.port : 0;
  }
  for (let port = preferred; port < preferred + 25; port += 1) {
    try {
      await new Promise<void>((accept, reject) => {
        const onError = (error: Error): void => {
          server.off('listening', onListening);
          reject(error);
        };
        const onListening = (): void => {
          server.off('error', onError);
          accept();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, host);
      });
      const address = server.address();
      const bound = typeof address === 'object' && address !== null ? address.port : port;
      if (preferred > 0 && bound !== preferred) logger.warn(`公开网关端口 ${preferred} 被占用，改用 ${bound}`);
      return bound;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    }
  }
  throw new Error(`公开网关：从 ${preferred} 起连续 25 个端口都被占用`);
}

/**
 * 启动公开网关。只监听回环地址；不暴露主服务的任何路由。
 *
 * @param options - 配置读取口、聊天实现与素材目录。
 * @returns 已监听的端口与关闭函数。
 */
export async function listenWebGateway(options: WebGatewayOptions): Promise<WebGatewayServer> {
  const initial = readWebConfig(options.readConfig().main?.web);
  const now = options.now ?? Date.now;
  const store = new WebSessionStore({
    ttlMs: initial.sessionTtlMin * 60_000,
    maxHistoryRounds: initial.historyRounds,
    ...(options.maxSessions === undefined ? {} : { maxSessions: options.maxSessions }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const limiter = new SlidingWindowLimiter(initial.requestsPerMinute, 60_000, now);
  const handler = createHandler(options, store, limiter);
  const server = createServer((req, res) => {
    void handler(req, res).catch((error: unknown) => {
      options.logger.error('公开网关请求处理失败：' + (error instanceof Error ? error.message : String(error)));
      if (!res.headersSent) replyJson(res, 500, { ok: false, code: 'internal-error', message: '服务暂时不可用' });
      else res.destroy();
    });
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  server.on('clientError', (_error, socket) => socket.destroy());
  const host = options.host ?? '127.0.0.1';
  const preferred = options.port ?? initial.port;
  const port = await bindFirstFree(server, preferred, host, options.logger);
  options.logger.info(`公开网页宠物网关已监听 http://${host}:${port}/web/`);
  return {
    port,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((accept) => server.close(() => accept()));
    },
  };
}
