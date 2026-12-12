/**
 * 「仪表盘」与「集成」两个只读分区：把本机现成的 HTTP 出口拼成一张状态页。
 *
 * 数据全部取自宿主已有端点（模型设置 / 语音目录 / 识别目录 / 记忆目录 / 余额目录 / 助理通道 /
 * 待办 / 笔记 / 轮询快照），进页面并发拉一次存进 `overview`，两个分区共读；切回这两个分区时刷新。
 * 不写任何东西，也不编数字：每个值都能在别的分区或接口里找到出处，没有的就不显示。
 * @module pet-xiaobai/src/standalone/settings-page/script/overview
 */

/** 生成仪表盘与集成两个分区的片段。 */
export function overviewScript(): string {
  return `
/** 一次并发拉到的只读状态；null = 还没拉过。 */
let overview = null;
let overviewLoading = false;

/** 音色显示名：从已加载的目录里取「名 · 性别 · 风格」，取不到回原值。 */
function voiceLabelNow() {
  const id = state.globals && state.globals.voiceName ? String(state.globals.voiceName) : '';
  const hit = id && Array.isArray(state.voiceOptions) ? state.voiceOptions.find((one) => one.id === id) : null;
  if (!hit) return id;
  return hit.name + (hit.tag ? ' · ' + hit.tag : '');
}

/**
 * 识别实现的展示名：只在 DSH 里可用的那几个不算（与「桌宠」分区的下拉同一份清单）。
 * 返回空串 = 这个形态下没有可用实现。
 */
function speechLabelNow() {
  const id = state.globals && state.globals.speechProvider ? String(state.globals.speechProvider) : '';
  if (!id || HIDDEN_SPEECH_IDS.indexOf(id) >= 0) return '';
  return nameIn(overview && overview.hear && overview.hear.providers, id);
}

/** 在目录里按 id 找展示名；找不到原样回 id（不猜、不回空）。 */
function nameIn(list, id) {
  if (!Array.isArray(list) || !id) return '';
  const hit = list.find((item) => item && item.id === id);
  if (!hit) return id;
  // 各家目录的展示字段不统一：语音/识别/记忆用 name，服务商用 label。
  return hit.name || hit.label || id;
}

/** 状态胶囊三档：ok / warn / off。 */
function badge(kind, text) {
  return make('span', { class: 'badge ' + kind }, [make('span', { class: 'badgeDot' }), make('span', { text: text })]);
}

/** 一行集成状态：图标块 + 标题/说明 + 右侧胶囊。 */
function integrationRow(icon, title, desc, state) {
  return make('div', { class: 'rowItem' }, [
    make('span', { class: 'rowIcon', text: icon }),
    make('div', { class: 'rowMain' }, [
      make('span', { class: 'rowTitle', text: title }),
      make('span', { class: 'rowDesc', text: desc }),
    ]),
    state,
  ]);
}

/** 一张统计卡：小标签 + 主值 + 说明（说明缺省不占位）。 */
function statCard(label, value, hint) {
  return make('div', { class: 'card statCard' }, [
    make('p', { class: 'statLabel', text: label }),
    make('p', { class: 'statValue', text: value }),
    hint ? make('p', { class: 'statHint', text: hint }) : null,
  ]);
}

/** 把子节点整体换掉：先清空再追加（不用 replaceChildren，测试替身没有它）。 */
function mount(host, kids) {
  if (!host) return;
  host.textContent = '';
  host.append.apply(host, kids.filter((kid) => kid));
}

/** 当前这只宠物（与「桌宠」分区里选中的是同一只）。 */
function dashPet() {
  return currentPet() || (currentPets()[0] || null);
}

/** 当前宠物在哪儿显示（沿用桌宠卡片的同一套说法）。 */
function dashPetDisplay(pet) {
  return pet && pet.display ? displayLabel(pet.display) : '—';
}

/** 拉一次只读状态；失败只影响这两个分区，不挡住配置面板。 */
async function loadOverview() {
  if (overviewLoading) return;
  overviewLoading = true;
  const dash = byId('dash-cards');
  const integ = byId('integration-status');
  if (dash && !overview) dash.textContent = '正在读取本机状态…';
  if (integ && !overview) integ.textContent = '正在读取本机集成状态…';
  try {
    const [ai, voices, hear, memory, balance, channels, sessions, todos, notes, snapshot] = await Promise.all([
      aiRequest('GET').catch(() => null),
      callApi('GET', '/voice/voices').catch(() => null),
      callApi('GET', '/voice/hear-providers').catch(() => null),
      callApi('GET', '/memory/providers').catch(() => null),
      callApi('GET', '/balance/providers').catch(() => null),
      callApi('GET', '/assistant/channels').catch(() => null),
      callApi('GET', '/assistant/sessions').catch(() => null),
      callApi('GET', '/todos').catch(() => null),
      callApi('GET', '/notes').catch(() => null),
      callApi('GET', '/state').catch(() => null),
    ]);
    overview = { ai, voices, hear, memory, balance, channels, sessions, todos, notes, snapshot };
    renderDash();
    renderIntegrations();
  } catch (error) {
    const message = '读取本机状态失败：' + (error && error.message ? error.message : String(error));
    if (dash) dash.textContent = message;
    if (integ) integ.textContent = message;
  } finally {
    overviewLoading = false;
  }
}

/** 仪表盘：当前宠物 + 四个小卡（模型/语音/环境/节奏）。 */
function renderDash() {
  const host = byId('dash-cards');
  if (!host || !overview) return;
  const pet = dashPet();
  const globals = state.globals || {};
  const ai = overview.ai || {};
  const assetRoot = (pet && (pet.assetRoot || state.entry)) || 'main';

  // 主卡：谁在值班、在哪儿、最近说了什么。
  const avatar = make('img', { class: 'heroAvatar', alt: '' });
  void loadAvatar(avatar, assetRoot === 'main' ? '' : assetRoot);
  const sayData = pet && pet.id ? sayOf(pet.id) : null;
  const hero = make('div', { class: 'card heroCard' }, [
    make('div', { class: 'heroMain' }, [
      avatar,
      make('div', { class: 'heroText' }, [
        make('p', { class: 'heroTitle', text: pet ? String(pet.name || pet.id) : '还没有宠物' }),
        make('p', { class: 'heroSub', text: pet ? '显示位置：' + dashPetDisplay(pet) + ' · 画框 ' + String(pet.size || '—') + 'px' : '先在「桌宠」分区建一只' }),
      ]),
      make('div', { class: 'heroActions' }, [
        make('button', { class: 'btn', type: 'button', text: '去调整', onclick: () => selectTab('config') }),
      ]),
    ]),
    make('p', { class: 'heroSay', text: sayData ? '最近说：' + sayData : '最近还没有说过话' }),
  ]);

  // 模型：服务商 / 模型 / 密钥状态。
  const services = Array.isArray(ai.services) ? ai.services : [];
  const modelName = ai.model ? String(ai.model) : '（未选模型）';
  const serviceName = nameIn(services, ai.service) || '（未选服务商）';
  const modelCard = statCard(
    '对话模型',
    ai.model ? String(ai.model) : '未选模型',
    serviceName + (ai.hasKey ? ' · 密钥已保存' : ' · 还没有密钥'),
  );

  // 语音：合成音色 + 识别实现。
  const voiceName = voiceLabelNow() || '（未选音色）';
  const speechName = speechLabelNow();
  const voiceCard = statCard(
    '语音',
    voiceName,
    (globals.voiceEnabled ? '手动播报已开' : '播报已关') + ' · 识别：' + (speechName || '未启用'),
  );

  // 环境：城市 + 天气（来自快照里的 env 叶子；没查过就说没查过）。
  const env = overview.snapshot && overview.snapshot.sections && overview.snapshot.sections.env ? overview.snapshot.sections.env.data : null;
  const city = env && env.city ? String(env.city) : globals.environmentCity ? String(globals.environmentCity) : '未定位';
  const weather = env && env.weather && env.weather.summary ? String(env.weather.summary) + ' ' + String(env.weather.temperatureC) + '°C' : '还没查过天气';
  const envCard = statCard('环境', city, weather);

  // 节奏：碎碎念周期 / 余额周期（只读 main，来自成品配置）。
  const refresh = (state.config && state.config.main && state.config.main.eventsRefreshSec) || {};
  const whisperSec = Number(refresh.whisper) || 0;
  const balanceSec = Number(refresh.balance) || 0;
  const rhythmCard = statCard(
    '节奏',
    whisperSec ? '碎碎念 ' + String(Math.round(whisperSec / 60)) + ' 分钟' : '碎碎念未开启',
    balanceSec ? '余额每 ' + String(Math.round(balanceSec / 60)) + ' 分钟刷新' : '余额不自动刷新',
  );

  // 待办与笔记：直接数数组长度（不回显标题与正文）。
  const todoList = overview.todos && Array.isArray(overview.todos.todos) ? overview.todos.todos : [];
  const noteList = overview.notes && Array.isArray(overview.notes.notes) ? overview.notes.notes : [];
  const openTodos = todoList.filter((todo) => todo && todo.done !== true).length;
  const todoCard = statCard('待办', String(openTodos) + ' 条未完成', '共 ' + String(todoList.length) + ' 条 · 笔记 ' + String(noteList.length) + ' 篇');

  mount(host, [
    hero,
    make('div', { class: 'statGrid' }, [modelCard, voiceCard, envCard, rhythmCard, todoCard]),
  ]);
}

/** 快照里该宠物最近一句气泡正文；没有则空串。 */
function sayOf(petId) {
  const pets = overview && overview.snapshot && overview.snapshot.pets;
  const leaf = pets && pets[petId] && pets[petId].say;
  const data = leaf && leaf.data;
  return data && typeof data.text === 'string' ? data.text : '';
}

/** 集成：本机各条通道的「连没连上」，只读；能改的都在下面的模型设置表单里。 */
function renderIntegrations() {
  const host = byId('integration-status');
  if (!host || !overview) return;
  const ai = overview.ai || {};
  const globals = state.globals || {};
  const rows = [];

  // 模型：有密钥且选了模型才算连上。
  const services = Array.isArray(ai.services) ? ai.services : [];
  const modelReady = Boolean(ai.hasKey && ai.model);
  rows.push(
    integrationRow(
      '◈',
      '对话模型',
      (nameIn(services, ai.service) || '未选服务商') + ' · ' + (ai.model ? String(ai.model) : '未选模型'),
      modelReady ? badge('ok', '已配置') : badge('warn', '待配置'),
    ),
  );

  // 语音合成：选了音色就算可用，播报开关单独说。
  rows.push(
    integrationRow(
      '♪',
      '语音合成',
      voiceLabelNow() || '未选音色',
      globals.voiceEnabled ? badge('ok', '手动播报已开') : badge('off', '播报已关'),
    ),
  );

  // 语音识别：独立模式只有内置识别；配置里存的实现不在目录里就按「未选择」算。
  const speechName = speechLabelNow();
  rows.push(
    integrationRow(
      '◎',
      '语音识别',
      speechName || '未选择实现（独立模式只有内置识别）',
      speechName ? badge('ok', '已选择') : badge('off', '未启用'),
    ),
  );

  // 长期记忆：空 = 内置记忆。
  const memoryId = globals.memory && globals.memory.provider ? String(globals.memory.provider) : '';
  const memoryName = memoryId ? nameIn(overview.memory && overview.memory.providers, memoryId) : '内置记忆';
  rows.push(integrationRow('▤', '长期记忆', memoryName, badge('ok', '已就绪')));

  // 余额：跟随对话服务商，或单独指定的那家。
  const balanceId = globals.balanceProvider ? String(globals.balanceProvider) : '';
  const balanceName = balanceId ? nameIn(overview.balance && overview.balance.providers, balanceId) : '跟随当前对话服务商';
  rows.push(integrationRow('¥', '余额查询', balanceName, badge('ok', '可用')));

  // 助理通道：P0 只有回环通道；会话数来自会话映射。
  const channels = overview.channels && Array.isArray(overview.channels.channels) ? overview.channels.channels : [];
  const sessionCount = overview.sessions && Array.isArray(overview.sessions.sessions) ? overview.sessions.sessions.length : 0;
  if (channels.length === 0) {
    rows.push(integrationRow('⇄', '助理通道', '没有注册的通道', badge('off', '未启用')));
  } else {
    for (const channel of channels) {
      rows.push(
        integrationRow(
          '⇄',
          '助理通道',
          String(channel.label || channel.id) +
            ' · ' +
            (channel.approvals ? '审批卡片可回传' : '只播报') +
            ' · 已映射 ' +
            String(sessionCount) +
            ' 条会话',
          badge('ok', '已就绪'),
        ),
      );
    }
  }

  mount(host, [
    make('div', { class: 'card' }, [
      make('div', { class: 'cardHead' }, [make('h2', { class: 'cardTitle', text: '连接状态' })]),
      make('p', { class: 'cardHint', text: '本机各条通道现在能不能用；要改去各自的分区或下面的模型设置。' }),
      make('div', { class: 'rowList' }, rows),
    ]),
  ]);
}
`;
}
