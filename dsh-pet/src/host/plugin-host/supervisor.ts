/**
 * 插件运行时编排：按插件存储的启用状态起停子进程，并把它们的能力注册进宿主注册表。
 *
 * 一件事只做一遍：`refresh()` 是**唯一**入口——安装、启用、禁用、卸载、启动时都调它，
 * 它按「当前启用了谁」对齐运行中的子进程与注册表（多出来的停掉、缺的补上）。
 *
 * 三条硬约定：
 * 1. **只有启用才有进程**：禁用/卸载立刻停子进程并注销能力（下拉里不再出现它的音色）；
 * 2. **失败不重试**：起不来、崩了就是 `failed`，面板上能看到原因；要重试由人点「重启」，
 *    否则一个写坏的插件会变成崩溃循环；
 * 3. **能力不是工具**：这些插件不贡献工具（工具走 MCP），只占语音 / 记忆 / 余额三个注册表。
 *
 * 不碰 MCP（归 agent/mcp-manager），不解析清单（归 ./manifest）。
 * @module pet-xiaobai/src/host/plugin-host/supervisor
 */
import { existsSync } from 'node:fs';

import { registerPluginCapabilities, type CapabilityBinding, type CapabilityRegistrar } from './capabilities.ts';
import { createPluginRuntime, runtimeEntryPath, type PluginRuntime, type RuntimeStatus } from './runtime.ts';
import type { PluginStore } from './store.ts';

/** 一个插件的运行时视图（面板用）。 */
export interface PluginRuntimeView {
  /** `stopped` / `starting` / `ready` / `failed`；没声明 runtime 时是 `none`。 */
  readonly state: RuntimeStatus['state'] | 'none';
  /** 清单声明的能力。 */
  readonly capabilities: readonly string[];
  /** 实际注册进注册表的能力。 */
  readonly registered: readonly string[];
  /** 声明了但插件握手时没提供的能力。 */
  readonly missing: readonly string[];
  /** 失败原因（一句话）。 */
  readonly error?: string;
}

/** 编排依赖。 */
export interface PluginSupervisorOptions {
  /** 插件存储（清单、启用状态与包目录的唯一来源）。 */
  readonly store: Pick<PluginStore, 'list'>;
  /** 三个注册函数（与内置实现同一批注册表）。 */
  readonly registrar: CapabilityRegistrar;
  /** 日志出口。 */
  readonly log?: { warn(message: string): void };
  /** 测试注入：替换运行时工厂与默认超时。 */
  readonly createRuntime?: typeof createPluginRuntime;
}

/** 编排器。 */
export interface PluginSupervisor {
  /**
   * 按当前启用状态对齐运行中的子进程与注册表。
   *
   * 幂等：反复调用只有状态变化才会起停。
   */
  refresh(): Promise<void>;
  /** 重启一个插件（停 → 起 → 重新注册）；没声明 runtime 的插件无事发生。 */
  restart(pluginId: string): Promise<void>;
  /**
   * 立刻停掉一个插件的子进程并注销它的能力（幂等）。
   *
   * 卸载**之前**必须先调它：Windows 上子进程的 cwd 就在包目录里，不先停，
   * 把目录挪进回收站会 EPERM。
   */
  stop(pluginId: string): Promise<void>;
  /** 面板要的运行时视图（按插件 id）。 */
  describe(): Record<string, PluginRuntimeView>;
  /** 停掉所有子进程并注销能力（卸载与测试用）。 */
  dispose(): void;
}

/** 一个已启动（或启动失败）的插件条目。 */
interface Entry {
  readonly runtime: PluginRuntime;
  binding?: CapabilityBinding;
  readonly capabilities: readonly string[];
  started: boolean;
}

/**
 * 造一个插件运行时编排器（构造不启动任何进程）。
 *
 * @param options - 插件存储、注册函数与日志。
 * @returns 编排器。
 */
export function createPluginSupervisor(options: PluginSupervisorOptions): PluginSupervisor {
  const warn = options.log?.warn ?? (() => undefined);
  const makeRuntime = options.createRuntime ?? createPluginRuntime;
  const entries = new Map<string, Entry>();

  /** 停掉一个条目并注销能力（同步版：只 kill，不等退出）。 */
  const stopEntry = (id: string): void => {
    const entry = entries.get(id);
    if (entry === undefined) return;
    entries.delete(id);
    entry.binding?.dispose();
    entry.runtime.dispose();
  };

  /**
   * 停掉并**等子进程真的退出**（最多 3 秒）。
   *
   * Windows 上子进程的 cwd 就在包目录里：不确认它退出，紧接着的「把目录挪进回收站」会 EBUSY。
   */
  const stopEntryAndWait = async (id: string): Promise<void> => {
    const entry = entries.get(id);
    if (entry === undefined) return;
    const pid = entry.runtime.pid();
    stopEntry(id);
    if (pid === undefined) return;
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
      try {
        process.kill(pid, 0);
      } catch {
        return; // 已经不在
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };

  return {
    async refresh(): Promise<void> {
      const plugins = options.store.list();
      const live = new Set<string>();
      for (const plugin of plugins) {
        if (!plugin.enabled || plugin.problem !== undefined || plugin.runtime === undefined) continue;
        live.add(plugin.id);
        const existing = entries.get(plugin.id);
        if (existing !== undefined && existing.runtime.status().state === 'ready') continue;
        if (existing !== undefined) stopEntry(plugin.id);
        const entryPath = runtimeEntryPath(plugin.dir, plugin.runtime.entry);
        if (!existsSync(entryPath)) {
          warn('[pet-xiaobai] 插件 ' + plugin.id + ' 的入口不存在：' + plugin.runtime.entry);
          continue;
        }
        const runtime = makeRuntime({
          pluginDir: plugin.dir,
          pluginId: plugin.id,
          entry: plugin.runtime.entry,
          capabilities: plugin.runtime.capabilities,
          ...(plugin.runtime.timeoutMs === undefined ? {} : { timeoutMs: plugin.runtime.timeoutMs }),
          log: { warn },
        });
        const entry: Entry = { runtime, capabilities: plugin.runtime.capabilities, started: false };
        entries.set(plugin.id, entry);
        await runtime.start();
        const status = runtime.status();
        if (status.state !== 'ready') {
          warn('[pet-xiaobai] 插件 ' + plugin.id + ' 启动失败：' + String(status.error ?? status.state));
          continue;
        }
        try {
          entry.binding = registerPluginCapabilities({
            runtime,
            pluginId: plugin.id,
            capabilities: plugin.runtime.capabilities,
            registrar: options.registrar,
            log: { warn },
          });
        } catch (error) {
          warn(
            '[pet-xiaobai] 插件 ' +
              plugin.id +
              ' 的能力注册失败：' +
              (error instanceof Error ? error.message : String(error)),
          );
          stopEntry(plugin.id);
          continue;
        }
        entry.started = true;
      }
      // 停掉「已经不启用/被卸载」的：它们的音色与记忆实现不该继续出现在下拉里。
      for (const id of [...entries.keys()]) {
        if (!live.has(id)) stopEntry(id);
      }
    },
    async stop(pluginId: string): Promise<void> {
      await stopEntryAndWait(pluginId);
    },
    async restart(pluginId: string): Promise<void> {
      const entry = entries.get(pluginId);
      if (entry === undefined) {
        // 没在跑（失败过或刚启用）：走一次 refresh 就会尝试启动。
        await this.refresh();
        return;
      }
      stopEntry(pluginId);
      await this.refresh();
    },
    describe(): Record<string, PluginRuntimeView> {
      const plugins = options.store.list();
      const out: Record<string, PluginRuntimeView> = {};
      for (const plugin of plugins) {
        if (plugin.runtime === undefined) {
          out[plugin.id] = { state: 'none', capabilities: [], registered: [], missing: [] };
          continue;
        }
        const entry = entries.get(plugin.id);
        const status = entry?.runtime.status();
        const view: PluginRuntimeView = {
          state: status?.state ?? (plugin.enabled ? 'stopped' : 'stopped'),
          capabilities: plugin.runtime.capabilities,
          registered: entry?.binding?.registered ?? [],
          missing: entry?.binding?.missing ?? [],
          ...(status?.error === undefined ? {} : { error: status.error }),
        };
        out[plugin.id] = view;
      }
      return out;
    },
    dispose(): void {
      for (const id of [...entries.keys()]) stopEntry(id);
    },
  };
}
