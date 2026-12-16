/**
 * 设置页「关于」折叠卡（P0）的单测：版本 / 数据目录 / 日志 / 仓库。
 *
 * 数据来自启动数据（版本 / 仓库）与 `/config/meta`（目录 / 日志），这里只装假 DOM 验证结构。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FakeNode, installFakeDom } from './testing/fake-dom.ts';

const dom = installFakeDom();
const core = await import('./core.ts');
const about = await import('./about.ts');

test('aboutCard：详情卡默认收起，四行内容来自 boot 与 meta', () => {
  core.state.meta = {
    user: 'C:/data/main-config.jsonc',
    logs: 'C:/data/logs.txt',
    storage: [
      { key: 'userData', path: 'C:/data', exists: true },
      { key: 'package', path: 'C:/app', exists: true },
    ],
  };
  const card = about.aboutCard() as unknown as FakeNode;
  assert.equal(card.tag, 'details');
  assert.equal(card.className, 'card foldCard');
  assert.equal(card.attributes.open, undefined, '默认收起');
  const summary = card.children[0] as FakeNode;
  assert.equal(summary.className, 'foldSummary');
  assert.match(summary.textContent, /关于/);
  const body = card.children[1] as FakeNode;
  assert.equal(body.className, 'foldBody');
  assert.match(body.textContent, /0\.0\.0-test/);
  assert.match(body.textContent, /C:\/data/);
  assert.match(body.textContent, /C:\/data\/logs\.txt/);
  // 仓库是外链：新窗口 + noopener
  const link = body.children[3]?.children[1] as FakeNode;
  assert.equal(link.tag, 'a');
  assert.equal(link.attributes.href, 'https://example.test/pet-xiaobai');
  assert.equal(link.attributes.target, '_blank');
  assert.match(link.attributes.rel ?? '', /noopener/);
  // 检查更新：指向 releases/latest，也是新窗口外链
  const update = body.children[4]?.children[1] as FakeNode;
  assert.equal(update.tag, 'a');
  assert.equal(update.attributes.href, 'https://example.test/pet-xiaobai/releases/latest');
  assert.equal(update.attributes.target, '_blank');
  assert.match(update.textContent, /检查更新/);
});

test('renderAboutCard：挂到 #about-card；没有 meta 时写「读不到」而不是 undefined', () => {
  const host = new FakeNode('div');
  dom.byId.set('about-card', host);
  core.state.meta = null;
  about.renderAboutCard();
  assert.equal(host.children.length, 1);
  assert.match(host.textContent, /读不到/);
  assert.doesNotMatch(host.textContent, /undefined/);
});
