/**
 * 能力代理：把插件运行时（子进程）包装成宿主注册表认的形状（语音 / 记忆 / 余额）。
 *
 * 三条硬约定：
 * 1. **注册名带插件前缀**：provider id = `<插件id>`（各注册表相互独立，所以同一个 id 可以同时
 *    占三种能力），展示名来自握手自报；
 * 2. **只注册握手真的给过的能力**：声明了 `voice` 但 `provides.voice` 没给 = 这个插件没实现语音，
 *    不注册（面板上会显示「声明了但未提供」），不假装可用；
 * 3. **失败就是抛错**：注册表的上层会把异常归一成失败并记日志；这里不吞、不重试、不缓存。
 *
 * 不负责启停子进程（归 ./runtime 与 ./supervisor）。
 * @module pet-xiaobai/src/host/plugin-host/capabilities
 */
import type { BalanceProvider } from '../balance/types.ts';
import type { ChatMemoryProvider } from '../chat-memory-provider.ts';
import type { VoiceProvider } from '../voice/types.ts';
import type { PluginRuntime } from './runtime.ts';
import type { RuntimeProvides } from './runtime-protocol.ts';

/** 注册函数：由 setup 注入（与内置实现同一批注册表，因此会出现在设置页下拉里）。 */
export interface CapabilityRegistrar {
  readonly registerVoiceProvider: (def: VoiceProvider) => () => void;
  readonly registerChatMemoryProvider: (def: ChatMemoryProvider) => () => void;
  readonly registerBalanceProvider: (def: BalanceProvider) => () => void;
}

/** 注册所需的一切。 */
export interface CapabilityDeps {
  /** 已握手成功的运行时。 */
  readonly runtime: PluginRuntime;
  /** 插件 id（= provider id）。 */
  readonly pluginId: string;
  /** 清单声明的能力。 */
  readonly capabilities: readonly ('voice' | 'memory' | 'balance')[];
  /** 注册表。 */
  readonly registrar: CapabilityRegistrar;
  /** 日志出口。 */
  readonly log?: { warn(message: string): void };
}

/** 注册结果：注销函数与「实际注册了哪些」。 */
export interface CapabilityBinding {
  /** 实际注册进注册表的能力（声明了但握手没提供的不会在里面）。 */
  readonly registered: readonly ('voice' | 'memory' | 'balance')[];
  /** 声明了、但插件握手时没提供的能力（面板据此说明）。 */
  readonly missing: readonly ('voice' | 'memory' | 'balance')[];
  /** 注销全部（幂等）。 */
  dispose(): void;
}

/** 从 base64 解出字节（插件协议里二进制走 base64：JSON 通道没有 Buffer）。 */
function bytesOf(value: unknown): Uint8Array {
  if (typeof value !== 'string') throw new Error('插件没有返回音频字节（audioBase64 必须是字符串）');
  if (value === '') throw new Error('插件返回了空音频');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length === 0) throw new Error('插件返回了空音频');
  return new Uint8Array(bytes);
}

/**
 * 把运行时包装成宿主认的三种 provider 并注册。
 *
 * @param deps - 运行时、插件 id、声明的能力与注册表。
 * @returns 注销函数与注册情况。
 */
export function registerPluginCapabilities(deps: CapabilityDeps): CapabilityBinding {
  const { runtime, pluginId, registrar } = deps;
  const provides: RuntimeProvides = (runtime.status().provides ?? {}) as RuntimeProvides;
  const disposers: (() => void)[] = [];
  const registered: ('voice' | 'memory' | 'balance')[] = [];
  const missing: ('voice' | 'memory' | 'balance')[] = [];

  if (deps.capabilities.includes('voice')) {
    if (provides.voice === undefined) {
      missing.push('voice');
    } else {
      const voice = provides.voice;
      const provider: VoiceProvider = {
        id: pluginId,
        name: voice.name,
        voices: voice.voices,
        ...(voice.format === undefined ? {} : { format: voice.format }),
        async synthesize(input): Promise<Uint8Array> {
          const value = await runtime.call<{ audioBase64?: unknown }>(
            'voice.synthesize',
            { text: input.text, voice: input.voice, rate: input.rate },
            input.signal,
          );
          return bytesOf(value?.audioBase64);
        },
      };
      disposers.push(registrar.registerVoiceProvider(provider));
      registered.push('voice');
    }
  }

  if (deps.capabilities.includes('memory')) {
    if (provides.memory === undefined) {
      missing.push('memory');
    } else {
      const provider: ChatMemoryProvider = {
        id: pluginId,
        name: provides.memory.name,
        async recall(req, signal) {
          const value = await runtime.call<unknown>('memory.recall', { request: req }, signal);
          return value === null || value === undefined ? undefined : (value as never);
        },
        async capture(turn) {
          // 捕获不阻塞这一轮：宿主本来就不等它，抛错只记日志（这里让它自然 reject）。
          await runtime.call('memory.capture', { turn });
        },
        async generate(input, signal) {
          return (await runtime.call('memory.generate', { input }, signal)) as never;
        },
      };
      disposers.push(registrar.registerChatMemoryProvider(provider));
      registered.push('memory');
    }
  }

  if (deps.capabilities.includes('balance')) {
    if (provides.balance === undefined) {
      missing.push('balance');
    } else {
      const provider: BalanceProvider = {
        id: pluginId,
        name: provides.balance.name,
        async fetch(ctx) {
          return (await runtime.call('balance.fetch', { provider: ctx.provider, key: ctx.key })) as never;
        },
      };
      disposers.push(registrar.registerBalanceProvider(provider));
      registered.push('balance');
    }
  }

  let disposed = false;
  return {
    registered,
    missing,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      for (const off of disposers.reverse()) off();
    },
  };
}
