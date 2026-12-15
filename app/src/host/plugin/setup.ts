/**
 * 宿主环境装配：日志出口、用户目录、配置路径与进程内 store。
 *
 * 只创建对象、算路径、注册可选服务，不启动任何循环，也不碰网络；
 * 需要 ctx 的两处（日志收尾 effect、petApi7340 服务）一并在这里注册。
 * 必须始终成立：日志只创建一次——复用到 standalone 挂上的 logger 时不得再建第二个。
 * @module pet-xiaobai/src/host/plugin/setup
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { currentPetDataDir } from '../pet-data-location.ts';
import { listBalanceProviders, registerBalanceProvider } from '../balance/index.ts';
import { listCatalog, registerVoiceProvider } from '../voice/registry.ts';
import { listSpeechCatalog, registerSpeechProvider } from '../voice/speech-registry.ts';
import {
  listChatMemoryProviders,
  registerChatMemoryProvider,
  resolveChatMemoryProvider,
} from '../chat-memory-provider.ts';
import { migrateUserConfig, readAllConfig, type ConfigPaths } from '../config.ts';
import { createFileLogger, isFileLogger, setDefaultLogger, type FileLogger, type LoggerLike } from '../log-file.ts';
import { FpsStore } from '../fps.ts';
import { LlmLatencyStore } from '../llm-latency.ts';
import { APPROVAL_TIMEOUT_MS, createApprovalGate } from '../agent/approval-gate.ts';
import { createToolPermissions } from '../agent/tool-permissions.ts';
import { createAutostart, type AutostartService } from '../autostart.ts';
import { createPetPackStore, type PetPackStore } from '../pet-pack.ts';
import { createPluginSupervisor, type PluginSupervisor } from '../plugin-host/supervisor.ts';
import { createPluginStore, type PluginStore } from '../plugin-host/store.ts';
import { createAgentHistory, type AgentHistory } from '../agent/history.ts';
import { createMcpManager, type McpManager } from '../agent/mcp-manager.ts';
import { RunStore } from '../agent/run-store.ts';
import { createPetToolRuntime, type PetToolRuntime } from '../agent/tool-calls.ts';
import { createLocalAttachmentStore } from './attachments-local.ts';
import { createFileAuditSink, type AuditSink } from '../agent/audit.ts';
import { MenuRegistry } from '../menu.ts';
import { PageVisibilityStore } from '../page-visibility.ts';
import { PACKAGE_MEMES_DIR, PACKAGE_ROOT } from '../paths.ts';
import { PlaybackStore } from '../playback.ts';
import { resolveAsset } from '../http.ts';
import { PollStateStore } from '../state.ts';
import { createHostStats, type HostStats } from '../stats.ts';
import { WorkStatusStore } from '../work-status.ts';
import type { StandaloneWhisperPolicy } from '../whisper-policy.ts';
import type { HostCredentialPort, HostLlmMessages, HostPorts } from '../../core/host-api/types.ts';

/** 装配期需要的宿主上下文：只有 logger / effect / provide 三处能力。 */
export interface HostSetupContext {
  /** 宿主日志（可能已被 standalone 换成文件 logger）。 */
  readonly logger?: LoggerLike;
  /** 注册随插件卸载自动清理的副作用。 */
  effect(setup: () => (() => void) | void, label: string): void;
  /** 对外提供 Cordis 服务。 */
  provide(name: string, value: unknown): void;
}

/** 允许 MCP 拉起的命令名（配置缺省时用这一份；与 assets/config.jsonc 的 mcp.allowedRunners 一致）。 */
const DEFAULT_ALLOWED_RUNNERS: readonly string[] = Object.freeze([
  'node',
  'npx',
  'python',
  'py',
  'uvx',
  'dotnet',
  'java',
]);

/** 独立模式余额查询要用的服务商与密钥（由 standalone 的 standaloneAi 服务提供）。 */
export interface StandaloneBalanceAuth {
  /** 这把密钥所属的服务商 id；空串表示没有服务商。 */
  provider: string;
  /** 该服务商那一栏的密钥；空串表示未保存。 */
  apiKey: string;
}

/** 装配产物：apply 后续逻辑与路由层共用的对象。 */
export interface HostSetup {
  /** 本插件的数据根（配置与用户素材都收敛于此） */
  readonly userRoot: string;
  /** 插件日志出口（文件 + 终端） */
  readonly log: FileLogger;
  /** 配置路径集 */
  readonly configPaths: ConfigPaths;
  /** 用户主配置路径 */
  readonly userConfigPath: string;
  /** 文件宠物目录 */
  readonly petConfigDir: string;
  /** 用户动画目录 */
  readonly thumbUserRoot: string;
  /** 用户表情包目录 */
  readonly memesUserRoot: string;
  /** 表情包目录链 */
  readonly memeDirsFor: (assetRoot: string) => string[];
  /** 软取宿主可选服务 */
  readonly optionalService: (name: string) => unknown;
  /** 独立模式的碎碎念授权策略 */
  readonly standaloneAiPolicy: () => StandaloneWhisperPolicy | undefined;
  /** 独立模式的余额凭证；传 provider 取该服务那一栏，缺省取当前服务。DSH 宿主里是 undefined。 */
  readonly standaloneAiBalance: (provider?: string) => StandaloneBalanceAuth | undefined;
  /** 独立模式单独保存的 DeepSeek 语音密钥；DSH 模式下为 undefined。 */
  readonly standaloneDeepseekKey: () => string | undefined;
  /** 独立模式设置页里保存的 Azure 语音配置；DSH 模式或未设置时为 undefined。 */
  readonly standaloneAzureSpeech: () => { key: string; region: string } | undefined;
  /** 凭据端口：按引用名解析密钥（DSH 侧走宿主凭据库，独立模式恒为空）。 */
  readonly credentials: HostCredentialPort;
  /** 消息端口：消息工厂与流拼装（DSH 侧走 dsh-llm，独立模式走内核替身）。 */
  readonly messages: HostLlmMessages;
  /** 轮询快照 */
  readonly state: PollStateStore;
  /** 进程内计数（P1 控制面板）：状态写入旁路记账，`GET /agent/stats` 读它。 */
  readonly stats: HostStats;
  /** 第三方菜单注册表 */
  readonly menuRegistry: MenuRegistry;
  /** 播放记录表 */
  readonly playback: PlaybackStore;
  /** 页面可见性闸门：由 `POST /page-visible` 写入、周期拍读取；只作用于 `display=web`。 */
  readonly pageVisibility: PageVisibilityStore;
  /** 渲染端帧率现场：`POST /fps` 写入、`GET /fps` 读取。 */
  readonly fps: FpsStore;
  /** 模型首字延迟现场：生成侧写入、`GET /llm-latency` 读取（M2 门禁指标）。 */
  readonly llmLatency: LlmLatencyStore;
  /** Agent run 账本（M3-1）：`GET /agent/run/:id` 与取消都读它。 */
  readonly runs: RunStore;
  /** 人工确认网关（M3-2）：`GET /agent/approvals` 与回应都走它。 */
  readonly approvals: ReturnType<typeof createApprovalGate>;
  /** 工具执行与审批历史（P2 控制面板）：`GET /agent/history` 只读。 */
  readonly history: AgentHistory;
  /** 独立模式的开机自启（P3）：`GET|POST /app/autostart`，默认关闭。 */
  readonly autostart: AutostartService;
  /** 插件包存储（P4）：`/plugins*` 四个端点与 MCP 管理器共用这一份。 */
  readonly plugins: PluginStore;
  /** 宠物包存储：`/pet-packs*` 导出/导入文件宠物的配置与素材（`pet-packs/` 与 `pet-trash/` 在数据根下）。 */
  readonly petPacks: PetPackStore;
  /** 插件运行时（P5）：启用中的代码插件在子进程里跑，能力注册进语音/记忆/余额三张表。 */
  readonly pluginRuntime: PluginSupervisor;
  /** MCP 管理器（P2 控制面板）：`GET /agent/mcp` 读快照，`POST /agent/mcp/reload` 重挂。 */
  readonly mcp: McpManager;
  /**
   * 工具运行时（M4）：内置文件工具的注册表 + 执行器，沙箱根是用户数据根。
   * 对话链路拿它执行模型请求的工具调用；没有它就等于「本轮不提供任何工具」。
   */
  readonly tools: PetToolRuntime;
  /** 工作状态快照 */
  readonly workStatus: WorkStatusStore;
  /** 外部写入的固定会话 id */
  readonly EXTERNAL_WORK_SESSION: string;
  /** 推进外部写入序号 */
  readonly nextExternalWorkSeq: () => number;
}

/**
 * 创建宿主运行期对象。
 * @param ctx - 宿主上下文（apply 收到的那一个）。
 * @param ports - 宿主端口（主目录 / 凭据 / 消息）。由装配层（src/adapters/dsh）注入。
 * @returns 日志、路径、store 与两个工具函数。
 */
export function createHostSetup(ctx: HostSetupContext, ports: HostPorts): HostSetup {
  // 用户数据根：配置与用户素材统一收敛于此（扩展包按 <插件id> 各自建目录）
  // 主目录只在装配期取一次：一次运行内不该出现两个数据根（配置与素材会各写一份）。
  const dshHome = ports.paths.dshHome();

  const userRoot = currentPetDataDir(dshHome);

  // 统一日志出口（单文件、按大小截断，见 ./log-file）：桌面版 DSH 没有控制台，ctx.logger 只写
  // stdout 等于把排障信息丢掉；base 保留终端输出。
  // standalone 已把自己的文件 logger 挂在 ctx.logger 上时必须复用，否则两个 logger 各自的缓冲
  // 与截断会写同一个文件、互相踩。
  const reusedLog = isFileLogger(ctx.logger) ? ctx.logger : undefined;

  const log =
    reusedLog ??
    createFileLogger({
      file: join(userRoot, 'logs.txt'),
      base: ctx.logger,
      debugEnabled: process.env.DSH_PET_LOG_DEBUG === '1',
    });

  // 纯模块（./config、./chat、./whisper）拿不到 ctx.logger，用这个默认出口落盘
  setDefaultLogger(log);

  // 只在自己创建时负责收尾：复用的 logger 归 standalone/app 生命周期管，插件卸载不该把它关掉。
  if (!reusedLog) {
    ctx.effect(
      () => () => {
        void log.flush();
        log.dispose();
      },
      'pet-xiaobai: log file',
    );
  }

  /**
   * 软取宿主提供的可选服务（DSH 的 `ctx.get(name, required)` 语义：缺失返回 undefined，不抛）。
   *
   * 不能直接读 `ctx.xxx`：DSH 的 ctx 是严格 getter，读未写进 inject 的服务会抛异常而非返回 undefined
   * ——独立模式独有的 standaloneAi / shutdownApp 都没进 inject，裸读会让碎碎念 tick 每拍抛错、
   * /quit 回 500 而不是 {canQuit:false}。测试里的 fake ctx 没有 get，回落成属性读取即可。
   */
  // 本地附件存储：只在宿主没提供 attachments 服务时才用（独立模式走这条）。
  // 住在用户数据根下，内容寻址、按 sha256 命名，与宿主服务的形状一致。
  const localAttachments = createLocalAttachmentStore(join(userRoot, 'attachments'));
  const optionalService = (name: string): unknown => {
    const get = (ctx as { get?: (n: string, required?: boolean) => unknown }).get;
    const hosted =
      typeof get === 'function' ? get.call(ctx, name, false) : (ctx as unknown as Record<string, unknown>)[name];
    if (hosted !== undefined) return hosted;
    // 宿主没有附件服务（独立模式）→ 用本地实现，附图与取图都能用
    if (name === 'attachments') return localAttachments;
    return undefined;
  };

  /** 独立模式的碎碎念授权策略（可选能力）：DSH 宿主里是 undefined → 回落到只看 pet.whisperEnabled。 */
  const standaloneAiPolicy = (): StandaloneWhisperPolicy | undefined =>
    optionalService('standaloneAi') as StandaloneWhisperPolicy | undefined;

  /** 独立模式的余额凭证（可选能力）：DSH 宿主里是 undefined → 回落到模型服务商与 credential store。
   *  传 provider 时取该服务那一栏的密钥——余额服务商可以与对话服务商不同。 */
  const standaloneAiBalance = (provider?: string): StandaloneBalanceAuth | undefined => {
    const service = optionalService('standaloneAi') as
      { balanceAuth?: (provider?: string) => StandaloneBalanceAuth } | undefined;
    return service?.balanceAuth?.(provider);
  };

  /** 独立模式设置页里保存的 Azure 语音配置（可选能力）：DSH 宿主里没有这个服务，
   *  宿主于是回落到凭据通道与环境变量（见 voice/azure.ts 的解析次序）。 */
  const standaloneAzureSpeech = (): { key: string; region: string } | undefined => {
    const service = optionalService('standaloneAi') as
      { azureSpeech?: () => { key: string; region: string } } | undefined;
    const config = service?.azureSpeech?.();
    return config && (config.key !== '' || config.region !== '') ? config : undefined;
  };

  /** 独立模式单独保存的 DeepSeek 语音密钥：对话与语音可以用不同服务商。 */
  const standaloneDeepseekKey = (): string | undefined => {
    const service = optionalService('standaloneAi') as { deepseekKey?: () => string } | undefined;
    const key = service?.deepseekKey?.();
    return key ? key : undefined;
  };

  // 用户主配置（可编辑层）与文件宠物目录；配置读取/合并统一走 readAllConfig（./config）。
  // 主配置是 JSONC（main-config.jsonc）——与包内默认 config.jsonc 同名同格式：
  // 「同步」写进去的就是带注释的原文，扩展名如实反映内容（main-config.json 只读回落 + 启动迁移）
  const userConfigPath = join(userRoot, 'main-config.jsonc');

  const legacyUserConfigPath = join(userRoot, 'main-config.json');

  const petConfigDir = join(userRoot, 'pet');

  // 配置路径集（readAllConfig 的唯一输入：内置默认 + 用户主配置 + 文件宠物目录）
  const configPaths: ConfigPaths = {
    defaultFile: join(PACKAGE_ROOT, 'assets', 'config.jsonc'),
    userFile: userConfigPath,
    legacyUserFile: legacyUserConfigPath,
    petDir: petConfigDir,
  };

  // 老用户一次性迁移：main-config.json → main-config.jsonc（重命名，内容一字不动；
  // 新文件已存在则不动旧文件）。失败不影响运行——读取侧对旧路径有回落。
  migrateUserConfig(configPaths, (msg) => log.info('[pet-xiaobai] ' + msg));

  // 用户动画目录（thumb 播放时优先于包内素材；webm 放 main-animation/webm/，mov（macOS 定制）放 main-animation/mov/）
  const thumbUserRoot = join(userRoot, 'main-animation');

  // 用户表情包目录（碎碎念/对话配图的图片：优先于包内 assets/memes，加图不必改包）
  const memesUserRoot = join(userRoot, 'memes');

  /**
   * 表情包目录链，与动画素材（/thumb）同一套归属语义：`pet/<素材根>-memes/` 存在则只查它；
   * 否则用户目录优先、包内兜底。池（readMemePool）与路由（/pic/memes）必须走同一个函数，
   * 否则池里能选的名字路由取不到，气泡配图会图裂。
   * 素材根来自 URL 段，必须先过 resolveAsset，避免 Windows 上 %5C 解出的反斜杠逃出用户根。
   */
  const memeDirsFor = (assetRoot: string): string[] => {
    const own = resolveAsset(petConfigDir, assetRoot + '-memes');
    if (own !== undefined && existsSync(own)) return [own];
    return [memesUserRoot, PACKAGE_MEMES_DIR];
  };

  // 进程内计数（P1 控制面板）：状态写入时顺手记一笔。纯内存、重启清零，不影响状态本身。
  const stats = createHostStats();

  // 轮询状态（/state）：前端 1s 轮询的唯一数据源（余额 / 工作状态 / 通知 / 宠物说话）。
  // 所有写入走 state.writeSection / writePet（统一更新 counter）。
  const state = new PollStateStore(stats);

  // 第三方右键菜单注册表：进程内存态，不落盘，重启即空。
  // 注册表写进 S 的 sections.menu；点击事件不进 S——它是触发不是状态，走 /menu/events 读取即消费。
  const menuRegistry = new MenuRegistry();

  // 对外 Cordis 服务（宿主半侧）：与页面侧的 petApi7340 同名，但分属两个容器，互不可见也互不覆盖。
  // 只暴露 register（返回注销函数，配合 ctx.effect 在卸载时自动清理）与 list（服务商目录：
  // 设置页下拉与排障共用），不暴露 unregister：注销走返回值，避免任何插件都能注销别人的 provider。
  ctx.provide('petApi7340', {
    balance: {
      register: registerBalanceProvider,
      list: listBalanceProviders,
    },
    // 语音：第三方注册自己的合成实现，非空时合成走它、空则走内置 edge。
    // 同样只给 register（返回 disposer）与 list，不给 unregister。
    voice: {
      register: registerVoiceProvider,
      list: listCatalog,
    },
    // 识别：与合成对称的一槽；注册后 /voice/hear 只走它，不再看宿主自带的 speechToText。
    speech: {
      register: registerSpeechProvider,
      list: listSpeechCatalog,
    },
    // 记忆：第三方注册自己的对话实现（多槽）；register 交实现进来，resolve 把已注册的实现取出去
    // ——一个实现据此能复用内置 powercontext 的召回；注销走 register 的返回值。
    memory: {
      register: registerChatMemoryProvider,
      list: listChatMemoryProviders,
      resolve: resolveChatMemoryProvider,
    },
  });

  // 播放记录表（issue #122 第 3 项）：由渲染端上报驱动的状态机 + 等待者。
  // 与 S 无关：播放记录是 per-caller 资源（只有发起那次点播的调用方关心、有生命周期），
  // 塞进 1s 全局广播会让每个窗口为每个功能付流量。
  const playback = new PlaybackStore();

  // 页面可见性：渲染端上报，默认「没人看」；过期在读取时判定，不挂定时器（见 ./page-visibility）。
  // 进程内存态——页面不报、宿主重启，都回落到没人看，正是省 token 想要的默认。
  const pageVisibility = new PageVisibilityStore();

  // 渲染端帧率：桌面 Helper 的渲染进程上报（见 ./fps）。进程内存态，重启即清空；
  // 只留最近窗口的样本，常驻进程也不会慢慢涨。
  const fps = new FpsStore();

  // 模型首字延迟：生成侧在拿到第一个正文块时记一笔（见 ../llm-latency）。
  // 同样只留内存与最近窗口——门禁看的是最近表现，不是历史归档。
  const llmLatency = new LlmLatencyStore();

  /** 读配置里的 `main.mcp` 段（每次现读；缺段或形状不对回空对象）。 */
  const mcpBlock = (): Record<string, unknown> => {
    const block = readAllConfig(configPaths).main?.mcp;
    return block !== null && typeof block === 'object' && !Array.isArray(block)
      ? (block as Record<string, unknown>)
      : {};
  };

  // Agent 内核的两份进程内现场：run 账本（6.5）与人工确认网关（6.4）。
  // 都只活在本进程里：取消是「停掉这一轮」，重启后本来就没有在跑的 run。
  const runs = new RunStore();
  const approvals = createApprovalGate({
    // 每次请求现读设置：main.mcp.approvalTimeoutSec（秒）；缺省 / 非法值回 30 秒。
    timeoutMs: () => {
      const raw = mcpBlock().approvalTimeoutSec;
      return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw * 1000 : APPROVAL_TIMEOUT_MS;
    },
    // 订阅者（M5 的审批转发）抛错只记日志：审批本身不能被转发层带崩。
    onError: (message) => log.warn('[pet-xiaobai] ' + message),
  });
  // 执行历史（P2 控制面板）：工具事实由审计出口顺手记一笔，审批靠订阅网关——
  // 请求入队记一条，裁决**就地更新**同一条（面板看到的是这条审批的最终状态，不是两条记录）。
  const history = createAgentHistory();
  approvals.subscribe({
    onRequest: (request) => history.recordApproval(request),
    onSettle: (id, verdict) => history.settleApproval(id, verdict),
  });
  // 工具运行时（M4）：文件工具只在用户数据根里动（8.5 硬规则 3），L2 写操作走上面的审批网关。
  // 审计落点（8.5 硬规则 6）：每次工具执行写一条（参数只写摘要，正文与密钥永不入审计）。
  // 写失败只打日志、绝不影响执行——审计不能成为让工具挂掉的理由。
  const fileAudit = createFileAuditSink({
    dir: userRoot,
    onError: (message) => log.warn('[pet-xiaobai] 审计写入失败：' + message),
  });
  // 同一份审计事实再喂给执行历史：面板要的是「最近做了什么」，长期回溯仍靠 audit-*.jsonl。
  // 两边互相独立——文件写失败不影响历史，历史记不下也不影响审计文件。
  const agentAudit: AuditSink = {
    write(entry) {
      fileAudit.write(entry);
      history.recordTool(entry);
    },
    prune(nowMs) {
      return fileAudit.prune?.(nowMs) ?? 0;
    },
  };
  // 工具权限覆盖（P3）：每次执行现读配置里的 main.mcp.permissions——改完下一条工具调用就生效。
  // 免审只对 L0/L1 生效（见 tool-permissions 的 resolvePermission），写操作照旧人工确认。
  const permissions = createToolPermissions({
    read: () => mcpBlock().permissions,
    warn: (message) => log.warn(message),
  });
  const tools = createPetToolRuntime({
    root: userRoot,
    approval: approvals.gate,
    audit: agentAudit,
    permissions,
    // IM 里只读 MCP 工具免审：用户显式开启才生效；每次调用现读，保存设置后下一条就生效。
    readOnlyAutoApprove: () => mcpBlock().autoApproveReadOnly === true,
  });
  // MCP：管理器接管挂载（P2）。**不阻塞启动**——server 起得慢、连不上，都不该让桌宠起不来；
  // 面板的「重连」走同一个 reload 入口：先收旧传输（结束子进程）与旧工具，再按当前 mcp.json 连。
  // 插件包（P4）：配置式工具包——启用后它声明的 MCP server 参与挂载（代码在外部进程里跑）。
  // 命令白名单来自配置 main.mcp.allowedRunners；缺省那份写在 assets/config.jsonc 里。
  const plugins = createPluginStore({
    root: userRoot,
    allowedRunners: () => {
      const configured = mcpBlock().allowedRunners;
      return Array.isArray(configured) && configured.length > 0
        ? configured.map((one) => String(one))
        : DEFAULT_ALLOWED_RUNNERS;
    },
    log,
  });
  // 宠物包：把一套文件宠物（配置 + 表情包 + 动画 + 角色图）导出成目录再导回来。
  // 只碰数据根下的 pet/、pet-packs/、pet-trash/，不接受任意外部路径。
  const petPacks = createPetPackStore({ root: userRoot, petDir: petConfigDir, log });

  // 代码插件（P5）：启用中的插件在**子进程**里跑，只占能力、不占工具（工具走 MCP）。
  // 起不来就停在 failed（面板看得到原因），不自动重启——否则一个写坏的插件会变成崩溃循环。
  const pluginRuntime = createPluginSupervisor({
    store: plugins,
    registrar: { registerVoiceProvider, registerChatMemoryProvider, registerBalanceProvider },
    log,
  });
  void pluginRuntime.refresh().catch((error: unknown) => {
    log.warn('[pet-xiaobai] 插件运行时装配异常：' + (error instanceof Error ? error.message : String(error)));
  });
  ctx.effect(() => () => pluginRuntime.dispose(), 'pet-xiaobai: plugin runtime');

  const mcp = createMcpManager({
    runtime: tools,
    file: join(userRoot, 'mcp.json'),
    extraServers: () => plugins.enabledServers(),
    log: (level, message) => log[level](message),
  });
  void mcp.reload().catch((error: unknown) => {
    log.warn('[pet-xiaobai] MCP 挂载异常：' + (error instanceof Error ? error.message : String(error)));
  });
  ctx.effect(() => () => mcp.dispose(), 'pet-xiaobai: mcp');

  // 工作状态联动快照（/work-status 端点响应，浏览器 1s 轮询）：state = 当前活动状态（null = 空闲），
  // task = 当前任务详情。state 与 task 都按会话存——全局单值会让一次任务详情跟着此后所有会话活动
  // 一直显示（issue #59）。气泡文案不在此：浏览器读配置 events.workStatusTexts。
  // 进程内内存态：重启回空闲；每次会话事件有实际状态变化才更新。
  const workStatus = new WorkStatusStore();

  /** 外部写入槽：固定会话 id，最后写入者生效；不做多写者仲裁/租约/会话管理 */
  const EXTERNAL_WORK_SESSION = 'api';

  let externalWorkSeq = 0;

  /** 推进外部写入序号并返回新值：每发生一次外部写入前进一拍，前端据此判断是否新的一次写入。 */
  const nextExternalWorkSeq = (): number => (externalWorkSeq += 1);

  return {
    userRoot,
    tools,
    log,
    configPaths,
    userConfigPath,
    petConfigDir,
    thumbUserRoot,
    memesUserRoot,
    memeDirsFor,
    optionalService,
    standaloneAiPolicy,
    standaloneAiBalance,
    standaloneDeepseekKey,
    standaloneAzureSpeech,
    credentials: ports.credentials,
    messages: ports.messages,
    state,
    stats,
    menuRegistry,
    playback,
    pageVisibility,
    fps,
    llmLatency,
    runs,
    approvals,
    history,
    autostart: createAutostart(),
    plugins,
    petPacks,
    pluginRuntime,
    mcp,
    workStatus,
    EXTERNAL_WORK_SESSION,
    nextExternalWorkSeq,
  };
}
