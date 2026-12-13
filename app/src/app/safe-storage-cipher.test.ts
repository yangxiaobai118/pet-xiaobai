/**
 * `safeStorage` 加密接缝的契约测试。
 *
 * 钉四件事：系统不支持加密时必须**明确返回 undefined**（调用方据此退回「明文 + 文件权限」）、
 * 两条异步接口都在时必须走异步（同步那两条每次调用都会打 deprecation 警告）、只有同步接口的
 * 旧 Electron 仍能工作、两条分支的密文编码逐字节一致（已存在的密钥文件换了接口也要解得开）。
 * 真实算法由 Electron 提供，这里用替身，不测密码学。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createSafeStorageCipher, SAFE_STORAGE_CIPHER_ID, type SafeStorageLike } from './safe-storage-cipher.ts';

/** 替身共用的「密文」编码：真实 Electron 两条接口也是同一个算法，只有同步/异步之别。 */
function unwrap(payload: Buffer): string {
  const text = payload.toString('utf8');
  if (!text.startsWith('dpapi:')) throw new Error('not our ciphertext');
  return text.slice(6);
}

/** 假系统加密：把明文包一层，行为上等价于「只有本机解得出」；调用序列记进 `calls`。 */
function fakeSafeStorage(available = true): SafeStorageLike & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    isAsyncEncryptionAvailable: async () => available,
    encryptString(plain: string): Buffer {
      calls.push('encrypt');
      return Buffer.from('dpapi:' + plain, 'utf8');
    },
    decryptString(payload: Buffer): string {
      calls.push('decrypt');
      return unwrap(payload);
    },
    async encryptStringAsync(plain: string): Promise<Buffer> {
      calls.push('encryptAsync');
      return Buffer.from('dpapi:' + plain, 'utf8');
    },
    async decryptStringAsync(payload: Buffer): Promise<string> {
      calls.push('decryptAsync');
      return unwrap(payload);
    },
  };
}

/** 只有已废弃同步接口的替身：模拟旧版本 Electron。 */
function syncOnlySafeStorage(): SafeStorageLike & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    isEncryptionAvailable: () => true,
    encryptString(plain: string): Buffer {
      calls.push('encrypt');
      return Buffer.from('dpapi:' + plain, 'utf8');
    },
    decryptString(payload: Buffer): string {
      calls.push('decrypt');
      return unwrap(payload);
    },
  };
}

test('异步接口成对时优先走异步：往返一致、文件头标识固定、产物仍是 base64', async () => {
  const safeStorage = fakeSafeStorage(true);
  const cipher = await createSafeStorageCipher(safeStorage);
  assert.ok(cipher);
  assert.equal(cipher.id, SAFE_STORAGE_CIPHER_ID);
  const encrypted = cipher.encrypt('{"apiKey":"sk-test"}');
  assert.ok(encrypted instanceof Promise, '两条异步接口都在时必须走异步');
  const payload = await encrypted;
  assert.equal(payload.includes('sk-test'), false, '密文里不该出现明文');
  // 编码不变：base64 解码后就是系统密钥加密的原始字节（旧文件里存的就是这个）。
  assert.equal(Buffer.from(payload, 'base64').toString('utf8'), 'dpapi:{"apiKey":"sk-test"}');
  const decrypted = cipher.decrypt(payload);
  assert.ok(decrypted instanceof Promise, '解密同样走异步');
  assert.equal(await decrypted, '{"apiKey":"sk-test"}');
  assert.deepEqual(safeStorage.calls, ['encryptAsync', 'decryptAsync'], '一条已废弃的同步接口都不许碰');
});

test('系统不支持加密（如 Linux 缺 libsecret）→ undefined，调用方退回文件权限保护', async () => {
  assert.equal(await createSafeStorageCipher(fakeSafeStorage(false)), undefined);
});

test('safeStorage 缺失或成员不齐 → undefined（非 Electron 运行时）', async () => {
  assert.equal(await createSafeStorageCipher(undefined), undefined);
  const partial = { isAsyncEncryptionAvailable: async () => true } as unknown as SafeStorageLike;
  assert.equal(await createSafeStorageCipher(partial), undefined);
});

test('探活抛错按不可用处理：宁可降级，也不假装加密', async () => {
  const throwing: SafeStorageLike = {
    isAsyncEncryptionAvailable: async () => {
      throw new Error('keychain locked');
    },
    encryptString: () => Buffer.alloc(0),
    decryptString: () => '',
  };
  assert.equal(await createSafeStorageCipher(throwing), undefined);
});

test('探测优先用异步接口：同步探测根本不调用', async () => {
  let syncProbes = 0;
  const safeStorage: SafeStorageLike = {
    ...fakeSafeStorage(true),
    isEncryptionAvailable: () => {
      syncProbes += 1;
      return false;
    },
  };
  const cipher = await createSafeStorageCipher(safeStorage);
  assert.ok(cipher, '以异步探测为准');
  assert.equal(syncProbes, 0, '有异步探测就不碰已废弃的同步探测');
});

test('异步解密回的是 { result } 对象（Electron 45.5 实测）时也能解出明文', async () => {
  // 45.5.0 的 decryptStringAsync 返回 { shouldReEncrypt, result }，不是裸字符串；
  // 直接把它当明文用会让「升级 Electron 后旧密钥全读不出来」。
  const objectShape: SafeStorageLike = {
    isAsyncEncryptionAvailable: async () => true,
    encryptString: (plain) => Buffer.from('dpapi:' + plain, 'utf8'),
    decryptString: (payload) => unwrap(payload),
    encryptStringAsync: async (plain) => Buffer.from('dpapi:' + plain, 'utf8'),
    async decryptStringAsync(payload: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }> {
      return { result: unwrap(payload), shouldReEncrypt: true };
    },
  };
  const cipher = await createSafeStorageCipher(objectShape);
  assert.ok(cipher);
  const payload = await cipher.encrypt('{"apiKey":"old"}');
  assert.equal(await cipher.decrypt(payload), '{"apiKey":"old"}');
});

test('异步解密回了不认识的形状：明确报错，不把对象当明文往下传', async () => {
  const broken: SafeStorageLike = {
    isAsyncEncryptionAvailable: async () => true,
    encryptString: (plain) => Buffer.from('dpapi:' + plain, 'utf8'),
    decryptString: (payload) => unwrap(payload),
    encryptStringAsync: async (plain) => Buffer.from('dpapi:' + plain, 'utf8'),
    decryptStringAsync: async () => ({}) as never,
  };
  const cipher = await createSafeStorageCipher(broken);
  assert.ok(cipher);
  await assert.rejects(async () => {
    await cipher.decrypt('AAAA');
  }, /no result/);
});

test('只有已废弃的同步接口时仍能用（老版本 Electron），产物与异步分支一致', async () => {
  const legacy = syncOnlySafeStorage();
  const cipher = await createSafeStorageCipher(legacy);
  assert.ok(cipher);
  assert.equal(cipher.id, SAFE_STORAGE_CIPHER_ID);
  const raw = cipher.encrypt('x');
  assert.ok(typeof raw === 'string', '回落同步：返回值直接可用，不是 Promise');
  assert.equal(await cipher.decrypt(raw), 'x');

  // 同一份明文在两条分支上得到逐字节相同的密文：新旧版本写出的文件可以互相解。
  const modern = await createSafeStorageCipher(fakeSafeStorage(true));
  assert.ok(modern);
  assert.equal(await modern.encrypt('x'), raw, '异步产物与同步产物逐字节相同');
});

test('旧文件仍可解：同步接口（旧 Electron）写下的 payload，异步实现解得开，反之亦然', async () => {
  const legacy = await createSafeStorageCipher(syncOnlySafeStorage());
  const modern = await createSafeStorageCipher(fakeSafeStorage(true));
  assert.ok(legacy);
  assert.ok(modern);
  // 上一版写进文件的 data（base64）→ 新版异步实现必须原样解回。
  const oldPayload = await legacy.encrypt('{"apiKey":"old"}');
  assert.equal(await modern.decrypt(oldPayload), '{"apiKey":"old"}');
  // 反向同理：新版写出的 payload 退回旧版也读得懂（回滚场景）。
  const newPayload = await modern.encrypt('{"apiKey":"new"}');
  assert.equal(await legacy.decrypt(newPayload), '{"apiKey":"new"}');
});

test('只有一半异步接口时回落同步：成对才算数，不猜也不崩', async () => {
  const partial: SafeStorageLike = {
    isAsyncEncryptionAvailable: async () => true,
    encryptString: (plain) => Buffer.from('dpapi:' + plain, 'utf8'),
    decryptString: (payload) => unwrap(payload),
    encryptStringAsync: async (plain) => Buffer.from('dpapi:' + plain, 'utf8'),
  };
  const cipher = await createSafeStorageCipher(partial);
  assert.ok(cipher);
  const encrypted = cipher.encrypt('x');
  assert.ok(typeof encrypted === 'string', '异步不成对 → 回落同步');
  assert.equal(await cipher.decrypt(encrypted), 'x');
});
