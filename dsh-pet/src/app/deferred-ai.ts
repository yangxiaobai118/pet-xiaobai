/**
 * 延迟装配的独立 AI 服务：boot 期先拿它占位，等 `app.whenReady()` 之后再换成真实现。
 *
 * 为什么需要：密钥文件的加密接缝是 Electron 的 `safeStorage`，而它**只有在 app ready 之后**
 * 才报「可用」（实测 `isEncryptionAvailable()` 在 ready 前恒为 false）。但 boot 的装配顺序又被
 * Chromium 启动开关绑死——Helper 必须在 ready 之前 `require`，而它的配置地址要等 HTTP 服务
 * 起来才知道端口，HTTP 服务又要在装配时拿到 AI 服务。于是把「AI 服务的身份」和「它的实现」
 * 拆开：装配期先给转发壳，ready 后再注入真实现。
 *
 * 必须始终成立：注入前调用任何一个方法都明确报错（而不是悄悄返回空结果）；注入后所有方法
 * 原样转发；`dispose` 在注入前是空操作——退出路径不该因为「还没装好」而抛。
 * @module pet-xiaobai/src/app/deferred-ai
 */
import type { StandaloneAiService } from '../standalone/ai-provider.ts';

/** 可注入槽位：boot 期创建，ready 后填上真实现。 */
export interface AiSlot {
  /** 真实现；undefined 表示尚未装配完成。 */
  current?: StandaloneAiService;
}

/** 注入前的调用错误文案：既给用户看也给排障看，别暴露内部结构。 */
const NOT_READY = '独立 AI 服务尚未就绪（应用还在启动中）';

/**
 * 造一个转发壳。
 *
 * 用 `Proxy` 而不是逐个方法手写：`StandaloneAiService` 的方法面会随产品演进增删，逐个转发
 * 迟早漏一个（漏掉的那个会在运行期静默返回 undefined）。这里只拦 `get`，取到函数就绑定到
 * 真实现上——`this` 指向真实现，调用方拿不到壳的内部状态。
 *
 * @param slot - 可注入槽位。
 * @returns 与真实现同形的服务；注入前调用会抛错。
 */
export function createDeferredAi(slot: AiSlot): StandaloneAiService {
  return new Proxy({} as StandaloneAiService, {
    get(_target, property): unknown {
      const current = slot.current;
      // 退出路径：还没装好就退出是完全可能的，`dispose` 必须是空操作。
      if (property === 'dispose') {
        return () => {
          slot.current?.dispose();
        };
      }
      if (current === undefined) {
        if (property === 'then') return undefined; // 免得被当成 thenable
        return () => {
          throw new Error(NOT_READY);
        };
      }
      const value = (current as unknown as Record<PropertyKey, unknown>)[property];
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(current) : value;
    },
  });
}
