/**
 * 设置页草稿的类型（A1 迁移：把 `state` 里那几个 `Record<string, unknown>` 收成真形状）。
 *
 * 为什么单独一个文件：`core` 的 `state`、`pets` 的归一化函数、各面板的读写都要用同一份形状；
 * 放这里谁都能 import，且不引入任何运行时依赖（只有类型）。
 * @module pet-xiaobai/src/standalone/settings-page/app/drafts
 */

/** 长期记忆草稿：没配时 provider 为空串、地址为空。 */
export interface MemoryDraft {
  provider: string;
  powercontext: {
    endpoint: string;
    token: string;
    optimizeQuery: boolean;
  };
}

/** MCP 草稿：权限覆盖（工具引用 → 风险/白名单）；`allowedRunners: null` = 不提交这份清单。 */
export interface McpDraft {
  permissions: Record<string, { risk?: number; allow?: boolean }>;
  /** IM 里只读 MCP 工具免审（按服务器 readOnlyHint）；缺省 false。 */
  autoApproveReadOnly: boolean;
  /** 确认等待秒数（5–300，默认 30）；所有工具审批通用。 */
  approvalTimeoutSec: number;
  allowedRunners: string[] | null;
}

/** 公开网页宠物网关草稿（`main.web`；字段与 host/config/web.ts 的 WebConfig 对齐）。 */
export interface WebDraft {
  enabled: boolean;
  port: number;
  allowedOrigins: string[];
  petId: string;
  sessionTtlMin: number;
  historyRounds: number;
  maxInputChars: number;
  requestsPerMinute: number;
  messagesPerDay: number;
  trustProxy: boolean;
}

/** 动作频率权重：三项各自独立回落。 */
export interface WeightsDraft {
  idle: number;
  turn: number;
  move: number;
  [key: string]: number;
}

/** 全局字段草稿（`main` 条目上的那堆开关与选择）。 */
export interface GlobalsDraft {
  notificationsEnabled: boolean;
  notifyWhenFocused: boolean;
  clickSoundEnabled: boolean;
  nameTooltipEnabled: boolean;
  automationSilent: boolean;
  whisperImageEnabled: boolean;
  chatImageEnabled: boolean;
  chatAnimationEnabled: boolean;
  confineToScreen: boolean;
  trayEnabled: boolean;
  appearance: string;
  scheme: string;
  voiceEnabled: boolean;
  voiceName: string;
  speechProvider: string;
  balanceProvider: string;
  memory: MemoryDraft;
  mcp: McpDraft;
  web: WebDraft;
  environmentCity: string;
  voiceVolume: number;
  voiceWhisperEnabled: boolean;
  voiceTodoEnabled: boolean;
  voiceNotifyEnabled: boolean;
  physics: Record<string, unknown>;
  font: Record<string, unknown>;
  chatMemoryRounds: number;
  chatImageLimit: number;
  notePanelScale: number;
  animationWeights: WeightsDraft;
}

/** 一只宠物的草稿：字段由各面板读写，这里只钉住设置页真正依赖的那几个。 */
export interface PetDraft {
  id?: string;
  name?: string;
  size?: number;
  display?: string;
  /** 素材根（文件宠物才有；客户端拍平时补上）。 */
  assetRoot?: string;
  [key: string]: unknown;
}

/** 一个条目（`main` 或文件宠物条目）的配置草稿。 */
export interface EntryConfig {
  pets?: PetDraft[];
  whisperPrompt?: string;
  [key: string]: unknown;
}

/** `/config` 的成品：条目名 → 条目配置。 */
export type ConfigMap = Record<string, EntryConfig>;
