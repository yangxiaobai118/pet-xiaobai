/**
 * `safeStorage` 加密接缝的契约测试。
 *
 * 钉两件事：系统不支持加密时必须**明确返回 undefined**（调用方据此退回「明文 + 文件权限」），
 * 可用时能原样往返且文件头标识稳定。真实算法由 Electron 提供，这里用替身，不测密码学。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createSafeStorageCipher, SAFE_STORAGE_CIPHER_ID, type SafeStorageLike } from './safe-storage-cipher.ts';

/** 假系统加密：把明文包一层再 base64，行为上等价于「只有本机解得出」。 */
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
      const text = payload.toString('utf8');
      if (!text.startsWith('dpapi:')) throw new Error('not our ciphertext');
      return text.slice(6);
    },
  };
}

test('系统支持加密时：往返一致，文件头标识固定', async () => {
  const safeStorage = fakeSafeStorage(true);
  const cipher = await createSafeStorageCipher(safeStorage);
  assert.ok(cipher);
  assert.equal(cipher.id, SAFE_STORAGE_CIPHER_ID);
  const encrypted = cipher.encrypt('{"apiKey":"sk-test"}');
  assert.equal(encrypted.includes('sk-test'), false, '密文里不该出现明文');
  assert.equal(cipher.decrypt(encrypted), '{"apiKey":"sk-test"}');
  assert.deepEqual(safeStorage.calls, ['encrypt', 'decrypt']);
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

test('只有已废弃的同步接口时仍能用（老版本 Electron）', async () => {
  const legacy: SafeStorageLike = {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from('dpapi:' + plain, 'utf8'),
    decryptString: (payload) => payload.toString('utf8').replace(/^dpapi:/, ''),
  };
  const cipher = await createSafeStorageCipher(legacy);
  assert.ok(cipher);
  assert.equal(cipher.decrypt(cipher.encrypt('x')), 'x');
});
