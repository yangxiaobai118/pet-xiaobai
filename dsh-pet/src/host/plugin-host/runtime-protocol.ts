/**
 * 插件运行时协议的共享定义：宿主与插件进程之间**只有**这一份约定。
 *
 * 为什么走子进程 + IPC 而不是在宿主里 `require` 插件：`plugin.json` 是第三方写的，
 * 直接在宿主进程里跑它的代码，一个死循环/`process.exit` 就能把桌宠带走，也拿不到任何能力边界。
 * 用 `child_process.fork` 起一个 Node 子进程（宿主只认自己的能力清单），崩溃只死那一个子进程。
 *
 * 三个必须始终成立：
 * 1. **能力白名单**：插件只能调用自己 `capabilities` 里声明过的方法；宿主侧再校验一次方法名，
 *    不靠插件自觉；
 * 2. **握手先于一切**：插件必须先回 `ready`（带 `apiVersion` 与 `provides`），宿主才开始把它的
 *    能力注册进注册表；握手超时按启动失败处理；
 * 3. **消息形状固定**：`init` / `ready` / `call` / `result` 四种，多一个字段不认，少一个字段拒收。
 *
 * 插件侧不需要依赖本文件：协议是纯 JSON，写 JS/Python 都能接（见 docs/audit/PANEL-IA.md 的 P5 段）。
 * @module pet-xiaobai/src/host/plugin-host/runtime-protocol
 */

/** 协议版本：不兼容的改动要加 1，握手时比对。 */
export const RUNTIME_API_VERSION = 1;

/** P5 支持的能力（工具以外的、要注册进宿主注册表的东西）。 */
export const RUNTIME_CAPABILITIES = ['voice', 'memory', 'balance'] as const;

/** 一种能力。 */
export type RuntimeCapability = (typeof RUNTIME_CAPABILITIES)[number];

/**
 * 每种能力允许调用的方法。
 *
 * `*.describe` 不是必需的：能力元数据在 `ready` 的 `provides` 里给（少一次往返）；
 * 这里留一个只读方法是为了排障时能问插件「你还好吗」。
 */
export const RUNTIME_METHODS: Readonly<Record<RuntimeCapability, readonly string[]>> = {
  voice: ['voice.describe', 'voice.synthesize'],
  memory: ['memory.describe', 'memory.recall', 'memory.capture', 'memory.generate'],
  balance: ['balance.describe', 'balance.fetch'],
};

/** 一个音色（与宿主 `VoiceInfo` 同形；插件侧不必知道宿主类型名）。 */
export interface RuntimeVoiceInfo {
  readonly id: string;
  readonly name: string;
  readonly tag?: string;
}

/** 握手时每种能力要自报的元数据。 */
export interface RuntimeProvides {
  readonly voice?: {
    readonly name: string;
    readonly voices: readonly RuntimeVoiceInfo[];
    readonly format?: 'mp3' | 'wav';
  };
  readonly memory?: { readonly name: string };
  readonly balance?: { readonly name: string };
}

/** 宿主发给插件的四种消息之一。 */
export type HostToPlugin =
  | { readonly type: 'init'; readonly pluginId: string; readonly capabilities: readonly RuntimeCapability[] }
  | { readonly type: 'call'; readonly id: number; readonly method: string; readonly params: unknown };

/** 插件发给宿主的消息。 */
export type PluginToHost =
  | { readonly type: 'ready'; readonly apiVersion: number; readonly provides?: RuntimeProvides }
  | {
      readonly type: 'result';
      readonly id: number;
      readonly ok: boolean;
      readonly value?: unknown;
      readonly error?: string;
    };

/** 方法名 → 它属于哪种能力；不认识的方法返回 undefined。 */
export function capabilityOfMethod(method: string): RuntimeCapability | undefined {
  for (const capability of RUNTIME_CAPABILITIES) {
    if (RUNTIME_METHODS[capability].includes(method)) return capability;
  }
  return undefined;
}

/** 判断一个值是不是合法的能力名。 */
export function isRuntimeCapability(value: string): value is RuntimeCapability {
  return (RUNTIME_CAPABILITIES as readonly string[]).includes(value);
}

/** 取对象上的字符串字段。 */
export function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/**
 * 校验握手里的 `provides`：只认声明过的能力，元数据形状不对就拒。
 *
 * @param raw - 插件回传的 `provides`。
 * @param capabilities - 清单里声明的能力。
 * @returns 校验后的元数据，或一句能照做的说明。
 */
export function parseProvides(
  raw: unknown,
  capabilities: readonly RuntimeCapability[],
): { ok: true; provides: RuntimeProvides } | { ok: false; message: string } {
  if (raw === undefined || raw === null) return { ok: true, provides: {} };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: 'provides 必须是对象' };
  const record = raw as Record<string, unknown>;
  const provides: {
    voice?: RuntimeProvides['voice'];
    memory?: RuntimeProvides['memory'];
    balance?: RuntimeProvides['balance'];
  } = {};

  if (capabilities.includes('voice') && record.voice !== undefined) {
    const voice = record.voice;
    if (voice === null || typeof voice !== 'object' || Array.isArray(voice)) {
      return { ok: false, message: 'provides.voice 必须是对象' };
    }
    const body = voice as Record<string, unknown>;
    const name = readString(body, 'name');
    if (name === undefined) return { ok: false, message: 'provides.voice.name 必填' };
    if (!Array.isArray(body.voices) || body.voices.length === 0 || body.voices.length > 200) {
      return { ok: false, message: 'provides.voice.voices 必须是 1–200 个音色' };
    }
    const voices: RuntimeVoiceInfo[] = [];
    for (const item of body.voices as unknown[]) {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) {
        return { ok: false, message: 'provides.voice.voices[] 必须是对象' };
      }
      const one = item as Record<string, unknown>;
      const id = readString(one, 'id');
      const voiceName = readString(one, 'name');
      if (id === undefined || id.includes('/')) return { ok: false, message: '音色 id 必填且不能含 "/"' };
      if (voiceName === undefined) return { ok: false, message: '音色 name 必填' };
      const tag = readString(one, 'tag');
      voices.push({ id, name: voiceName, ...(tag === undefined ? {} : { tag }) });
    }
    const format = body.format;
    if (format !== undefined && format !== 'mp3' && format !== 'wav') {
      return { ok: false, message: 'provides.voice.format 只支持 mp3 / wav' };
    }
    provides.voice = { name, voices, ...(format === undefined ? {} : { format }) };
  }

  for (const capability of ['memory', 'balance'] as const) {
    if (!capabilities.includes(capability) || record[capability] === undefined) continue;
    const body = record[capability];
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      return { ok: false, message: 'provides.' + capability + ' 必须是对象' };
    }
    const name = readString(body as Record<string, unknown>, 'name');
    if (name === undefined) return { ok: false, message: 'provides.' + capability + '.name 必填' };
    provides[capability] = { name };
  }

  return { ok: true, provides };
}
