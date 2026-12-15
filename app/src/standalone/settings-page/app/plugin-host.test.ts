/**
 * `app/plugin-host.ts` 的单测：清单渲染、启用/禁用/重启按钮的请求、安装前的前置校验、改动后的钩子。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FakeNode, installFakeDom } from './testing/fake-dom.ts';

const dom = installFakeDom();
const plugins = await import('./plugin-host.ts');

/** 登记插件卡宿主。 */
function host(): FakeNode {
  const node = new FakeNode('div');
  dom.byId.set('plugin-cards', node);
  return node;
}

/** 假 fetch：按调用顺序记录，并把 JSON 交给 reply。 */
function respond(calls: { url: string; method: string }[], reply: (url: string, method: string) => unknown): void {
  (globalThis as unknown as Record<string, unknown>).fetch = async (url: string, init: { method?: string }) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method });
    return { ok: true, status: 200, json: async () => reply(url, method) };
  };
}

test('runtimeStateLabel：四档 + 兜底', () => {
  assert.equal(plugins.runtimeStateLabel('ready'), '子进程运行中');
  assert.equal(plugins.runtimeStateLabel('starting'), '正在启动');
  assert.equal(plugins.runtimeStateLabel('failed'), '启动失败');
  assert.equal(plugins.runtimeStateLabel('stopped'), '未运行');
  assert.equal(plugins.runtimeStateLabel(undefined), '无运行时');
});

test('loadPlugins：空清单给说明；有清单按行画出标题、描述与徽标', async () => {
  const target = host();
  respond([], () => ({ plugins: [], dir: '' }));
  await plugins.loadPlugins();
  assert.match(target.textContent, /还没有装任何插件包/);
  assert.match(target.textContent, /插件是「声明若干 MCP server」的包/);

  respond([], () => ({
    dir: 'E:/verify/data/plugins',
    plugins: [
      {
        id: 'demo',
        name: '演示插件',
        version: '1.0.0',
        enabled: true,
        description: '只占语音能力',
        servers: [{ name: 'a' }],
      },
      {
        id: 'code',
        name: '代码插件',
        version: '0.2.0',
        enabled: false,
        runtime: { state: 'failed', capabilities: ['voice', 'memory'], error: '子进程退出' },
      },
      { id: 'broken', problem: 'plugin.json 无法解析', enabled: false },
    ],
  }));
  await plugins.loadPlugins();
  assert.equal(plugins.pluginView.dir, 'E:/verify/data/plugins');
  assert.equal(plugins.pluginView.plugins.length, 3);
  const list = target.children[0]?.children[1]?.children[0] as FakeNode;
  assert.equal(list.className, 'rowList');
  assert.equal(list.children.length, 3);

  const first = list.children[0] as FakeNode;
  assert.match(first.children[1]?.children[0]?.textContent ?? '', /演示插件 · 1\.0\.0/);
  assert.match(first.children[1]?.children[1]?.textContent ?? '', /只占语音能力 · 1 个 MCP server/);
  assert.equal(first.children[2]?.children[1]?.textContent, '已启用');
  // 有运行时才给「重启」按钮
  assert.equal((first.children[3] as FakeNode).children.length, 2);

  const second = list.children[1] as FakeNode;
  assert.match(second.children[1]?.children[1]?.textContent ?? '', /启动失败 · 能力 voice\/memory · 子进程退出/);
  assert.equal(second.children[2]?.children[1]?.textContent, '运行时失败');
  assert.equal((second.children[3] as FakeNode).children.length, 3, '重启 + 启用 + 卸载');

  const third = list.children[2] as FakeNode;
  assert.match(third.children[1]?.children[1]?.textContent ?? '', /不能加载：plugin\.json 无法解析/);
});

test('togglePlugin：POST /plugins/<id>/enable，成功后重拉清单并通知钩子', async () => {
  const calls: { url: string; method: string }[] = [];
  host();
  respond(calls, (url) => (url.endsWith('/plugins') ? { plugins: [] } : { ok: true }));
  let changed = 0;
  plugins.setPluginChangeHook(() => (changed += 1));

  plugins.togglePlugin('demo', true);
  await new Promise((done) => setTimeout(done, 0));
  await new Promise((done) => setTimeout(done, 0));
  await new Promise((done) => setTimeout(done, 0));
  assert.deepEqual(
    calls.map((one) => one.method + ' ' + one.url),
    ['POST /pet-xiaobai/plugins/demo/enable', 'GET /pet-xiaobai/plugins'],
  );
  assert.equal(changed, 1, '改动后要通知 hub 刷新概览');
  assert.equal(plugins.pluginView.busy, '');
});

test('installPlugin：目录为空只提示不请求；填了就 POST /plugins/install', async () => {
  const calls: { url: string; method: string }[] = [];
  const target = host();
  respond(calls, () => ({ plugins: [] }));
  dom.byId.set('plugin-source', Object.assign(new FakeNode('input'), { value: '   ' }));

  plugins.installPlugin();
  assert.equal(calls.length, 0, '空目录不该发请求');
  assert.match(target.textContent, /先填一个含 plugin\.json 的本机目录/);

  (dom.byId.get('plugin-source') as FakeNode).value = 'C:/packs/weather-pack';
  plugins.installPlugin();
  await new Promise((done) => setTimeout(done, 0));
  await new Promise((done) => setTimeout(done, 0));
  assert.equal(calls[0]?.url, '/pet-xiaobai/plugins/install');
  assert.equal(calls[0]?.method, 'POST');
});

test('失败态：接口报错落到状态行，且不清空已有清单', async () => {
  const target = host();
  respond([], () => ({ plugins: [{ id: 'a', name: 'A', version: '1' }] }));
  await plugins.loadPlugins();
  const before = plugins.pluginView.plugins.length;

  (globalThis as unknown as Record<string, unknown>).fetch = async () => ({
    ok: false,
    status: 500,
    json: async () => ({ message: '插件目录不可写' }),
  });
  await plugins.loadPlugins();
  assert.equal(plugins.pluginView.plugins.length, before, '失败不该把清单清空');
  assert.match(target.textContent, /插件目录不可写/);
});

test('renderPlugins：加载中且没有清单时只显示一行提示', () => {
  const target = host();
  plugins.pluginView.plugins = [];
  plugins.pluginView.loading = true;
  try {
    plugins.renderPlugins();
    assert.match(target.textContent, /正在读取已装插件/);
  } finally {
    plugins.pluginView.loading = false;
  }
});
