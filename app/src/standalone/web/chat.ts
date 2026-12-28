/**
 * 公开网页的对话：每一次请求都从匿名会话的历史拼上下文，**不读写 memory.json、不启动工具循环**。
 *
 * 为什么不用 chatWithPet：那条链路把对话写进用户级 memory.json、写气泡 / 播放状态、并会执行工具；
 * 公开网站的匿名访客既不该看见别人的记忆，也不该触发管理员的 MCP 工具。这里只调用共享的
 * `generateChat` 与 persona 拼装，保持一致的人设与模型配置；上下文由网关的会话存储负责。
 * 公开访客的输入一律按不可信的 `channel` 来源处理（`wrapUntrusted` 在 generateChat 里生效）。
 * @module pet-xiaobai/src/standalone/web/chat
 */
import {
  generateChat,
  type ChatGenerateInput,
  type ChatGenerateResult,
  type ChatMemoryMessage,
} from '../../host/chat.ts';
import type { WebChatMessage } from './sessions.ts';
import { resolveWebPet } from './pet.ts';
import { readWebConfig } from '../../host/config/web.ts';
import { composeSystemPrompt } from '../../host/persona.ts';

/** 公开对话的可注入依赖（测试替换 readConfig / now；生产用真实配置与时钟）。 */
export interface WebChatDeps {
  /** 宿主上下文（只需要 agentDefaultModel + llm，generateChat 自己用）。 */
  readonly ctx: ChatGenerateInput['ctx'];
  /** 读合并配置；每次现读，管理员改模型 / 人设后下一句就生效。 */
  readonly readConfig: () => Record<string, Record<string, unknown>>;
  /** 注入时钟（测试用）。 */
  readonly now?: () => Date;
}

/** 一次公开对话请求。 */
export interface WebChatRequest {
  /** 当前会话最近的 history 窗口（按时间正序）。 */
  readonly messages: readonly WebChatMessage[];
  readonly text: string;
  readonly signal?: AbortSignal;
  readonly onDelta?: (delta: string) => void;
}

/** 公开对话的返回：直接复用生成侧的结论（成功带 text，失败带 reason / code）。 */
export type WebChatResult = ChatGenerateResult;

/**
 * 创建公开对话函数。
 *
 * @param deps - 宿主上下文与配置读取口。
 * @returns 接收一次公开对话请求并生成回复的函数。
 */
export function createWebChat(deps: WebChatDeps): (request: WebChatRequest) => Promise<WebChatResult> {
  return async (request): Promise<WebChatResult> => {
    const merged = deps.readConfig();
    const web = readWebConfig(merged.main?.web);
    const target = resolveWebPet(merged, web);
    if (target === undefined) {
      return {
        ok: false,
        reason: 'generate-error',
        message: '公开宠物未配置',
        code: 'not-configured',
      };
    }
    const history: ChatMemoryMessage[] = request.messages.map((message) => ({
      role: message.role,
      content: message.content,
      ts: message.ts,
    }));
    // 时间背景 + 历史说明沿用聊天面板同一份拼装；公开页面不查天气，避免把服务器所在地当成访客位置。
    const system =
      composeSystemPrompt({
        prompt: target.persona,
        name: target.name,
        id: target.petId,
        now: deps.now?.() ?? new Date(),
        ...(history.length > 0 ? { historyTimes: true } : {}),
      }) +
      '\n' +
      '【公开网页】你正在公开网站上和访客聊天。请保持人设、简短自然地回答，不要透露本机路径、密钥、管理员配置或其它访客的内容。';
    return generateChat(
      {
        ctx: deps.ctx,
        system,
        history,
        userText: request.text,
        // 公开访客不是本机键盘输入：显式标成不可信来源，绝不接受网页端自报的 origin。
        origin: 'channel',
        ...(target.preferred === undefined ? {} : { preferred: target.preferred }),
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      },
      request.onDelta === undefined
        ? {}
        : {
            onDelta: request.onDelta,
          },
    );
  };
}
