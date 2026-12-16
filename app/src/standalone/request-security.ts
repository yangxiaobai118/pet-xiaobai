/**
 * 本机 HTTP 的访问边界：回环 Host 校验、CSRF 校验与进程能力令牌。
 *
 * 负责判定请求能否进入路由，并清掉上游写出的宽 CORS 头；不处理业务语义。
 * 必须始终成立：只接受当前回环地址；令牌只出现在启动清单、请求头与 HttpOnly cookie，
 * 绝不进日志或响应体。设置页首次带令牌访问后换一枚会话 cookie，刷新时地址栏里已没有令牌。
 * @module pet-xiaobai/src/standalone/request-security
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { ROUTE_SEGMENTS } from '../shared/constants.ts';

/** 请求安全门面。 */
export interface RequestSecurity {
  /** 进程能力令牌，只写入本机启动清单，绝不进 HTTP 响应或日志。 */
  readonly token: string;
  /** 生成带令牌的设置页地址。 */
  authenticatedUrl(baseUrl: string): string;
  /** 判定请求是否放行；拒绝时已经写好响应。 */
  authorize(req: IncomingMessage, res: ServerResponse, allowFileOrigin?: boolean): boolean;
}

/** 回一个结构化错误并返回 false，便于调用方直接 return。 */
export function rejectRequest(res: ServerResponse, status: number, error: string): false {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify({ error }));
  return false;
}

/**
 * 路径落在某个生效的插件路由段下时，返回去掉该段后的剩余部分；否则 undefined。
 *
 * 用常量判而不是正则：路由段改过名，正则里的 `pet-xiaobai-<n>` 会悄悄失效（新段不再免令牌），
 * 而这种失效只会表现为「设置页与桌宠都拿到 401」，很难一眼看出是鉴权把路由漏了。
 *
 * @param path - 已解码的请求路径。
 * @returns 剩余路径（可能是空串）；不在插件路由下时 undefined。
 */
function restUnderRoute(path: string): string | undefined {
  for (const segment of ROUTE_SEGMENTS) {
    if (path === segment) return '';
    if (path.startsWith(segment + '/')) return path.slice(segment.length + 1);
  }
  return undefined;
}

/** 无需令牌的只读路径；写操作与敏感路径必须带令牌。 */
function publicRead(req: IncomingMessage): boolean {
  // 插件在分发前会解码路径，鉴权必须用同一种拼写判断。
  const path = decodeURIComponent(new URL(req.url ?? '/', 'http://127.0.0.1').pathname);
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  if (['/standalone-ai/settings', '/shutdown'].includes(path)) return false;
  const routeRest = restUnderRoute(path);
  // 对话、碎碎念与助理出站都涉及模型调用或对话正文：插件路由里只有这几类读路径要令牌。
  // 助理出站队列里是**回给别人的话**（可能来自文件工具），不该让本机任意进程白读。
  if (routeRest !== undefined && /^(?:whisper|chat|assistant)(?:\/|$)/.test(routeRest)) return false;
  return (
    [
      '/',
      '/health',
      '/standalone-ai/',
      '/standalone-ai/settings.js',
      '/standalone-ai/settings.css',
      '/standalone-ai/scheme.js',
      '/standalone-ai/chat-panel.js',
      '/standalone-ai/icon.png',
      '/pet/',
      '/pet/pet.js',
      '/pet/pet.css',
    ].includes(path) || routeRest !== undefined
  );
}

/**
 * IM webhook 入站路径：`assistant/webhook/<通道 id>`。
 *
 * 这条路径的凭证在**通道自己手里**（飞书的 Verification Token、通用 webhook 的 Bearer），
 * 不在进程令牌里——IM 不可能带着我们的令牌来敲门。所以它对进程令牌豁免，由路由把报文交给
 * 通道验自己的凭证；通道没配齐时路径直接 404/400，不会有任何东西可探。
 * 只要进程令牌的其它端点一律不变。
 */
const CHANNEL_WEBHOOK_PATH = /^assistant\/webhook\/[A-Za-z0-9_-]{1,64}$/;

/**
 * 这个请求是不是一次 IM webhook 入站。
 *
 * 只认 `POST`：同一路径的其它方法没有理由豁免任何一道闸。
 *
 * @param req - 原始请求。
 * @returns 是 IM webhook 入站则为真。
 */
function isChannelWebhookRequest(req: IncomingMessage): boolean {
  if (req.method !== 'POST') return false;
  try {
    const pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://127.0.0.1').pathname);
    const rest = restUnderRoute(pathname);
    return rest !== undefined && CHANNEL_WEBHOOK_PATH.test(rest);
  } catch {
    return false;
  }
}

/** 设置页凭据 cookie：首次带令牌访问后下发，刷新时替代已从地址栏清掉的令牌。 */
const TOKEN_COOKIE = 'dsh_pet_token';

/** 令牌的固定形状：32 字节 base64url。形状校验先跑，定时安全比较才有等长前提。 */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** 从 Cookie 头里取出本服务的凭据；没有则返回空串。 */
function readTokenCookie(req: IncomingMessage): string {
  const raw = req.headers.cookie;
  if (typeof raw !== 'string') return '';
  for (const part of raw.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== TOKEN_COOKIE) continue;
    return part.slice(separator + 1).trim();
  }
  return '';
}

/** 创建请求安全门面。 */
export function createRequestSecurity(): RequestSecurity {
  const token = randomBytes(32).toString('base64url');
  return {
    token,
    authenticatedUrl(baseUrl) {
      const base = new URL(baseUrl);
      if (
        base.protocol !== 'http:' ||
        !['127.0.0.1', 'localhost'].includes(base.hostname) ||
        base.username ||
        base.password
      ) {
        throw new Error('设置地址必须是本机 HTTP 地址');
      }
      return `${base.origin}/standalone-ai/#token=${token}`;
    },
    authorize(req, res, allowFileOrigin = false) {
      const host = req.headers.host;
      const port = req.socket.localPort;
      // IM webhook 的 Host 是隧道域名（ngrok/cloudflared 会原样保留公开 Host），过不了本机地址校验；
      // 这条路径的凭证在通道自己手里（见 CHANNEL_WEBHOOK_PATH），所以只对它放行 Host 校验。
      // 其余端点（含所有读与所有写）保持原样——DNS rebinding 那类攻击打不到任何需要进程令牌的地方。
      const channelWebhook = isChannelWebhookRequest(req);
      if (!channelWebhook && (!port || (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`))) {
        return rejectRequest(res, 403, '仅允许当前本机地址');
      }
      // 文件页渲染器也要带令牌：沙箱网页同样会发来 null 来源。
      // 同一渲染器加载媒体时可能完全不带 Origin，只有这种情况才放行。
      // 字体这类强制 CORS 的子资源，Chromium 从 file:// 页面发出的是 `file://` 本身——
      // 既不是 null 也不是省略，漏掉它会让打包应用的字体一律 403。
      const fileOrigin =
        allowFileOrigin &&
        (req.headers.origin === 'null' || req.headers.origin === undefined || req.headers.origin === 'file://');
      if (
        !fileOrigin &&
        ((req.headers.origin !== undefined && req.headers.origin !== `http://${host}`) ||
          req.headers['sec-fetch-site'] === 'cross-site')
      ) {
        return rejectRequest(res, 403, '不允许跨站请求');
      }
      try {
        if (publicRead(req) && !fileOrigin) return true;
      } catch {
        return rejectRequest(res, 400, '请求地址无效');
      }
      // IM webhook 自带凭证：放行到路由，由通道验它自己的 token（见 CHANNEL_WEBHOOK_PATH）。
      if (channelWebhook) return true;
      // 页内请求走请求头；刷新后地址栏令牌已被清掉，改用首次访问换来的 HttpOnly cookie。
      const header = req.headers['x-pet-xiaobai-token'];
      const fromHeader = typeof header === 'string' && TOKEN_SHAPE.test(header);
      const supplied = fromHeader ? header : readTokenCookie(req);
      // 先按固定形状校验，再走定时安全比较，避免长度与内容泄漏。
      if (!TOKEN_SHAPE.test(supplied) || !timingSafeEqual(Buffer.from(supplied), Buffer.from(token))) {
        return rejectRequest(res, 403, '请从桌宠菜单重新打开设置');
      }
      if (fromHeader && readTokenCookie(req) !== token) {
        // 会话级 cookie：不设 Max-Age，关掉浏览器即失效，同一进程内刷新继续可用。
        // Path 取根：对话面板要调 /pet-xiaobai-<n>/chat 这类插件路由，限定在 /standalone-ai/ 会让它拿不到凭据。
        res.setHeader('set-cookie', `${TOKEN_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/`);
      }
      return true;
    },
  };
}

/** 清掉上游写出的宽 CORS 头，并补上安全响应头。 */
export function secureResponse(res: ServerResponse, pathname?: string): void {
  const writeHead = res.writeHead.bind(res);
  const isPublicOp = pathname === '/' || pathname === '/health';
  res.writeHead = ((status: number, ...args: unknown[]) => {
    const filtered = isPublicOp
      ? args
      : args.map((value) => {
          if (Array.isArray(value)) {
            return value.reduce<string[]>((result, item, index) => {
              if (index % 2 === 0 && !String(item).toLowerCase().startsWith('access-control-')) {
                return [...result, String(item), String(value[index + 1])];
              }
              return result;
            }, []);
          }
          if (value !== null && typeof value === 'object') {
            return Object.fromEntries(
              Object.entries(value).filter(([name]) => !name.toLowerCase().startsWith('access-control-')),
            );
          }
          return value;
        });
    if (!isPublicOp) {
      for (const name of res.getHeaderNames()) {
        if (name.toLowerCase().startsWith('access-control-')) res.removeHeader(name);
      }
    }
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('cache-control', 'no-store');
    return Reflect.apply(writeHead, res, [status, ...filtered]);
  }) as typeof res.writeHead;
}
