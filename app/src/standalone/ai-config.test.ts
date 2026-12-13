import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SecretStorageError, writeAiSettings, type SecretCipher } from './ai-storage.ts';
import {
  createAiConfig,
  DEFAULT_AI_SETTINGS,
  migrateLegacySettings,
  persistedSettings,
  validateSettings,
} from './ai-config.ts';

/** 一份「自定义服务商」的完整配置，用作各用例的基线。 */
const configured = {
  service: 'custom' as const,
  keys: { CUSTOM_API_KEY: 'test-secret' },
  profiles: {
    custom: { protocol: 'openai-compatible' as const, baseUrl: 'https://example.test/v1', model: 'chosen-model' },
  },
};

test('validates safe endpoints and explicit configuration with fixed redacted errors', () => {
  for (const baseUrl of [
    'ftp://example.test',
    'https://u:p@example.test',
    'https://example.test/?key=secret',
    'https://example.test/#secret',
    'javascript:alert(1)',
    'https://example.test\\v1',
  ]) {
    assert.throws(
      () => validateSettings({ profiles: { custom: { ...configured.profiles.custom, baseUrl } } }, DEFAULT_AI_SETTINGS),
      /^Error: Invalid standalone AI settings\.$/,
    );
  }
  for (const baseUrl of [
    'http://192.168.1.100:8000/v1',
    'http://localhost:1234/v1',
    'http://127.0.0.1:8080',
    'http://[::1]:8080',
    'https://example.test/v1',
  ]) {
    assert.equal(
      validateSettings({ profiles: { custom: { ...configured.profiles.custom, baseUrl } } }, DEFAULT_AI_SETTINGS)
        .baseUrl,
      baseUrl,
    );
  }
  // 配置填一半是允许保存的：它只是暂时不可用，不该连保存都拒绝。
  assert.equal(
    validateSettings({ profiles: { custom: { ...configured.profiles.custom, model: '' } } }, DEFAULT_AI_SETTINGS).model,
    '',
  );
  for (const patch of [
    { timeoutMs: 60001 },
    { whisperIntervalSec: 59 },
    { maxTokens: 100000 },
    { hasKey: true },
    { keys: { CUSTOM_API_KEY: 'bad\nkey' } },
    { profiles: { nope: { protocol: 'openai-compatible', baseUrl: '', model: '' } } },
  ]) {
    assert.throws(
      () => validateSettings({ ...configured, ...patch }, DEFAULT_AI_SETTINGS),
      /Invalid standalone AI settings/,
    );
  }
});

test('服务商：默认自定义，内置三家的协议与地址由名录回填，未知值拒绝', () => {
  assert.equal(DEFAULT_AI_SETTINGS.service, 'custom');
  assert.equal(DEFAULT_AI_SETTINGS.baseUrl, '', '自定义默认没有地址');
  for (const [service, baseUrl] of [
    ['deepseek-official', 'https://api.deepseek.com'],
    ['opencode-go', 'https://opencode.ai/inference/go/openai/v1'],
    ['commandcode', 'https://api.commandcode.ai/provider/v1'],
  ] as const) {
    const next = validateSettings({ service }, DEFAULT_AI_SETTINGS);
    assert.equal(next.service, service);
    assert.equal(next.baseUrl, baseUrl, `${service} 的地址应来自名录`);
    assert.equal(next.protocol, 'openai-compatible');
  }
  for (const service of ['deepseek-account', 'openai', 'DEEPSEEK-OFFICIAL', '']) {
    assert.throws(() => validateSettings({ service }, DEFAULT_AI_SETTINGS), /Invalid standalone AI settings/);
  }
});

test('密钥按服务分栏：换服务不覆盖别家，切回来还是原来那把', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pet-ai-keys-'));
  try {
    const store = await createAiConfig(home);
    const saved = await store.save({ keys: { CUSTOM_API_KEY: 'custom-key' }, profiles: configured.profiles });
    assert.equal(saved.hasKey, true);
    assert.deepEqual(saved.savedKeys, ['CUSTOM_API_KEY']);
    assert.equal(store.current().apiKey, 'custom-key');

    await store.save({ service: 'deepseek-official', keys: { DEEPSEEK_API_KEY: 'ds-key' } });
    assert.equal(store.current().apiKey, 'ds-key', '当前服务商换成 DeepSeek');
    assert.deepEqual(store.publicSettings().savedKeys.sort(), ['CUSTOM_API_KEY', 'DEEPSEEK_API_KEY']);

    // 切回自定义：那把还在，没被 DeepSeek 的写入冲掉
    await store.save({ service: 'custom' });
    assert.equal(store.current().apiKey, 'custom-key');
    assert.equal(store.current().baseUrl, 'https://example.test/v1');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('profile 按服务分栏：地址与模型各自保留，换服务不互相污染', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pet-ai-profiles-'));
  try {
    const store = await createAiConfig(home);
    await store.save({
      service: 'custom',
      profiles: { custom: { protocol: 'anthropic', baseUrl: 'https://mine.test/v1', model: 'mine' } },
    });
    await store.save({
      service: 'opencode-go',
      profiles: { 'opencode-go': { protocol: 'openai-compatible', baseUrl: 'https://opencode.test/v1', model: 'go' } },
    });
    assert.equal(store.current().baseUrl, 'https://opencode.test/v1');
    assert.equal(store.current().protocol, 'openai-compatible');
    // DeepSeek 没被碰过，仍是名录里的默认值
    assert.equal(store.publicSettings().profiles['deepseek-official'].baseUrl, 'https://api.deepseek.com');
    await store.save({ service: 'custom' });
    assert.equal(store.current().baseUrl, 'https://mine.test/v1');
    assert.equal(store.current().protocol, 'anthropic');
    assert.equal(store.current().model, 'mine');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('旧配置迁移：地址命中某家就认那家，否则保留自定义且对话不变', () => {
  const legacy = {
    protocol: 'openai-compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    apiKey: 'legacy-secret',
    balanceProvider: 'deepseek-official',
    enabled: true,
  };
  const migrated = migrateLegacySettings(legacy) as Record<string, unknown>;
  assert.equal(migrated.service, 'deepseek-official');
  assert.equal('balanceProvider' in migrated, false, '旧字段必须丢掉');
  assert.equal('apiKey' in migrated, false, '统一密钥搬进分栏');
  assert.deepEqual(migrated.keys, {
    DEEPSEEK_API_KEY: 'legacy-secret',
    OPENCODE_GO_API_KEY: '',
    COMMANDCODE_API_KEY: '',
    CUSTOM_API_KEY: '',
  });
  assert.equal((migrated.profiles as Record<string, { model: string }>)['deepseek-official'].model, 'deepseek-chat');

  const custom = migrateLegacySettings({ ...legacy, baseUrl: 'https://relay.test/v1' }) as Record<string, unknown>;
  assert.equal(custom.service, 'custom', '地址不是任何一家，保持自定义');
  assert.equal((custom.profiles as Record<string, { baseUrl: string }>).custom.baseUrl, 'https://relay.test/v1');

  // 已经迁移过的文件原样返回，不会二次搬家
  assert.deepEqual(migrateLegacySettings({ keys: {}, profiles: {}, service: 'custom' }), {
    keys: {},
    profiles: {},
    service: 'custom',
  });
});

test('语音密钥独立于对话密钥：单独保存、单独清空、互不影响', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pet-ai-speech-'));
  try {
    const store = await createAiConfig(home);
    assert.equal(store.publicSettings().hasDeepseekKey, false, '默认没有语音密钥');
    const saved = await store.save({ ...configured, deepseekApiKey: 'speech-secret' });
    assert.equal(saved.hasDeepseekKey, true);
    assert.equal('deepseekApiKey' in saved, false, '密钥不回显');
    // 清对话密钥不能连语音那把一起清掉：两者是给不同服务用的
    assert.equal((await store.save({ clearKey: true })).hasDeepseekKey, true);
    assert.equal(store.current().deepseekApiKey, 'speech-secret');
    assert.equal(store.current().apiKey, '', '当前是自定义服务商，清的就是它那栏');
    // 清语音密钥同样不动对话密钥
    await store.save({ keys: { CUSTOM_API_KEY: 'talk-secret' } });
    assert.equal((await store.save({ clearDeepseekKey: true })).hasDeepseekKey, false);
    assert.equal(store.current().deepseekApiKey, '');
    assert.equal(store.current().apiKey, 'talk-secret');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('Azure 配置：密钥不回显、区域回显、可单独清空，重载后仍在', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pet-ai-azure-'));
  try {
    const store = await createAiConfig(home);
    assert.equal(store.publicSettings().hasAzureSpeechKey, false, '默认没有 Azure 密钥');
    assert.equal(store.publicSettings().azureSpeechRegion, '', '默认没有区域');

    const saved = await store.save({ ...configured, azureSpeechKey: 'azure-secret', azureSpeechRegion: 'eastasia' });
    assert.equal(saved.hasAzureSpeechKey, true);
    assert.equal('azureSpeechKey' in saved, false, '密钥不回显');
    assert.equal(saved.azureSpeechRegion, 'eastasia', '区域不是秘密，随设置回显');

    // 只改区域：密钥不被空串覆盖
    const regionOnly = await store.save({ azureSpeechRegion: 'chinaeast2' });
    assert.equal(regionOnly.azureSpeechRegion, 'chinaeast2');
    assert.equal(store.current().azureSpeechKey, 'azure-secret');

    // 只改密钥：区域同样保留
    await store.save({ azureSpeechKey: 'azure-secret-2' });
    assert.equal(store.current().azureSpeechRegion, 'chinaeast2');
    assert.equal(store.current().azureSpeechKey, 'azure-secret-2');

    // 重载（新进程视角）后两项都还在
    const reloaded = await createAiConfig(home);
    assert.equal(reloaded.current().azureSpeechKey, 'azure-secret-2');
    assert.equal(reloaded.publicSettings().azureSpeechRegion, 'chinaeast2');

    // 清密钥不动区域与对话密钥
    await store.save({ keys: { CUSTOM_API_KEY: 'talk-secret' } });
    const cleared = await store.save({ clearAzureSpeechKey: true });
    assert.equal(cleared.hasAzureSpeechKey, false);
    assert.equal(cleared.azureSpeechRegion, 'chinaeast2');
    assert.equal(store.current().apiKey, 'talk-secret');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('Azure 区域名非法时拒绝保存（避免拿它拼出畸形端点）', () => {
  for (const region of ['EastAsia', 'east asia', 'east/asia', '1asia', '-asia']) {
    assert.throws(
      () => validateSettings({ azureSpeechRegion: region }, DEFAULT_AI_SETTINGS),
      /Invalid standalone AI settings/,
      `region=${region} 应该被拒绝`,
    );
  }
});

test('旧配置文件没有 Azure 字段时按未设置加载（strict 校验不能整个拒掉）', () => {
  const legacy = {
    ...persistedSettings(DEFAULT_AI_SETTINGS),
  } as Record<string, unknown>;
  delete legacy.azureSpeechKey;
  delete legacy.azureSpeechRegion;
  const loaded = validateSettings(legacy, DEFAULT_AI_SETTINGS);
  assert.equal(loaded.azureSpeechKey, '');
  assert.equal(loaded.azureSpeechRegion, '');
});

test('清空与写入同时出现时拒绝，意图不明', () => {
  assert.throws(
    () => validateSettings({ clearKey: true, keys: { CUSTOM_API_KEY: 'x' } }, DEFAULT_AI_SETTINGS),
    /Invalid standalone AI settings/,
  );
  assert.throws(
    () => validateSettings({ clearDeepseekKey: true, deepseekApiKey: 'x' }, DEFAULT_AI_SETTINGS),
    /Invalid standalone AI settings/,
  );
  assert.throws(
    () => validateSettings({ clearAzureSpeechKey: true, azureSpeechKey: 'x' }, DEFAULT_AI_SETTINGS),
    /Invalid standalone AI settings/,
  );
});

test('persists only in isolated home, redacts keys, supports keep and clear, reloads offline', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pet-ai-'));
  try {
    const store = await createAiConfig(home);
    assert.equal(store.publicSettings().hasKey, false);
    const saved = await store.save(configured);
    assert.equal(saved.hasKey, true);
    assert.equal('apiKey' in saved, false);
    assert.equal('profiles' in saved, true, 'profile 不是密钥，可以回传');
    assert.equal(saved.maxTokens, 1024);
    assert.equal(saved.whisperIntervalSec, 300);
    // 空串表示「这次没填」，保留已存的那把
    assert.equal((await store.save({ keys: { CUSTOM_API_KEY: '' }, automaticWhispers: true })).hasKey, true);
    assert.equal((await createAiConfig(home)).publicSettings().model, 'chosen-model');
    const raw = readFileSync(join(home, 'pet-xiaobai', 'standalone-ai.json'), 'utf8');
    assert.match(raw, /test-secret/);
    assert.equal(raw.includes('"apiKey"'), false, '落盘只存分栏，不存派生字段');
    // 启用位只为旧文件保留：无论传什么，落盘一律为 true，对外视图也不再暴露。
    const forced = await store.save({ enabled: false });
    assert.equal('enabled' in forced, false);
    assert.match(readFileSync(join(home, 'pet-xiaobai', 'standalone-ai.json'), 'utf8'), /"enabled":true/);
    assert.equal((await store.save({ clearKey: true })).hasKey, false);
    assert.equal((await createAiConfig(home)).publicSettings().hasKey, false);
    writeFileSync(join(home, 'pet-xiaobai', 'standalone-ai.json'), '{broken');
    // 坏内容现在是分好类的失败：调用方据此给可操作提示，且提示里不含文件内容。
    await assert.rejects(
      createAiConfig(home),
      (error: unknown) => error instanceof SecretStorageError && error.failure === 'invalid-content',
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

/** 测试用「加密」：只看行为契约，真实实现是 Electron safeStorage。 */
const testCipher: SecretCipher = {
  id: 'test-cipher-v1',
  encrypt: (plain) => Buffer.from('enc:' + plain, 'utf8').toString('base64'),
  decrypt: (payload) => {
    const text = Buffer.from(payload, 'base64').toString('utf8');
    if (!text.startsWith('enc:')) throw new Error('bad payload');
    return text.slice(4);
  },
};

/** 同一套「加密」，只是两个方向都返回 Promise：钉住 Promise 形式的接缝也不破坏落盘格式。 */
const asyncTestCipher: SecretCipher = {
  id: 'test-cipher-v1',
  encrypt: async (plain) => Buffer.from('enc:' + plain, 'utf8').toString('base64'),
  async decrypt(payload) {
    const text = Buffer.from(payload, 'base64').toString('utf8');
    if (!text.startsWith('enc:')) throw new Error('bad payload');
    return text.slice(4);
  },
};

test('有 cipher 时落盘为密文；旧的明文文件在加载时自动改写为密文且内容不变', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pet-ai-cipher-'));
  try {
    const path = join(home, 'pet-xiaobai', 'standalone-ai.json');
    // 升级前的形态：明文文件（CLI 写的，或有 cipher 之前的版本写的）
    await writeAiSettings(home, { ...persistedSettings(DEFAULT_AI_SETTINGS), deepseekApiKey: 'plain-speech' });
    assert.match(readFileSync(path, 'utf8'), /plain-speech/, '前置：这份文件此刻确实是明文');

    const store = await createAiConfig(home, testCipher);
    assert.equal(store.publicSettings().hasDeepseekKey, true, '迁移不能丢配置');
    const migrated = readFileSync(path, 'utf8');
    assert.equal(migrated.includes('plain-speech'), false, '加载即改写为密文');
    assert.equal((JSON.parse(migrated) as { format?: unknown }).format, 'pet-xiaobai-secret');

    await store.save({ azureSpeechKey: 'azure-secret' });
    assert.equal(readFileSync(path, 'utf8').includes('azure-secret'), false, '保存同样写密文');
    assert.equal((await createAiConfig(home, testCipher)).current().azureSpeechKey, 'azure-secret', '重载能解回');

    // 同一份密文文件在没有 cipher 的形态（独立 CLI）下必须明确失败，而不是当成空配置
    await assert.rejects(
      createAiConfig(home),
      (error: unknown) => error instanceof SecretStorageError && error.failure === 'needs-cipher',
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('异步 cipher：加载迁移/保存/重载都等加密兑现，落盘格式与同步实现互通', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pet-ai-async-cipher-'));
  try {
    const path = join(home, 'pet-xiaobai', 'standalone-ai.json');
    // 前置：升级前的明文文件（还没有 cipher 的版本写的）
    await writeAiSettings(home, { ...persistedSettings(DEFAULT_AI_SETTINGS), deepseekApiKey: 'plain-speech' });
    assert.match(readFileSync(path, 'utf8'), /plain-speech/, '前置：这份文件此刻确实是明文');

    // 工厂是 async 的：返回时迁移写回必须已经落盘完成，否则这里读到的是明文。
    const store = await createAiConfig(home, asyncTestCipher);
    assert.equal(store.publicSettings().hasDeepseekKey, true, '迁移不能丢配置');
    const migrated = readFileSync(path, 'utf8');
    assert.equal(migrated.includes('plain-speech'), false, '加载即改写为密文，不等后续操作');
    assert.equal((JSON.parse(migrated) as { cipher?: unknown }).cipher, 'test-cipher-v1', 'cipher 标识不变');

    await store.save({ azureSpeechKey: 'azure-secret' });
    assert.equal(readFileSync(path, 'utf8').includes('azure-secret'), false, '保存同样写密文');
    // 异步接口写出的文件，同步 cipher 也解得出：格式与编码没被异步化改掉。
    const reloaded = await createAiConfig(home, testCipher);
    assert.equal(reloaded.current().azureSpeechKey, 'azure-secret');
    assert.equal(reloaded.publicSettings().hasDeepseekKey, true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('旧配置文件缺后加字段：铺默认值后仍可读，不因 strict 校验整体失败', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pet-ai-legacy-'));
  try {
    mkdirSync(join(home, 'pet-xiaobai'), { recursive: true });
    // 升级前的落盘形状：没有 service / keys / profiles，也没有 balanceProvider。
    writeFileSync(
      join(home, 'pet-xiaobai', 'standalone-ai.json'),
      JSON.stringify({
        protocol: 'openai-compatible',
        baseUrl: 'https://example.test/v1',
        model: 'legacy-model',
        apiKey: 'legacy-secret',
        enabled: true,
        automaticWhispers: false,
        whisperIntervalSec: 300,
        maxTokens: 1024,
        timeoutMs: 30000,
      }),
    );
    const store = await createAiConfig(home);
    assert.equal(store.publicSettings().model, 'legacy-model');
    assert.equal(store.publicSettings().hasKey, true);
    assert.equal(store.publicSettings().service, 'custom', '地址不是内置三家，保持自定义');
    assert.equal(store.current().baseUrl, 'https://example.test/v1');
    assert.deepEqual(store.publicSettings().profiles['deepseek-official'], {
      protocol: 'openai-compatible',
      baseUrl: 'https://api.deepseek.com',
      model: '',
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
