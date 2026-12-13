/**
 * DSH 适配层：把宿主的三件私有能力翻译成内核的 `HostPorts` 契约。
 *
 * 为什么只有这里能 import `@deepseek-ai/*`：引用对象的构造（`credentialRef`）、主目录解析
 * （`resolveDshHome`）与消息语义（`dsh-llm` 的身份 / 冻结 / delta 拼装）全是宿主的私有约定。
 * 内核一旦直接 import，就等于把这些约定复制进产品，且没有 DSH 的环境连模块图都加载不了。
 * 把它们收在本文件里，内核只依赖 `core/host-api/types.ts` 的接口。
 *
 * 独立构建怎么走：tsdown 把这三个包 alias 到 `./shims/*`（替身转调内核自己的同口径实现），
 * 因此本文件在「没有 DSH」的产物里仍然可用，行为与端口化之前一致。
 * @module pet-xiaobai/src/adapters/dsh/ports
 */
import { credentialRef } from '@deepseek-ai/dsh-credentials';
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths';
import { BlockAssembler, createAssistantMessage, createUserMessage, ReasoningEffortId } from '@deepseek-ai/dsh-llm';
import type { HostCredentialPort, HostCredentials, HostLlmAssembler, HostPorts } from '../../core/host-api/types.ts';

/** 造端口只需要宿主 ctx 上的凭据服务；其余服务由宿主的 llm / webServer 等直接提供。 */
export interface DshPortContext {
  /** 宿主凭据服务；独立模式的伪 ctx 也有同名成员（恒解析为空）。 */
  readonly credentials?: HostCredentials;
}

/**
 * 凭据端口：引用名 → `credentialRef` → 宿主 `credentials.resolve`。
 *
 * 引用名的语法校验仍由宿主的 `credentialRef` 做（非法名字与端口化之前一样抛 TypeError），
 * 解析不到时宿主的 resolve 回 undefined，这里原样透传——「没有这条凭据」不是错误。
 *
 * @param ctx - 宿主上下文（或独立模式的伪 ctx）。
 * @returns 内核用的凭据端口。
 */
export function createDshCredentialPort(ctx: DshPortContext): HostCredentialPort {
  return {
    async resolveByName(name: string): Promise<string | undefined> {
      const service = ctx.credentials;
      const resolve = service?.resolve;
      // 测试与降级装配可能根本没有凭据服务：按「没有这条凭据」处理，不抛。
      if (typeof resolve !== 'function') return undefined;
      const resolved = await resolve.call(service, credentialRef(name));
      return resolved?.value;
    },
  };
}

/**
 * 消息端口：直接转发 `@deepseek-ai/dsh-llm` 的四个符号。
 *
 * 参数类型按 DSH 的区块形状收窄：载荷形态沿用内核对「宽进」的约定（`unknown`），
 * 这里只做一次显式断言，不做转换——转换会让 DSH 侧的消息语义与宿主不一致。
 *
 * @returns 内核用的消息端口。
 */
export function createDshLlmMessages(): HostPorts['messages'] {
  return {
    createUserMessage: (input) => createUserMessage(input as Parameters<typeof createUserMessage>[0]),
    createAssistantMessage: (input) => createAssistantMessage(input as Parameters<typeof createAssistantMessage>[0]),
    reasoningEffort: (id) => ReasoningEffortId(id),
    createAssembler: () => new BlockAssembler() as unknown as HostLlmAssembler,
  };
}

/**
 * 造一整套宿主端口。
 *
 * @param ctx - 宿主上下文（DSH 的 Cordis ctx，或独立模式的伪 ctx）。
 * @returns 交给 `apply` 的端口集合。
 */
export function createDshHostPorts(ctx: DshPortContext): HostPorts {
  return {
    credentials: createDshCredentialPort(ctx),
    // 每次现取：DSH_HOME 可能在进程启动后被改（测试就是这么用的），缓存会把口径钉死。
    paths: { dshHome: () => resolveDshHome() },
    messages: createDshLlmMessages(),
  };
}
