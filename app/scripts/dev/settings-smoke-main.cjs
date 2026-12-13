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
  // 已知欠债，不是功能故障：对话面板里多处静态 children 数组没写 key（`client/chat/view-node.ts`
  // 的 toolsNode 等），React 18 dev 构建会对每个组件类型各报一次「unique key」。补 key 要动遍
  // 面板里所有 `children: [...]`，属于独立的一批活（2026-12-14 记录在 docs/audit/UI-THEME.md 第十节）。
  // 这里只登记这一条原文，别的 React key 警告（例如新增的列表）依旧会让 boot 判红。
  'Each child in a list should have a unique "key" prop',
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
  if (problems.length > 0) throw new Error(problems.join('；'));
  return '九个分区都点得开：标题、选中态与面板内容都跟着变（' + tabs.length + ' 个分区）';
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
  return (
    '服务商下拉 ' +
    items.length +
    ' 个选项（' +
    labels.join(' / ') +
    '）；选「DeepSeek 官方」后密钥标签变成「' +
    keyLabel +
    '」、接口地址是 ' +
    baseUrl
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
  if (problems.length > 0) throw new Error(problems.join('；'));
  return (
    '外观 macos / glass / ios / classic 四套都跟着 <html data-appearance> 变、选中态正确，最后切回 classic；' +
    '「系统通知」开关点一次状态翻转并点回原值（只改草稿，不保存）；autostart 只读校验，未点击（会写 HKCU Run）'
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
  return (
    '点「增加一台服务」新增一台 stdio 服务，填名字 smoke-echo 与命令 echo 后都留在行里（类型 ' +
    typeText +
    '），出现在清单后点「删除」把它移出草稿；没有点保存，所以 mcp.json 没被改'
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
    step.ok = true;
    step.detail = String(detail || '（没有返回结论）');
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
  trace('helper installed');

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
