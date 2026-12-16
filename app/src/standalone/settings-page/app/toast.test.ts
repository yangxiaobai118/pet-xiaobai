/**
 * 设置页 toast（P2）：成功 / 失败的状态回执在右下角统一弹出；同文案去重，最多同时 3 条。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FakeNode, installFakeDom } from './testing/fake-dom.ts';

const dom = installFakeDom();
const core = await import('./core.ts');

test('setStatus → toast：成功 / 失败都弹、同文案 1.2 秒内去重、最多 3 条', () => {
  const host = new FakeNode('div');
  host.id = 'toast-host';
  dom.byId.set('toast-host', host);
  const status = new FakeNode('p');
  status.id = 'status';
  dom.byId.set('status', status);

  core.setStatus(status as unknown as HTMLElement, '已保存设置。', 'ok');
  assert.equal(status.textContent, '已保存设置。');
  assert.equal(host.children.length, 1);
  const okToast = host.children[0] as FakeNode;
  assert.equal(okToast.className, 'toast');
  assert.equal(okToast.attributes['data-kind'], 'ok');
  assert.equal(okToast.attributes.role, 'status');
  assert.equal(okToast.textContent, '已保存设置。');

  core.setStatus(status as unknown as HTMLElement, '已保存设置。', 'ok');
  assert.equal(host.children.length, 1, '1.2 秒内同文案去重');

  core.setStatus(status as unknown as HTMLElement, '保存失败', 'error');
  assert.equal(host.children.length, 2);
  const errorToast = host.children[1] as FakeNode;
  assert.equal(errorToast.attributes['data-kind'], 'error');
  assert.equal(errorToast.attributes.role, 'alert');

  for (const text of ['提示一', '提示二', '提示三']) core.showToast(text, 'info');
  assert.equal(host.children.length, 3, '最多同时 3 条，旧的先让位');
  assert.equal(host.children[host.children.length - 1]?.textContent, '提示三');
});
