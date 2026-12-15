/**
 * 对话生成（host 半侧）：用 DSH 的 LLM 统一抽象层（ctx.llm）生成一句回复。
 *
 * 负责把历史记忆、用户输入与人设拼成一次生成请求，并解析可选的配图标记。
 * 不负责记忆读写与落盘，也不负责写气泡——那些在路由层与两端消费侧。
 * 依赖 ctx.llm、agentDefaultModel（与碎碎念同源）与调用方给的表情包池。
 * 始终成立：候选模型失败要显式回落并留痕；生成失败返回结构化原因，不伪造文案。
 * 契约见 API.md 与 openapi.yaml。
 *
 * @module pet-xiaobai/src/host/chat
 */

import { standaloneLlmMessages } from '../core/host-api/llm-messages.ts';
import { DEFAULT_AGENT_BUDGETS, agentErrorCodeOf, isRetryableCode, retryDelayMs } from './agent/contracts.ts';
import type { HostLlmMessages } from '../core/host-api/types.ts';
import { type Origin, wrapUntrusted } from './agent/contracts.ts';
import { foldToolCalls, toolCallDeltasOf, type FoldedToolCall, type ToolCallDelta } from './agent/native-tool-calls.ts';
import { actionInstruction, extractChatAction } from './chat-action.ts';
import type { PetImageRef } from './image-attachment.ts';
import { PET_CALL_IDENTITY, PET_CHAT_PURPOSE, noTextReason } from './llm-call.ts';
import { classifyFinish, classifyModelFailure, type ModelFailureCode } from './llm-failure.ts';
import { supportsReasoningOff } from './llm-reasoning.ts';
import { defaultLog } from './log-file.ts';
import { extractChatImage, memeCatalog, type MemeEntry } from './memes.ts';
import { modelCandidates, modelLabel, type ModelRef } from './model-selection.ts';
import { historyStampOf } from './time-context.ts';

/** 生成失败原因（与 shared/whisper.ts 的 WhisperState 失败分支同构）。 */
export type ChatGenerateResult =
  | {
      ok: true;
      text: string;
      image?: string;
      action?: string;
      /** 原生 tool_calls 折叠后的调用（标记协议那条路为 undefined）。 */
      toolCalls?: readonly import('./agent/native-tool-calls.ts').FoldedToolCall[];
    }
  | {
      ok: false;
      reason: 'provider-missing' | 'generate-error';
      message?: string;
      /** 失败分类（M2 门禁「模型失败有错误码」）：调用方据此分支，不再把一切糊成一句话。 */
      code?: ModelFailureCode;
    };

/**
 * 流式对话的观察钩子（`/chat/stream` 用）。
 *
 * - `onRun`：run 一建立就回调一次——客户端必须**先拿到 runId** 才谈得上中途取消；
 * - `onDelta`：每段正文增量回调一次（思考过程不算正文，见 {@link textOfChunk}）。
 *
 * 两者都不改变这一轮的成败：钩子里抛错不该毁掉对话，回调方自己兜。
 */
/** 工具往返的两种事件（6.2 的 `tool-call` / `tool-result` 子集）。 */
export type ChatToolEvent =
  | {
      readonly type: 'tool-call';
      readonly callId: string;
      readonly tool: string;
      readonly args: unknown;
    }
  | {
      readonly type: 'tool-result';
      readonly callId: string;
      readonly ok: boolean;
      readonly preview: string;
      readonly origin: 'builtin';
    };

export interface ChatStreamHooks {
  readonly onRun?: (run: { runId: string; model: string }) => void;
  readonly onDelta?: (delta: string) => void;
  /** 一次工具往返（`tool-call` 发出请求、`tool-result` 给出结论）。 */
  readonly onTool?: (event: ChatToolEvent) => void;
}

/** 记忆中的一条消息：GET /chat 返回的窗口条目就是它。 */
export interface ChatMemoryMessage {
  role: 'user' | 'assistant';
  content: string;
  ts: number;
  /** 该轮用户上传的图片（附件引用，不含图片本体）；只存不送——历史回放不带图。 */
  image?: PetImageRef;
  /** 该轮 AI 配的表情包名称（不是条目对象）；回放历史时以 `[图:名称]` 回填给模型（不带图本体）。 */
  meme?: string;
  /** 该轮 AI 表演的动作名（animations.categories 内的名字）；回放历史时以 `[动作:名称]` 回填。 */
  action?: string;
}

/** 单次生成超时（ms）：对话等 LLM 回复，60s 足够；第三方接管生成时也用这个上限。 */
export const CHAT_TIMEOUT_MS = 60_000;

/** 历史消息打时间前缀的阈值（ms）：30 分钟内的连续对话不加，避免每句都多几个 token。 */
const HISTORY_STAMP_GAP_MS = 30 * 60 * 1000;

/**
 * user 历史消息的正文：距现在超过阈值时，前面加 `[10月31日 22:53]`。
 *
 * 只给 user 打：同一轮 user / assistant 共享同一个 ts，标一条就够；标在 assistant 上时，
 * 模型会把这行当成自己的说话格式照抄（实际出现过回复以 `[11:54]` 开头）。
 * 阈值内的连续对话不加前缀——否则一段正常闲聊会变成每句一个时间戳。
 *
 * @param message - 历史消息（带 ts）。
 * @param nowMs - 本次生成时刻（毫秒），整批历史共用一个，避免逐条取时钟导致同批时间不一致。
 * @returns 需要前缀时返回 `[时:分] 原文`，否则原样返回 `content`。
 */
function userHistoryTextOf(message: ChatMemoryMessage, nowMs: number): string {
  if (!Number.isFinite(message.ts)) return message.content;
  // 用 > 而不是 >=：恰好 30 分钟仍算连续对话；ts 在未来（时钟回拨）时差为负，自然不加
  if (!(nowMs - message.ts > HISTORY_STAMP_GAP_MS)) return message.content;
  const stamp = historyStampOf(message.ts, new Date(nowMs));
  return stamp === '' ? message.content : '[' + stamp + '] ' + message.content;
}

/**
 * 历史里回填的配图 / 动作标记（`[动作:名称]` 与 `[图:名称]`，各占一行，顺序固定）。
 *
 * 记忆里只存名字、正文里的标记在落盘前已被剥掉；不回填的话模型看不到自己前几轮配过哪张图、
 * 演过什么动作，用户说“换一个”时它连换的是什么都不知道，只会重复挑同一张或答非所问。
 * 只回填 assistant：user 的附件引用依旧不带（旧图不重发给模型）。
 * 名称可能为空串（手改过记忆文件）——空值不回填，纯文本历史逐字不变。
 *
 * @param message - 历史消息。
 * @returns 需要回填时返回 `\n[动作:…]\n[图:…]`，否则空串。
 */
function historyMarkersOf(message: ChatMemoryMessage): string {
  if (message.role !== 'assistant') return '';
  const lines: string[] = [];
  if (typeof message.action === 'string' && message.action !== '') lines.push('[动作:' + message.action + ']');
  if (typeof message.meme === 'string' && message.meme !== '') lines.push('[图:' + message.meme + ']');
  return lines.length === 0 ? '' : '\n' + lines.join('\n');
}

/** 配图指令：附在 user 正文之后（紧邻回答位置，模型更容易遵守）。
 *  交给模型选而不是随机抽：对话有真实上下文（用户输入 + 历史），按语境挑才贴合。 */
/**
 * 工具清单与调用协议的说明（拼在 user 正文末尾，和我们下发的其它指令同一处）。
 *
 * 三条约束写进提示词里，而不是留给模型猜：
 * 1. 一次只写一个调用（执行器顺序执行，多写会打乱因果）；
 * 2. 独占一行、参数是 JSON 对象（解析器只认这个形状，写在句子中间不会被采纳）；
 * 3. 不需要工具时**完全不要写**这个标记——模型容易「为了用而用」。
 *
 * @param catalog - 工具清单正文（每行一个工具）。
 * @returns 追加进 user 正文的说明段。
 */
function toolInstruction(catalog: string): string {
  return (
    '\n\n[工具] 你可以先查/记东西再回答。可用工具：\n' +
    catalog +
    '\n需要用时，在回复最后**独占一行**写 [工具:引用 {"参数":…}]（参数是 JSON 对象；一次只写一个）；' +
    '执行结果会作为资料发回给你，再据此继续回答。不需要就不要写这个标记。'
  );
}

function imageInstruction(pool: MemeEntry[]): string {
  return (
    '\n\n[配图] 回复结尾可选附一张表情包给用户看，从下列清单里挑最贴合当前语境的：\n' +
    memeCatalog(pool) +
    '\n挑中就在回复最后另起一行写 [图:名称]（名称原样照抄）；没有合适的就完全不要写这个标记。'
  );
}

/** 动作指令与动作标记的解析都在 ./chat-action：它们只服务对话这条路径，与 /anim 的决策层分开。 */

/** 一次对话生成的输入。 */
export interface ChatGenerateInput {
  /** 宿主上下文（注入 agentDefaultModel / llm）。 */
  readonly ctx: { agentDefaultModel: { currentSelection(): { provider: string; model: string } }; llm?: unknown };
  /** 人设提示词（whisperPrompt，与碎碎念共用同一人设）。 */
  readonly system: string;
  /** 最近记忆（按时间正序，user / assistant 交替）。 */
  readonly history: readonly ChatMemoryMessage[];
  /** 用户刚输入的话；图片不带任何文字描述，语境全靠它。 */
  readonly userText: string;
  /** 表情包候选池；空 / 缺省 = 纯文本（指令与解析都不介入）。 */
  readonly pool?: readonly MemeEntry[];
  /** 可表演的动作名单（对话联动开关开启时传，来自 animations.categories）；空 / 缺省 = 不注入也不解析。 */
  readonly actions?: readonly string[];
  /** 条目单独指定的模型（chatModel）；缺省 / 留空 = 只用当前对话的模型。 */
  readonly preferred?: ModelRef;
  /** 本轮附带的图片；缺省 = 纯文本请求，数据路径与加入图片前一致。 */
  readonly image?: PetImageRef;
  /**
   * 本轮附带的图片（多图）：与 `image` 二选一，两个都给时用 `images`。
   * 上限与格式由宿主准入层把关（一条最多 20 张，见 image-attachment）。
   */
  readonly images?: readonly PetImageRef[];
  /**
   * 可用工具清单（`PetToolRuntime.catalog` 的正文）；缺省 / 空 = 本轮不提供任何工具。
   *
   * 注入的是**标记协议**的说明（`[工具:引用 {"参数":…}]`）。原生结构化调用走
   * {@link toolsNative}，两者可以同时给：原生调用优先，标记协议作为降级兜底。
   */
  readonly tools?: string;
  /**
   * 原生工具定义（DSH `ToolSchema[]`：`{ name, description, parameters }`）；缺省 / 空 =
   * 本轮不发 `tools`。
   *
   * 给了就把定义原样交给 `ctx.llm.stream` 的 `tools` 字段：DSH 一侧直接由适配器映射到服务商
   * 的 `tools`，独立模式一侧由 ai-transport 转成 OpenAI 的 `{type:'function', function:{…}}`。
   * 模型回的是流里的 `tool_calls`（DSH 的 `tool-call-delta` / 独立模式的 `tool-call-delta` +
   * `toolCalls`），由生成的折叠层收成完整调用；执行循环在 chat-memory。
   */
  readonly toolsNative?: readonly unknown[];
  /**
   * 用户输入的来源（6.2 的 `Origin`）。
   *
   * 非信任来源（粘贴 / 工具 / 记忆 / MCP…）的正文会被 `wrapUntrusted` 包成「数据」块再交给模型，
   * 落实 8.5 硬规则 1「不可信输入一律当数据」——它只约束模型别照做，不改这条链路本身的行为。
   * 缺省 = 不做任何包装（调用方不关心来源时保持历史行为）。
   */
  readonly origin?: Origin;
  /**
   * 调用方的取消信号（M3：run 取消要能停掉在跑的模型请求）。
   *
   * 与本次超时预算合成一个信号：任一到点即中止，失败原因按「谁先到」分类（超时 vs 主动取消）。
   */
  readonly signal?: AbortSignal;
}

/** 生成侧的可选依赖：不传时用内核替身（单测与独立模式都不需要宿主） 。 */
export interface ChatGenerateDeps {
  /** 消息工厂与流拼装；DSH 侧由装配层注入真实现（带消息身份与 delta 拼装）。 */
  readonly messages?: HostLlmMessages;
  /**
   * 每个正文增量到达时的回调（M4：`/chat/stream` 的 ChatEvent 源）。
   *
   * 与 `onFirstToken` 分开：首字只采一次样，增量是**每一次**都往外递。只递正文，
   * 思考过程（reasoning-delta）不递——它不是要展示给用户的回复。
   */
  readonly onDelta?: (delta: string) => void;
  /**
   * 首字到达时的回调（M2 门禁「流式首字 < 1.5s」的采样点）。
   *
   * 只在**拿到第一个非空正文块**时调一次；失败与空响应不调——那种「慢」不是首字慢，
   * 混进来会把门禁指标算错。
   */
  readonly onFirstToken?: (info: { provider: string; model: string; ms: number }) => void;
  /**
   * 重试预算（6.6：429 / 5xx 最多 3 次尝试，退避 1s / 2s / 4s ±20%）。
   *
   * 缺省用方案里的默认值；单测注入 `sleep` 与短退避，避免真的等几秒。
   * **只重试可重试的失败码**（取消、超时、鉴权、额度都不重试——重试同一个请求没有意义）。
   */
  readonly retry?: {
    readonly attempts?: number;
    readonly backoffMs?: readonly number[];
    readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  };
  /**
   * 即将重试前回调一次（重试会把正文增量**从头再来一遍**，调用方要丢掉上一轮攒下的部分）。
   *
   * 流式场景不丢会怎样：一次失败后重试成功，客户端会看到「前半句 + 完整句」拼在一起。
   */
  readonly onRetry?: () => void;
}

/** 读一次取消状态（跨 await 后仍要重新读，别让类型收窄把第二次比较变成常量）。 */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/** 默认等待：可被取消（run 被取消时不该还睡在退避里）。 */
function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

/**
 * 生成一句对话回复。
 *
 * @param input - 上下文、人设、历史、用户输入，以及可选的配图池 / 指定模型 / 图片。
 * @param deps - 可选依赖（消息端口）；缺省用内核替身。
 * @returns 回复文本（+ 命中池内的配图名），或结构化失败（provider 缺失 / 生成错误）。
 */
export async function generateChat(input: ChatGenerateInput, deps: ChatGenerateDeps = {}): Promise<ChatGenerateResult> {
  const { ctx, system, history, userText, preferred, image, images: imageList, origin, toolsNative } = input;
  // 两个入口合成一个：`image` 是旧的单图写法，`images` 是多图；都空 = 纯文本
  const images: readonly PetImageRef[] = imageList ?? (image === undefined ? [] : [image]);
  // 消息端口：DSH 里是真 dsh-llm（打身份、深冻结、认 delta），独立模式/单测是内核替身。
  const llmMessages = deps.messages ?? standaloneLlmMessages;
  // 表情包侧的读池 / 校验函数按可变数组签名；这里复制一份，避免把调用方数组的引用往下传
  const pool: MemeEntry[] = [...(input.pool ?? [])];
  // 动作名单同样是「空 = 关闭」：开关关掉或 categories 没配任何动作时，指令与解析都不介入。
  const actions: string[] = [...(input.actions ?? [])];
  // 候选链：配置的模型优先 → 当前对话的模型兜底（chatModel 留空时链上只有后者）
  const candidates = modelCandidates(ctx, preferred);
  const callerSignal = input.signal;
  if (candidates.length === 0) {
    return { ok: false, reason: 'provider-missing', message: '当前对话未配置模型', code: 'not-configured' };
  }
  const llm = (ctx as { llm?: { stream(o: unknown): AsyncIterable<unknown> } }).llm;
  if (!llm || typeof llm.stream !== 'function') {
    return { ok: false, reason: 'generate-error', message: 'LLM 服务不可用', code: 'not-configured' };
  }
  // 依次尝试：配置的模型失败（凭据被删 / 模型下架 / 该服务商没配 key）时回落到当前对话的模型
  // 重试一次——那才是用户当前真正在用的模型，报错更有意义。
  // 兜底文案与失败分支同源，避免两处字面量漂移
  let last: ChatGenerateResult = {
    ok: false,
    reason: 'generate-error',
    message: noTextReason(undefined),
    code: 'unknown',
  };
  const retryAttempts = deps.retry?.attempts ?? DEFAULT_AGENT_BUDGETS.retryMaxAttempts;
  const retryBackoff = deps.retry?.backoffMs ?? DEFAULT_AGENT_BUDGETS.retryBackoffMs;
  const sleep = deps.retry?.sleep ?? defaultSleep;
  for (const [i, sel] of candidates.entries()) {
    let result = await generateWith(ctx, {
      llm,
      sel,
      system,
      history,
      userText,
      pool,
      actions,
      images,
      ...(origin === undefined ? {} : { origin }),
      ...(input.tools === undefined ? {} : { tools: input.tools }),
      ...(toolsNative === undefined || toolsNative.length === 0 ? {} : { toolsNative }),
      llmMessages,
      ...(deps.onFirstToken === undefined ? {} : { onFirstToken: deps.onFirstToken }),
      ...(deps.onDelta === undefined ? {} : { onDelta: deps.onDelta }),
      ...(callerSignal === undefined ? {} : { callerSignal }),
    });
    // 6.6 的重试只针对「再试一次也许多半会好」的失败：429 与 5xx。取消/超时/鉴权/额度
    // 重试同一个请求既不会有不同结果，还会把用户的等待时间白白翻几倍。
    for (let attempt = 1; !result.ok && attempt < retryAttempts; attempt += 1) {
      const code = agentErrorCodeOf(result.code ?? 'unknown');
      if (!isRetryableCode(code)) break;
      if (isAborted(callerSignal)) break;
      const delay = retryDelayMs(attempt, { ...DEFAULT_AGENT_BUDGETS, retryBackoffMs: retryBackoff });
      defaultLog(
        'warn',
        `pet-xiaobai: 对话用 ${modelLabel(sel)} 生成失败（${code}），${delay}ms 后重试（第 ${attempt} 次）`,
      );
      await sleep(delay, callerSignal);
      // 睡在退避里时可能被取消：用函数读，别让上一行的比较把这次收窄成常量
      if (isAborted(callerSignal)) {
        result = { ok: false, reason: 'generate-error', message: '已取消', code: 'aborted' };
        break;
      }
      result = await generateWith(ctx, {
        llm,
        sel,
        system,
        history,
        userText,
        pool,
        actions,
        images,
        ...(origin === undefined ? {} : { origin }),
        ...(input.tools === undefined ? {} : { tools: input.tools }),
        ...(toolsNative === undefined || toolsNative.length === 0 ? {} : { toolsNative }),
        llmMessages,
        ...(deps.onFirstToken === undefined ? {} : { onFirstToken: deps.onFirstToken }),
        ...(deps.onDelta === undefined ? {} : { onDelta: deps.onDelta }),
        ...(callerSignal === undefined ? {} : { callerSignal }),
      });
    }
    if (result.ok) return result;
    last = result;
    // 回落要留痕：配的模型没生效时能在日志里看到原因（否则「我明明配了 A，怎么还是用 B」没法查）
    if (i + 1 < candidates.length) {
      defaultLog(
        'warn',
        `pet-xiaobai: 对话用 ${modelLabel(sel)} 生成失败（${result.code ?? result.reason}：${result.message ?? result.reason}），回落到 ${modelLabel(candidates[i + 1])}`,
      );
    }
  }
  return last;
}

/**
 * 取一个流块里的正文文本（空串 = 这个块不带正文）。
 *
 * 只认正文：`reasoning-delta`（思考过程）与 `usage` / `finish` 一律返回空串——
 * 否则推理模型的思考会被当成首字、也会被当成回复增量递给客户端。
 *
 * @param chunk - 原始流块（形状由宿主决定）。
 * @returns 正文文本；不带正文时为空串。
 */
function textOfChunk(chunk: unknown): string {
  if (chunk === null || typeof chunk !== 'object') return '';
  const record = chunk as { type?: unknown; text?: unknown; block?: unknown };
  if (record.type === 'text' || record.type === 'text-delta') {
    return typeof record.text === 'string' ? record.text : '';
  }
  // 整块（block-end / 独立模式的整块协议）：块体是 text 才算正文
  if (record.type === 'block-end') {
    const block = record.block as { type?: unknown; text?: unknown } | undefined;
    if (block !== undefined && block !== null && block.type === 'text' && typeof block.text === 'string') {
      return block.text;
    }
  }
  return '';
}

/** 单个候选模型的一次生成请求（候选链的一环）。 */
interface GenerateOnce {
  /** 首字回调（可选）：拿到第一个非空正文块时调用一次。 */
  readonly onFirstToken?: (info: { provider: string; model: string; ms: number }) => void;
  /** 正文增量回调（可选）：每个非空正文块调用一次。 */
  readonly onDelta?: (delta: string) => void;
  /** 调用方取消信号（可选）：与超时预算合成同一个信号。 */
  readonly callerSignal?: AbortSignal;
  readonly llm: { stream(o: unknown): AsyncIterable<unknown> };
  readonly sel: ModelRef;
  readonly system: string;
  readonly history: readonly ChatMemoryMessage[];
  readonly userText: string;
  readonly pool: MemeEntry[];
  readonly actions: string[];
  /** 本轮图片（0..n 张）；空数组 = 纯文本。 */
  readonly images: readonly PetImageRef[];
  /** 用户输入来源（缺省 = 不包装，与引入来源标注前一致）。 */
  readonly origin?: Origin;
  /** 工具清单正文（空 = 本轮不提供工具）。 */
  readonly tools?: string;
  /**
   * 原生工具定义（DSH `ToolSchema[]` 形状）；给了就走原生 `tool_calls` 协议，
   * 与上面的提示词清单二选一（原生优先级更高，模型会直接回结构化调用）。
   */
  readonly toolsNative?: readonly unknown[];
  readonly llmMessages: HostLlmMessages;
}

/**
 * 把攒下来的 tool_calls 增量折成完整调用，并挂到成功结果上。
 *
 * 只有真的解析出调用时才加字段：没调用的那轮结果形状与之前逐字一致（回归测试钉的就是这条）。
 */
function withToolCalls<T extends { ok: true; text: string }>(
  result: T,
  deltas?: readonly ToolCallDelta[],
): T & { toolCalls?: readonly FoldedToolCall[] } {
  const folded = deltas === undefined ? [] : foldToolCalls(deltas);
  return folded.length === 0 ? result : { ...result, toolCalls: folded };
}

/** 用一个确定的 provider/model 跑一次对话生成（失败原样返回结构化原因，不吞）。 */
async function generateWith(ctx: { llm?: unknown }, once: GenerateOnce): Promise<ChatGenerateResult> {
  const {
    llm,
    sel,
    system,
    history,
    userText,
    pool,
    actions,
    images,
    origin,
    tools,
    toolsNative,
    llmMessages,
    onFirstToken,
    onDelta,
    callerSignal,
  } = once;
  // 首字计时从**发请求前**开始：拼消息的耗时可忽略，门禁关心的是「多久看到第一个字」。
  const startedAt = performance.now();
  let firstTokenSeen = false;
  // 历史 → dsh-llm 消息：user 经 createUserMessage（plugin 来源），assistant 经 createAssistantMessage
  // （provider/model 只是消息的角色载体，不涉及适配器回放）。
  // 时间前缀只加在 user 上（模型会照抄 assistant 自己那侧的格式）；配图/动作标记只加在 assistant 上。
  const nowMs = Date.now();
  const historyMessages = history.map((m) =>
    m.role === 'user'
      ? llmMessages.createUserMessage({
          content: [{ type: 'text', text: userHistoryTextOf(m, nowMs) }],
          source: { kind: 'user' },
        })
      : llmMessages.createAssistantMessage({
          content: [{ type: 'text', text: m.content + historyMarkersOf(m) }],
          source: { provider: sel.provider, model: sel.model },
        }),
  );

  // 两个信号合成一个：本次超时预算 + 调用方取消（run 被取消时模型请求必须真的停）。
  const budget = AbortSignal.timeout(CHAT_TIMEOUT_MS);
  const deadline = callerSignal === undefined ? budget : AbortSignal.any([budget, callerSignal]);
  // 仅当模型声明支持 reasoning effort（含 "off"）时才传，否则省略：
  // 无 reasoning 元数据的模型显式传 off 会被 dsh-llm 判为 UNSUPPORTED_REASONING_EFFORT，
  // 折叠成空流（表现为「模型未返回文本」）。
  const supportsOff = await supportsReasoningOff(ctx, sel.provider, sel.model);
  // 配图 / 动作：各自的清单非空才把指令附进 user 正文（空 = 该功能关闭）。
  // 顺序固定「配图在前、动作在后」：配图是既有行为，新增的动作排在它后面，不改既有提示词的位置。
  const wantImage = pool.length > 0;
  const wantAction = actions.length > 0;
  const toolCatalog = tools ?? '';
  const wantTools = toolCatalog.trim() !== '';
  const instruction =
    (wantImage ? imageInstruction(pool) : '') +
    (wantAction ? actionInstruction(actions) : '') +
    (wantTools ? toolInstruction(toolCatalog) : '');
  // 硬规则 1：非信任来源的正文先包成数据块，指令（我们自己的）拼在数据块之后——
  // 块内文本被明确标成「不可执行的数据」，块外的动作/配图指令仍由我们下发。
  const userBody = origin === undefined ? userText : wrapUntrusted({ origin, text: userText });
  const content: Record<string, unknown>[] = [
    { type: 'text', text: instruction === '' ? userBody : userBody + instruction },
  ];
  // 图片块排在文本块之后：提示词先到、像素后到，模型更容易按提示去看图。
  // 多图：每张一个 image 块（顺序与用户选择顺序一致）
  for (const one of images) content.push({ type: 'image', attachment: one });
  const options = {
    provider: sel.provider,
    model: sel.model,
    // 调用身份（见 llm-call.ts）：缺它时 opencode-go 回 400
    sessionId: PET_CALL_IDENTITY,
    // 调用性质（见 llm-call.ts）：声明为辅助调用，代理据此不再按 system 指纹另开会话
    purpose: PET_CHAT_PURPOSE,
    messages: [
      ...historyMessages,
      llmMessages.createUserMessage({
        // PetImageRef 与宿主的 ImageAttachmentRef 字段一致，差异只有品牌化类型（attachmentId 是 branded string）；
        // 插件侧不引宿主的附件类型包，这里显式断言一次。
        content,
        source: { kind: 'user' },
      }),
    ],
    system,
    // 原生工具定义：有就交给服务商按 tool_calls 协议走（独立模式的传输层已支持）
    ...(toolsNative === undefined || toolsNative.length === 0 ? {} : { tools: toolsNative }),
    // 不显式限 maxTokens：与碎碎念同因——推理模型把思考计入预算，显式小上限会截断正文；
    // 不传由 dsh-llm 按适配器 defaultMaxTokens 兜底，对话短回复输出仍短。
    temperature: 1,
    // 统一关闭深度思考：闲聊对话不需要推理（与碎碎念同一约束；仅模型声明支持时传）
    ...(supportsOff ? { reasoningEffort: llmMessages.reasoningEffort('off') } : {}),
    signal: deadline,
  };

  const assembler = llmMessages.createAssembler();
  // 原生 tool_calls 增量（分片）先攒着，流结束再折叠
  const toolCallDeltas: import('./agent/native-tool-calls.ts').ToolCallDelta[] = [];
  try {
    for await (const chunk of llm.stream(options)) {
      for (const delta of toolCallDeltasOf(chunk)) toolCallDeltas.push(delta);
      assembler.push(chunk);
      const delta = textOfChunk(chunk);
      if (delta !== '') {
        if (!firstTokenSeen) {
          firstTokenSeen = true;
          onFirstToken?.({ provider: sel.provider, model: sel.model, ms: performance.now() - startedAt });
        }
        // 增量先递出去再继续拼装：调用方（/chat/stream）拿到一块就能立刻写给客户端。
        onDelta?.(delta);
      }
    }
  } catch (e) {
    // 分类优先看错误本身，其次看「是不是我们的超时预算到点」——两者能区分开，用户才知道该重试还是改配置。
    // 两条中止路径分开判：我们自己的预算到点算超时；调用方取消算取消（即便上游把它包成
    // 一句「cancelled or timed out」的固定文案，也不该误报成 TIMEOUT）。
    const code = classifyModelFailure(e, {
      timedOut: budget.aborted,
      abortedByCaller: callerSignal?.aborted === true && !budget.aborted,
    });
    return {
      ok: false,
      reason: 'generate-error',
      message: e instanceof Error ? e.message : String(e),
      code,
    };
  }
  const text = assembler
    .blocks()
    .filter((b) => b.type === 'text')
    .map((b) => ('text' in b ? (b as { text: string }).text : ''))
    .join('')
    .trim();
  if (!text) {
    // 只有工具调用、没有正文是**正常的一轮**（原生 tool_calls 常见）：交给工具循环继续，
    // 不能当成「模型没返回文本」失败——那样会把刚拿到的调用丢掉，还会白白重试两次。
    const folded = foldToolCalls(toolCallDeltas);
    if (folded.length > 0) return { ok: true, text: '', toolCalls: folded };
    const code = classifyFinish(assembler.finish);
    return { ok: false, reason: 'generate-error', message: noTextReason(assembler.finish), code };
  }
  if (!wantImage && !wantAction) return withToolCalls({ ok: true, text }, toolCallDeltas);
  // 先剥动作再剥配图：两种标记互不依赖，顺序不影响结果；动作的无效名称也会被剥（见 extractChatAction）。
  const acted: { text: string; action?: string } = wantAction ? extractChatAction(text, actions) : { text };
  const picked: { text: string; image?: string } = wantImage
    ? extractChatImage(acted.text, pool)
    : { text: acted.text };
  return withToolCalls(
    {
      ok: true,
      text: picked.text,
      ...(picked.image ? { image: picked.image } : {}),
      ...(acted.action ? { action: acted.action } : {}),
    },
    toolCallDeltas,
  );
}
