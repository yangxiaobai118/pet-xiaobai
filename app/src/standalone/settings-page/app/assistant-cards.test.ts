/**
 * `app/assistant-cards.ts` 的单测：通道配置卡的摘要行、按类型展开的字段、被环境变量覆盖的只读态、
 * 未生效原因、被拒一键采纳、以及「加一条」下拉只在有类型可加时出现。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FakeNode, installFakeDom } from './testing/fake-dom.ts';

const dom = installFakeDom();

/** 在子树里按文本找第一个节点（找不到返回 undefined）。 */
function findByText(node: FakeNode, text: string): FakeNode | undefined {
  if (node.textContent === text) return node;
  for (const child of node.children) {
    const hit = findByText(child, text);
    if (hit) return hit;
  }
  return undefined;
}
/** 折叠卡的 body（foldCard 的 children[1]）；卡内结构断言都从 body 里找。 */
function bodyOf(card: FakeNode): FakeNode {
  return card.children[1] as FakeNode;
}

const assistant = await import('./assistant.ts');
const cards = await import('./assistant-cards.ts');

/** 装草稿状态。 */
function seed(): void {
  assistant.assistantChannelView.draft = assistant.assistantChannelDraft({
    channels: [
      { id: 'feishu', type: 'feishu', enabled: true, allowedSenders: ['ou_a'], hasVerificationToken: true },
      { id: 'telegram', type: 'telegram', enabled: true, hasBotToken: true },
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
}

test('摘要行：默认收起，只显示类型、状态与三个动作按钮', () => {
  seed();
  const card = cards.assistantChannelConfigCard({ overridden: {} }, [], []) as unknown as FakeNode;
  const list = bodyOf(card).children.find((node) => node.className === 'rowList') as FakeNode;
  assert.equal(list.className, 'rowList');
  assert.equal(list.children.length, 2, '两条通道各一行');
  const row = list.children[0] as FakeNode;
  assert.match(row.textContent, /飞书（feishu）/);
  assert.match(row.textContent, /已保存 · 启用中/);
  const actions = row.children[2] as FakeNode;
  assert.deepEqual(
    actions.children.map((node) => node.textContent),
    ['编辑', '测试连接', '删除'],
  );
});

test('展开飞书：四个密钥框（都带眼睛）+ 发送者/会话白名单；已保存的给「留空保持」', () => {
  seed();
  assistant.assistantChannelView.open = { feishu: true };
  const card = cards.assistantChannelConfigCard({ overridden: {} }, [], []) as unknown as FakeNode;
  const list = bodyOf(card).children.find((node) => node.className === 'rowList') as FakeNode;
  const row = list.children[0] as FakeNode;
  const main = row.children[1] as FakeNode;
  const text = main.textContent;
  assert.match(text, /事件订阅 Verification Token/);
  assert.match(text, /自定义机器人 webhook/);
  assert.match(text, /Encrypt Key（可选）/);
  assert.match(text, /机器人签名密钥（可选）/);
  assert.match(text, /App ID（可选，收图片用）/);
  assert.match(text, /App Secret（可选，收图片用）/);
  assert.match(text, /两项要一起填/);
  assert.match(text, /允许的发送者/);
  assert.match(text, /已保存（留空保持）/, '已存过的密钥给「留空保持」');
  // 密钥框是密码类型且带眼睛（keyField 里多一个按钮）
  const passwordField = main.children.find((node) => node.textContent?.includes('Verification Token')) as FakeNode;
  const keyWrap = passwordField.children[1] as FakeNode;
  assert.equal(keyWrap.className, 'keyField');
  assert.equal((keyWrap.children[0] as FakeNode).attributes.type, 'password');
  // App ID 是普通文本框；App Secret 是带眼睛的密码框
  const appIdField = main.children.find((node) => node.textContent?.includes('App ID（可选')) as FakeNode;
  assert.equal((appIdField.children[1] as FakeNode).attributes.type, 'text');
  const appSecretField = main.children.find((node) => node.textContent?.includes('App Secret（可选')) as FakeNode;
  const appSecretWrap = appSecretField.children[1] as FakeNode;
  assert.equal(appSecretWrap.className, 'keyField');
  assert.equal((appSecretWrap.children[0] as FakeNode).attributes.type, 'password');
});

test('被环境变量覆盖的字段只读，并写明是哪个变量', () => {
  seed();
  assistant.assistantChannelView.open = { feishu: true };
  const card = cards.assistantChannelConfigCard(
    { overridden: { feishu: ['verificationToken'] } },
    [],
    [],
  ) as unknown as FakeNode;
  const list = bodyOf(card).children.find((node) => node.className === 'rowList') as FakeNode;
  const main = (list.children[0] as FakeNode).children[1] as FakeNode;
  const field = main.children.find((node) => node.textContent?.includes('Verification Token')) as FakeNode;
  const control = field.children[1] as FakeNode;
  const input = control.className === 'keyField' ? (control.children[0] as FakeNode) : control;
  assert.equal(input.disabled, true);
  assert.match(field.textContent, /被环境变量 DSH_PET_FEISHU_VERIFICATION_TOKEN 覆盖（这里只读）/);
  assert.match((list.children[0] as FakeNode).textContent ?? '', /1 个字段被环境变量覆盖/);
});

test('未生效原因 / 测试结果 / 最近一条消息 / 被拒一键采纳', () => {
  seed();
  assistant.assistantChannelView.probes = { 1: { state: 'bad', text: '连不上（先把 tg-bridge 跑起来）' } };
  const live = [
    {
      id: 'telegram',
      status: {
        lastRejectKind: 'sender',
        lastRejectId: '777',
        lastSenderId: '777',
        lastChatId: '777',
        lastChatType: 'private',
        lastText: '在吗',
      },
    },
  ];
  const pending = [{ id: 'telegram', label: 'Telegram 机器人', reason: '白名单里没有发送者' }];
  const card = cards.assistantChannelConfigCard({ overridden: {} }, live, pending) as unknown as FakeNode;
  const list = bodyOf(card).children.find((node) => node.className === 'rowList') as FakeNode;
  const row = list.children[1] as FakeNode;
  const text = row.textContent;
  assert.match(text, /没生效：白名单里没有发送者/);
  assert.match(text, /✗ 连不上（先把 tg-bridge 跑起来）/);
  assert.match(text, /最近一条消息：发送者 777 · 会话 777（private）「在吗」/);
  assert.match(text, /刚才有条消息被拒：发送者 777 不在白名单/);
  assert.match(text, /把 777 加进「允许的发送者」/);
  // 点一键采纳：草稿的 allowedSenders 被填上
  const btn = findByText(row, '把 777 加进「允许的发送者」') as FakeNode;
  btn.fire('click');
  assert.equal(assistant.assistantChannelView.draft?.[1]?.allowedSenders, '777');
});

test('加一条：已有两种类型时下拉只列剩下那种；加完后该行展开', () => {
  seed();
  const card = cards.assistantChannelConfigCard({ overridden: {} }, [], []) as unknown as FakeNode;
  const addRow = bodyOf(card).children[bodyOf(card).children.length - 1] as FakeNode;
  const select = addRow.children.find((node) => node.tag === 'select') as FakeNode;
  assert.equal(select.children.length, 1, '只剩 webhook 可加');
  assert.equal((select.children[0] as FakeNode).value, 'webhook');

  dom.byId.set('assistant-channel-new', Object.assign(new FakeNode('select'), { value: 'webhook' }));
  const btn = addRow.children.find((node) => node.textContent === '添加通道') as FakeNode;
  btn.fire('click');
  assert.equal(assistant.assistantChannelView.draft?.[2]?.type, 'webhook');
  assert.equal(assistant.assistantChannelView.open.webhook, true);
});

test('三种类型都不缺时整行不出现；有 problem 时卡顶给出警告', () => {
  seed();
  assistant.assistantChannelView.draft!.push({
    ...assistant.assistantChannelView.draft![0]!,
    id: 'webhook',
    type: 'webhook',
  });
  const card = cards.assistantChannelConfigCard(
    { problem: '文件里有一条缺 id', overridden: {} },
    [],
    [],
  ) as unknown as FakeNode;
  assert.match(card.textContent, /现有 assistant-channels\.json 未生效/);
  // 没有可加的类型：head/liveLine/actions/rowList 四块，末尾不该再出现 testRow
  assert.equal(
    bodyOf(card).children.filter((node) => node.className === 'testRow').length,
    1,
    '没有可加的类型时不该出现「添加通道」那一排',
  );
});
