/**
 * 插件的 HTTP 面（P4）：清单、安装、启用/禁用、卸载。
 *
 * 插件是**配置式工具包**：装进来只是把目录放进 `<数据根>/plugins/<id>/`，启用后它声明的 MCP server
 * 才参与挂载（代码在外部进程里跑）。本模块只做入参校验与转发，业务在 `host/plugin-host/store`。
 *
 * 全部是写操作，独立模式下由 `standalone/request-security` 统一要求能力令牌（与其它写端点同一层）。
 * @module pet-xiaobai/src/host/routes/plugins
 */
import { type RouteResult } from '../http.ts';
import type { PetRouteDeps, RouteInput } from './types.ts';
import { failResult, methodNotAllowed, okResult } from './result.ts';

/** 插件 id 的形状（与 store 的校验同一份口径，这里只挡明显的坏输入）。 */
const PLUGIN_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * 解析一个 JSON 对象体。
 *
 * @param body - 原始请求体。
 * @returns 对象；坏 JSON / 非对象返回 undefined。
 */
function parseObjectBody(body: string | undefined): Record<string, unknown> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body ?? 'null');
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  return parsed as Record<string, unknown>;
}

/**
 * 跑一次会改插件状态的动作：业务异常一律折成业务失败（200 + 失败实体），不吐 500。
 *
 * @param deps - 路由依赖（用到 `mcp.reload`）。
 * @param action - 真正执行的动作。
 * @returns 成功时的应答或失败实体。
 */
async function runPluginAction(deps: PetRouteDeps, action: () => Record<string, unknown>): Promise<RouteResult> {
  let payload: Record<string, unknown>;
  try {
    payload = action();
  } catch (error) {
    return failResult('bad-request', error instanceof Error ? error.message : String(error));
  }
  // 插件动了先对齐运行时（P5 的代码插件：启用的起子进程、禁用的停掉并注销能力），
  // 再重挂 MCP：启用/禁用/卸载改的是「谁贡献 server / 谁占能力」，不对齐等于改了配置没生效。
  // 两步失败都不影响本次动作的结论（包的启用状态已经落盘），只把错误带回去让人看见。
  let runtimeError: string | undefined;
  try {
    await deps.pluginRuntime.refresh();
  } catch (error) {
    runtimeError = error instanceof Error ? error.message : String(error);
  }
  let mcpError: string | undefined;
  try {
    await deps.mcp.reload();
  } catch (error) {
    mcpError = error instanceof Error ? error.message : String(error);
  }
  return okResult({
    ok: true,
    ...payload,
    ...(mcpError === undefined ? {} : { mcpError }),
    ...(runtimeError === undefined ? {} : { runtimeError }),
  });
}

/** 插件领域：未命中返回 undefined，命中返回应答。 */
export async function handlePluginRoutes(deps: PetRouteDeps, input: RouteInput): Promise<RouteResult | undefined> {
  const { body, method, rest } = input;

  // 清单：已装插件 + 是否启用 + 建议权限（不含 env/headers 这类敏感项）。
  if (rest === 'plugins') {
    if (method !== 'GET') return methodNotAllowed();
    const runtime = deps.pluginRuntime.describe();
    return okResult({
      ok: true,
      dir: deps.plugins.dir,
      plugins: deps.plugins.list().map((plugin) => ({
        ...plugin,
        runtime: runtime[plugin.id] ?? { state: 'none', capabilities: [], registered: [], missing: [] },
      })),
    });
  }

  // 安装：body = { sourceDir }（本机目录，里面有 plugin.json）。
  if (rest === 'plugins/install') {
    if (method !== 'POST') return methodNotAllowed();
    const parsed = parseObjectBody(body);
    if (parsed === undefined) return failResult('bad-request', '请求体必须是 JSON 对象');
    const sourceDir = typeof parsed.sourceDir === 'string' ? parsed.sourceDir.trim() : '';
    if (sourceDir === '') return failResult('bad-request', 'sourceDir 必填（本机目录的绝对路径）');
    return await runPluginAction(deps, () => ({ plugin: deps.plugins.install(sourceDir) }));
  }

  // 启用 / 禁用 / 卸载：`plugins/<id>/<action>`。
  if (rest.startsWith('plugins/')) {
    if (method !== 'POST') return methodNotAllowed();
    const parts = rest.split('/');
    if (parts.length !== 3) return failResult('bad-request', '插件路径不合法：' + rest);
    const id = parts[1] ?? '';
    const action = parts[2] ?? '';
    if (!PLUGIN_ID.test(id)) return failResult('bad-request', '插件 id 不合法：' + id);
    if (action === 'enable') return await runPluginAction(deps, () => ({ plugin: deps.plugins.setEnabled(id, true) }));
    if (action === 'disable')
      return await runPluginAction(deps, () => ({ plugin: deps.plugins.setEnabled(id, false) }));
    if (action === 'uninstall') {
      // 先停子进程再挪目录：Windows 上子进程的 cwd 在包目录里，不停就 EPERM（e2e 实测撞过）。
      try {
        await deps.pluginRuntime.stop(id);
      } catch {
        /* 停不下来不影响卸载：refresh 之后会再对齐一次 */
      }
      return await runPluginAction(deps, () => {
        deps.plugins.uninstall(id);
        return {};
      });
    }
    // 重启运行时（P5）：崩溃/改过代码之后由人点一次，不自动重启（避免崩溃循环）。
    if (action === 'restart') {
      if (method !== 'POST') return methodNotAllowed();
      try {
        await deps.pluginRuntime.restart(id);
      } catch (error) {
        return failResult('bad-request', error instanceof Error ? error.message : String(error));
      }
      return okResult({ ok: true, runtime: deps.pluginRuntime.describe()[id] ?? { state: 'none' } });
    }
    return failResult('bad-request', '未知的插件动作：' + action);
  }

  return undefined;
}
