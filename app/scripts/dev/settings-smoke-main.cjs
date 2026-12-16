/**
 * 设置页交互冒烟（Electron 主进程侧）：加载设置页，按顺序点一遍各分区的主要交互，写出结构化报告。
 *
 * 由 `scripts/dev/settings-smoke.mjs` 拉起；参数全走环境变量（`SETTINGS_SMOKE_*`）——Electron 在
 * Windows 上对 argv 的解析出过「找不到 app」的误判，argv 只留一个 Windows 绝对路径的脚本路径才是
 * 实测稳定的形态。
 *
 * 三条必须始终成立的约束（与 `settings-shot-main.cjs` 同一口径）：
 * - 窗口不显示（`show:false`）且渲染走离屏，全程不截图、不填真实密钥；
 * - 硬超时到点必须 `app.exit(3)`，绝不留进程；
 * - 主进程 stdout 有时拿不到，过程一律 `appendFileSync` 落到 `SETTINGS_SMOKE_LOG`，结论另写一份
 *   `SETTINGS_SMOKE_REPORT` 文件（外壳优先读文件，stdout 只作兜底）。
 *
 * 每一步独立判定：一步失败不中止其余步骤，报告里逐条给结论与原因；失败时把该分区的面板文本
 * （截断 240 字）一并带进报告，报告自己就能说清卡在哪儿。
 *
 * 断言只依赖 id、文本、`aria-*` 与结构，不看颜色与尺寸——样式正在改，冒烟不该跟着一起抖。
 * @module pet-xiaobai/scripts/dev/settings-smoke-main
 */
const { app, BrowserWindow } = require('electron');
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const url = process.env.SETTINGS_SMOKE_URL ?? '';
/** 过程日志（主进程 stdout 拿不到时唯一的现场）。 */
const logPath = process.env.SETTINGS_SMOKE_LOG ?? '';
/** 结论文件：外壳优先读它。 */
const reportPath = process.env.SETTINGS_SMOKE_REPORT ?? '';
const width = Number(process.env.SETTINGS_SMOKE_WIDTH ?? '1360');
const height = Number(process.env.SETTINGS_SMOKE_HEIGHT ?? '900');
/** 硬超时：任何一步卡住都在这之内被踢掉。 */
const budgetMs = Number(process.env.SETTINGS_SMOKE_TIMEOUT_MS ?? '120000');
/** 页面回读服务端用的访问令牌（与页内请求同一个头，外壳从运行状态文件里取）。 */
const token = process.env.SETTINGS_SMOKE_TOKEN ?? '';
/** 本地 mock 端点的 `/v1` 基址（`models` 那一步填进 #baseUrl）。 */
const mockBase = process.env.SETTINGS_SMOKE_MOCK_BASE ?? '';
/** 本地 mock 的请求日志（回读核对「模型清单请求真的打到了 mock」）。 */
const mockLog = process.env.SETTINGS_SMOKE_MOCK_LOG ?? '';

/** 过程日志：主进程的 stdout 在某些启动方式下拿不到，失败时靠它定位。 */
function trace(line) {
  try {
    appendFileSync(logPath, '[' + new Date().toISOString() + '] ' + line + '\n');
  } catch {
    /* 写不了日志不影响断言 */
  }
}

const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 控制台白名单：Electron 自带的 CSP / 安全提示与 DevTools 自动填充提示，不是页面问题。
 * 只放这几条，其余 warning 以上一律进报告——宁可多报，也别把真 bug 静音。
 */
const CONSOLE_WHITELIST = [
  'Electron Security Warning',
  'Content Security Policy',
  'Autofill.enable',
  'Autofill.setAddresses',
];

/** 运行期间收集到的渲染器控制台报错（level>=2，已过滤白名单）。 */
const consoleProblems = [];

/**
 * 收控制台消息。Electron 32+ 传 `(event, details)`，更早的传 `(event, level, message, line, sourceId)`，
 * 两种签名都认——只按一种写，换 Electron 版本后就会静默收不到任何报错。
 */
function captureConsole(...args) {
  const details = args[1];
  let level = 0;
  let message = '';
  let source = '';
  if (details && typeof details === 'object') {
    level = details.level === 'error' ? 3 : details.level === 'warning' ? 2 : details.level === 'info' ? 1 : 0;
    message = String(details.message ?? '');
    source = String(details.sourceId ?? '');
  } else {
    level = Number(args[1]);
    message = String(args[2] ?? '');
    source = String(args[4] ?? '');
  }
  if (!(level >= 2)) return;
  trace('console[' + String(level) + '] ' + message);
  if (CONSOLE_WHITELIST.some((pattern) => message.indexOf(pattern) >= 0)) return;
  consoleProblems.push((source ? source + '：' : '') + message);
}

/**
 * 页内小工具：一次注入，后面每步都用它。
 *
 * 为什么在页面里而不是在 Node 里：断言要看的是 DOM 的真实状态（点了之后 aria-pressed 有没有变），
 * 只有页面自己能回答；Node 侧只负责组织步骤、收结论。
 */
const HELPER_CODE = `(() => {
  const S = {
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    q: (selector) => document.querySelector(selector),
    qa: (selector) => Array.prototype.slice.call(document.querySelectorAll(selector)),
    text: (node) => (node && node.textContent ? node.textContent.trim() : ''),
    byText: (selector, text) => S.qa(selector).find((node) => S.text(node) === text) || null,
    byTextIn: (root, selector, text) =>
      root
        ? Array.prototype.slice.call(root.querySelectorAll(selector)).find((node) => S.text(node) === text) || null
        : null,
    need: (node, label) => {
      if (!node) throw new Error('找不到控件：' + label);
      return node;
    },
    click: (node, label) => {
      if (!node) throw new Error('找不到可点的控件：' + label);
      node.click();
      return node;
    },
    clickText: (selector, text) => S.click(S.byText(selector, text), selector + ' 里文案为「' + text + '」的控件'),
    fill: (node, value, label) => {
      const input = S.need(node, label);
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return input;
    },
    async waitFor(label, fn, timeout) {
      const limit = timeout || 15000;
      const startedAt = Date.now();
      for (;;) {
        let value = false;
        try {
          value = fn();
        } catch {
          value = false;
        }
        if (value) return value;
        if (Date.now() - startedAt > limit) throw new Error('等待超时：' + label);
        await S.sleep(100);
      }
    },
    tab: (id) => {
      S.click(S.q('[data-tab="' + id + '"]'), '分区 ' + id);
      return id;
    },
    panel: (id) => document.getElementById('panel-' + id),
    panelText: (id) => {
      const panel = S.panel(id);
      return panel ? (panel.textContent || '').trim() : '';
    },
    dialog: () => S.q('.dialogMask .dialog'),
    /** 点确认框上的按钮（「取消 / 确定 / 删除 / 确认删除」都在这里），返回标题（点完框就没了，先取）。 */
    answer: (label) => {
      const dialog = S.need(S.dialog(), '确认框');
      const title = S.text(S.q('.dialogMask .dialogTitle'));
      S.click(S.byTextIn(dialog, 'button', label), '确认框的「' + label + '」');
      return title;
    },
    /** 回读服务端的只读接口：与页内请求同一个令牌头，断言不看界面看真值。 */
    async readJson(path) {
      const headers = S.token ? { 'X-Pet-Xiaobai-Token': S.token } : {};
      const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store', headers });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        const message = data && typeof data.message === 'string' ? data.message : JSON.stringify(data);
        throw new Error('回读 ' + path + ' 失败：HTTP ' + String(response.status) + ' ' + String(message));
      }
      return data;
    },
    /** 由主进程注入的运行期常量（令牌 / mock 地址）。 */
    token: '',
    mockBase: '',
  };
  window.__smoke = S;
  return true;
})()`;

/**
 * 一步的定义：id 进报告，panel 用于失败时附上面板文本，code 是页内异步函数体。
 */
const STEP_DEFS = [
  {
    id: 'boot',
    panel: 'dash',
    code: `(async () => {
  const S = window.__smoke;
  const tabs = [
    ['dash', '首页'],
    ['chat', '聊天'],
    ['assistant', '助理'],
    ['model', '模型'],
    ['mcp', 'MCP'],
    ['plugins', '插件'],
    ['pets', '宠物'],
    ['memory', '记忆'],
    ['settings', '设置'],
  ];
  const problems = [];
  for (const pair of tabs) {
    const id = pair[0];
    const title = pair[1];
    const cell = S.q('[data-tab="' + id + '"]');
    if (!cell) {
      problems.push(id + '：没有导航项');
      continue;
    }
    S.click(cell, '分区 ' + id);
    try {
      await S.waitFor(id + ' 的标题', () => S.text(S.q('#page-title')) === title, 8000);
    } catch {
      problems.push(id + '：标题没变成「' + title + '」（现在是「' + S.text(S.q('#page-title')) + '」）');
    }
    if (cell.getAttribute('aria-selected') !== 'true') problems.push(id + '：导航项没标记成选中');
    const panel = S.panel(id);
    if (!panel) {
      problems.push(id + '：没有 panel-' + id);
      continue;
    }
    if (panel.hidden) problems.push(id + '：面板还是隐藏的');
    try {
      await S.waitFor(id + ' 的面板内容', () => (panel.textContent || '').trim().length > 0, 8000);
    } catch {
      problems.push(id + '：面板没有可见内容');
    }
  }
  const groupTitles = S.qa('.navGroupTitle').map((node) => S.text(node));
  if (groupTitles.join('/') !== '概览/配置/桌宠/应用') {
    problems.push('侧栏分组标题不对：' + groupTitles.join('/'));
  }
  // P1：设置搜索——搜「模型连接」应出现结果，点它切到模型分区并展开折叠卡。
  S.tab('dash');
  const search = S.need(S.q('#settings-search'), '搜索框 #settings-search');
  S.fill(search, '模型连接', '#settings-search');
  await S.waitFor(
    '搜索出现结果',
    () => S.q('#settings-search-results') && !S.q('#settings-search-results').hidden && S.qa('#settings-search-results .searchItem').length > 0,
    8000,
  );
  const hit = S.qa('#settings-search-results .searchItem').find((node) => S.text(node).indexOf('模型连接') >= 0);
  if (!hit) problems.push('搜索没有命中「模型连接」');
  else {
    S.click(hit, '搜索结果「模型连接」');
    await S.waitFor('搜索切到模型分区', () => S.text(S.q('#page-title')) === '模型' && S.panel('model') && !S.panel('model').hidden, 8000);
    await S.waitFor('搜索结果展开模型连接', () => S.q('#model-connect') && S.q('#model-connect').open === true, 4000);
    await S.sleep(200);
    const prefs = await fetch('/standalone-ai/prefs', { credentials: 'same-origin', cache: 'no-store' })
      .then((response) => response.json())
      .catch(() => null);
    if (!prefs || prefs.tab !== 'model') {
      problems.push('上次分区没有记住（应回 model，实际：' + JSON.stringify(prefs) + '）');
    }
  }
  if (problems.length > 0) throw new Error(problems.join('；'));
  return (
    '九个分区都点得开：标题、选中态与面板内容都跟着变（' +
    tabs.length +
    ' 个分区）；侧栏四组标题 = ' +
    groupTitles.join(' / ') +
    '；搜索「模型连接」命中并展开对应折叠卡；分区偏好写入 /standalone-ai/prefs'
  );
})()`,
  },
  {
    id: 'model',
    panel: 'model',
    code: `(async () => {
  const S = window.__smoke;
  S.tab('model');
  await S.waitFor('模型连接表单', () => S.q('#service-host .selectTrigger') && S.q('#baseUrl'), 15000);
  S.click(S.q('#service-host .selectTrigger'), '服务商下拉 #service-host .selectTrigger');
  await S.waitFor('服务商菜单', () => S.qa('.selectMenu .selectItem').length > 0, 8000);
  const items = S.qa('.selectMenu .selectItem');
  const labels = items.map((node) => S.text(node));
  if (items.length < 2) throw new Error('服务商只有 ' + items.length + ' 个选项（应 >= 2）：' + labels.join(' / '));
  const target = items.find((node) => S.text(node) === 'DeepSeek 官方');
  if (!target) throw new Error('菜单里没有「DeepSeek 官方」：' + labels.join(' / '));
  S.click(target, '服务商「DeepSeek 官方」');
  await S.sleep(300);
  const keyLabel = S.text(S.q('#key-label'));
  const baseUrl = S.need(S.q('#baseUrl'), '接口地址 #baseUrl').value;
  if (keyLabel.indexOf('DeepSeek 官方') < 0) throw new Error('密钥标签没跟着换：' + keyLabel);
  if (baseUrl !== 'https://api.deepseek.com') {
    throw new Error('接口地址应为 https://api.deepseek.com，实际是「' + baseUrl + '」');
  }
  // P0：模型分区始终显示保存条；选完服务商后模型按钮可用，且只显示模型那一条
  const bar = S.q('#save-bar');
  if (!bar || bar.hidden) throw new Error('模型分区没有显示吸底保存条');
  if (!S.q('#save-bar-model') || S.q('#save-bar-model').hidden) {
    throw new Error('吸底保存条没显示模型保存按钮');
  }
  if (S.q('#save-bar-model').disabled) throw new Error('模型草稿已脏，保存按钮却还是置灰的');
  if (S.q('#save-bar-config') && !S.q('#save-bar-config').hidden) {
    throw new Error('只改了模型草稿，保存条却显示了 config 保存按钮');
  }
  return (
    '服务商下拉 ' +
    items.length +
    ' 个选项（' +
    labels.join(' / ') +
    '）；选「DeepSeek 官方」后密钥标签变成「' +
    keyLabel +
    '」、接口地址是 ' +
    baseUrl +
    '；吸底保存条出现且只显示「保存模型设置」'
  );
})()`,
  },
  {
    id: 'settings',
    panel: 'settings',
    code: `(async () => {
  const S = window.__smoke;
  S.tab('settings');
  await S.waitFor('外观卡', () => S.qa('#settings-cards .chip').length > 0, 15000);
  const boot = window.__settingsBoot || {};
  const labels = boot.appearanceLabels || {};
  const problems = [];
  const order = ['macos', 'glass', 'ios', 'classic'];
  for (const name of order) {
    const label = labels[name] || name;
    const chip = S.byText('#settings-cards .chip', label);
    if (!chip) {
      problems.push('找不到外观「' + label + '」');
      continue;
    }
    S.click(chip, '外观「' + label + '」');
    await S.sleep(200);
    const now = document.documentElement.getAttribute('data-appearance');
    if (now !== name) problems.push('点「' + label + '」后 data-appearance 是「' + String(now) + '」，应为「' + name + '」');
    const pressed = S.byText('#settings-cards .chip', label);
    if (!pressed) problems.push('点「' + label + '」后胶囊整排被重画，却找不到它了');
    else if (pressed.getAttribute('aria-pressed') !== 'true') problems.push('点「' + label + '」后 aria-pressed 不是 true');
  }
  // 配色模式：点「深色」立即切 data-scheme，再切回「浅色」（不把深色写进后面保存的配置）。
  const schemeDark = S.byText('#settings-cards .chip', '深色');
  if (!schemeDark) problems.push('设置分区没有配色模式「深色」chip');
  else {
    S.click(schemeDark, '配色模式「深色」');
    await S.sleep(200);
    const darkNow = document.documentElement.getAttribute('data-scheme');
    if (darkNow !== 'dark') problems.push('点「深色」后 data-scheme 是「' + String(darkNow) + '」，应为「dark」');
    const schemeLight = S.byText('#settings-cards .chip', '浅色');
    if (!schemeLight) problems.push('点深色后找不到配色模式「浅色」chip');
    else {
      S.click(schemeLight, '配色模式「浅色」');
      await S.sleep(200);
      const lightNow = document.documentElement.getAttribute('data-scheme');
      if (lightNow !== 'light') problems.push('点「浅色」后 data-scheme 是「' + String(lightNow) + '」，应为「light」');
    }
  }
  // 开关：只改本地草稿，不点保存就不写盘。自启那个按钮会写 HKCU 注册表，冒烟不点。
  const notify = S.q('#settings-cards #g-notify');
  if (!notify) problems.push('设置分区没有「系统通知」开关（#g-notify）');
  else {
    const before = notify.checked;
    notify.click();
    await S.sleep(150);
    const after = S.q('#settings-cards #g-notify');
    if (!after) problems.push('点开关后那张卡整张消失了');
    else if (after.checked === before) problems.push('点「系统通知」开关后状态没翻转');
    else {
      after.click();
      await S.sleep(150);
    }
  }
  // 启动卡只读校验：它的按钮会写 HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run，冒烟不点。
  const autostart = S.text(S.q('#autostart-card'));
  if (autostart.indexOf('开机自启') < 0) problems.push('设置分区没有渲染出「启动」卡（#autostart-card）');
  // P0：改过草稿后吸底保存条出现，config 按钮在设置分区叫「保存设置」；顶栏脏徽标也亮着
  const bar = S.q('#save-bar');
  const saveConfig = S.q('#save-bar-config');
  if (!bar || bar.hidden) problems.push('改过草稿后吸底保存条没有出现');
  if (!saveConfig || saveConfig.hidden || S.text(saveConfig) !== '保存设置') {
    problems.push('吸底保存条的「保存设置」按钮不对：' + S.text(saveConfig));
  }
  if (!S.q('#dirty') || S.q('#dirty').hidden) problems.push('顶栏 dirty 胶囊没亮');
  if (problems.length > 0) throw new Error(problems.join('；'));
  // P0：吸底保存条的「保存设置」是第二入口——点了走同一个 savePets（回执落在设置分区的状态行）
  S.click(S.q('#save-bar-config'), '吸底保存条「保存设置」');
  await S.waitFor('保存条保存设置成功', () => S.text(S.q('#settings-status')) === '已保存设置。', 15000);
  await S.waitFor('保存条 config 按钮置灰', () => !S.q('#save-bar-config') || S.q('#save-bar-config').disabled, 15000);
  return (
    '外观 macos / glass / ios / classic 四套都跟着 <html data-appearance> 变、选中态正确，最后切回 classic；' +
    '配色模式「深色 / 浅色」切换 data-scheme 并切回浅色；' +
    '「系统通知」开关点一次状态翻转并点回原值；autostart 只读校验，未点击（会写 HKCU Run）；' +
    '吸底保存条出现后用它的「保存设置」提交成功（第二入口同函数）'
  );
})()`,
  },
  {
    id: 'memory',
    panel: 'memory',
    code: `(async () => {
  const S = window.__smoke;
  S.tab('memory');
  await S.waitFor('记忆概览', () => S.text(S.q('#memory-cards')).length > 0, 15000);
  // 预置的那一轮：概览里应出现「1 轮 / 2 条」。界面没有「新增记忆」入口（记忆由对话产生，要真密钥），
  // 所以这一轮由外壳写进临时数据根的 memory.json 预置。
  await S.waitFor(
    '预置记忆出现在概览里',
    () => S.qa('#memory-cards .rowTitle').some((node) => S.text(node).indexOf('1 轮 / 2 条') >= 0),
    15000,
  );
  const deleteButton = await S.waitFor('预置那一行的「删这一轮」', () => S.byText('#memory-cards button', '删这一轮'), 15000);
  const lines = S.qa('#memory-cards .memoryLine').map((node) => S.text(node));
  S.click(deleteButton, '「删这一轮」');
  await S.waitFor('删除确认框', () => S.dialog(), 8000);
  const title = S.answer('删除');
  await S.waitFor('这一轮从列表里消失', () => !S.byText('#memory-cards button', '删这一轮'), 15000);
  await S.waitFor(
    '概览回到空态',
    () => S.text(S.q('#memory-cards')).indexOf('还没有任何对话记忆') >= 0,
    15000,
  );
  return (
    '预置的一轮记忆（' +
    lines.join(' / ') +
    '）出现在列表与概览里；点「删这一轮」→ 确认框「' +
    title +
    '」→「删除」后，这一轮与概览里的计数都消失了'
  );
})()`,
  },
  {
    id: 'pets',
    panel: 'pets',
    code: `(async () => {
  const S = window.__smoke;
  S.tab('pets');
  await S.waitFor('宠物选择器', () => S.q('#pet-cards #pet-picker .selectTrigger'), 15000);
  const trigger = () => S.q('#pet-picker .selectTrigger');
  const value = () => S.text(S.q('#pet-picker .selectValue'));
  // 数当前条目里有几只：createSelect 在只剩一项时把触发按钮禁用（起不来的下拉也没法数菜单），
  // 所以「禁用 = 1 只」，否则打开菜单数 .selectItem。
  const countPets = async () => {
    if (trigger().disabled) return 1;
    S.click(trigger(), '宠物选择器');
    await S.waitFor('宠物菜单', () => S.qa('.selectMenu .selectItem').length > 0, 8000);
    const list = S.qa('.selectMenu .selectItem').map((node) => S.text(node));
    S.click(trigger(), '宠物选择器（收起菜单）');
    await S.sleep(120);
    return list;
  };
  const before = await countPets();
  S.click(S.byText('#pet-cards .petBar button', '新增'), '宠物「新增」');
  await S.waitFor('按下新增后出现新的一只', () => value().indexOf('新宠物') >= 0, 15000);
  // 数量变化是这一步的核心断言：新增必须让下拉里多一项。
  const after = await countPets();
  if (!Array.isArray(after)) throw new Error('按下新增后只剩一只，下拉没法再数：' + value());
  const beforeCount = Array.isArray(before) ? before.length : 1;
  if (after.length !== beforeCount + 1) {
    throw new Error('按下新增后下拉里有 ' + after.length + ' 只（应从 ' + beforeCount + ' 变成 ' + (beforeCount + 1) + '）：' + after.join(' / '));
  }
  // 把刚才那只删回去：点「删除」→ 确认框「删除」。只改草稿，不点保存，所以不写盘。
  S.click(S.byText('#pet-cards .petBar button', '删除'), '宠物「删除」');
  await S.waitFor('删除确认框', () => S.dialog(), 8000);
  const title = S.answer('删除');
  // 删除是同步改草稿 + 异步排队重画：等一下再数，别在重画之前读到旧 DOM。
  await S.sleep(300);
  const restored = await countPets();
  const restoredCount = Array.isArray(restored) ? restored.length : 1;
  if (restoredCount !== beforeCount) {
    throw new Error('删除后下拉里有 ' + restoredCount + ' 只（应回到 ' + beforeCount + '）');
  }
  return (
    '默认条目原有 ' +
    beforeCount +
    ' 只（' +
    (Array.isArray(before) ? before.join(' / ') : value()) +
    '）→ 点「新增」后下拉里有 ' +
    after.length +
    ' 只（' +
    after.join(' / ') +
    '）→ 点「删除」并在「' +
    title +
    '」里确认后回到 ' +
    beforeCount +
    ' 只（只改草稿，全程不保存）'
  );
})()`,
  },
  {
    id: 'mcp',
    panel: 'mcp',
    code: `(async () => {
  const S = window.__smoke;
  S.tab('mcp');
  await S.waitFor('服务清单卡', () => S.byText('#panel-mcp button', '增加一台服务'), 15000);
  // P0：空态自带 CTA（说明与按钮同一处），不只是列表下面孤零零一个按钮
  const emptyCta = S.q('#panel-mcp .emptyState button');
  if (!emptyCta || S.text(emptyCta) !== '增加一台服务') throw new Error('MCP 空态里没有「增加一台服务」CTA');
  S.click(S.byText('#panel-mcp button', '增加一台服务'), '「增加一台服务」');
  await S.waitFor('新增的服务行', () => S.q('#mcp-name-0'), 8000);
  S.fill(S.q('#mcp-name-0'), 'smoke-echo', '服务名字');
  S.fill(S.q('#mcp-command-0'), 'echo', '服务命令');
  await S.sleep(150);
  const nameNow = S.q('#mcp-name-0');
  const commandNow = S.q('#mcp-command-0');
  if (!nameNow || nameNow.value !== 'smoke-echo') throw new Error('服务名字没留住：' + (nameNow ? nameNow.value : '（行没了）'));
  if (!commandNow || commandNow.value !== 'echo') throw new Error('命令没留住：' + (commandNow ? commandNow.value : '（行没了）'));
  const typeText = S.text(S.q('#mcp-type-0 .selectValue'));
  if (typeText.indexOf('stdio') < 0) throw new Error('新增的这台不是 stdio 类型：' + typeText);
  const row = S.need(nameNow.closest('.rowItem'), '服务行容器 .rowItem');
  S.click(S.byTextIn(row, 'button', '删除'), '这一行的「删除」');
  await S.waitFor('服务行被移除', () => !S.q('#mcp-name-0'), 15000);
  // P1：三个页签（服务 / 工具 / 高级）；默认服务页签、空工具页签有搜索框、高级页签有审批项
  if (!S.q('.summaryCard')) throw new Error('MCP 分区没有顶部摘要');
  if (!S.q('#mcp-view-servers') || !S.q('#mcp-view-tools') || !S.q('#mcp-view-advanced')) {
    throw new Error('MCP 分区没有三个页签按钮');
  }
  S.click(S.q('#mcp-view-tools'), '工具页签');
  await S.waitFor('工具页签的搜索框与筛选', () => S.q('#mcp-tool-search') && S.q('#mcp-tool-filter-readonly'), 8000);
  if (S.q('#mcp-tool-search').value !== '') throw new Error('工具搜索框初始值不是空串');
  if (S.text(S.q('#mcp-tool-results')).indexOf('还没有挂上 MCP 工具') < 0) {
    throw new Error('工具页签空态不对：' + S.text(S.q('#mcp-tool-results')));
  }
  S.click(S.q('#mcp-view-advanced'), '高级页签');
  await S.waitFor('高级页签的审批项', () => S.q('#mcp-approval-timeout') && S.q('#mcp-auto-readonly'), 8000);
  S.click(S.q('#mcp-view-servers'), '服务页签');
  await S.waitFor('回到服务页签', () => !S.q('#mcp-tool-search') && S.q('#mcp-view-servers').getAttribute('aria-pressed') === 'true', 8000);
  return (
    '点「增加一台服务」新增一台 stdio 服务，填名字 smoke-echo 与命令 echo 后都留在行里（类型 ' +
    typeText +
    '），出现在清单后点「删除」把它移出草稿；没有点保存，所以 mcp.json 没被改；' +
    '摘要 + 服务 / 工具 / 高级三个页签都切得开（工具页签有搜索框与空态，高级页签有审批项）'
  );
})()`,
  },
  {
    id: 'assistant',
    panel: 'assistant',
    code: `(async () => {
  const S = window.__smoke;
  S.tab('assistant');
  await S.waitFor(
    '通道配置卡',
    () => S.q('#assistant-channel-new') && S.byText('#panel-assistant button', '添加通道'),
    15000,
  );
  const select = S.need(S.q('#assistant-channel-new'), '新增通道下拉 #assistant-channel-new');
  select.value = 'webhook';
  select.dispatchEvent(new Event('change', { bubbles: true }));
  // 只认「可编辑的通道行」（.rowItem.tall）：上面那串「⊘ 未启用」是缺凭证的内置通道，
  // 是普通 .rowItem、没有删除按钮——按文字找会先撞上它们。
  const rows = () => S.qa('#panel-assistant .rowItem.tall');
  const before = rows().length;
  S.click(S.byText('#panel-assistant button', '添加通道'), '「添加通道」');
  await S.waitFor('新增的通道行', () => rows().length === before + 1, 15000);
  const row = rows()[rows().length - 1];
  const title = S.text(row.querySelector('.rowTitle'));
  if (title.indexOf('通用 webhook') < 0) throw new Error('新增出来的那行不是通用 webhook：' + title);
  S.click(S.byTextIn(row, 'button', '删除'), '通道行里的「删除」');
  await S.waitFor('通道行被移除', () => rows().length === before, 15000);
  return (
    '在「助理」分区新增一条「' +
    title +
    '」通道（通用 webhook 不吃密钥），可编辑通道从 ' +
    before +
    ' 行变成 ' +
    (before + 1) +
    ' 行，点它的「删除」后回到 ' +
    before +
    ' 行；没有保存，所以不写 assistant-channels.json'
  );
})()`,
  },
  {
    id: 'chat',
    panel: 'chat',
    code: `(async () => {
  const S = window.__smoke;
  S.tab('chat');
  const panel = S.panel('chat');
  if (!panel || panel.hidden) throw new Error('切到「聊天」后 #panel-chat 还是隐藏的');
  const input = await S.waitFor('对话输入框', () => S.q('#pet-chat-root textarea.pet-chat-input'), 20000);
  const send = await S.waitFor('发送按钮', () => S.q('#pet-chat-root button.pet-chat-send'), 20000);
  if (!S.q('#pet-chat-root .pet-chat')) throw new Error('对话面板根节点 .pet-chat 没挂上');
  if (input.disabled) throw new Error('对话输入框是禁用的');
  const placeholder = input.getAttribute('placeholder') || '';
  const sendLabel = send.getAttribute('aria-label') || '';
  return (
    '对话面板挂载成功：输入框（placeholder「' +
    placeholder +
    '」）与发送按钮（aria-label「' +
    sendLabel +
    '」）都在；没有发消息（没有模型密钥）'
  );
})()`,
  },
  {
    id: 'save',
    panel: 'model',
    code: `(async () => {
  const S = window.__smoke;
  S.tab('model');
  await S.waitFor('模型连接表单', () => S.q('#service-host .selectValue') && S.q('#baseUrl') && S.q('#save'), 15000);
  await S.waitFor('#save 可点（上一步的模型草稿仍是脏的）', () => !S.q('#save').disabled, 15000);
  // 前面的 model 步骤把服务商切到了「DeepSeek 官方」：先切回「自定义」，这一步验的就是按当前服务商提交。
  if (S.text(S.q('#service-host .selectValue')) !== '自定义') {
    S.click(S.q('#service-host .selectTrigger'), '服务商下拉 #service-host .selectTrigger');
    await S.waitFor('服务商菜单', () => S.qa('.selectMenu .selectItem').length > 0, 8000);
    const custom = S.qa('.selectMenu .selectItem').find((node) => S.text(node) === '自定义');
    S.click(S.need(custom, '服务商菜单里的「自定义」'), '服务商「自定义」');
    await S.sleep(200);
  }
  const service = S.text(S.q('#service-host .selectValue'));
  const baseUrl = S.mockBase;
  S.fill(S.q('#baseUrl'), baseUrl, '#baseUrl');
  S.fill(S.q('#model'), 'mock-model', '#model');
  S.fill(S.q('#apiKey'), 'sk-smoke-not-real', '#apiKey');
  const typed = S.q('#apiKey').value;
  if (typed !== 'sk-smoke-not-real') throw new Error('密钥没填进 #apiKey：' + typed);
  S.click(S.q('#save'), '「保存模型设置」#save');
  await S.waitFor('保存后密钥框被清空（不回显）', () => S.q('#apiKey').value === '', 15000);
  await S.waitFor('#key-state 变成已保存', () => S.text(S.q('#key-state')) === '已保存 · 不回显', 15000);
  const saved = await S.readJson('/standalone-ai/settings');
  const problems = [];
  if (saved.service !== 'custom') problems.push('service 应为 custom，实际是「' + String(saved.service) + '」');
  const keys = Array.isArray(saved.savedKeys) ? saved.savedKeys : [];
  if (keys.indexOf('CUSTOM_API_KEY') < 0) problems.push('savedKeys 里没有 CUSTOM_API_KEY：' + JSON.stringify(saved.savedKeys));
  if (saved.hasKey !== true) problems.push('hasKey 不是 true：' + String(saved.hasKey));
  const profile = saved.profiles && saved.profiles.custom ? saved.profiles.custom : null;
  if (!profile) problems.push('profiles.custom 缺失');
  else {
    if (profile.baseUrl !== baseUrl) problems.push('profiles.custom.baseUrl 是「' + String(profile.baseUrl) + '」，应为「' + baseUrl + '」');
    if (profile.model !== 'mock-model') problems.push('profiles.custom.model 是「' + String(profile.model) + '」，应为 mock-model');
  }
  if (JSON.stringify(saved).indexOf(typed) >= 0) problems.push('设置响应里出现了密钥明文（不该回显）');
  if (problems.length > 0) throw new Error(problems.join('；'));
  // P0：第二入口——再输入一次（只标脏、不改值），用吸底保存条保存，走同一条保存流程
  if (!S.q('#save-bar-model') || S.q('#save-bar-model').hidden || !S.q('#save-bar-model').disabled) {
    throw new Error('模型保存成功后，保存条应保留按钮并置灰');
  }
  S.fill(S.q('#model'), S.q('#model').value, '#model');
  await S.waitFor(
    '模型脏 → 保存条模型按钮可用',
    () => S.q('#save-bar-model') && !S.q('#save-bar-model').hidden && !S.q('#save-bar-model').disabled,
    8000,
  );
  if (S.text(S.q('#save-bar-model')) !== '保存模型设置') {
    throw new Error('保存条模型按钮文案不对：' + S.text(S.q('#save-bar-model')));
  }
  S.click(S.q('#save-bar-model'), '吸底保存条「保存模型设置」');
  await S.waitFor(
    '保存条模型按钮保存后置灰',
    () => S.q('#save-bar-model') && !S.q('#save-bar-model').hidden && S.q('#save-bar-model').disabled,
    15000,
  );
  return (
    '服务商「' +
    service +
    '」下填 baseUrl=' +
    baseUrl +
    '、model=mock-model、key=' +
    typed +
    ' → 点「保存模型设置」：#apiKey 被清空、#key-state 变「已保存 · 不回显」；回读 GET /standalone-ai/settings：service=' +
    String(saved.service) +
    '、hasKey=' +
    String(saved.hasKey) +
    '、savedKeys=' +
    JSON.stringify(keys) +
    '、profiles.custom=' +
    JSON.stringify(profile) +
    '，响应里没有密钥明文；再用吸底保存条的「保存模型设置」提交一次也成功（第二入口同函数）'
  );
})()`,
  },
  {
    id: 'key-delete',
    panel: 'model',
    code: `(async () => {
  const S = window.__smoke;
  S.tab('model');
  await S.waitFor('删除密钥按钮', () => S.q('#key-delete'), 15000);
  const before = await S.readJson('/standalone-ai/settings');
  const beforeKeys = Array.isArray(before.savedKeys) ? before.savedKeys : [];
  if (beforeKeys.indexOf('CUSTOM_API_KEY') < 0) {
    throw new Error('上一步没把 CUSTOM_API_KEY 存进去，这一步无从验起：' + JSON.stringify(before.savedKeys));
  }
  // 第一次：弹出确认框后点「取消」——不能发清除请求，密钥必须还在。
  S.click(S.q('#key-delete'), '「删除已保存的密钥」#key-delete');
  await S.waitFor('删除确认框', () => S.dialog(), 8000);
  const dialogTitle = S.text(S.q('.dialogMask .dialogTitle'));
  S.answer('取消');
  await S.waitFor('确认框关闭', () => !S.dialog(), 8000);
  await S.sleep(600);
  const afterCancel = await S.readJson('/standalone-ai/settings');
  const cancelKeys = Array.isArray(afterCancel.savedKeys) ? afterCancel.savedKeys : [];
  if (cancelKeys.indexOf('CUSTOM_API_KEY') < 0) {
    throw new Error('点「取消」之后 CUSTOM_API_KEY 就没了（取消不该发清除请求）：' + JSON.stringify(cancelKeys));
  }
  // 第二次：确认删除——这一步才真的提交并落盘。
  S.click(S.q('#key-delete'), '「删除已保存的密钥」#key-delete');
  await S.waitFor('删除确认框', () => S.dialog(), 8000);
  S.answer('删除');
  await S.waitFor('#key-state 回到尚未设置', () => S.text(S.q('#key-state')) === '尚未设置', 15000);
  const afterDelete = await S.readJson('/standalone-ai/settings');
  const deleteKeys = Array.isArray(afterDelete.savedKeys) ? afterDelete.savedKeys : [];
  if (deleteKeys.indexOf('CUSTOM_API_KEY') >= 0) {
    throw new Error('点「删除」并确认后 CUSTOM_API_KEY 还在：' + JSON.stringify(deleteKeys));
  }
  if (afterDelete.hasKey === true) throw new Error('删除后 hasKey 仍是 true');
  return (
    '确认框标题「' +
    dialogTitle +
    '」（按钮「取消 / 删除」）：先点「取消」→ 回读 savedKeys 仍含 CUSTOM_API_KEY（' +
    JSON.stringify(cancelKeys) +
    '），说明取消没发请求；再点「删除」并确认 → 回读 savedKeys 变成 ' +
    JSON.stringify(deleteKeys) +
    '、hasKey=' +
    String(afterDelete.hasKey) +
    '、#key-state 回到「尚未设置」'
  );
})()`,
  },
  {
    id: 'key-eye',
    panel: 'model',
    code: `(async () => {
  const S = window.__smoke;
  S.tab('model');
  await S.waitFor('密钥框与眼睛按钮', () => S.q('#apiKey') && S.q('#apiKey-eye'), 15000);
  if (S.q('#apiKey').type !== 'password') throw new Error('密钥框初始不是掩码态：' + S.q('#apiKey').type);
  S.fill(S.q('#apiKey'), 'sk-smoke-eye-not-real', '#apiKey');
  S.click(S.q('#apiKey-eye'), '眼睛按钮 #apiKey-eye');
  await S.sleep(150);
  if (S.q('#apiKey').type !== 'text') throw new Error('点眼睛后 #apiKey.type 是 ' + S.q('#apiKey').type + '，应为 text');
  if (S.q('#apiKey-eye').getAttribute('aria-pressed') !== 'true') {
    throw new Error('点眼睛后 #apiKey-eye 的 aria-pressed 不是 true');
  }
  S.click(S.q('#apiKey-eye'), '眼睛按钮（再点一次）');
  await S.sleep(150);
  if (S.q('#apiKey').type !== 'password') throw new Error('再点一次眼睛后 #apiKey.type 是 ' + S.q('#apiKey').type + '，应为 password');
  if (S.q('#apiKey-eye').getAttribute('aria-pressed') !== 'false') {
    throw new Error('再点一次眼睛后 #apiKey-eye 的 aria-pressed 不是 false');
  }
  // 露着明文保存一次：保存完必须收回掩码，明文不能留在页面上。
  S.click(S.q('#apiKey-eye'), '眼睛按钮（第三次，先露出明文再保存）');
  await S.sleep(150);
  if (S.q('#apiKey').type !== 'text') throw new Error('第三次点眼睛后没变成明文：' + S.q('#apiKey').type);
  S.click(S.q('#save'), '「保存模型设置」#save');
  await S.waitFor('保存完成', () => S.q('#apiKey').value === '' && S.q('#save').disabled === true, 15000);
  await S.sleep(200);
  if (S.q('#apiKey').type !== 'password') throw new Error('保存后 #apiKey.type 是 ' + S.q('#apiKey').type + '，应为 password');
  const pressed = S.q('#apiKey-eye').getAttribute('aria-pressed');
  if (pressed !== 'false') throw new Error('保存后 #apiKey-eye 的 aria-pressed 是 ' + String(pressed) + '，应为 false');
  const after = await S.readJson('/standalone-ai/settings');
  const keys = Array.isArray(after.savedKeys) ? after.savedKeys : [];
  if (keys.indexOf('CUSTOM_API_KEY') < 0) throw new Error('保存后服务端没有 CUSTOM_API_KEY：' + JSON.stringify(keys));
  return (
    '填一段文本后点 #apiKey-eye：password → text（aria-pressed=true）→ 再点 → password（aria-pressed=false）；' +
    '露出明文保存一次，保存后 #apiKey.type 仍是 password、值为空、aria-pressed=false，回读 savedKeys=' +
    JSON.stringify(keys) +
    '（密钥存进去了但没留在页面上）'
  );
})()`,
  },
  {
    id: 'models',
    panel: 'model',
    code: `(async () => {
  const S = window.__smoke;
  S.tab('model');
  await S.waitFor('模型下拉触发按钮', () => S.q('#model-toggle') && S.q('#baseUrl'), 15000);
  // 关键点：拉取打的是表单草稿里的地址，所以先把 #baseUrl 指到本地 mock（上一步的密钥已保存，留空即可）。
  S.fill(S.q('#baseUrl'), S.mockBase, '#baseUrl');
  await S.sleep(150);
  S.click(S.q('#model-toggle'), '「拉取并选择模型」#model-toggle');
  await S.waitFor('模型菜单弹出', () => S.qa('.selectMenu .selectItem').length > 0, 30000);
  const visible = () =>
    S.qa('.selectMenu .selectItem')
      .filter((node) => !node.hidden)
      .map((node) => S.text(node));
  const all = visible();
  for (const want of ['mock-alpha', 'mock-beta']) {
    if (all.indexOf(want) < 0) throw new Error('候选里没有 ' + want + '：' + all.join(' / '));
  }
  const pulled = S.text(S.q('#model-result'));
  const search = S.need(S.q('.selectMenu .selectSearch'), '模型搜索框 .selectMenu .selectSearch');
  S.fill(search, 'beta', '模型搜索框');
  await S.sleep(250);
  const filtered = visible();
  if (filtered.length !== 1 || filtered[0] !== 'mock-beta') {
    throw new Error('搜「beta」后应只剩 mock-beta，实际是：' + (filtered.join(' / ') || '（一项都没有）'));
  }
  S.fill(S.q('.selectMenu .selectSearch'), '', '模型搜索框（清空）');
  await S.sleep(250);
  const restored = visible();
  if (restored.length !== all.length) {
    throw new Error('清空搜索后候选没恢复：' + restored.join(' / ') + '（原来是 ' + all.join(' / ') + '）');
  }
  // 点候选即填：菜单收起、#model 变成所选项。
  const beta = S.qa('.selectMenu .selectItem').find((node) => !node.hidden && S.text(node) === 'mock-beta');
  S.click(S.need(beta, '候选 mock-beta'), '候选 mock-beta');
  await S.sleep(250);
  const filled = S.q('#model').value;
  if (filled !== 'mock-beta') throw new Error('点了候选之后 #model 是「' + filled + '」，应为 mock-beta');
  if (S.dialog() || S.qa('.selectMenu .selectItem').length > 0) throw new Error('选完候选后菜单没收起');
  return (
    '把 #baseUrl 指到本地 mock（' +
    S.mockBase +
    '）后点 #model-toggle：菜单里出现 ' +
    all.join(' / ') +
    '（状态行「' +
    pulled +
    '」）；搜索框输入 beta → 只剩 ' +
    filtered.join(' / ') +
    '，清空 → 恢复 ' +
    restored.length +
    ' 项；点 mock-beta 后 #model 填成 ' +
    filled
  );
})()`,
    check: () => checkMockHit(),
  },
  {
    id: 'mcp-save',
    panel: 'mcp',
    code: `(async () => {
  const S = window.__smoke;
  S.tab('mcp');
  await S.waitFor('服务清单卡', () => S.byText('#panel-mcp button', '增加一台服务'), 15000);
  // 保存成功的标志是草稿从文件重读（「有未保存的改动」消失）；失败时红字会留着。
  const unsaved = () => S.qa('#panel-mcp .fieldHint').some((node) => S.text(node) === '有未保存的改动');
  S.click(S.byText('#panel-mcp button', '增加一台服务'), '「增加一台服务」');
  await S.waitFor('新增的服务行', () => S.q('#mcp-name-0'), 8000);
  S.fill(S.q('#mcp-name-0'), 'smoke-save', '服务名字');
  S.fill(S.q('#mcp-command-0'), 'echo', '服务命令');
  await S.sleep(150);
  if (!unsaved()) throw new Error('填完名字与命令后没有出现「有未保存的改动」');
  S.click(S.byText('#panel-mcp button', '保存并重连'), '「保存并重连」');
  // 回执慢：写完文件还要按新清单重挂（echo 起不来时也要等到那一台失败才算完），给足 45 秒。
  await S.waitFor('保存回执（有未保存的改动消失）', () => !unsaved(), 45000);
  const live = S.text(S.q('#mcp-live'));
  const panel = S.text(S.q('#panel-mcp'));
  if (panel.indexOf('sk-smoke') >= 0) throw new Error('MCP 面板里出现了密钥明文（不该回显密钥）');
  if (panel.indexOf('not-a-real') >= 0) throw new Error('MCP 面板里出现了假密钥明文（不该回显密钥）');
  const names = S.qa('#panel-mcp #mcp-name-0').map((node) => node.value);
  if (names.length !== 1 || names[0] !== 'smoke-save') {
    throw new Error('保存后清单里的行不是预期的那一台：' + JSON.stringify(names));
  }
  return (
    '新增 stdio 服务（名字 smoke-save、命令 echo）后点「保存并重连」→ 草稿从文件重读、' +
    '「有未保存的改动」消失；面板状态行「' +
    live +
    '」；面板里没有任何密钥明文（拿 sk-smoke / not-a-real 当探针搜过）'
  );
})()`,
    check: () => checkMcpSaved(),
  },
  {
    id: 'assistant-save',
    panel: 'assistant',
    code: `(async () => {
  const S = window.__smoke;
  S.tab('assistant');
  await S.waitFor(
    '通道配置卡',
    () => S.q('#assistant-channel-new') && S.byText('#panel-assistant button', '添加通道'),
    15000,
  );
  const unsaved = () => S.qa('#panel-assistant .fieldHint').some((node) => S.text(node) === '有未保存的改动');
  const rows = () => S.qa('#panel-assistant .rowItem.tall');
  const before = rows().length;
  const select = S.need(S.q('#assistant-channel-new'), '新增通道下拉 #assistant-channel-new');
  select.value = 'webhook';
  select.dispatchEvent(new Event('change', { bubbles: true }));
  S.click(S.byText('#panel-assistant button', '添加通道'), '「添加通道」');
  await S.waitFor('新增的通道行', () => rows().length === before + 1, 15000);
  if (!unsaved()) throw new Error('加完通道后没有出现「有未保存的改动」');
  S.click(S.byText('#panel-assistant button', '保存并生效'), '「保存并生效」');
  await S.waitFor('保存回执（有未保存的改动消失）', () => !unsaved(), 30000);
  const live = S.text(S.q('#assistant-live'));
  const panel = S.text(S.q('#panel-assistant'));
  if (panel.indexOf('sk-smoke') >= 0) throw new Error('助理面板里出现了密钥明文（不该回显密钥）');
  return (
    '新增一条「通用 webhook」通道（可编辑通道 ' +
    before +
    ' 行 → ' +
    (before + 1) +
    ' 行）后点「保存并生效」→ 草稿从文件重读、「有未保存的改动」消失；面板状态行「' +
    live +
    '」；面板里没有任何密钥明文'
  );
})()`,
    check: () => checkAssistantSaved(),
  },
];

/** 报告里的步骤：先全部记成未执行，跑到哪算哪（超时也能报出停在哪一步）。 */
const steps = STEP_DEFS.map((def) => ({ id: def.id, ok: false, detail: '没跑到这一步' }));

/**
 * 已经因硬超时退出过一次。
 *
 * 为什么需要这个标记：`app.exit(3)` 不是同步终止，排队中的 `executeJavaScript` 会先以
 * `Object has been destroyed` 全部 reject；步骤循环那时会「顺手」把后面每一步记成失败、
 * 写一份 fail 报告并按 1 退出，把超时的 3 盖掉。有了标记，超时之后一律不再改写结论。
 */
let timedOut = false;

/** 汇总：只给外壳三个数（跳过不算失败，也不算通过）。 */
function buildReport() {
  let pass = 0;
  let fail = 0;
  for (const step of steps) {
    if (step.ok === true) pass += 1;
    else if (step.ok !== 'skipped') fail += 1;
  }
  return { pass, fail, steps };
}

/** 控制台结论是否已经折进报告（只折一次，避免超时前后两次写盘把同一句接两遍）。 */
let consoleFolded = false;

/**
 * 把「渲染器控制台有 2 级及以上报错」折进 boot 那一步。
 *
 * 控制台报错是横跨全程的，不属于某一步；挂在 boot 上是因为它正是「页面起得来、没报错」那一条。
 * 放在写报告前折，而不是主流程末尾：超时那次写盘也要带上这个结论。
 */
function foldConsoleProblems() {
  if (consoleFolded || consoleProblems.length === 0) return;
  consoleFolded = true;
  const boot = steps[0];
  boot.ok = false;
  boot.detail =
    (boot.detail ? boot.detail + '；' : '') +
    '渲染器控制台有 ' +
    String(consoleProblems.length) +
    ' 条 2 级及以上的报错：' +
    consoleProblems.slice(0, 5).join('｜');
}

/** 写报告文件（外壳优先读它），返回同一份文本。 */
function writeReport() {
  foldConsoleProblems();
  const text = JSON.stringify(buildReport());
  try {
    writeFileSync(reportPath, text);
  } catch (error) {
    trace('report write failed: ' + (error instanceof Error ? error.message : String(error)));
  }
  return text;
}

/**
 * 跑一步：成功的返回值就是结论文案，失败保留原因并附上面板文本。
 *
 * 两步走：页内脚本负责点控件 + 读 DOM；`def.check` 在 Node 侧回读服务端/磁盘（看真值，不看界面），
 * 它抛错同样算这一步失败。
 *
 * @param win - 离屏窗口。
 * @param index - 步骤下标（与 `steps` 对齐）。
 * @returns 无。
 */
async function runStep(win, index) {
  const step = steps[index];
  const def = STEP_DEFS[index];
  trace('step ' + step.id + ' start');
  try {
    const detail = await win.webContents.executeJavaScript(def.code, true);
    // 超时之后窗口已经没了：这时的返回值不算数，结论由看门狗那份报告负责。
    if (timedOut) return;
    const note = def.check ? String(def.check()) : '';
    step.ok = true;
    step.detail = String(detail || '（没有返回结论）') + note;
    trace('step ' + step.id + ' ok ' + step.detail);
  } catch (error) {
    // 超时路径：窗口已销毁，后面的 reject 全是「Object has been destroyed」，不是断言结论。
    if (timedOut) return;
    step.ok = false;
    step.detail = '断言失败：' + (error instanceof Error ? error.message : String(error));
    trace('step ' + step.id + ' failed ' + step.detail);
    try {
      const snippet = await win.webContents.executeJavaScript(
        '(() => {' +
          '  const panel = document.getElementById(' +
          JSON.stringify('panel-' + def.panel) +
          ');' +
          '  if (!panel) return "（没有这个面板）";' +
          '  return (panel.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 240);' +
          '})()',
        true,
      );
      if (snippet) step.detail += '｜面板当前：' + String(snippet);
    } catch {
      /* 连面板都读不到就只留断言原因 */
    }
  } finally {
    // 一步失败可能留下没关的下拉或确认框：按 Esc 收掉，别让它污染下一步（步骤之间要互不影响）。
    // 超时之后窗口已经销毁，收尾没有意义（也不该往失败里再添一条）。
    if (!timedOut) {
      try {
        await win.webContents.executeJavaScript(
          '(() => {' +
            '  for (let i = 0; i < 3; i += 1) {' +
            '    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));' +
            '  }' +
            '  return true;' +
            '})()',
          true,
        );
        await settle(80);
      } catch {
        /* 收尾失败不该改变结论 */
      }
    }
  }
}

/**
 * 记忆步骤的磁盘校验：界面变空只说明 DOM 更新了，还得确认那一轮真的从 memory.json 里没了。
 *
 * 读的是外壳传进来的临时数据根（`SETTINGS_SMOKE_DATA_DIR`），与页面访问的是同一份文件。
 *
 * @returns `ok` 为 false 表示删除没落盘；`note` 是要追加到结论后面的一句话。
 */
function verifyMemoryRemoved() {
  const dir = process.env.SETTINGS_SMOKE_DATA_DIR ?? '';
  if (dir === '') return { ok: true, note: '' };
  try {
    const raw = readFileSync(join(dir, 'memory.json'), 'utf8');
    if (raw.indexOf('冒烟预置') >= 0) {
      return { ok: false, note: '；但临时数据根的 memory.json 里还留着预置的那一轮，删除没落盘' };
    }
    return { ok: true, note: '；临时数据根的 memory.json 里也确实没有那一轮了' };
  } catch {
    return { ok: true, note: '；临时数据根的 memory.json 已随空桶一起被清掉（文件不存在）' };
  }
}

/**
 * 读临时数据根里的一个 JSON 文件（磁盘回读，断言不看界面）。
 *
 * @param name - 数据根下的文件名（如 `mcp.json`）。
 * @returns 解析后的内容。
 */
function readDataFile(name) {
  const dir = process.env.SETTINGS_SMOKE_DATA_DIR ?? '';
  if (dir === '') throw new Error('没有拿到临时数据根（SETTINGS_SMOKE_DATA_DIR）');
  const file = join(dir, name);
  let raw = '';
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    throw new Error('读不到 ' + file + '：保存没有写盘？');
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(file + ' 不是合法 JSON：' + raw.slice(0, 120));
  }
}

/**
 * `models` 那一步的磁盘核对：本地 mock 的请求日志里必须有 `GET /v1/models`。
 *
 * 说明「拉取模型」打的是表单草稿里那个地址（不是已保存的），否则 mock 一条请求都收不到。
 *
 * @returns 追加到结论后面的一句话。
 */
function checkMockHit() {
  if (mockLog === '') return '；（没拿到 mock 请求日志，未核对请求是否真打到本机端点）';
  let raw = '';
  try {
    raw = readFileSync(mockLog, 'utf8');
  } catch {
    raw = '';
  }
  const lines = raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const hits = lines.filter((line) => line === 'GET /v1/models');
  if (hits.length === 0) {
    throw new Error('本地 mock 没收到 GET /v1/models（收到的是：' + (lines.join('、') || '一条都没有') + '）');
  }
  return '；本地 mock 的请求日志里有 ' + String(hits.length) + ' 条 GET /v1/models（拉取打的是表单草稿里的地址）';
}

/**
 * `mcp-save` 那一步的磁盘核对：`mcp.json` 里真有这台服务，且没有密钥段。
 *
 * @returns 追加到结论后面的一句话。
 */
function checkMcpSaved() {
  const file = readDataFile('mcp.json');
  const servers = Array.isArray(file.servers) ? file.servers : [];
  const hit = servers.find((one) => one && one.name === 'smoke-save');
  if (!hit) {
    throw new Error('mcp.json 里没有 smoke-save：' + JSON.stringify(servers.map((one) => one && one.name)));
  }
  if (hit.type !== 'stdio')
    throw new Error('mcp.json 里 smoke-save 的 type 是「' + String(hit.type) + '」，应为 stdio');
  if (hit.command !== 'echo') {
    throw new Error('mcp.json 里 smoke-save 的 command 是「' + String(hit.command) + '」，应为 echo');
  }
  if (hit.env !== undefined || hit.headers !== undefined)
    throw new Error('mcp.json 里 smoke-save 意外带了 env/headers');
  return (
    '；回读临时数据根 mcp.json：servers 里有 ' +
    JSON.stringify({ name: hit.name, type: hit.type, command: hit.command }) +
    '（没填 env/headers，文件里也没有这两个键）'
  );
}

/**
 * `assistant-save` 那一步的磁盘核对：受控密钥文件里真有这条通道，且没有写进没填的密钥。
 *
 * @returns 追加到结论后面的一句话。
 */
function checkAssistantSaved() {
  const file = readDataFile('assistant-channels.json');
  const channels = Array.isArray(file.channels) ? file.channels : [];
  const hit = channels.find((one) => one && one.id === 'webhook');
  if (!hit) {
    throw new Error(
      'assistant-channels.json 里没有 webhook 通道：' + JSON.stringify(channels.map((one) => one && one.id)),
    );
  }
  if (hit.type !== 'webhook') throw new Error('文件名里 webhook 这条的 type 是「' + String(hit.type) + '」');
  if (hit.inboundSecret !== undefined) throw new Error('没填密钥，文件里却写进了 inboundSecret');
  if (hit.outboundUrl !== undefined) throw new Error('没填出站地址，文件里却写进了 outboundUrl');
  return (
    '；回读临时数据根 assistant-channels.json：channels 里有 ' +
    JSON.stringify({ id: hit.id, type: hit.type, enabled: hit.enabled }) +
    '（没填密钥与出站地址，文件里没有 inboundSecret / outboundUrl）'
  );
}

/** 主流程：开窗、加载、逐步跑、写报告、按结果退出。 */
async function main() {
  app.disableHardwareAcceleration();
  trace('start url=' + url);

  // 硬超时：任何一步卡住（渲染进程无响应、页面不再回话）都必须在这之内退出，绝不留进程。
  const watchdog = setTimeout(() => {
    // 先立标记再退出：`app.exit(3)` 不是同步终止，排队中的步骤会在这之后继续跑完，
    // 它们看到标记就不再改写结论（否则会用一份 fail 报告 + 退出码 1 盖掉超时）。
    timedOut = true;
    trace('timeout ' + String(budgetMs) + 'ms');
    for (const step of steps) {
      if (step.ok !== true) step.detail = '超时，没跑完';
    }
    const text = writeReport();
    console.error('[settings-smoke-main] 硬超时（' + String(budgetMs) + 'ms），按 3 退出');
    // stdout 可能被吞，报告文件才是外壳的首选来源；这条 console.log 只是兜底。
    console.log(text);
    app.exit(3);
  }, budgetMs);

  await app.whenReady();
  trace('ready');
  const win = new BrowserWindow({ width, height, show: false, webPreferences: { offscreen: true } });
  win.webContents.on('console-message', captureConsole);
  win.webContents.on('render-process-gone', (_event, details) => trace('render-gone ' + JSON.stringify(details)));
  win.webContents.on('unresponsive', () => trace('unresponsive'));
  win.webContents.on('did-fail-load', (_event, code, description) =>
    trace('did-fail-load ' + String(code) + ' ' + String(description)),
  );
  await win.loadURL(url);
  trace('loaded');
  // 首屏要拉一批只读数据：给页面一点时间把九宫格画出来（每一步自己也会等到位）。
  await settle(1200);
  await win.webContents.executeJavaScript(HELPER_CODE, true);
  // 运行期常量注入页面：令牌（回读服务端用同一个头）与本地 mock 的 `/v1` 基址（拉取模型那一步填表单）。
  await win.webContents.executeJavaScript(
    '(() => { const S = window.__smoke; S.token = ' +
      JSON.stringify(token) +
      '; S.mockBase = ' +
      JSON.stringify(mockBase) +
      '; return true; })()',
    true,
  );
  trace('helper installed token=' + (token === '' ? '（空）' : '已注入') + ' mockBase=' + mockBase);

  for (let index = 0; index < STEP_DEFS.length; index += 1) {
    // 已经超时：别再往一个销毁了的窗口上发脚本，也别再改结论（退出码归看门狗那份 3）。
    if (timedOut) return;
    await runStep(win, index);
  }
  if (timedOut) return;

  // 记忆那一步额外验一次磁盘：界面变空只证明 DOM 重画了，删除还得真的写回 memory.json。
  const memoryIndex = STEP_DEFS.findIndex((def) => def.id === 'memory');
  const memoryStep = memoryIndex >= 0 ? steps[memoryIndex] : null;
  if (memoryStep && memoryStep.ok === true) {
    const verdict = verifyMemoryRemoved();
    memoryStep.detail += verdict.note;
    if (!verdict.ok) memoryStep.ok = false;
  }

  // 控制台报错是横跨全程的：收齐后记在 boot 这一步上（它是「页面起得来、没报错」的那条）。
  // 先折再统计，退出码才与写出去的报告一致。
  foldConsoleProblems();
  const report = buildReport();
  const text = writeReport();
  trace('done pass=' + String(report.pass) + ' fail=' + String(report.fail));
  console.log(text);
  clearTimeout(watchdog);
  app.exit(report.fail === 0 ? 0 : 1);
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  trace('ERR ' + message);
  console.error('[settings-smoke-main] 起不来：' + message);
  // 起不来（页面没加载、helper 注入失败、窗口建不起来）= 2，与「有步骤失败 = 1」分开。
  app.exit(2);
});
