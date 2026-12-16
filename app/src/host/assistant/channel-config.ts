/**
 * 助理通道的受控密钥文件（`<数据根>/assistant-channels.json`）：读成脱敏视图、整份写入、装配。
 *
 * 为什么要让它落盘：P1 的通道凭证只从环境变量读，面板能看到的只有「缺什么」——表单填了也没地方存。
 * 这个文件就是表单的落点，密钥走与 AI 密钥文件同一套保护（`host/private-file`：0600 / 仅当前 SID +
 * 原子替换）。**环境变量仍然优先**：同名字段环境变量非空就覆盖文件值，面板把被覆盖的字段标成只读。
 *
 * 三条硬约定：
 * 1. **密钥不回显**：`GET` 只回 `has*` 布尔值（有 / 没有），值永远不进响应；
 * 2. **整份替换、整份校验**：任何一条不合规都不写文件，逐条回 `issues`（`index` 与提交数组下标对齐）；
 * 3. **同名留空 = 保持**：表单不重填的密钥（`verificationToken` 等）沿用文件里的旧值；要清空就删掉这条
 *    通道或直接改文件。文件坏了默认拒绝覆盖，显式 `overwrite: true` 才写。
 *
 * 不负责装配（归 `channels/plan`）与 HTTP 面（归 `routes/assistant`）。
 * @module pet-xiaobai/src/host/assistant/channel-config
 */
import { existsSync, readFileSync } from 'node:fs';

import { writePrivateJson } from '../private-file.ts';
import { planChannels, type ChannelPlan } from './channels/plan.ts';

export type { ChannelFileEntry } from './channels/plan.ts';

/** 文件名（在用户数据根下）。 */
export const ASSISTANT_CHANNELS_FILE = 'assistant-channels.json';

/** 文件里一条通道的规范化形状。 */
export type StoredChannel =
  | {
      readonly id: string;
      readonly type: 'feishu';
      readonly enabled: boolean;
      readonly verificationToken?: string;
      readonly botWebhook?: string;
      readonly encryptKey?: string;
      readonly signSecret?: string;
      /** 仅用于下载用户消息图片；与 appSecret 成对配置。 */
      readonly appId?: string;
      readonly appSecret?: string;
      readonly allowedSenders: readonly string[];
      readonly allowedChats: readonly string[];
    }
  | {
      readonly id: string;
      readonly type: 'webhook';
      readonly enabled: boolean;
      readonly inboundSecret?: string;
      readonly outboundUrl?: string;
      readonly allowedSenders: readonly string[];
    }
  | {
      readonly id: string;
      readonly type: 'telegram';
      readonly enabled: boolean;
      /** BotFather 给的 token（只回 hasBotToken）。 */
      readonly botToken?: string;
      readonly allowedSenders: readonly string[];
      readonly allowedChats: readonly string[];
    };

/** 一条通道的脱敏视图：密钥只回「有没有」。 */
export interface ChannelView {
  readonly id: string;
  readonly type: 'feishu' | 'webhook' | 'telegram';
  readonly enabled: boolean;
  readonly allowedSenders: readonly string[];
  readonly allowedChats?: readonly string[];
  /** 通用 webhook 的出站地址（不是密钥；可能带一次性 token，但面板要能看见它）。 */
  readonly outboundUrl?: string;
  readonly hasVerificationToken: boolean;
  readonly hasBotWebhook: boolean;
  readonly hasEncryptKey: boolean;
  readonly hasSignSecret: boolean;
  readonly hasAppId: boolean;
  readonly hasAppSecret: boolean;
  readonly hasInboundSecret: boolean;
  readonly hasBotToken: boolean;
}

/** `GET /assistant/channels` 里 `config` 字段（不含 HTTP 层的 ok）。 */
export interface ChannelConfigView {
  /** 文件绝对路径。 */
  readonly file: string;
  readonly channels: readonly ChannelView[];
  /** 被环境变量覆盖（因此面板只读）的字段名，按通道类型分组。 */
  readonly overridden: {
    readonly feishu: readonly string[];
    readonly webhook: readonly string[];
    readonly telegram: readonly string[];
  };
  /** 非空表示文件现在读不出来（不是合法 JSON / 清单不合规），面板要显眼提示。 */
  readonly problem?: string;
}

/** 读写结论。 */
export interface ChannelFileRead {
  readonly channels: readonly StoredChannel[];
  readonly problem?: string;
}

/** 一条不合规的通道。`index` 与请求体 `channels` 数组的下标对齐。 */
export interface ChannelIssue {
  readonly index: number;
  readonly message: string;
}

/** 写入结论：成功给规范化后的清单；失败给整体说明与逐条原因（整份拒绝）。 */
export type ChannelSaveResult =
  | { readonly ok: true; readonly channels: readonly StoredChannel[] }
  | {
      readonly ok: false;
      readonly message: string;
      readonly issues: readonly ChannelIssue[];
      /** 现有文件解析失败、需要显式确认覆盖时才有。 */
      readonly needOverwrite?: boolean;
    };

/** 写入选项。 */
export interface ChannelSaveOptions {
  /** 现有文件解析失败时是否允许覆盖（默认拒绝，避免手写内容被一次保存抹掉）。 */
  readonly overwrite?: boolean;
}

/** 通道服务：纯文件层，装配由路由层显式调用 `assistant.applyChannels(config.plan())`。 */
export interface ChannelConfigService {
  /** 文件绝对路径。 */
  readonly file: string;
  /** 读文件（解析失败时 channels 为空并带 problem）。 */
  read(): ChannelFileRead;
  /** 脱敏视图（密钥只回 has*；附带环境变量覆盖的字段名）。 */
  view(): ChannelConfigView;
  /** 按「环境变量 + 文件」装配这次要注册的通道。 */
  plan(): ChannelPlan;
  /**
   * 把面板提交的一条原始配置整理成可用的通道（用于「测试连接」）：
   * 校验同一套口径，同名条目没填的密钥沿用文件里的值；不写文件。
   */
  normalize(
    raw: unknown,
  ): { readonly ok: true; readonly channel: StoredChannel } | { readonly ok: false; readonly message: string };
  /** 整份写入并返回规范化后的清单；失败时不写文件。 */
  save(raw: unknown, options?: ChannelSaveOptions): ChannelSaveResult;
}

/** 通道 id 的字符集：会进 webhook 路径与会话映射。 */
const ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/** 保留 id：回环通道由宿主自己注册，文件里不许占。 */
const RESERVED_IDS = new Set(['loopback']);

/** 判断一个未知值是不是普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 取一个可选字符串字段（trim；空串按未填处理）。 */
function textOf(raw: Record<string, unknown>, key: string, where: string): { value?: string } | { error: string } {
  const value = raw[key];
  if (value === undefined) return {};
  if (typeof value !== 'string') return { error: where + '.' + key + ' 必须是字符串' };
  const trimmed = value.trim();
  return trimmed === '' ? {} : { value: trimmed };
}

/** 取一个可选的 http(s) 地址。 */
function urlOf(raw: Record<string, unknown>, key: string, where: string): { value?: string } | { error: string } {
  const text = textOf(raw, key, where);
  if ('error' in text) return text;
  if (text.value === undefined) return {};
  let parsed: URL;
  try {
    parsed = new URL(text.value);
  } catch {
    return { error: where + '.' + key + ' 必须是 http(s) 地址' };
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return { error: where + '.' + key + ' 必须是 http(s) 地址' };
  return { value: text.value };
}

/** 取一个可选的字符串数组（去空白、丢空项、去重）。 */
function listOf(raw: Record<string, unknown>, key: string, where: string): { value?: string[] } | { error: string } {
  const value = raw[key];
  if (value === undefined) return {};
  if (!Array.isArray(value)) return { error: where + '.' + key + ' 必须是字符串数组' };
  const out: string[] = [];
  for (const one of value) {
    if (typeof one !== 'string') return { error: where + '.' + key + ' 必须是字符串数组' };
    const item = one.trim();
    if (item !== '' && !out.includes(item)) out.push(item);
  }
  return { value: out };
}

/** 解析一条通道。 */
function parseChannel(
  raw: unknown,
  index: number,
): { ok: true; channel: StoredChannel } | { ok: false; message: string } {
  const where = 'channels[' + String(index) + ']';
  if (!isRecord(raw)) return { ok: false, message: where + ' 必须是对象' };
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!ID.test(id)) return { ok: false, message: where + '.id 只允许小写字母、数字、_ 与 -（1–32 位）' };
  if (RESERVED_IDS.has(id)) return { ok: false, message: where + '.id 是保留 id：' + id };
  if (raw.type !== 'feishu' && raw.type !== 'webhook' && raw.type !== 'telegram')
    return { ok: false, message: where + '.type 只能是 feishu、webhook 或 telegram' };
  const enabled = raw.enabled === undefined ? true : raw.enabled;
  if (typeof enabled !== 'boolean') return { ok: false, message: where + '.enabled 必须是布尔值' };
  const senders = listOf(raw, 'allowedSenders', where);
  if ('error' in senders) return { ok: false, message: senders.error };
  const allowedSenders = senders.value ?? [];

  if (raw.type === 'webhook') {
    const inboundSecret = textOf(raw, 'inboundSecret', where);
    if ('error' in inboundSecret) return { ok: false, message: inboundSecret.error };
    const outboundUrl = urlOf(raw, 'outboundUrl', where);
    if ('error' in outboundUrl) return { ok: false, message: outboundUrl.error };
    return {
      ok: true,
      channel: {
        id,
        type: 'webhook',
        enabled,
        allowedSenders,
        ...(inboundSecret.value === undefined ? {} : { inboundSecret: inboundSecret.value }),
        ...(outboundUrl.value === undefined ? {} : { outboundUrl: outboundUrl.value }),
      },
    };
  }

  if (raw.type === 'telegram') {
    const botToken = textOf(raw, 'botToken', where);
    if ('error' in botToken) return { ok: false, message: botToken.error };
    const chats = listOf(raw, 'allowedChats', where);
    if ('error' in chats) return { ok: false, message: chats.error };
    return {
      ok: true,
      channel: {
        id,
        type: 'telegram',
        enabled,
        allowedSenders,
        allowedChats: chats.value ?? [],
        ...(botToken.value === undefined ? {} : { botToken: botToken.value }),
      },
    };
  }

  const verificationToken = textOf(raw, 'verificationToken', where);
  if ('error' in verificationToken) return { ok: false, message: verificationToken.error };
  const botWebhook = urlOf(raw, 'botWebhook', where);
  if ('error' in botWebhook) return { ok: false, message: botWebhook.error };
  const encryptKey = textOf(raw, 'encryptKey', where);
  if ('error' in encryptKey) return { ok: false, message: encryptKey.error };
  const signSecret = textOf(raw, 'signSecret', where);
  if ('error' in signSecret) return { ok: false, message: signSecret.error };
  const appId = textOf(raw, 'appId', where);
  if ('error' in appId) return { ok: false, message: appId.error };
  const appSecret = textOf(raw, 'appSecret', where);
  if ('error' in appSecret) return { ok: false, message: appSecret.error };
  const chats = listOf(raw, 'allowedChats', where);
  if ('error' in chats) return { ok: false, message: chats.error };
  return {
    ok: true,
    channel: {
      id,
      type: 'feishu',
      enabled,
      allowedSenders,
      allowedChats: chats.value ?? [],
      ...(verificationToken.value === undefined ? {} : { verificationToken: verificationToken.value }),
      ...(botWebhook.value === undefined ? {} : { botWebhook: botWebhook.value }),
      ...(encryptKey.value === undefined ? {} : { encryptKey: encryptKey.value }),
      ...(signSecret.value === undefined ? {} : { signSecret: signSecret.value }),
      ...(appId.value === undefined ? {} : { appId: appId.value }),
      ...(appSecret.value === undefined ? {} : { appSecret: appSecret.value }),
    },
  };
}

/** 解析整份文件。 */
function parseFile(raw: unknown): { ok: true; channels: readonly StoredChannel[] } | { ok: false; message: string } {
  if (!isRecord(raw)) return { ok: false, message: '顶层必须是对象' };
  if (raw.channels === undefined) return { ok: true, channels: [] };
  if (!Array.isArray(raw.channels)) return { ok: false, message: 'channels 必须是数组' };
  const channels: StoredChannel[] = [];
  const ids = new Set<string>();
  const types = new Set<string>();
  for (const [index, entry] of raw.channels.entries()) {
    const parsed = parseChannel(entry, index);
    if (!parsed.ok) return { ok: false, message: parsed.message };
    if (ids.has(parsed.channel.id))
      return { ok: false, message: 'channels[' + String(index) + '].id 重复：' + parsed.channel.id };
    // 装配是一类一条（环境变量按类型覆盖），所以同类第二条会让「谁生效」变得不可预测。
    if (types.has(parsed.channel.type)) {
      return {
        ok: false,
        message: 'channels[' + String(index) + '].type 重复：' + parsed.channel.type + '（每种通道只能有一条）',
      };
    }
    ids.add(parsed.channel.id);
    types.add(parsed.channel.type);
    channels.push(parsed.channel);
  }
  return { ok: true, channels };
}

/** 读文件：不存在按空清单；读/解析失败带 problem。 */
function readFile(file: string): ChannelFileRead {
  if (!existsSync(file)) return { channels: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    return { channels: [], problem: '不是合法 JSON：' + (error instanceof Error ? error.message : String(error)) };
  }
  const parsed = parseFile(raw);
  return parsed.ok ? { channels: parsed.channels } : { channels: [], problem: parsed.message };
}

/** 把 `channels[3].id ...` 的定位前缀剥掉（面板按行标红，不需要再重复下标）。 */
function stripWhere(message: string): string {
  const close = message.indexOf(']');
  if (!message.startsWith('channels[') || close < 0) return message;
  const rest = message.slice(close + 1);
  return (rest.startsWith('.') ? rest.slice(1) : rest).trim();
}

/** 一条通道 → 脱敏视图。 */
function viewOf(channel: StoredChannel): ChannelView {
  const base = {
    id: channel.id,
    type: channel.type,
    enabled: channel.enabled,
    allowedSenders: channel.allowedSenders,
    hasVerificationToken: false,
    hasBotWebhook: false,
    hasEncryptKey: false,
    hasSignSecret: false,
    hasAppId: false,
    hasAppSecret: false,
    hasInboundSecret: false,
    hasBotToken: false,
  };
  if (channel.type === 'telegram') {
    return {
      ...base,
      allowedChats: channel.allowedChats,
      hasBotToken: channel.botToken !== undefined && channel.botToken !== '',
    };
  }
  if (channel.type === 'webhook') {
    return {
      ...base,
      ...(channel.outboundUrl === undefined ? {} : { outboundUrl: channel.outboundUrl }),
      hasInboundSecret: channel.inboundSecret !== undefined && channel.inboundSecret !== '',
    };
  }
  return {
    ...base,
    allowedChats: channel.allowedChats,
    hasVerificationToken: channel.verificationToken !== undefined && channel.verificationToken !== '',
    hasBotWebhook: channel.botWebhook !== undefined && channel.botWebhook !== '',
    hasEncryptKey: channel.encryptKey !== undefined && channel.encryptKey !== '',
    hasSignSecret: channel.signSecret !== undefined && channel.signSecret !== '',
    hasAppId: channel.appId !== undefined && channel.appId !== '',
    hasAppSecret: channel.appSecret !== undefined && channel.appSecret !== '',
  };
}

/** 环境变量覆盖：字段名 → 环境变量名（面板据此把输入框标只读）。 */
const ENV_FIELDS: Readonly<Record<'feishu' | 'webhook' | 'telegram', readonly (readonly [string, string])[]>> = {
  feishu: [
    ['verificationToken', 'DSH_PET_FEISHU_VERIFICATION_TOKEN'],
    ['botWebhook', 'DSH_PET_FEISHU_BOT_WEBHOOK'],
    ['encryptKey', 'DSH_PET_FEISHU_ENCRYPT_KEY'],
    ['signSecret', 'DSH_PET_FEISHU_SIGN_SECRET'],
    ['appId', 'DSH_PET_FEISHU_APP_ID'],
    ['appSecret', 'DSH_PET_FEISHU_APP_SECRET'],
    ['allowedSenders', 'DSH_PET_FEISHU_ALLOWED_SENDERS'],
    ['allowedChats', 'DSH_PET_FEISHU_ALLOWED_CHATS'],
  ],
  webhook: [
    ['inboundSecret', 'DSH_PET_WEBHOOK_INBOUND_SECRET'],
    ['outboundUrl', 'DSH_PET_WEBHOOK_OUTBOUND_URL'],
    ['allowedSenders', 'DSH_PET_WEBHOOK_ALLOWED_SENDERS'],
  ],
  telegram: [
    ['botToken', 'DSH_PET_TELEGRAM_BOT_TOKEN'],
    ['allowedSenders', 'DSH_PET_TELEGRAM_ALLOWED_SENDERS'],
    ['allowedChats', 'DSH_PET_TELEGRAM_ALLOWED_CHATS'],
  ],
};

/** 算出被环境变量覆盖的字段。 */
function overriddenFields(env: NodeJS.ProcessEnv, type: 'feishu' | 'webhook' | 'telegram'): string[] {
  return ENV_FIELDS[type].filter(([, name]) => (env[name] ?? '').trim() !== '').map(([field]) => field);
}

/** 把同一 id 的旧条目里「表单没重填的字段」继承到新条目上（留空 = 保持）。 */
function inherit(next: StoredChannel, previous: StoredChannel | undefined): StoredChannel {
  if (previous === undefined || previous.type !== next.type) return next;
  if (next.type === 'webhook' && previous.type === 'webhook') {
    return {
      ...next,
      ...(next.inboundSecret === undefined && previous.inboundSecret !== undefined
        ? { inboundSecret: previous.inboundSecret }
        : {}),
      ...(next.outboundUrl === undefined && previous.outboundUrl !== undefined
        ? { outboundUrl: previous.outboundUrl }
        : {}),
    };
  }
  if (next.type === 'telegram' && previous.type === 'telegram') {
    return {
      ...next,
      ...(next.botToken === undefined && previous.botToken !== undefined ? { botToken: previous.botToken } : {}),
    };
  }
  if (next.type === 'feishu' && previous.type === 'feishu') {
    return {
      ...next,
      ...(next.verificationToken === undefined && previous.verificationToken !== undefined
        ? { verificationToken: previous.verificationToken }
        : {}),
      ...(next.botWebhook === undefined && previous.botWebhook !== undefined
        ? { botWebhook: previous.botWebhook }
        : {}),
      ...(next.encryptKey === undefined && previous.encryptKey !== undefined
        ? { encryptKey: previous.encryptKey }
        : {}),
      ...(next.signSecret === undefined && previous.signSecret !== undefined
        ? { signSecret: previous.signSecret }
        : {}),
      ...(next.appId === undefined && previous.appId !== undefined ? { appId: previous.appId } : {}),
      ...(next.appSecret === undefined && previous.appSecret !== undefined ? { appSecret: previous.appSecret } : {}),
    };
  }
  return next;
}

/**
 * 造一个通道配置服务。
 *
 * @param options.file - `assistant-channels.json` 的绝对路径。
 * @param options.env - 进程环境（环境变量优先的口径在这里定）。
 * @returns 读 / 脱敏视图 / 装配 / 整份写入。
 */
export function createChannelConfig(options: {
  readonly file: string;
  readonly env: NodeJS.ProcessEnv;
  /** 可选日志出口：长轮询失败的告警走这里。 */
  readonly log?: { warn(message: string): void };
}): ChannelConfigService {
  const { file, env } = options;
  return {
    file,

    read(): ChannelFileRead {
      return readFile(file);
    },

    view(): ChannelConfigView {
      const read = readFile(file);
      return {
        file,
        channels: read.channels.map(viewOf),
        overridden: {
          feishu: overriddenFields(env, 'feishu'),
          webhook: overriddenFields(env, 'webhook'),
          telegram: overriddenFields(env, 'telegram'),
        },
        ...(read.problem === undefined ? {} : { problem: read.problem }),
      };
    },

    plan(): ChannelPlan {
      return planChannels(env, readFile(file).channels, options.log === undefined ? {} : { log: options.log });
    },

    normalize(
      raw: unknown,
    ): { readonly ok: true; readonly channel: StoredChannel } | { readonly ok: false; readonly message: string } {
      const parsed = parseChannel(raw, 0);
      if (!parsed.ok) return { ok: false, message: stripWhere(parsed.message) };
      const previous = readFile(file).channels.find((one) => one.id === parsed.channel.id);
      return { ok: true, channel: inherit(parsed.channel, previous) };
    },

    save(raw: unknown, saveOptions: ChannelSaveOptions = {}): ChannelSaveResult {
      if (!isRecord(raw) || !Array.isArray(raw.channels)) {
        return { ok: false, message: '请求体需要 { channels: [...] }', issues: [] };
      }
      const existing = readFile(file);
      if (existing.problem !== undefined && saveOptions.overwrite !== true) {
        return {
          ok: false,
          message: existing.problem + '。为免覆盖手写内容，保存被拒绝；确认要覆盖请带 overwrite: true 重试。',
          issues: [],
          needOverwrite: true,
        };
      }
      const previous = new Map(existing.channels.map((one) => [one.id, one]));
      const issues: ChannelIssue[] = [];
      const channels: StoredChannel[] = [];
      const ids = new Set<string>();
      const types = new Set<string>();
      for (const [index, entry] of raw.channels.entries()) {
        const parsed = parseChannel(entry, index);
        if (!parsed.ok) {
          issues.push({ index, message: stripWhere(parsed.message) });
          continue;
        }
        const channel = inherit(parsed.channel, previous.get(parsed.channel.id));
        if (ids.has(channel.id)) {
          issues.push({ index, message: 'id 重复：' + channel.id });
          continue;
        }
        if (types.has(channel.type)) {
          issues.push({ index, message: 'type 重复：' + channel.type + '（每种通道只能有一条）' });
          continue;
        }
        ids.add(channel.id);
        types.add(channel.type);
        channels.push(channel);
      }
      if (issues.length > 0) {
        return { ok: false, message: '清单有 ' + String(issues.length) + ' 处不合规，整份未写入。', issues };
      }
      // 保留文件里的其它顶层键；覆盖模式下旧内容不可信，从空对象开始。
      let base: Record<string, unknown> = {};
      if (existing.problem === undefined && existsSync(file)) {
        try {
          const rawBase: unknown = JSON.parse(readFileSync(file, 'utf8'));
          if (isRecord(rawBase)) base = rawBase;
        } catch {
          base = {};
        }
      }
      writePrivateJson(file, { ...base, channels });
      return { ok: true, channels };
    },
  };
}
