/**
 * 「助理」分区：远程通道现在通不通、哪条 IM 会话映射到哪个内部会话、出站队列里有什么。
 *
 * 数据来自 `GET /assistant/channels|sessions|outbox`；两个动作是「回应审批卡片」
 * （`POST /assistant/approvals/:id`）与「发一条测试消息」（`POST /assistant/inbound`，
 * 走的是和真 IM 完全同一条链路，只是把手机换成这个页面）。P0 只有回环通道。
 * @module pet-xiaobai/src/standalone/settings-page/script/assistant
 */

/** 生成助理分区片段。 */
export function assistantScript(): string {
  return `
/** 出站消息的种类说法。 */
function outboundKindLabel(kind) {
  if (kind === 'reply') return '回复';
  if (kind === 'notice') return '提示';
  if (kind === 'error') return '失败';
  if (kind === 'approval') return '审批';
  return String(kind || '—');
}

/** 审批卡片的终态说法。 */
function verdictLabel(verdict) {
  if (verdict === 'approved') return '已批准';
  if (verdict === 'denied') return '已拒绝';
  if (verdict === 'timeout') return '已超时';
  if (verdict === 'cancelled') return '已作废';
  return '等你确认';
}

/** 回应一张审批卡片（走通道侧的口子，与手机点按钮同一条路）。 */
async function answerAssistantApproval(id, verdict) {
  try {
    await callApi('POST', '/assistant/approvals/' + encodeURIComponent(id), { verdict: verdict });
  } catch (error) {
    // 失败最常见的原因是已经超时/已被本机界面回应：刷新一次让卡片显示真实终态即可，不额外弹错。
    void error;
  }
  await loadOverview();
}

/** 发一条测试消息：与真 IM 入站同一条链路（解析会话 → 排队 → 执行核 → 出站）。 */
async function sendAssistantPing() {
  const input = byId('assistant-ping-text');
  const status = byId('assistant-ping-status');
  const text = input && typeof input.value === 'string' ? input.value.trim() : '';
  if (text === '') {
    setStatus(status, '先写一句话再发。', 'error');
    return;
  }
  setStatus(status, '已投递，等助理回帖…');
  try {
    // 显式指定回环通道：装了真 IM 通道之后「注册了多个通道」就不再自动选了。
    const result = await callApi('POST', '/assistant/inbound', {
      text: text,
      conversationId: 'panel-test',
      senderId: 'settings-panel',
      channelId: 'loopback',
    });
    if (result && result.ok === true) {
      setStatus(status, '已入队（会话 ' + String(result.sessionId || '—') + '），回帖会出现在下面的出站队列里。', 'ok');
    } else {
      setStatus(status, '没投进去：' + String((result && (result.message || result.reason)) || '未知原因'), 'error');
    }
  } catch (error) {
    setStatus(status, error && error.message ? error.message : String(error), 'error');
  }
  // 生成是异步的：给执行核一点时间，再把最新的出站队列拉回来。
  setTimeout(() => {
    void loadOverview();
  }, 1200);
}

/** 助理分区：通道 / 会话映射 / 出站队列 / 待确认。 */
function renderAssistant() {
  const host = byId('assistant-cards');
  if (!host || !overview) return;
  const channels = overview.channels && Array.isArray(overview.channels.channels) ? overview.channels.channels : [];
  const sessions = overview.sessions && Array.isArray(overview.sessions.sessions) ? overview.sessions.sessions : [];
  const outbox = overview.outbox || {};
  const messages = Array.isArray(outbox.messages) ? outbox.messages : [];
  const cards = Array.isArray(outbox.approvals) ? outbox.approvals : [];
  const pending = cards.filter((card) => card && card.verdict === 'pending');

  const pendingChannels = overview.channels && Array.isArray(overview.channels.pending) ? overview.channels.pending : [];

  // 通道：每个通道一行，说清能不能回传审批、是不是 webhook 入站（真 IM 要把地址填进它后台）。
  const channelRows = channels.length === 0
    ? [make('p', { class: 'empty', text: '还没有注册任何通道。' })]
    : channels.map((channel) => {
        const status = channel.status && typeof channel.status === 'object' ? channel.status : {};
        const facts = [];
        facts.push(channel.approvals ? '审批可回传' : '只播报');
        if (channel.webhook) facts.push('入站 ' + API + '/assistant/webhook/' + String(channel.id));
        if (status.allowAll) facts.push('白名单已放开（任何人可指挥）');
        else if (typeof status.allowedSenders === 'number') facts.push('白名单 ' + String(status.allowedSenders) + ' 个发送者');
        if (typeof status.pendingApprovals === 'number' && status.pendingApprovals > 0) {
          facts.push('等确认 ' + String(status.pendingApprovals) + ' 张');
        }
        if (status.lastEventAt) facts.push('最近事件 ' + sinceText(status.lastEventAt));
        return rowItem(
          '⇄',
          String(channel.label || channel.id),
          facts.join(' · ') + (status.lastError ? ' · 最近错误：' + String(status.lastError) : ''),
          badge(status.lastError ? 'warn' : 'ok', String(channel.id)),
        );
      });

  // 没起起来的通道：凭证缺项一律说清（面板不猜、不假装可用）。
  const pendingRows = pendingChannels.length === 0
    ? []
    : pendingChannels.map((item) =>
        rowItem('⊘', String(item.label || item.id) + '（未启用）', String(item.reason || ''), badge('warn', '缺配置')),
      );

  // 会话映射：外部会话 → 内部会话 id / 宠物 / 轮数。
  const sessionRows = sessions.length === 0
    ? [make('p', { class: 'empty', text: '还没有会话映射（从通道发一条消息，或点下面的「发一条测试消息」）。' })]
    : sessions.map((session) =>
        rowItem(
          '☰',
          String(session.conversationId || '—') + ' → ' + String(session.sessionId || '—'),
          '宠物 ' + String(session.petId || '—') + ' · 发送者 ' + String(session.senderId || '—') + ' · 已完成 ' + String(session.turns || 0) + ' 轮',
          badge(session.lastTurn === 'running' ? 'warn' : 'ok', String(session.lastTurn || '—')),
        ),
      );

  // 出站队列：最近若干条，审批卡片单独标终态。
  const outboundRows = messages.length === 0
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
  const approvalRows = pending.length === 0
    ? [make('p', { class: 'empty', text: '没有等着的审批。' })]
    : pending.map((card) =>
        make('div', { class: 'rowItem' }, [
          make('span', { class: 'rowIcon', text: '!' }),
          make('div', { class: 'rowMain' }, [
            make('span', { class: 'rowTitle', text: String(card.tool || '—') + ' · ' + String(card.riskLabel || '') }),
            make('span', { class: 'rowDesc', text: String(card.argsSummary || '') + '（' + String(card.reason || '') + '）' }),
          ]),
          make('span', { class: 'rowActions' }, [
            make('button', { class: 'btn', type: 'button', text: '批准', onclick: () => void answerAssistantApproval(card.id, 'approved') }),
            make('button', { class: 'btn ghost', type: 'button', text: '拒绝', onclick: () => void answerAssistantApproval(card.id, 'denied') }),
          ]),
        ]),
      );

  const pingId = 'assistant-ping-text';
  const channelCards = [
    cardWith(
      '通道',
      '回环通道只在本机（不出网）。真 IM 通道的凭证只从环境变量读、不落盘：配齐才出现在这里，缺什么见下面的「未启用」。',
      [make('div', { class: 'rowList' }, channelRows)],
    ),
  ];
  if (pendingRows.length > 0) {
    channelCards.push(
      cardWith(
        '未启用',
        '这些通道已经认到了配置，但还差东西——按说明补环境变量后重启独立模式即可生效。',
        [make('div', { class: 'rowList' }, pendingRows)],
      ),
    );
  }
  mount(host, [
    ...channelCards,
    cardWith('会话映射', '外部会话 → 内部会话 id；重启也从 assistant-sessions.json 接着用。', [
      make('div', { class: 'rowList' }, sessionRows),
    ]),
    cardWith('出站队列', '最近 12 条（队列只留 200 条，重启清空）。', [
      make('div', { class: 'rowList' }, outboundRows),
      make('div', { class: 'testRow' }, [
        make('button', { class: 'btn ghost', type: 'button', text: '刷新', onclick: () => void loadOverview() }),
        make('span', { class: 'status', text: '游标 next = ' + String(outbox.next || 0) }),
      ]),
    ]),
    cardWith('待确认', '点批准/拒绝与在手机上点按钮等价，哪边先回应哪边生效。', [
      make('div', { class: 'rowList' }, approvalRows),
    ]),
    cardWith('发一条测试消息', '走的是与真 IM 完全同一条链路：解析会话 → 排队 → 执行核 → 出站队列。', [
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
`;
}
