/**
 * 插件包的本机存储：`<数据根>/plugins/<id>/` 的安装、启用/禁用、卸载，以及「已启用包的 MCP server 定义」。
 *
 * 三条硬约定：
 * 1. **装进来先禁用**：安装只是把目录放进 plugins/，要显式启用才参与 MCP 挂载（少一次意外启动）；
 * 2. **卸载可恢复**：移到 `<数据根>/plugins-trash/<id>-<时间>`，不是 `rm`；
 * 3. **命令受白名单约束**：`command` 要么是允许的 runner 名，要么是指向**包目录内**的可执行文件——
 *    配置式工具包不执行宿主内 JS，但也不能让它随便拉起系统里的任意程序。
 *
 * 不负责：解析清单（归 ./manifest）、挂 MCP（归 agent/mcp-manager）、界面。
 * @module pet-xiaobai/src/host/plugin-host/store
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

import { runnerAllowed, type McpServerConfig } from '../agent/mcp-config.ts';
import {
  parsePluginManifest,
  serverNameOf,
  type ManifestRuntime,
  type ManifestServer,
  type ManifestToolPermission,
  type PluginManifest,
} from './manifest.ts';

/** 启用标记文件名：存在即启用（与本地数据目录的开关同一套做法）。 */
const ENABLED_MARKER = '.enabled';

/** 插件在界面上看到的形状（env / headers 等敏感项不回显）。 */
export interface InstalledPlugin {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly publisher?: string;
  readonly requires?: string;
  readonly note?: string;
  /** 现在是否启用。 */
  readonly enabled: boolean;
  /** 包目录（排障用）。 */
  readonly dir: string;
  /** 包声明的 server（只给展示用的字段）。 */
  readonly servers: readonly { readonly name: string; readonly type: string; readonly target: string }[];
  /** 包建议的默认权限。 */
  readonly tools: readonly ManifestToolPermission[];
  /** 有这一项才是代码插件（P5）：在子进程里跑、占能力而不是占工具。 */
  readonly runtime?: ManifestRuntime;
  /** 读不懂或不能加载的原因（有值时这个包不会被挂载）。 */
  readonly problem?: string;
}

/** 存储依赖。 */
export interface PluginStoreOptions {
  /** 用户数据根（`plugins/` 与 `plugins-trash/` 都在它下面）。 */
  readonly root: string;
  /** 允许拉起的命令名（小写，含扩展名与否都行）；由配置 `main.mcp.allowedRunners` 提供。 */
  readonly allowedRunners: () => readonly string[];
  /** 告警出口。 */
  readonly log?: { warn(message: string): void };
}

/** 插件存储。 */
export interface PluginStore {
  /** 插件目录（`<数据根>/plugins`）。 */
  readonly dir: string;
  /** 已安装清单（按 id 升序）。 */
  list(): InstalledPlugin[];
  /** 启用中的插件贡献的 MCP server 定义（名已加 `<插件id>-` 前缀，相对命令已解析到包内绝对路径）。 */
  enabledServers(): McpServerConfig[];
  /** 安装一个目录（里面有 plugin.json）；已安装过则抛错。 */
  install(sourceDir: string): InstalledPlugin;
  /** 卸载：移到回收目录（可恢复）。 */
  uninstall(id: string): void;
  /** 启用 / 禁用（幂等）。 */
  setEnabled(id: string, enabled: boolean): InstalledPlugin;
  /** 当前生效的命令白名单（`main.mcp.allowedRunners`；与面板写 `mcp.json` 时同一份）。 */
  allowedRunners(): readonly string[];
}

/** 判断目标路径是否在某个目录之内（含等于）。 */
function inside(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel));
}

/** 校验 id，顺带挡住路径穿越。 */
function assertId(id: string): void {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) throw new Error('插件 id 不合法：' + id);
}

/**
 * 造一个插件存储。
 *
 * @param options - 数据根、runner 白名单与日志。
 * @returns 安装 / 启用 / 卸载 / 汇总四个动作。
 */
export function createPluginStore(options: PluginStoreOptions): PluginStore {
  const dir = join(options.root, 'plugins');
  const trash = join(options.root, 'plugins-trash');
  const warn = options.log?.warn ?? (() => undefined);

  /** 该包目录下的 plugin.json 读出来（读不到 / 坏 JSON → 带 problem 的空清单）。 */
  const readManifest = (pluginDir: string): { manifest?: PluginManifest; problem?: string } => {
    const file = join(pluginDir, 'plugin.json');
    if (!existsSync(file)) return { problem: '缺少 plugin.json' };
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      return { problem: 'plugin.json 不是合法 JSON：' + (error instanceof Error ? error.message : String(error)) };
    }
    const parsed = parsePluginManifest(raw);
    return parsed.ok ? { manifest: parsed.manifest } : { problem: parsed.message };
  };

  /** 命令是否被允许：裸命令名走白名单；路径形式必须在包目录内且存在。 */
  const commandAllowed = (pluginDir: string, command: string): string | undefined => {
    const looksLikePath = command.includes('/') || command.includes('\\') || isAbsolute(command);
    if (!looksLikePath) {
      return runnerAllowed(command, options.allowedRunners())
        ? undefined
        : 'command 不在允许的 runner 名单里：' + command;
    }
    const target = isAbsolute(command) ? command : join(pluginDir, command);
    if (!inside(pluginDir, target)) return 'command 指向了包目录之外：' + command;
    if (!existsSync(target)) return 'command 指向的文件不存在：' + command;
    return undefined;
  };

  /** 把一个 stdio server 的 command / 首个脚本参数解析成可执行形态。 */
  const resolveStdio = (
    pluginDir: string,
    server: Extract<ManifestServer, { type: 'stdio' }>,
  ): { config: McpServerConfig } | { problem: string } => {
    const notAllowed = commandAllowed(pluginDir, server.command);
    if (notAllowed !== undefined) return { problem: notAllowed };
    const command = isAbsolute(server.command) ? server.command : server.command;
    // 首个参数若是包内相对脚本（node server.js 的常见写法），解析成绝对路径，避免 cwd 不确定。
    const args = (server.args ?? []).map((arg, index) => {
      if (index !== 0 || arg.startsWith('-')) return arg;
      const insideTarget = join(pluginDir, arg);
      return inside(pluginDir, insideTarget) && existsSync(insideTarget) ? insideTarget : arg;
    });
    return {
      config: {
        name: server.name,
        type: 'stdio',
        command,
        ...(args.length === 0 ? {} : { args }),
        ...(server.env === undefined ? {} : { env: server.env }),
      },
    };
  };

  /** 读一个已装目录。 */
  const describe = (pluginDir: string): InstalledPlugin => {
    const id = pluginDir.slice(dir.length + 1);
    const enabled = existsSync(join(pluginDir, ENABLED_MARKER));
    const { manifest, problem } = readManifest(pluginDir);
    if (manifest === undefined) {
      return {
        id,
        name: id,
        version: '0.0.0',
        description: '',
        enabled,
        dir: pluginDir,
        servers: [],
        tools: [],
        problem: problem ?? '清单不可用',
      };
    }
    const servers = manifest.servers.map((server) => ({
      name: server.name,
      type: server.type,
      target: server.type === 'stdio' ? server.command : server.url,
    }));
    // 命令不合规就整个包不挂（状态里给具体原因），而不是挂一半
    const badServer = manifest.servers.find((server) => {
      if (server.type !== 'stdio') return false;
      return commandAllowed(pluginDir, server.command) !== undefined;
    });
    const badReason =
      badServer !== undefined && badServer.type === 'stdio' ? commandAllowed(pluginDir, badServer.command) : undefined;
    return {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      description: manifest.description,
      ...(manifest.publisher === undefined ? {} : { publisher: manifest.publisher }),
      ...(manifest.requires === undefined ? {} : { requires: manifest.requires }),
      ...(manifest.note === undefined ? {} : { note: manifest.note }),
      enabled,
      dir: pluginDir,
      servers,
      tools: manifest.tools,
      ...(manifest.runtime === undefined ? {} : { runtime: manifest.runtime }),
      ...(badServer === undefined || badReason === undefined
        ? {}
        : {
            problem: '命令未通过白名单校验：' + serverNameOf(manifest.id, badServer.name) + '（' + badReason + '）',
          }),
    };
  };

  /** 列出已装目录（只认有 plugin.json 或 .enabled 的目录）。 */
  const pluginDirs = (): string[] => {
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(dir, entry.name))
      .sort();
  };

  return {
    dir,
    list(): InstalledPlugin[] {
      return pluginDirs()
        .map(describe)
        .sort((a, b) => a.id.localeCompare(b.id));
    },
    allowedRunners(): readonly string[] {
      return options.allowedRunners();
    },
    enabledServers(): McpServerConfig[] {
      const out: McpServerConfig[] = [];
      // 注意：这里要的是「已启用且清单可用且命令合规」的包；不合规的包在 list() 里带 problem，直接跳过。
      for (const plugin of this.list()) {
        if (!plugin.enabled || plugin.problem !== undefined) continue;
        const { manifest } = readManifest(plugin.dir);
        if (manifest === undefined) continue;
        for (const server of manifest.servers) {
          const name = serverNameOf(manifest.id, server.name);
          if (server.type === 'http') {
            out.push({
              name,
              type: 'http',
              url: server.url,
              ...(server.headers === undefined ? {} : { headers: server.headers }),
            });
            continue;
          }
          const resolved = resolveStdio(plugin.dir, server);
          if ('problem' in resolved) {
            warn('[pet-xiaobai] 插件 ' + manifest.id + ' 的 server 未挂载：' + resolved.problem);
            continue;
          }
          out.push({ ...resolved.config, name });
        }
      }
      return out;
    },
    install(sourceDir: string): InstalledPlugin {
      const source = resolve(sourceDir);
      if (!existsSync(source) || !statSync(source).isDirectory()) throw new Error('不是目录：' + source);
      if (inside(dir, source)) throw new Error('不能从插件目录里再装一次');
      const { manifest, problem } = readManifest(source);
      if (manifest === undefined) throw new Error('清单不可用：' + (problem ?? '未知原因'));
      assertId(manifest.id);
      const target = join(dir, manifest.id);
      if (existsSync(target)) throw new Error('已经装过同 id 的插件：' + manifest.id + '（先卸载再装）');
      mkdirSync(dir, { recursive: true });
      cpSync(source, target, { recursive: true });
      // 装进来先禁用：要显式启用才参与挂载。
      return describe(target);
    },
    uninstall(id: string): void {
      assertId(id);
      const target = join(dir, id);
      if (!existsSync(target)) throw new Error('没有这个插件：' + id);
      mkdirSync(trash, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      renameSync(target, join(trash, id + '-' + stamp));
    },
    setEnabled(id: string, enabled: boolean): InstalledPlugin {
      assertId(id);
      const target = join(dir, id);
      if (!existsSync(target)) throw new Error('没有这个插件：' + id);
      const marker = join(target, ENABLED_MARKER);
      if (enabled) {
        mkdirSync(target, { recursive: true });
        // 标记里写启用时刻：存在即启用，内容只用于排障。
        writeFileSync(marker, new Date().toISOString(), 'utf8');
      } else {
        rmSync(marker, { force: true });
      }
      return describe(target);
    },
  };
}
