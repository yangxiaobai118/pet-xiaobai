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
/** 通道类型的中文名（卡片与「新增」下拉共用一份，免得两处叫法走偏）。 */
function assistantTypeLabel(type) {
  if (type === 'feishu') return '飞书';
  if (type === 'telegram') return 'Telegram 机器人';
  return '通用 webhook';
}

/** 这一行第一个该填的密钥框（新增后把光标放上去）。 */
function assistantFirstKeyField(type) {
  if (type === 'telegram') return 'botToken';
  if (type === 'webhook') return 'inboundSecret';
  return 'verificationToken';
}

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

  /**
   * 测试消息默认的会话 id：回环用固定值，真 IM 用它白名单里的第一个 id
   * （Telegram 私聊里 chat id 就等于 user id，所以发送者 id 也能用）。
   */
  function assistantPingConversationDefault(channelId) {
    if (channelId === 'loopback') return 'panel-test';
    const rows = Array.isArray(assistantChannelView.draft) ? assistantChannelView.draft : [];
    const row = rows.find((one) => one && one.id === channelId);
    if (!row) return '';
    const chats = assistantListOf(row.allowedChats);
    if (chats.length > 0) return chats[0];
    const senders = assistantListOf(row.allowedSenders);
    if (senders.length > 0) return senders[0];
    return '';
  }

  /** 会话 id 的说明：不同通道这一栏填什么完全不一样，别让人猜。 */
  function assistantPingConversationHint(channelId) {
    if (channelId === 'loopback') return '回环通道只在本机：随便填，回复只出现在下面的「出站队列」里。';
    if (channelId === 'telegram') return 'Telegram 的 chat id（私聊里就是你的 user id）：回复会用 bot 发到这个会话。';
    if (channelId === 'feishu') return '飞书的 chat id（oc_ 开头）：回复会发到这个群/会话。';
    return '通用 webhook 的会话 id：会原样放进出站请求的 conversationId。';
  }

/** 发一条测试消息：与真 IM 入站同一条链路（解析会话 → 排队 → 执行核 → 出站）。 */
async function sendAssistantPing() {
  const input = byId('assistant-ping-text');
  const status = byId('assistant-ping-status');
  const channelSelect = byId('assistant-ping-channel');
  const convInput = byId('assistant-ping-conversation');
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
    const result = await callApi('POST', '/assistant/inbound', {
      text: text,
      conversationId: conversationId,
      senderId: 'settings-panel',
      channelId: channelId,
    });
    if (result && result.ok === true) {
      setStatus(
        status,
        '已入队（会话 ' + String(result.sessionId || '—') + '）：回帖会用「' + channelId + '」发到「' + conversationId + '」，出站记录见下面。',
        'ok',
      );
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

/** 通道配置草稿：密钥输入框永远从空开始（服务端只回 has*，值不回显）。 */
const assistantChannelView = {
  draft: null,
  /** 服务端文件里现有的通道 id（删除这些条目要立刻写回文件，而不是只改草稿）。 */
  savedIds: null,
  signature: null,
  dirty: false,
  issues: {},
  /** 「测试连接」的每行结果与进行态（按下标存，重画不丢）。 */
  probes: {},
  probing: {},
  /** 测试消息用哪条通道（默认回环）。 */
  pingChannel: 'loopback',
  /** 展开着表单的那几条（按 id 记）：列表默认只留一行摘要，点「编辑」才铺开。 */
  open: {},
  saving: false,
  overwrite: false,
  note: '',
  noteBad: false,
};

/** 逗号分隔 → 数组（去空白、丢空项、去重）。 */
function assistantListOf(text) {
  const out = [];
  for (const part of String(text || '').split(',')) {
    const item = part.trim();
    if (item !== '' && out.indexOf(item) < 0) out.push(item);
  }
  return out;
}

/** 某个字段被哪个环境变量覆盖（用于把输入框标只读）。 */
function assistantChannelEnvName(type, field) {
  const names = {
    feishu: {
      verificationToken: 'DSH_PET_FEISHU_VERIFICATION_TOKEN',
      botWebhook: 'DSH_PET_FEISHU_BOT_WEBHOOK',
      encryptKey: 'DSH_PET_FEISHU_ENCRYPT_KEY',
      signSecret: 'DSH_PET_FEISHU_SIGN_SECRET', // secret-scan: ignore —— 这是环境变量名，不是密钥值
      allowedSenders: 'DSH_PET_FEISHU_ALLOWED_SENDERS',
      allowedChats: 'DSH_PET_FEISHU_ALLOWED_CHATS',
    },
    telegram: {
      botToken: 'DSH_PET_TELEGRAM_BOT_TOKEN', // secret-scan: ignore —— 这是环境变量名，不是密钥值
      allowedSenders: 'DSH_PET_TELEGRAM_ALLOWED_SENDERS',
      allowedChats: 'DSH_PET_TELEGRAM_ALLOWED_CHATS',
    },
    webhook: {
      inboundSecret: 'DSH_PET_WEBHOOK_INBOUND_SECRET', // secret-scan: ignore —— 这是环境变量名，不是密钥值
      outboundUrl: 'DSH_PET_WEBHOOK_OUTBOUND_URL',
      allowedSenders: 'DSH_PET_WEBHOOK_ALLOWED_SENDERS',
    },
  };
  const block = names[type];
  return block && block[field] ? block[field] : '';
}

/** 服务端脱敏视图 → 可编辑草稿。 */
function assistantChannelDraft(config) {
  const list = config && Array.isArray(config.channels) ? config.channels : [];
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
    inboundSecret: '',
    hasVerificationToken: one.hasVerificationToken === true,
    hasBotWebhook: one.hasBotWebhook === true,
    hasEncryptKey: one.hasEncryptKey === true,
    hasSignSecret: one.hasSignSecret === true,
    hasInboundSecret: one.hasInboundSecret === true,
    botToken: '',
    hasBotToken: one.hasBotToken === true,
  }));
}

/** 全部草稿 → 提交体。密钥留空不提交（服务端沿用同名条目里的旧值）。 */
function assistantChannelBody() {
  const rows = Array.isArray(assistantChannelView.draft) ? assistantChannelView.draft : [];
  return {
    channels: rows.map((row) => {
      const base = {
        id: row.id,
        type: row.type,
        enabled: row.enabled !== false,
        allowedSenders: assistantListOf(row.allowedSenders),
      };
      if (row.type === 'telegram') {
        const token = String(row.botToken || '').trim();
        return Object.assign(
          base,
          { allowedChats: assistantListOf(row.allowedChats) },
          token === '' ? {} : { botToken: token },
        );
      }
      if (row.type === 'webhook') {
        const secret = String(row.inboundSecret || '').trim();
        const url = String(row.outboundUrl || '').trim();
        return Object.assign(
          base,
          secret === '' ? {} : { inboundSecret: secret },
          url === '' ? {} : { outboundUrl: url },
        );
      }
      const token = String(row.verificationToken || '').trim();
      const bot = String(row.botWebhook || '').trim();
      const encrypt = String(row.encryptKey || '').trim();
      const sign = String(row.signSecret || '').trim();
      return Object.assign(
        base,
        { allowedChats: assistantListOf(row.allowedChats) },
        token === '' ? {} : { verificationToken: token },
        bot === '' ? {} : { botWebhook: bot },
        encrypt === '' ? {} : { encryptKey: encrypt },
        sign === '' ? {} : { signSecret: sign },
      );
    }),
  };
}

/** 改一行草稿（不重画：每次按键重画会把焦点顶掉）。 */
function setAssistantChannelRow(index, key, value) {
  if (!Array.isArray(assistantChannelView.draft)) return;
  const row = assistantChannelView.draft[index];
  if (!row) return;
  row[key] = value;
  assistantChannelView.dirty = true;
  delete assistantChannelView.issues[index];
}

/** 折叠时那一行要说清的事：存没存过、启用没有、到底生效了没有。 */
function assistantChannelState(row, saved, live, pending) {
  if (!saved) return '未保存：填完点「保存并生效」';
  if (row.enabled === false) return '已保存 · 已停用（不注册，也不报缺配置）';
  if (live) return '已保存 · 已生效（正在收消息）';
  if (pending) return '已保存 · 还没生效：缺什么见下面';
  return '已保存 · 启用中';
}

/** 把「刚才被拒的那个 id」填进对应白名单（只改草稿，仍要点「保存并生效」）。 */
function adoptAssistantChannelReject(index, kind, id) {
  const row = Array.isArray(assistantChannelView.draft) ? assistantChannelView.draft[index] : null;
  if (!row) return;
  const field = kind === 'sender' ? 'allowedSenders' : 'allowedChats';
  const list = assistantListOf(row[field]);
  if (list.indexOf(id) < 0) list.push(id);
  row[field] = list.join(', ');
  assistantChannelView.dirty = true;
  assistantChannelView.open[row.id] = true;
  assistantChannelView.noteBad = false;
  assistantChannelView.note =
    '已把 ' + id + ' 填进「' + (kind === 'sender' ? '允许的发送者' : '允许的会话') + '」：点「保存并生效」后就收它的消息。';
  renderAssistant();
}

/** 展开/收起一条通道的表单（三条全铺开太长，也找不到重点）。 */
function toggleAssistantChannel(id) {
  assistantChannelView.open[id] = assistantChannelView.open[id] !== true;
  renderAssistant();
}

/** 加一条通道（每种类型只能一条，id 就用类型名）。 */
function addAssistantChannel(type) {
  if (!Array.isArray(assistantChannelView.draft)) assistantChannelView.draft = [];
  assistantChannelView.draft.push({
    id: type,
    type: type,
    enabled: true,
    allowedSenders: '',
    allowedChats: '',
    outboundUrl: '',
    verificationToken: '',
    botWebhook: '',
    encryptKey: '',
    signSecret: '',
    inboundSecret: '',
    botToken: '',
    hasBotToken: false,
    hasVerificationToken: false,
    hasBotWebhook: false,
    hasEncryptKey: false,
    hasSignSecret: false,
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
    if (typeof first.scrollIntoView === 'function') first.scrollIntoView({ block: 'center' });
    if (typeof first.focus === 'function') first.focus();
  }
}

/**
 * 删一条通道。
 *
 * 草稿里新加的那条直接移除即可；**文件里已有的那条要立刻写回并重新装配**——只从草稿里划掉、
 * 等用户再点保存，看起来就像「删了没删掉」。保存失败时保留「已移除」的草稿并把原因写出来。
 */
async function removeAssistantChannel(index) {
  if (!Array.isArray(assistantChannelView.draft)) return;
  const row = assistantChannelView.draft[index];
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
  assistantChannelView.draft.splice(index, 1);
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
      assistantChannelView.draft.splice(index, 0, row);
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
async function testAssistantChannel(index) {
  const rows = assistantChannelView.draft;
  if (!Array.isArray(rows) || !rows[index] || assistantChannelView.probing[index] === true) return;
  const body = assistantChannelBody().channels[index];
  assistantChannelView.probing[index] = true;
  assistantChannelView.probes[index] = { state: 'pending', text: '正在发送测试消息…' };
  renderAssistant();
  try {
    const result = await callApi('POST', '/assistant/channels/test', { channel: body });
    if (result && result.ok === true) {
      assistantChannelView.probes[index] = {
        state: 'ok',
        text: String(result.message || '已送达') + ' · ' + String(Number(result.durationMs) || 0) + 'ms',
      };
    } else {
      assistantChannelView.probes[index] = { state: 'bad', text: String((result && result.message) || '发送失败') };
    }
  } catch (error) {
    const message = error && error.message ? String(error.message) : String(error);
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
async function saveAssistantChannels(overwrite, successNote) {
  if (assistantChannelView.saving) return;
  assistantChannelView.saving = true;
  assistantChannelView.note = '';
  assistantChannelView.noteBad = false;
  assistantChannelView.issues = {};
  renderAssistant();
  try {
    const body = assistantChannelBody();
    const payload = overwrite === true ? Object.assign({}, body, { overwrite: true }) : body;
    const result = await callApi('PUT', '/assistant/channels', payload);
    if (result && result.ok === false) {
      const issues = {};
      if (Array.isArray(result.issues)) {
        for (const issue of result.issues) {
          if (issue && typeof issue.index === 'number') issues[issue.index] = String(issue.message || '');
        }
      }
      assistantChannelView.issues = issues;
      assistantChannelView.overwrite = result.needOverwrite === true;
      assistantChannelView.note = String(result.message || '保存失败。');
      assistantChannelView.noteBad = true;
      // 被拒的那几条展开：红字就在那一行下面，不展开等于没提示。
      for (const key of Object.keys(issues)) {
        const row = Array.isArray(assistantChannelView.draft) ? assistantChannelView.draft[Number(key)] : null;
        if (row) assistantChannelView.open[row.id] = true;
      }
      return;
    }
    if (result && Array.isArray(result.channels)) {
      overview = Object.assign({}, overview || {}, { channels: result });
      assistantChannelView.dirty = false;
      assistantChannelView.overwrite = false;
      const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false });
      // 存进去了不等于生效了：没配齐的通道会留在 pending，回执必须说出来，否则用户以为已经能用了。
      const pendingAfter = Array.isArray(result.pending) ? result.pending : [];
      assistantChannelView.note = successNote || (pendingAfter.length === 0
        ? '已保存并生效（' + stamp + '）'
        : '已保存（' + stamp + '），但 ' +
          pendingAfter.map((one) => String(one.label || one.id)).join('、') +
          ' 还没生效：原因见上面「未启用」卡（最常见是白名单没填）。');
      assistantChannelView.noteBad = false;
      const savedChannels = result.config && Array.isArray(result.config.channels) ? result.config.channels : [];
      assistantChannelView.savedIds = new Set(savedChannels.map((one) => String(one.id || '')));
      // 保存完把表单收起来：列表回到一行摘要，一眼看到「现在是什么状态」。
      assistantChannelView.open = {};
    }
  } catch (error) {
    assistantChannelView.note = error && error.message ? error.message : String(error);
    assistantChannelView.noteBad = true;
  } finally {
    assistantChannelView.saving = false;
    renderAssistant();
  }
}

/** 重读密钥文件并按「环境变量 + 文件」重新装配（手改了文件时用）。 */
async function reloadAssistantChannels() {
  assistantChannelView.note = '';
  assistantChannelView.noteBad = false;
  renderAssistant();
  try {
    const result = await callApi('POST', '/assistant/channels/reload');
    if (result && Array.isArray(result.channels)) {
      overview = Object.assign({}, overview || {}, { channels: result });
      assistantChannelView.dirty = false;
      assistantChannelView.note = '已按文件重新装配通道。';
      assistantChannelView.noteBad = false;
    }
  } catch (error) {
    assistantChannelView.note = error && error.message ? error.message : String(error);
    assistantChannelView.noteBad = true;
  }
  renderAssistant();
}

/** 一个通道字段（标签 + 控件 + 覆盖/已保存提示）。 */
function assistantChannelField(row, index, overridden, field, label, options) {
  const id = 'assistant-ch-' + row.type + '-' + field;
  const flags = options || {};
  const isOverridden = overridden.indexOf(field) >= 0;
  const input = make('input', {
    id: id,
    type: flags.password ? 'password' : 'text',
    value: String(row[field] === undefined || row[field] === null ? '' : row[field]),
    placeholder: flags.placeholder ? flags.placeholder : '',
    disabled: isOverridden,
    oninput: (event) => setAssistantChannelRow(index, field, event.target.value),
  });
  // 密钥类字段给一个眼睛：只切换「正在输入」的值，服务端保存的值仍然不回显。
  const control = flags.password
    ? keyField(input, make('button', { class: 'keyEye', type: 'button', 'aria-label': '显示密码', 'aria-pressed': 'false' }))
    : input;
  const hints = [];
  if (isOverridden) {
    hints.push('被环境变量 ' + assistantChannelEnvName(row.type, field) + ' 覆盖（这里只读）');
  } else if (flags.saved === true) {
    hints.push('已保存（留空保持）');
  } else if (flags.hint) {
    hints.push(flags.hint);
  }
  return make('div', { class: 'field' }, [
    make('label', { for: id, text: label }),
    control,
    hints.length > 0 ? make('p', { class: 'fieldHint', text: hints.join(' ') }) : null,
  ]);
}

/** 「通道配置」卡：在面板里填凭证与白名单，保存即写受控文件并重新装配。 */
function assistantChannelConfigCard(config, liveChannels, pendingChannels) {
  const rows = Array.isArray(assistantChannelView.draft) ? assistantChannelView.draft : [];
  const liveList = Array.isArray(liveChannels) ? liveChannels : [];
  const liveIds = new Set(liveList.map((one) => String(one.id || '')));
  const liveById = new Map(liveList.map((one) => [String(one.id || ''), one]));
  const types = ['feishu', 'telegram', 'webhook'].filter((type) => !rows.some((row) => row.type === type));
  const overriddenOf = (type) => {
    const block = config && config.overridden ? config.overridden[type] : null;
    return Array.isArray(block) ? block : [];
  };
  const head = [];
  if (config && config.problem) {
    head.push(make('p', {
      class: 'fieldHint',
      'data-error': 'true',
      text: '现有 assistant-channels.json 未生效：' + String(config.problem) + '。保存会整份覆盖它，需要再点一次「确认覆盖并保存」。',
    }));
  }
  if (config === null) {
    head.push(make('p', { class: 'empty', text: '正在读通道配置…' }));
  }

  const pendingNow = Array.isArray(pendingChannels) ? pendingChannels : [];
  const body = rows.length === 0
    ? [make('p', { class: 'empty', text: '还没有配置真 IM 通道。选一种类型加一条，填完保存即生效。' })]
    : rows.map((row, index) => {
        const overridden = overriddenOf(row.type);
        const issue = assistantChannelView.issues[index];
        const pendingOne = pendingNow.find((one) => one && String(one.id) === row.id);
        const savedId = assistantChannelView.savedIds !== null && assistantChannelView.savedIds.has(row.id);
        const expanded = assistantChannelView.open[row.id] === true;
        const probe = assistantChannelView.probes[index];
        const liveOne = liveById.get(row.id);
        const liveStatus = liveOne && liveOne.status && typeof liveOne.status === 'object' ? liveOne.status : {};
        const rejectKind =
          liveStatus.lastRejectKind === 'sender' ? 'sender' : liveStatus.lastRejectKind === 'chat' ? 'chat' : '';
        const rejectId = rejectKind === '' ? '' : String(liveStatus.lastRejectId || '');
        const fields = [];
        if (expanded) {
          const enabledId = 'assistant-ch-enabled-' + row.type;
          const enabled = make('input', { type: 'checkbox', id: enabledId, checked: row.enabled !== false });
          enabled.addEventListener('change', () => {
            setAssistantChannelRow(index, 'enabled', enabled.checked);
          });
          fields.push(make('label', { class: 'rowCheck', for: enabledId }, [
            enabled,
            make('span', { class: 'rowCheckTitle', text: '启用这条通道（停用后不注册，也不报缺配置）' }),
          ]));
          if (row.type === 'telegram') {
            fields.push(assistantChannelField(row, index, overridden, 'botToken', 'Bot Token（@BotFather 给的那串）', {
              password: true,
              saved: row.hasBotToken,
              placeholder: row.hasBotToken ? '' : '123456789:AAE...（只填这一项就能收消息）',
            }));
          } else if (row.type === 'webhook') {
            fields.push(assistantChannelField(row, index, overridden, 'inboundSecret', '入站共享密钥（Authorization: Bearer）', {
              password: true,
              saved: row.hasInboundSecret,
              placeholder: row.hasInboundSecret ? '' : '填一个随机串',
            }));
            fields.push(assistantChannelField(row, index, overridden, 'outboundUrl', '出站地址（POST 一个 JSON）', {
              placeholder: 'https://example.test/assistant',
            }));
          } else {
            fields.push(assistantChannelField(row, index, overridden, 'verificationToken', '事件订阅 Verification Token', {
              password: true,
              saved: row.hasVerificationToken,
              placeholder: row.hasVerificationToken ? '' : '飞书后台给的那串',
            }));
            fields.push(assistantChannelField(row, index, overridden, 'botWebhook', '自定义机器人 webhook', {
              password: true,
              saved: row.hasBotWebhook,
              placeholder: row.hasBotWebhook ? '' : 'https://open.feishu.cn/open-apis/bot/v2/hook/...',
            }));
            fields.push(assistantChannelField(row, index, overridden, 'encryptKey', 'Encrypt Key（可选）', {
              password: true,
              saved: row.hasEncryptKey,
              placeholder: '配了事件加密才填',
            }));
            fields.push(assistantChannelField(row, index, overridden, 'signSecret', '机器人签名密钥（可选）', {
              password: true,
              saved: row.hasSignSecret,
              placeholder: '开了签名校验才填',
            }));
          }
          const sendersPlaceholder = row.type === 'feishu'
            ? 'ou_xxx, ou_yyy'
            : row.type === 'telegram' ? '你的数字 user id，如 123456789' : 'alice, bob';
          fields.push(assistantChannelField(row, index, overridden, 'allowedSenders', '允许的发送者（逗号分隔）', {
            placeholder: sendersPlaceholder,
            hint: row.type === 'telegram'
              ? '这里填你自己的 user id（一串正数，找 @userinfobot 要）——不是群 id、也不是下面的会话 id；空 = 谁都不理。'
              : '空 = 谁都不理（没配 ALLOW_ALL 时默认拒绝）。',
          }));
          if (row.type === 'feishu') {
            fields.push(assistantChannelField(row, index, overridden, 'allowedChats', '允许的会话（逗号分隔，可选）', {
              placeholder: 'oc_xxx',
              hint: '空 = 不限制会话，仍受发送者白名单约束。',
            }));
          }
          if (row.type === 'telegram') {
            fields.push(assistantChannelField(row, index, overridden, 'allowedChats', '允许的群（逗号分隔，可选）', {
              placeholder: '群 id，如 -1006040458135',
              hint: '这里填群（会话）的 chat id：群一般是 -100 开头的负数；留空 = 所有群都允许；【私聊不受这一条限制】，只要发送者在白名单里就能私聊。群里要 @它（点自动补全的蓝色 @）或回复它的消息；把它设成群管理员则能收到全部消息。改过 BotFather 的隐私模式后，必须把 bot 移出群再加回来才生效。',
            }));
          }
          if (issue) fields.push(make('p', { class: 'fieldHint', 'data-error': 'true', text: issue }));
        }
        // 没生效的原因与「测试连接」的结果折叠着也要看得见：否则点完感觉什么都没发生。
        if (pendingOne && row.enabled !== false) {
          fields.push(make('p', {
            class: 'fieldHint',
            'data-error': 'true',
            text: '没生效：' + String(pendingOne.reason || '（原因未给出）'),
          }));
        }
        if (probe) {
          fields.push(make('p', {
            class: 'fieldHint',
            ...(probe.state === 'ok' ? { 'data-ok': 'true' } : {}),
            ...(probe.state === 'bad' ? { 'data-error': 'true' } : {}),
            text: (probe.state === 'ok' ? '✓ ' : probe.state === 'bad' ? '✗ ' : '… ') + String(probe.text),
          }));
        }
        // 最近一条消息的两个 id：用户常把 chat id 填进「发送者」，摆出来就不用猜了。
        const peerSender = String(liveStatus.lastSenderId || '');
        const peerChat = String(liveStatus.lastChatId || '');
        if (peerSender !== '' || peerChat !== '') {
          const peerType = String(liveStatus.lastChatType || '');
          const peerText = String(liveStatus.lastText || '');
          fields.push(make('p', {
            class: 'fieldHint',
            text:
              '最近一条消息：发送者 ' +
              (peerSender || '—') +
              ' · 会话 ' +
              (peerChat || '—') +
              (peerType === '' ? '' : '（' + peerType + '）') +
              (peerText === '' ? '' : '「' + peerText + '」') +
              '。发送者那栏填发送者，会话那栏填会话。',
          }));
        }
        // 真收到过被拒的消息：把那个 id 摆出来，一键填进白名单（用户反馈：填了 id 还提示不在白名单）。
        if (rejectKind !== '' && rejectId !== '') {
          const rejectField = rejectKind === 'sender' ? '允许的发送者' : '允许的会话';
          fields.push(make('div', { class: 'fieldHint', 'data-error': 'true' }, [
            make('span', {
              text:
                '刚才有条消息被拒：' +
                (rejectKind === 'sender' ? '发送者' : '会话') +
                ' ' +
                rejectId +
                ' 不在白名单（这条消息的发送者 ' +
                (peerSender || '—') +
                ' · 会话 ' +
                (peerChat || '—') +
                '；' +
                rejectField +
                ' 现在是 ' +
                (assistantListOf(row[rejectKind === 'sender' ? 'allowedSenders' : 'allowedChats']).join('、') || '空') +
                '）。',
            }),
            make('button', {
              class: 'btn ghost',
              type: 'button',
              text: '把 ' + rejectId + ' 加进「' + rejectField + '」',
              onclick: () => adoptAssistantChannelReject(index, rejectKind, rejectId),
            }),
          ]));
        }
        const stateLine = assistantChannelState(row, savedId, liveIds.has(row.id), pendingOne !== undefined) +
          (overridden.length > 0 ? ' · 有 ' + String(overridden.length) + ' 个字段被环境变量覆盖（只读）' : '');
        return make('div', { class: 'rowItem tall' }, [
          make('span', { class: 'rowIcon', text: '⇄' }),
          make('div', { class: 'rowMain' }, [
            make('span', { class: 'rowTitle', text: assistantTypeLabel(row.type) + '（' + row.id + '）' }),
            make('span', { class: 'rowDesc', text: stateLine }),
          ].concat(fields)),
          make('span', { class: 'rowActions' }, [
            make('button', {
              class: 'btn ghost',
              type: 'button',
              text: expanded ? '收起' : '编辑',
              onclick: () => toggleAssistantChannel(row.id),
            }),
            make('button', {
              class: 'btn ghost',
              type: 'button',
              text: assistantChannelView.probing[index] === true ? '测试中…' : '测试连接',
              disabled: assistantChannelView.probing[index] === true,
              onclick: () => void testAssistantChannel(index),
            }),
            make('button', { class: 'btn ghost', type: 'button', text: '删除', onclick: () => void removeAssistantChannel(index) }),
          ]),
        ]);
      });

  // 加一条：放在列表下面一行（不给列表垫高），实心按钮——灰字点起来像没反应。没得加就整行不出现。
  const addRow = [];
  if (types.length > 0) {
    const select = make('select', { id: 'assistant-channel-new' });
    for (const type of types) {
      select.append(make('option', { value: type, text: assistantTypeLabel(type) }));
    }
    addRow.push(
      make('span', { class: 'fieldHint', text: '新增通道：' }),
      select,
      make('button', {
        class: 'btn',
        type: 'button',
        text: '添加通道',
        onclick: () => addAssistantChannel(select.value),
      }),
      make('span', { class: 'fieldHint', text: '加完填密钥，再点「保存并生效」。' }),
    );
  }

  const actions = [
    make('button', {
      class: 'btn primary',
      type: 'button',
      text: assistantChannelView.saving ? '正在保存…' : '保存并生效',
      disabled: assistantChannelView.saving || config === null,
      onclick: () => void saveAssistantChannels(false),
    }),
    make('button', {
      class: 'btn ghost',
      type: 'button',
      text: '重读文件并重建',
      disabled: assistantChannelView.saving,
      onclick: () => void reloadAssistantChannels(),
    }),
    assistantChannelView.overwrite
      ? make('button', {
          class: 'btn',
          type: 'button',
          text: '确认覆盖并保存',
          disabled: assistantChannelView.saving,
          onclick: () => void saveAssistantChannels(true),
        })
      : null,
    assistantChannelView.dirty
      ? make('span', { class: 'fieldHint', 'data-error': 'true', text: '有未保存的改动' })
      : null,
    make('span', {
      class: 'status',
      'data-error': assistantChannelView.noteBad ? 'true' : 'false',
      text: assistantChannelView.note,
    }),
  ];

  // 保存前先给「现在生效的是什么」：用户改完表单最想知道的就是这一条。
  const live = Array.isArray(liveChannels) ? liveChannels : [];
  const liveLine = make('p', {
    class: 'fieldHint',
    id: 'assistant-live',
    text: (live.length === 0
      ? '当前还没有真 IM 通道生效（回环通道只在本机）'
      : '当前已生效：' + live.map((one) => String(one.id || '')).join('、')) +
      (pendingNow.length > 0
        ? ' · 未生效：' + pendingNow.map((one) => String(one.label || one.id)).join('、') + '（原因见上面「未启用」卡）'
        : ''),
  });
  return cardWith(
    '通道配置',
    '凭证与白名单存到 <数据根>/assistant-channels.json（0600 / 仅当前用户）。环境变量优先：被覆盖的字段在下面是只读的；密钥只回「有没有」，值不回显。每条通道平时只占一行摘要，点「编辑」才铺开表单。',
    // 保存动作与通道摘要都放最上面：加完/保存完就能看到那条通道现在是什么状态。
    [].concat(
      head,
      [liveLine],
      [make('div', { class: 'testRow' }, actions)],
      [make('div', { class: 'rowList' }, body)],
      addRow.length > 0 ? [make('div', { class: 'testRow' }, addRow)] : [],
    ),
  );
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
  const channelConfig = overview.channels && overview.channels.config ? overview.channels.config : null;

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
      const savedChannels = Array.isArray(channelConfig.channels) ? channelConfig.channels : [];
      assistantChannelView.savedIds = new Set(savedChannels.map((one) => String(one.id || '')));
    }
  }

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
          // 最近错误要整句看得完（会带「加进允许的发送者 / 留空不限制」这类该怎么改的话）。
          status.lastError ? 'wrapRow' : '',
        );
      });

  // 没起起来的通道：凭证缺项一律说清（面板不猜、不假装可用）。
  // 未启用：原因必须整段看得完（wrapRow 不省略号），否则用户只看到「缺 DSH_PET_TE…」这种半截话。
  const pendingRows = pendingChannels.length === 0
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
  const pingConvId = 'assistant-ping-conversation';
  // 测试消息能选通道：列的是已生效的那几条（回环始终在），选中的那条记在视图里，重画不丢。
  const pingChannels = channels.map((one) => ({
    id: String(one.id || ''),
    label: String(one.label || one.id || ''),
  })).filter((one) => one.id !== '');
  const pingChannel = pingChannels.some((one) => one.id === assistantChannelView.pingChannel)
    ? assistantChannelView.pingChannel
    : 'loopback';
  const pingChannelSelect = make('select', { id: 'assistant-ping-channel' });
  for (const one of pingChannels) {
    // 只写标签：label 里已经带类型说明，再拼 id 会出现「回环通道（本机自测）（loopback）」这种双层括号。
    pingChannelSelect.append(make('option', { value: one.id, text: one.label }));
  }
  pingChannelSelect.value = pingChannel;
  // 换通道时只改这两个元素：重画整卡会把已写的正文也冲掉。
  pingChannelSelect.addEventListener('change', () => {
    assistantChannelView.pingChannel = String(pingChannelSelect.value || 'loopback');
    const conv = byId(pingConvId);
    if (conv) conv.value = assistantPingConversationDefault(pingChannelSelect.value);
    const hint = byId(pingConvId + '-hint');
    if (hint) hint.textContent = assistantPingConversationHint(pingChannelSelect.value);
  });
  const channelCards = [
    cardWith(
      '通道',
      '回环通道只在本机（不出网）。真 IM 通道的凭证来自环境变量或下面的「通道配置」文件（环境变量优先）：配齐才出现在这里，缺什么见「未启用」。',
      [make('div', { class: 'rowList' }, channelRows)],
    ),
  ];
  if (pendingRows.length > 0) {
    channelCards.push(
      cardWith(
        '未启用',
        '这些通道还没配齐（缺凭证或白名单）——在下面的「通道配置」里补齐（或补环境变量）后点保存即可生效。',
        [make('div', { class: 'rowList' }, pendingRows)],
      ),
    );
  }
  channelCards.push(assistantChannelConfigCard(channelConfig, channels, pendingChannels));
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
    cardWith(
      '发一条测试消息',
      '走的是与真 IM 完全同一条链路：解析会话 → 排队 → 执行核 → 出站队列。选哪条通道，回帖就用那条通道发出去。',
      [
        make('div', { class: 'field' }, [
          make('span', { class: 'fieldLabel', text: '用哪条通道' }),
          pingChannelSelect,
          make('p', {
            class: 'fieldHint',
            text: pingChannels.length <= 1
              ? '现在只有回环通道（本机）；真 IM 通道配好并生效后会出现在这里。'
              : '列的是已生效的通道；没生效的先在上面「通道配置」里配齐。',
          }),
        ]),
        make('div', { class: 'field' }, [
          make('label', { for: pingConvId, text: '会话 id（回复发到这里）' }),
          make('input', { id: pingConvId, type: 'text', value: assistantPingConversationDefault(pingChannel), maxlength: 200 }),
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
      ],
    ),
  ]);
}
`;
}
