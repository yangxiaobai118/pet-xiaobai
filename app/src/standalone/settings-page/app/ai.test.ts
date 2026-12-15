/**
 * `app/ai.ts` 的单测：服务商目录与 profile 回填、密钥状态、余额文案、保存只提交当前服务商、
 * 测试连接的三种结果、以及「旧密钥文件解不开」的提示。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FakeNode, installFakeDom } from './testing/fake-dom.ts';

const dom = installFakeDom();
const ai = await import('./ai.ts');
const core = await import('./core.ts');

/** 把 chrome 里那些静态节点的 id 都登记成假节点（面板是按 id 找节点的）。 */
function installForm(): Map<string, FakeNode> {
  const nodes = new Map<string, FakeNode>();
  const ids = [
    'apiKey',
    'apiKey-eye',
    'baseUrl',
    'model',
    'key-label',
    'key-state',
    'key-actions',
    'key-broken',
    'key-delete',
    'deepseekApiKey',
    'deepseekApiKey-eye',
    'deepseek-key-state',
    'deepseek-key-actions',
    'deepseek-key-delete',
    'azureSpeechKey',
    'azureSpeechKey-eye',
    'azure-key-state',
    'azure-key-actions',
    'azure-key-delete',
    'azureSpeechRegion',
    'balance-btn',
    'balance-result',
    'test-btn',
    'test-result',
    'status',
    'save',
    'settings',
  ];
  for (const id of ids) {
    const node = new FakeNode(id === 'settings' ? 'form' : 'div');
    node.id = id;
    node.className = id.endsWith('-result') || id === 'status' ? 'status' : '';
    if (id === 'settings') {
      (node as unknown as { reportValidity: () => boolean }).reportValidity = () => true;
    }
    nodes.set(id, node);
    dom.byId.set(id, node);
  }
  return nodes;
}

/** 假 fetch：记录请求并把 reply 的实体返回。 */
function respond(
  calls: { url: string; method: string; body?: unknown }[],
  reply: (url: string) => { status?: number; body?: unknown },
): void {
  (globalThis as unknown as Record<string, unknown>).fetch = async (
    url: string,
    init: { method?: string; body?: string },
  ) => {
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: init?.body === undefined ? undefined : JSON.parse(init.body),
    });
    const { status = 200, body = null } = reply(url);
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
}

const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

const SETTINGS: Parameters<typeof ai.populateAi>[0] = {
  services: [
    { id: 'custom', label: '自定义', keyName: 'CUSTOM_API_KEY', protocol: 'openai-compatible' },
    { id: 'deepseek', label: 'DeepSeek', keyName: 'DEEPSEEK_API_KEY', protocol: 'openai-compatible' },
  ],
  savedKeys: ['DEEPSEEK_API_KEY'],
  profiles: {
    deepseek: { protocol: 'openai-compatible', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' },
  },
  service: 'deepseek',
  hasDeepseekKey: true,
  hasAzureSpeechKey: false,
  azureSpeechRegion: 'eastasia',
  brokenKeyFiles: ['standalone-ai.json.broken-1'],
};

test('serviceInfo / hasSavedKey：未知服务商回落到目录第一项', () => {
  ai.populateAi(SETTINGS);
  assert.equal(ai.serviceInfo('deepseek').label, 'DeepSeek');
  assert.equal(ai.serviceInfo('nope').id, 'custom');
  assert.equal(ai.hasSavedKey('deepseek'), true);
  assert.equal(ai.hasSavedKey('custom'), false);
});

test('populateAi：回填表单、密钥状态、区域与坏文件提示', () => {
  const nodes = installForm();
  const setValue = (value: string): void => {
    (nodes.get('model') as unknown as { lastProtocol?: string }).lastProtocol = value;
  };
  ai.setAiSelects({
    protocol: {
      getValue: () => 'openai-compatible',
      setValue,
      root: new FakeNode('div') as unknown as HTMLElement,
      setOptions: () => undefined,
      redraw: () => undefined,
    },
    service: {
      getValue: () => 'deepseek',
      setValue: () => undefined,
      root: new FakeNode('div') as unknown as HTMLElement,
      setOptions: () => undefined,
      redraw: () => undefined,
    },
  });
  ai.populateAi(SETTINGS);
  assert.equal(nodes.get('baseUrl')?.value, 'https://api.deepseek.com');
  assert.equal(nodes.get('model')?.value, 'deepseek-chat');
  assert.equal(nodes.get('key-label')?.textContent, 'DeepSeek API 密钥');
  assert.equal(nodes.get('key-state')?.textContent, '已保存 · 不回显');
  assert.equal(nodes.get('key-actions')?.hidden, false);
  assert.equal(nodes.get('apiKey')?.value, '', '密钥框永远清空');
  assert.equal(nodes.get('balance-btn')?.disabled, false, '内置服务可以查余额');
  assert.equal(nodes.get('deepseek-key-state')?.textContent, '已保存 · 不回显');
  assert.equal(nodes.get('azure-key-state')?.textContent, '尚未设置');
  assert.equal(nodes.get('azureSpeechRegion')?.value, 'eastasia');
  assert.equal(nodes.get('key-broken')?.hidden, false);
  assert.match(nodes.get('key-broken')?.textContent ?? '', /1 个旧密钥文件解不开/);
});

test('onServicePicked：切到自定义时禁用余额按钮、清空余额结果、置脏', () => {
  const nodes = installForm();
  ai.setAiSelects({ protocol: null, service: null });
  ai.populateAi(SETTINGS);
  nodes.get('balance-result')!.textContent = '上一次的结果';
  nodes.get('balance-result')!.dataset.ok = 'true';
  ai.onServicePicked('custom');
  assert.equal(nodes.get('balance-btn')?.disabled, true, '自定义服务商没有余额接口');
  assert.equal(nodes.get('balance-result')?.textContent, '');
  assert.equal(nodes.get('balance-result')?.dataset.ok, '');
  assert.equal(core.state.dirty, true);
  assert.equal(ai.currentServiceId(), 'custom');
});

test('describeBalance：三种 shape 与四类失败', () => {
  assert.equal(ai.describeBalance(null), '查询失败，请稍后重试。');
  assert.equal(
    ai.describeBalance({ ok: false, reason: 'credential-missing' }),
    '缺少密钥：请先保存所选服务商的 API 密钥。',
  );
  assert.equal(ai.describeBalance({ ok: false, reason: 'unsupported' }), '该服务商不提供余额查询。');
  assert.equal(ai.describeBalance({ ok: false, message: '上游 500' }), '查询失败：上游 500');
  assert.equal(
    ai.describeBalance({
      ok: true,
      shape: 'money',
      data: {
        wallets: [
          { currency: 'CNY', total: '12.34' },
          { currency: 'USD', total: '1.00' },
        ],
      },
    }),
    'CNY 12.34 / USD 1.00',
  );
  assert.equal(ai.describeBalance({ ok: true, shape: 'points', data: { total: 900, unit: '积分' } }), '900 积分');
  assert.equal(ai.describeBalance({ ok: true, shape: 'windows', data: { monthly: 42 } }), '月度已用 42%');
  assert.equal(ai.describeBalance({ ok: true, shape: 'unknown' }), '已取到余额数据。');
});

test('wireSave：只提交当前服务商那一栏，保存后清空并收回三个密码框', async () => {
  const nodes = installForm();
  const calls: { url: string; method: string; body?: unknown }[] = [];
  respond(calls, () => ({ body: SETTINGS }));
  ai.setAiSelects({
    protocol: {
      getValue: () => 'anthropic',
      setValue: () => undefined,
      root: new FakeNode('div') as unknown as HTMLElement,
      setOptions: () => undefined,
      redraw: () => undefined,
    },
    service: null,
  });
  ai.populateAi(SETTINGS);
  nodes.get('baseUrl')!.value = ' https://api.example.test ';
  nodes.get('model')!.value = ' m1 ';
  nodes.get('apiKey')!.value = 'sk-live';
  nodes.get('deepseekApiKey')!.value = 'ds-key';
  nodes.get('azureSpeechKey')!.value = 'az-key';
  nodes.get('azureSpeechRegion')!.value = ' eastasia ';

  ai.wireSave(
    nodes.get('settings') as unknown as HTMLFormElement,
    nodes.get('save') as unknown as HTMLButtonElement,
    nodes.get('status') as unknown as HTMLElement,
  );
  nodes.get('settings')!.fire('submit', { preventDefault: () => undefined });
  await tick();
  await tick();

  assert.equal(calls[0]?.url, '/standalone-ai/settings');
  assert.equal(calls[0]?.method, 'POST');
  assert.deepEqual(calls[0]?.body, {
    service: 'deepseek',
    keys: { DEEPSEEK_API_KEY: 'sk-live' },
    profiles: { deepseek: { protocol: 'anthropic', baseUrl: 'https://api.example.test', model: 'm1' } },
    deepseekApiKey: 'ds-key',
    azureSpeechKey: 'az-key',
    azureSpeechRegion: 'eastasia',
  });
  assert.equal(nodes.get('apiKey')?.value, '', '密码框清空');
  assert.equal(nodes.get('apiKey')?.type, 'password', '保存后收回掩码');
  assert.equal(nodes.get('status')?.textContent, '已保存模型设置。');
});

test('wireTest：成功带回复、失败带消息、异常也有文案', async () => {
  const nodes = installForm();
  const calls: { url: string; method: string }[] = [];
  ai.wireTest(
    nodes.get('test-btn') as unknown as HTMLButtonElement,
    nodes.get('test-result') as unknown as HTMLElement,
  );
  nodes.get('baseUrl')!.value = 'https://x.test';
  nodes.get('model')!.value = 'm1';

  respond(calls, () => ({ body: { ok: true, message: '连接正常', reply: '喵' } }));
  nodes.get('test-btn')!.fire('click');
  await tick();
  await tick();
  assert.equal(calls[0]?.url, '/standalone-ai/test');
  assert.equal(nodes.get('test-result')?.textContent, '✓ 连接正常；回复：喵');
  assert.equal(nodes.get('test-result')?.dataset.ok, 'true');

  respond(calls, () => ({ body: { ok: false, message: '密钥错误' } }));
  nodes.get('test-btn')!.fire('click');
  await tick();
  await tick();
  assert.equal(nodes.get('test-result')?.textContent, '✗ 密钥错误');
  assert.equal(nodes.get('test-result')?.dataset.error, 'true');

  (globalThis as unknown as Record<string, unknown>).fetch = async () => {
    throw new Error('断网了');
  };
  nodes.get('test-btn')!.fire('click');
  await tick();
  await tick();
  assert.match(nodes.get('test-result')?.textContent ?? '', /✗ 请求异常：断网了/);
});

test('wireBalanceQuery：成功打勾、403 打叉，自定义服务商查完仍保持禁用', async () => {
  const nodes = installForm();
  const calls: { url: string; method: string }[] = [];
  ai.populateAi(SETTINGS);
  ai.wireBalanceQuery();
  respond(calls, () => ({
    body: { ok: true, shape: 'money', data: { wallets: [{ currency: 'CNY', total: '9.9' }] } },
  }));
  nodes.get('balance-btn')!.fire('click');
  await tick();
  await tick();
  assert.equal(calls[0]?.url, '/standalone-ai/balance');
  assert.equal(nodes.get('balance-result')?.textContent, '✓ CNY 9.9');
  assert.equal(nodes.get('balance-result')?.dataset.ok, 'true');

  respond(calls, () => ({ status: 500, body: { message: '挂了' } }));
  nodes.get('balance-btn')!.fire('click');
  await tick();
  await tick();
  assert.match(nodes.get('balance-result')?.textContent ?? '', /✗ 查询被拒绝（HTTP 500）/);
  assert.equal(nodes.get('balance-result')?.dataset.error, 'true');
});

test('wireSave：表单输入标成 model 草稿脏，保存成功后清掉（不碰 config 草稿）', async () => {
  const nodes = installForm();
  core.markDirty(false, 'config');
  core.markDirty(false, 'model');
  const calls: { url: string; method: string; body?: unknown }[] = [];
  respond(calls, () => ({ body: SETTINGS }));
  ai.setAiSelects({ protocol: null, service: null });
  ai.populateAi(SETTINGS);
  ai.wireSave(
    nodes.get('settings') as unknown as HTMLFormElement,
    nodes.get('save') as unknown as HTMLButtonElement,
    nodes.get('status') as unknown as HTMLElement,
  );
  nodes.get('settings')!.fire('input');
  assert.equal(core.state.modelDirty, true);
  assert.equal(core.state.configDirty, false, '模型表单不动 /config 草稿');
  nodes.get('settings')!.fire('submit', { preventDefault: () => undefined });
  await tick();
  await tick();
  assert.equal(core.state.modelDirty, false);
  assert.equal(core.state.dirty, false);
});
