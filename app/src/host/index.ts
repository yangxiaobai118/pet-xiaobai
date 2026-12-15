/**
 * 插件入口：Cordis 插件，把 host 半侧的配置、路由、斜杠命令、轮询与桌面 Helper 装配到 ctx。
 * 装配顺序不能改：`getHandlePetRoute` 惰性取用（`httpRoute` 在本函数后段才创建），`startHelper` 必须最后调用。
 * @module pet-xiaobai/src/host/index
 */
import { createHostSetup } from './plugin/setup.ts';
import { readAllConfig } from './config.ts';
import { currentEnvironment, setCityProvider } from './environment.ts';
import { createHttpRoute, registerHttpRoute } from './plugin/http-route.ts';
import { registerLifecycle } from './plugin/lifecycle.ts';
import { registerChatCommand } from './plugin/command-chat.ts';
import { registerPetCommand } from './plugin/command-pet.ts';
import { registerLoops } from './plugin/loops.ts';
import { registerBalanceCommand } from './plugin/command-balance.ts';
import { registerSessionWatch } from './plugin/session-watch.ts';
import { createDesktopHelper } from './plugin/desktop-helper.ts';
import { createBalancePoll } from './plugin/balance-poll.ts';
import { createChatMemory } from './plugin/chat-memory.ts';
import { ASSISTANT_CHANNELS_FILE, createChannelConfig } from './assistant/channel-config.ts';
import { createAssistantSurface } from './assistant/surface.ts';
import { generateChat } from './chat.ts';
import { ensurePowerContextMemory } from './memory/powercontext.ts';
import { createSessionNotify } from './plugin/session-notify.ts';
import { createPetLookup } from './plugin/pet-lookup.ts';
import { createDownloadReport } from './plugin/download-report.ts';
import { createWorkStatusBridge } from './plugin/work-status-bridge.ts';
import { registerTodoReminders } from './plugin/todo-reminders.ts';
import {
  DEEPSEEK_OFFICIAL_PROVIDER_ID,
  ensureDeepseekOfficialProvider,
} from './balance/providers/deepseek-official.ts';
import { ensureDeepseekAccountProvider } from './balance/providers/deepseek-account.ts';
import { ensureCommandCodeProvider } from './balance/providers/commandcode.ts';
import { ensureOpencodeGoProvider } from './balance/providers/opencode-go.ts';
import { listBalanceProviders } from './balance/index.ts';
import { ensureDeepseekAsrProvider } from './voice/builtin-deepseek-asr.ts';
import { ensureDeepseekTtsProvider } from './voice/builtin-deepseek-tts.ts';
import { ensureDshSpeechProvider } from './voice/builtin-dsh.ts';
import { ensureAzureProvider } from './voice/builtin-azure.ts';
import { createAzureConfigResolver } from './voice/azure.ts';
import { createDshHostPorts } from '../adapters/dsh/ports.ts';
import type { PetImageSink } from './image-attachment.ts';
import { createVoiceService } from './voice/speak.ts';
import { createHearService } from './voice/hear.ts';
import { listChatMemoryProviders } from './chat-memory-provider.ts';
import { TODO_FILE_NAME, TodoStore } from './todo/store.ts';
import { NOTE_FILE_NAME, NoteStore } from './note/store.ts';
import { join } from 'node:path';
import type { PetRouteDeps } from './routes/types.ts';
import type { HostContext } from './plugin/context.ts';

/** 插件行 id（与 cordis.patch.yml 一致） */
export const name = 'pet';
/** 需要注入的服务：webServer（路由）+ agentDefaultModel（当前服务商）+ credentials（凭证）+ llm（对话模型调用）+ commands（/balance 斜杠命令）+ connection（桌面 Helper「打开 AI 设置」用的已鉴权站点 URL） */
export const inject = ['webServer', 'agentDefaultModel', 'credentials', 'llm', 'commands', 'connection'];

/** 检索查询的改写提示词：结合最近几轮还原指代，只要一条能拿去检索的查询，不要解释、不要多行。 */
const REWRITE_QUERY_SYSTEM =
  '把用户这句话改写成一条用于检索长期记忆的查询：结合最近几轮对话还原「它」「那个」「继续」这类指代，保留检索需要的名词与限定词，去掉寒暄、语气词与称呼，不要解释、不要引号、不要换行。只输出这条查询本身。';

/**
 * 宿主插件主体：注册 `/pet-xiaobai` 前缀路由与斜杠命令（/balance /pet /chat）。
 *
 * 入参故意收得宽：真实调用方传的是 DSH 的 Cordis ctx（本仓库没有它的完整静态类型），
 * 独立模式与测试传的是运行时装配出来的对象（甚至只有几个成员）。两者都在这里收窄成
 * HostApi，之后函数体内一律按契约使用——把「哪里依赖宿主服务」交给编译器看守。
 * @param raw - DSH 注入的 ctx 或测试用的假 ctx。
 */
export function apply(raw: HostContext | Record<string, unknown>): void {
  const ctx = raw as HostContext;
  // 宿主私有能力（凭据 / 主目录 / 消息语义）由适配层翻成内核端口，再交给装配：
  // 这样 host 代码只依赖 core/host-api 的契约，独立构建里同一份代码换成替身即可加载。
  const ports = createDshHostPorts(ctx);
  const setup = createHostSetup(ctx, ports);
  const {
    userRoot,
    log,
    configPaths,
    thumbUserRoot,
    memeDirsFor,
    standaloneAiPolicy,
    standaloneAiBalance,
    state,
    playback,
    workStatus,
    EXTERNAL_WORK_SESSION,
    nextExternalWorkSeq,
  } = setup;
  const workStatusBridge = createWorkStatusBridge({ state, workStatus, EXTERNAL_WORK_SESSION });
  const { publishWorkStatus, stopWorkStatusFlush } = workStatusBridge;
  const downloadReport = createDownloadReport({
    EXTERNAL_WORK_SESSION,
    nextExternalWorkSeq,
    publishWorkStatus,
    workStatus,
  });
  const { reportDownload, stopDownloadSlotTimer } = downloadReport;
  const petLookup = createPetLookup({ state, configPaths });
  const { lock, sleep, sleepRefusalText } = petLookup;
  const sessionNotify = createSessionNotify({ ctx, publishWorkStatus, state, workStatus });
  const {
    pushNotifyFrame,
    turnFlags,
    terminalTimers,
    lastTodoText,
    lastReplyText,
    toolsInFlight,
    cancelTerminalCleanup,
    scheduleTerminalCleanup,
    notifyActivityTimers,
    scheduleCompletionNotify,
  } = sessionNotify;
  // 天气城市覆盖：配置里写了就按它查，不再由 IP 归属地库决定。
  // 只注入这一次——/environment 路由与 system 时间行调的是同一个 currentEnvironment，
  // 各自再去读配置就会出现「气泡说扬州、碎碎念说南京」。
  setCityProvider(() => {
    const city = readAllConfig(configPaths).main?.environmentCity;
    return typeof city === 'string' && city.trim() !== '' ? city.trim() : undefined;
  });
  const chatMemory = createChatMemory({
    ctx,
    configPaths,
    log,
    memeDirsFor,
    messages: setup.messages,
    llmLatency: setup.llmLatency,
    runs: setup.runs,
    approvals: setup.approvals,
    tools: setup.tools,
    playback,
    state,
    userRoot,
  });
  const { lastWhisperAt, publishWhisper, publishSleepTalk, chatWithPet, getActivePetId, setActivePetId } = chatMemory;

  const balancePoll = createBalancePoll({
    ctx,
    configPaths,
    credentials: setup.credentials,
    getActivePetId,
    log,
    state,
    standaloneAiBalance,
  });
  const { effectivePetList, balancePeriodSec, whisperPeriodSec, refreshBalance, resolveActivePetId, petDisplayName } =
    balancePoll;

  // 待办清单：一份用户级数据（不分宠物），落盘在插件数据根；提醒循环与 /todos 路由共用同一个实例。
  const todos = new TodoStore({ file: join(userRoot, TODO_FILE_NAME), log });

  // 笔记清单：同样是一份用户级数据（不分宠物）。与待办各占一个文件、各有一条串行队列，
  // 互不阻塞——笔记保存要重写整个文件，不该排在待办提醒后面。
  const notes = new NoteStore({ file: join(userRoot, NOTE_FILE_NAME), log });

  const desktopHelper = createDesktopHelper({
    ctx,
    configPaths,
    effectivePetList,
    log,
    reportDownload,
    thumbUserRoot,
    // 惰性取用：handlePetRoute 在下方装配，Helper 只在启动/收请求时才真正调用它
    getHandlePetRoute: () => httpRoute.handlePetRoute,
  });
  const { startHelper, stopHelperAndWait, markDisposed } = desktopHelper;

  // 内置余额服务商与第三方走同一条注册路径：先登记，查询与目录才解析得到。
  // 登记顺序即 `GET /balance/providers` 的展示顺序，内置因此排在第三方前面。
  ensureOpencodeGoProvider();
  ensureCommandCodeProvider();
  ensureDeepseekOfficialProvider();
  ensureDeepseekAccountProvider();

  // 内置语音实现与第三方走同一条注册路径：先登记，两个服务才解析得到各自的实现。
  // 识别那侧惰性依赖宿主服务，没装语音输入插件也能登记——调用时才回 unsupported。
  // Azure 的密钥与区域现取，优先级见 createAzureConfigResolver：设置页 > 凭据通道 > 环境变量。
  // 独立模式有设置页那份（落受控密钥文件），DSH 模式没有 → 回落凭据通道，再不行回落环境变量。
  ensureAzureProvider({
    resolveConfig: createAzureConfigResolver({
      credentials: ports.credentials,
      local: setup.standaloneAzureSpeech,
    }),
  });
  ensureDshSpeechProvider({ speechToText: () => setup.optionalService('speechToText') });
  // DeepSeek 官方语音：鉴权复用 DSH 的 DEEPSEEK_API_KEY，与余额那条路一致；
  // 独立模式依次借「语音专用 key」和「余额选 DeepSeek 时的那把」，最后才回落凭据通道
  const resolveDeepseekKey = async (): Promise<string | undefined> => {
    const dedicated = setup.standaloneDeepseekKey();
    if (dedicated) return dedicated;
    const standalone = setup.standaloneAiBalance();
    if (standalone?.provider === DEEPSEEK_OFFICIAL_PROVIDER_ID && standalone.apiKey) return standalone.apiKey;
    return ports.credentials.resolveByName('DEEPSEEK_API_KEY');
  };
  ensureDeepseekTtsProvider({ resolveKey: resolveDeepseekKey });
  ensureDeepseekAsrProvider({ resolveKey: resolveDeepseekKey });

  /** 读配置里的长期记忆段：每次现读，改完配置不必重启。 */
  const memoryBlock = (): Record<string, unknown> => {
    const block = readAllConfig(configPaths).main?.memory;
    return block && typeof block === 'object' ? (block as Record<string, unknown>) : {};
  };
  /** 读 `memory.powercontext` 里的一项；缺段或类型不对回默认。 */
  const powerContextField = (key: 'endpoint' | 'token'): string => {
    const conf = memoryBlock().powercontext;
    if (!conf || typeof conf !== 'object') return '';
    const value = (conf as Record<string, unknown>)[key];
    return typeof value === 'string' ? value : '';
  };
  // 长期记忆：PowerContext 是本机自建服务，地址与令牌来自配置。
  // 查询优化默认关闭——指代指向的通常是刚说过的话，那些轮次本来就在对话历史里；
  // 打开后才复用对话模型改写（空配图池加空动作名单 = 纯文本生成，不注入指令也不解析动作），并带上最近两轮。
  ensurePowerContextMemory({
    endpoint: () => powerContextField('endpoint'),
    token: () => powerContextField('token'),
    rewrite: async ({ userText, history }) => {
      const conf = memoryBlock().powercontext;
      const enabled = conf && typeof conf === 'object' && (conf as Record<string, unknown>).optimizeQuery === true;
      if (!enabled) return undefined;
      const result = await generateChat(
        {
          ctx,
          system: REWRITE_QUERY_SYSTEM,
          history,
          userText,
          pool: [],
          actions: [],
        },
        { messages: setup.messages },
      );
      return result.ok ? result.text : undefined;
    },
  });

  // 助理（远程通道）P0：回环通道 + 会话映射 + 审批转发。
  // 执行核就是上面这一条 `chatWithPet`（run/工具/审批/审计都复用），这里只负责装配。
  // 会话映射落盘在用户数据根，审批转发订阅人工确认网关（卡片因此能发到会话里，本机界面照旧可用）。
  // 真 IM 通道（P1）：凭证来自「环境变量 + 面板写的 assistant-channels.json」，环境变量优先。
  // 缺项时通道不注册、只留「缺什么」给面板；一个都没配是正常状态——P0 的回环通道照旧可用。
  const assistantChannels = createChannelConfig({
    file: join(userRoot, ASSISTANT_CHANNELS_FILE),
    env: process.env,
    log: { warn: (message: string) => log.warn(message) },
  });
  const channelPlan = assistantChannels.plan();
  for (const item of channelPlan.pending) {
    log.info('[pet-xiaobai] 助理通道未启用：' + item.id + '（' + item.reason + '）');
  }
  for (const channel of channelPlan.channels) {
    log.info('[pet-xiaobai] 助理通道已启用：' + channel.id + '（' + channel.label + '）');
  }
  const assistant = createAssistantSurface({
    userRoot,
    approvals: setup.approvals,
    chatWithPet,
    resolvePetId: resolveActivePetId,
    log,
    // IM 图片（Telegram 照片等）走与 /chat 同一个附件服务：独立模式是用户数据根下的本地存储，
    // DSH 宿主是宿主 attachments 服务。落盘后拿到的 PetImageRef 直接交给 chatWithPet。
    saveImage: async (image) => {
      const sink = setup.optionalService('attachments') as PetImageSink | undefined;
      if (typeof sink?.saveImages !== 'function') throw new Error('当前模式不支持图片');
      const refs = await sink.saveImages([{ data: image.data, mediaType: image.mediaType }]);
      const ref = refs[0];
      if (ref === undefined) throw new Error('附件服务未返回图片引用');
      return ref;
    },
    extraChannels: channelPlan.channels,
    pendingChannels: channelPlan.pending,
  });
  ctx.effect(
    () => () => {
      assistant.dispose();
    },
    'pet-xiaobai: assistant channels',
  );

  const deps: PetRouteDeps = {
    ...setup,
    ...petLookup,
    ...workStatusBridge,
    ...chatMemory,
    ...balancePoll,
    ...desktopHelper,
    ...sessionNotify,
    assistant,
    assistantChannels,
    ctx,
    todos,
    notes,
    // 环境查询：/environment 与 system 时间行共用同一个取数口。
    // 传了 city 就照传（空串 = 忽略配置、按 IP 定位，设置页「检测」走这条）；
    // 没传则交回 currentEnvironment 里注入的读取口。
    environment: (opts?: { fresh?: boolean; city?: string }) =>
      currentEnvironment({
        force: opts?.fresh === true,
        ...(opts?.city === undefined ? {} : { city: opts.city }),
      }),
    // 语音合成：缓存落 userRoot，失败只留日志，不打断宿主。
    // 请求没带音色时用配置里的那个值——代码里没有第二份默认音色。
    voice: createVoiceService({
      userRoot,
      log,
      configuredVoice: () => {
        const name = readAllConfig(configPaths).main?.voiceName;
        return typeof name === 'string' && name ? name : undefined;
      },
    }),
    // 语音识别：实现来自注册表；请求没带 provider 时用配置里的那个值，没有第二份默认
    speech: createHearService({
      configuredProvider: () => {
        const provider = readAllConfig(configPaths).main?.speechProvider;
        return typeof provider === 'string' && provider ? provider : undefined;
      },
    }),
    // 余额服务商目录：设置页据此渲染下拉，配置项 balanceProvider 的取值就来自它
    balance: { list: listBalanceProviders },
    // 长期记忆实现目录：设置页据此渲染下拉，配置项 memoryProvider 的取值就来自它
    memory: { list: listChatMemoryProviders },
  };
  const httpRoute = createHttpRoute(deps);
  registerHttpRoute(ctx, httpRoute.handlePetRoute);

  registerSessionWatch({
    ctx,
    isAutomationSilent: () => readAllConfig(configPaths).main?.automationSilent === true,
    cancelTerminalCleanup,
    lastTodoText,
    lastReplyText,
    notifyActivityTimers,
    publishWorkStatus,
    pushNotifyFrame,
    scheduleCompletionNotify,
    scheduleTerminalCleanup,
    terminalTimers,
    toolsInFlight,
    turnFlags,
    workStatus,
  });

  registerBalanceCommand({ ctx, effectivePetList, refreshBalance, sleep, sleepRefusalText });

  registerLoops({
    ctx,
    balancePeriodSec,
    configPaths,
    lastWhisperAt,
    lock,
    log,
    pageVisibility: setup.pageVisibility,
    publishWhisper,
    publishSleepTalk,
    refreshBalance,
    sleep,
    standaloneAiPolicy,
    whisperPeriodSec,
  });

  registerPetCommand({ ctx, effectivePetList, petDisplayName, resolveActivePetId, setActivePetId });

  registerChatCommand({ ctx, chatWithPet, log, publishWhisper, resolveActivePetId, sleep, sleepRefusalText });

  // 待办提醒：随插件生命周期起停；锁被第三方持有时由 pickReminderSpeaker 跳过该宠物。
  // 播报开关现读现用：改配置后下一次提醒即生效，不必重启。
  registerTodoReminders({
    ctx,
    effectivePetList,
    isVoiceTodoEnabled: () => readAllConfig(configPaths).main?.voiceTodoEnabled === true,
    lock,
    log,
    sleep,
    state,
    todos,
    waiterCount: () => state.waiterCount(),
  });

  registerLifecycle({
    ctx,
    lock,
    markDisposed,
    playback,
    state,
    stopDownloadSlotTimer,
    stopHelperAndWait,
    stopWorkStatusFlush,
  });

  // 路由就绪后拉起桌面 Helper（Electron 缺失时仅告警，不影响 DSH 与浏览器 overlay）
  startHelper();
}
