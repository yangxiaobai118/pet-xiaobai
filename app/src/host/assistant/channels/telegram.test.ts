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

test('审批：卡片不摆短码，裸「批准」也能解开唯一等待', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const incoming: unknown[][] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/getUpdates')) {
      return new Response(JSON.stringify({ ok: true, result: incoming.shift() ?? [] }), { status: 200 });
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
    id: 'req-abcdef01',
    riskLevel: 2 as const,
    riskLabel: 'L2 需确认',
    tool: 'mcp:us-xs-ui:list_nodes',
    argsSummary: '{}',
    reason: '不是本机直接输入',
    expiresAt: Date.now() + 30_000,
    verdict: 'pending' as const,
  };
  const code = approvalCode(card.id);
  const stop = channel.channel.start?.(async () => ({ ok: true, sessionId: 's', state: 'queued' }));
  const pendingVerdict = channel.channel.awaitApproval({ card, conversationId: '42' });
  await new Promise((resolve) => setTimeout(resolve, 100));
  const prompt = String(bodies[0]?.text ?? '');
  assert.match(prompt, /参数：无/);
  assert.match(prompt, /点卡片上的「批准」或「拒绝」/);
  assert.equal(prompt.includes(code), false, '单条待确认的卡片不先摆短码');
  assert.equal(
    JSON.stringify(bodies[0]?.reply_markup ?? {}).includes('approve:' + code),
    true,
    '卡片要带批准按钮的回调数据',
  );
  incoming.push([{ update_id: 9, message: message(42, 7, '批准') }]);
  const verdict = await pendingVerdict;
  stop?.();
  assert.equal(verdict, 'approved');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.match(String(bodies[bodies.length - 1]?.text ?? ''), /已批准，继续执行/);
});

test('审批：多条待确认时裸「批准」只回短码提示，不误批', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const incoming: unknown[][] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/getUpdates')) {
      return new Response(JSON.stringify({ ok: true, result: incoming.shift() ?? [] }), { status: 200 });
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
  const base = {
    riskLevel: 2 as const,
    riskLabel: 'L2 需确认',
    argsSummary: '{}',
    reason: '不是本机直接输入',
    expiresAt: Date.now() + 30_000,
    verdict: 'pending' as const,
  };
  const first = { ...base, id: 'req-1111aaaa', tool: 'mcp:us-xs-ui:list_nodes' };
  const second = { ...base, id: 'req-2222bbbb', tool: 'mcp:us-xs-ui:get_node' };
  const stop = channel.channel.start?.(async () => ({ ok: true, sessionId: 's', state: 'queued' }));
  const one = channel.channel.awaitApproval({ card: first, conversationId: '42' });
  const two = channel.channel.awaitApproval({ card: second, conversationId: '42' });
  await new Promise((resolve) => setTimeout(resolve, 100));
  incoming.push([{ update_id: 9, message: message(42, 7, '批准') }]);
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(channel.pending().length, 2, '多条时裸批准不能猜一条执行');
  assert.match(String(bodies[bodies.length - 1]?.text ?? ''), /同时有 2 条待确认/);
  incoming.push([{ update_id: 10, message: message(42, 7, '批准 ' + approvalCode(first.id)) }]);
  assert.equal(await one, 'approved');
  incoming.push([{ update_id: 11, message: message(42, 7, '拒绝 ' + approvalCode(second.id)) }]);
  assert.equal(await two, 'denied');
  stop?.();
});

test('审批：回「不行」也算拒绝，回执不再说「不会动你的文件」', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const incoming: unknown[][] = [];
  let handled = 0;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/getUpdates')) {
      return new Response(JSON.stringify({ ok: true, result: incoming.shift() ?? [] }), { status: 200 });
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
    id: 'req-3333cccc',
    riskLevel: 2 as const,
    riskLabel: 'L2 需确认',
    tool: 'mcp:us-xs-ui:list_clients',
    argsSummary: '{"page_size":50}',
    reason: '本次输入不是本机键盘输入（可能来自 IM、粘贴等入口）',
    expiresAt: Date.now() + 30_000,
    verdict: 'pending' as const,
  };
  const stop = channel.channel.start?.(async () => {
    handled += 1;
    return { ok: true, sessionId: 's', state: 'queued' };
  });
  const pendingVerdict = channel.channel.awaitApproval({ card, conversationId: '42' });
  await new Promise((resolve) => setTimeout(resolve, 100));
  incoming.push([{ update_id: 9, message: message(42, 7, '不行') }]);
  assert.equal(await pendingVerdict, 'denied');
  assert.equal(handled, 0, '「不行」不能当成普通消息排到模型那里');
  await new Promise((resolve) => setTimeout(resolve, 50));
  const receipt = String(bodies[bodies.length - 1]?.text ?? '');
  assert.match(receipt, /已拒绝，本轮不会执行这个工具/);
  stop?.();
});

test('审批等待中：其它消息只回提示，不排队触发新工具调用', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const incoming: unknown[][] = [];
  let handled = 0;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/getUpdates')) {
      return new Response(JSON.stringify({ ok: true, result: incoming.shift() ?? [] }), { status: 200 });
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
    id: 'req-4444dddd',
    riskLevel: 2 as const,
    riskLabel: 'L2 需确认',
    tool: 'mcp:us-xs-ui:list_clients',
    argsSummary: '{}',
    reason: '本次输入不是本机键盘输入',
    expiresAt: Date.now() + 30_000,
    verdict: 'pending' as const,
  };
  const stop = channel.channel.start?.(async () => {
    handled += 1;
    return { ok: true, sessionId: 's', state: 'queued' };
  });
  const pendingVerdict = channel.channel.awaitApproval({ card, conversationId: '42' });
  await new Promise((resolve) => setTimeout(resolve, 100));
  incoming.push([{ update_id: 9, message: message(42, 7, '在吗') }]);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(handled, 0, '待确认期间的普通消息不进执行核');
  assert.equal(channel.pending().length, 1, '审批还在等');
  assert.match(String(bodies[bodies.length - 1]?.text ?? ''), /现在有 1 条待确认：请先回复「批准」或「拒绝」/);
  incoming.push([{ update_id: 10, message: message(42, 7, '批准') }]);
  assert.equal(await pendingVerdict, 'approved');
  stop?.();
});

test('图片：下载最大的照片并作为 image 交给入站处理（无 caption 时正文为空）', async () => {
  const incoming: unknown[][] = [];
  const fileRequests: Array<Record<string, unknown>> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/getUpdates')) {
      return new Response(JSON.stringify({ ok: true, result: incoming.shift() ?? [] }), { status: 200 });
    }
    if (url.includes('/getFile')) {
      fileRequests.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(JSON.stringify({ ok: true, result: { file_path: 'photos/big.jpg', file_size: 4 } }), {
        status: 200,
      });
    }
    if (url.includes('/file/bot')) {
      return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    }
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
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
  const seen: InboundMessage[] = [];
  const stop = channel.channel.start?.(async (incomingMessage) => {
    seen.push(incomingMessage);
    return { ok: true, sessionId: 's', state: 'queued' };
  });
  incoming.push([
    {
      update_id: 1,
      message: {
        message_id: 1,
        from: { id: 7, is_bot: false },
        chat: { id: 42, type: 'private' },
        photo: [
          { file_id: 'small', file_size: 100, width: 90, height: 90 },
          { file_id: 'big', file_size: 200, width: 800, height: 800 },
        ],
      },
    },
  ]);
  await until(() => seen.length > 0, '收到图片消息');
  stop?.();
  assert.equal(seen[0]?.text, '', '无 caption 的图片消息正文为空');
  assert.equal(fileRequests[0]?.file_id, 'big', '应下载最大那张');
  assert.equal(seen[0]?.image?.mediaType, 'image/jpeg');
  assert.deepEqual([...(seen[0]?.image?.data ?? [])], [0xff, 0xd8, 0xff, 0xd9]);
});

test('相册：同 media_group_id 的多张照片合并成一条入站消息', async () => {
  const incoming: unknown[][] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/getUpdates')) {
      return new Response(JSON.stringify({ ok: true, result: incoming.shift() ?? [] }), { status: 200 });
    }
    if (url.includes('/getFile')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { file_id?: unknown };
      return new Response(
        JSON.stringify({ ok: true, result: { file_path: 'photos/' + String(body.file_id ?? '') + '.jpg' } }),
        { status: 200 },
      );
    }
    if (url.includes('/file/bot')) {
      const bytes = url.includes('a.jpg') ? [1, 2] : [3, 4];
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    }
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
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
  const seen: InboundMessage[] = [];
  const stop = channel.channel.start?.(async (incomingMessage) => {
    seen.push(incomingMessage);
    return { ok: true, sessionId: 's', state: 'queued' };
  });
  incoming.push([
    {
      update_id: 1,
      message: {
        message_id: 1,
        from: { id: 7, is_bot: false },
        chat: { id: 42, type: 'private' },
        media_group_id: 'grp-1',
        caption: '第一张说明',
        photo: [{ file_id: 'a', file_size: 2, width: 10, height: 10 }],
      },
    },
    {
      update_id: 2,
      message: {
        message_id: 2,
        from: { id: 7, is_bot: false },
        chat: { id: 42, type: 'private' },
        media_group_id: 'grp-1',
        photo: [{ file_id: 'b', file_size: 2, width: 20, height: 20 }],
      },
    },
  ]);
  await until(() => seen.length > 0, '相册合并后入站', 3000);
  stop?.();
  assert.equal(seen.length, 1, '同一相册只入站一次，而不是两张图各一轮');
  assert.equal(seen[0]?.text, '第一张说明');
  assert.equal(seen[0]?.images?.length, 2);
  assert.deepEqual(
    seen[0]?.images?.map((one) => [...one.data]),
    [
      [1, 2],
      [3, 4],
    ],
  );
});

test('审批按钮：点 approve 按钮解开等待，清掉按钮并回执', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const answers: Array<Record<string, unknown>> = [];
  const edits: Array<Record<string, unknown>> = [];
  const incoming: unknown[][] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/getUpdates')) {
      return new Response(JSON.stringify({ ok: true, result: incoming.shift() ?? [] }), { status: 200 });
    }
    if (url.includes('/sendMessage')) {
      bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(JSON.stringify({ ok: true, result: { message_id: 77 } }), { status: 200 });
    }
    if (url.includes('/answerCallbackQuery')) {
      answers.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
    }
    if (url.includes('/editMessageReplyMarkup')) {
      edits.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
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
    id: 'req-5555eeee',
    riskLevel: 2 as const,
    riskLabel: 'L2 需确认',
    tool: 'mcp:us-xs-ui:list_clients',
    argsSummary: '{}',
    reason: '本次输入不是本机键盘输入',
    expiresAt: Date.now() + 30_000,
    verdict: 'pending' as const,
  };
  const code = approvalCode(card.id);
  const stop = channel.channel.start?.(async () => ({ ok: true, sessionId: 's', state: 'queued' }));
  const pendingVerdict = channel.channel.awaitApproval({ card, conversationId: '42' });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.match(JSON.stringify(bodies[0]?.reply_markup ?? {}), /approve:/);
  assert.match(JSON.stringify(bodies[0]?.reply_markup ?? {}), /deny:/);
  incoming.push([
    {
      update_id: 9,
      callback_query: {
        id: 'cb-1',
        from: { id: 7, is_bot: false },
        message: { message_id: 77, chat: { id: 42, type: 'private' } },
        data: 'approve:' + code,
      },
    },
  ]);
  assert.equal(await pendingVerdict, 'approved');
  await new Promise((resolve) => setTimeout(resolve, 50));
  stop?.();
  assert.equal(answers[0]?.callback_query_id, 'cb-1');
  assert.equal(answers[0]?.text, '已批准');
  assert.equal(
    edits.some((one) => JSON.stringify(one).includes('"inline_keyboard":[]')),
    true,
    '点击后按钮应被拿掉',
  );
  const receipt = String(bodies[bodies.length - 1]?.text ?? '');
  assert.match(receipt, /已批准，继续执行/);
  assert.equal(receipt.includes(code), false, '点按钮的回执不需要回显短码');
});

test('正在用工具：同会话连续进度编辑同一条，回复后重新发', async () => {
  const sends: Array<Record<string, unknown>> = [];
  const edits: Array<Record<string, unknown>> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/sendMessage')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      sends.push(body);
      return new Response(JSON.stringify({ ok: true, result: { message_id: sends.length } }), { status: 200 });
    }
    if (url.includes('/editMessageText')) {
      edits.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true, result: [] }), { status: 200 });
  }) as unknown as typeof fetch;
  const channel = createTelegramChannel({
    botToken: '123:abc',
    allowedSenders: [],
    allowedChats: [],
    allowAll: true,
    fetchImpl,
    apiBase: 'https://tg.test',
    pollTimeoutSec: 1,
  });
  await channel.channel.send({ conversationId: '42', kind: 'notice', text: '正在用工具：mcp:a' });
  await channel.channel.send({ conversationId: '42', kind: 'notice', text: '正在用工具：mcp:b' });
  await channel.channel.send({ conversationId: '42', kind: 'notice', text: '正在用工具：mcp:b' });
  await channel.channel.send({ conversationId: '42', kind: 'reply', text: '好了' });
  await channel.channel.send({ conversationId: '42', kind: 'notice', text: '正在用工具：mcp:c' });
  assert.deepEqual(
    sends.map((one) => one.text),
    ['正在用工具：mcp:a', '好了', '正在用工具：mcp:c'],
    '连续进度只发一条，正文回复后重新开一条',
  );
  assert.equal(edits.length, 1, '第二次进度编辑同一条消息');
  assert.equal(edits[0]?.message_id, 1);
  assert.equal(edits[0]?.text, '正在用工具：mcp:b');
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
