/**
 * 设置页启动：分区切换、初次加载与保存按钮接线。
 *
 * 配置页把桌宠与 AI 两块放在同一个面板里，各自加载各自的接口：桌宠读 /config，
 * AI 读 /standalone-ai/settings，两套保存互不影响。
 * 缺令牌时只提示、不发任何请求——本页所有写操作都依赖那次运行有效的凭证。
 * @module pet-xiaobai/src/standalone/settings-page/script/boot
 */

/** 生成启动片段。 */
export function bootScript(): string {
  return `
let protocolSelect = null;
let serviceSelect = null;

function mountProtocolSelect() {
  const host = byId('protocol-host');
  if (!host) return;
  protocolSelect = createSelect(
    [
      { value: 'openai-compatible', label: 'OpenAI 兼容' },
      { value: 'anthropic', label: 'Anthropic' },
    ],
    'openai-compatible',
    () => forgetModelOptions(),
  );
  protocolSelect.root.firstElementChild.setAttribute('aria-labelledby', 'protocol-label');
  host.append(protocolSelect.root);
}

function mountServiceSelect() {
  const host = byId('service-host');
  if (!host) return;
  // 选项由 populateAi 读到的服务商目录重填；这里先给一项，避免首帧空白。
  serviceSelect = createSelect([{ value: 'custom', label: '自定义' }], 'custom', (picked) => {
    onServicePicked(picked);
  });
  serviceSelect.root.firstElementChild.setAttribute('aria-labelledby', 'service-label');
  host.append(serviceSelect.root);
}

function selectTab(name) {
  for (const cell of document.querySelectorAll('[data-tab]')) {
    const active = cell.dataset.tab === name;
    cell.setAttribute('aria-selected', active ? 'true' : 'false');
    const panel = byId('panel-' + cell.dataset.tab);
    if (panel) panel.hidden = !active;
    if (active && cell.dataset.title) {
      const title = byId('page-title');
      if (title) title.textContent = cell.dataset.title;
    }
    if (!active) continue;
    // 数据类分区每次进来刷新一次：别处改完再回来看，数字不该还是旧的。
    // （宠物/设置是同一份草稿，重进只重画，不重拉——免得把没保存的编辑冲掉。）
    if (
      cell.dataset.tab === 'dash' ||
      cell.dataset.tab === 'assistant' ||
      cell.dataset.tab === 'model' ||
      cell.dataset.tab === 'mcp'
    ) {
      void loadOverview();
    }
    if (cell.dataset.tab === 'plugins') void loadPlugins();
    if (cell.dataset.tab === 'settings') void loadAutostart();
    if (cell.dataset.tab === 'memory') {
      void loadOverview();
      const petId = memoryView.petId || (currentPets()[0] && currentPets()[0].id) || '';
      if (petId && memoryView.messages === null) void loadMemoryHistory(petId);
    }
  }
}

function wireTabs() {
  const cells = Array.prototype.slice.call(document.querySelectorAll('.navCell'));
  cells.forEach((cell, index) => {
    cell.addEventListener('click', () => selectTab(cell.dataset.tab));
    cell.addEventListener('keydown', (event) => {
      const forward = event.key === 'ArrowDown' || event.key === 'ArrowRight';
      const backward = event.key === 'ArrowUp' || event.key === 'ArrowLeft';
      if (!forward && !backward) return;
      event.preventDefault();
      const step = forward ? 1 : -1;
      const next = cells[(index + step + cells.length) % cells.length];
      next.focus();
      selectTab(next.dataset.tab);
    });
  });
}

async function loadVoiceCatalog() {
  // 音色与识别实现都是宿主目录：注册了哪些实现，页面就列哪些。
  // 拉不到就回落构建期注入的内置清单，至少内置实现还能选。
  try {
    const body = await callApi('GET', '/voice/voices');
    if (body && Array.isArray(body.providers)) {
      state.voiceOptions = body.providers.flatMap((group) =>
        (group.voices || []).map((voice) => ({
          id: voice.id,
          name: voice.name,
          tag: voice.tag || '',
          provider: group.name,
        })),
      );
    }
  } catch {
    /* 回落内置清单 */
  }
  try {
    const body = await callApi('GET', '/voice/hear-providers');
    if (body && Array.isArray(body.providers)) state.speechProviders = body.providers;
  } catch {
    /* 回落空列表：下拉只显示当前值 */
  }
  try {
    const body = await callApi('GET', '/memory/providers');
    if (body && Array.isArray(body.providers)) state.memoryProviders = body.providers;
  } catch {
    /* 回落空列表：下拉只显示当前值 */
  }
  try {
    const body = await callApi('GET', '/balance/providers');
    if (body && Array.isArray(body.providers)) state.balanceProviders = body.providers;
  } catch {
    /* 回落空列表：下拉只剩「跟随当前对话服务商」 */
  }
}

async function loadPets() {
  const status = byId('pet-status');
  setStatus(status, '正在读取本机配置…');
  try {
    const config = await callApi('GET', '/config');
    const meta = await callApi('GET', '/config/meta').catch(() => null);
    if (!config || config.ok === false || !config.main) throw new Error('读取配置失败：宿主没有返回可用的配置。');
    state.meta = meta;
    initDrafts(config);
    renderPetsPanel();
    byId('pet-save').disabled = false;
    setStatus(status, '');
  } catch (error) {
    setStatus(status, (error && error.message) || String(error), 'error');
  }
}

async function loadAi() {
  const status = byId('status');
  try {
    populateAi(await aiRequest('GET'));
    byId('save').disabled = false;
    setStatus(status, '设置只在本机保存。');
  } catch (error) {
    setStatus(status, (error && error.message) || String(error), 'error');
  }
}

function boot() {
  wireTabs();
  selectTab('dash');
  // 刷新后地址栏里的令牌已被清掉，此时靠首次访问换来的 HttpOnly cookie 继续；
  // cookie 也没了的时候，各面板自己的请求会失败并显示重新打开设置的提示。
  mountServiceSelect();
  mountProtocolSelect();
  wireAiPanel();
  byId('pet-save').addEventListener('click', savePets);
  // 宠物与设置共读一份草稿（同一个 PUT /config）：两个按钮各自提交、各自的回执。
  const settingsSave = byId('settings-save');
  if (settingsSave) settingsSave.addEventListener('click', () => savePets('settings-status'));
  // 聊天分区的两个视图（对话 / 执行记录）：只切显隐，对话面板保留自己的状态。
  const dialogView = byId('chat-view-dialog');
  if (dialogView) dialogView.addEventListener('click', () => selectChatView('dialog'));
  const historyView = byId('chat-view-history');
  if (historyView) historyView.addEventListener('click', () => selectChatView('history'));
  window.addEventListener('beforeunload', (event) => {
    if (!state.dirty) return;
    event.preventDefault();
    event.returnValue = '';
  });
  // 目录先于配置渲染：voiceCard 要用它决定下拉里有哪些音色与识别实现；
  // 仪表盘要读 state.globals 与当前宠物，所以排在 loadPets 之后。
  loadVoiceCatalog()
    .then(loadPets)
    .then(loadOverview)
    .then(() => {
      const petId = memoryView.petId || (currentPets()[0] && currentPets()[0].id) || '';
      if (petId) void loadMemoryHistory(petId);
    })
    .catch(() => {
      /* 各分区自己显示失败原因 */
    });
  loadAi();
  // 插件清单、宠物包清单与自启状态都是独立端点：与主数据并行拉，切过去就不必再等。
  void loadPlugins();
  void loadPetPacks();
  void loadAutostart();
}
`;
}
