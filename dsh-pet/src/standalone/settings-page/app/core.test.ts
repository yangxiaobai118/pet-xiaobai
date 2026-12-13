/**
 * `app/core.ts` 的单测：真模块的第一个样板。
 *
 * 这里不需要 jsdom——本仓库的测试惯例是自写最小假 DOM；本文件只实现断言里用到的那几个方法，
 * 让「模块能 import、能断言」先跑起来（这正是 A1 想要的能力：不再靠 vm 跑整段字符串）。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

/** 最小假节点：只覆盖 `make` / `keyField` / 状态行用到的成员。 */
class FakeNode {
  readonly nodeType = 1;
  readonly children: FakeNode[] = [];
  readonly attributes: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  readonly listeners: Record<string, (() => void)[]> = {};
  readonly tag: string;
  className = '';
  textContent = '';
  firstElementChild: FakeNode | null = null;
  hidden = false;
  checked = false;
  disabled = false;
  value = '';
  type = '';
  autocomplete = '';
  tabIndex = 0;

  constructor(tag: string) {
    this.tag = tag;
  }

  append(...nodes: FakeNode[]): void {
    for (const node of nodes) {
      this.children.push(node);
      if (!this.firstElementChild) this.firstElementChild = node;
    }
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }

  addEventListener(type: string, listener: () => void): void {
    (this.listeners[type] ??= []).push(listener);
  }

  focus(): void {
    /* 测试里不需要真实焦点 */
  }
}

/** 造一份假文档并挂到全局：模块顶层会读 window/document，所以必须在 import 之前装好。 */
function installFakeDom(): { root: FakeNode; byId: Map<string, FakeNode>; replaced: string[] } {
  const root = new FakeNode('html');
  const byId = new Map<string, FakeNode>();
  const doc = {
    documentElement: root,
    createElement: (tag: string) => new FakeNode(tag),
    createElementNS: (_ns: string, tag: string) => new FakeNode(tag),
    createTextNode: (text: string) => {
      const node = new FakeNode('#text');
      node.textContent = text;
      return node;
    },
    getElementById: (id: string) => byId.get(id) ?? null,
  };
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.Node = FakeNode;
  globals.document = doc;
  globals.window = {
    __settingsBoot: {
      routePath: '/pet-xiaobai',
      voices: [{ id: 'azure/x', name: '音色', tag: '', provider: 'Azure' }],
      defaultVoice: 'azure/x',
      fonts: ['f1'],
      displays: ['web'],
      corners: ['top-left'],
      physics: {},
      font: {},
      weights: {},
      powerContextProviderId: 'powercontext',
    },
  };
  const replaced: string[] = [];
  globals.location = { hash: '#token=test-token', pathname: '/standalone-ai/' };
  globals.history = {
    replaceState(_state: unknown, _title: string, url: string) {
      replaced.push(url);
    },
  };
  return { root, byId, replaced };
}

const dom = installFakeDom();
const core = await import('./core.ts');

test('令牌只从地址片段取一次，并立刻把片段抹掉', () => {
  assert.equal(core.TOKEN, 'test-token');
  assert.deepEqual(dom.replaced, ['/standalone-ai/']);
});

test('make：class / text / 布尔属性 / 事件 / 子节点', () => {
  let clicked = 0;
  const node = core.make('div', { class: 'card', text: '标题', hidden: true, onclick: () => (clicked += 1) }, [
    '子文本',
    null,
    false,
    core.make('span', { class: 'cardTitle' }),
  ]) as unknown as FakeNode;
  assert.equal(node.className, 'card');
  assert.equal(node.textContent, '标题');
  assert.equal(node.hidden, true);
  assert.equal(node.children.length, 2, '假值子节点必须被跳过');
  assert.equal(node.children[0]?.tag, '#text');
  assert.equal(node.children[1]?.tag, 'span');
  assert.equal(node.attributes.class, undefined, 'class 走属性直写，不该再 setAttribute 一份');
  node.listeners.click?.[0]?.();
  assert.equal(clicked, 1);
});

test('setStatus：文案与 error/ok 两个标记', () => {
  const node = core.make('p', {}) as unknown as FakeNode;
  core.setStatus(node as unknown as HTMLElement, '已保存设置。', 'ok');
  assert.equal(node.textContent, '已保存设置。');
  assert.equal(node.dataset.ok, 'true');
  assert.equal(node.dataset.error, 'false');
  core.setStatus(node as unknown as HTMLElement, '坏了', 'error');
  assert.equal(node.dataset.error, 'true');
  assert.equal(node.dataset.ok, 'false');
  core.setStatus(null, '不该炸');
});

test('applyAppearance：三个合法名原样，脏值回退 classic', () => {
  for (const [value, expected] of [
    ['macos', 'macos'],
    ['glass', 'glass'],
    ['ios', 'ios'],
    ['classic', 'classic'],
    ['nope', 'classic'],
    [undefined, 'classic'],
  ] as const) {
    core.applyAppearance(value);
    assert.equal(dom.root.attributes['data-appearance'], expected);
  }
});

test('bindKeyEye：点眼睛切换明文/密文与 aria 状态', () => {
  const input = core.make('input', { type: 'password' }) as unknown as FakeNode;
  const button = core.make('button', {}) as unknown as FakeNode;
  core.bindKeyEye(input as unknown as HTMLInputElement, button as unknown as HTMLElement);
  assert.equal(button.children.length, 2, '两个 SVG 图标只补一次');
  button.listeners.click?.[0]?.();
  assert.equal(input.type, 'text');
  assert.equal(button.dataset.visible, 'true');
  assert.equal(button.attributes['aria-pressed'], 'true');
  button.listeners.click?.[0]?.();
  assert.equal(input.type, 'password');
  assert.equal(button.attributes['aria-label'], '显示密码');
});

test('callApi：带令牌头、403/429 与普通失败都给出能照做的中文', async () => {
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const globals = globalThis as unknown as Record<string, unknown>;
  const respond = (status: number, body: unknown) => {
    globals.fetch = async (url: string, init: { headers: Record<string, string> }) => {
      seen.push({ url, headers: init.headers });
      return { ok: status >= 200 && status < 300, status, json: async () => body };
    };
  };

  respond(200, { ok: true });
  assert.deepEqual(await core.callApi('GET', '/config'), { ok: true });
  assert.equal(seen[0]?.url, '/pet-xiaobai/config');
  assert.equal(seen[0]?.headers['X-Pet-Xiaobai-Token'], 'test-token');

  respond(403, {});
  await assert.rejects(() => core.callApi('GET', '/config'), /打开凭据已失效/);
  respond(429, {});
  await assert.rejects(() => core.callApi('GET', '/config'), /保存过于频繁/);
  respond(500, { message: '宿主拒绝了这次保存' });
  await assert.rejects(() => core.callApi('GET', '/config'), /宿主拒绝了这次保存/);
  respond(500, {});
  await assert.rejects(() => core.callApi('GET', '/config'), /本机接口暂时无法处理请求/);
});
