/**
 * 「助理」分区的数据层（A1 迁移：`script/assistant.ts` 的前半段）。
 *
 * 通道清单的草稿与保存、逐条测试、删除、重读；审批卡片的回应与「发一条测试消息」。
 * 卡片与分区重画在 `./assistant-cards`（下一步迁），本模块通过 `setAssistantRenderer` 反过来调用它，
 * 免得模型层依赖视图层。
 * @module pet-xiaobai/src/standalone/settings-page/app/assistant
 */

import { byId, callApi, setStatus, showToast } from './core.ts';
import { loadOverview, overview, setOverviewData } from './overview.ts';
import { confirmDialog } from './overlay.ts';

/** 通道类型（P0 只有回环；这三种来自文件配置）。 */
export type AssistantChannelType = 'feishu' | 'telegram' | 'webhook';

/** 一条通道的草稿：密钥字段永远从空开始（服务端只回 has*）。 */
export interface AssistantChannelRow {
  id: string;
  type: AssistantChannelType;
  enabled: boolean;
  allowedSenders: string;
  allowedChats: string;
  outboundUrl: string;
  verificationToken: string;
  botWebhook: string;
  encryptKey: string;
  signSecret: string;
  appId: string;
  appSecret: string;
  inboundSecret: string;
  botToken: string;
  hasBotToken: boolean;
  hasVerificationToken: boolean;
  hasBotWebhook: boolean;
  hasEncryptKey: boolean;
  hasSignSecret: boolean;
  hasAppId: boolean;
  hasAppSecret: boolean;
  hasInboundSecret: boolean;
}

/** 单行「测试连接」结果。 */
export interface AssistantProbe {
  state: 'ok' | 'bad' | 'pending';
  text: string;
}

/** 通道配置草稿：密钥输入框永远从空开始（服务端只回 has*，值不回显）。 */
export const assistantChannelView: {
  draft: AssistantChannelRow[] | null;
  /** 服务端文件里现有的通道 id（删除这些条目要立刻写回文件，而不是只改草稿）。 */
  savedIds: Set<string> | null;
  signature: string | null;
  dirty: boolean;
  issues: Record<number, string>;
  probes: Record<number, AssistantProbe>;
  probing: Record<number, boolean>;
  /** 测试消息用哪条通道（默认回环）。 */
  pingChannel: string;
  /** 展开着表单的那几条（按 id 记）：列表默认只留一行摘要，点「编辑」才铺开。 */
  open: Record<string, boolean>;
  saving: boolean;
  overwrite: boolean;
  note: string;
  noteBad: boolean;
} = {
  draft: null,
  savedIds: null,
  signature: null,
  dirty: false,
  issues: {},
  probes: {},
  probing: {},
  pingChannel: 'loopback',
  open: {},
  saving: false,
  overwrite: false,
  note: '',
  noteBad: false,
};

/** 视图层的重画钩子（由 `assistant-cards` 注册）。 */
let requestRender: () => void = () => undefined;

/** 注册分区重画函数。 */
export function setAssistantRenderer(fn: () => void): void {
  requestRender = fn;
}

/** 重画助理分区（模型层内部用；没注册就什么都不做）。 */
export function renderAssistant(): void {
  requestRender();
}

/** 通道类型的中文名（卡片与「新增」下拉共用一份，免得两处叫法走偏）。 */
export function assistantTypeLabel(type: string): string {
  if (type === 'feishu') return '飞书';
  if (type === 'telegram') return 'Telegram 机器人';
  return '通用 webhook';
}

/** 这一行第一个该填的密钥框（新增后把光标放上去）。 */
export function assistantFirstKeyField(type: string): string {
  if (type === 'telegram') return 'botToken';
  if (type === 'webhook') return 'inboundSecret';
  return 'verificationToken';
}

/** 出站消息的种类说法。 */
export function outboundKindLabel(kind: string | undefined): string {
  if (kind === 'reply') return '回复';
  if (kind === 'notice') return '提示';
  if (kind === 'error') return '失败';
  if (kind === 'approval') return '审批';
  return String(kind || '—');
}

/** 审批卡片的终态说法。 */
export function verdictLabel(verdict: string | undefined): string {
  if (verdict === 'approved') return '已批准';
  if (verdict === 'denied') return '已拒绝';
  if (verdict === 'timeout') return '已超时';
  if (verdict === 'cancelled') return '已作废';
  return '等你确认';
}

/** 回应一张审批卡片（走通道侧的口子，与手机点按钮同一条路）。 */
export async function answerAssistantApproval(id: string, verdict: string): Promise<void> {
  try {
    await callApi('POST', '/assistant/approvals/' + encodeURIComponent(id), { verdict });
  } catch {
    // 失败最常见的原因是已经超时/已被本机界面回应：刷新一次让卡片显示真实终态即可，不额外弹错。
  }
  await loadOverview();
}

/**
 * 测试消息默认的会话 id：回环用固定值，真 IM 用它白名单里的第一个 id
 * （Telegram 私聊里 chat id 就等于 user id，所以发送者 id 也能用）。
 */
export function assistantPingConversationDefault(channelId: string): string {
  if (channelId === 'loopback') return 'panel-test';
  const rows = Array.isArray(assistantChannelView.draft) ? assistantChannelView.draft : [];
  const row = rows.find((one) => one && one.id === channelId);
  if (!row) return '';
  const chats = assistantListOf(row.allowedChats);
  if (chats.length > 0) return chats[0] ?? '';
  const senders = assistantListOf(row.allowedSenders);
  if (senders.length > 0) return senders[0] ?? '';
  return '';
}

/** 会话 id 的说明：不同通道这一栏填什么完全不一样，别让人猜。 */
export function assistantPingConversationHint(channelId: string): string {
  if (channelId === 'loopback') return '回环通道只在本机：随便填，回复只出现在下面的「出站队列」里。';
  if (channelId === 'telegram') return 'Telegram 的 chat id（私聊里就是你的 user id）：回复会用 bot 发到这个会话。';
  if (channelId === 'feishu') return '飞书的 chat id（oc_ 开头）：回复会发到这个群/会话。';
  return '通用 webhook 的会话 id：会原样放进出站请求的 conversationId。';
}

/** 发一条测试消息：与真 IM 入站同一条链路（解析会话 → 排队 → 执行核 → 出站）。 */
export async function sendAssistantPing(): Promise<void> {
  const input = byId('assistant-ping-text') as HTMLInputElement | null;
  const status = byId('assistant-ping-status');
  const channelSelect = byId('assistant-ping-channel') as HTMLSelectElement | null;
  const convInput = byId('assistant-ping-conversation') as HTMLInputElement | null;
  const text = input && typeof input.value === 'string' ? input.value.trim() : '';
  if (text === '') {
    setStatus(status, '先写一句话再发。', 'error');
    return;
  }
  const channelId =
    channelSelect && typeof channelSelect.value === 'string' && channelSelect.value !== ''
      ? String(channelSelect.value)
      : 'loopback';
  const conversationId = convInput && typeof convInput.value === 'string' ? convInput.value.trim() : '';
  if (conversationId === '') {
    setStatus(status, '先填会话 id（回复要发到哪儿）。', 'error');
    return;
  }
  setStatus(status, '已投递（' + channelId + '），等助理回帖…');
  try {
    const result = await callApi<{ ok?: boolean; sessionId?: string; message?: string; reason?: string }>(
      'POST',
      '/assistant/inbound',
      { text, conversationId, senderId: 'settings-panel', channelId },
    );
    if (result && result.ok === true) {
      setStatus(
        status,
        '已入队（会话 ' +
          String(result.sessionId || '—') +
          '）：回帖会用「' +
          channelId +
          '」发到「' +
          conversationId +
          '」，出站记录见下面。',
        'ok',
      );
    } else {
      setStatus(status, '没投进去：' + String(result?.message || result?.reason || '未知原因'), 'error');
    }
  } catch (error) {
    setStatus(status, error instanceof Error ? error.message : String(error), 'error');
  }
  // 生成是异步的：给执行核一点时间，再把最新的出站队列拉回来。
  setTimeout(() => {
    void loadOverview();
  }, 1200);
}

/** 逗号分隔 → 数组（去空白、丢空项、去重）。 */
export function assistantListOf(text: unknown): string[] {
  const out: string[] = [];
  for (const part of String(text || '').split(',')) {
    const item = part.trim();
    if (item !== '' && !out.includes(item)) out.push(item);
  }
  return out;
}

/** 某个字段被哪个环境变量覆盖（用于把输入框标只读）。 */
export function assistantChannelEnvName(type: string, field: string): string {
  const names: Record<string, Record<string, string>> = {
    feishu: {
      verificationToken: 'DSH_PET_FEISHU_VERIFICATION_TOKEN',
      botWebhook: 'DSH_PET_FEISHU_BOT_WEBHOOK',
      encryptKey: 'DSH_PET_FEISHU_ENCRYPT_KEY',
      signSecret: 'DSH_PET_FEISHU_SIGN_SECRET', // secret-scan: ignore —— 是环境变量名，不是密钥值
      appId: 'DSH_PET_FEISHU_APP_ID',
      appSecret: 'DSH_PET_FEISHU_APP_SECRET', // secret-scan: ignore —— 是环境变量名，不是密钥值
      allowedSenders: 'DSH_PET_FEISHU_ALLOWED_SENDERS',
      allowedChats: 'DSH_PET_FEISHU_ALLOWED_CHATS',
    },
    telegram: {
      botToken: 'DSH_PET_TELEGRAM_BOT_TOKEN', // secret-scan: ignore —— 是环境变量名，不是密钥值
      allowedSenders: 'DSH_PET_TELEGRAM_ALLOWED_SENDERS',
      allowedChats: 'DSH_PET_TELEGRAM_ALLOWED_CHATS',
    },
    webhook: {
      inboundSecret: 'DSH_PET_WEBHOOK_INBOUND_SECRET', // secret-scan: ignore —— 是环境变量名，不是密钥值
      outboundUrl: 'DSH_PET_WEBHOOK_OUTBOUND_URL',
      allowedSenders: 'DSH_PET_WEBHOOK_ALLOWED_SENDERS',
    },
  };
  return names[type]?.[field] ?? '';
}

/** 服务端脱敏视图 → 可编辑草稿。 */
export function assistantChannelDraft(config: { channels?: unknown[] } | null): AssistantChannelRow[] {
  const list = config && Array.isArray(config.channels) ? (config.channels as Record<string, unknown>[]) : [];
  return list.map((one) => ({
    id: String(one.id || ''),
    type: one.type === 'webhook' ? 'webhook' : one.type === 'telegram' ? 'telegram' : 'feishu',
    enabled: one.enabled !== false,
    allowedSenders: Array.isArray(one.allowedSenders) ? one.allowedSenders.join(', ') : '',
    allowedChats: Array.isArray(one.allowedChats) ? one.allowedChats.join(', ') : '',
    outboundUrl: String(one.outboundUrl || ''),
    verificationToken: '',
    botWebhook: '',
    encryptKey: '',
    signSecret: '',
    appId: '',
    appSecret: '',
    inboundSecret: '',
    hasVerificationToken: one.hasVerificationToken === true,
    hasBotWebhook: one.hasBotWebhook === true,
    hasEncryptKey: one.hasEncryptKey === true,
    hasSignSecret: one.hasSignSecret === true,
    hasAppId: one.hasAppId === true,
    hasAppSecret: one.hasAppSecret === true,
    hasInboundSecret: one.hasInboundSecret === true,
    botToken: '',
    hasBotToken: one.hasBotToken === true,
  }));
}

/** 全部草稿 → 提交体。密钥留空不提交（服务端沿用同名条目里的旧值）。 */
export function assistantChannelBody(): { channels: Record<string, unknown>[] } {
  const rows = Array.isArray(assistantChannelView.draft) ? assistantChannelView.draft : [];
  return {
    channels: rows.map((row) => {
      const base: Record<string, unknown> = {
        id: row.id,
        type: row.type,
        enabled: row.enabled !== false,
        allowedSenders: assistantListOf(row.allowedSenders),
      };
      if (row.type === 'telegram') {
        const token = String(row.botToken || '').trim();
        return {
          ...base,
          allowedChats: assistantListOf(row.allowedChats),
          ...(token === '' ? {} : { botToken: token }),
        };
      }
      if (row.type === 'webhook') {
        const secret = String(row.inboundSecret || '').trim();
        const url = String(row.outboundUrl || '').trim();
        return {
          ...base,
          ...(secret === '' ? {} : { inboundSecret: secret }),
          ...(url === '' ? {} : { outboundUrl: url }),
        };
      }
      const token = String(row.verificationToken || '').trim();
      const bot = String(row.botWebhook || '').trim();
      const encrypt = String(row.encryptKey || '').trim();
      const sign = String(row.signSecret || '').trim();
      const app = String(row.appId || '').trim();
      const appSecret = String(row.appSecret || '').trim();
      return {
        ...base,
        allowedChats: assistantListOf(row.allowedChats),
        ...(token === '' ? {} : { verificationToken: token }),
        ...(bot === '' ? {} : { botWebhook: bot }),
        ...(encrypt === '' ? {} : { encryptKey: encrypt }),
        ...(sign === '' ? {} : { signSecret: sign }),
        ...(app === '' ? {} : { appId: app }),
        ...(appSecret === '' ? {} : { appSecret }),
      };
    }),
  };
}

/** 改一行草稿（不重画：每次按键重画会把焦点顶掉）。 */
export function setAssistantChannelRow<K extends keyof AssistantChannelRow>(
  index: number,
  key: K,
  value: AssistantChannelRow[K],
): void {
  if (!Array.isArray(assistantChannelView.draft)) return;
  const row = assistantChannelView.draft[index];
  if (!row) return;
  row[key] = value;
  assistantChannelView.dirty = true;
  delete assistantChannelView.issues[index];
}

/** 折叠时那一行要说清的事：存没存过、启用没有、到底生效了没有。 */
export function assistantChannelState(
  row: AssistantChannelRow,
  saved: boolean,
  live: boolean,
  pending: boolean,
): string {
  if (!saved) return '未保存：填完点「保存并生效」';
  if (row.enabled === false) return '已保存 · 已停用（不注册，也不报缺配置）';
  if (live) return '已保存 · 已生效（正在收消息）';
  if (pending) return '已保存 · 还没生效：缺什么见下面';
  return '已保存 · 启用中';
}

/** 把「刚才被拒的那个 id」填进对应白名单（只改草稿，仍要点「保存并生效」）。 */
export function adoptAssistantChannelReject(index: number, kind: string, id: string): void {
  const row = Array.isArray(assistantChannelView.draft) ? assistantChannelView.draft[index] : null;
  if (!row) return;
  const field: 'allowedSenders' | 'allowedChats' = kind === 'sender' ? 'allowedSenders' : 'allowedChats';
  const list = assistantListOf(row[field]);
  if (!list.includes(id)) list.push(id);
  row[field] = list.join(', ');
  assistantChannelView.dirty = true;
  assistantChannelView.open[row.id] = true;
  assistantChannelView.noteBad = false;
  assistantChannelView.note =
    '已把 ' +
    id +
    ' 填进「' +
    (kind === 'sender' ? '允许的发送者' : '允许的会话') +
    '」：点「保存并生效」后就收它的消息。';
  renderAssistant();
}

/** 展开/收起一条通道的表单（三条全铺开太长，也找不到重点）。 */
export function toggleAssistantChannel(id: string): void {
  assistantChannelView.open[id] = assistantChannelView.open[id] !== true;
  renderAssistant();
}

/** 加一条通道（每种类型只能一条，id 就用类型名）。 */
export function addAssistantChannel(type: AssistantChannelType): void {
  if (!Array.isArray(assistantChannelView.draft)) assistantChannelView.draft = [];
  assistantChannelView.draft.push({
    id: type,
    type,
    enabled: true,
    allowedSenders: '',
    allowedChats: '',
    outboundUrl: '',
    verificationToken: '',
    botWebhook: '',
    encryptKey: '',
    signSecret: '',
    appId: '',
    appSecret: '',
    inboundSecret: '',
    botToken: '',
    hasBotToken: false,
    hasVerificationToken: false,
    hasBotWebhook: false,
    hasEncryptKey: false,
    hasSignSecret: false,
    hasAppId: false,
    hasAppSecret: false,
    hasInboundSecret: false,
  });
  assistantChannelView.dirty = true;
  assistantChannelView.probes = {};
  assistantChannelView.probing = {};
  assistantChannelView.noteBad = false;
  assistantChannelView.note = '已加一条「' + assistantTypeLabel(type) + '」：填完点「保存并生效」才会真的注册。';
  assistantChannelView.open[type] = true;
  renderAssistant();
  // 新行在列表末尾：把光标放到这一行第一个密钥框上，省得自己找（列表长时尤其明显）。
  const first = byId('assistant-ch-' + type + '-' + assistantFirstKeyField(type));
  if (first) {
    first.scrollIntoView({ block: 'center' });
    first.focus();
  }
}

/**
 * 删一条通道。
 *
 * 草稿里新加的那条直接移除即可；**文件里已有的那条要立刻写回并重新装配**——只从草稿里划掉、
 * 等用户再点保存，看起来就像「删了没删掉」。保存失败时保留「已移除」的草稿并把原因写出来。
 */
export async function removeAssistantChannel(index: number): Promise<void> {
  const rows = assistantChannelView.draft;
  if (!Array.isArray(rows)) return;
  const row = rows[index];
  if (!row) return;
  const saved = assistantChannelView.savedIds !== null && assistantChannelView.savedIds.has(row.id);
  if (saved) {
    const ok = await confirmDialog({
      title: '删除通道「' + row.id + '」？',
      text: '会立即写回 assistant-channels.json 并重新装配：这条通道马上停止接收消息（本机回环通道不受影响）。',
      confirmLabel: '确认删除',
      danger: true,
    });
    if (!ok) return;
  }
  rows.splice(index, 1);
  delete assistantChannelView.open[row.id];
  assistantChannelView.dirty = true;
  assistantChannelView.issues = {};
  assistantChannelView.probes = {};
  assistantChannelView.probing = {};
  if (saved) {
    assistantChannelView.note = '已删除「' + row.id + '」，正在保存并重新装配…';
    renderAssistant();
    await saveAssistantChannels(false, '已删除「' + row.id + '」并重新装配。');
    // 没写成功（网络 / 别的行不合规）：把这条放回草稿——文件里还在，界面不能显示成已删除。
    if (assistantChannelView.noteBad) {
      rows.splice(index, 0, row);
      assistantChannelView.dirty = true;
      renderAssistant();
    }
    return;
  }
  assistantChannelView.note = '已从草稿移除；点「保存通道配置」后生效。';
  renderAssistant();
}

/**
 * 测一条通道：按草稿里的这一条**发一条测试消息**（不保存、不改装配）。
 * 只验出站那一半；入站 Token 只有 IM 真推事件时才参与校验，没法用一次请求验。
 */
export async function testAssistantChannel(index: number): Promise<void> {
  const rows = assistantChannelView.draft;
  if (!Array.isArray(rows) || !rows[index] || assistantChannelView.probing[index] === true) return;
  const body = assistantChannelBody().channels[index];
  assistantChannelView.probing[index] = true;
  assistantChannelView.probes[index] = { state: 'pending', text: '正在发送测试消息…' };
  renderAssistant();
  try {
    const result = await callApi<{ ok?: boolean; message?: string; durationMs?: number }>(
      'POST',
      '/assistant/channels/test',
      { channel: body },
    );
    if (result && result.ok === true) {
      assistantChannelView.probes[index] = {
        state: 'ok',
        text: String(result.message || '已送达') + ' · ' + String(Number(result.durationMs) || 0) + 'ms',
      };
    } else {
      assistantChannelView.probes[index] = { state: 'bad', text: String(result?.message || '发送失败') };
    }
  } catch (error) {
    const message = error instanceof Error ? String(error.message) : String(error);
    const hint = /fetch failed|ECONNREFUSED|Failed to fetch/i.test(message)
      ? '（连不上出站地址：填的是 http://127.0.0.1:8787/tg-out 的话，先把 tg-bridge 跑起来）'
      : '';
    assistantChannelView.probes[index] = { state: 'bad', text: message + hint };
  } finally {
    assistantChannelView.probing[index] = false;
    renderAssistant();
  }
}

/** 保存通道配置（整份替换 + 重新装配）。失败时逐条标红；需要覆盖时给二次确认按钮。 */
export async function saveAssistantChannels(overwrite?: boolean, successNote?: string): Promise<void> {
  if (assistantChannelView.saving) return;
  assistantChannelView.saving = true;
  assistantChannelView.note = '';
  assistantChannelView.noteBad = false;
  assistantChannelView.issues = {};
  renderAssistant();
  try {
    const body = assistantChannelBody();
    const payload = overwrite === true ? { ...body, overwrite: true } : body;
    const result = await callApi<{
      ok?: boolean;
      issues?: { index?: number; message?: string }[];
      needOverwrite?: boolean;
      message?: string;
      channels?: unknown;
      pending?: { id?: string; label?: string }[];
      config?: { channels?: unknown[] };
    }>('PUT', '/assistant/channels', payload);
    if (result && result.ok === false) {
      const issues: Record<number, string> = {};
      if (Array.isArray(result.issues)) {
        for (const issue of result.issues) {
          if (issue && typeof issue.index === 'number') issues[issue.index] = String(issue.message || '');
        }
      }
      assistantChannelView.issues = issues;
      assistantChannelView.overwrite = result.needOverwrite === true;
      assistantChannelView.note = String(result.message || '保存失败。');
      assistantChannelView.noteBad = true;
      showToast(assistantChannelView.note, 'error');
      // 被拒的那几条展开：红字就在那一行下面，不展开等于没提示。
      for (const key of Object.keys(issues)) {
        const row = Array.isArray(assistantChannelView.draft) ? assistantChannelView.draft[Number(key)] : null;
        if (row) assistantChannelView.open[row.id] = true;
      }
      return;
    }
    if (result && Array.isArray(result.channels)) {
      setOverviewData({ ...(overview ?? ({} as NonNullable<typeof overview>)), channels: result } as NonNullable<
        typeof overview
      >);
      assistantChannelView.dirty = false;
      assistantChannelView.overwrite = false;
      const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false });
      // 存进去了不等于生效了：没配齐的通道会留在 pending，回执必须说出来，否则用户以为已经能用了。
      const pendingAfter = Array.isArray(result.pending) ? result.pending : [];
      assistantChannelView.note =
        successNote ||
        (pendingAfter.length === 0
          ? '已保存并生效（' + stamp + '）'
          : '已保存（' +
            stamp +
            '），但 ' +
            pendingAfter.map((one) => String(one.label || one.id)).join('、') +
            ' 还没生效：原因见上面「未启用」卡（最常见是白名单没填）。');
      assistantChannelView.noteBad = false;
      showToast(assistantChannelView.note, 'ok');
      const savedChannels = result.config && Array.isArray(result.config.channels) ? result.config.channels : [];
      assistantChannelView.savedIds = new Set(savedChannels.map((one) => String((one as { id?: unknown }).id || '')));
      // 保存完把表单收起来：列表回到一行摘要，一眼看到「现在是什么状态」。
      assistantChannelView.open = {};
    }
  } catch (error) {
    assistantChannelView.note = error instanceof Error ? error.message : String(error);
    assistantChannelView.noteBad = true;
    showToast(assistantChannelView.note, 'error');
  } finally {
    assistantChannelView.saving = false;
    renderAssistant();
  }
}

/** 重读密钥文件并按「环境变量 + 文件」重新装配（手改了文件时用）。 */
export async function reloadAssistantChannels(): Promise<void> {
  assistantChannelView.note = '';
  assistantChannelView.noteBad = false;
  renderAssistant();
  try {
    const result = await callApi<{ channels?: unknown }>('POST', '/assistant/channels/reload');
    if (result && Array.isArray(result.channels)) {
      setOverviewData({ ...(overview ?? ({} as NonNullable<typeof overview>)), channels: result } as NonNullable<
        typeof overview
      >);
      assistantChannelView.dirty = false;
      assistantChannelView.note = '已按文件重新装配通道。';
      assistantChannelView.noteBad = false;
      showToast(assistantChannelView.note, 'ok');
    }
  } catch (error) {
    assistantChannelView.note = error instanceof Error ? error.message : String(error);
    assistantChannelView.noteBad = true;
    showToast(assistantChannelView.note, 'error');
  }
  renderAssistant();
}
