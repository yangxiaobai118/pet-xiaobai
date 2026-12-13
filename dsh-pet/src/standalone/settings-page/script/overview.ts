/**
 * 控制面板的只读数据层：一次并发拉齐，四个分区（首页 / 助理 / 模型 / 记忆）共读同一份。
 *
 * 数据全部来自宿主已有端点，外加 P1 新增的 `GET /agent/stats`（计数）与 `GET /memory/overview`
 * （每宠物记忆概览）。分区切换时再刷一次；同一个 Promise 复用，连点不会打出一串重复请求。
 * 不写任何东西：这里的每个数字都能在别的分区或接口里找到出处，没有的就显示「未实现 / 未配置」。
 * @module pet-xiaobai/src/standalone/settings-page/script/overview
 */

/** 生成只读数据层与共用小部件。 */
export function overviewScript(): string {
  return `
/** 最近一次拉到的只读数据；null = 还没拉过。 */
let overview = null;
/** 在途的那次加载（并发点击复用同一个）。 */
let overviewLoading = null;

/** 在目录里按 id 找展示名；找不到原样回 id（不猜）。服务商目录用 label，其余用 name。 */
function nameIn(list, id) {
  if (!Array.isArray(list) || !id) return '';
  const hit = list.find((item) => item && item.id === id);
  if (!hit) return id;
  return hit.name || hit.label || id;
}

/** 状态胶囊三档：ok / warn / off。 */
function badge(kind, text) {
  return make('span', { class: 'badge ' + kind }, [make('span', { class: 'badgeDot' }), make('span', { text: text })]);
}

/** 一行「图标 + 标题/说明 + 右侧状态」；extraClass 用来放开长说明（wrapRow 不省略号）。 */
function rowItem(icon, title, desc, state, extraClass) {
  return make('div', { class: 'rowItem' + (extraClass ? ' ' + extraClass : '') }, [
    make('span', { class: 'rowIcon', text: icon }),
    make('div', { class: 'rowMain' }, [
      make('span', { class: 'rowTitle', text: title }),
      make('span', { class: 'rowDesc', text: desc }),
    ]),
    state,
  ]);
}

/** 一张统计卡：小标签 + 主值 + 说明。 */
function statCard(label, value, hint) {
  return make('div', { class: 'card statCard' }, [
    make('p', { class: 'statLabel', text: label }),
    make('p', { class: 'statValue', text: value }),
    hint ? make('p', { class: 'statHint', text: hint }) : null,
  ]);
}

/** 把子节点整体换掉（不用 replaceChildren：测试替身没有它）。 */
function mount(host, kids) {
  if (!host) return;
  host.textContent = '';
  host.append.apply(host, kids.filter((kid) => kid));
}

/** 一张带标题的卡，内部再挂子节点。 */
function cardWith(title, hint, kids) {
  return make('div', { class: 'card' }, [
    make('div', { class: 'cardHead' }, [make('h2', { class: 'cardTitle', text: title })]),
    hint ? make('p', { class: 'cardHint', text: hint }) : null,
  ].concat(kids || []));
}

/** 当前这只宠物（与「宠物」分区里选中的是同一只）。 */
function dashPet() {
  return currentPet() || (currentPets()[0] || null);
}

/** 相对时间：给「最近一条」这类字段用，比裸时间戳好读。 */
function sinceText(ts) {
  const value = Number(ts) || 0;
  if (value <= 0) return '—';
  const diff = Date.now() - value;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return String(Math.round(diff / 60_000)) + ' 分钟前';
  if (diff < 86_400_000) return String(Math.round(diff / 3_600_000)) + ' 小时前';
  return String(Math.round(diff / 86_400_000)) + ' 天前';
}

/** 音色显示名：从已加载的目录里取「名 · 性别 · 风格」，取不到回原值。 */
function voiceLabelNow() {
  const id = state.globals && state.globals.voiceName ? String(state.globals.voiceName) : '';
  const hit = id && Array.isArray(state.voiceOptions) ? state.voiceOptions.find((one) => one.id === id) : null;
  if (!hit) return id;
  return hit.name + (hit.tag ? ' · ' + hit.tag : '');
}

/** 识别实现的展示名：只在 DSH 里可用的那几个不算（与「宠物 → 语音」下拉同一份清单）。 */
function speechLabelNow() {
  const id = state.globals && state.globals.speechProvider ? String(state.globals.speechProvider) : '';
  if (!id || HIDDEN_SPEECH_IDS.indexOf(id) >= 0) return '';
  return nameIn(overview && overview.hear && overview.hear.providers, id);
}

/** 拉一批只读数据（失败的分区各自留空，不拖垮整页）。 */
function loadOverview() {
  if (overviewLoading !== null) return overviewLoading;
  overviewLoading = (async () => {
    const [
      runs, approvals, stats, memoryOverview, ai, voices, hear, memoryProviders,
      balanceProviders, channels, sessions, outbox, todos, notes, snapshot, latency, mcp,
    ] = await Promise.all([
      callApi('GET', '/agent/runs').catch(() => null),
      callApi('GET', '/agent/approvals').catch(() => null),
      callApi('GET', '/agent/stats').catch(() => null),
      callApi('GET', '/memory/overview').catch(() => null),
      aiRequest('GET').catch(() => null),
      callApi('GET', '/voice/voices').catch(() => null),
      callApi('GET', '/voice/hear-providers').catch(() => null),
      callApi('GET', '/memory/providers').catch(() => null),
      callApi('GET', '/balance/providers').catch(() => null),
      callApi('GET', '/assistant/channels').catch(() => null),
      callApi('GET', '/assistant/sessions').catch(() => null),
      callApi('GET', '/assistant/outbox?after=0').catch(() => null),
      callApi('GET', '/todos').catch(() => null),
      callApi('GET', '/notes').catch(() => null),
      callApi('GET', '/state').catch(() => null),
      callApi('GET', '/llm-latency').catch(() => null),
      callApi('GET', '/agent/mcp').catch(() => null),
    ]);
    overview = {
      runs, approvals, stats, memoryOverview, ai, voices, hear, memoryProviders,
      balanceProviders, channels, sessions, outbox, todos, notes, snapshot, latency, mcp,
    };
    overviewLoading = null;
    renderReadOnlySections();
    return overview;
  })();
  return overviewLoading;
}

/** 数据到齐后重画四个只读/半只读分区。 */
function renderReadOnlySections() {
  renderDash();
  renderAssistant();
  renderModelStatus();
  renderMemory();
  renderMcp();
}

/** 最近一轮 run（没跑过就是 null）。 */
function latestRun() {
  const runs = overview && overview.runs && Array.isArray(overview.runs.runs) ? overview.runs.runs : [];
  return runs.length === 0 ? null : runs[runs.length - 1];
}

/** 模型区的连接状态：服务商 / 模型 / 密钥 / 余额 / 首字延迟。 */
function renderModelStatus() {
  const host = byId('model-status');
  if (!host || !overview) return;
  const ai = overview.ai || {};
  const services = Array.isArray(ai.services) ? ai.services : [];
  const rows = [];

  rows.push(
    rowItem(
      '◈',
      '对话模型',
      (nameIn(services, ai.service) || '未选服务商') + ' · ' + (ai.model ? String(ai.model) : '未选模型'),
      ai.hasKey && ai.model ? badge('ok', '已配置') : badge('warn', '待配置'),
    ),
  );

  const latency = overview.latency || {};
  const models = latency.models && typeof latency.models === 'object' ? latency.models : {};
  const keys = Object.keys(models);
  const slowest = keys.reduce((worst, key) => {
    const reading = models[key] || {};
    return Number(reading.average) > Number((worst && worst.average) || 0) ? Object.assign({ key }, reading) : worst;
  }, null);
  rows.push(
    rowItem(
      '⏱',
      '首字延迟',
      slowest
        ? slowest.key + ' · 窗口均值 ' + String(Math.round(Number(slowest.average) || 0)) + 'ms（门禁 ' + String(latency.thresholdMs || 0) + 'ms）'
        : '还没有样本（发一条对话或碎碎念就会记一笔）',
      slowest
        ? Number(slowest.average) > Number(latency.thresholdMs || 0)
          ? badge('warn', '偏慢')
          : badge('ok', '正常')
        : badge('off', '无样本'),
    ),
  );

  // 余额：选了哪家就显示哪家，空串 = 跟随当前对话服务商（与配置语义一致）。
  const balanceId = state.globals && state.globals.balanceProvider ? String(state.globals.balanceProvider) : '';
  rows.push(
    rowItem(
      '¥',
      '余额查询',
      balanceId ? nameIn(overview.balanceProviders && overview.balanceProviders.providers, balanceId) : '跟随当前对话服务商',
      badge('ok', '可用'),
    ),
  );

  mount(host, [cardWith('模型状态', '要改服务商、密钥或模型，用下面的表单；这里只反映此刻的可用性。', [
    make('div', { class: 'rowList' }, rows),
  ])]);
}
`;
}
