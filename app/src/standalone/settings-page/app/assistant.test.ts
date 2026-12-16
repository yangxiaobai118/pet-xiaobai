/**
 * `app/assistant.ts`（助理分区的数据层）的单测：文案、草稿与提交体、状态文案、白名单采纳、
 * 保存的两类失败、删除已有通道的写回与回滚、测试消息的前置校验。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FakeNode, installFakeDom } from './testing/fake-dom.ts';

const dom = installFakeDom();
const assistant = await import('./assistant.ts');
const overviewModule = await import('./overview.ts');

/** 装最小状态与只读数据。 */
function seed(): void {
  assistant.assistantChannelView.draft = assistant.assistantChannelDraft({
    channels: [
      {
        id: 'feishu',
        type: 'feishu',
        enabled: true,
        allowedSenders: ['ou_a'],
        allowedChats: ['oc_1', 'oc_2'],
        hasVerificationToken: true,
        hasBotWebhook: true,
        hasAppId: true,
        hasAppSecret: true,
      },
      { id: 'telegram', type: 'telegram', enabled: false, hasBotToken: true },
    ],
  });
  assistant.assistantChannelView.savedIds = new Set(['feishu', 'telegram']);
  assistant.assistantChannelView.issues = {};
  assistant.assistantChannelView.probes = {};
  assistant.assistantChannelView.probing = {};
  assistant.assistantChannelView.dirty = false;
  assistant.assistantChannelView.note = '';
  assistant.assistantChannelView.noteBad = false;
  assistant.assistantChannelView.overwrite = false;
  assistant.assistantChannelView.open = {};
  assistant.setAssistantRenderer(() => undefined);
  overviewModule.setOverviewData({
    runs: null,
    approvals: null,
    stats: null,
    memoryOverview: null,
    ai: null,
    voices: null,
    hear: null,
    memoryProviders: null,
    balanceProviders: null,
    channels: { channels: [] },
    sessions: null,
    outbox: null,
    todos: null,
    notes: null,
    snapshot: null,
    latency: null,
    mcp: null,
  } as Parameters<typeof overviewModule.setOverviewData>[0]);
}

/** 假 fetch。 */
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
    return { ok: status >= 200 && status < 300, status, json: async () => body, blob: async () => ({ size: 1 }) };
  };
}

const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

test('文案助手：类型 / 首个密钥框 / 出站种类 / 审批终态 / 环境变量名', () => {
  assert.equal(assistant.assistantTypeLabel('feishu'), '飞书');
  assert.equal(assistant.assistantTypeLabel('telegram'), 'Telegram 机器人');
  assert.equal(assistant.assistantTypeLabel('webhook'), '通用 webhook');
  assert.equal(assistant.assistantFirstKeyField('telegram'), 'botToken');
  assert.equal(assistant.assistantFirstKeyField('webhook'), 'inboundSecret');
  assert.equal(assistant.assistantFirstKeyField('feishu'), 'verificationToken');
  assert.equal(assistant.outboundKindLabel('reply'), '回复');
  assert.equal(assistant.outboundKindLabel('approval'), '审批');
  assert.equal(assistant.outboundKindLabel('weird'), 'weird');
  assert.equal(assistant.outboundKindLabel(undefined), '—');
  assert.equal(assistant.verdictLabel('approved'), '已批准');
  assert.equal(assistant.verdictLabel('pending'), '等你确认');
  assert.equal(assistant.assistantChannelEnvName('feishu', 'signSecret'), 'DSH_PET_FEISHU_SIGN_SECRET');
  assert.equal(assistant.assistantChannelEnvName('feishu', 'appId'), 'DSH_PET_FEISHU_APP_ID');
  assert.equal(assistant.assistantChannelEnvName('feishu', 'appSecret'), 'DSH_PET_FEISHU_APP_SECRET');
  assert.equal(assistant.assistantChannelEnvName('telegram', 'botToken'), 'DSH_PET_TELEGRAM_BOT_TOKEN');
  assert.equal(assistant.assistantChannelEnvName('webhook', 'outboundUrl'), 'DSH_PET_WEBHOOK_OUTBOUND_URL');
  assert.equal(assistant.assistantChannelEnvName('nope', 'x'), '');
});

test('assistantListOf：逗号分隔去空白、去空项、去重', () => {
  assert.deepEqual(assistant.assistantListOf(' a, b ,, a '), ['a', 'b']);
  assert.deepEqual(assistant.assistantListOf(''), []);
  assert.deepEqual(assistant.assistantListOf(null), []);
});

test('草稿与提交体：密钥留空不提交；allowedChats 只给 telegram/feishu', () => {
  seed();
  const rows = assistant.assistantChannelView.draft!;
  assert.equal(rows[0]?.hasVerificationToken, true);
  assert.equal(rows[0]?.hasAppId, true);
  assert.equal(rows[0]?.hasAppSecret, true);
  assert.equal(rows[0]?.verificationToken, '', '密钥框永远从空开始');
  assert.equal(rows[0]?.appId, '', '收图凭证框也永远从空开始');
  assert.equal(rows[0]?.appSecret, '');

  const body = assistant.assistantChannelBody().channels;
  assert.deepEqual(body[0], {
    id: 'feishu',
    type: 'feishu',
    enabled: true,
    allowedSenders: ['ou_a'],
    allowedChats: ['oc_1', 'oc_2'],
  });
  assert.deepEqual(body[1], { id: 'telegram', type: 'telegram', enabled: false, allowedSenders: [], allowedChats: [] });

  // 填了密钥与地址才提交
  rows[0]!.verificationToken = ' tok ';
  rows[0]!.botWebhook = 'https://x.test/hook';
  const filled = assistant.assistantChannelBody().channels[0] as Record<string, unknown>;
  assert.equal(filled.verificationToken, 'tok');
  assert.equal(filled.botWebhook, 'https://x.test/hook');

  // 收图凭证：填了才提交，并去掉首尾空白；两项各自独立提交（要不要一起填由服务端/界面提示把关）
  rows[0]!.appId = ' cli_app ';
  rows[0]!.appSecret = ' app-secret ';
  const withImage = assistant.assistantChannelBody().channels[0] as Record<string, unknown>;
  assert.equal(withImage.appId, 'cli_app');
  assert.equal(withImage.appSecret, 'app-secret');

  // webhook 类型：不带 allowedChats
  assistant.assistantChannelView.draft = assistant.assistantChannelDraft({
    channels: [{ id: 'webhook', type: 'webhook', outboundUrl: 'https://y.test/out' }],
  });
  const hook = assistant.assistantChannelBody().channels[0] as Record<string, unknown>;
  assert.equal('allowedChats' in hook, false);
  assert.equal(hook.outboundUrl, 'https://y.test/out');
});

test('assistantChannelState：四种状态各说清一件事', () => {
  const row = assistant.assistantChannelDraft({ channels: [{ id: 'feishu' }] })[0]!;
  assert.match(assistant.assistantChannelState(row, false, false, false), /未保存/);
  assert.match(assistant.assistantChannelState({ ...row, enabled: false }, true, false, false), /已停用/);
  assert.match(assistant.assistantChannelState(row, true, true, false), /已生效/);
  assert.match(assistant.assistantChannelState(row, true, false, true), /还没生效/);
  assert.match(assistant.assistantChannelState(row, true, false, false), /启用中/);
});

test('adoptAssistantChannelReject：把被拒的 id 填进白名单并展开那一行', () => {
  seed();
  assistant.adoptAssistantChannelReject(0, 'sender', 'ou_b');
  assert.equal(assistant.assistantChannelView.draft?.[0]?.allowedSenders, 'ou_a, ou_b');
  assert.equal(assistant.assistantChannelView.open.feishu, true);
  assert.match(assistant.assistantChannelView.note, /已把 ou_b 填进「允许的发送者」/);
  assistant.adoptAssistantChannelReject(0, 'chat', 'oc_3');
  assert.equal(assistant.assistantChannelView.draft?.[0]?.allowedChats, 'oc_1, oc_2, oc_3');
  assert.equal(assistant.assistantChannelView.dirty, true);
});

test('addAssistantChannel / toggleAssistantChannel：加一条并展开，再点一次收起', () => {
  seed();
  assistant.addAssistantChannel('webhook');
  const rows = assistant.assistantChannelView.draft!;
  assert.equal(rows.length, 3);
  assert.equal(rows[2]?.id, 'webhook');
  assert.equal(rows[2]?.enabled, true);
  assert.equal(assistant.assistantChannelView.open.webhook, true);
  assert.match(assistant.assistantChannelView.note, /已加一条「通用 webhook」/);

  assistant.toggleAssistantChannel('webhook');
  assert.equal(assistant.assistantChannelView.open.webhook, false);
  assistant.toggleAssistantChannel('webhook');
  assert.equal(assistant.assistantChannelView.open.webhook, true);
});

test('saveAssistantChannels：issues + needOverwrite 落到界面并展开被拒行；成功后写回 savedIds 并收起表单', async () => {
  seed();
  const calls: { url: string; method: string; body?: unknown }[] = [];
  let put = 0;
  (globalThis as unknown as Record<string, unknown>).fetch = async (
    url: string,
    init: { method?: string; body?: string },
  ) => {
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: init?.body === undefined ? undefined : JSON.parse(init.body),
    });
    if ((init?.method ?? 'GET') === 'PUT') {
      put += 1;
      if (put === 1) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: false,
            message: '两条不合规',
            issues: [{ index: 1, message: '缺少命令' }],
            needOverwrite: true,
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          channels: [{ id: 'feishu', pending: false }],
          pending: [{ id: 'telegram', label: 'Telegram 机器人' }],
          config: { channels: [{ id: 'feishu' }] },
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };

  await assistant.saveAssistantChannels();
  assert.equal(assistant.assistantChannelView.issues[1], '缺少命令');
  assert.equal(assistant.assistantChannelView.overwrite, true);
  assert.equal(assistant.assistantChannelView.noteBad, true);
  assert.equal(assistant.assistantChannelView.open.telegram, true, '被拒的行要展开');

  await assistant.saveAssistantChannels(true);
  assert.equal((calls[1]?.body as { overwrite?: boolean }).overwrite, true);
  assert.equal(assistant.assistantChannelView.noteBad, false);
  assert.match(assistant.assistantChannelView.note, /还没生效：原因见上面/);
  assert.equal(assistant.assistantChannelView.dirty, false);
  assert.deepEqual([...(assistant.assistantChannelView.savedIds ?? [])], ['feishu']);
  assert.deepEqual(assistant.assistantChannelView.open, {}, '保存成功后收起所有表单');
});

test('removeAssistantChannel：已有的通道要确认并立刻写回，失败则放回草稿', async () => {
  seed();
  const calls: { url: string; method: string }[] = [];
  (globalThis as unknown as Record<string, unknown>).fetch = async (url: string, init: { method?: string }) => {
    calls.push({ url, method: init?.method ?? 'GET' });
    if ((init?.method ?? 'GET') === 'PUT')
      return { ok: true, status: 200, json: async () => ({ ok: false, message: '写盘失败' }) };
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const pending = assistant.removeAssistantChannel(0);
  await tick();
  const mask = dom.body.children[dom.body.children.length - 1] as FakeNode;
  const actions = (mask.children[0] as FakeNode).children[2] as FakeNode;
  actions.children[1]?.fire('click');
  await pending;
  assert.equal(
    calls.some((one) => one.method === 'PUT'),
    true,
  );
  assert.equal(assistant.assistantChannelView.draft?.length, 2, '写回失败要把这条放回去');
  assert.equal(assistant.assistantChannelView.noteBad, true);
});

test('sendAssistantPing：空文本/空会话先拦；正常入队后回执带会话与通道', async () => {
  seed();
  const status = new FakeNode('p');
  dom.byId.set('assistant-ping-status', status);
  dom.byId.set('assistant-ping-text', Object.assign(new FakeNode('input'), { value: '   ' }));
  dom.byId.set('assistant-ping-conversation', Object.assign(new FakeNode('input'), { value: 'panel-test' }));
  await assistant.sendAssistantPing();
  assert.match(status.textContent, /先写一句话/);
  assert.equal(status.dataset.error, 'true');

  (dom.byId.get('assistant-ping-text') as FakeNode).value = '你好';
  (dom.byId.get('assistant-ping-conversation') as FakeNode).value = '';
  await assistant.sendAssistantPing();
  assert.match(status.textContent, /先填会话 id/);

  (dom.byId.get('assistant-ping-conversation') as FakeNode).value = 'panel-test';
  const calls: { url: string; method: string; body?: unknown }[] = [];
  respond(calls, () => ({ body: { ok: true, sessionId: 'assistant:loopback:panel-test' } }));
  await assistant.sendAssistantPing();
  assert.equal(calls[0]?.url, '/pet-xiaobai/assistant/inbound');
  assert.deepEqual(calls[0]?.body, {
    text: '你好',
    conversationId: 'panel-test',
    senderId: 'settings-panel',
    channelId: 'loopback',
  });
  assert.match(status.textContent, /已入队（会话 assistant:loopback:panel-test）/);
  assert.equal(status.dataset.ok, 'true');
});
