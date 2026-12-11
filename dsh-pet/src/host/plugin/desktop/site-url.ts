/**
 * 桌面 Helper 的站点入口：优先旧版连接服务，缺失时向新宿主收集入口事件。
 *
 * 只决定「交给浏览器的入口地址」，不认证、不记日志；完整入口里的令牌只经环境变量
 * 传入 Helper 内存，禁止落盘。两条来源互斥：`connection.authenticatedUrl` 存在即用
 * 旧路径，否则同步 emit `webserver/entry-url`。
 * @module pet-xiaobai/src/host/plugin/desktop/site-url
 */

/** 宿主的入口收集事件名；新版 WebServer 以自身为 subject 同步分发。 */
const ENTRY_URL_EVENT = 'webserver/entry-url';

/**
 * 本模块实际用到的宿主能力。
 *
 * 三项都可缺：`connection` 只在旧版宿主里有，`webServer` 与 `emit` 在部分宿主/测试
 * 夹具里也不在场。因此这里不收 HostContext，而是按「要什么声明什么」收窄，
 * 调用方传完整 HostApi 也照样成立。
 */
export interface SiteUrlContext {
  /** 旧版连接服务：存在即走它，直接返回已鉴权入口。 */
  connection?: { authenticatedUrl?(baseUrl: string): string };
  /** 新版入口事件的 subject（原样透传，不作判定）。 */
  webServer?: unknown;
  /** 同步分发入口事件；缺失时无从收集，原样返回 origin。 */
  emit?(target: unknown, event: string, origin: string, entries: { url: string; open: boolean }[]): void;
}

/**
 * 取得宿主提供的完整入口。
 *
 * @param ctx - 宿主上下文；`connection` 与 `webServer` 都可能缺，取用一律走可选链。
 * @param origin - 服务器基地址（协议 + authority），同时用作收集主题与兜底返回值。
 * @returns 已鉴权的完整入口；没有入口提供者时原样返回 `origin`。
 */
export function resolveDesktopSiteUrl(ctx: SiteUrlContext, origin: string): string {
  if (typeof ctx.connection?.authenticatedUrl === 'function') {
    return ctx.connection.authenticatedUrl(origin);
  }
  const entries: { url: string; open: boolean }[] = [];
  ctx.emit?.(ctx.webServer, ENTRY_URL_EVENT, origin, entries);
  return entries.find((entry) => entry.open)?.url ?? origin;
}
