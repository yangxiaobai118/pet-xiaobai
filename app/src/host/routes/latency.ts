/**
 * 模型首字延迟读数：`GET /llm-latency`（只读，宿主自己写）。
 *
 * 为什么单开端点：这是 M2 的**验收指标**（「流式首字 < 1.5s」），不是页面的轮询数据——
 * 塞进 `/state` 会让每个 1s 轮询都带一份延迟统计，而且门禁脚本要一条命令就能读到数。
 * 与 `/fps` 同一个套路：宿主聚合、只留内存、按维度分栏。
 *
 * 写入方是生成侧（`generateChat` / `generateWhisper` 拿到第一个正文块时回调），这里只读。
 * 失败一律 HTTP 200 + 失败实体；方法错由协议构造器给真实状态码。
 * @module pet-xiaobai/src/host/routes/latency
 */
import { type RouteResult } from '../http.ts';
import type { PetRouteDeps, RouteInput } from './types.ts';
import { methodNotAllowed, okResult } from './result.ts';

/** 首字延迟领域：未命中返回 undefined，命中返回应答。 */
export async function handleLatencyRoutes(deps: PetRouteDeps, input: RouteInput): Promise<RouteResult | undefined> {
  const { method, rest } = input;
  // 写成与字面量的相等判断：check-openapi 按这种写法收集宿主实现的路由
  const isLatency = rest === 'llm-latency';
  if (!isLatency) return undefined;
  if (method !== 'GET') return methodNotAllowed();
  return okResult({ ok: true, ...deps.llmLatency.snapshot() });
}
