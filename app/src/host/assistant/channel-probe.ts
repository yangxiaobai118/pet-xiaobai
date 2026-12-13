/**
 * 助理通道的「测试连接」：按面板里**正在编辑**的一条通道配置发一条测试消息出去。
 *
 * 只测**出站**（这也是唯一能主动验的一半）：
 * - 飞书：往「自定义机器人 webhook」发一条文本（配了签名密钥就按同一口径签），飞书回 `code != 0` 也算失败；
 * - 通用 webhook：带 Bearer 往出站地址 POST 一条 `{conversationId,kind,text}`，非 2xx 算失败。
 *
 * 入站那一半（Verification Token / Encrypt Key）没法用一次请求验：它只在 IM 推事件时参与校验，
 * 伪造一条事件会把执行核真跑起来，所以这里只报「缺不缺」而不假装验过。
 *
 * 不写文件、不注册通道、不改状态；超时由包裹的 fetch 兜底（默认 10s）。
 * @module pet-xiaobai/src/host/assistant/channel-probe
 */
import type { OutboundDraft } from './channel.ts';
import type { StoredChannel } from './channel-config.ts';
import { createFeishuChannel } from './channels/feishu.ts';
import { createWebhookChannel } from './channels/webhook.ts';

/** 一次探测的默认上限。 */
export const CHANNEL_PROBE_TIMEOUT_MS = 10_000;

/** 探测用的测试正文（收到就说明通道通了）。 */
export const CHANNEL_PROBE_TEXT = 'pet-xiaobai 测试连接：收到这条说明通道已经配通。';

/** 探测结论。 */
export interface ChannelProbeResult {
  readonly ok: boolean;
  readonly durationMs: number;
  /** 给人看的一句话（成功说到哪一步，失败说为什么）。 */
  readonly message: string;
}

/** 可注入依赖（单测用）。 */
export interface ChannelProbeOptions {
  /** 注入 fetch（测试用）；缺省全局 fetch。 */
  readonly fetchImpl?: typeof fetch;
  /** 单次请求上限；缺省 {@link CHANNEL_PROBE_TIMEOUT_MS}。 */
  readonly timeoutMs?: number;
  /** 注入时钟（签名用；测试用）。 */
  readonly now?: () => number;
  /** Telegram Bot API 基址（测试用；缺省 `https://api.telegram.org`）。 */
  readonly apiBase?: string;
}

/**
 * 探测一条通道的出站。
 *
 * @param entry - 已规范化、且密钥已按「同名留空 = 保持」补齐的通道。
 * @param options - 超时与可注入的 fetch / 时钟。
 * @returns 成功/失败与一句说明；不抛。
 */
export async function probeChannel(
  entry: StoredChannel,
  options: ChannelProbeOptions = {},
): Promise<ChannelProbeResult> {
  const startedAt = Date.now();
  const timeoutMs = options.timeoutMs ?? CHANNEL_PROBE_TIMEOUT_MS;
  const done = (ok: boolean, message: string): ChannelProbeResult => ({
    ok,
    message,
    durationMs: Date.now() - startedAt,
  });
  const rawFetch = options.fetchImpl ?? fetch;
  // 通道自己不带超时：包一层，别让一次测试挂住面板。
  const limitedFetch: typeof fetch = (input, init) =>
    rawFetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const draft: OutboundDraft = { conversationId: 'probe', kind: 'notice', text: CHANNEL_PROBE_TEXT };

  if (entry.type === 'telegram') {
    // 只验 token（getMe）：长轮询由宿主在保存后自己起，这里不该往用户会话里发测试消息。
    if (entry.botToken === undefined || entry.botToken === '') {
      return done(false, '缺少 Bot token（BotFather 给的那串）');
    }
    const apiBase = (options.apiBase ?? 'https://api.telegram.org').replace(/\/+$/, '');
    try {
      const response = await limitedFetch(apiBase + '/bot' + entry.botToken + '/getMe');
      const payload = (await response.json().catch(() => null)) as {
        ok?: unknown;
        result?: { username?: unknown; can_read_all_group_messages?: unknown };
        description?: unknown;
      } | null;
      if (!response.ok || payload === null || payload.ok !== true) {
        const why =
          payload && typeof payload.description === 'string' ? payload.description : 'HTTP ' + String(response.status);
        return done(false, 'Bot token 无效：' + why);
      }
      const username = payload.result && typeof payload.result.username === 'string' ? payload.result.username : '';
      // 隐私模式（BotFather → /setprivacy）决定「群里不 @ 它 会不会收到」。用户看到「没 @ 也回了」
      // 就是这里为 true；把它说出来，省得以为是代码在做全群播报。
      const readAll = payload.result?.can_read_all_group_messages === true;
      const group = readAll
        ? '；群里能读到所有消息（隐私模式关 → 不 @ 也会回）'
        : '；群里只收到「真 mention」（点 @ 后选自动补全的蓝色项，手打的纯文本不算）、/命令、' +
          '或回复它的消息（隐私模式开：改完隐私模式要把 bot 移出群再加回来才生效，' +
          '或把它设成群管理员——管理员能收到全部消息）';
      return done(true, '机器人' + (username === '' ? '' : ' @' + username) + ' 就绪（保存后自动开始长轮询）' + group);
    } catch (error) {
      return done(false, error instanceof Error ? error.message : String(error));
    }
  }

  if (entry.type === 'webhook') {
    if (entry.outboundUrl === undefined || entry.outboundUrl === '') {
      return done(false, '缺少出站地址：没地方发测试消息');
    }
    if (entry.inboundSecret === undefined || entry.inboundSecret === '') {
      return done(false, '缺少入站共享密钥：出站请求要带它做鉴权');
    }
    const bridge = createWebhookChannel({
      inboundSecret: entry.inboundSecret,
      outboundUrl: entry.outboundUrl,
      allowedSenders: [],
      allowAll: false,
      fetchImpl: limitedFetch,
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    try {
      await bridge.channel.send(draft);
      return done(true, '测试消息已送达出站地址（HTTP 2xx）');
    } catch (error) {
      return done(false, error instanceof Error ? error.message : String(error));
    }
  }

  if (entry.botWebhook === undefined || entry.botWebhook === '') {
    return done(false, '缺少自定义机器人 webhook：入站 Verification Token 没法单独验证');
  }
  const feishu = createFeishuChannel({
    // 只验出站：入站 token 缺了也照样能测机器人 webhook（发送路径不用它）。
    verificationToken: entry.verificationToken ?? 'probe',
    ...(entry.encryptKey === undefined ? {} : { encryptKey: entry.encryptKey }),
    botWebhook: entry.botWebhook,
    ...(entry.signSecret === undefined ? {} : { signSecret: entry.signSecret }),
    allowedSenders: [],
    allowedChats: [],
    allowAll: false,
    fetchImpl: limitedFetch,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  try {
    await feishu.channel.send(draft);
    return done(true, '测试消息已送达飞书自定义机器人');
  } catch (error) {
    return done(false, error instanceof Error ? error.message : String(error));
  }
}
