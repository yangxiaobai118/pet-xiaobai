/**
 * 用 Electron 的 `safeStorage` 给密钥文件加密的接缝实现（Windows 走 DPAPI，macOS 走 Keychain，
 * Linux 走 libsecret / kwallet）。
 *
 * 为什么单独一层：`safeStorage` 只在 Electron 主进程可用，而设置存储还要在纯 Node 的独立
 * CLI 与单测里跑。这里把「怎么加密」收成一个可注入对象（见 `standalone/ai-storage.ts` 的
 * `SecretCipher`），既让 Electron 形态拿到系统级密钥保护，又不把 Electron 拖进存储层。
 *
 * 必须始终成立：只有在系统真的能加密时才返回实现；任何异常都按「不可用」处理——宁可降级成
 * 「明文 + 文件权限」，也不要在没有系统密钥的机器上假装加密。加密产物一律 base64，且必须与
 * 旧版同步接口逐字节一致：已存在的密钥文件换了接口也要照样解得开。
 * @module pet-xiaobai/src/app/safe-storage-cipher
 */
import type { SecretCipher } from '../standalone/ai-storage.ts';

/** 只声明用到的成员：`electron` 不是本包依赖，静态 import 会让 tsc 找不到类型。 */
export interface SafeStorageLike {
  /**
   * 系统是否真的能加密。Electron 45 起这个同步 API 已废弃，优先用下面的异步版本。
   * @deprecated 用 `isAsyncEncryptionAvailable`：这条每次调用都会打一条 deprecation 警告。
   */
  isEncryptionAvailable?(): boolean;
  /** 异步探测（Electron 45+）：避免每次启动都打一条 deprecation 警告。 */
  isAsyncEncryptionAvailable?(): Promise<boolean>;
  /**
   * 用系统密钥加密并返回密文字节。
   * @deprecated 用 `encryptStringAsync`：这条每次调用都会打一条 deprecation 警告，只在旧 Electron 上作回落。
   */
  encryptString(plain: string): Buffer;
  /**
   * 解密 {@link SafeStorageLike.encryptString} 的产物。
   * @deprecated 用 `decryptStringAsync`：这条每次调用都会打一条 deprecation 警告，只在旧 Electron 上作回落。
   */
  decryptString(payload: Buffer): string;
  /** 异步加密（Electron 45+）：与 {@link SafeStorageLike.decryptStringAsync} 成对存在时优先使用。 */
  encryptStringAsync?(plain: string): Promise<Buffer>;
  /**
   * 异步解密（Electron 45+）。**返回值形状随版本不同**：45.5 实测回
   * `{ result, shouldReEncrypt }`，更早的实现回裸字符串——两种都要认，
   * 否则「升级 Electron 之后旧密钥全读不出来」。
   */
  decryptStringAsync?(payload: Buffer): Promise<string | AsyncDecryptResult>;
}

/** Electron 45 异步解密的结果对象（45.5.0 实测；`result` 是明文）。 */
export interface AsyncDecryptResult {
  readonly result?: string;
  readonly shouldReEncrypt?: boolean;
}

/** 写进密钥文件头的实现标识：换算法时改它，旧文件会按「解不开」明确失败而不是读出乱码。 */
export const SAFE_STORAGE_CIPHER_ID = 'electron-safe-storage-v1';

/**
 * 造一个基于 `safeStorage` 的加密实现。
 *
 * 探测顺序：优先 Electron 45+ 的异步接口，其次已废弃的同步接口——同步那条每次加密/解密都会
 * 打一条 deprecation 警告，产品日志里不该有它。两条都不可用（或探测抛错）时返回 undefined，
 * 调用方据此退回「明文 + 文件权限」。
 *
 * 加密接口的选择与探测分开：两条异步接口都在就用异步，否则回落同步（旧 Electron）。回落不是
 * 兼容糖，而是「旧版本必须还能用」的硬要求；两条分支的产物编码完全一致，文件格式一字不动。
 *
 * @param safeStorage - Electron 的 `safeStorage`（可能缺失：非 Electron 运行时）。
 * @returns 可用的加密实现；系统不支持加密、成员不齐或调用抛错时返回 undefined。
 */
export async function createSafeStorageCipher(
  safeStorage: SafeStorageLike | undefined,
): Promise<SecretCipher | undefined> {
  if (safeStorage === undefined || safeStorage === null) return undefined;
  const encryptAsync = safeStorage.encryptStringAsync;
  const decryptAsync = safeStorage.decryptStringAsync;
  const encryptSync = safeStorage.encryptString;
  const decryptSync = safeStorage.decryptString;
  // 成对才算数：只有一半的实现不敢猜，按「不可用」处理（与原先「成员不齐」同一口径）。
  const hasAsyncPair = typeof encryptAsync === 'function' && typeof decryptAsync === 'function';
  const hasSyncPair = typeof encryptSync === 'function' && typeof decryptSync === 'function';
  if (!hasAsyncPair && !hasSyncPair) return undefined;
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
  if (typeof encryptAsync === 'function' && typeof decryptAsync === 'function') {
    return {
      id: SAFE_STORAGE_CIPHER_ID,
      // base64 只是为了能放进 JSON：密文本身仍是系统密钥加密后的字节，与同步接口同一编码。
      encrypt: async (plain) => (await encryptAsync.call(safeStorage, plain)).toString('base64'),
      decrypt: async (payload) => {
        const out = await decryptAsync.call(safeStorage, Buffer.from(payload, 'base64'));
        // 裸字符串（旧实现）与 { result }（Electron 45.5 实测）都要认；认不出就明确失败，
        // 别把对象当明文往 JSON.parse 里送（那会变成一句跟真因无关的报错）。
        if (typeof out === 'string') return out;
        const text = out !== null && typeof out === 'object' ? out.result : undefined;
        if (typeof text !== 'string') throw new Error('safeStorage async decrypt returned no result');
        return text;
      },
    };
  }
  // 旧 Electron 没有异步接口：回落同步，日志里那两条 deprecation 警告是它仅有的代价。
  return {
    id: SAFE_STORAGE_CIPHER_ID,
    encrypt: (plain) => encryptSync.call(safeStorage, plain).toString('base64'),
    decrypt: (payload) => decryptSync.call(safeStorage, Buffer.from(payload, 'base64')),
  };
}
