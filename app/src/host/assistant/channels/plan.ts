/**
 * 把「环境变量 + 面板里的通道密钥文件」折成「这次能起哪些 IM 通道」。
 *
 * 两条来源，**环境变量优先**（同名字段环境变量非空就覆盖文件值）：
 * - 环境变量：与 P1 的旧约定完全一致，适合临时联调与容器化部署；
 * - `<数据根>/assistant-channels.json`（面板「通道配置」写）：密钥落在受控文件里（0600 / 仅当前 SID），
 *   面板只回 `has*` 布尔值，值永不回显。
 *
 * 装配口径不变：**缺任何一项就整条通道不起**，并在 `pending` 里写明缺什么——
 * 只起一半的通道（能收不能发）比不起更糟：用户以为配好了，实际回复全丢。
 * 面板里 `enabled: false` 的通道不注册、也不进 `pending`（那是用户主动关的，不是缺配置）。
 *
 * 变量清单（飞书）：
 * - `DSH_PET_FEISHU_VERIFICATION_TOKEN`（必填）事件订阅的 Verification Token
 * - `DSH_PET_FEISHU_BOT_WEBHOOK`（必填）自定义机器人 webhook
 * - `DSH_PET_FEISHU_ENCRYPT_KEY`（可选）事件加密密钥
 * - `DSH_PET_FEISHU_SIGN_SECRET`（可选）机器人签名校验密钥
 * - `DSH_PET_FEISHU_APP_ID` / `DSH_PET_FEISHU_APP_SECRET`（可选，收用户图片用；两项都填才生效）
 * - `DSH_PET_FEISHU_ALLOWED_SENDERS`（逗号分隔的 open_id；不填且不放开 = 全拒）
 * - `DSH_PET_FEISHU_ALLOWED_CHATS`（逗号分隔的 chat_id；可选）
 * - `DSH_PET_FEISHU_ALLOW_ALL=1`（危险，显式放开白名单）
 *
 * 变量清单（通用 webhook）：
 * - `DSH_PET_WEBHOOK_INBOUND_SECRET`、`DSH_PET_WEBHOOK_OUTBOUND_URL`（必填）
 * - `DSH_PET_WEBHOOK_ALLOWED_SENDERS`、`DSH_PET_WEBHOOK_ALLOW_ALL`
 *
 * 变量清单（Telegram，原生 Bot API 长轮询，只要一个 token）：
 * - `DSH_PET_TELEGRAM_BOT_TOKEN`（必填）BotFather 给的 token
 * - `DSH_PET_TELEGRAM_ALLOWED_SENDERS`（逗号分隔的数字 user id；不填且不放开 = 全拒）
 * - `DSH_PET_TELEGRAM_ALLOWED_CHATS`（可选）chat id 白名单
 * - `DSH_PET_TELEGRAM_ALLOW_ALL=1`（危险，显式放开白名单）
 * @module pet-xiaobai/src/host/assistant/channels/plan
 */
import { createFeishuChannel, FEISHU_CHANNEL_ID, type FeishuConfig } from './feishu.ts';
import { createTelegramChannel, TELEGRAM_CHANNEL_ID, type TelegramConfig } from './telegram.ts';
import { createWebhookChannel, WEBHOOK_CHANNEL_ID, type WebhookConfig } from './webhook.ts';
import type { AssistantChannel } from '../channel.ts';

/** 一条没起起来的通道：id、展示名与「缺什么」。 */
export interface PendingChannel {
  readonly id: string;
  readonly label: string;
  /** 给人看的缺项说明（面板直接展示；不含密钥内容）。 */
  readonly reason: string;
}

/** 装配时可选的日志出口（长轮询失败要说出来）。 */
export interface PlanOptions {
  readonly log?: { warn(message: string): void };
}

/** 装配结论。 */
export interface ChannelPlan {
  /** 可以注册的通道（已配齐凭证；webhook 与长轮询两类都在这里）。 */
  readonly channels: readonly AssistantChannel[];
  /** 没起起来的通道（缺项），面板据此说明「为什么没有飞书」。 */
  readonly pending: readonly PendingChannel[];
}

/** 密钥文件里飞书通道的字段（见 `assistant/channel-config`）。 */
export interface FeishuFileConfig {
  readonly verificationToken?: string;
  readonly botWebhook?: string;
  readonly encryptKey?: string;
  readonly signSecret?: string;
  readonly appId?: string;
  readonly appSecret?: string;
  readonly allowedSenders?: readonly string[];
  readonly allowedChats?: readonly string[];
}

/** 密钥文件里通用 webhook 通道的字段。 */
export interface WebhookFileConfig {
  readonly inboundSecret?: string;
  readonly outboundUrl?: string;
  readonly allowedSenders?: readonly string[];
}

/** 密钥文件里的一条通道（装配只关心这些字段，id / enabled 由装配层判）。 */
export interface ChannelFileEntry {
  readonly id: string;
  readonly type: 'feishu' | 'webhook' | 'telegram';
  readonly enabled: boolean;
  readonly verificationToken?: string;
  readonly botWebhook?: string;
  readonly encryptKey?: string;
  readonly signSecret?: string;
  readonly appId?: string;
  readonly appSecret?: string;
  readonly inboundSecret?: string;
  readonly outboundUrl?: string;
  readonly allowedSenders?: readonly string[];
  readonly allowedChats?: readonly string[];
  /** Telegram：BotFather 给的 token。 */
  readonly botToken?: string;
}

/** 逗号分隔列表：去空白、丢空项、去重。 */
function listOf(value: string | undefined): string[] {
  if (value === undefined) return [];
  const out: string[] = [];
  for (const part of value.split(',')) {
    const item = part.trim();
    if (item !== '' && !out.includes(item)) out.push(item);
  }
  return out;
}

/** 取一个环境变量的字符串值（去空白；空串视同未设置）。 */
function envOf(env: NodeJS.ProcessEnv, name: string): string {
  return (env[name] ?? '').trim();
}

/** 显式放开的开关：只有 `1` / `true` 算开。 */
function flagOf(env: NodeJS.ProcessEnv, name: string): boolean {
  const value = envOf(env, name).toLowerCase();
  return value === '1' || value === 'true';
}

/** 合并一个字符串字段：环境变量非空优先，否则用文件里的（文件值已 trim 过）。 */
function pick(env: NodeJS.ProcessEnv, name: string, fileValue: string | undefined): string {
  const fromEnv = envOf(env, name);
  return fromEnv !== '' ? fromEnv : (fileValue ?? '');
}

/** 合并白名单：环境变量非空优先，否则整份用文件里的（空数组 = 没配）。 */
function pickList(env: NodeJS.ProcessEnv, name: string, fileList: readonly string[] | undefined): string[] {
  const fromEnv = listOf(env[name]);
  return fromEnv.length > 0 ? fromEnv : [...(fileList ?? [])];
}

/** 飞书通道的配置装配结论。 */
type FeishuPlan = { ok: true; config: FeishuConfig } | { ok: false; reason: string };

/**
 * 从环境变量（与可选的密钥文件条目）读飞书配置。
 *
 * @param env - 进程环境（测试注入）。
 * @param file - 密钥文件里这一条（没有就是纯环境变量装配）。
 * @returns 配齐的配置，或「缺哪几项」。
 */
export function feishuConfigFrom(env: NodeJS.ProcessEnv, file?: FeishuFileConfig): FeishuPlan {
  const verificationToken = pick(env, 'DSH_PET_FEISHU_VERIFICATION_TOKEN', file?.verificationToken);
  const botWebhook = pick(env, 'DSH_PET_FEISHU_BOT_WEBHOOK', file?.botWebhook);
  const encryptKey = pick(env, 'DSH_PET_FEISHU_ENCRYPT_KEY', file?.encryptKey);
  const signSecret = pick(env, 'DSH_PET_FEISHU_SIGN_SECRET', file?.signSecret);
  const appId = pick(env, 'DSH_PET_FEISHU_APP_ID', file?.appId);
  const appSecret = pick(env, 'DSH_PET_FEISHU_APP_SECRET', file?.appSecret);
  const missing: string[] = [];
  if (verificationToken === '') missing.push('DSH_PET_FEISHU_VERIFICATION_TOKEN');
  if (botWebhook === '') missing.push('DSH_PET_FEISHU_BOT_WEBHOOK');
  if (missing.length > 0) {
    return { ok: false, reason: '缺少 ' + missing.join('、') + '（面板里也能填）' };
  }
  const allowedSenders = pickList(env, 'DSH_PET_FEISHU_ALLOWED_SENDERS', file?.allowedSenders);
  const allowedChats = pickList(env, 'DSH_PET_FEISHU_ALLOWED_CHATS', file?.allowedChats);
  const allowAll = flagOf(env, 'DSH_PET_FEISHU_ALLOW_ALL');
  if (allowedSenders.length === 0 && !allowAll) {
    // 有凭证但没白名单：通道会拒掉所有人。这不算「缺项」，但必须说出来，否则用户以为坏了。
    return {
      ok: false,
      reason:
        '飞书通道已拿到凭证，但没有白名单：在「通道配置 → 允许的发送者」里填 <open_id,...>' +
        '（或设 DSH_PET_FEISHU_ALLOWED_SENDERS=<open_id,...>；要谁都能指挥就 DSH_PET_FEISHU_ALLOW_ALL=1）后才会对外服务',
    };
  }
  return {
    ok: true,
    config: {
      verificationToken,
      botWebhook,
      ...(encryptKey === '' ? {} : { encryptKey }),
      ...(signSecret === '' ? {} : { signSecret }),
      ...(appId !== '' && appSecret !== '' ? { appId, appSecret } : {}),
      allowedSenders,
      allowedChats,
      allowAll,
    },
  };
}

/** 通用 webhook 通道的配置装配结论。 */
type WebhookPlan = { ok: true; config: WebhookConfig } | { ok: false; reason: string };

/**
 * 从环境变量（与可选的密钥文件条目）读通用 webhook 配置。
 *
 * @param env - 进程环境（测试注入）。
 * @param file - 密钥文件里这一条（没有就是纯环境变量装配）。
 * @returns 配齐的配置，或「缺哪几项」。
 */
export function webhookConfigFrom(env: NodeJS.ProcessEnv, file?: WebhookFileConfig): WebhookPlan {
  const inboundSecret = pick(env, 'DSH_PET_WEBHOOK_INBOUND_SECRET', file?.inboundSecret);
  const outboundUrl = pick(env, 'DSH_PET_WEBHOOK_OUTBOUND_URL', file?.outboundUrl);
  const missing: string[] = [];
  if (inboundSecret === '') missing.push('DSH_PET_WEBHOOK_INBOUND_SECRET');
  if (outboundUrl === '') missing.push('DSH_PET_WEBHOOK_OUTBOUND_URL');
  if (missing.length > 0) {
    return { ok: false, reason: '缺少 ' + missing.join('、') + '（面板里也能填）' };
  }
  const allowedSenders = pickList(env, 'DSH_PET_WEBHOOK_ALLOWED_SENDERS', file?.allowedSenders);
  const allowAll = flagOf(env, 'DSH_PET_WEBHOOK_ALLOW_ALL');
  if (allowedSenders.length === 0 && !allowAll) {
    return {
      ok: false,
      reason:
        'webhook 通道已拿到凭证，但没有白名单：在「通道配置 → 允许的发送者」里填 <id,...>' +
        '（或设 DSH_PET_WEBHOOK_ALLOWED_SENDERS=<id,...>；要谁都能指挥就 DSH_PET_WEBHOOK_ALLOW_ALL=1）后才会对外服务',
    };
  }
  return { ok: true, config: { inboundSecret, outboundUrl, allowedSenders, allowAll } };
}

/** 密钥文件里 Telegram 通道的字段。 */
export interface TelegramFileConfig {
  readonly botToken?: string;
  readonly allowedSenders?: readonly string[];
  readonly allowedChats?: readonly string[];
}

/** Telegram 通道的配置装配结论。 */
type TelegramPlan = { ok: true; config: TelegramConfig } | { ok: false; reason: string };

/**
 * 从环境变量（与可选的密钥文件条目）读 Telegram 配置。
 *
 * 只要一个 bot token：收消息走长轮询，不需要公网地址，也不需要在 Telegram 后台配任何 URL。
 *
 * @param env - 进程环境（测试注入）。
 * @param file - 密钥文件里这一条（没有就是纯环境变量装配）。
 * @returns 配齐的配置，或「缺哪几项」。
 */
export function telegramConfigFrom(env: NodeJS.ProcessEnv, file?: TelegramFileConfig): TelegramPlan {
  const botToken = pick(env, 'DSH_PET_TELEGRAM_BOT_TOKEN', file?.botToken);
  if (botToken === '') {
    return { ok: false, reason: '缺少 DSH_PET_TELEGRAM_BOT_TOKEN（面板里也能填）' };
  }
  const allowedSenders = pickList(env, 'DSH_PET_TELEGRAM_ALLOWED_SENDERS', file?.allowedSenders);
  const allowedChats = pickList(env, 'DSH_PET_TELEGRAM_ALLOWED_CHATS', file?.allowedChats);
  const allowAll = flagOf(env, 'DSH_PET_TELEGRAM_ALLOW_ALL');
  if (allowedSenders.length === 0 && !allowAll) {
    return {
      ok: false,
      reason:
        'Telegram 通道已拿到 bot token，但没有白名单：在「通道配置 → 允许的发送者」里填你的数字 user id' +
        '（或设 DSH_PET_TELEGRAM_ALLOWED_SENDERS=<数字 user id,...>；要谁都能指挥就 DSH_PET_TELEGRAM_ALLOW_ALL=1）后才会对外服务',
    };
  }
  return { ok: true, config: { botToken, allowedSenders, allowedChats, allowAll } };
}

/**
 * 装配这次要注册的通道。
 *
 * 两条通道各自独立：一个缺项不影响另一个起。一个都没配是**正常状态**（P0 的回环通道仍在）。
 * 密钥文件里 `enabled: false` 的通道不注册（用户主动关的），也不进 `pending`。
 *
 * @param env - 进程环境（测试注入）。
 * @param stored - 密钥文件里的通道（可选；不传等价于纯环境变量装配）。
 * @returns 可注册的通道与没起起来的通道。
 */
export function planChannels(
  env: NodeJS.ProcessEnv,
  stored?: readonly ChannelFileEntry[],
  options: PlanOptions = {},
): ChannelPlan {
  const channels: AssistantChannel[] = [];
  const pending: PendingChannel[] = [];

  const entryOf = (type: 'feishu' | 'webhook' | 'telegram'): ChannelFileEntry | undefined =>
    (stored ?? []).find((one) => one.type === type);

  const feishuEntry = entryOf('feishu');
  if (feishuEntry === undefined || feishuEntry.enabled) {
    const feishu = feishuConfigFrom(env, feishuEntry);
    if (feishu.ok) {
      // DSH_PET_FEISHU_API_BASE 只给自测用（指向假飞书开放平台）；生产不设，走官方地址。
      const apiBase = (env.DSH_PET_FEISHU_API_BASE ?? '').trim();
      channels.push(
        createFeishuChannel({
          ...feishu.config,
          ...(apiBase === '' ? {} : { apiBase }),
        }).channel,
      );
    } else pending.push({ id: FEISHU_CHANNEL_ID, label: '飞书', reason: feishu.reason });
  }

  const webhookEntry = entryOf('webhook');
  if (webhookEntry === undefined || webhookEntry.enabled) {
    const webhook = webhookConfigFrom(env, webhookEntry);
    if (webhook.ok) channels.push(createWebhookChannel(webhook.config).channel);
    else pending.push({ id: WEBHOOK_CHANNEL_ID, label: '通用 webhook', reason: webhook.reason });
  }

  const telegramEntry = entryOf('telegram');
  if (telegramEntry === undefined || telegramEntry.enabled) {
    const telegram = telegramConfigFrom(env, telegramEntry);
    if (telegram.ok) {
      // DSH_PET_TELEGRAM_API_BASE 只给自测用（指向假 Bot API）；生产不设，走官方地址。
      const apiBase = (env.DSH_PET_TELEGRAM_API_BASE ?? '').trim();
      channels.push(
        createTelegramChannel({
          ...telegram.config,
          ...(apiBase === '' ? {} : { apiBase }),
          ...(options.log === undefined ? {} : { log: options.log }),
        }).channel,
      );
    } else pending.push({ id: TELEGRAM_CHANNEL_ID, label: 'Telegram', reason: telegram.reason });
  }

  return { channels, pending };
}
