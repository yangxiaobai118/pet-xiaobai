/**
 * 设置页里「不依赖运行页面」的静态契约：校验器、对外字段白名单、首屏外观注入、九分区结构、
 * 以及外壳的安全口径（不落浏览器存储、不外链、令牌走请求头）。
 *
 * 退役说明（A1）：A1 把设置页从「一个巨型字符串脚本」改成真模块（`settings-page/app/*.ts`）后，
 * 原来那 24 条跑旧字符串脚本的 vm 端到端用例依附的字符串结构不复存在（`function selectChatView`
 * 之类已经没有了），已删除。等价覆盖搬到两处，都比原来更硬：
 *
 * - 面板 / 控件逻辑：`settings-page/app/*.test.ts` 的模块单测（假 DOM，逐面板一组）；
 * - **页面级接线**（boot 把控件接到模块上）：`scripts/dev/settings-smoke.mjs`
 *   ——真 bundle 跑在真 Electron 渲染进程里，逐步断言并回读服务端 / 磁盘。
 *   正是这一类覆盖抓得住「服务商下拉选完被服务端旧值覆盖」那种接线 bug（当时模块单测全绿）。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateSettings, publicSettings } from './settings.ts';
import {
  schemeScript,
  settingsBootData,
  settingsPage,
  settingsPageWithAppearance,
  settingsScript,
  settingsStyle,
} from './settings-page.ts';

test('设置页外壳：不落浏览器存储、不外链、令牌走请求头、片段自己清掉', () => {
  // 密钥与配置只在服务端：页面脚本一律不碰浏览器存储（历史遗留的 innerHTML 也一并禁掉）。
  assert.doesNotMatch(
    settingsScript,
    /localStorage|sessionStorage|document\.cookie|innerHTML/,
    '页面脚本不得使用浏览器存储 / cookie / innerHTML',
  );
  // 令牌只经请求头传给本机服务，不进 URL 表单、不进日志。
  assert.match(settingsScript, /X-Pet-Xiaobai-Token/);
  // 打开页面后把 #token=… 从地址栏去掉（连历史记录一起换），避免被截屏 / 复制带出去。
  assert.match(settingsScript, /history\.replaceState/);
  // 页面自包含：除示例用的 example 域名外不引外链（CSP 是 default-src 'none'）。
  assert.doesNotMatch(settingsPage, /https?:\/\/(?!example)/);
  assert.match(settingsPage, /lang="zh-CN"/);
  assert.match(settingsPage, /type="password"/);
  assert.match(settingsPage, /aria-live="polite"/);
  // 长说明不能被单行省略号截断（用户反馈只看到「缺 DSH_PET_TE…」）。
  assert.match(settingsStyle, /\.rowItem\.wrapRow \.rowDesc\{white-space:normal/);
  assert.match(settingsStyle, /focus-visible/);
});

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
test('设置页首屏注入 data-appearance / data-scheme-pref：合法值原样、脏值回退默认', () => {
  assert.match(
    settingsPageWithAppearance('glass'),
    /^<!doctype html>\n<html lang="zh-CN" data-appearance="glass" data-scheme-pref="light">/,
    '服务端输出首屏属性，脚本未到位前也不会先闪 classic',
  );
  assert.match(
    settingsPageWithAppearance('not-a-theme'),
    /^<!doctype html>\n<html lang="zh-CN" data-appearance="classic" data-scheme-pref="light">/,
    '脏值必须回退 classic',
  );
  assert.match(settingsPageWithAppearance(undefined), /data-appearance="classic" data-scheme-pref="light"/);
  assert.match(
    settingsPageWithAppearance('ios', 'dark'),
    /data-appearance="ios" data-scheme-pref="dark"/,
    '配色模式原样注入',
  );
  assert.match(
    settingsPageWithAppearance('ios', 'system'),
    /data-appearance="ios" data-scheme-pref="system"/,
    '跟随系统注入 system，由首屏脚本解析',
  );
  assert.match(
    settingsPageWithAppearance('ios', 'not-a-scheme'),
    /data-appearance="ios" data-scheme-pref="light"/,
    '脏配色回退 light',
  );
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

test('设置页 P0 壳层：四组侧栏 + 吸底保存条 + 关于宿主；classic 零覆盖', () => {
  // 侧栏四组标题（分组只影响视觉，九个 data-tab 的顺序不能变）
  const groups = ['概览', '配置', '桌宠', '应用'];
  const groupPositions = groups.map((name) =>
    settingsPage.indexOf('class="navGroupTitle" role="presentation">' + name + '<'),
  );
  assert.ok(
    groupPositions.every((value) => value > 0),
    '四个分组标题都要有',
  );
  assert.deepEqual(
    groupPositions,
    [...groupPositions].sort((a, b) => a - b),
    '分组顺序是 概览 / 配置 / 桌宠 / 应用',
  );
  const tabs = ['dash', 'chat', 'assistant', 'model', 'mcp', 'plugins', 'pets', 'memory', 'settings'];
  const tabPositions = tabs.map((tab) => settingsPage.indexOf('data-tab="' + tab + '"'));
  assert.deepEqual(
    tabPositions,
    [...tabPositions].sort((a, b) => a - b),
    '九个分区的顺序不能变',
  );

  // 吸底保存条：第二入口（id 不同），文案沿用原按钮的写法；三个原按钮还在
  for (const id of ['save-bar', 'save-bar-config', 'save-bar-model', 'discard-changes']) {
    assert.match(settingsPage, new RegExp('id="' + id + '"'), id);
  }
  assert.match(settingsPage, /id="save-bar-config"[^>]*>保存设置</);
  assert.match(settingsPage, /id="save-bar-model"[^>]*>保存模型设置</);
  for (const id of ['pet-save', 'settings-save', 'save']) {
    assert.match(settingsPage, new RegExp('id="' + id + '"'), id);
  }
  assert.match(settingsPage, /id="about-card"/, '关于卡有独立挂载点');

  // 基础样式（classic）里补了分组标题 / 保存条 / 空态；classic 主题一条覆盖都不写
  assert.match(settingsStyle, /\.navGroupTitle\{/);
  assert.match(settingsStyle, /\.saveBar\{/);
  assert.match(settingsStyle, /\.emptyState\{/);
  assert.equal((settingsStyle.match(/\[data-appearance=classic\]/g) ?? []).length, 0, 'classic 零覆盖');
});

test('设置页启动数据：关于卡的仓库指向本项目分支，不用 package.json 的上游署名地址', () => {
  const boot = settingsBootData();
  assert.match(boot, /"repoUrl":"https:\/\/github\.com\/yangxiaobai118\/pet-xiaobai"/);
  assert.doesNotMatch(boot, /"repoUrl":"https:\/\/github\.com\/PC2005-cloud\//);
  assert.match(boot, /"releasesUrl":"https:\/\/github\.com\/yangxiaobai118\/pet-xiaobai\/releases\/latest"/);
});

test('折叠卡铺满设置页：模型连接 / 安全 / 插件说明；吸底保存条有常驻提示位', () => {
  assert.match(settingsPage, /<details class="card foldCard" id="model-connect">/);
  assert.match(settingsPage, /id="model-connect-hint"/);
  assert.match(settingsPage, /<details class="card foldCard">[\s\S]*?<span class="foldTitle">安全<\/span>/);
  assert.match(settingsPage, /<span class="foldTitle">插件是什么<\/span>/);
  assert.match(settingsPage, /id="save-bar-hint"/);
  assert.match(settingsStyle, /\.foldSummary:hover\{/);
  assert.match(settingsStyle, /\.foldChevron\{[^}]*width:20px/);
});

test('响应式外壳：viewport 适配刘海屏 + 输入法；1023 以下顶部页签、767 以下手机紧凑布局', () => {
  assert.match(settingsPage, /viewport-fit=cover/);
  assert.match(settingsPage, /interactive-widget=resizes-content/);
  assert.match(settingsStyle, /@media \(max-width:1023px\)/);
  assert.match(settingsStyle, /\.shell \.side\{flex-direction:row/);
  assert.match(settingsStyle, /\.side \.navList\{flex-direction:row[^}]*overflow-x:auto/);
  assert.match(settingsStyle, /\.shell\.shell\{[^}]*height:100dvh/);
  assert.match(settingsStyle, /@media \(max-width:767px\)/);
  assert.match(settingsStyle, /\.scroll \.grid2,\.scroll \.grid3\{grid-template-columns:minmax\(0,1fr\)\}/);
});

test('设置搜索壳层：输入框、结果容器与快捷键都在；P1 交互不依赖浏览器存储', () => {
  assert.match(settingsPage, /id="settings-search"/);
  assert.match(settingsPage, /id="settings-search-results"/);
  assert.match(settingsPage, /aria-keyshortcuts="Control\+K Meta\+K"/);
  assert.match(settingsPage, /<script src="\/standalone-ai\/scheme\.js"><\/script>/);
  assert.match(settingsPage, /id="toast-host"/);
  assert.match(settingsStyle, /\.toastHost\{/);
  assert.match(settingsStyle, /\.searchBox\{/);
  assert.match(settingsStyle, /\.searchResults\{/);
});

test('配色模式：首屏脚本在 CSS 前解析 system；四套外观都有深色覆盖', () => {
  assert.match(
    settingsPage,
    /<script src="\/standalone-ai\/scheme\.js"><\/script><link rel="stylesheet" href="\/standalone-ai\/settings\.css">/,
  );
  assert.match(schemeScript, /data-scheme-pref/);
  assert.match(schemeScript, /prefers-color-scheme: dark/);
  assert.match(settingsStyle, /html\[data-scheme=dark\]\{/);
  assert.match(settingsStyle, /color-scheme:dark/);
  for (const theme of ['macos', 'ios', 'glass']) {
    assert.match(settingsStyle, new RegExp('html\\[data-scheme=dark\\]\\[data-appearance=' + theme + '\\]'));
  }
});
