/**
 * Agent 内核的 HTTP 面（M3-4 / P2）：run 状态/取消、人工确认、执行历史、MCP 状态与进程内计数。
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
import { join } from 'node:path';

import { type RouteResult } from '../http.ts';
import { readMcpForm, writeMcpForm } from '../agent/mcp-form.ts';
import { prepareMcpServerForProbe, probeMcpServer } from '../agent/mcp-probe.ts';
import { parseHistoryQuery } from '../agent/history.ts';
import type { PetRouteDeps, RouteInput } from './types.ts';
import { failResult, invalidJson, methodNotAllowed, okResult } from './result.ts';

/** Agent 领域：未命中返回 undefined，命中返回应答。 */
export async function handleAgentRoutes(deps: PetRouteDeps, input: RouteInput): Promise<RouteResult | undefined> {
  const { body, method, rest, url } = input;

  // 全部 run 的快照（排障与审计用；不含事件内容）。
  if (rest === 'agent/runs') {
    if (method !== 'GET') return methodNotAllowed();
    return okResult({ ok: true, runs: deps.runs.list() });
  }

  // 进程内计数（P1 控制面板）：说了几句 / 播了几次动画 / 各档工作状态各几次。
  // 纯内存、重启清零，`since` 是计数起点；面板据此判断这份数字的时间范围。
  if (rest === 'agent/stats') {
    if (method !== 'GET') return methodNotAllowed();
    return okResult({ ok: true, ...deps.stats.snapshot() });
  }

  // 执行历史（P2 控制面板）：工具与审批的摘要，按 `after` 游标增量读；不含参数正文。
  if (rest === 'agent/history') {
    if (method !== 'GET') return methodNotAllowed();
    const parsed = parseHistoryQuery(url.searchParams.get('after'), url.searchParams.get('limit'));
    if (parsed.kind === 'error') return failResult('bad-request', parsed.error);
    return okResult({ ok: true, ...deps.history.snapshot({ after: parsed.after, limit: parsed.limit }) });
  }

  // MCP 只读状态（P2 控制面板）：每台 server 的连通状态 + 已注册的 `mcp:*` 工具。
  if (rest === 'agent/mcp') {
    if (method !== 'GET') return methodNotAllowed();
    return okResult({ ok: true, ...deps.mcp.snapshot() });
  }

  // 面板「服务清单」表单（7.4.2 A）：GET 是脱敏视图（env / headers 只回键名），PUT 是整份替换 +
  // 自动重挂。校验口径与加载期一致（parseMcpConfig）+ 命令白名单；不合规**整份拒绝**并逐行给原因。
  if (rest === 'agent/mcp/servers') {
    const file = join(deps.userRoot, 'mcp.json');
    if (method === 'GET') return okResult({ ok: true, file, ...readMcpForm(file) });
    if (method !== 'PUT') return methodNotAllowed();
    let parsed: unknown;
    try {
      parsed = JSON.parse(body ?? 'null');
    } catch {
      return invalidJson('请求体必须是 JSON');
    }
    const overwrite =
      parsed !== null &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      (parsed as { overwrite?: unknown }).overwrite === true;
    const written = writeMcpForm(file, parsed, deps.plugins.allowedRunners(), { overwrite });
    if (!written.ok) {
      return failResult('bad-request', written.message, {
        issues: written.issues,
        ...(written.needOverwrite === true ? { needOverwrite: true } : {}),
      });
    }
    // 写完立刻按新清单重挂：面板拿回的就是重连之后的真实状态（与 GET /agent/mcp 同一份快照）。
    try {
      return okResult({ ok: true, ...(await deps.mcp.reload()) });
    } catch (error) {
      return failResult('internal-error', error instanceof Error ? error.message : String(error));
    }
  }

  // 「测试连接」（面板服务清单）：按当前草稿握一次手、列一次工具，**不写文件、不注册工具**。
  // 校验口径与保存一致（parseMcpConfig + 命令白名单）；同名条目没带的 env / headers 沿用文件里的。
  if (rest === 'agent/mcp/test') {
    if (method !== 'POST') return methodNotAllowed();
    let parsed: unknown;
    try {
      parsed = JSON.parse(body ?? 'null');
    } catch {
      return invalidJson('请求体必须是 JSON');
    }
    const entry =
      parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as { server?: unknown }).server
        : undefined;
    const prepared = prepareMcpServerForProbe(join(deps.userRoot, 'mcp.json'), entry, deps.plugins.allowedRunners());
    if (!prepared.ok) return failResult('bad-request', prepared.message);
    const probe = deps.mcpProbe ?? probeMcpServer;
    return okResult(await probe(prepared.server));
  }

  // MCP 重挂（P2 控制面板）：先收旧传输与旧工具，再按当前 mcp.json 重连；
  // 回执与 GET 同一份快照，面板拿到就能直接重画。
  if (rest === 'agent/mcp/reload') {
    if (method !== 'POST') return methodNotAllowed();
    try {
      return okResult({ ok: true, ...(await deps.mcp.reload()) });
    } catch (e) {
      return failResult('internal-error', e instanceof Error ? e.message : String(e));
    }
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

/** 来源校验与 `/chat` 共用一份（见 ./origin.ts）：这里重导出，方便本模块的测试就近引用。 */
export { parseOrigin } from './origin.ts';
