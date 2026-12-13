/**
 * Telegram 通道的契约：长轮询收消息、白名单、审批短码、出站分条。
 *
 * 用假 fetch 模拟 Bot API（不联网、不要真 token）；轮询循环靠 `pollTimeoutSec` 与空批次间隔收敛。
 * 跑法：node --experimental-strip-types --test src/host/assistant/channels/telegram.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { InboundMessage } from '../channel.ts';
import { approvalCode } from './approval-commands.ts';
import { createTelegramChannel, TELEGRAM_CHANNEL_ID } from './telegram.ts';

/** 一条 Telegram Update 的 message 部分。 */
function message(chatId: number, userId: number, text: string, extra: Record<string, unknown> = {}) {
  return { message_id: 1, from: { id: userId, is_bot: false }, chat: { id: chatId }, text, ...extra };
}

/** 假 Bot API：按方法名回固定结果，记录出站消息与轮询参数。 */
function fakeApi(options: { updates?: unknown[][]; getMe?: unknown } = {}) {
  const queue = [...(options.updates ?? [])];
  const sent: Array<Record<string, unknown>> = [];
  const polled: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const method = /\/bot[^/]+\/([A-Za-z]+)/.exec(url)?.[1] ?? '';
    if (method === 'getUpdates') {
      polled.push(url);
      const batch = queue.shift() ?? [];
      return new Response(JSON.stringify({ ok: true, result: batch }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (method === 'sendMessage') {
      // 请求体在第二个参数里，这里留空；调用方从 sent 之外断言见 sendBody。
      return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length + 1 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (method === 'getMe') {
      return new Response(JSON.stringify({ ok: true, result: options.getMe ?? { id: 1, username: 'bot' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ ok: false, description: 'unknown method' }), { status: 400 });
  }) as unknown as typeof fetch;
  return { fetchImpl, queue, polled, sent };
}

/** 带请求体记录的假 Bot API（出站断言用）。 */
function fakeOutbound() {
  const bodies: Array<Record<string, unknown>> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = /\/bot[^/]+\/([A-Za-z]+)/.exec(url)?.[1] ?? '';
    if (method === 'sendMessage') {
      bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(JSON.stringify({ ok: true, result: { message_id: bodies.length } }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true, result: [] }), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, bodies };
}

/** 等一个条件成立。 */
async function until(check: () => boolean, label: string, ms = 2_000): Promise<void> {
  const startedAt = Date.now();
  while (!check()) {
    if (Date.now() - startedAt > ms) throw new Error('等待超时：' + label);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('长轮询收到消息 → 交给入站处理（会话 = chat id，发送者 = user id）', async () => {
  const api = fakeApi({ updates: [[{ update_id: 1, message: message(42, 7, '你好') }]] });
  const channel = createTelegramChannel({
    botToken: '123:abc',
    allowedSenders: ['7'],
    allowedChats: [],
    allowAll: false,
    fetchImpl: api.fetchImpl,
    apiBase: 'https://tg.test',
    pollTimeoutSec: 1,
  });
  const seen: InboundMessage[] = [];
  const stop = channel.channel.start?.(async (incoming) => {
    seen.push(incoming);
    return { ok: true, sessionId: 's1', state: 'queued' };
  });
  await until(() => seen.length > 0, '收到入站');
  stop?.();
  assert.deepEqual(seen[0], {
    channelId: TELEGRAM_CHANNEL_ID,
    conversationId: '42',
    senderId: '7',
    text: '你好',
  });
});

test('白名单与机器人自己发的消息：默认拒绝，不进执行核', async () => {
  const api = fakeApi({
    updates: [
      [
        { update_id: 1, message: message(42, 999, '陌生人') },
        { update_id: 2, message: message(42, 7, '我自己', { from: { id: 7, is_bot: true } }) },
        { update_id: 3, message: message(42, 7, '白名单里') },
      ],
    ],
  });
  const channel = createTelegramChannel({
    botToken: '123:abc',
    allowedSenders: ['7'],
    allowedChats: [],
    allowAll: false,
    fetchImpl: api.fetchImpl,
    apiBase: 'https://tg.test',
    pollTimeoutSec: 1,
  });
  const seen: InboundMessage[] = [];
  const stop = channel.channel.start?.(async (incoming) => {
    seen.push(incoming);
    return { ok: true, sessionId: 's1', state: 'queued' };
  });
  await until(() => seen.length > 0, '白名单消息进来');
  stop?.();
  assert.deepEqual(
    seen.map((one) => one.text),
    ['白名单里'],
    '陌生人被拒、机器人自己发的不收',
  );
});

test('白名单拒绝要记下「是哪个 id」并说清怎么改（面板据此给一键填回）', async () => {
  // 顺序：先来一条「发送者对、会话不对」的，再来一条都对的。前者要留 lastReject(chat)，
  // 收下后者之后旧错误必须清掉——否则用户修好了状态卡还挂着旧错误。
  const api = fakeApi({
    updates: [
      [
        { update_id: 1, message: message(999, 7, '会话不对') },
        { update_id: 2, message: message(42, 7, '对了') },
        { update_id: 3, message: message(42, 8, '发送者不对') },
      ],
    ],
  });
  const channel = createTelegramChannel({
    botToken: '123:abc',
    allowedSenders: ['7'],
    allowedChats: ['42'],
    allowAll: false,
    fetchImpl: api.fetchImpl,
    apiBase: 'https://tg.test',
    pollTimeoutSec: 1,
  });
  const seen: InboundMessage[] = [];
  const stop = channel.channel.start?.(async (incoming) => {
    seen.push(incoming);
    return { ok: true, sessionId: 's1', state: 'queued' };
  });
  await until(() => seen.length > 0, '白名单消息进来');
  stop?.();
  const status = channel.channel.describe?.() ?? {};
  assert.equal(status.allowedSenders, 1);
  assert.equal(status.allowedChats, 1);
  // 最后一条是「发送者不对」，所以状态停在这条上，并且指向怎么改。
  assert.equal(status.lastRejectKind, 'sender');
  assert.equal(status.lastRejectId, '8');
  assert.match(String(status.lastError), /发送者不在白名单：8/);
  assert.match(String(status.lastError), /允许的发送者/);
  assert.deepEqual(
    seen.map((one) => one.text),
    ['对了'],
    '只有白名单里的那条进执行核',
  );
});

test('会话被拒的错误要说清「会话不在白名单」并给留空的办法', async () => {
  const api = fakeApi({ updates: [[{ update_id: 1, message: message(999, 7, '会话不对') }]] });
  const channel = createTelegramChannel({
    botToken: '123:abc',
    allowedSenders: ['7'],
    allowedChats: ['42'],
    allowAll: false,
    fetchImpl: api.fetchImpl,
    apiBase: 'https://tg.test',
    pollTimeoutSec: 1,
  });
  const stop = channel.channel.start?.(async () => ({ ok: true, sessionId: 's1', state: 'queued' }));
  await until(() => String(channel.channel.describe?.().lastRejectId ?? '') === '999', '记下被拒的会话 id');
  stop?.();
  const status = channel.channel.describe?.() ?? {};
  assert.equal(status.lastRejectKind, 'chat');
  assert.equal(status.lastRejectId, '999');
  assert.match(String(status.lastError), /会话不在白名单：999/);
  assert.match(String(status.lastError), /允许的会话/);
  assert.match(String(status.lastError), /留空/);
});

test('最近一条消息的两个 id 与会话类型都写进状态（面板据此分栏对照）', async () => {
  // 群里的会话 id 是 -100 开头的负数、发送者是个人 user id：两个数完全不同，
  // 面板要能同时把它们摆出来，用户才知道哪栏该填哪个。
  const api = fakeApi({
    updates: [
      [
        {
          update_id: 1,
          message: message(-1001234567890, 9181333433, '群里 @机器人', {
            chat: { id: -1001234567890, type: 'supergroup' },
          }),
        },
      ],
    ],
  });
  const channel = createTelegramChannel({
    botToken: '123:abc',
    allowedSenders: ['9181333433'],
    allowedChats: [],
    allowAll: false,
    fetchImpl: api.fetchImpl,
    apiBase: 'https://tg.test',
    pollTimeoutSec: 1,
  });
  const seen: InboundMessage[] = [];
  const stop = channel.channel.start?.(async (incoming) => {
    seen.push(incoming);
    return { ok: true, sessionId: 's1', state: 'queued' };
  });
  await until(() => seen.length > 0, '群消息进来');
  stop?.();
  const status = channel.channel.describe?.() ?? {};
  assert.equal(status.lastSenderId, '9181333433');
  assert.equal(status.lastChatId, '-1001234567890');
  assert.equal(status.lastChatType, 'supergroup');
  assert.equal(status.lastText, '群里 @机器人', '正文片段也记下来：面板据此对账「哪条到了」');
  assert.equal(seen[0]?.conversationId, '-1001234567890', '群里会话 = 群 id（负数）');
});

test('私聊不受「允许的会话」限制：只填群 id 时私聊照样能用（用户实测报的坑）', async () => {
  // 语义：会话白名单管「哪些群」，私聊里只有你自己，发送者白名单已经管住了。
  const api = fakeApi({
    updates: [
      [
        // 私聊（type=private）：id 不在会话白名单里，也要收下。
        {
          update_id: 1,
          message: message(9181333591, 9181333591, '私聊一句', { chat: { id: 9181333591, type: 'private' } }),
        },
        // 群（type=supergroup）：不在白名单里（白名单只有另一个群），照旧拒。
        {
          update_id: 2,
          message: message(-100999, 9181333591, '别的群一句', {
            chat: { id: -100999, type: 'supergroup' },
          }),
        },
      ],
    ],
  });
  const channel = createTelegramChannel({
    botToken: '123:abc',
    allowedSenders: ['9181333591'],
    // 只填了群 id，没填私聊的
    allowedChats: ['-1006040458135'],
    allowAll: false,
    fetchImpl: api.fetchImpl,
    apiBase: 'https://tg.test',
    pollTimeoutSec: 1,
  });
  const seen: InboundMessage[] = [];
  const stop = channel.channel.start?.(async (incoming) => {
    seen.push(incoming);
    return { ok: true, sessionId: 's1', state: 'queued' };
  });
  await until(() => seen.length > 0, '私聊消息进来');
  stop?.();
  assert.deepEqual(
    seen.map((one) => one.text),
    ['私聊一句'],
    '私聊放行、群白名单照旧生效',
  );
});

test('群不在「允许的会话」里：拒掉，并说清这条只管群、私聊不受限制', async () => {
  const api = fakeApi({
    updates: [
      [
        {
          update_id: 1,
          message: message(-100999, 9181333591, '别的群', { chat: { id: -100999, type: 'supergroup' } }),
        },
      ],
    ],
  });
  const channel = createTelegramChannel({
    botToken: '123:abc',
    allowedSenders: ['9181333591'],
    allowedChats: ['-1006040458135'],
    allowAll: false,
    fetchImpl: api.fetchImpl,
    apiBase: 'https://tg.test',
    pollTimeoutSec: 1,
  });
  const stop = channel.channel.start?.(async () => ({ ok: true, sessionId: 's1', state: 'queued' }));
  await until(() => String(channel.channel.describe?.().lastRejectId ?? '') === '-100999', '记下被拒的群');
  stop?.();
  const status = channel.channel.describe?.() ?? {};
  assert.equal(status.lastRejectKind, 'chat');
  assert.match(String(status.lastError), /会话不在白名单：-100999/);
  assert.match(String(status.lastError), /私聊不受这条限制/);
});

test('审批：回「批准 <短码>」解开等待，并回一条回执', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const incoming: unknown[][] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/getUpdates')) {
      const batch = incoming.shift() ?? [];
      return new Response(JSON.stringify({ ok: true, result: batch }), { status: 200 });
    }
    if (url.includes('/sendMessage')) {
      bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(JSON.stringify({ ok: true, result: { message_id: bodies.length } }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: false }), { status: 400 });
  }) as unknown as typeof fetch;
  const channel = createTelegramChannel({
    botToken: '123:abc',
    allowedSenders: ['7'],
    allowedChats: [],
    allowAll: false,
    fetchImpl,
    apiBase: 'https://tg.test',
    pollTimeoutSec: 1,
  });
  const card = {
    id: 'req-abc12345',
    riskLevel: 2 as const,
    riskLabel: 'L2 需确认',
    tool: 'builtin:file.write',
    affected: 'note.txt',
    argsSummary: 'path=note.txt',
    reason: '写文件',
    expiresAt: Date.now() + 30_000,
    verdict: 'pending' as const,
  };
  const code = approvalCode(card.id);
  const stop = channel.channel.start?.(async () => ({ ok: true, sessionId: 's', state: 'queued' }));
  // 先挂上等待，再把「批准」推进轮询队列：避免消息比等待先到（真实用户也不可能比卡片先看到）。
  const pendingVerdict = channel.channel.awaitApproval({ card, conversationId: '42' });
  await new Promise((resolve) => setTimeout(resolve, 100));
  incoming.push([{ update_id: 9, message: message(42, 7, '批准 ' + code) }]);
  const verdict = await pendingVerdict;
  stop?.();
  assert.equal(verdict, 'approved');
  assert.equal(
    bodies.some((body) => String(body.text).includes('批准')),
    true,
    '回执里带「批准」',
  );
});

test('出站：chat_id 用会话 id；超长文本自动分条', async () => {
  const api = fakeOutbound();
  const channel = createTelegramChannel({
    botToken: '123:abc',
    allowedSenders: [],
    allowedChats: [],
    allowAll: true,
    fetchImpl: api.fetchImpl,
    apiBase: 'https://tg.test',
    pollTimeoutSec: 1,
  });
  await channel.channel.send({ conversationId: '42', kind: 'reply', text: 'x'.repeat(8_100) });
  assert.equal(api.bodies.length, 3, '8100 字按 4000 分三条');
  assert.equal(api.bodies[0]?.chat_id, '42');
  assert.equal(String(api.bodies[0]?.text).length, 4_000);
});

test('describe() 只回不含密钥的字段；start/stop 可重复调用', async () => {
  const api = fakeApi({ updates: [] });
  const channel = createTelegramChannel({
    botToken: '123:abc',
    allowedSenders: ['7', '8'],
    allowedChats: ['42'],
    allowAll: false,
    fetchImpl: api.fetchImpl,
    apiBase: 'https://tg.test',
    pollTimeoutSec: 1,
  });
  const stop = channel.channel.start?.(async () => ({ ok: true, sessionId: 's', state: 'queued' }));
  const again = channel.channel.start?.(async () => ({ ok: true, sessionId: 's', state: 'queued' }));
  const described = channel.channel.describe?.() ?? {};
  assert.equal(described.kind, 'telegram');
  assert.equal(described.polling, true);
  assert.equal(described.allowedSenders, 2);
  assert.equal(described.allowedChats, 1);
  assert.equal('botToken' in described, false);
  stop?.();
  again?.();
});
