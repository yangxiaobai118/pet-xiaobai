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
import { settingsPage, settingsPageWithAppearance, settingsScript, settingsStyle } from './settings-page.ts';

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
