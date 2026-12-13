/**
 * 内置实现的音色清单与音色 id 迁移规则。
 *
 * 这里只是 Azure AI Speech 这一个实现声明自己有哪些嗓子；第三方各自的清单随注册一起提交，
 * 对外的限定 id 由注册表统一拼，本文件不参与。
 *
 * 音色 id 沿用旧实现（edge-tts）的 short name——两者同为 Azure 的语音命名，换实现后
 * 用户配置里的音色名不用改。
 * @module pet-xiaobai/src/host/voice/voices
 */

/** 现行官方实现的 provider id；配置里的音色写作 `azure/<音色>`。 */
export const AZURE_PROVIDER_ID = 'azure';

/**
 * 旧实现的 provider id。
 *
 * 该实现依赖 GPL-3.0-only 的 `@andresaya/edge-tts`，已为许可合规整体移除；
 * 用户配置里可能还留着 `edge/<音色>`，由 {@link migrateLegacyVoiceId} 迁到现行实现。
 */
export const LEGACY_EDGE_PROVIDER_ID = 'edge';

/** 一个可选音色；`id` 是 Azure 语音的 short name，其余字段只用于展示。 */
export interface VoiceInfo {
  readonly id: string;
  readonly name: string;
  readonly tag: string;
  readonly default: boolean;
}

/** 内置实现的四个中文音色；标记 `default` 的那个是缺省值。 */
export const VOICES: readonly VoiceInfo[] = [
  { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓', tag: '女 · 通用', default: false },
  { id: 'zh-CN-XiaoyiNeural', name: '晓伊', tag: '女 · 活泼', default: true },
  { id: 'zh-CN-YunxiNeural', name: '云希', tag: '男 · 年轻', default: false },
  { id: 'zh-CN-YunjianNeural', name: '云健', tag: '男 · 沉稳', default: false },
];

/** 默认音色 id；内置实现用它做 ensure 的探针，必须与 {@link VOICES} 里 `default` 标记的那个一致。 */
export const DEFAULT_VOICE = 'zh-CN-XiaoyiNeural';

/**
 * 把旧实现的音色 id 迁到现行实现。
 *
 * 只换 provider 前缀，音色名原样保留：旧实现用的是 Azure 的 voice short name，
 * 两边同一套名字，所以 `edge/zh-CN-XiaoyiNeural` 与 `azure/zh-CN-XiaoyiNeural` 是同一个嗓子。
 * 这样老用户的配置不必改写，也不会因为换实现而突然念不出声。
 *
 * @param limitedId - 配置里读到的限定音色 id。
 * @returns 命中旧前缀时换成新前缀；其余（含没有前缀的脏值）原样返回，交由注册表判不存在。
 */
export function migrateLegacyVoiceId(limitedId: string): string {
  const legacyPrefix = LEGACY_EDGE_PROVIDER_ID + '/';
  return limitedId.startsWith(legacyPrefix)
    ? AZURE_PROVIDER_ID + '/' + limitedId.slice(legacyPrefix.length)
    : limitedId;
}
