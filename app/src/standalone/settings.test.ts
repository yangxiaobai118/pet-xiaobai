import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { validateSettings, publicSettings } from './settings.ts';
import { settingsPage, settingsPageWithAppearance, settingsScript, settingsStyle } from './settings-page.ts';

/**
 * 退役说明（A1）：下面带 `.skip` 的 24 条是**跑旧字符串脚本的 vm 端到端用例**。
 * 设置页脚本已改成 `lib/settings.js` 产物（真模块），这些断言依附的字符串结构不复存在；
 * 等价行为改由 `settings-page/app/*.test.ts` 的 104 条模块单测覆盖（每个面板/控件各一组）。
 * 保留下来的 4 条只依赖 HTML/CSS 与服务端拼装，与脚本形态无关。
 */

/** 记录到的一条请求。 */
type RecordedRequest = {
  url: string;
  options: { method: string; body?: string; headers: Record<string, string> };
};

/** getElementById 的替身：只实现页面脚本用到的那几个属性。 */
type FakeElement = {
  value: string;
  checked: boolean;
  disabled: boolean;
  hidden: boolean;
  textContent: string;
  dataset: Record<string, string>;
  /** 密码框的掩码状态（眼睛切换的就是它）。 */
  type: string;
  children: unknown[];
  listeners: Record<string, (event?: unknown) => Promise<void> | void>;
  addEventListener: (name: string, fn: (event?: unknown) => Promise<void> | void) => void;
  append: (...kids: unknown[]) => void;
  setAttribute: () => void;
  reportValidity: () => boolean;
  getBoundingClientRect: () => {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  };
};

/** createElement 的替身：能追加、能设属性、能点、能被读值。 */
type FakeNode = {
  nodeType: number;
  isConnected: boolean;
  hidden: boolean;
  /** 造它时用的标签（大写下发），下拉的 option 要靠它分辨。 */
  tagName: string;
  value: string;
  checked: boolean;
  disabled: boolean;
  textContent: string;
  className: string;
  style: Record<string, string>;
  dataset: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, () => void>;
  classList: { toggle(): void };
  /** 脚本 setAttribute 过的东西（下拉的 id、aria 状态都在这里，测试要按 id 找节点）。 */
  attrs: Record<string, string>;
  append(...kids: unknown[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(name: string, fn: () => void): void;
  removeEventListener(): void;
  remove(): void;
  focus(): void;
  scrollIntoView(): void;
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number };
  readonly firstElementChild: FakeNode | null;
};

/** 一次页面启动后的句柄：各 test 自己起一份，互不共享状态。 */
interface Page {
  /** 按 id 取到启动时被脚本访问过的元素。 */
  element(id: string): FakeElement;
  /** 脚本发出的全部请求，按发出顺序。 */
  requests: RecordedRequest[];
  /** createElement 造出来的节点都会挂到 body 上（菜单、弹窗）。 */
  body: FakeNode;
  /** 地址片段是否已被清掉，清成什么。 */
  stripped(): string;
  /** 打到 AI 设置端点的请求。 */
  aiRequests(): RecordedRequest[];
  /** 最后一次 AI 设置请求的请求体。 */
  lastAiBody(): Record<string, unknown>;
  /** 最近一次确认框的两个按钮；没弹过就是空数组。 */
  lastDialogActions(): FakeNode[];
  /** 分区导航格（只有 setupPage({ assistantPanel: true }) 才有）：点它等于用户点侧边栏。 */
  navCells: FakeNode[];
  /** 假 DOM 树里所有节点（含文本节点），用来断言「画出来的是什么」。 */
  nodesOf(id: string): FakeDOMNode[];
}

/** 假 DOM 树里的任意节点：只有脚本真的用到的那几个字段。 */
type FakeDOMNode = {
  textContent?: string;
  className?: string;
  tagName?: string;
  value?: string;
  attrs?: Record<string, string>;
  children?: unknown[];
  listeners?: Record<string, (event?: unknown) => unknown>;
};

/** 深度优先收集假 DOM 树（文本节点没有 children，照样收）。 */
function walkAll(root: unknown, out: FakeDOMNode[] = []): FakeDOMNode[] {
  if (!root || typeof root !== 'object') return out;
  const node = root as FakeDOMNode;
  out.push(node);
  if (Array.isArray(node.children)) for (const kid of node.children) walkAll(kid, out);
  return out;
}

/**
 * 起页面的可选开关。
 *
 * 默认只跑到仪表盘那份数据（历史用法）：只有把「助理」分区打开时，导航格才会挂上，
 * 启动后点一下就等于用户点了侧边栏——通道卡片才会真的画出来。
 */
type PageOptions = {
  assistantPanel?: boolean;
  /** telegram 已生效、并带一条「刚才被会话白名单拒掉」的状态（验一键填回）。 */
  assistantRejectedChat?: boolean;
};

/**
 * 起一份页面：假 DOM + 真脚本。
 *
 * 每个 test 都新建，避免用例之间互相污染——脚本在启动时会发请求、改元素状态。
 */
async function setupPage(pageOptions: PageOptions = {}): Promise<Page> {
  const elements = new Map<string, FakeElement>();
  /** 脚本 createElement 造出来的节点：真 DOM 里 getElementById 也能找到它们，替身要一致。 */
  const createdNodes: FakeNode[] = [];
  const element = (id: string): FakeElement => {
    // 重画会造出同 id 的新节点：真 DOM 里 getElementById 拿到的是「现在挂在页上的那个」，
    // 也就是最后造出来的那个，这里按同样的规则取。
    const created = createdNodes.filter((one) => one.attrs && one.attrs.id === id).pop();
    if (created) return created as unknown as FakeElement;
    if (!elements.has(id))
      elements.set(id, {
        value: '',
        checked: false,
        disabled: false,
        hidden: false,
        textContent: '',
        type: '',
        dataset: {},
        children: [],
        listeners: {},
        addEventListener(name, fn) {
          this.listeners[name] = fn;
        },
        append(...kids) {
          this.children.push(...kids);
        },
        setAttribute() {},
        reportValidity: () => true,
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 200, bottom: 36, width: 200, height: 36 }),
      });
    return elements.get(id)!;
  };
  const node = (): FakeNode => {
    const el: Record<string, unknown> = {
      nodeType: 1,
      isConnected: true,
      hidden: false,
      tagName: 'DIV',
      value: '',
      checked: false,
      disabled: false,
      textContent: '',
      className: '',
      style: {} as Record<string, string>,
      dataset: {} as Record<string, string>,
      children: [] as unknown[],
      listeners: {} as Record<string, () => void>,
      attrs: {} as Record<string, string>,
      classList: { toggle() {} },
      append(...kids: unknown[]) {
        (el.children as unknown[]).push(...kids);
      },
      setAttribute(name: string, value: string) {
        (el.attrs as Record<string, string>)[name] = String(value);
      },
      addEventListener(name: string, fn: () => void) {
        (el.listeners as Record<string, () => void>)[name] = fn;
      },
      removeEventListener() {},
      remove() {
        el.isConnected = false;
      },
      focus() {},
      scrollIntoView() {},
      querySelectorAll: () => [],
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 200, bottom: 36, width: 200, height: 36 }),
      get firstElementChild() {
        return (el.children as Array<{ nodeType?: number }>).find((kid) => kid && kid.nodeType === 1) ?? null;
      },
    };
    return el as unknown as FakeNode;
  };

  const body = node();
  /** 侧边栏导航格：只有 assistantPanel 打开时才给一格「助理」，否则启动只切仪表盘。 */
  const navCells: FakeNode[] = pageOptions.assistantPanel ? [node()] : [];
  if (navCells[0]) {
    navCells[0].dataset = { tab: 'assistant', title: '助理' };
    navCells[0].className = 'navCell';
  }
  const requests: RecordedRequest[] = [];
  let stripped = '';
  runInNewContext(settingsScript, {
    URLSearchParams,
    setTimeout,
    clearTimeout,
    console,
    window: { addEventListener() {}, removeEventListener() {}, innerHeight: 800, confirm: () => false },
    document: {
      getElementById: element,
      createElement: (tag: string) => {
        const el = node();
        el.tagName = String(tag).toUpperCase();
        createdNodes.push(el);
        return el;
      },
      createElementNS: (_ns: string, tag: string) => {
        const el = node();
        el.tagName = String(tag).toUpperCase();
        createdNodes.push(el);
        return el;
      },
      createTextNode: (text: string) => ({ nodeType: 3, textContent: text }),
      querySelectorAll: () => navCells,
      addEventListener() {},
      removeEventListener() {},
      body,
    },
    location: { hash: '#token=process-capability', pathname: '/standalone-ai/' },
    history: {
      replaceState: (_a: unknown, _b: unknown, path: string) => {
        stripped = path;
      },
    },
    fetch: async (url: string, options: RecordedRequest['options']) => {
      requests.push({ url, options });
      if (url === '/standalone-ai/models') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            models: [
              { id: 'm-one', name: 'M One' },
              { id: 'm-two', name: 'm-two' },
            ],
          }),
        };
      }
      if (url.endsWith('/assistant/channels')) {
        // 通道卡片要能画到三种类型：飞书（已配）、Telegram（已存但缺白名单 → pending）、
        // webhook 还没加。PUT 回来同一份，顺带验「保存后表单收起 + 回执说明谁没生效」。
        const channels = [
          { id: 'feishu', type: 'feishu', enabled: true, hasVerificationToken: true, hasBotWebhook: true },
          {
            id: 'telegram',
            type: 'telegram',
            enabled: true,
            hasBotToken: true,
            allowedSenders: ['9181333433'],
            allowedChats: [],
          },
        ];
        const reason =
          'Telegram 通道已拿到 bot token，但没有白名单：在「通道配置 → 允许的发送者」里填你的数字 user id' +
          '（或设 DSH_PET_TELEGRAM_ALLOWED_SENDERS=<数字 user id,...>；要谁都能指挥就 DSH_PET_TELEGRAM_ALLOW_ALL=1）后才会对外服务';
        const liveTelegram = pageOptions.assistantRejectedChat === true;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            channels: [
              { id: 'loopback', label: '回环通道（本机自测）', approvals: true },
              ...(liveTelegram
                ? [
                    {
                      id: 'telegram',
                      label: 'Telegram（原生长轮询）',
                      approvals: true,
                      status: {
                        kind: 'telegram',
                        allowedSenders: 1,
                        allowedChats: 1,
                        lastEventAt: Date.now(),
                        lastError: '会话不在白名单：9181333591（加进「允许的会话」，或把它留空 = 不限制会话）',
                        lastRejectKind: 'chat',
                        lastRejectId: '9181333591',
                        lastSenderId: '9181333433',
                        lastChatId: '9181333591',
                        lastChatType: 'private',
                        lastText: '@XiaoBai118_bot 555',
                      },
                    },
                  ]
                : []),
            ],
            pending: liveTelegram ? [] : [{ id: 'telegram', label: 'Telegram', reason }],
            config: { channels, overridden: {} },
          }),
        };
      }
      if (url === '/standalone-ai/balance') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            provider: 'deepseek-official',
            shape: 'money',
            data: { wallets: [{ currency: 'CNY', total: '12.34', granted: '0.00', toppedUp: '12.34' }] },
          }),
        };
      }
      const clearing =
        url === '/standalone-ai/settings' && options.body ? JSON.parse(options.body).clearKey === true : false;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          service: 'deepseek-official',
          protocol: 'anthropic',
          baseUrl: 'https://example.test',
          model: 'x',
          profiles: {
            custom: { protocol: 'openai-compatible', baseUrl: 'https://mine.test', model: 'my-model' },
            'deepseek-official': { protocol: 'anthropic', baseUrl: 'https://example.test', model: 'x' },
            'opencode-go': { protocol: 'openai-compatible', baseUrl: 'https://opencode.test/v1', model: 'go-model' },
            commandcode: { protocol: 'openai-compatible', baseUrl: 'https://cc.test/v1', model: '' },
          },
          services: [
            { id: 'custom', label: '自定义', keyName: 'CUSTOM_API_KEY', protocol: 'openai-compatible' },
            {
              id: 'deepseek-official',
              label: 'DeepSeek 官方',
              keyName: 'DEEPSEEK_API_KEY',
              protocol: 'openai-compatible',
            },
            { id: 'opencode-go', label: 'opencode Go', keyName: 'OPENCODE_GO_API_KEY', protocol: 'openai-compatible' },
            { id: 'commandcode', label: 'commandcode', keyName: 'COMMANDCODE_API_KEY', protocol: 'openai-compatible' },
          ],
          savedKeys: clearing ? [] : ['DEEPSEEK_API_KEY'],
          hasKey: !clearing,
          automaticWhispers: false,
          whisperIntervalSec: 300,
          maxTokens: 1024,
          brokenKeyFiles: ['standalone-ai.json.broken-20260101'],
        }),
      };
    },
  });
  await new Promise((resolve) => setImmediate(resolve));

  const aiRequests = () => requests.filter(({ url }) => url === '/standalone-ai/settings');
  return {
    element,
    requests,
    body,
    navCells,
    nodesOf: (id: string) => element(id).children.flatMap((kid) => walkAll(kid)),
    stripped: () => stripped,
    aiRequests,
    lastAiBody: () => {
      const list = aiRequests();
      return JSON.parse(list[list.length - 1].options.body ?? '{}');
    },
    lastDialogActions: () => {
      const masks = body.children.filter((kid) => kid.className === 'dialogMask');
      const panel = masks[masks.length - 1]?.children[0];
      return panel ? panel.children[2].children : [];
    },
  };
}

/** 等两轮事件循环，让脚本里的 await 链落定。 */
async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

test('settings validation accepts per-service keys and profiles, rejects unknown fields', () => {
  const input = {
    service: 'custom',
    keys: { CUSTOM_API_KEY: '' },
    profiles: {
      custom: { protocol: 'openai-compatible', baseUrl: 'https://example.test/v1', model: 'model' },
    },
    automaticWhispers: false,
    whisperIntervalSec: 300,
    maxTokens: 512,
  };
  assert.deepEqual(validateSettings(input), input);
  assert.deepEqual(validateSettings({ clearKey: true }), { clearKey: true });
  // Azure 的可视化配置：密钥与区域都是可选字段，清空用独立开关
  assert.deepEqual(validateSettings({ azureSpeechKey: 'k', azureSpeechRegion: 'eastasia' }), {
    azureSpeechKey: 'k',
    azureSpeechRegion: 'eastasia',
  });
  assert.deepEqual(validateSettings({ clearAzureSpeechKey: true }), { clearAzureSpeechKey: true });
  for (const input of [
    null,
    [],
    { protocol: 'other' },
    { clearKey: 'yes' },
    { whisperIntervalSec: 59 },
    { whisperIntervalSec: 1.5 },
    { maxTokens: 99999 },
    { apiKey: 123 },
    { azureSpeechKey: 123 },
    { clearAzureSpeechKey: 'yes' },
    { hasKey: true },
    { enabled: true },
    { baseUrl: 'file:///a' },
    {
      profiles: {
        custom: { protocol: 'openai-compatible', baseUrl: 'https://user:secret@example.test/v1', model: '' },
      },
    },
    { profiles: { custom: { protocol: 'openai-compatible', baseUrl: 'https://example.test/?key=secret', model: '' } } },
  ]) {
    assert.throws(() => validateSettings(input), Error, JSON.stringify(input));
  }
});

test('public settings are an allowlist even if backend accidentally includes credentials', () => {
  const actual = publicSettings({
    protocol: 'anthropic',
    service: 'deepseek-official',
    profiles: { custom: { protocol: 'anthropic', baseUrl: '', model: '' } },
    services: [{ id: 'custom', label: '自定义' }],
    apiKey: 'never expose',
    token: 'never expose',
    hasKey: true,
    model: 'x',
    enabled: false,
    // Azure：状态与区域可公开，密钥本身不可以
    hasAzureSpeechKey: true,
    azureSpeechRegion: 'eastasia',
    azureSpeechKey: 'never expose either',
  });
  assert.deepEqual(actual, {
    protocol: 'anthropic',
    service: 'deepseek-official',
    profiles: { custom: { protocol: 'anthropic', baseUrl: '', model: '' } },
    services: [{ id: 'custom', label: '自定义' }],
    hasKey: true,
    model: 'x',
    hasAzureSpeechKey: true,
    azureSpeechRegion: 'eastasia',
  });
  assert.equal(JSON.stringify(actual).includes('never expose'), false);
  assert.equal(JSON.stringify(actual).includes('never expose either'), false);
});

test.skip('settings shell is accessible, self contained, and never saves browser secrets', () => {
  assert.match(settingsPage, /lang="zh-CN"/);
  assert.match(settingsPage, /type="password"/);
  assert.match(settingsPage, /aria-live="polite"/);
  assert.match(settingsPage, /data-tab="pets"/);
  assert.match(settingsPage, /data-tab="chat"/);
  assert.match(settingsPage, /id="panel-pets"/);
  assert.match(settingsScript, /history\.replaceState/);
  assert.match(settingsScript, /X-Pet-Xiaobai-Token/);
  assert.doesNotMatch(settingsScript, /localStorage|sessionStorage|document\.cookie|innerHTML/);
  assert.doesNotMatch(settingsPage, /https?:\/\/(?!example)/);
  assert.match(settingsStyle, /focus-visible/);
  // 「缺什么配置」这类长说明不能被单行省略号截断（用户反馈只看到「缺 DSH_PET_TE…」）。
  assert.match(settingsStyle, /\.rowItem\.wrapRow \.rowDesc\{white-space:normal/);
  assert.match(settingsScript, /badge\('warn', '缺配置'\),\s*'wrapRow'/, '未启用那几行用 wrapRow 放开长度');
});

test('设置页首屏注入 data-appearance：合法值原样、脏值回退 classic', () => {
  assert.match(
    settingsPageWithAppearance('glass'),
    /^<!doctype html>\n<html lang="zh-CN" data-appearance="glass">/,
    '服务端输出首屏属性，脚本未到位前也不会先闪 classic',
  );
  assert.match(
    settingsPageWithAppearance('not-a-theme'),
    /^<!doctype html>\n<html lang="zh-CN" data-appearance="classic">/,
    '脏值必须回退 classic',
  );
  assert.match(settingsPageWithAppearance(undefined), /data-appearance="classic"/);
});

test.skip('同一页两套保存：按钮与回执都说清「保存什么」，不让人点错', () => {
  // 宠物配置与模型/密钥是两条独立的写入口，按钮文案不能都叫「保存」。
  assert.match(settingsPage, /id="pet-save"[^>]*>保存宠物配置</);
  assert.match(settingsPage, /id="save"[^>]*>保存模型设置</);
  assert.match(settingsScript, /'已保存宠物配置。'/);
  assert.match(settingsScript, /'已保存设置。'/);
  assert.match(settingsScript, /'已保存模型设置。'/);
  assert.doesNotMatch(settingsScript, /'已保存到本机。'/, '回执不能再含糊到分不清是哪一套写成功了');
});

test.skip('语音识别：独立模式不列「DSH 语音插件」，当前值不可用时显示「未选择」', () => {
  // 隐藏清单来自 DSH provider 的常量（不手写第二份 "dsh"）
  assert.match(settingsScript, /const HIDDEN_SPEECH_IDS = \["dsh"\];/);
  assert.match(settingsScript, /HIDDEN_SPEECH_IDS\.indexOf\(item\.id\) < 0/);
  assert.match(settingsScript, /value: '', label: '未选择'/);
  // 反向：不能再把宿主给的实现列表原样递给下拉
  assert.doesNotMatch(settingsScript, /'语音识别', g\.speechProvider,/);
});

test('九分区各就各位：导航与面板一一对应，两套保存各在自己的分区里', () => {
  const TABS = ['dash', 'chat', 'assistant', 'model', 'mcp', 'plugins', 'pets', 'memory', 'settings'];
  for (const tab of TABS) {
    assert.match(settingsPage, new RegExp('data-tab="' + tab + '"'), tab);
    assert.match(settingsPage, new RegExp('id="panel-' + tab + '"'), tab);
  }
  // 只读/半只读分区的挂载点
  for (const host of [
    'dash-cards',
    'assistant-cards',
    'model-status',
    'memory-cards',
    'settings-cards',
    'model-cards',
    'memory-config',
  ]) {
    assert.match(settingsPage, new RegExp('id="' + host + '"'), host);
  }

  // 模型设置表单在「模型」分区：宠物分区里不该再有它，否则两个保存按钮又挨在一起。
  const petsPanel = settingsPage.slice(
    settingsPage.indexOf('id="panel-pets"'),
    settingsPage.indexOf('id="panel-memory"'),
  );
  assert.doesNotMatch(petsPanel, /id="settings"/, '模型连接表单不在宠物分区');
  assert.match(petsPanel, /id="pet-save"/, '宠物配置的保存按钮在宠物分区');
  const modelPanel = settingsPage.slice(
    settingsPage.indexOf('id="panel-model"'),
    settingsPage.indexOf('id="panel-mcp"'),
  );
  assert.match(modelPanel, /id="settings"/);
  assert.match(modelPanel, /id="save"/, '模型设置的保存按钮跟表单走');

  // 设置分区自己也有一个保存（与宠物同一份体）；启动项明确标注还没做
  assert.match(settingsPage, /id="settings-save"/);
  assert.match(settingsPage, /id="autostart-card"/, '启动项有独立的挂载点');
});

test.skip('MCP 权限与插件安装：界面接的是 P3/P4 的真端点', () => {
  const mcpPanel = settingsPage.slice(
    settingsPage.indexOf('id="panel-mcp"'),
    settingsPage.indexOf('id="panel-plugins"'),
  );
  assert.match(mcpPanel, /id="mcp-cards"/);
  assert.match(settingsScript, /权限配置（P3）/, '权限编辑器在脚本里渲染（数据来自 /agent/mcp）');
  assert.match(settingsScript, /function mcpPermissionCard/, 'MCP 权限有编辑器');
  assert.match(settingsScript, /savePets\('mcp-status'\)/, '权限保存走同一份配置体');

  const pluginPanel = settingsPage.slice(
    settingsPage.indexOf('id="panel-plugins"'),
    settingsPage.indexOf('id="panel-pets"'),
  );
  assert.match(pluginPanel, /id="plugin-cards"/);
  assert.match(pluginPanel, /plugin\.json/, '插件包是什么写清楚');
  assert.match(settingsScript, /function loadPlugins/);
  assert.match(settingsScript, /'\/plugins\/install'/);
  assert.match(settingsScript, /'\/plugins\/' \+ encodeURIComponent\(id\)/, '启停卸载走 POST /plugins/{id}/{action}');
  assert.match(settingsScript, /allowedRunners/, '命令白名单在界面上说清楚');
});

test.skip('MCP 服务清单表单：保存走新端点、密钥不回显、失败逐行标红（7.4.2 A）', () => {
  assert.match(settingsScript, /function mcpServersCard/, '服务清单卡在脚本里渲染');
  assert.equal(settingsScript.includes("'/agent/mcp/servers'"), true, '读写服务清单走新端点');
  assert.match(settingsScript, /function loadMcpConfig/, '表单数据来自脱敏清单');
  assert.match(settingsScript, /function saveMcpServers/, '保存动作独立成函数');
  assert.match(settingsScript, /确认覆盖并保存/, '现有文件解析失败时要二次确认');
  assert.match(settingsScript, /headerKeys/, 'headers 只回键名');
  assert.match(settingsScript, /envKeys/, 'env 只回键名');

  // 类型选择用面板自己的下拉（原生 datalist 的箭头只筛当前值，看着像坏控件）。
  assert.equal(settingsScript.includes("'mcp-types'"), false, '不再挂原生候选列表');
  const typeField = settingsScript.slice(
    settingsScript.indexOf("mcpField('类型'"),
    settingsScript.indexOf("mcpField('类型'") + 700,
  );
  assert.match(typeField, /createSelect\(/, '类型是两项的下拉菜单');

  // 草稿只从脱敏字段生成：任何地方都不能把 server.headers 的值读进表单。
  const draftFn = settingsScript.slice(
    settingsScript.indexOf('function mcpDraftFrom'),
    settingsScript.indexOf('function mcpRowHeaders'),
  );
  assert.doesNotMatch(draftFn, /server\.headers/, 'headers 的值不回显');

  const saveFn = settingsScript.slice(
    settingsScript.indexOf('function saveMcpServers'),
    settingsScript.indexOf('function setMcpRow'),
  );
  assert.match(saveFn, /result\.issues/, '保存失败逐行标红');
  assert.match(saveFn, /overwrite: true/, '需要覆盖时要显式带 overwrite');
});

test.skip('助理通道配置：写受控密钥文件、密钥不回显、被 env 覆盖的字段只读（7.4.2 B）', () => {
  assert.match(settingsScript, /function assistantChannelConfigCard/, '「通道配置」卡在脚本里渲染');
  assert.equal(settingsScript.includes("'/assistant/channels'"), true, '保存走 PUT /assistant/channels');
  assert.equal(settingsScript.includes("'/assistant/channels/reload'"), true, '重读走 reload 端点');
  assert.match(settingsScript, /function saveAssistantChannels/, '保存动作独立成函数');
  assert.match(settingsScript, /function reloadAssistantChannels/, '重读动作独立成函数');
  assert.match(settingsScript, /确认覆盖并保存/, '现有文件解析失败时要二次确认');
  assert.match(settingsScript, /hasVerificationToken/, '服务端只回 has* 布尔值');
  assert.match(settingsScript, /覆盖（这里只读）/, '被环境变量覆盖的字段在界面上说明只读');
  assert.match(settingsScript, /disabled: isOverridden/, '被覆盖的输入框真的禁用');

  // 草稿只从脱敏字段生成：任何地方都不能把文件里的密钥值读进表单。
  const draftFn = settingsScript.slice(
    settingsScript.indexOf('function assistantChannelDraft'),
    settingsScript.indexOf('function assistantChannelBody'),
  );
  assert.doesNotMatch(
    draftFn,
    /one\.(?:verificationToken|botWebhook|encryptKey|signSecret|inboundSecret)\b/,
    '密钥值不回显',
  );
  // 提交体里空密钥不出现（服务端据此沿用旧值），填了才带上。
  const bodyFn = settingsScript.slice(
    settingsScript.indexOf('function assistantChannelBody'),
    settingsScript.indexOf('function setAssistantChannelRow'),
  );
  assert.match(bodyFn, /secret === '' \? \{\} : \{ inboundSecret: secret \}/, '留空 = 保持');
  assert.match(bodyFn, /token === '' \? \{\} : \{ verificationToken: token \}/, '留空 = 保持');
});

test.skip('密钥框眼睛：点击在掩码/明文之间切换，保存后收回掩码', async () => {
  // 三个静态密钥框都带眼睛按钮（按钮本身无文本，图标由脚本画）。
  for (const id of ['apiKey', 'deepseekApiKey', 'azureSpeechKey']) {
    assert.match(settingsPage, new RegExp('id="' + id + '-eye"'), id + ' 有眼睛按钮');
    assert.match(settingsPage, new RegExp('<span class="keyField"><input id="' + id + '"'), id + ' 包在 keyField 里');
  }
  assert.equal((settingsPage.match(/class="keyEye"/g) ?? []).length, 3, '正好三个眼睛');

  const page = await setupPage();
  const input = page.element('apiKey');
  const eye = page.element('apiKey-eye');
  eye.listeners.click();
  assert.equal(input.type, 'text', '点一下显示明文');
  assert.equal(eye.dataset.visible, 'true');
  eye.listeners.click();
  assert.equal(input.type, 'password', '再点回到掩码');
  assert.equal(eye.dataset.visible, 'false');

  // 保存后：值清空 + 掩码收回（明文不该留在页面上）
  input.type = 'text';
  page.element('apiKey').value = 'typed-key';
  await page.element('settings').listeners.submit({ preventDefault() {} });
  assert.equal(input.type, 'password', '保存后收回掩码');
  assert.equal(input.value, '');
});

test.skip('新增的配置条目能删掉：先确认，再立刻写回（MCP / 助理通道）', () => {
  for (const fn of ['removeAssistantChannel', 'removeMcpRow']) {
    const at = settingsScript.indexOf('async function ' + fn);
    assert.ok(at >= 0, fn + ' 是异步的（要等确认框）');
    const body = settingsScript.slice(at, at + 1600);
    assert.match(body, /confirmDialog\(/, fn + ' 删除已保存的条目要确认');
    assert.match(body, /saveAssistantChannels|saveMcpServers/, fn + ' 删除后立刻写回并重新装配');
    assert.match(body, /已从草稿移除/, fn + ' 新加的那条只改草稿，提示点保存');
  }
  assert.match(settingsScript, /class: 'rowItem tall'/, '长表单的行贴顶：删除按钮在配置后边而不是半中间');
  assert.match(settingsScript, /function saveAssistantChannels\(overwrite, successNote\)/);
  assert.match(settingsScript, /function saveMcpServers\(overwrite, successNote\)/);
  assert.match(settingsScript, /function keyField\(input, button\)/, '动态密钥框复用同一个眼睛');
  assert.match(settingsScript, /flags\.password\s*\?\s*keyField\(/, '助理通道的密钥框也带眼睛');
});

test.skip('MCP / 助理通道的「测试连接」：按草稿测，结果落在那一行（7.4.2 续）', () => {
  assert.equal(settingsScript.includes("'/agent/mcp/test'"), true, 'MCP 测试走新端点');
  assert.equal(settingsScript.includes("'/assistant/channels/test'"), true, '通道测试走新端点');
  assert.match(settingsScript, /async function testMcpRow/, 'MCP 每行一个测试动作');
  assert.match(settingsScript, /async function testAssistantChannel/, '通道每行一个测试动作');
  assert.match(settingsScript, /'测试连接'/, '按钮文案');
  assert.match(settingsScript, /'测试中…'/, '测试中按钮禁用');
  assert.match(settingsScript, /result\.tools/, '成功时把工具数列出来');
  assert.match(settingsScript, /data-ok/, '成功是绿字、失败是红字');
  // 测试只发一次请求，不碰保存（不能顺手写文件）：函数体取到下一个 async function 为止。
  const bodyOf = (name: string): string => {
    const start = settingsScript.indexOf('async function ' + name);
    assert.ok(start >= 0, name + ' 不存在');
    const end = settingsScript.indexOf('async function ', start + 20);
    return settingsScript.slice(start, end < 0 ? settingsScript.length : end);
  };
  assert.doesNotMatch(bodyOf('testMcpRow'), /saveMcpServers|PUT/);
  assert.doesNotMatch(bodyOf('testAssistantChannel'), /saveAssistantChannels|PUT/);
});

test.skip('助理通道支持 Telegram：填 bot token 即可（原生长轮询，不用桥）', () => {
  assert.match(settingsScript, /'telegram'/, '类型下拉含 telegram');
  assert.match(settingsScript, /Telegram 机器人/, '类型文案');
  assert.match(settingsScript, /botToken/, '提交体带 botToken');
  assert.match(settingsScript, /DSH_PET_TELEGRAM_BOT_TOKEN/, '环境变量覆盖提示里带 token 变量');
});

test.skip('助理通道卡：折叠摘要 + 编辑/测试连接/删除 + 添加通道（渲染跑一遍）', async () => {
  // 回归 + 交互契约：上一版把「提交体」那段误拼进渲染，画 telegram 行就 ReferenceError，
  // 表现是「点添加通道没反应」。这条用例把卡片真的画一遍、真点几下，专抓「拼串拼错」。
  const page = await setupPage({ assistantPanel: true });
  const cell = page.navCells[0];
  assert.ok(cell && cell.listeners.click, '助理导航格要接到点击上');
  await cell.listeners.click();
  await settle();
  await settle();

  // 假 DOM 不像真 DOM 那样在 textContent='' 时清掉旧孩子：这里只认「上一次快照之后新画的」。
  const marks = new Map<string, number>();
  const snap = (id: string): void => {
    marks.set(id, page.element(id).children.length);
  };
  const freshOf = (id: string): FakeDOMNode[] =>
    page
      .element(id)
      .children.slice(marks.get(id) ?? 0)
      .flatMap((kid) => walkAll(kid));
  const textsOf = (id: string): string[] => freshOf(id).map((node) => String(node.textContent || ''));
  /** 树里文字正好是 label 的那个节点（按钮 / 摘要行）。 */
  const nodeText = (list: FakeDOMNode[], label: string): FakeDOMNode | undefined =>
    list.find((node) => node.textContent === label);
  /** 某条通道那一行（行的第二个孩子是 rowMain，其第一句就是标题）。 */
  const rowOf = (list: FakeDOMNode[], title: string): FakeDOMNode | undefined =>
    list.find((node) => {
      const main = Array.isArray(node.children) ? (node.children[1] as FakeDOMNode | undefined) : undefined;
      const first = main && Array.isArray(main.children) ? (main.children[0] as FakeDOMNode | undefined) : undefined;
      return first !== undefined && first.textContent === title;
    });
  const buttonIn = (row: FakeDOMNode | undefined, label: string): FakeDOMNode | undefined =>
    row ? walkAll(row).find((node) => node.textContent === label) : undefined;
  const click = async (node: FakeDOMNode | undefined, label: string): Promise<void> => {
    assert.ok(node && node.listeners && node.listeners.click, '「' + label + '」要能点');
    await node.listeners.click();
    await settle();
  };

  const first = page.nodesOf('assistant-cards');
  const firstTexts = first.map((node) => String(node.textContent || ''));
  assert.ok(page.element('assistant-cards').children.length > 0, '通道卡片要画出来（渲染不能抛异常）');
  assert.ok(firstTexts.includes('飞书（feishu）'), '飞书行照常画');
  assert.ok(firstTexts.includes('Telegram 机器人（telegram）'), '文件里那条 telegram 要按 Telegram 画，不能错画成飞书');
  assert.ok(firstTexts.includes('已保存 · 启用中'), '摘要行要说清这条通道存没存过');
  // 每条通道三个按钮：编辑 / 测试连接 / 删除（用户要求）。
  const telegramRow = rowOf(first, 'Telegram 机器人（telegram）');
  for (const label of ['编辑', '测试连接', '删除']) {
    assert.ok(buttonIn(telegramRow, label), '通道行要有「' + label + '」按钮');
  }
  assert.ok(!firstTexts.includes('Bot Token（@BotFather 给的那串）'), '没点「编辑」前不该把表单铺开');
  // 没生效的原因折叠着也要看得见（用户反馈：存了却没生效，不知道缺什么）。
  assert.ok(
    firstTexts.some((text) => text.indexOf('没生效：') === 0 && text.includes('允许的发送者')),
    '折叠行里要写出为什么没生效，而且整句都要在',
  );

  // 点「编辑」→ 表单展开；再点「收起」→ 收回一行。
  snap('assistant-cards');
  await click(buttonIn(telegramRow, '编辑'), '编辑');
  const opened = freshOf('assistant-cards');
  const openedTexts = opened.map((node) => String(node.textContent || ''));
  assert.ok(openedTexts.includes('Bot Token（@BotFather 给的那串）'), '点「编辑」后表单要铺开');

  snap('assistant-cards');
  await click(buttonIn(rowOf(opened, 'Telegram 机器人（telegram）'), '收起'), '收起');
  const closed = freshOf('assistant-cards');
  const closedTexts = closed.map((node) => String(node.textContent || ''));
  assert.ok(!closedTexts.includes('Bot Token（@BotFather 给的那串）'), '「收起」后表单不再占地方');
  assert.ok(closedTexts.includes('已保存 · 启用中'), '收起后还是那一行摘要');

  // 保存：回执要如实说「谁还没生效」，保存完表单全部收起。
  snap('assistant-cards');
  await click(nodeText(closed, '保存并生效'), '保存并生效');
  await settle();
  const saved = freshOf('assistant-cards');
  const savedTexts = saved.map((node) => String(node.textContent || ''));
  assert.ok(
    savedTexts.some((text) => text.indexOf('已保存（') === 0 && text.includes('还没生效')),
    '有通道没配齐时，回执不能只说「已保存并生效」',
  );
  assert.ok(!savedTexts.includes('Bot Token（@BotFather 给的那串）'), '保存后表单要收起');

  // 添加通道：按钮能点、点完立刻多一条（并且是展开的，好让人直接填）。
  snap('assistant-cards');
  const select = saved.find((node) => node.attrs && node.attrs.id === 'assistant-channel-new');
  assert.ok(select, '「新增通道」下拉要画出来');
  // 真浏览器里 <select> 的默认值就是第一项；测试替身不会自动选，这里手动给上。
  (select as unknown as { value: string }).value = 'webhook';
  await click(nodeText(saved, '添加通道'), '添加通道');
  const afterTexts = textsOf('assistant-cards');
  assert.ok(afterTexts.includes('通用 webhook（webhook）'), '点一下要真的多出一条（webhook 是唯一还没加的类型）');
  assert.ok(afterTexts.includes('入站共享密钥（Authorization: Bearer）'), '新加的那条要展开，直接能填');
  assert.ok(
    afterTexts.some((text) => text.indexOf('已加一条「通用 webhook」') >= 0),
    '加完要给回执，不能点了没反应',
  );

  // MCP 服务清单是同一套「加一行」动作：按钮也要真的能点、点了要多一行并给回执。
  const mcpNodes = page.nodesOf('mcp-cards');
  snap('mcp-cards');
  await click(nodeText(mcpNodes, '增加一台服务'), '增加一台服务');
  assert.ok(
    textsOf('mcp-cards').some((text) => text === '已加一台服务：填完名字与命令后点「保存并重连」才会真的连。'),
    'MCP 加一台也要给回执（不能点了没反应）',
  );
});

test.skip('被白名单拒的 id：行里直接给「一键填进白名单」（用户报「id 填了还提示不在白名单」）', async () => {
  const page = await setupPage({ assistantPanel: true, assistantRejectedChat: true });
  const cell = page.navCells[0];
  await cell.listeners.click();
  await settle();
  await settle();

  const texts = (): string[] => page.nodesOf('assistant-cards').map((node) => String(node.textContent || ''));
  assert.ok(texts().includes('已保存 · 已生效（正在收消息）'), '已生效的通道摘要行');
  // 「最近错误」要整句看得完（带怎么改），并且指出被拒的 id 是会话还是发送者。
  assert.ok(
    texts().some((text) => text.indexOf('最近错误：会话不在白名单：9181333591') >= 0),
    '通道状态卡要写出被拒的 id 与怎么改',
  );
  assert.ok(
    texts().some((text) => text.indexOf('刚才有条消息被拒') === 0 && text.includes('9181333591')),
    '通道行里要指出被拒的 id、以及现在白名单里是什么',
  );
  // 发送者与会话是两个数：都要摆出来，否则用户分不清哪栏填哪个（用户把 chat id 填进了发送者）。
  assert.ok(
    texts().some(
      (text) =>
        text.indexOf('最近一条消息：发送者 9181333433 · 会话 9181333591（private）「@XiaoBai118_bot 555」') === 0 &&
        text.includes('发送者那栏填发送者，会话那栏填会话'),
    ),
    '要把最近一条消息的发送者 / 会话 id 与会话类型一起写出来',
  );

  // 点一下「把 <id> 加进「允许的会话」」：草稿被填上，等保存。
  const fix = page.nodesOf('assistant-cards').find((node) => node.textContent === '把 9181333591 加进「允许的会话」');
  assert.ok(fix && fix.listeners && fix.listeners.click, '要有「一键填回」按钮');
  await fix.listeners.click();
  await settle();
  const inputs = page
    .nodesOf('assistant-cards')
    .filter((node) => node.attrs && node.attrs.id === 'assistant-ch-telegram-allowedChats');
  const latest = inputs[inputs.length - 1];
  assert.ok(latest, '点了之后那条通道要展开、并画出「允许的会话」输入框');
  assert.equal(latest.value, '9181333591', '把被拒的会话 id 填进去');
  assert.ok(texts().includes('有未保存的改动'), '只改草稿，必须提示还要保存');
  assert.ok(
    texts().some((text) => text.indexOf('已把 9181333591 填进「允许的会话」') === 0),
    '给一句回执，说明下一步是保存',
  );
});

test.skip('发一条测试消息：能选通道、会话 id 跟着变，投递带的是选中的通道', async () => {
  const page = await setupPage({ assistantPanel: true, assistantRejectedChat: true });
  const cell = page.navCells[0];
  await cell.listeners.click();
  await settle();
  await settle();

  const nodes = (): FakeDOMNode[] => page.nodesOf('assistant-cards');
  // 通道下拉：列出已生效的那几条（回环 + telegram）。
  // 重画会造出同 id 的新节点：用最后那个（与真 DOM 的 getElementById 一致）。
  const select = nodes()
    .filter((node) => node.attrs && node.attrs.id === 'assistant-ping-channel')
    .pop();
  assert.ok(select, '测试消息要有「用哪条通道」下拉');
  // make() 把 value 设成节点属性（不是 attribute），这里照它来取。
  const options = Array.isArray(select.children)
    ? select.children.filter((kid) => kid && typeof kid === 'object' && (kid as FakeDOMNode).tagName === 'OPTION')
    : [];
  assert.deepEqual(
    options.map((kid) => (kid as FakeDOMNode).value),
    ['loopback', 'telegram'],
    '下拉里是已生效的通道',
  );

  // 切到 telegram：会话 id 自动填它白名单里的第一个 id，说明也跟着换。
  const conv = nodes()
    .filter((node) => node.attrs && node.attrs.id === 'assistant-ping-conversation')
    .pop();
  assert.ok(conv, '要有「会话 id」输入框');
  assert.equal(conv.value, 'panel-test', '默认是回环通道的会话 id');
  (select as unknown as { value: string }).value = 'telegram';
  assert.ok(select.listeners && select.listeners.change, '下拉要接 change');
  await select.listeners.change();
  await settle();
  const afterSelect = nodes();
  const convTelegram = afterSelect
    .filter((node) => node.attrs && node.attrs.id === 'assistant-ping-conversation')
    .pop();
  assert.equal(convTelegram?.value, '9181333433', 'telegram 的会话 id 默认取白名单里的 id');
  assert.ok(
    afterSelect.some((node) => String(node.textContent || '').indexOf('Telegram 的 chat id') === 0),
    '说明要按通道换（别让人猜这一栏填什么）',
  );

  // 投递：请求体里的 channelId / conversationId 得是选中的那条。
  const send = afterSelect.find((node) => node.textContent === '投递');
  assert.ok(send && send.listeners && send.listeners.click, '投递按钮要能点');
  await send.listeners.click();
  await settle();
  await settle();
  const pings = page.requests.filter(({ url }) => url.endsWith('/assistant/inbound'));
  const last = pings[pings.length - 1];
  assert.ok(last, '要真的发出 /assistant/inbound');
  const body = JSON.parse(String(last.options.body ?? '{}')) as {
    channelId?: string;
    conversationId?: string;
    senderId?: string;
  };
  assert.equal(body.channelId, 'telegram', '投递用的是选中的通道');
  assert.equal(body.conversationId, '9181333433', '投递用的是填的会话 id');
  assert.equal(body.senderId, 'settings-panel');
});

test.skip('配置卡片：保存按钮在顶部、保存后给回执、当前生效的通道/服务一眼可见', () => {
  // 保存动作置顶：填完直接看得到（用户反馈：按钮在卡片底部，不知道有没有保存成功）。
  assert.match(settingsScript, /text: assistantChannelView\.saving \? '正在保存…' : '保存并生效'/, '通道保存按钮');
  assert.match(settingsScript, /已保存并生效（/, '保存成功带时间回执');
  assert.match(settingsScript, /id: 'assistant-live'/, '通道卡片显示当前已生效的通道');
  assert.match(settingsScript, /id: 'mcp-live'/, 'MCP 卡片显示当前已连接台数');
  assert.match(settingsScript, /有未保存的改动/, '改过但没保存时提示');
  // 测试连接失败时，如果是连不上出站地址，提示先把 TG 桥跑起来。
  assert.match(settingsScript, /tg-bridge/, 'fetch failed 时给出可照做的提示');
});

test.skip('启动卡：读 /app/autostart 并给开关（写系统启动项前先亮出命令）', () => {
  assert.match(settingsPage, /id="autostart-card"/);
  assert.match(settingsScript, /function renderAutostart/);
  assert.match(settingsScript, /'\/app\/autostart'/);
  assert.match(settingsScript, /只写本用户/, '把「不需要管理员权限」说出来');
});

test.skip('只读分区：数据都从现成端点拉，识别实现按同一份隐藏清单过滤', () => {
  assert.match(settingsScript, /function loadOverview/);
  assert.match(settingsScript, /function renderDash/);
  assert.match(settingsScript, /function renderAssistant/);
  assert.match(settingsScript, /function renderMemory/);
  assert.match(settingsScript, /function renderModelStatus/);
  // P1 新增的两个只读端点 + 既有端点都在接线里
  for (const path of ['/agent/stats', '/memory/overview', '/agent/runs', '/assistant/outbox', '/llm-latency']) {
    assert.equal(settingsScript.includes("'" + path), true, path);
  }
  assert.match(settingsScript, /HIDDEN_SPEECH_IDS\.indexOf\(id\) >= 0/, '仪表盘/助理/记忆与下拉用同一份清单');
  // 只读分区整块换内容：测试替身没有 replaceChildren，用「先清 textContent 再 append」这一套
  assert.match(settingsScript, /function mount\(host, kids\)/);
});

test.skip('聊天分区两个视图 + MCP 分区挂载点（P2）', () => {
  // 对话面板与执行记录二选一显示，只切显隐（对话面板自己保留状态）
  assert.match(settingsPage, /id="chat-view-dialog"/);
  assert.match(settingsPage, /id="chat-view-history"/);
  assert.match(settingsPage, /id="pet-chat-root"/);
  assert.match(settingsPage, /id="chat-history"[^>]*hidden/);
  assert.match(settingsScript, /function selectChatView/);
  assert.match(settingsScript, /function loadHistory/);
  assert.match(settingsScript, /'\/agent\/history\?limit=50'/);

  // MCP 分区换成真挂载点，占位文案不再出现
  assert.match(settingsPage, /id="mcp-cards"/);
  assert.doesNotMatch(settingsPage, /本分区还没做完/);
  assert.match(settingsScript, /function renderMcp/);
  assert.match(settingsScript, /'\/agent\/mcp\/reload'/);
  assert.equal(settingsScript.includes("'/agent/mcp'"), true, '快照端点已接线');
});

test.skip('启动：地址片段被清掉，密钥框清空并显示已保存', async () => {
  const page = await setupPage();
  assert.equal(page.stripped(), '/standalone-ai/');
  assert.equal(page.element('apiKey').value, '');
  assert.equal(page.element('key-state').textContent, '已保存 · 不回显');
  assert.ok(
    page.aiRequests().every(({ options }) => options.headers['X-Pet-Xiaobai-Token'] === 'process-capability'),
    'AI 请求必须带本次运行的访问令牌',
  );
});

test.skip('旧密钥解不开：模型卡片顶部列出被隔离的文件，说明要重填', async () => {
  const page = await setupPage();
  const banner = page.element('key-broken');
  assert.equal(banner.hidden, false, '有隔离文件时显示');
  assert.match(banner.textContent, /standalone-ai\.json\.broken-20260101/);
  assert.match(banner.textContent, /无法解密|重新填写/);
  assert.match(settingsPage, /id="key-broken"/);
});

test.skip('保存：密钥只写不回显，按当前服务商提交 keys 与 profile', async () => {
  const page = await setupPage();
  page.element('apiKey').value = 'write-only-fake-key';
  await page.element('settings').listeners.submit({ preventDefault() {} });
  const body = page.lastAiBody() as unknown as {
    service: string;
    keys: Record<string, string>;
    profiles: Record<string, { protocol: string; baseUrl: string; model: string }>;
  };
  assert.equal(page.element('apiKey').value, '');
  assert.equal(body.service, 'deepseek-official');
  assert.deepEqual(body.keys, { DEEPSEEK_API_KEY: 'write-only-fake-key' });
  assert.deepEqual(body.profiles, {
    'deepseek-official': { protocol: 'anthropic', baseUrl: 'https://example.test', model: 'x' },
  });
  assert.equal('enabled' in body, false, '页面不再提交启用位');
});

test.skip('查询余额：选了服务商才可点，结果拼成一行金额并带上访问令牌', async () => {
  const page = await setupPage();
  await settle();
  const button = page.element('balance-btn');
  const result = page.element('balance-result');
  assert.equal(button.disabled, false, '已保存 deepseek-official，按钮应可点');

  const balanceRequests = () => page.requests.filter(({ url }) => url === '/standalone-ai/balance');
  await button.listeners.click();
  await settle();

  assert.equal(balanceRequests().length, 1);
  assert.equal(balanceRequests()[0].options.headers['X-Pet-Xiaobai-Token'], 'process-capability');
  assert.match(result.textContent, /CNY 12\.34/);
  assert.equal(result.dataset.ok, 'true');
  assert.equal(button.disabled, false, '查询结束后按钮恢复可点');
});

test.skip('删除密钥：先弹确认框，取消不发请求，确认才提交 clearKey 与当前服务商', async () => {
  const page = await setupPage();
  page.element('key-delete').listeners.click();
  await settle();
  assert.equal(page.lastDialogActions().length, 2, '删除前必须先弹确认框');

  const before = page.aiRequests().length;
  page.lastDialogActions()[0].listeners.click();
  await settle();
  assert.equal(page.aiRequests().length, before, '取消后不得发出删除请求');

  page.element('key-delete').listeners.click();
  await settle();
  page.lastDialogActions()[1].listeners.click();
  await settle();
  assert.equal(page.lastAiBody().clearKey, true);
  assert.equal(page.lastAiBody().service, 'deepseek-official', '删的必须是用户当前看到的这家');
  assert.equal(page.element('key-state').textContent, '尚未设置');
  assert.equal(page.element('key-actions').hidden, true, '没有密钥时不再显示删除入口');
});

test.skip('拉取模型：用表单草稿请求端点，选中后写回输入框并标记未保存', async () => {
  const page = await setupPage();
  page.element('baseUrl').value = 'https://draft.test/v1';
  page.element('apiKey').value = 'draft-key';
  page.element('model-toggle').listeners.click();
  await settle();

  const modelRequests = () => page.requests.filter(({ url }) => url === '/standalone-ai/models');
  assert.equal(modelRequests().length, 1);
  assert.deepEqual(JSON.parse(modelRequests()[0].options.body ?? '{}'), {
    protocol: 'anthropic',
    baseUrl: 'https://draft.test/v1',
    apiKey: 'draft-key',
  });
  assert.equal(modelRequests()[0].options.headers['X-Pet-Xiaobai-Token'], 'process-capability');
  assert.match(page.element('model-result').textContent, /已拉取 2 个模型/);
  assert.equal(page.element('model').value, 'x', '拉取本身不得改动已填的模型');

  const menus = page.body.children.filter((kid) => kid.className === 'selectMenu');
  const menu = menus[menus.length - 1];
  assert.ok(menu, '拉到模型后必须直接弹出候选菜单');
  assert.equal(menu.children[0].className, 'selectSearchRow', '模型菜单必须先给一个搜索框');
  menu.children[1].listeners.click();
  assert.equal(page.element('model').value, 'm-one');
  assert.equal(page.element('dirty').hidden, false);
});

test.skip('模型搜索：输入即过滤，大小写无关，清空恢复全部', async () => {
  const page = await setupPage();
  page.element('baseUrl').value = 'https://draft.test/v1';
  page.element('apiKey').value = 'draft-key';
  page.element('model-toggle').listeners.click();
  await settle();

  const menu = page.body.children.filter((kid) => kid.className === 'selectMenu').pop() as FakeNode;
  const search = menu.children[0].children[0];
  const first = menu.children[1];
  const second = menu.children[2];

  search.value = 'ONE';
  search.listeners.input();
  assert.equal(first.hidden, false, '「ONE」应该命中 M One');
  assert.equal(second.hidden, true, 'm-two 不该留在结果里');

  search.value = '';
  search.listeners.input();
  assert.equal(first.hidden, false);
  assert.equal(second.hidden, false);
});
