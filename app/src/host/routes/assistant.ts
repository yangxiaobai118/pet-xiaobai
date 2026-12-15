/**
 * 助理的 HTTP 面：本机扮演「IM 的那一端」——入站投递、出站读取、通道侧审批回应。
 * 不在这里跑生成（归桥接层与执行核），也不做鉴权（由 request-security 统一把关）；
 * 独立模式下出站读取与 `/chat`、`/whisper` 同档要能力令牌。
 * 决策与不变量见 docs/audit/ASSISTANT-P0.md，契约见 openapi.yaml 的 Assistant 段。
 * @module pet-xiaobai/src/host/routes/assistant
 */
import { LOOPBACK_CHANNEL_ID } from '../assistant/loopback.ts';
import { probeChannel } from '../assistant/channel-probe.ts';
import { parseInboundImages } from '../assistant/image-input.ts';
import { type RouteResult } from '../http.ts';
import type { PetRouteDeps, RouteInput } from './types.ts';
import { failResult, invalidJson, methodNotAllowed, okResult, statusResult } from './result.ts';

/** 会话 id / 发送者 id 的长度上限（它们是映射键，也是落盘字段）。 */
const EXTERNAL_ID_MAX = 200;

/**
 * 取一个可选的短字符串（缺省给 fallback）。
 *
 * @param value - 请求体/查询串里的原值。
 * @param name - 字段名（错误文案用）。
 * @param fallback - 缺省值。
 * @returns 校验通过的字符串，或一句失败说明。
 */
function optionalId(
  value: unknown,
  name: string,
  fallback: string,
): { ok: true; text: string } | { ok: false; text: string } {
  if (value === undefined || value === null) return { ok: true, text: fallback };
  if (typeof value !== 'string') return { ok: false, text: name + ' 必须是字符串' };
  const text = value.trim();
  if (text === '') return { ok: true, text: fallback };
  if (text.length > EXTERNAL_ID_MAX)
    return { ok: false, text: name + ' 过长（限 ' + String(EXTERNAL_ID_MAX) + ' 字符）' };
  return { ok: true, text };
}

/** 解析 JSON 请求体：坏 JSON 与「不是对象」都按协议错误处理。 */
function objectBody(body: string | undefined): { ok: true; value: Record<string, unknown> } | { ok: false } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body ?? 'null');
  } catch {
    return { ok: false };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false };
  return { ok: true, value: parsed as Record<string, unknown> };
}

/**
 * 把请求头压成小写键的普通对象（通道按自己的规矩取值，不认 Node 的大小写习惯）。
 *
 * @param headers - 路由输入里的请求头（可能缺省）。
 * @returns 小写键的字典。
 */
function lowerHeaders(
  headers: Readonly<Record<string, string | string[] | undefined>> | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (value === undefined) continue;
    out[name.toLowerCase()] = Array.isArray(value) ? value.join(',') : value;
  }
  return out;
}

/** `GET|PUT /assistant/channels` 的公共应答：状态 + pending + 脱敏的密钥文件视图。 */
function channelsPayload(deps: PetRouteDeps): {
  channels: Array<{
    id: string;
    label: string;
    approvals: boolean;
    webhook: boolean;
    status: Record<string, unknown>;
  }>;
  pending: ReturnType<PetRouteDeps['assistant']['pending']>;
  config: ReturnType<PetRouteDeps['assistantChannels']['view']>;
} {
  return {
    channels: deps.assistant.channels.list().map((channel) => ({
      id: channel.id,
      label: channel.label,
      approvals: channel.capabilities.approvals,
      // 真 IM 通道的 webhook 入站路径：面板把它当「去 IM 后台填这个地址」的原文。
      webhook: channel.describe?.().webhook === true,
      status: channel.describe?.() ?? {},
    })),
    pending: deps.assistant.pending(),
    config: deps.assistantChannels.view(),
  };
}

/** 助理领域：未命中返回 undefined，命中返回应答。 */
export async function handleAssistantRoutes(deps: PetRouteDeps, input: RouteInput): Promise<RouteResult | undefined> {
  const { body, method, rest, url } = input;
  const assistant = deps.assistant;

  // 通道清单：本机想知道「有哪些通道、支不支持审批卡片、有没有起来」。
  // `pending` 是配了一半的真 IM 通道（缺凭证/缺白名单）：列出来说明缺什么，比让它凭空消失强。
  // `config` 是面板表单的数据源（密钥只回 has*；被环境变量覆盖的字段单独标出）。
  if (rest === 'assistant/channels') {
    if (method === 'GET') return okResult({ ok: true, ...channelsPayload(deps) });
    // 面板「通道配置」保存：整份替换密钥文件 + 白名单重建 + 重新装配（不合规整份拒绝）。
    if (method !== 'PUT') return methodNotAllowed();
    let parsed: unknown;
    try {
      parsed = JSON.parse(body ?? 'null');
    } catch {
      return invalidJson('请求体必须是 JSON');
    }
    const overwrite =
      parsed !== null &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      (parsed as { overwrite?: unknown }).overwrite === true;
    const saved = deps.assistantChannels.save(parsed, { overwrite });
    if (!saved.ok) {
      return failResult('bad-request', saved.message, {
        issues: saved.issues,
        ...(saved.needOverwrite === true ? { needOverwrite: true } : {}),
      });
    }
    deps.assistant.applyChannels(deps.assistantChannels.plan());
    return okResult({ ok: true, ...channelsPayload(deps) });
  }

  // 重读密钥文件并按「环境变量 + 文件」重新装配（手改了文件时不用重启）。
  if (rest === 'assistant/channels/reload') {
    if (method !== 'POST') return methodNotAllowed();
    deps.assistant.applyChannels(deps.assistantChannels.plan());
    return okResult({ ok: true, ...channelsPayload(deps) });
  }

  // 「测试连接」（面板通道配置）：按当前草稿发一条测试消息出去，**不写文件、不改装配**。
  // 校验与保存同一套口径；同名条目没填的密钥沿用文件里的（否则测已保存的通道会因缺密钥假失败）。
  if (rest === 'assistant/channels/test') {
    if (method !== 'POST') return methodNotAllowed();
    let parsed: unknown;
    try {
      parsed = JSON.parse(body ?? 'null');
    } catch {
      return invalidJson('请求体必须是 JSON');
    }
    const entry =
      parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as { channel?: unknown }).channel
        : undefined;
    const prepared = deps.assistantChannels.normalize(entry);
    if (!prepared.ok) return failResult('bad-request', prepared.message);
    const probe = deps.channelProbe ?? probeChannel;
    return okResult(await probe(prepared.channel));
  }

  // 会话映射清单：外部会话 ↔ 内部会话 id / 宠物 / 最近一轮。
  if (rest === 'assistant/sessions') {
    if (method !== 'GET') return methodNotAllowed();
    return okResult({ ok: true, sessions: assistant.sessions.list() });
  }

  // 出站队列（增量读）：本机扮演 IM 用户的「收消息」。
  if (rest === 'assistant/outbox') {
    if (method !== 'GET') return methodNotAllowed();
    const afterRaw = url.searchParams.get('after') ?? '0';
    const after = Number.parseInt(afterRaw, 10);
    if (!Number.isSafeInteger(after) || after < 0) return failResult('bad-request', 'after 必须是非负整数');
    const channelId = url.searchParams.get('channelId') ?? LOOPBACK_CHANNEL_ID;
    if (channelId !== LOOPBACK_CHANNEL_ID) {
      return failResult('unsupported', '这个通道没有本机出站队列：' + channelId);
    }
    const out = assistant.loopback.outbox(after);
    return okResult({
      ok: true,
      channelId,
      messages: out.messages,
      // 审批卡片单独给一份**当前状态**：卡片会因超时/本机界面抢先回答而变成终态，
      // 只按 `after` 增量读的话，读者会永远停在「等待中」。
      approvals: out.approvals,
      next: out.next,
    });
  }

  // IM 的 webhook 入站：`assistant/webhook/<通道 id>`。
  // 鉴权在通道内部（飞书 Verification Token / 通用 webhook 的 Bearer），所以这条路径
  // 在 request-security 里对进程令牌豁免——只有它豁免，其余端点一律照旧。
  if (rest.startsWith('assistant/webhook/')) {
    if (method !== 'POST') return methodNotAllowed();
    const channelId = rest.slice('assistant/webhook/'.length);
    if (channelId === '' || channelId.includes('/')) return failResult('bad-request', '通道 id 不合法');
    // 先解析成 JSON：IM 的报文一律是 JSON（飞书的挑战与事件都是）。
    let payload: unknown;
    try {
      payload = JSON.parse(body ?? 'null');
    } catch {
      return invalidJson('IM webhook 的请求体必须是 JSON');
    }
    // 头一律小写键：Node 的 IncomingHttpHeaders 就是这么给的，这里只做一次而已。
    const outcome = await assistant.webhook(channelId, payload, lowerHeaders(input.headers));
    if (outcome.kind === 'challenge') return okResult(outcome.body);
    // 鉴权/白名单失败回真实状态码：IM 侧据此记日志并（按策略）重试；回 200 等于骗它。
    if (outcome.kind === 'rejected') return statusResult(outcome.status, 'bad-request', outcome.message);
    if (outcome.kind === 'ignored') return okResult({ ok: true, ignored: outcome.reason });
    return okResult({ ok: true, accepted: outcome.messages.length });
  }

  // 入站：把「用户在 IM 里说的话（可带图片）」投给助理。
  if (rest === 'assistant/inbound') {
    if (method !== 'POST') return methodNotAllowed();
    const parsed = objectBody(body);
    if (!parsed.ok) return failResult('bad-request', '请求体必须是 JSON 对象');
    const text = typeof parsed.value.text === 'string' ? parsed.value.text.trim() : '';
    const parsedImages = parseInboundImages(parsed.value.images);
    if (!parsedImages.ok) return failResult('bad-request', parsedImages.message);
    const images = parsedImages.images;
    if (text === '' && images.length === 0) return failResult('bad-request', 'text 与 images 至少要有一样');
    const known = assistant.channels.list();
    const fallback = known.length === 1 ? (known[0] as { id: string }).id : '';
    const channelId = optionalId(parsed.value.channelId, 'channelId', fallback);
    if (!channelId.ok) return failResult('bad-request', channelId.text);
    if (channelId.text === '') return failResult('bad-request', 'channelId 必填（注册了多个通道）');
    const conversationId = optionalId(parsed.value.conversationId, 'conversationId', 'default');
    if (!conversationId.ok) return failResult('bad-request', conversationId.text);
    const senderId = optionalId(parsed.value.senderId, 'senderId', 'anonymous');
    if (!senderId.ok) return failResult('bad-request', senderId.text);
    const result = await assistant.inject({
      channelId: channelId.text,
      conversationId: conversationId.text,
      senderId: senderId.text,
      text,
      ...(images.length === 0 ? {} : { images }),
    });
    if (!result.ok) {
      if (result.reason === 'unknown-channel') return failResult('unknown-channel', result.message);
      if (result.reason === 'busy') return failResult('busy', result.message);
      if (result.reason === 'image-failed') return failResult('unsupported', result.message);
      return failResult('bad-request', result.message);
    }
    return okResult({ ok: true, sessionId: result.sessionId, state: result.state });
  }

  // 通道侧的审批回应：模拟「IM 用户点了批准/拒绝」。
  if (rest.startsWith('assistant/approvals/')) {
    if (method !== 'POST') return methodNotAllowed();
    const id = rest.slice('assistant/approvals/'.length);
    if (id === '' || id.includes('/')) return failResult('bad-request', '审批 id 不合法');
    const parsed = objectBody(body);
    if (!parsed.ok) return failResult('bad-request', '请求体必须是 JSON 对象');
    const verdict = parsed.value.verdict;
    if (verdict !== 'approved' && verdict !== 'denied') {
      return failResult('bad-request', 'verdict 只接受 approved 或 denied');
    }
    // 没命中通常是「已经超时/已被本机界面回应」——不是错误，如实告诉调用方即可。
    return okResult({ ok: true, resolved: assistant.bridge.respondApproval(id, verdict) });
  }

  return undefined;
}
