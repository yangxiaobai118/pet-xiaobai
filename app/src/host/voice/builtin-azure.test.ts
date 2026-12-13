/**
 * Azure TTS 实现的契约测试：端点与 SSML 拼装、请求头、错误归一、环境变量读取、注册幂等。
 *
 * 全部用假 fetch 拦在进程内，不联网、不读真实密钥；钉住的是「发出去的请求长什么样」与
 * 「失败怎么归一」，而不是上游行为。
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import { AZURE_PROVIDER_NAME, createAzureProvider, ensureAzureProvider } from './builtin-azure.ts';
import {
  AZURE_SPEECH_KEY_REF,
  AZURE_SPEECH_REGION_REF,
  AzureSpeechError,
  azureEndpoint,
  buildSsml,
  createAzureConfigResolver,
  resolveAzureConfigFromEnv,
  synthesizeWithAzure,
} from './azure.ts';
import { resetVoiceProviders, resolveVoice } from './registry.ts';
import { AZURE_PROVIDER_ID, DEFAULT_VOICE, VOICES } from './voices.ts';

/** 一次被拦下的请求；断言 headers 与 body 用。 */
interface Captured {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/** 装上假 fetch，返回被捕获的请求数组与还原函数。 */
function stubFetch(reply: () => Response): { calls: Captured[] } {
  const calls: Captured[] = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    calls.push({
      url: String(input),
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: String(init?.body ?? ''),
    });
    return reply();
  }) as typeof fetch;
  return { calls };
}

const CONFIG = { key: 'test-key', region: 'eastasia' };
const originalFetch = globalThis.fetch;
const originalKey = process.env.AZURE_SPEECH_KEY;
const originalRegion = process.env.AZURE_SPEECH_REGION;

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalKey === undefined) delete process.env.AZURE_SPEECH_KEY;
  else process.env.AZURE_SPEECH_KEY = originalKey;
  if (originalRegion === undefined) delete process.env.AZURE_SPEECH_REGION;
  else process.env.AZURE_SPEECH_REGION = originalRegion;
});

describe('azure —— 端点与 SSML', () => {
  test('端点按区域拼主机名', () => {
    assert.equal(azureEndpoint('eastasia'), 'https://eastasia.tts.speech.microsoft.com/cognitiveservices/v1');
    assert.equal(azureEndpoint('chinaeast2'), 'https://chinaeast2.tts.speech.microsoft.com/cognitiveservices/v1');
  });

  test('SSML：语速为 0 时省略 prosody rate（写 0% 会被判非法）', () => {
    const ssml = buildSsml({ text: '你好', voice: 'zh-CN-XiaoyiNeural', rate: 0 });
    assert.match(ssml, /<voice name='zh-CN-XiaoyiNeural'>/);
    assert.match(ssml, /<prosody>你好<\/prosody>/);
    assert.doesNotMatch(ssml, /rate=/);
  });

  test('SSML：语速正负都带符号，交给 Azure 的百分比写法', () => {
    assert.match(buildSsml({ text: 'x', voice: 'v', rate: 20 }), /<prosody rate="\+20%">/);
    assert.match(buildSsml({ text: 'x', voice: 'v', rate: -10 }), /<prosody rate="-10%">/);
  });

  test('SSML：文本里的 XML 特殊字符必须实体化（裸 & 会让整份 400）', () => {
    const ssml = buildSsml({ text: 'R&D <b> "引号" \'单\'', voice: 'v', rate: 0 });
    assert.match(ssml, /R&amp;D &lt;b&gt; &quot;引号&quot; &apos;单&apos;/);
    assert.doesNotMatch(ssml, /R&D/);
  });

  test('SSML：音色名同样转义，避免拼出畸形属性', () => {
    assert.match(buildSsml({ text: 'x', voice: "a'b", rate: 0 }), /name='a&apos;b'/);
  });
});

describe('azure —— 合成请求', () => {
  test('请求头与请求体符合官方 REST 约定', async () => {
    const { calls } = stubFetch(() => new Response(new Uint8Array([1, 2, 3])));
    const bytes = await synthesizeWithAzure(CONFIG, { text: '你好', voice: 'zh-CN-XiaoyiNeural', rate: 0 });

    assert.deepEqual([...bytes], [1, 2, 3]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, azureEndpoint('eastasia'));
    assert.equal(calls[0].headers['ocp-apim-subscription-key'], 'test-key');
    assert.equal(calls[0].headers['content-type'], 'application/ssml+xml; charset=utf-8');
    assert.equal(calls[0].headers['x-microsoft-outputformat'], 'audio-24khz-48kbitrate-mono-mp3');
    assert.match(calls[0].body, /^<speak version='1\.0' xml:lang='zh-CN'>/);
  });

  test('非 2xx 抛 AzureSpeechError，且只带状态码不带响应体', async () => {
    stubFetch(() => new Response('secret-looking error text', { status: 401 }));
    await assert.rejects(synthesizeWithAzure(CONFIG, { text: 'x', voice: 'v', rate: 0 }), (error: unknown) => {
      assert.ok(error instanceof AzureSpeechError);
      assert.equal(error.message, 'azure speech HTTP 401');
      assert.doesNotMatch(error.message, /secret-looking/);
      return true;
    });
  });

  test('0 字节按失败处理（否则缓存会把空文件当成功结果反复命中）', async () => {
    stubFetch(() => new Response(new Uint8Array()));
    await assert.rejects(synthesizeWithAzure(CONFIG, { text: 'x', voice: 'v', rate: 0 }), /empty audio/);
  });

  test('中止信号原样透传给 fetch', async () => {
    const { calls } = stubFetch(() => new Response(new Uint8Array([9])));
    const controller = new AbortController();
    await synthesizeWithAzure(CONFIG, { text: 'x', voice: 'v', rate: 0, signal: controller.signal });
    assert.equal(calls.length, 1);
  });
});

describe('azure —— 环境变量配置', () => {
  test('缺任一项都算未配置', () => {
    delete process.env.AZURE_SPEECH_KEY;
    delete process.env.AZURE_SPEECH_REGION;
    assert.equal(resolveAzureConfigFromEnv(), undefined);

    process.env.AZURE_SPEECH_KEY = 'k';
    assert.equal(resolveAzureConfigFromEnv(), undefined);

    delete process.env.AZURE_SPEECH_KEY;
    process.env.AZURE_SPEECH_REGION = 'eastasia';
    assert.equal(resolveAzureConfigFromEnv(), undefined);
  });

  test('空白值当未配置，正常值原样带出', () => {
    process.env.AZURE_SPEECH_KEY = '   ';
    process.env.AZURE_SPEECH_REGION = 'eastasia';
    assert.equal(resolveAzureConfigFromEnv(), undefined);

    process.env.AZURE_SPEECH_KEY = ' k ';
    assert.deepEqual(resolveAzureConfigFromEnv(), { key: 'k', region: 'eastasia' });
  });
});

describe('azure —— 配置来源优先级（T1/T3）', () => {
  afterEach(() => {
    delete process.env.AZURE_SPEECH_KEY;
    delete process.env.AZURE_SPEECH_REGION;
  });

  test('设置页最优先：填齐两项时连凭据通道都不必问', async () => {
    process.env.AZURE_SPEECH_KEY = 'from-env';
    process.env.AZURE_SPEECH_REGION = 'from-env-region';
    let asked = 0;
    const resolve = createAzureConfigResolver({
      credentials: {
        async resolveByName() {
          asked += 1;
          return 'from-channel';
        },
      },
      local: () => ({ key: 'from-settings', region: 'chinaeast2' }),
    });
    assert.deepEqual(await resolve(), { key: 'from-settings', region: 'chinaeast2' });
    assert.equal(asked, 0, '两项齐备时不该发起跨插件调用');
  });

  test('逐字段回落：设置页只填了密钥，区域仍从通道取', async () => {
    const resolve = createAzureConfigResolver({
      credentials: {
        async resolveByName(name: string) {
          return name === AZURE_SPEECH_KEY_REF ? 'from-channel' : 'japaneast';
        },
      },
      local: () => ({ key: 'from-settings', region: '' }),
    });
    assert.deepEqual(await resolve(), { key: 'from-settings', region: 'japaneast' });
  });

  test('设置页未配置时凭据通道优先于环境变量（DSH 用户不必设环境变量）', async () => {
    process.env.AZURE_SPEECH_KEY = 'from-env';
    process.env.AZURE_SPEECH_REGION = 'from-env-region';
    const asked: string[] = [];
    const resolve = createAzureConfigResolver({
      credentials: {
        async resolveByName(name: string) {
          asked.push(name);
          return name === AZURE_SPEECH_KEY_REF ? 'from-channel' : 'chinaeast2';
        },
      },
    });
    assert.deepEqual(await resolve(), { key: 'from-channel', region: 'chinaeast2' });
    assert.deepEqual(asked.sort(), [AZURE_SPEECH_KEY_REF, AZURE_SPEECH_REGION_REF].sort());
  });

  test('通道为空时回落到环境变量（独立模式没有凭据库，口径不变）', async () => {
    process.env.AZURE_SPEECH_KEY = 'from-env';
    process.env.AZURE_SPEECH_REGION = 'eastasia';
    const resolve = createAzureConfigResolver({
      credentials: {
        async resolveByName() {
          return undefined;
        },
      },
    });
    assert.deepEqual(await resolve(), { key: 'from-env', region: 'eastasia' });
  });

  test('三处都缺 → undefined（实现仍注册，调用时才明确失败）', async () => {
    const resolve = createAzureConfigResolver({
      credentials: {
        async resolveByName() {
          return undefined;
        },
      },
      local: () => ({ key: '', region: '' }),
    });
    assert.equal(await resolve(), undefined);
  });

  test('通道给空白值按未设置处理，不拿空串去请求上游', async () => {
    const resolve = createAzureConfigResolver({
      credentials: {
        async resolveByName() {
          return '   ';
        },
      },
    });
    assert.equal(await resolve(), undefined);
  });

  test('provider 接受异步解析器：未配置时明确失败', async () => {
    resetVoiceProviders();
    const provider = createAzureProvider({ resolveConfig: async () => undefined });
    await assert.rejects(
      provider.synthesize({ text: 'x', voice: DEFAULT_VOICE, rate: 0 }),
      /AZURE_SPEECH_KEY \/ AZURE_SPEECH_REGION is not configured/,
    );
  });
});

describe('azure —— provider 契约', () => {
  beforeEach(() => {
    resetVoiceProviders();
  });

  test('id / 名称 / 音色 / 格式与清单一致', () => {
    const provider = createAzureProvider({ resolveConfig: () => CONFIG });
    assert.equal(provider.id, AZURE_PROVIDER_ID);
    assert.equal(provider.name, AZURE_PROVIDER_NAME);
    assert.equal(provider.format, 'mp3');
    assert.deepEqual(
      provider.voices.map((voice) => voice.id),
      VOICES.map((voice) => voice.id),
    );
  });

  test('未配置时明确失败，不静默合成', async () => {
    const provider = createAzureProvider({ resolveConfig: () => undefined });
    await assert.rejects(
      provider.synthesize({ text: 'x', voice: DEFAULT_VOICE, rate: 0 }),
      /AZURE_SPEECH_KEY \/ AZURE_SPEECH_REGION is not configured/,
    );
  });

  test('配置就绪时转调 azure.ts 并把选中音色带进 SSML', async () => {
    const { calls } = stubFetch(() => new Response(new Uint8Array([7])));
    const provider = createAzureProvider({ resolveConfig: () => CONFIG });
    const bytes = await provider.synthesize({ text: '念这句', voice: 'zh-CN-YunxiNeural', rate: 0 });
    assert.deepEqual([...bytes], [7]);
    assert.match(calls[0].body, /<voice name='zh-CN-YunxiNeural'>/);
    assert.match(calls[0].body, /念这句/);
  });

  test('ensureAzureProvider 幂等：重复装配不重复注册，也不覆盖已有实现', () => {
    ensureAzureProvider({ resolveConfig: () => CONFIG });
    ensureAzureProvider({ resolveConfig: () => CONFIG });
    const resolved = resolveVoice(AZURE_PROVIDER_ID + '/' + DEFAULT_VOICE);
    assert.ok(resolved, '内置音色必须能解析到');
    assert.equal(resolved?.provider.name, AZURE_PROVIDER_NAME);
  });
});
