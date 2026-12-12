/**
 * 用 Electron 的 `safeStorage` 给密钥文件加密的接缝实现（Windows 走 DPAPI，macOS 走 Keychain，
 * Linux 走 libsecret / kwallet）。
 *
 * 为什么单独一层：`safeStorage` 只在 Electron 主进程可用，而设置存储还要在纯 Node 的独立
 * CLI 与单测里跑。这里把「怎么加密」收成一个可注入对象（见 `standalone/ai-storage.ts` 的
 * `SecretCipher`），既让 Electron 形态拿到系统级密钥保护，又不把 Electron 拖进存储层。
 *
 * 必须始终成立：只有在 `isEncryptionAvailable()` 为真时才返回实现；任何异常都按「不可用」
 * 处理——宁可降级成「明文 + 文件权限」，也不要在没有系统密钥的机器上假装加密。
 * @module pet-xiaobai/src/app/safe-storage-cipher
 */
import type { SecretCipher } from '../standalone/ai-storage.ts';

/** 只声明用到的成员：`electron` 不是本包依赖，静态 import 会让 tsc 找不到类型。 */
export interface SafeStorageLike {
  /**
   * 系统是否真的能加密。Electron 45 起这个同步 API 已废弃，优先用下面的异步版本。
   * @deprecated 用 `isAsyncEncryptionAvailable`。
   */
  isEncryptionAvailable?(): boolean;
  /** 异步探测（Electron 45+）：避免每次启动都打一条 deprecation 警告。 */
  isAsyncEncryptionAvailable?(): Promise<boolean>;
  /** 用系统密钥加密并返回密文字节。 */
  encryptString(plain: string): Buffer;
  /** 解密 {@link SafeStorageLike.encryptString} 的产物。 */
  decryptString(payload: Buffer): string;
}

/** 写进密钥文件头的实现标识：换算法时改它，旧文件会按「解不开」明确失败而不是读出乱码。 */
export const SAFE_STORAGE_CIPHER_ID = 'electron-safe-storage-v1';

/**
 * 造一个基于 `safeStorage` 的加密实现。
 *
 * 探测顺序：优先 Electron 45+ 的异步接口，其次已废弃的同步接口——同步那条每次启动都会打
 * 一条 deprecation 警告，产品日志里不该有它。两条都不可用（或探测抛错）时返回 undefined，
 * 调用方据此退回「明文 + 文件权限」。
 *
 * @param safeStorage - Electron 的 `safeStorage`（可能缺失：非 Electron 运行时）。
 * @returns 可用的加密实现；系统不支持加密或调用抛错时返回 undefined。
 */
export async function createSafeStorageCipher(
  safeStorage: SafeStorageLike | undefined,
): Promise<SecretCipher | undefined> {
  if (safeStorage === undefined || safeStorage === null) return undefined;
  if (typeof safeStorage.encryptString !== 'function' || typeof safeStorage.decryptString !== 'function') {
    return undefined;
  }
  let available = false;
  try {
    if (typeof safeStorage.isAsyncEncryptionAvailable === 'function') {
      available = await safeStorage.isAsyncEncryptionAvailable();
    } else if (typeof safeStorage.isEncryptionAvailable === 'function') {
      available = safeStorage.isEncryptionAvailable();
    }
  } catch {
    return undefined;
  }
  if (!available) return undefined;
  return {
    id: SAFE_STORAGE_CIPHER_ID,
    // base64 只是为了能放进 JSON：密文本身仍是系统密钥加密后的字节。
    encrypt: (plain) => safeStorage.encryptString(plain).toString('base64'),
    decrypt: (payload) => safeStorage.decryptString(Buffer.from(payload, 'base64')),
  };
}
