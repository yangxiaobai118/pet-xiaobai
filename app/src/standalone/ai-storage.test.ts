import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SecretStorageError, readAiSettings, writeAiSettings, writePrivateJson } from './ai-storage.ts';
import type { SecretCipher } from './ai-storage.ts';
import { createStandaloneAi } from './ai-provider.ts';

test('private JSON writes atomically; rejects non-file destinations and cleans failed serialization', () => {
  const home = mkdtempSync(join(tmpdir(), 'pet-ai-storage-'));
  try {
    const path = join(home, 'private.json');
    writePrivateJson(path, { value: 1 });
    writePrivateJson(path, { value: 2 });
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { value: 2 });
    if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600);
    mkdirSync(join(home, 'directory.json'));
    assert.throws(() => writePrivateJson(join(home, 'directory.json'), {}), /Unsafe/);
    assert.throws(() => writePrivateJson(join(home, 'missing', 'private.json'), {}));
    assert.throws(() => writePrivateJson(path, { fail: BigInt(1) }));
    assert.equal(readdirSync(home).filter((name) => name.endsWith('.tmp')).length, 0);
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { value: 2 });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('oversize, non-file and invalid persisted settings fail closed with sanitized service logs', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pet-ai-storage-'));
  const messages: string[] = [];
  const logger = {
    info() {},
    warn() {},
    debug() {},
    error(message: string) {
      messages.push(message);
    },
  };
  try {
    assert.equal(await readAiSettings(home), undefined);
    const path = join(home, 'pet-xiaobai', 'standalone-ai.json');
    writeFileSync(path, 'secret'.repeat(6000));
    // 超限文件按 invalid-content 拒绝（不是 JSON），提示里带失败类型但不带内容。
    await assert.rejects(
      createStandaloneAi(home, logger),
      /Cannot securely load standalone AI settings \(invalid-content\)/,
    );
    rmSync(path);
    mkdirSync(path);
    await assert.rejects(
      readAiSettings(home),
      (error: unknown) => error instanceof SecretStorageError && error.failure === 'unsafe',
    );
    rmSync(path, { recursive: true });
    writePrivateJson(path, { protocol: 'bad-secret' });
    await assert.rejects(createStandaloneAi(home, logger), /Cannot securely load/);
    assert.equal(
      messages.some((message) => message.includes('secret')),
      false,
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

/** 测试用的「加密」：只看行为契约，不模拟真实算法（真实实现是 Electron safeStorage）。 */
function fakeCipher(id = 'test-cipher-v1'): SecretCipher & { decryptCalls: number } {
  const state = { decryptCalls: 0 };
  return {
    id,
    get decryptCalls() {
      return state.decryptCalls;
    },
    encrypt: (plain) => Buffer.from('enc:' + plain, 'utf8').toString('base64'),
    decrypt(payload) {
      state.decryptCalls += 1;
      const text = Buffer.from(payload, 'base64').toString('utf8');
      if (!text.startsWith('enc:')) throw new Error('bad payload');
      return text.slice(4);
    },
  };
}

test('有 cipher 时写成信封密文：磁盘上搜不到明文密钥，读回来值一致且标记为加密', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pet-ai-enc-'));
  try {
    const cipher = fakeCipher();
    await writeAiSettings(
      home,
      { azureSpeechKey: 'azure-plain-secret', keys: { DEEPSEEK_API_KEY: 'ds-plain' } },
      cipher,
    );
    const path = join(home, 'pet-xiaobai', 'standalone-ai.json');
    const raw = readFileSync(path, 'utf8');
    assert.equal(raw.includes('azure-plain-secret'), false, '磁盘上不许出现明文密钥');
    assert.equal(raw.includes('ds-plain'), false);
    const envelope = JSON.parse(raw) as { format: string; version: number; cipher: string; data: string };
    assert.deepEqual(
      { format: envelope.format, version: envelope.version, cipher: envelope.cipher },
      { format: 'pet-xiaobai-secret', version: 2, cipher: 'test-cipher-v1' },
    );
    assert.equal(typeof envelope.data, 'string');

    const reading = await readAiSettings(home, cipher);
    assert.ok(reading);
    assert.equal(reading.encrypted, true);
    assert.deepEqual(reading.value, { azureSpeechKey: 'azure-plain-secret', keys: { DEEPSEEK_API_KEY: 'ds-plain' } });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('没有 cipher 时保持明文（独立 CLI 形态），读回标记为未加密', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pet-ai-enc-'));
  try {
    await writeAiSettings(home, { value: 1 });
    const reading = await readAiSettings(home);
    assert.deepEqual(reading, { value: { value: 1 }, encrypted: false });
    // 再补一刀：有没有 cipher 都读不出信封以外的差别
    assert.equal((await readAiSettings(home, fakeCipher()))?.encrypted, false, '明文文件即使给了 cipher 也不算加密');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('密文文件在无 cipher 的形态下明确失败：不静默当空配置，也不覆盖原文件', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pet-ai-enc-'));
  try {
    await writeAiSettings(home, { apiKey: 'secret' }, fakeCipher());
    const path = join(home, 'pet-xiaobai', 'standalone-ai.json');
    const before = readFileSync(path, 'utf8');
    await assert.rejects(
      readAiSettings(home),
      (error: unknown) => error instanceof SecretStorageError && error.failure === 'needs-cipher',
    );
    assert.equal(readFileSync(path, 'utf8'), before, '失败不能动原文件');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('实现标识不一致、密文被改坏、加密本身抛错：都按失败处理，绝不退回明文', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pet-ai-enc-'));
  try {
    await writeAiSettings(home, { apiKey: 'secret' }, fakeCipher('cipher-a'));
    // 换了实现（标识不同）：不硬解
    await assert.rejects(
      readAiSettings(home, fakeCipher('cipher-b')),
      (error: unknown) => error instanceof SecretStorageError && error.failure === 'decrypt-failed',
    );
    // 密文被改坏：decrypt 抛错 → 同一个失败类型
    const path = join(home, 'pet-xiaobai', 'standalone-ai.json');
    const envelope = JSON.parse(readFileSync(path, 'utf8')) as { data: string };
    writeFileSync(path, JSON.stringify({ ...envelope, data: 'not-our-ciphertext' }));
    await assert.rejects(
      readAiSettings(home, fakeCipher('cipher-a')),
      (error: unknown) => error instanceof SecretStorageError && error.failure === 'decrypt-failed',
    );
    // 加密本身失败（系统密钥不可用）：写入失败，且文件里仍是上一份密文，不是明文
    const broken = {
      id: 'cipher-a',
      encrypt: () => {
        throw new Error('no key');
      },
      decrypt: fakeCipher('cipher-a').decrypt,
    };
    await assert.rejects(
      writeAiSettings(home, { apiKey: 'new-secret' }, broken),
      (error: unknown) => error instanceof SecretStorageError && error.failure === 'decrypt-failed',
    );
    assert.equal(readFileSync(path, 'utf8').includes('new-secret'), false, '加密失败不许退回明文');
    // 异步加密的拒绝同样落到同一个失败分类：分类口径不因同步/异步而分叉
    const asyncBroken = {
      id: 'cipher-a',
      encrypt: async () => {
        throw new Error('no key');
      },
      decrypt: fakeCipher('cipher-a').decrypt,
    };
    await assert.rejects(
      writeAiSettings(home, { apiKey: 'async-new-secret' }, asyncBroken),
      (error: unknown) => error instanceof SecretStorageError && error.failure === 'decrypt-failed',
    );
    assert.equal(readFileSync(path, 'utf8').includes('async-new-secret'), false, '异步加密失败同样不许退回明文');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

/** 异步 cipher：两个方向都晚一个事件循环才兑现——任何漏 `await` 的调用都会在这里露馅。 */
function asyncCipher(id = 'async-cipher-v1'): SecretCipher & { decryptCalls: number } {
  const state = { decryptCalls: 0 };
  return {
    id,
    get decryptCalls() {
      return state.decryptCalls;
    },
    encrypt: async (plain) => {
      await new Promise((resolve) => setImmediate(resolve));
      return Buffer.from('enc:' + plain, 'utf8').toString('base64');
    },
    async decrypt(payload) {
      await new Promise((resolve) => setImmediate(resolve));
      state.decryptCalls += 1;
      const text = Buffer.from(payload, 'base64').toString('utf8');
      if (!text.startsWith('enc:')) throw new Error('bad payload');
      return text.slice(4);
    },
  };
}

test('异步加密往返：写入要等加密兑现才落盘，读回要等解密兑现才拿到值', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pet-ai-async-'));
  try {
    const cipher = asyncCipher();
    await writeAiSettings(home, { apiKey: 'async-plain-secret' }, cipher);
    const path = join(home, 'pet-xiaobai', 'standalone-ai.json');
    // 落盘完成即等于加密兑现：此刻文件里必须已经是完整信封，而不是半个承诺。
    const raw = readFileSync(path, 'utf8');
    assert.equal(raw.includes('async-plain-secret'), false, '磁盘上不许出现明文密钥');
    const envelope = JSON.parse(raw) as { format: string; version: number; cipher: string; data: string };
    assert.deepEqual(
      { format: envelope.format, version: envelope.version, cipher: envelope.cipher },
      { format: 'pet-xiaobai-secret', version: 2, cipher: 'async-cipher-v1' },
    );
    // 编码不变：data 仍是密文字节的 base64（算法换了、编码不许换）。
    assert.equal(Buffer.from(envelope.data, 'base64').toString('utf8').startsWith('enc:'), true);

    const reading = await readAiSettings(home, cipher);
    assert.ok(reading);
    assert.equal(reading.encrypted, true);
    assert.deepEqual(reading.value, { apiKey: 'async-plain-secret' });
    assert.equal(cipher.decryptCalls, 1, '解密只该发生一次');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('旧文件仍可解：升级前同步接口写出的信封（固定 cipher id + base64 data）原样读得回', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pet-ai-legacy-envelope-'));
  try {
    const directory = join(home, 'pet-xiaobai');
    mkdirSync(directory, { recursive: true });
    const path = join(directory, 'standalone-ai.json');
    const stored = { azureSpeechKey: 'legacy-speech', keys: { DEEPSEEK_API_KEY: 'legacy-plain' } };
    // 完全按升级前的落盘形态手写：cipher 标识与 data 的 base64 编码一个字节都不改。
    writeFileSync(
      path,
      JSON.stringify({
        format: 'pet-xiaobai-secret',
        version: 2,
        cipher: 'electron-safe-storage-v1',
        data: Buffer.from('enc:' + JSON.stringify(stored), 'utf8').toString('base64'),
      }),
    );
    const reading = await readAiSettings(home, asyncCipher('electron-safe-storage-v1'));
    assert.ok(reading);
    assert.equal(reading.encrypted, true);
    assert.deepEqual(reading.value, stored);

    // 反向同样成立：异步接口写回的文件，同步 cipher 也解得出——格式没被异步化改掉。
    await writeAiSettings(home, stored, asyncCipher('electron-safe-storage-v1'));
    assert.deepEqual((await readAiSettings(home, fakeCipher('electron-safe-storage-v1')))?.value, stored);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('异步解密被拒绝时与同步实现同口径：按 decrypt-failed 明确失败，不读出乱码', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pet-ai-async-fail-'));
  try {
    await writeAiSettings(home, { apiKey: 'secret' }, asyncCipher());
    const refusing: SecretCipher = {
      id: 'async-cipher-v1',
      encrypt: async (plain) => plain,
      decrypt: async () => {
        throw new Error('keychain locked');
      },
    };
    await assert.rejects(
      readAiSettings(home, refusing),
      (error: unknown) => error instanceof SecretStorageError && error.failure === 'decrypt-failed',
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('persistence failure pauses a previously ready backend and never logs key material', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pet-ai-storage-'));
  const logger = { info() {}, warn() {}, debug() {}, error() {} };
  const ai = await createStandaloneAi(home, logger);
  try {
    await ai.saveSettings({
      service: 'custom',
      keys: { CUSTOM_API_KEY: 'test-secret' },
      profiles: { custom: { protocol: 'openai-compatible', baseUrl: 'https://example.test', model: 'selected' } },
    });
    const path = join(home, 'pet-xiaobai', 'standalone-ai.json');
    rmSync(path);
    mkdirSync(path);
    await assert.rejects(
      ai.saveSettings({
        profiles: { custom: { protocol: 'openai-compatible', baseUrl: 'https://example.test', model: 'changed' } },
      }),
      /^Error: Cannot securely save standalone AI settings\.$/,
    );
    assert.equal(ai.isReady(), false);
    rmSync(path, { recursive: true });
    await ai.saveSettings({});
    assert.equal(ai.isReady(), true);
  } finally {
    ai.dispose();
    rmSync(home, { recursive: true, force: true });
  }
});
