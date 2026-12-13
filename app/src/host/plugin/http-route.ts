/**
 * 路由装配：把装配期对象收成 PetRouteDeps，接上领域路由，并把处理函数挂到 webServer。
 *
 * 路由层只认这个 deps 表，不认识 apply 的闭包；素材路径与协议细节归 ../http.ts。
 * 必须始终成立：HTTP 前缀路由与桌面 Helper 管道消费同一个 handlePetRoute（两端行为严格一致）。
 * @module pet-xiaobai/src/host/plugin/http-route
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { LEGACY_ROUTE_SEGMENTS, ROUTE_SEGMENT, ROUTE_SEGMENTS } from '../../shared/constants.ts';
import { readBody, sendFile, sendJson, sendStream, sendText, type RouteResult } from '../http.ts';
import { failureBody } from '../routes/result.ts';
import { createPetRouter } from '../routes/index.ts';
import type { PetRouteDeps } from '../routes/types.ts';
import type { HostContext } from './context.ts';

/** 单次业务请求的处理函数：URL 已解析、方法已归一。 */
export type HttpRouteHandler = (
  url: string,
  method: string,
  body?: string,
  signal?: AbortSignal,
  /** 请求头：只有 IM webhook 入站用得到（见 routes/types 的 `headers`）。 */
  headers?: Readonly<Record<string, string | string[] | undefined>>,
) => Promise<RouteResult>;

/**
 * 从请求路径里找出命中的路由段。
 *
 * 只看路径的第一段是否等于某个生效段（含兼容段）；都不匹配时回落 {@link ROUTE_SEGMENT}——
 * 调用方（HTTP 前缀路由与桌面 Helper 管道）只会在命中前缀时把请求交进来，回落只为保持
 * 切片行为与改名之前一致，不让异常形状的 URL 变成 500。
 *
 * @param pathname - 已解码的请求路径。
 * @returns 命中的路由段。
 */
function routeSegmentOf(pathname: string): string {
  return ROUTE_SEGMENTS.find((segment) => pathname === segment || pathname.startsWith(segment + '/')) ?? ROUTE_SEGMENT;
}

/**
 * 由依赖表构造 HTTP 处理函数。
 * @param deps - 路由层依赖（store、路径、动作函数）。
 * @returns 按前缀分发到领域路由的处理函数。
 */
export function createHttpRoute(deps: PetRouteDeps): { handlePetRoute: HttpRouteHandler } {
  // 配置请求覆盖完整读改写：下一次更新必须读取前一次完成后的配置。
  // GET /config 同样排队，避免写入尚未完成时读到空文件而回退内置默认。
  let configQueue: Promise<void> = Promise.resolve();

  /** 单次业务路由（HTTP 落盘与桌面 Helper 管道共用同一份实现）：输入 rawUrl + method + body 文本，
   *  返回 RouteResult，消费方各自落盘——业务逻辑只有一份，两端天然一致。
   *  signal 可选：调用方断开时中止挂起等待（只有 /playback 的 wait 分支会用到；管道侧不传）。 */
  const handlePetRoute = async (
    rawUrl: string,
    method: string,
    body?: string,
    signal?: AbortSignal,
    headers?: Readonly<Record<string, string | string[] | undefined>>,
  ): Promise<RouteResult> => {
    const url = new URL(rawUrl, 'http://localhost');
    // 生效的路由段有两段（新段 + 改名前的兼容段）：按实际命中的那一段切，不能按固定长度切片。
    const rest = decodeURIComponent(url.pathname.slice(routeSegmentOf(url.pathname).length + 1));
    const run = (): Promise<RouteResult> => dispatchPetRoute(url, rest, method, body, signal, headers);
    // 写配置的三条路径（PUT/POST /config、POST /pet-display、POST /pet-config）都是「读当前配置
    // → 白名单重建整段 pets → 写盘」，并发交错会互相覆盖，必须共用一条串行队列；
    // GET /config 同样排队，避免写入尚未完成时读到空文件而回退内置默认。
    const isConfigQueue = rest === 'config' || ((rest === 'pet-display' || rest === 'pet-config') && method === 'POST');
    if (isConfigQueue) {
      const pending = configQueue.then(run, run);
      configQueue = pending.then(
        () => undefined,
        () => undefined,
      );
      return pending;
    }
    return run();
  };

  // 路由层依赖表：显式传参取代闭包捕获，各领域模块因此可独立演进（见 ./routes/index.ts）
  const dispatchPetRoute = createPetRouter(deps);

  return { handlePetRoute };
}

/**
 * 把前缀路由挂到宿主 webServer，随插件卸载自动摘除。
 *
 * 注册两段：{@link ROUTE_SEGMENT} 与改名前的兼容段（见 shared/constants 的说明）。
 * 两段共用同一个 handler——业务逻辑只有一份，兼容段不会成为第二个实现。
 *
 * @param ctx - 宿主上下文。
 * @param handlePetRoute - 业务处理函数（桌面 Helper 管道复用同一个）。
 */
export function registerHttpRoute(ctx: HostContext, handlePetRoute: HttpRouteHandler): void {
  /** 一段前缀路由的处理体（各段共用）。 */
  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    // 挂起等待（/playback?wait=）期间调用方可能提前断开：据此中止等待，
    // 否则那个等待者要一直留到超时才回收。'close' 在正常应答后也会触发，但那时监听已摘掉。
    const abort = new AbortController();
    const onClose = (): void => abort.abort();
    res.on('close', onClose);
    try {
      // PATCH 也带体（待办的部分更新）；GET / DELETE 不读，避免无谓地等一个不会来的结束事件。
      const readsBody = req.method === 'PUT' || req.method === 'POST' || req.method === 'PATCH';
      const body = readsBody ? await readBody(req) : undefined;
      const result = await handlePetRoute(req.url ?? '/', req.method ?? 'GET', body, abort.signal, req.headers);
      res.off('close', onClose);
      if (result.kind === 'json') sendJson(res, result.status, result.obj, result.headers);
      else if (result.kind === 'text') sendText(res, result.status, result.body);
      else if (result.kind === 'stream') await sendStream(res, result, abort.signal);
      else if (result.kind === 'none') {
        /* 调用方已断开：不再写（写了会抛） */
      } else sendFile(req, res, result.file, result.contentType); // 非 async：流在 open 后自己 pipe，错误内部收口
    } catch (e) {
      res.off('close', onClose);
      // 连接已断（挂起等待被中止后也可能撞上）→ 不再写，避免二次抛错
      if (!res.destroyed && !res.writableEnded) {
        // 请求体超限与客户端中断是用户侧问题，不能报成 500；断连时连响应都写不出去。
        const code = (e as { code?: string }).code;
        if (code === 'body-too-large') sendJson(res, 413, failureBody('payload-too-large', 'request body too large'));
        else if (code !== 'client-aborted') {
          // 未预期异常：真实原因只进日志，响应里只回分类文案（可能含绝对路径，不外泄）
          ctx.logger?.warn?.(`[pet-xiaobai] route failed: ${e instanceof Error ? e.message : String(e)}`);
          sendJson(res, 500, failureBody('internal-error', 'pet-xiaobai: internal error'));
        }
      }
    }
  };

  ctx.effect(
    () => {
      const disposers = ROUTE_SEGMENTS.map((segment) =>
        ctx.webServer.register({ kind: 'prefix', path: segment, handler: handleRequest }),
      );
      return () => {
        for (const dispose of disposers) if (typeof dispose === 'function') dispose();
      };
    },
    `pet-xiaobai: ${ROUTE_SEGMENT} route（含兼容段 ${LEGACY_ROUTE_SEGMENTS.join(' ')}）`,
  );
}
