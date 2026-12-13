/**
 * `app/avatar.ts` + `app/model-picker.ts` 的单测。
 *
 * 头像这块要钉住三件事：① 预览走「带令牌 fetch → blob」而不是直接塞 img src；
 * ② 超长边先缩再传、上限内原样传；③ 上传成功后版本号变化、状态行换文案。
 * 模型下拉钉住：候选显示名、请求体（协议/地址/密钥）、拉取后弹菜单、失败态。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FakeNode, installFakeDom } from './testing/fake-dom.ts';

const dom = installFakeDom();
const core = await import('./core.ts');
const avatar = await import('./avatar.ts');
const picker = await import('./model-picker.ts');

/** 让输入框可被 `byId` 找到（面板按 id 取）。 */
function input(id: string, value = ''): FakeNode {
  const node = new FakeNode('input');
  node.value = value;
  node.id = id;
  dom.byId.set(id, node);
  return node;
}

test('avatarSrc：内置条目不带 root，文件宠物带 root，版本号随上传变化', () => {
  assert.match(avatar.avatarSrc(''), /^\/pet-xiaobai\/logo\?v=\d+$/);
  assert.match(avatar.avatarSrc('weather-pack'), /^\/pet-xiaobai\/logo\?root=weather-pack&v=\d+$/);
  assert.match(avatar.avatarSrc('  '), /^\/pet-xiaobai\/logo\?v=\d+$/);
});

test('encodeAvatar：上限内原样转 base64，超限先缩再编 PNG', async () => {
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.FileReader = class {
    result = 'data:image/png;base64,ORIGINAL';
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    readAsDataURL(): void {
      this.onload?.();
    }
  };
  globals.createImageBitmap = async () => ({ width: 128, height: 64 });
  assert.equal(await avatar.encodeAvatar({ size: 10 } as unknown as Blob), 'ORIGINAL');

  // 超过长边上限：canvas 缩放后走 toDataURL
  globals.createImageBitmap = async () => ({ width: 1024, height: 512 });
  let drawn: { w: number; h: number } | null = null;
  globals.document = Object.assign(globals.document as object, {
    createElement: (tag: string) => {
      const node = new FakeNode(tag) as FakeNode & {
        width?: number;
        height?: number;
        getContext?: () => { drawImage: () => void } | null;
        toDataURL?: () => string;
      };
      node.getContext = () => ({
        drawImage: () => {
          drawn = { w: node.width ?? 0, h: node.height ?? 0 };
        },
      });
      node.toDataURL = () => 'data:image/png;base64,RESIZED';
      return node;
    },
  });
  assert.equal(await avatar.encodeAvatar({ size: 10 } as unknown as Blob), 'RESIZED');
  assert.deepEqual(drawn, { w: 512, h: 256 });
});

test('loadAvatar：先 fetch（带令牌）再挂 blob，失败保持空白', async () => {
  const globals = globalThis as unknown as Record<string, unknown>;
  const seen: { url: string; headers: Record<string, string> }[] = [];
  globals.URL = { createObjectURL: () => 'blob:avatar-1', revokeObjectURL: () => undefined };
  globals.fetch = async (url: string, init: { headers: Record<string, string> }) => {
    seen.push({ url, headers: init.headers });
    return { ok: true, status: 200, blob: async () => ({ size: 1 }) };
  };
  const image = new FakeNode('img') as unknown as HTMLImageElement & { src: string; dataset: Record<string, string> };
  await avatar.loadAvatar(image, '');
  assert.equal(seen[0]?.headers['X-Pet-Xiaobai-Token'], core.TOKEN);
  assert.match(seen[0]?.url ?? '', /^\/pet-xiaobai\/logo\?v=\d+$/);
  assert.equal(image.src, 'blob:avatar-1');

  globals.fetch = async () => ({ ok: false, status: 403 });
  const second = new FakeNode('img') as unknown as HTMLImageElement & { src: string };
  second.src = '';
  await avatar.loadAvatar(second, '');
  assert.equal(second.src, '', '取不到图就保持空白，不抛错');
});

test('uploadAvatar：编码→POST→版本号自增→状态行换成已更新', async () => {
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.createImageBitmap = async () => ({ width: 64, height: 64 });
  globals.FileReader = class {
    result = 'data:image/png;base64,UPLOAD';
    onload: (() => void) | null = null;
    readAsDataURL(): void {
      this.onload?.();
    }
  };
  globals.URL = { createObjectURL: () => 'blob:avatar-2', revokeObjectURL: () => undefined };
  const calls: { url: string; body?: unknown }[] = [];
  globals.fetch = async (url: string, init: { body?: string }) => {
    if (url.includes('/pet-avatar')) {
      calls.push({ url, body: init.body === undefined ? undefined : JSON.parse(init.body) });
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    return { ok: true, status: 200, blob: async () => ({ size: 1 }) };
  };
  const result = new FakeNode('p');
  const image = new FakeNode('img') as unknown as HTMLImageElement;
  const before = avatar.avatarSrc('');
  await avatar.uploadAvatar('weather-pack', { size: 10 } as unknown as Blob, result as unknown as HTMLElement, image);
  assert.equal(calls[0]?.url, '/pet-xiaobai/pet-avatar?root=weather-pack');
  assert.deepEqual(calls[0]?.body, { base64: 'UPLOAD' });
  assert.notEqual(avatar.avatarSrc(''), before, '上传成功后版本号必须变化');
  assert.equal(result.textContent, '头像已更新。');
  assert.equal(result.dataset.ok, 'true');

  // 失败：宿主回 ok:false + message
  globals.fetch = async (url: string) =>
    url.includes('/pet-avatar')
      ? { ok: true, status: 200, json: async () => ({ ok: false, message: '只允许图片' }) }
      : { ok: true, status: 200, blob: async () => ({ size: 1 }) };
  await avatar.uploadAvatar('weather-pack', { size: 10 } as unknown as Blob, result as unknown as HTMLElement, image);
  assert.equal(result.textContent, '只允许图片');
  assert.equal(result.dataset.error, 'true');
});

test('avatarRow：内置条目只预览（无上传按钮），文件宠物给上传按钮', () => {
  const builtin = avatar.avatarRow({}) as unknown as FakeNode;
  const builtinBox = builtin.children[1] as FakeNode;
  assert.match(builtinBox.children[0]?.textContent ?? '', /内置条目固定用包里的 logo/);
  assert.equal(
    builtinBox.children.some((node) => node.tag === 'button'),
    false,
    '内置条目不该出现上传按钮',
  );

  const pack = avatar.avatarRow({ assetRoot: 'weather-pack' }) as unknown as FakeNode;
  const packBox = pack.children[1] as FakeNode;
  assert.match(packBox.children[0]?.textContent ?? '', /超过长边 512 会自动缩小/);
  assert.equal(
    packBox.children.some((node) => node.tag === 'button'),
    true,
  );
});

test('modelLabel：名字与 id 不同才带括号', () => {
  assert.equal(picker.modelLabel({ id: 'gpt-4o', name: 'GPT-4o' }), 'GPT-4o（gpt-4o）');
  assert.equal(picker.modelLabel({ id: 'echo', name: 'echo' }), 'echo');
  assert.equal(picker.modelLabel({ id: 'plain' }), 'plain');
});

test('fetchModelOptions：请求体带协议/地址/密钥，拉到候选后弹菜单并填入', async () => {
  const model = input('model', '');
  input('baseUrl', ' https://api.example.test/v1 ');
  input('apiKey', 'sk-test');
  dom.byId.set('model-result', new FakeNode('p'));
  dom.byId.set('model-combo', new FakeNode('div'));
  const toggle = new FakeNode('button') as unknown as HTMLButtonElement;

  const calls: { url: string; body?: unknown }[] = [];
  (globalThis as unknown as Record<string, unknown>).fetch = async (url: string, init: { body?: string }) => {
    calls.push({ url, body: init.body === undefined ? undefined : JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ ok: true, models: [{ id: 'a' }, { id: 'b', name: '妹' }] }) };
  };
  await picker.fetchModelOptions(toggle, () => 'anthropic');
  assert.equal(calls[0]?.url, '/standalone-ai/models');
  assert.deepEqual(calls[0]?.body, {
    protocol: 'anthropic',
    baseUrl: 'https://api.example.test/v1',
    apiKey: 'sk-test',
  });
  const menu = dom.body.children.find((node) => node.className === 'selectMenu') as FakeNode;
  assert.ok(menu, '拉到候选后要弹菜单');
  // 菜单结构：[搜索行, 候选 a, 候选 b, 空提示行]
  assert.equal(menu.children[0]?.className, 'selectSearchRow');
  menu.children[2]?.fire('click');
  assert.equal(model.value, 'b');
  assert.equal(core.state.dirty, true);

  // 地址一改：候选作废，状态行清空
  picker.forgetModelOptions();
  assert.equal(dom.byId.get('model-result')?.textContent, '');
});

test('fetchModelOptions：空候选 / 403 / 失败各给一条人话', async () => {
  dom.byId.set('model-result', new FakeNode('p'));
  const toggle = new FakeNode('button') as unknown as HTMLButtonElement;
  const globals = globalThis as unknown as Record<string, unknown>;

  globals.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, models: [] }) });
  await picker.fetchModelOptions(toggle, () => '');
  assert.match(dom.byId.get('model-result')?.textContent ?? '', /没有返回任何模型/);

  globals.fetch = async () => ({ ok: false, status: 403 });
  await picker.fetchModelOptions(toggle, () => '');
  assert.match(dom.byId.get('model-result')?.textContent ?? '', /打开凭据已失效/);

  globals.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: false, message: '连不上端点' }) });
  await picker.fetchModelOptions(toggle, () => '');
  assert.match(dom.byId.get('model-result')?.textContent ?? '', /连不上端点/);
  assert.equal(toggle.disabled, false, '无论成败都要把按钮放开');
});

test('wireModelPicker：补箭头、点一次就请求、地址输入作废候选', async () => {
  picker.forgetModelOptions();
  const toggle = input('model-toggle') as unknown as HTMLButtonElement & FakeNode;
  input('baseUrl', 'https://x.test');
  dom.byId.set('model-result', new FakeNode('p'));
  let asked = 0;
  (globalThis as unknown as Record<string, unknown>).fetch = async () => {
    asked += 1;
    return { ok: true, status: 200, json: async () => ({ ok: true, models: [{ id: 'a' }] }) };
  };
  picker.wireModelPicker(() => 'openai-compatible');
  assert.equal(
    toggle.children.some((node) => node.tag === 'svg'),
    true,
    '要补一个小箭头',
  );
  toggle.fire('click');
  await new Promise((done) => setTimeout(done, 0));
  await new Promise((done) => setTimeout(done, 0));
  assert.equal(asked, 1);
});
