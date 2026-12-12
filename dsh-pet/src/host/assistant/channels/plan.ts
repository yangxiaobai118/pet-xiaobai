/**
 * 把环境变量折成「这次能起哪些 IM 通道」。
 *
 * 为什么是环境变量而不是配置文件：这些是**凭证**（Verification Token / 机器人 webhook / 签名密钥）。
 * 数据根里的配置文件会被设置页整份读写、也会被用户随手贴给别人看；密钥走进程环境（与
 * `AZURE_SPEECH_KEY` 一类的旧约定一致），既不用新建一个 0600 文件，也不会出现在任何 HTTP 响应里。
 *
 * 装配口径：**缺任何一项就整条通道不起**，并在 `pending` 里写明缺什么——
 * 只起一半的通道（能收不能发）比不起更糟：用户以为配好了，实际回复全丢。
 *
 * 变量清单（飞书）：
 * - `DSH_PET_FEISHU_VERIFICATION_TOKEN`（必填）事件订阅的 Verification Token
 * - `DSH_PET_FEISHU_BOT_WEBHOOK`（必填）自定义机器人 webhook
 * - `DSH_PET_FEISHU_ENCRYPT_KEY`（可选）事件加密密钥
 * - `DSH_PET_FEISHU_SIGN_SECRET`（可选）机器人签名校验密钥
 * - `DSH_PET_FEISHU_ALLOWED_SENDERS`（逗号分隔的 open_id；不填且不放开 = 全拒）
 * - `DSH_PET_FEISHU_ALLOWED_CHATS`（逗号分隔的 chat_id；可选）
 * - `DSH_PET_FEISHU_ALLOW_ALL=1`（危险，显式放开白名单）
 *
 * 变量清单（通用 webhook）：
 * - `DSH_PET_WEBHOOK_INBOUND_SECRET`、`DSH_PET_WEBHOOK_OUTBOUND_URL`（必填）
 * - `DSH_PET_WEBHOOK_ALLOWED_SENDERS`、`DSH_PET_WEBHOOK_ALLOW_ALL`
 * @module pet-xiaobai/src/host/assistant/channels/plan
 */
import { createFeishuChannel, FEISHU_CHANNEL_ID, type FeishuConfig } from './feishu.ts';
import { createWebhookChannel, WEBHOOK_CHANNEL_ID, type WebhookConfig } from './webhook.ts';
import type { WebhookChannel } from '../channel.ts';

/** 一条没起起来的通道：id、展示名与「缺什么」。 */
export interface PendingChannel {
  readonly id: string;
  readonly label: string;
  /** 给人看的缺项说明（面板直接展示；不含密钥内容）。 */
  readonly reason: string;
}

/** 装配结论。 */
export interface ChannelPlan {
  /** 可以注册的通道（已配齐凭证）。 */
  readonly channels: readonly WebhookChannel[];
  /** 没起起来的通道（缺项），面板据此说明「为什么没有飞书」。 */
  readonly pending: readonly PendingChannel[];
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

/** 飞书通道的配置装配结论。 */
type FeishuPlan = { ok: true; config: FeishuConfig } | { ok: false; reason: string };

/**
 * 从环境变量读飞书配置。
 *
 * @param env - 进程环境（测试注入）。
 * @returns 配齐的配置，或「缺哪几项」。
 */
export function feishuConfigFrom(env: NodeJS.ProcessEnv): FeishuPlan {
  const verificationToken = envOf(env, 'DSH_PET_FEISHU_VERIFICATION_TOKEN');
  const botWebhook = envOf(env, 'DSH_PET_FEISHU_BOT_WEBHOOK');
  const missing: string[] = [];
  if (verificationToken === '') missing.push('DSH_PET_FEISHU_VERIFICATION_TOKEN');
  if (botWebhook === '') missing.push('DSH_PET_FEISHU_BOT_WEBHOOK');
  if (missing.length > 0) return { ok: false, reason: '缺少 ' + missing.join('、') };
  const allowedSenders = listOf(env['DSH_PET_FEISHU_ALLOWED_SENDERS']);
  const allowedChats = listOf(env['DSH_PET_FEISHU_ALLOWED_CHATS']);
  const allowAll = flagOf(env, 'DSH_PET_FEISHU_ALLOW_ALL');
  if (allowedSenders.length === 0 && !allowAll) {
    // 有凭证但没白名单：通道会拒掉所有人。这不算「缺项」，但必须说出来，否则用户以为坏了。
    return {
      ok: false,
      reason:
        '飞书通道已拿到凭证，但没有白名单：设置 DSH_PET_FEISHU_ALLOWED_SENDERS=' +
        '<open_id,...>（或 DSH_PET_FEISHU_ALLOW_ALL=1 显式放开）后才对外服务',
    };
  }
  return {
    ok: true,
    config: {
      verificationToken,
      botWebhook,
      ...(envOf(env, 'DSH_PET_FEISHU_ENCRYPT_KEY') === ''
        ? {}
        : { encryptKey: envOf(env, 'DSH_PET_FEISHU_ENCRYPT_KEY') }),
      ...(envOf(env, 'DSH_PET_FEISHU_SIGN_SECRET') === ''
        ? {}
        : { signSecret: envOf(env, 'DSH_PET_FEISHU_SIGN_SECRET') }),
      allowedSenders,
      allowedChats,
      allowAll,
    },
  };
}

/** 通用 webhook 通道的配置装配结论。 */
type WebhookPlan = { ok: true; config: WebhookConfig } | { ok: false; reason: string };

/**
 * 从环境变量读通用 webhook 配置。
 *
 * @param env - 进程环境（测试注入）。
 * @returns 配齐的配置，或「缺哪几项」。
 */
export function webhookConfigFrom(env: NodeJS.ProcessEnv): WebhookPlan {
  const inboundSecret = envOf(env, 'DSH_PET_WEBHOOK_INBOUND_SECRET');
  const outboundUrl = envOf(env, 'DSH_PET_WEBHOOK_OUTBOUND_URL');
  const missing: string[] = [];
  if (inboundSecret === '') missing.push('DSH_PET_WEBHOOK_INBOUND_SECRET');
  if (outboundUrl === '') missing.push('DSH_PET_WEBHOOK_OUTBOUND_URL');
  if (missing.length > 0) return { ok: false, reason: '缺少 ' + missing.join('、') };
  const allowedSenders = listOf(env['DSH_PET_WEBHOOK_ALLOWED_SENDERS']);
  const allowAll = flagOf(env, 'DSH_PET_WEBHOOK_ALLOW_ALL');
  if (allowedSenders.length === 0 && !allowAll) {
    return {
      ok: false,
      reason:
        'webhook 通道已拿到凭证，但没有白名单：设置 DSH_PET_WEBHOOK_ALLOWED_SENDERS=' +
        '<id,...>（或 DSH_PET_WEBHOOK_ALLOW_ALL=1 显式放开）后才对外服务',
    };
  }
  return { ok: true, config: { inboundSecret, outboundUrl, allowedSenders, allowAll } };
}

/**
 * 装配这次要注册的通道。
 *
 * 两条通道各自独立：一个缺项不影响另一个起。一个都没配是**正常状态**（P0 的回环通道仍在）。
 *
 * @param env - 进程环境（测试注入）。
 * @returns 可注册的通道与没起起来的通道。
 */
export function planChannels(env: NodeJS.ProcessEnv): ChannelPlan {
  const channels: WebhookChannel[] = [];
  const pending: PendingChannel[] = [];

  const feishu = feishuConfigFrom(env);
  if (feishu.ok) channels.push(createFeishuChannel(feishu.config).channel);
  else pending.push({ id: FEISHU_CHANNEL_ID, label: '飞书', reason: feishu.reason });

  const webhook = webhookConfigFrom(env);
  if (webhook.ok) channels.push(createWebhookChannel(webhook.config).channel);
  else pending.push({ id: WEBHOOK_CHANNEL_ID, label: '通用 webhook', reason: webhook.reason });

  return { channels, pending };
}
