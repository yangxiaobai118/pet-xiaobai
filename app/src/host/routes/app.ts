/**
 * 应用级开关的 HTTP 面（P3）：`GET|POST /app/autostart` —— 独立模式的开机自启。
 *
 * 这是**会改系统状态**的端点（Windows 注册表 Run 键 / Linux XDG desktop / macOS LaunchAgent），
 * 所以：① 默认关闭，只有 POST `{enabled:true}` 才写；② 读状态只读不写；③ 命令原文回给界面，
 * 让人先看清要拉起什么再决定。桌面 helper 那份自启不归这里管。
 * @module pet-xiaobai/src/host/routes/app
 */
import { type RouteResult } from '../http.ts';
import type { PetRouteDeps, RouteInput } from './types.ts';
import { failResult, methodNotAllowed, okResult } from './result.ts';

/**
 * 解析请求体里的 `enabled`。
 *
 * @param body - 原始请求体。
 * @returns 布尔值；坏 JSON 或类型不对返回 undefined（调用方回 bad-request）。
 */
function parseEnabled(body: string | undefined): boolean | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body ?? 'null');
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  const enabled = (parsed as Record<string, unknown>).enabled;
  return typeof enabled === 'boolean' ? enabled : undefined;
}

/** 应用级开关领域：未命中返回 undefined，命中返回应答。 */
export async function handleAppRoutes(deps: PetRouteDeps, input: RouteInput): Promise<RouteResult | undefined> {
  const { method, rest } = input;

  // 开机自启：GET 读状态，POST 开/关。都回完整状态（含要执行的命令原文）。
  if (rest === 'app/autostart') {
    if (method === 'GET') return okResult({ ok: true, ...deps.autostart.state() });
    if (method !== 'POST') return methodNotAllowed();
    const enabled = parseEnabled(input.body);
    if (enabled === undefined) return failResult('bad-request', '请求体需要 { enabled: true|false }');
    try {
      return okResult({ ok: true, ...(enabled ? deps.autostart.enable() : deps.autostart.disable()) });
    } catch (error) {
      // 写注册表 / 文件失败：如实回一句能照做的说明，不吐 500
      return failResult('internal-error', error instanceof Error ? error.message : String(error));
    }
  }

  return undefined;
}
