/**
 * Azure AI Speech 的 REST 封装：官方 TTS，纯 fetch + SSML，不引任何 SDK。
 *
 * 为什么换掉 edge-tts：那条依赖是 GPL-3.0-only，与本包的 MIT 冲突，而且会被 tsdown
 * 内联进应用产物（实测 app.asar 里能搜到它的代码）。Azure 的 voice short name 与旧实现
 * 完全一致（zh-CN-XiaoxiaoNeural 等），所以用户配置里的音色名一个都不用改，换的只是
 * 传输方式与鉴权。
 *
 * 失败一律抛错，由调用方（speak.ts）归一成 generate-error；这里不吞、不重试。
 * @module pet-xiaobai/src/host/voice/azure
 */
import type { HostCredentialPort } from '../../core/host-api/types.ts';
import type { SynthInput } from './types.ts';

/** 合成所需的配置；缺任一项即视为未配置，由装配层决定是否注册实现。 */
export interface AzureSpeechConfig {
  /** 订阅密钥，放进 `Ocp-Apim-Subscription-Key` 头。 */
  readonly key: string;
  /** 资源区域（如 `eastasia`、`chinaeast2`），决定端点主机名。 */
  readonly region: string;
}

/** 输出容器：24 kHz / 48 kbps 单声道 mp3，桌宠朗读足够，且体积远小于 wav。 */
const OUTPUT_FORMAT = 'audio-24khz-48kbitrate-mono-mp3';

/** SSML 的缺省语种：内置音色全是 zh-CN；音色名本身已带语种，这里只是必需属性。 */
const SSML_LANG = 'zh-CN';

/** 合成失败：上层据此回 `generate-error`，不区分上游细节（与旧实现同口径）。 */
export class AzureSpeechError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AzureSpeechError';
  }
}

/**
 * 转义 SSML 文本节点。
 *
 * 必须自己转：Azure 不做宽容解析，正文里一个裸 `&`（比如「R&D」）就会让整份 SSML 400，
 * 表现为「这句念不出来」，且错误里看不出是转义问题。
 *
 * @param text - 原文。
 * @returns 五个 XML 特殊字符已实体化的文本。
 */
function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * 拼资源端点。
 * @param region - 资源区域。
 * @returns `https://{region}.tts.speech.microsoft.com/cognitiveservices/v1`。
 */
export function azureEndpoint(region: string): string {
  return `https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`;
}

/**
 * 拼一份把整段文本交给单个音色的 SSML。
 *
 * rate 用 prosody 的百分比表达：Azure 接受 `+20%` / `-10%` 这种带符号写法，0 表示原速时
 * 直接省掉该属性——写 `0%` 在个别区域会被判为非法值。
 *
 * @param input - 文本、音色与语速偏移百分比。
 * @returns 可直接作为请求体的 SSML 字符串。
 */
export function buildSsml(input: { text: string; voice: string; rate: number }): string {
  const rateAttr = input.rate === 0 ? '' : ` rate="${input.rate > 0 ? '+' : ''}${input.rate}%"`;
  return (
    `<speak version='1.0' xml:lang='${SSML_LANG}'>` +
    `<voice name='${escapeXml(input.voice)}'>` +
    `<prosody${rateAttr}>${escapeXml(input.text)}</prosody>` +
    '</voice></speak>'
  );
}

/**
 * 合成一段语音。
 *
 * @param config - 密钥与区域。
 * @param input - 文本、音色、语速与中止信号。
 * @returns mp3 字节；落盘与缓存由调用方负责。
 * @throws {AzureSpeechError} 上游非 2xx、返回空体或网络失败时。
 */
export async function synthesizeWithAzure(config: AzureSpeechConfig, input: SynthInput): Promise<Uint8Array> {
  const response = await fetch(azureEndpoint(config.region), {
    method: 'POST',
    headers: {
      // 官方 REST 约定：密钥走这个自定义头，不要塞 Authorization
      'Ocp-Apim-Subscription-Key': config.key,
      'Content-Type': 'application/ssml+xml; charset=utf-8',
      'X-Microsoft-OutputFormat': OUTPUT_FORMAT,
    },
    body: buildSsml({ text: input.text, voice: input.voice, rate: input.rate }),
    signal: input.signal,
  });
  if (!response.ok) {
    // 只带状态码：官方错误体可能回显密钥片段，进日志等于泄漏
    throw new AzureSpeechError(`azure speech HTTP ${response.status}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  // 0 字节按失败处理：否则缓存命中逻辑会把它当成合成成功，反复读到空文件
  if (bytes.byteLength === 0) throw new AzureSpeechError('azure speech returned empty audio');
  return bytes;
}

/** Azure 订阅密钥的引用名：与端口化之前的环境变量同名，用户不必记两个名字。 */
export const AZURE_SPEECH_KEY_REF = 'AZURE_SPEECH_KEY';

/** Azure 资源区域的引用名（区域不是秘密，但同样走这条通道，DSH 用户才能不设环境变量就配上）。 */
export const AZURE_SPEECH_REGION_REF = 'AZURE_SPEECH_REGION';

/** 读一个环境变量并去空白；空串按未设置处理（与凭据通道「空值即缺失」同口径）。 */
function envValue(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value !== undefined && value !== '' ? value : undefined;
}

/**
 * 从环境变量读配置。
 *
 * 只认环境变量（`AZURE_SPEECH_KEY` / `AZURE_SPEECH_REGION`），是独立模式与单测的兜底口径；
 * DSH 里由 {@link createAzureConfigResolver} 先读凭据通道、读不到才回落到这里。
 *
 * @returns 两项都非空时的配置；缺任一项返回 `undefined`（实现仍注册，调用时才明确失败）。
 */
export function resolveAzureConfigFromEnv(): AzureSpeechConfig | undefined {
  const key = envValue(AZURE_SPEECH_KEY_REF);
  const region = envValue(AZURE_SPEECH_REGION_REF);
  return key !== undefined && region !== undefined ? { key, region } : undefined;
}

/** 设置页保存的 Azure 配置（独立/应用模式）；未设置时两项都是空串。 */
export interface AzureLocalSettings {
  /** 设置页填的订阅密钥。 */
  key: string;
  /** 设置页填的资源区域。 */
  region: string;
}

/** 解析 Azure 配置的依赖。 */
export interface AzureConfigSources {
  /** 凭据端口（DSH 侧是真凭据库，独立模式恒为空）。 */
  readonly credentials: HostCredentialPort;
  /** 设置页保存的本地配置；DSH 宿主里没有这项。 */
  readonly local?: () => AzureLocalSettings | undefined;
}

/**
 * 造 Azure 配置的解析器，三处来源按「越具体越优先」叠加：
 *
 * 1. **设置页**（独立 / 应用模式）：用户刚填的那份，落在受控密钥文件里（0600 / icacls）；
 * 2. **凭据通道**（DSH）：与 `DEEPSEEK_API_KEY` 同一条路，不给用户看明文；
 * 3. **环境变量**：端口化之前的旧口径，也是 CI / 排障的兜底。
 *
 * 逐字段回落（不是整份二选一）：只填了密钥、区域还在环境变量里的用户不该被判「未配置」。
 * 每次合成现解析，改设置或换凭据都不必重装实现。
 *
 * @param sources - 凭据端口与（可选的）本地设置读取口。
 * @returns 惰性解析器；返回 undefined 表示未配置。
 */
export function createAzureConfigResolver(sources: AzureConfigSources): () => Promise<AzureSpeechConfig | undefined> {
  return async () => {
    const local = sources.local?.() ?? { key: '', region: '' };
    const localKey = local.key.trim();
    const localRegion = local.region.trim();
    // 两边都填齐时不必去问宿主的凭据库（DSH 里那是一次跨插件的服务调用）。
    if (localKey !== '' && localRegion !== '') return { key: localKey, region: localRegion };
    const [channelKey, channelRegion] = await Promise.all([
      sources.credentials.resolveByName(AZURE_SPEECH_KEY_REF),
      sources.credentials.resolveByName(AZURE_SPEECH_REGION_REF),
    ]);
    const key = localKey || channelKey?.trim() || envValue(AZURE_SPEECH_KEY_REF);
    const region = localRegion || channelRegion?.trim() || envValue(AZURE_SPEECH_REGION_REF);
    return key !== undefined && key !== '' && region !== undefined && region !== '' ? { key, region } : undefined;
  };
}
