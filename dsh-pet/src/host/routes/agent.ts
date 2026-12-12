/**
 * Agent 内核的 HTTP 面（M3-4）：run 状态/取消与人工确认。
 *
 * 这是方案 6.5 的 `getRunStatus` / `cancelRun` 与 6.4 的 `ApprovalGate` 在网络上的落位——
 * 浏览器侧与独立模式的设置页都不能直接摸进程内存，只能走这里。
 *
 * 刻意不做的事：
 * - **不在这里发起生成**（`sendMessage` 的事件流需要生成侧接受 AbortSignal，属 M4 的 provider 流改造，
 *   现在硬接只会造出一个「取消停不掉模型」的假接口）；
 * - 不做鉴权：本机回环 + 能力令牌由 `standalone/request-security.ts` 统一把关（与其它路由同一层）。
 *
 * 协议口径与全仓一致：方法错给真实状态码，业务失败 200 + 失败实体。
 * @module pet-xiaobai/src/host/routes/agent
 */
import { isOrigin } from '../agent/contracts.ts';
import { type RouteResult } from '../http.ts';
import type { PetRouteDeps, RouteInput } from './types.ts';
import { failResult, methodNotAllowed, okResult } from './result.ts';

/** Agent 领域：未命中返回 undefined，命中返回应答。 */
export async function handleAgentRoutes(deps: PetRouteDeps, input: RouteInput): Promise<RouteResult | undefined> {
  const { body, method, rest } = input;

  // 全部 run 的快照（排障与审计用；不含事件内容）。
  if (rest === 'agent/runs') {
    if (method !== 'GET') return methodNotAllowed();
    return okResult({ ok: true, runs: deps.runs.list() });
  }

  // 单轮 run 的状态：6.5 的 getRunStatus。
  if (rest.startsWith('agent/run/')) {
    const parts = rest.slice('agent/run/'.length).split('/');
    const runId = parts[0] ?? '';
    if (parts.length === 1) {
      if (method !== 'GET') return methodNotAllowed();
      const run = deps.runs.get(runId);
      if (run === undefined) return failResult('unknown-run', '没有这个 run：' + runId);
      return okResult({ ok: true, run });
    }
    // 取消：6.5 的 cancelRun。幂等——已结束的 run 回 cancelled:false。
    if (parts.length === 2 && parts[1] === 'cancel') {
      if (method !== 'POST') return methodNotAllowed();
      if (deps.runs.get(runId) === undefined) return failResult('unknown-run', '没有这个 run：' + runId);
      return okResult({ ok: true, cancelled: deps.runs.cancel(runId) });
    }
    return failResult('bad-request', '未知的 run 路径：' + rest);
  }

  // 待确认队列：界面据此渲染审批卡片。
  if (rest === 'agent/approvals') {
    if (method !== 'GET') return methodNotAllowed();
    return okResult({ ok: true, approvals: deps.approvals.list() });
  }

  // 回应一条审批：6.7 的 approval:respond（只接受 approved / denied）。
  if (rest.startsWith('agent/approvals/')) {
    if (method !== 'POST') return methodNotAllowed();
    const id = rest.slice('agent/approvals/'.length);
    if (id === '' || id.includes('/')) return failResult('bad-request', '审批 id 不合法');
    let parsed: unknown;
    try {
      parsed = JSON.parse(body ?? 'null');
    } catch {
      return failResult('bad-request', '请求体必须是 JSON');
    }
    const verdict = (parsed as { verdict?: unknown } | null)?.verdict;
    if (verdict !== 'approved' && verdict !== 'denied') {
      return failResult('bad-request', 'verdict 只接受 approved 或 denied');
    }
    const resolved = deps.approvals.respond(id, verdict);
    // 没命中通常是「已经超时/已被别的端回应」——不是错误，如实告诉调用方即可。
    return okResult({ ok: true, resolved });
  }

  return undefined;
}

/**
 * 校验一个上报的来源（`POST /chat` 之类入口用）。
 *
 * @param value - 请求体里的 `origin`。
 * @returns 合法来源；缺省时按键盘输入处理（与历史行为一致），非法值返回 undefined。
 */
export function parseOrigin(value: unknown): ReturnType<typeof normalizeOrigin> {
  return normalizeOrigin(value);
}

/** 合法来源原样返回；缺省给 `user-typed`；非法返回 undefined（调用方回 bad-request）。 */
function normalizeOrigin(value: unknown): import('../agent/contracts.ts').Origin | undefined {
  if (value === undefined) return 'user-typed';
  return isOrigin(value) ? value : undefined;
}
