/**
 * 内置 Azure 实现：把 azure.ts 接到注册表的 `VoiceProvider` 契约上。
 *
 * 与第三方走同一条注册路径，注册表里没有它的分支；装配层调一次 {@link ensureAzureProvider} 即可。
 * 只声明能力，不读配置、不落盘：落盘与排队在 speak.ts；密钥的读取由装配层注入，
 * 这样本模块不关心配置从哪来（T1 之后是凭据通道 + 环境变量兜底，M2 再补设置页也只改注入点）。
 * @module pet-xiaobai/src/host/voice/builtin-azure
 */
import { AzureSpeechError, resolveAzureConfigFromEnv, synthesizeWithAzure, type AzureSpeechConfig } from './azure.ts';
import { registerVoiceProvider, resolveVoice } from './registry.ts';
import { limitedVoiceId, type SynthInput, type VoiceProvider } from './types.ts';
import { AZURE_PROVIDER_ID, DEFAULT_VOICE, VOICES } from './voices.ts';

/**
 * 单次合成上限（ms）。
 *
 * 比契约缺省的 15s 宽：长句在弱网下超过 15s 是常态，而 Azure 只在整段合成完才回包，
 * 没有「边收边续期」这种机制。
 */
const AZURE_TIMEOUT_MS = 28_000;

/** 展示名：设置页的分组标题与注册信息共用同一份文字，避免两处各写一份走样。 */
export const AZURE_PROVIDER_NAME = 'Azure';

/**
 * 惰性取合成配置的回调；未配置时返回 undefined（实现仍注册，调用时才明确失败）。
 *
 * 允许异步：DSH 里密钥来自凭据通道（异步解析），独立模式与单测直接返回对象即可。
 */
export type ResolveAzureConfig = () => AzureSpeechConfig | undefined | Promise<AzureSpeechConfig | undefined>;

/**
 * 造 Azure 实现。
 *
 * @param deps.resolveConfig - 惰性取密钥与区域；每次合成现取，改配置不必重建实现。
 * @returns 注册表认得的内置实现。
 */
export function createAzureProvider(deps: { resolveConfig: ResolveAzureConfig }): VoiceProvider {
  return {
    id: AZURE_PROVIDER_ID,
    // 分组标题用品牌写法；id 仍是小写 kebab-case，两者不必一致
    name: AZURE_PROVIDER_NAME,
    voices: VOICES.map((voice) => ({ id: voice.id, name: voice.name, tag: voice.tag })),
    format: 'mp3',
    timeoutMs: AZURE_TIMEOUT_MS,
    async synthesize(input: SynthInput): Promise<Uint8Array> {
      const config = await deps.resolveConfig();
      if (!config) throw new AzureSpeechError('AZURE_SPEECH_KEY / AZURE_SPEECH_REGION is not configured');
      return synthesizeWithAzure(config, input);
    },
  };
}

/**
 * 确保内置实现在注册表里；重复调用无副作用（多次装配、热重载都会经过这里）。
 *
 * 已经注册过时直接返回，不去覆盖同 id 的另一份——那会让配置里已选的音色在背后换实现。
 *
 * @param deps.resolveConfig - 惰性取密钥与区域；缺省从环境变量读。
 */
export function ensureAzureProvider(deps?: { resolveConfig?: ResolveAzureConfig }): void {
  if (resolveVoice(limitedVoiceId(AZURE_PROVIDER_ID, DEFAULT_VOICE))) return;
  registerVoiceProvider(createAzureProvider({ resolveConfig: deps?.resolveConfig ?? resolveAzureConfigFromEnv }));
}
