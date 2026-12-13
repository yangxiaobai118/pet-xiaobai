/**
 * 宿主上下文的类型入口：唯一事实已迁到 core/host-api/types.ts。
 *
 * 这里只做再导出，作用是让既有 16 个模块的 import 路径（`./context.ts` / `../context.ts`）
 * 保持不变，把「宿主服务有哪些成员」这一个事实收在 core 层。
 *
 * 新增成员请改 core/host-api/types.ts，不要在这里加别名；本文件不应再出现 `any` 豁免。
 * @module pet-xiaobai/src/host/plugin/context
 */
export type {
  HostAgentDefaultModel,
  HostApi,
  HostCommandResult,
  HostCommandSpec,
  HostCommands,
  HostConnection,
  HostCredentialPort,
  HostCredentials,
  HostLlm,
  HostLlmAssembler,
  HostLlmBlock,
  HostLlmMessages,
  HostLogger,
  HostModelSelection,
  HostPathsPort,
  HostPorts,
  HostWebServer,
} from '../../core/host-api/types.ts';

/** 迁移期保留的旧名：等同 HostApi，新代码直接用 HostApi。 */
export type { HostApi as HostContext } from '../../core/host-api/types.ts';
