/**
 * 宿主服务的接口契约（DSH 侧注入的 `ctx` 在插件里的全部使用面）。
 *
 * 为什么需要这一层：DSH 的 peer 类型包没有把 webServer / commands / llm 等服务合并进
 * Context，此前全仓库用 `HostContext = any` 一次性豁免，结果是「哪里依赖宿主」只能靠 grep
 * 猜，任何服务改名都是运行期静默失败。这里把**实际用到**的成员逐个写清，让编译器兜住。
 *
 * 口径：
 * - 只声明仓库真正调用到的成员与方法，不照抄 DSH 的完整 Context。
 * - 服务本身可缺失（DSH 不同版本能力不同），故一律 optional；调用方必须自己做防御
 *   （既有代码本来就是这么写的：`typeof ctx.llm?.stream === 'function'`）。
 * - 方法签名保持「宽进」：载荷形态在 DSH 各版本间有差异，调用方拿到后自行收窄。
 * - 生命周期类成员（effect / on / emit / get / provide）是 Cordis 语义，独立模式的
 *   伪 ctx（./context.ts）已实现同一套，故这里按契约固定签名。
 * @module pet-xiaobai/src/core/host-api/types
 */
import type { RegisteredRoute } from './context.ts';

/**
 * 宿主日志器。四档都可缺省：`src/host/log-file.ts` 已有文件兜底，
 * 缺档位时调用方走 `ctx.logger?.warn?.()`，不许因为缺一个档位就抛。
 */
export interface HostLogger {
  /** 常规信息。 */
  info?(message: string): void;
  /** 可恢复异常。 */
  warn?(message: string): void;
  /** 失败。 */
  error?(message: string): void;
  /** 调试细节。 */
  debug?(message: string): void;
}

/** 斜杠命令的处理结果：文本回给宿主，由它决定怎么显示。 */
export interface HostCommandResult {
  /** 结果类别（success / error 等），宿主据此着色与归组；各版本可扩展新值，故不窄化成字面量联合。 */
  kind: string;
  /** 回显给用户的正文；取不到文案时为 undefined，宿主按空回执处理。 */
  text: string | undefined;
}

/** 一条斜杠命令的注册参数。 */
export interface HostCommandSpec {
  /** 命令名，不含前缀斜杠。 */
  name: string;
  /** 命令说明，显示在宿主的命令列表里。 */
  description: string;
  /** 输入提示，显示在宿主的命令补全面板里。 */
  input?: { hint: string };
  /** 执行体；入参是命令行的原始输入，可同步返回结果，也可只做副作用。 */
  handler: (input: { rawInput: string }) => HostCommandResult | void;
}

/** 斜杠命令服务。 */
export interface HostCommands {
  /**
   * 注册一条命令。
   * @returns 注销函数；调用方通常把它作为 `ctx.effect` 的返回值交给宿主回收。
   */
  register(spec: HostCommandSpec): unknown;
}

/**
 * 模型服务（DSH 的 llm 服务）。
 *
 * 每个方法都可缺省：低版本没有 listConfigurableProviders，独立模式的替身也没有真流。
 * 调用方一律先做 `typeof fn === 'function'` 判定再调用。
 */
export interface HostLlm {
  /** 发起一次流式生成。 */
  stream?(options: unknown): AsyncIterable<unknown>;
  /** 查询模型能力（reasoning effort 等）；失败按不支持处理。 */
  resolveModelInfo?(provider: string, model: string, signal?: AbortSignal): Promise<unknown>;
  /** 列出服务商。 */
  listProviders?(): unknown[];
  /** 列出某服务商下的模型；适配器不支持时会抛。 */
  listModels?(provider: string): Promise<unknown[]>;
  /** 列出可配置服务商（带显示名）；低版本可能没有。 */
  listConfigurableProviders?(): ReadonlyArray<{ provider?: unknown; displayName?: unknown }>;
}

/** 当前模型的标识。 */
export interface HostModelSelection {
  /** 服务商 id。 */
  provider: string;
  /** 模型 id；空串表示未选。 */
  model: string;
}

/** 「当前对话所用模型」服务。 */
export interface HostAgentDefaultModel {
  /** 读取当前选择；DSH 保证返回对象，独立模式替身会回落到 standalone。 */
  currentSelection(): HostModelSelection;
}

/** 凭证服务：按引用名解析出密钥。 */
export interface HostCredentials {
  /** 解析一个凭证引用；解析不到时按各版本行为返回 undefined 或抛错，调用方要兜。 */
  resolve(ref: unknown): Promise<{ value?: string } | undefined>;
}

/** 桌面 Helper 拿「已鉴权站点地址」的能力；低版本没有这个服务。 */
export interface HostConnection {
  /** 给地址附加访问凭据。 */
  authenticatedUrl?(baseUrl: string): string;
}

/** 宿主 HTTP 服务：插件按前缀注册路由。 */
export interface HostWebServer {
  /** 实际监听端口；服务未起来时可能没有值。 */
  readonly port?: number;
  /**
   * 注册一条路由。
   * @returns 注销函数。
   */
  register(spec: RegisteredRoute): unknown;
  /** 站点根地址；低版本可能没有。 */
  getOrigin?(): string;
}

/**
 * 宿主上下文（DSH 注入）。
 *
 * 生命周期四项（effect / on / emit / provide / get）是 Cordis 语义，恒存在；
 * 六个能力服务都是 optional，用之前必须判空——这正是既有代码的写法，因此
 * 把类型写松不会掩盖缺陷，只会在「忘记判空」时暴露。
 */
export interface HostApi {
  /**
   * 注册一个生命周期副作用并收集它的释放函数。
   * @param fn - 执行体，可返回释放函数。
   * @param label - 调试标签，出现在宿主的生命周期日志里。
   */
  effect(fn: () => unknown, label?: string): unknown;
  /**
   * 订阅宿主事件（如 `session/event`、`agent/error`）。
   * @returns 退订函数。
   */
  on(event: string, handler: (...args: never[]) => void): () => void;
  /**
   * 广播事件。
   * @param target - 事件作用域，常传 `ctx.webServer`。
   */
  emit(target: unknown, event: string, ...args: unknown[]): void;
  /**
   * 软取一个服务（Cordis 的 get）。
   * @param name - 服务名。
   * @param required - 缺省时是否抛错；传 false 表示缺失返回 undefined。
   */
  get(name: string, required?: boolean): unknown;
  /**
   * 往外提供一个服务，供宿主或其他插件 `get` 到。
   * @param name - 服务名。
   * @param value - 服务对象。
   */
  provide(name: string, value: unknown): unknown;
  /** 日志器；缺失时由文件日志兜底。 */
  logger?: HostLogger;
  /** HTTP 服务；在 inject 声明内，DSH 保证存在。 */
  webServer: HostWebServer;
  /** 模型服务。 */
  llm?: HostLlm;
  /** 斜杠命令服务；在 inject 声明内，DSH 保证存在。 */
  commands: HostCommands;
  /** 凭证服务；在 inject 声明内，DSH 保证存在。 */
  credentials: HostCredentials;
  /** 已鉴权站点地址能力。 */
  connection?: HostConnection;
  /** 当前对话模型；在 inject 声明内，DSH 保证存在。 */
  agentDefaultModel: HostAgentDefaultModel;
}
