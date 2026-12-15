/**
 * 「助理」分区的重画（A1 迁移：`script/assistant.ts` 末尾的 `renderAssistant`）。
 *
 * 五张卡：通道（含未启用）/ 会话映射 / 出站队列 / 待确认审批 / 发一条测试消息；
 * 通道配置卡来自 `./assistant-cards`。模块末尾把自己注册给数据层的重画钩子。
 * @module pet-xiaobai/src/standalone/settings-page/app/assistant-render
 */

import { API, byId, make } from './core.ts';
import {
  answerAssistantApproval,
  assistantChannelDraft,
  assistantChannelView,
  assistantPingConversationDefault,
  assistantPingConversationHint,
  outboundKindLabel,
  sendAssistantPing,
  setAssistantRenderer,
  verdictLabel,
} from './assistant.ts';
import { assistantChannelConfigCard } from './assistant-cards.ts';
import { loadOverview, overview } from './overview.ts';
import { badge, foldCard, mount, rowItem, sinceText } from './rows.ts';

/** 已装配通道（`GET /assistant/channels` 的 channels 段）。 */
interface LiveChannelRow {
  id?: string;
  label?: string;
  approvals?: boolean;
  webhook?: boolean;
  status?: {
    allowAll?: boolean;
    allowedSenders?: number;
    pendingApprovals?: number;
    lastEventAt?: number;
    lastError?: string;
  };
}

/** 未启用的通道。 */
interface PendingChannelRow {
  id?: string;
  label?: string;
  reason?: string;
}

/** 会话映射。 */
interface SessionRow {
  conversationId?: string;
  sessionId?: string;
  petId?: string;
  senderId?: string;
  turns?: number;
  lastTurn?: string;
}

/** 出站消息。 */
interface OutboundRow {
  kind?: string;
  conversationId?: string;
  text?: string;
  at?: number;
}

/** 审批卡片。 */
interface ApprovalRow {
  id: string;
  tool?: string;
  riskLabel?: string;
  argsSummary?: string;
  reason?: string;
  verdict?: string;
}

/** 重画助理分区。 */
export function renderAssistant(): void {
  const host = byId('assistant-cards');
  if (!host || !overview) return;
  const channelsBag = overview.channels as {
    channels?: LiveChannelRow[];
    pending?: PendingChannelRow[];
    config?: Record<string, unknown> | null;
  } | null;
  const channels = channelsBag && Array.isArray(channelsBag.channels) ? channelsBag.channels : [];
  const sessionsBag = overview.sessions as { sessions?: SessionRow[] } | null;
  const sessions = sessionsBag && Array.isArray(sessionsBag.sessions) ? sessionsBag.sessions : [];
  const outbox = (overview.outbox ?? {}) as { messages?: OutboundRow[]; approvals?: ApprovalRow[]; next?: number };
  const messages = Array.isArray(outbox.messages) ? outbox.messages : [];
  const cards = Array.isArray(outbox.approvals) ? outbox.approvals : [];
  const pending = cards.filter((card) => card && card.verdict === 'pending');

  const pendingChannels = channelsBag && Array.isArray(channelsBag.pending) ? channelsBag.pending : [];
  const channelConfig = channelsBag && channelsBag.config ? channelsBag.config : null;

  // 通道配置草稿：数据到齐 / 保存成功后按服务端脱敏视图重建；用户正在编辑时不覆盖。
  if (channelConfig !== null) {
    const signature = JSON.stringify(channelConfig);
    if (!assistantChannelView.dirty && assistantChannelView.signature !== signature) {
      assistantChannelView.draft = assistantChannelDraft(channelConfig);
      assistantChannelView.signature = signature;
      assistantChannelView.issues = {};
      assistantChannelView.overwrite = false;
      assistantChannelView.probes = {};
      assistantChannelView.probing = {};
      const savedChannels = Array.isArray(channelConfig.channels) ? (channelConfig.channels as { id?: unknown }[]) : [];
      assistantChannelView.savedIds = new Set(savedChannels.map((one) => String(one.id || '')));
    }
  }

  // 通道：每个通道一行，说清能不能回传审批、是不是 webhook 入站（真 IM 要把地址填进它后台）。
  const channelRows: HTMLElement[] =
    channels.length === 0
      ? [make('p', { class: 'empty', text: '还没有注册任何通道。' })]
      : channels.map((channel) => {
          const status = channel.status && typeof channel.status === 'object' ? channel.status : {};
          const facts: string[] = [];
          facts.push(channel.approvals ? '审批可回传' : '只播报');
          if (channel.webhook) facts.push('入站 ' + API + '/assistant/webhook/' + String(channel.id));
          if (status.allowAll) facts.push('白名单已放开（任何人可指挥）');
          else if (typeof status.allowedSenders === 'number')
            facts.push('白名单 ' + String(status.allowedSenders) + ' 个发送者');
          if (typeof status.pendingApprovals === 'number' && status.pendingApprovals > 0) {
            facts.push('等确认 ' + String(status.pendingApprovals) + ' 张');
          }
          if (status.lastEventAt) facts.push('最近事件 ' + sinceText(status.lastEventAt));
          return rowItem(
            '⇄',
            String(channel.label || channel.id),
            facts.join(' · ') + (status.lastError ? ' · 最近错误：' + String(status.lastError) : ''),
            badge(status.lastError ? 'warn' : 'ok', String(channel.id)),
            // 最近错误要整句看得完（会带「加进允许的发送者 / 留空不限制」这类该怎么改的话）。
            status.lastError ? 'wrapRow' : '',
          );
        });

  // 未启用：原因必须整段看得完（wrapRow 不省略号），否则用户只看到「缺 DSH_PET_TE…」这种半截话。
  const pendingRows: HTMLElement[] =
    pendingChannels.length === 0
      ? []
      : pendingChannels.map((item) =>
          rowItem(
            '⊘',
            String(item.label || item.id) + '（未启用）',
            String(item.reason || ''),
            badge('warn', '缺配置'),
            'wrapRow',
          ),
        );

  // 会话映射：外部会话 → 内部会话 id / 宠物 / 轮数。
  const sessionRows: HTMLElement[] =
    sessions.length === 0
      ? [make('p', { class: 'empty', text: '还没有会话映射（从通道发一条消息，或点下面的「发一条测试消息」）。' })]
      : sessions.map((session) =>
          rowItem(
            '☰',
            String(session.conversationId || '—') + ' → ' + String(session.sessionId || '—'),
            '宠物 ' +
              String(session.petId || '—') +
              ' · 发送者 ' +
              String(session.senderId || '—') +
              ' · 已完成 ' +
              String(session.turns || 0) +
              ' 轮',
            badge(session.lastTurn === 'running' ? 'warn' : 'ok', String(session.lastTurn || '—')),
          ),
        );

  // 出站队列：最近若干条，审批卡片单独标终态。
  const outboundRows: HTMLElement[] =
    messages.length === 0
      ? [make('p', { class: 'empty', text: '出站队列是空的。' })]
      : messages
          .slice()
          .reverse()
          .slice(0, 12)
          .map((message) =>
            rowItem(
              '→',
              outboundKindLabel(message.kind) + ' · ' + String(message.conversationId || '—'),
              String(message.text || '（空）'),
              badge(message.kind === 'error' ? 'warn' : 'off', sinceText(message.at)),
            ),
          );

  // 待确认：这里能直接批准/拒绝（与手机上点按钮等价，先到者生效）。
  const approvalRows: HTMLElement[] =
    pending.length === 0
      ? [make('p', { class: 'empty', text: '没有等着的审批。' })]
      : pending.map((card) =>
          make('div', { class: 'rowItem' }, [
            make('span', { class: 'rowIcon', text: '!' }),
            make('div', { class: 'rowMain' }, [
              make('span', {
                class: 'rowTitle',
                text: String(card.tool || '—') + ' · ' + String(card.riskLabel || ''),
              }),
              make('span', {
                class: 'rowDesc',
                text:
                  String(card.argsSummary || '') +
                  '（' +
                  String(card.reason || '') +
                  '）· ' +
                  verdictLabel(card.verdict),
              }),
            ]),
            make('span', { class: 'rowActions' }, [
              make('button', {
                class: 'btn',
                type: 'button',
                text: '批准',
                onclick: () => void answerAssistantApproval(String(card.id), 'approved'),
              }),
              make('button', {
                class: 'btn ghost',
                type: 'button',
                text: '拒绝',
                onclick: () => void answerAssistantApproval(String(card.id), 'denied'),
              }),
            ]),
          ]),
        );

  const pingId = 'assistant-ping-text';
  const pingConvId = 'assistant-ping-conversation';
  // 测试消息能选通道：列的是已生效的那几条（回环始终在），选中的那条记在视图里，重画不丢。
  const pingChannels = channels
    .map((one) => ({ id: String(one.id || ''), label: String(one.label || one.id || '') }))
    .filter((one) => one.id !== '');
  const pingChannel = pingChannels.some((one) => one.id === assistantChannelView.pingChannel)
    ? assistantChannelView.pingChannel
    : 'loopback';
  const pingChannelSelect = make('select', { id: 'assistant-ping-channel' }) as HTMLSelectElement;
  for (const one of pingChannels) {
    // 只写标签：label 里已经带类型说明，再拼 id 会出现「回环通道（本机自测）（loopback）」这种双层括号。
    pingChannelSelect.append(make('option', { value: one.id, text: one.label }));
  }
  pingChannelSelect.value = pingChannel;
  // 换通道时只改这两个元素：重画整卡会把已写的正文也冲掉。
  pingChannelSelect.addEventListener('change', () => {
    assistantChannelView.pingChannel = String(pingChannelSelect.value || 'loopback');
    const conv = byId(pingConvId) as HTMLInputElement | null;
    if (conv) conv.value = assistantPingConversationDefault(pingChannelSelect.value);
    const hint = byId(pingConvId + '-hint');
    if (hint) hint.textContent = assistantPingConversationHint(pingChannelSelect.value);
  });

  const channelCards: HTMLElement[] = [
    foldCard('通道', '共 ' + String(channels.length) + ' 条生效 · 回环只在本机；真 IM 通道配齐凭证才出现在这里', [
      make('div', { class: 'rowList' }, channelRows),
    ]),
  ];
  if (pendingRows.length > 0) {
    channelCards.push(
      foldCard('未启用', '共 ' + String(pendingRows.length) + ' 条未启用 · 缺凭证或白名单，点开看原因和补法', [
        make('div', { class: 'rowList' }, pendingRows),
      ]),
    );
  }
  channelCards.push(
    assistantChannelConfigCard(
      channelConfig as { problem?: string; overridden?: Record<string, unknown> } | null,
      channels,
      pendingChannels,
    ),
  );

  const summary = make('div', { class: 'card summaryCard' }, [
    make('div', { class: 'summaryMain' }, [
      make('p', {
        class: 'summaryLine',
        text:
          '通道 ' +
          String(channels.length) +
          ' 生效' +
          (pendingChannels.length > 0 ? ' · ' + String(pendingChannels.length) + ' 未启用' : '') +
          ' · 会话 ' +
          String(sessions.length) +
          ' · 出站 ' +
          String(messages.length) +
          ' · 待确认 ' +
          String(pending.length),
      }),
      make('p', {
        class: 'summaryLine',
        text: '通道配置改动走「保存并生效」；审批可在「待确认」里直接批准 / 拒绝。',
      }),
    ]),
  ]);

  mount(host, [
    summary,
    ...channelCards,
    foldCard(
      '会话映射',
      '共 ' + String(sessions.length) + ' 条 · 外部会话 → 内部会话 id；重启也从 assistant-sessions.json 接着用。',
      [make('div', { class: 'rowList' }, sessionRows)],
    ),
    foldCard(
      '出站队列',
      '显示最近 ' +
        String(Math.min(12, messages.length)) +
        ' / 队列 ' +
        String(messages.length) +
        ' 条（队列只留 200 条，重启清空）。',
      [
        make('div', { class: 'rowList' }, outboundRows),
        make('div', { class: 'testRow' }, [
          make('button', { class: 'btn ghost', type: 'button', text: '刷新', onclick: () => void loadOverview() }),
          make('span', { class: 'status', text: '游标 next = ' + String(outbox.next || 0) }),
        ]),
      ],
    ),
    foldCard(
      '待确认',
      pending.length > 0
        ? '有 ' + String(pending.length) + ' 张等确认；点批准/拒绝与在手机上点按钮等价，哪边先回应哪边生效。'
        : '没有等着的审批。',
      [make('div', { class: 'rowList' }, approvalRows)],
      { open: pending.length > 0 },
    ),
    foldCard('发一条测试消息', '与真 IM 同一条链路：解析会话 → 排队 → 执行核 → 出站队列。', [
      make('div', { class: 'field' }, [
        make('span', { class: 'fieldLabel', text: '用哪条通道' }),
        pingChannelSelect as unknown as HTMLElement,
        make('p', {
          class: 'fieldHint',
          text:
            pingChannels.length <= 1
              ? '现在只有回环通道（本机）；真 IM 通道配好并生效后会出现在这里。'
              : '列的是已生效的通道；没生效的先在上面「通道配置」里配齐。',
        }),
      ]),
      make('div', { class: 'field' }, [
        make('label', { for: pingConvId, text: '会话 id（回复发到这里）' }),
        make('input', {
          id: pingConvId,
          type: 'text',
          value: assistantPingConversationDefault(pingChannel),
          maxlength: 200,
        }),
        make('p', { class: 'fieldHint', id: pingConvId + '-hint', text: assistantPingConversationHint(pingChannel) }),
      ]),
      make('div', { class: 'field' }, [
        make('label', { for: pingId, text: '消息正文' }),
        make('input', { id: pingId, type: 'text', value: '你好，这条来自设置页。', maxlength: 500 }),
      ]),
      make('div', { class: 'testRow' }, [
        make('button', { class: 'btn', type: 'button', text: '投递', onclick: () => void sendAssistantPing() }),
        make('span', { class: 'status', id: 'assistant-ping-status' }),
      ]),
    ]),
  ]);
}

// 自己注册给数据层的重画钩子：数据层不依赖视图层，反过来由视图层登记。
setAssistantRenderer(renderAssistant);
