/**
 * 路由层的依赖契约：`apply` 在挂载时构造一次，各路由模块只读消费。
 *
 * 显式依赖是这一层的全部意义——路由不再从 `apply` 的闭包里"抓"变量，
 * 于是每个领域模块都能单独读、单独改、单独测，改路由不必改装配。
 * 不负责生命周期：store 的创建与销毁归 `apply`，路由只调用。
 * @module pet-xiaobai/src/host/routes/types
 */
import type { ChatMemoryMessage, ChatStreamHooks } from '../chat.ts';
import type { BalanceCatalog } from '../balance/types.ts';
import type { MemoryCatalog } from '../chat-memory-provider.ts';
import type { ConfigPaths } from '../config.ts';
import type { EnvironmentFacts } from '../environment.ts';
import type { FpsStore } from '../fps.ts';
import type { LlmLatencyStore } from '../llm-latency.ts';
import type { Origin } from '../agent/contracts.ts';
import type { AssistantSurface } from '../assistant/surface.ts';
import type { createApprovalGate } from '../agent/approval-gate.ts';
import type { AgentHistory } from '../agent/history.ts';
import type { McpManager } from '../agent/mcp-manager.ts';
import type { RunStore } from '../agent/run-store.ts';
import type { RouteResult } from '../http.ts';
import type { PetImageRef } from '../image-attachment.ts';
import type { LockStore } from '../lock.ts';
import type { FileLogger } from '../log-file.ts';
import type { ModelFailureCode } from '../llm-failure.ts';
import type { MenuRegistry } from '../menu.ts';
import type { NoteStore } from '../note/store.ts';
import type { PageVisibilityStore } from '../page-visibility.ts';
import type { PlaybackStore } from '../playback.ts';
import type { PoseStore } from '../pose.ts';
import type { SleepStore } from '../sleep.ts';
import type { PollStateStore } from '../state.ts';
import type { HostStats } from '../stats.ts';
import type { VoiceTarget } from '../surface.ts';
import type { TodoStore } from '../todo/store.ts';
import type { HearService } from '../voice/hear.ts';
import type { VoiceService } from '../voice/speak.ts';
import type { WorkStatusStore } from '../work-status.ts';

/** 一次路由调用的输入：URL 已解析，`rest` 是去掉前缀并解码后的路径。 */
export interface RouteInput {
  /** 完整请求 URL（含查询串）。 */
  readonly url: URL;
  /** 去掉 `/pet-xiaobai/` 前缀后的剩余路径（已解码）。 */
  readonly rest: string;
  /** HTTP 方法（大写）。 */
  readonly method: string;
  /** 请求体文本；只有 PUT/POST 才有值。 */
  readonly body?: string;
  /** 调用方断开信号：挂起等待的路由据此提前收尾。 */
  readonly signal?: AbortSignal;
  /**
   * 请求头（小写键；值可能是数组）。
   *
   * 只有 IM 的 webhook 入站会用到（飞书把凭证放在请求体里、通用 webhook 放在 `authorization`）：
   * 别的领域按 `rest` 判定，不需要头。桌面 Helper 管道没有头，因此缺省。
   */
  readonly headers?: Readonly<Record<string, string | string[] | undefined>>;
}

/** 碎碎念与对话共用的生成结果。 */
export type GeneratedReply =
  | { ok: true; text: string; image?: string }
  | {
      ok: false;
      reason: 'provider-missing' | 'generate-error' | 'unknown-pet' | 'unknown-image';
      message?: string;
      /** 模型失败分类（见 ../llm-failure）；非模型失败（未知宠物 / 配图不在池内）没有这个字段。 */
      code?: ModelFailureCode;
    };

/** 宠物定位结果：命中给出所在层与条目，未命中给出可直接返回的应答。 */
export type PetLookup =
  | {
      ok: true;
      petId: string;
      entry: string;
      conf: Record<string, unknown>;
      pet: Record<string, unknown>;
    }
  | { ok: false; res: RouteResult };

/** 单个路由处理函数：未命中返回 undefined，命中返回应答。 */
export type RouteHandler = (deps: PetRouteDeps, input: RouteInput) => Promise<RouteResult | undefined>;

/**
 * 路由层需要的全部外部能力。
 *
 * 字段分三类：只读路径与配置、进程内 store、`apply` 里已有的动作函数。
 * 唯一有副作用的是 `nextExternalWorkSeq`：它推进外部写入序号并返回新值。
 */
export interface PetRouteDeps {
  /** 配置路径集（内置默认 + 用户主配置 + 文件宠物目录）。 */
  readonly configPaths: ConfigPaths;
  /** 第三方右键菜单注册表（进程内存态）。 */
  readonly menuRegistry: MenuRegistry;
  /** 轮询快照（前端 1s 轮询的唯一数据源）。 */
  readonly state: PollStateStore;
  /** 进程内计数（P1 控制面板）：状态写入旁路累加，`GET /agent/stats` 只读。 */
  readonly stats: HostStats;
  /** 页面可见性闸门：由 `POST /page-visible` 写入，周期拍读取；只作用于 `display=web`。 */
  readonly pageVisibility: PageVisibilityStore;
  /** 渲染端帧率现场：由 `POST /fps` 写入，`GET /fps` 读取（验收指标，不进 /state）。 */
  readonly fps: FpsStore;
  /** 模型首字延迟现场：生成侧写入，`GET /llm-latency` 读取（M2 验收指标）。 */
  readonly llmLatency: LlmLatencyStore;
  /** Agent run 账本：`GET /agent/runs`、状态查询与取消都读它。 */
  readonly runs: RunStore;
  /** 人工确认网关：`GET /agent/approvals` 与回应都走它。 */
  readonly approvals: ReturnType<typeof createApprovalGate>;
  /** 工具执行与审批历史（P2 控制面板）：`GET /agent/history` 按游标读。 */
  readonly history: AgentHistory;
  /** MCP 管理器（P2 控制面板）：`GET /agent/mcp` 读快照，`POST /agent/mcp/reload` 重挂。 */
  readonly mcp: McpManager;
  /** 助理（远程通道）：入站投递、出站读取与通道侧审批回应都走它。 */
  readonly assistant: AssistantSurface;
  /** 助理通道密钥文件（面板表单）：读脱敏视图、整份写入、按「环境变量 + 文件」装配。 */
  readonly assistantChannels: import('../assistant/channel-config.ts').ChannelConfigService;
  /** 「测试连接」的可注入实现（单测用；缺省走真实探测：握手 + 列工具，或发一条测试消息）。 */
  readonly mcpProbe?: (
    server: import('../agent/mcp-config.ts').McpServerConfig,
  ) => Promise<import('../agent/mcp-probe.ts').McpProbeResult>;
  readonly channelProbe?: (
    channel: import('../assistant/channel-config.ts').StoredChannel,
  ) => Promise<import('../assistant/channel-probe.ts').ChannelProbeResult>;
  /** 独立模式的开机自启（P3）：`GET|POST /app/autostart`。 */
  readonly autostart: import('../autostart.ts').AutostartService;
  /** 插件包存储（P4）：`/plugins*` 与 MCP 管理器共用这一份。 */
  readonly plugins: import('../plugin-host/store.ts').PluginStore;
  /** 宠物包存储：`/pet-packs*`（导出/导入文件宠物的配置与素材）。 */
  readonly petPacks: import('../pet-pack.ts').PetPackStore;
  /** 插件运行时（P5）：`/plugins` 回运行时状态，`plugins/<id>/restart` 重启子进程。 */
  readonly pluginRuntime: import('../plugin-host/supervisor.ts').PluginSupervisor;
  /** 待办清单（单个 JSON 文件，读改写串行）。 */
  readonly todos: TodoStore;
  /** 笔记清单（单个 JSON 文件，读改写串行）。 */
  readonly notes: NoteStore;
  /** 工作状态联动快照。 */
  readonly workStatus: WorkStatusStore;
  /** 外部写入用的固定会话 id。 */
  readonly EXTERNAL_WORK_SESSION: string;
  /** 占用锁拦截：被别的会话占着时直接给出应答。 */
  readonly surfaceBlocked: (
    cfg: Record<string, Record<string, unknown>>,
    petId: string,
    params: URLSearchParams,
  ) => RouteResult | null;
  /** 同上，按 petId 判定。 */
  readonly lockBlocked: (petId: string, params: URLSearchParams) => RouteResult | null;
  /** 用户主配置路径。 */
  readonly userConfigPath: string;
  /** 请求重载桌面 Helper：是否真的重启、如何串行与退避由桌面侧决定（调用方只表达意图）。 */
  readonly requestRestart: () => Promise<void>;
  /** 按 `?pet=` 定位宠物；缺参/未知宠物给出可直接返回的应答。 */
  readonly requirePet: (
    params: URLSearchParams,
    cfg: () => Record<string, Record<string, unknown>>,
    opts?: { surface?: boolean },
  ) => PetLookup;
  /** 播放记录表。 */
  readonly playback: PlaybackStore;
  /** 用户数据根。 */
  readonly userRoot: string;
  /** 占用锁。 */
  readonly lock: LockStore;
  /** 睡觉状态（进睡 / 醒来由 /sleep 与 /wake 驱动）。 */
  readonly sleep: SleepStore;
  /** 睡觉闸门：在睡且未持锁时拒绝并弹拒绝台词；放行回 null。 */
  readonly sleepBlocked: (petId: string, params: URLSearchParams) => RouteResult | null;
  /** 插件日志出口（文件 + 终端）。 */
  readonly log: FileLogger;
  /** 宿主上下文的最小结构：路由只用到 logger 与 llm 服务。 */
  readonly ctx: { logger?: { warn?(message: string): void }; llm?: unknown };
  /** 文件宠物目录（`pet/`）。 */
  readonly petConfigDir: string;
  /** 把最新工作状态写进轮询快照。 */
  readonly publishWorkStatus: () => void;
  /** 推进外部写入序号并返回新值（前端据此判断是否新的一拍）。 */
  readonly nextExternalWorkSeq: () => number;
  /** 表情包目录链（与 /thumb 同一套归属语义）。 */
  readonly memeDirsFor: (assetRoot: string) => string[];
  /** 姿态上报存储。 */
  readonly pose: PoseStore;
  /** 软取宿主可选服务（缺失返回 undefined）。 */
  readonly optionalService: (name: string) => unknown;
  /** 用户动画目录。 */
  readonly thumbUserRoot: string;
  /** 用户表情包目录。 */
  readonly memesUserRoot: string;
  /** 刷新余额（manual 表示用户主动触发；petId 表示这次只让该宠物显示，缺省不写归属；
   *  provider 表示本次改用这一家服务商查，缺省仍按配置 → 跟随当前对话服务商）。 */
  readonly refreshBalance: (manual?: boolean, petId?: string, provider?: string) => Promise<void>;
  /** 查此刻的环境（城市 + 天气）；fresh 为真时跳过缓存强制重查。 */
  readonly environment: (opts?: { fresh?: boolean; city?: string }) => Promise<EnvironmentFacts>;
  /** 生成一条碎碎念；image 给了就用这张图（需在池内），缺省 = 按配置随机抽一张或纯文本。
   *  voiceTo 由带 `?surface=` 的路由传请求面；kind=whisper 时按 voiceWhisperEnabled 决定要不要念。 */
  readonly publishWhisper: (
    petId: string,
    image?: string,
    voiceTo?: VoiceTarget,
    kind?: 'whisper' | 'manual',
  ) => Promise<GeneratedReply>;
  /** 读取对话记忆文件。 */
  readonly readMemory: () => Promise<Record<string, Record<string, { messages: ChatMemoryMessage[] }>>>;
  /** 对话记忆文件路径。 */
  readonly memoryPath: string;
  /** 单次对话保留的轮数。 */
  readonly memoryRounds: (conf: Record<string, unknown>) => number;
  /**
   * 与本机宠物对话；image 缺省 = 纯文本，数据路径与加入图片前一致。
   * `origin` 缺省 = 不做不可信包装（历史行为）；非信任来源会被包成数据块再进模型上下文。
   * `hooks` 只在流式调用（`/chat/stream`）时给：拿 runId 与正文增量。
   */
  readonly chatWithPet: (
    petId: string,
    text: string,
    image?: PetImageRef,
    origin?: Origin,
    hooks?: ChatStreamHooks,
    /** 多图（与 `image` 二选一；两个都给时以它为准）。 */
    images?: readonly PetImageRef[],
  ) => Promise<GeneratedReply>;
  /** 删除该宠物的对话记忆：ts 缺省 = 清空全部，否则只删命中的轮（成对）。 */
  readonly deleteHistory: (
    petId: string,
    ts?: readonly number[],
  ) => Promise<{ ok: true; removed: number } | { ok: false; reason: 'unknown-pet'; message: string }>;
  /** 已删宠物残留的记忆桶（配置里已没有这只宠物）。 */
  readonly orphanHistory: () => Promise<{ entry: string; petId: string; messages: number; lastTs: number }[]>;
  /** 清掉所有已删宠物的历史。 */
  readonly deleteOrphans: () => Promise<{ ok: true; pets: number; messages: number }>;
  /** 用户动画目录（按扩展名）。 */
  readonly userRootFor: (ext: string) => string;
  /** 包内动画目录（按扩展名）。 */
  readonly assetRootFor: (ext: string) => string;
  /** 语音合成服务（校验、排队、缓存与上游调用都在里面）。 */
  readonly voice: VoiceService;
  /** 语音识别服务（音频转文字；宿主没启用语音输入时由它自己回 unsupported）。 */
  readonly speech: HearService;
  /** 长期记忆实现目录（配置项 `memoryProvider` 的取值来源）。 */
  readonly memory: { list: () => MemoryCatalog };
  /** 余额服务商目录（配置项 `balanceProvider` 的取值来源）。 */
  readonly balance: { list: () => BalanceCatalog };
}
