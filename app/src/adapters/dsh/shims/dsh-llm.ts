/**
 * `@deepseek-ai/dsh-llm` 的独立模式替身：消息工厂、文本块拼装与 reasoning 标识。
 *
 * 实现只有一份，放在内核（`src/core/host-api/llm-messages.ts`）：这里只把内核的替身
 * 按 DSH 的导出名再导出一遍，保证「独立构建里被 alias 换掉的包」与「内核缺省实现」
 * 永远是同一份代码，不会再出现两套各写一半的语义。
 *
 * 只在独立模式与桌面应用的构建里生效，由 tsdown 的 alias 指向本文件；DSH 里由
 * `src/adapters/dsh/ports.ts` 直接转发到真包。
 * @module pet-xiaobai/src/adapters/dsh/shims/dsh-llm
 */
export {
  StandaloneBlockAssembler as BlockAssembler,
  createAssistantMessage,
  createUserMessage,
  reasoningEffort as ReasoningEffortId,
} from '../../../core/host-api/llm-messages.ts';
