/**
 * 插件清单（`plugin.json`）的解析与校验：**配置式工具包**的唯一事实来源。
 *
 * 定案见 `docs/audit/PANEL-IA.md` 的 P4：插件不执行宿主内 JS，只声明「要拉起哪些 MCP server」——
 * 代码在外部进程里跑（MCP stdio/http），宿主只负责校验清单、合并 server 定义与默认权限。
 * 本模块只解析与校验，不读盘、不复制、不判断权限够不够（那些在 ./store 与 mcp 管理器里）。
 * @module pet-xiaobai/src/host/plugin-host/manifest
 */
import { TOOL_REF_PATTERN, type RiskLevel } from '../agent/contracts.ts';
import { RUNTIME_CAPABILITIES, isRuntimeCapability, type RuntimeCapability } from './runtime-protocol.ts';

/** 清单允许的 id / server 名字符集。 */
const PLUGIN_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SERVER_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;
/** 版本：只认 `x.y.z`（不引入完整 semver 比较，`requires` 只做展示）。 */
const VERSION = /^\d+\.\d+\.\d+$/;

/** 清单里的一个 MCP server 声明。 */
export type ManifestServer =
  | {
      readonly name: string;
      readonly type: 'stdio';
      readonly command: string;
      readonly args?: readonly string[];
      readonly env?: Readonly<Record<string, string>>;
    }
  | {
      readonly name: string;
      readonly type: 'http';
      readonly url: string;
      readonly headers?: Readonly<Record<string, string>>;
    };

/** 清单里建议的默认权限（装上不一定自动生效，由界面「应用推荐权限」写进配置）。 */
export interface ManifestToolPermission {
  /** 工具引用（`mcp:<插件id>-<server>:<tool>`）。 */
  readonly ref: string;
  /** 建议风险等级 0–3。 */
  readonly risk?: RiskLevel;
  /** 建议免审（只对 L0/L1 有意义）。 */
  readonly allow?: boolean;
}

/** 清单里的运行时声明（P5）：插件自己的入口 + 要占哪几种宿主能力。 */
export interface ManifestRuntime {
  /** 入口文件（相对包目录，只能 `.js` / `.cjs` / `.mjs`）。 */
  readonly entry: string;
  /** 声明的能力（决定宿主把哪些方法放给它）。 */
  readonly capabilities: readonly RuntimeCapability[];
  /** 单次调用超时（ms）；缺省由运行时给。 */
  readonly timeoutMs?: number;
}

/** 一份通过校验的清单。 */
export interface PluginManifest {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly publisher?: string;
  /** 宿主版本下限，纯展示（不阻断安装）。 */
  readonly requires?: string;
  /** 这个包会碰什么——给人看的一句话。 */
  readonly note?: string;
  readonly servers: readonly ManifestServer[];
  readonly tools: readonly ManifestToolPermission[];
  /** 有这一项才是「代码插件」（P5）：在子进程里跑，占能力而不是占工具。 */
  readonly runtime?: ManifestRuntime;
}

/** 解析结论。 */
export type ManifestResult =
  { readonly ok: true; readonly manifest: PluginManifest } | { readonly ok: false; readonly message: string };

/** 非空字符串（trim 后仍有内容）。 */
function filled(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** 字符串字典（env / headers）：键值都必须是字符串，最多 64 项。 */
function stringMap(value: unknown): Record<string, string> | undefined | null {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > 64) return null;
  const out: Record<string, string> = {};
  for (const [key, item] of entries) {
    if (typeof item !== 'string') return null;
    out[key] = item;
  }
  return out;
}

/** 解析一个 server 声明；形状不对返回说明字符串。 */
function parseServer(value: unknown): ManifestServer | string {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return 'servers[] 必须是对象';
  const record = value as Record<string, unknown>;
  const name = record.name;
  if (!filled(name) || !SERVER_NAME.test(name)) return 'server.name 只能是小写字母/数字/下划线/连字符（≤32）';
  const type = record.type;
  if (type === 'stdio') {
    const command = record.command;
    if (!filled(command)) return 'stdio server 必须给 command';
    const args = record.args;
    if (args !== undefined && (!Array.isArray(args) || args.some((one) => typeof one !== 'string'))) {
      return 'server.args 必须是字符串数组';
    }
    const env = stringMap(record.env);
    if (env === null) return 'server.env 必须是字符串字典';
    return {
      name,
      type: 'stdio',
      command,
      ...(args === undefined ? {} : { args: (args as string[]).slice(0, 64) }),
      ...(env === undefined ? {} : { env }),
    };
  }
  if (type === 'http') {
    const url = record.url;
    if (!filled(url) || !/^https?:\/\/\S+$/i.test(url.trim())) return 'http server 必须给合法的 http(s) 地址';
    const headers = stringMap(record.headers);
    if (headers === null) return 'server.headers 必须是字符串字典';
    return { name, type: 'http', url: url.trim(), ...(headers === undefined ? {} : { headers }) };
  }
  return 'server.type 只支持 stdio / http';
}

/**
 * 解析运行时段。
 *
 * 入口必须是包内相对路径（绝对路径与 `..` 一律拒）：宿主要 fork 它，不能让它指到包外；
 * 扩展名只认 JS 的三种——别的一律按清单写错处理，不去猜解释器。
 */
function parseRuntime(value: unknown): ManifestRuntime | string {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return 'runtime 必须是对象';
  const record = value as Record<string, unknown>;
  const entry = record.entry;
  if (!filled(entry)) return 'runtime.entry 必填（相对包目录的入口文件）';
  if (entry.startsWith('/') || entry.startsWith(String.fromCharCode(92)) || /^[A-Za-z]:/.test(entry)) {
    return 'runtime.entry 必须是包内相对路径';
  }
  if (entry.split(/[\\/]/).includes('..')) return 'runtime.entry 不能指到包目录之外';
  if (!/\.(js|cjs|mjs)$/.test(entry)) return 'runtime.entry 只支持 .js / .cjs / .mjs';
  const capabilitiesRaw = record.capabilities;
  if (!Array.isArray(capabilitiesRaw) || capabilitiesRaw.length === 0) {
    return 'runtime.capabilities 至少要声明一种能力（' + RUNTIME_CAPABILITIES.join(' / ') + '）';
  }
  const capabilities: RuntimeCapability[] = [];
  for (const one of capabilitiesRaw) {
    if (typeof one !== 'string' || !isRuntimeCapability(one)) {
      return 'runtime.capabilities 只支持 ' + RUNTIME_CAPABILITIES.join(' / ');
    }
    if (!capabilities.includes(one)) capabilities.push(one);
  }
  const timeoutMs = record.timeoutMs;
  if (
    timeoutMs !== undefined &&
    (!Number.isFinite(Number(timeoutMs)) || Number(timeoutMs) < 100 || Number(timeoutMs) > 120_000)
  ) {
    return 'runtime.timeoutMs 必须是 100–120000 的毫秒数';
  }
  return {
    entry: entry.trim(),
    capabilities,
    ...(timeoutMs === undefined ? {} : { timeoutMs: Number(timeoutMs) }),
  };
}

/** 解析一个建议权限；形状不对返回说明字符串。 */
function parseToolPermission(value: unknown): ManifestToolPermission | string {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return 'tools[] 必须是对象';
  const record = value as Record<string, unknown>;
  const ref = record.ref;
  if (!filled(ref) || !TOOL_REF_PATTERN.test(ref)) return 'tools[].ref 必须是合法工具引用（mcp:<server>:<tool> 之类）';
  const risk = record.risk;
  if (risk !== undefined && (!Number.isInteger(risk) || Number(risk) < 0 || Number(risk) > 3)) {
    return 'tools[].risk 必须是 0–3 的整数';
  }
  const allow = record.allow;
  if (allow !== undefined && typeof allow !== 'boolean') return 'tools[].allow 必须是布尔';
  if (risk === undefined && allow === undefined) return 'tools[] 条目至少要给 risk 或 allow';
  return {
    ref,
    ...(risk === undefined ? {} : { risk: Number(risk) as RiskLevel }),
    ...(allow === undefined ? {} : { allow: allow as boolean }),
  };
}

/**
 * 校验并归一化一份清单。
 *
 * @param raw - `JSON.parse` 之后的原始值。
 * @returns 校验通过的清单，或一句能照做的说明。
 */
export function parsePluginManifest(raw: unknown): ManifestResult {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
    return { ok: false, message: 'plugin.json 必须是对象' };
  const record = raw as Record<string, unknown>;

  const id = record.id;
  if (!filled(id) || !PLUGIN_ID.test(id)) return { ok: false, message: 'id 只能是小写字母/数字/连字符（≤64）' };
  const name = record.name;
  if (!filled(name)) return { ok: false, message: '缺少 name' };
  const version = record.version;
  if (!filled(version) || !VERSION.test(version)) return { ok: false, message: 'version 必须是 x.y.z' };
  const description = record.description;
  if (!filled(description)) return { ok: false, message: '缺少 description（一句话说清这个包做什么）' };

  // runtime 是 P5 的「代码插件」：只占能力、不贡献工具，所以 servers 可以为空。
  const runtimeRaw = record.runtime;
  let runtime: ManifestRuntime | undefined;
  if (runtimeRaw !== undefined) {
    const parsed = parseRuntime(runtimeRaw);
    if (typeof parsed === 'string') return { ok: false, message: parsed };
    runtime = parsed;
  }
  const serversRaw = record.servers;
  if (serversRaw !== undefined && !Array.isArray(serversRaw)) return { ok: false, message: 'servers 必须是数组' };
  const serverList = Array.isArray(serversRaw) ? serversRaw : [];
  if (serverList.length === 0 && runtime === undefined) {
    return { ok: false, message: 'servers 至少要有一个，或给 runtime（能力插件）' };
  }
  if (serverList.length > 16) return { ok: false, message: 'servers 最多 16 个' };
  const servers: ManifestServer[] = [];
  const seen = new Set<string>();
  for (const one of serverList) {
    const parsed = parseServer(one);
    if (typeof parsed === 'string') return { ok: false, message: parsed };
    if (seen.has(parsed.name)) return { ok: false, message: 'server.name 在包内重复：' + parsed.name };
    seen.add(parsed.name);
    servers.push(parsed);
  }

  const toolsRaw = record.tools;
  const tools: ManifestToolPermission[] = [];
  if (toolsRaw !== undefined) {
    if (!Array.isArray(toolsRaw) || toolsRaw.length > 200) return { ok: false, message: 'tools 必须是数组（≤200 项）' };
    for (const one of toolsRaw) {
      const parsed = parseToolPermission(one);
      if (typeof parsed === 'string') return { ok: false, message: parsed };
      tools.push(parsed);
    }
  }

  // 只认这几个键：多写的字段会在复制后原样留在包里，但不会影响加载（这里只提示不阻断）。
  const publisher = filled(record.publisher) ? record.publisher.trim() : undefined;
  const requires = filled(record.requires) ? record.requires.trim() : undefined;
  const note = filled(record.note) ? record.note.trim() : undefined;

  return {
    ok: true,
    manifest: {
      id,
      name: name.trim(),
      version,
      description: description.trim(),
      ...(publisher === undefined ? {} : { publisher }),
      ...(requires === undefined ? {} : { requires }),
      ...(note === undefined ? {} : { note }),
      servers,
      tools,
      ...(runtime === undefined ? {} : { runtime }),
    },
  };
}

/** 插件装到宿主后，它的 server 在工具引用里用的名字（避免两个包撞名）。 */
export function serverNameOf(pluginId: string, serverName: string): string {
  return pluginId + '-' + serverName;
}
