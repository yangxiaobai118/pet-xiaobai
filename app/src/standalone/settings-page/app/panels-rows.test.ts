/**
 * `app/rows.ts` + `app/autostart.ts` + `app/history.ts` 的单测。
 *
 * 这三个模块都只依赖 core / widgets / overlay（都已迁完），所以能用共享假 DOM 直接断言
 * 「画出来的结构 + 交互后的状态」，不需要起页面。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FakeNode, installFakeDom } from './testing/fake-dom.ts';

const dom = installFakeDom();
const rows = await import('./rows.ts');
const autostart = await import('./autostart.ts');
const history = await import('./history.ts');
const core = await import('./core.ts');

/** 在假 DOM 里登记一个可用 id 的容器（面板按 id 取宿主节点）。 */
function host(id: string): FakeNode {
  const node = new FakeNode('div');
  dom.byId.set(id, node);
  return node;
}

/** 让 `callApi` 走到给定的假 fetch。 */
function respond(calls: { url: string; body?: unknown }[], reply: (url: string) => unknown, status = 200): void {
  (globalThis as unknown as Record<string, unknown>).fetch = async (url: string, init: { body?: string }) => {
    calls.push({ url, body: init?.body === undefined ? undefined : JSON.parse(init.body) });
    const body = reply(url);
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    };
  };
}

test('rows：badge / rowItem / statCard / cardWith 的结构', () => {
  const ok = rows.badge('ok', '已开启') as unknown as FakeNode;
  assert.equal(ok.className, 'badge ok');
  assert.equal(ok.children.length, 2);
  assert.equal(ok.children[1]?.textContent, '已开启');

  const row = rows.rowItem('⏻', '开机自启', '已开启', ok as unknown as Node, 'wrapRow') as unknown as FakeNode;
  assert.equal(row.className, 'rowItem wrapRow');
  assert.equal(row.children[0]?.textContent, '⏻');
  assert.equal(row.children[1]?.children[0]?.textContent, '开机自启');
  assert.equal(row.children[1]?.children[1]?.textContent, '已开启');
  assert.equal(row.children[2], ok);

  const stat = rows.statCard('工具调用', '12', '近 24 小时') as unknown as FakeNode;
  assert.equal(stat.className, 'card statCard');
  assert.equal(stat.children[1]?.textContent, '12');
  assert.equal((rows.statCard('a', 'b') as unknown as FakeNode).children.length, 2, '没有说明就不出第三行');

  const card = rows.cardWith('标题', null, [ok as unknown as Node]) as unknown as FakeNode;
  assert.equal(card.className, 'card');
  assert.equal(card.children[0]?.children[0]?.textContent, '标题');
  assert.equal(card.children[1], ok, '没有说明时子节点直接跟在标题后');
});

test('rows：mount 会先清空再换上新节点（含文本与假值过滤）', () => {
  const target = new FakeNode('div');
  target.textContent = '旧内容';
  target.append(new FakeNode('span'));
  rows.mount(target as unknown as HTMLElement, [null, false, '新文本', core.make('b', {}) as unknown as Node]);
  assert.equal(target.children.length, 2, '文本 + 一个元素；假值被过滤');
  assert.equal(target.children[0]?.tag, '#text');
  assert.equal(target.children[0]?.textContent, '新文本');
  rows.mount(null, ['不该炸']);
});

test('rows：sinceText 分档与 nameIn 回退', () => {
  const now = Date.now();
  assert.equal(rows.sinceText(0), '—');
  assert.equal(rows.sinceText(now - 10_000), '刚刚');
  assert.equal(rows.sinceText(now - 5 * 60_000), '5 分钟前');
  assert.equal(rows.sinceText(now - 3 * 3_600_000), '3 小时前');
  assert.equal(rows.sinceText(now - 2 * 86_400_000), '2 天前');

  const list = [{ id: 'a', name: '甲' }, { id: 'b', label: '乙' }, { id: 'c' }];
  assert.equal(rows.nameIn(list, 'a'), '甲');
  assert.equal(rows.nameIn(list, 'b'), '乙', '没有 name 时用 label');
  assert.equal(rows.nameIn(list, 'c'), 'c', '都没有就回 id 本身');
  assert.equal(rows.nameIn(list, 'zzz'), 'zzz', '目录里没有也回 id');
  assert.equal(rows.nameIn(null, 'a'), '');
});

test('autostart：读到状态后画出开关与启动项位置，点按钮会 POST', async () => {
  const calls: { url: string; body?: unknown }[] = [];
  const target = host('autostart-card');
  respond(calls, () => ({
    supported: true,
    enabled: false,
    command: 'pet-xiaobai.exe --autostart',
    target: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
  }));

  await autostart.loadAutostart();
  assert.equal(calls[0]?.url, '/pet-xiaobai/app/autostart');
  assert.equal(target.children[0]?.className, 'card foldCard');
  const card = target.children[0] as FakeNode;
  assert.equal(card.children[0]?.className, 'foldSummary');
  const body = card.children[1] as FakeNode;
  assert.equal(body?.className, 'foldBody');
  const list = body.children[0] as FakeNode;
  const firstRow = list.children[0] as FakeNode;
  assert.match(firstRow.children[1]?.children[1]?.textContent ?? '', /关闭（默认）.*开启后会执行/);
  const actionRow = body.children[1] as FakeNode;
  const button = actionRow.children[0] as FakeNode;
  assert.equal(button.textContent, '开启自启');
  assert.equal(button.disabled, false);

  respond(calls, () => ({ supported: true, enabled: true, command: 'pet-xiaobai.exe --autostart' }));
  button.fire('click');
  await new Promise((done) => setTimeout(done, 0));
  await new Promise((done) => setTimeout(done, 0));
  assert.equal(calls[1]?.url, '/pet-xiaobai/app/autostart');
  assert.deepEqual(calls[1]?.body, { enabled: true });
  assert.equal(autostart.autostartView.state?.enabled, true);
});

test('autostart：宿主不支持时按钮禁用并显示原因', async () => {
  const target = host('autostart-card');
  respond([], () => ({ supported: false, message: '本平台暂不支持开机自启' }));
  await autostart.loadAutostart();
  const card = target.children[0] as FakeNode;
  const body = card.children[1] as FakeNode;
  const list = body.children[0] as FakeNode;
  assert.match(list.children[0]?.children[1]?.children[1]?.textContent ?? '', /本平台暂不支持/);
  const button = (body.children[1] as FakeNode).children[0] as FakeNode;
  assert.equal(button.disabled, true);
  assert.equal(button.className, 'btn ghost');
});

test('autostart：接口失败把错误显示在状态行', async () => {
  const target = host('autostart-card');
  respond([], () => ({ message: '宿主拒绝了这次写入' }), 500);
  await autostart.loadAutostart();
  const card = target.children[0] as FakeNode;
  const body = card.children[1] as FakeNode;
  const status = (body.children[1] as FakeNode).children[1] as FakeNode;
  assert.equal(status.className, 'status error');
  assert.match(status.textContent, /宿主拒绝了这次写入/);
});

test('history：拉取后倒序显示，工具行与审批行文案各自成形', async () => {
  const target = host('history-cards');
  respond([], () => ({
    next: 42,
    entries: [
      {
        kind: 'tool',
        tool: 'builtin:file.write',
        ok: true,
        inputOrigin: 'user-typed',
        durationMs: 12,
        argsSummary: '{"path":"a.txt"}',
        at: Date.now() - 5000,
      },
      {
        kind: 'tool',
        tool: 'builtin:file.write',
        ok: false,
        reason: '被拒绝',
        inputOrigin: 'user-pasted',
        durationMs: 3,
        argsSummary: '{}',
        approval: 'denied',
        at: Date.now() - 6000,
      },
      {
        kind: 'approval',
        tool: 'mcp:feishu.send',
        riskLabel: '写操作',
        verdict: 'pending',
        argsSummary: 'to=xx',
        at: Date.now() - 7000,
      },
    ],
  }));

  await history.loadHistory();
  assert.equal(history.historyView.next, 42);
  assert.equal(history.historyView.entries.length, 3);
  assert.equal(history.historyView.entries[0]?.tool, 'mcp:feishu.send', '最新的在最前');
  assert.equal(history.historyView.loading, false);

  const card = target.children[0] as FakeNode;
  assert.equal(card.className, 'card foldCard');
  const body = card.children[1] as FakeNode;
  const list = body.children[0] as FakeNode;
  assert.equal(list.className, 'rowList');
  assert.equal(list.children.length, 3);

  const toolRow = list.children[2] as FakeNode;
  assert.match(toolRow.children[1]?.children[0]?.textContent ?? '', /builtin:file\.write/);
  assert.equal(toolRow.children[2]?.children[1]?.textContent, '成功');
  assert.match(toolRow.children[1]?.children[2]?.textContent ?? '', /来源 user-typed · 12ms/);

  const failedRow = list.children[1] as FakeNode;
  assert.match(failedRow.children[1]?.children[0]?.textContent ?? '', /失败（被拒绝）/);
  assert.equal(failedRow.children[2]?.children[1]?.textContent, '失败');

  const approvalRow = list.children[0] as FakeNode;
  assert.match(approvalRow.children[1]?.children[0]?.textContent ?? '', /写操作/);
  assert.equal(approvalRow.children[2]?.children[1]?.textContent, '等待中');
});

test('history：空列表与失败态各有一条说明；切视图只管显隐与 aria', async () => {
  const target = host('history-cards');
  respond([], () => ({ entries: [], next: 0 }));
  await history.loadHistory();
  const content = (target.children[0] as FakeNode).children[1].children[0] as FakeNode;
  assert.match(content.textContent, /还没有记录/);

  respond([], () => ({ message: '宿主没响应' }), 500);
  await history.loadHistory();
  assert.match(target.children[0]?.textContent ?? '', /读取失败：宿主没响应/);

  const chat = host('pet-chat-root');
  const records = host('chat-history');
  const dialogBtn = host('chat-view-dialog');
  const historyBtn = host('chat-view-history');
  respond([], () => ({ entries: [], next: 0 }));
  history.selectChatView('history');
  assert.equal(chat.hidden, true);
  assert.equal(records.hidden, false);
  assert.equal(historyBtn.attributes['aria-pressed'], 'true');
  assert.equal(dialogBtn.attributes['aria-pressed'], 'false');
  history.selectChatView('dialog');
  assert.equal(chat.hidden, false);
  assert.equal(records.hidden, true);
});

test('emptyState：说明 + 主按钮（点击回调）；不传动作就只有说明', () => {
  let clicked = 0;
  const withAction = rows.emptyState('空', {
    label: '增加',
    onClick: () => {
      clicked += 1;
    },
  }) as unknown as FakeNode;
  assert.equal(withAction.className, 'emptyState');
  assert.equal(withAction.children[0]?.className, 'empty');
  const btn = withAction.children[1] as FakeNode;
  assert.equal(btn.className, 'btn primary');
  assert.equal(btn.textContent, '增加');
  btn.fire('click');
  assert.equal(clicked, 1);
  const onlyText = rows.emptyState('空') as unknown as FakeNode;
  assert.equal(onlyText.children.length, 1);
});

test('foldCard：details + summary（标题/说明/箭头）+ foldBody；open 决定默认展开', () => {
  const closed = rows.foldCard('标题', '一句说明', [rows.badge('ok', '内容')]) as unknown as FakeNode;
  assert.equal(closed.tag, 'details');
  assert.equal(closed.className, 'card foldCard');
  assert.equal(closed.attributes.open, undefined, '默认收起');
  const summary = closed.children[0] as FakeNode;
  assert.equal(summary.className, 'foldSummary');
  const foldText = summary.children[0] as FakeNode;
  assert.equal(foldText.children[0]?.textContent, '标题');
  assert.equal(foldText.children[1]?.textContent, '一句说明');
  assert.equal(summary.children[1]?.attributes.class, 'foldChevron');
  assert.equal(closed.children[1]?.className, 'foldBody');
  assert.equal(closed.children[1]?.children.length, 1);

  const opened = rows.foldCard('标题', null, [], { open: true }) as unknown as FakeNode;
  assert.equal(opened.attributes.open, 'open');
  assert.equal((opened.children[0] as FakeNode).children[0]?.children.length, 1, '没有 hint 就只有标题');
});

test('foldCard：同一张卡重画后沿用用户的展开状态；箭头是共享 SVG chevron', () => {
  const first = rows.foldCard('记住展开', '说明', []) as unknown as FakeNode;
  assert.equal(first.children[0].children[1]?.tag, 'svg');
  first.open = true;
  first.fire('toggle', { currentTarget: first });
  const second = rows.foldCard('记住展开', '说明', []) as unknown as FakeNode;
  assert.equal(second.attributes.open, 'open', '重画后仍展开');
});
