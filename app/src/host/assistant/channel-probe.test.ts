/**
 * 通道「测试连接」的契约：只验出站、失败原话透传、缺字段不假装通过、请求带对鉴权与正文。
 *
 * 跑法：node --experimental-strip-types --test src/host/assistant/channel-probe.test.ts
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { CHANNEL_PROBE_TEXT, probeChannel } from './channel-probe.ts';
import type { StoredChannel } from './channel-config.ts';

/** 一条配齐的飞书通道（只测出站，入站 token 给个假值）。 */
const FEISHU: StoredChannel = {
  id: 'feishu',
  type: 'feishu',
  enabled: true,
  verificationToken: 'vt',
  botWebhook: 'https://hook.test/bot',
  allowedSenders: [],
  allowedChats: [],
};

/** 一条配齐的通用 webhook 通道。 */
const WEBHOOK: StoredChannel = {
  id: 'webhook',
  type: 'webhook',
  enabled: true,
  inboundSecret: 'in-secret',
  outboundUrl: 'https://relay.test/out',
  allowedSenders: [],
};

/** 假 fetch：记录每次调用，按 handler 回响应。 */
function harness(handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return handler(String(input), init);
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

/** 取请求体（测试里都是 JSON 字符串）。 */
function bodyOf(call: { init?: RequestInit } | undefined): Record<string, unknown> {
  const raw = typeof call?.init?.body === 'string' ? call.init.body : '{}';
  return JSON.parse(raw) as Record<string, unknown>;
}

describe('probeChannel：飞书', () => {
  test('机器人回 code=0：报成功，正文是测试串', async () => {
    const h = harness(() => new Response(JSON.stringify({ code: 0 }), { status: 200 }));
    const result = await probeChannel(FEISHU, { fetchImpl: h.fetchImpl });
    assert.equal(result.ok, true);
    assert.match(result.message, /飞书/);
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0]?.url, 'https://hook.test/bot');
    const body = bodyOf(h.calls[0]);
    assert.deepEqual(body, { msg_type: 'text', content: { text: CHANNEL_PROBE_TEXT } });
  });

  test('机器人回 code!=0：把飞书的原话带出来', async () => {
    const h = harness(() => new Response(JSON.stringify({ code: 19021, msg: 'sign match fail' }), { status: 200 }));
    const result = await probeChannel(FEISHU, { fetchImpl: h.fetchImpl });
    assert.equal(result.ok, false);
    assert.match(result.message, /拒收/);
    assert.match(result.message, /sign match fail/);
  });

  test('没填机器人 webhook：不发请求，直接说清楚', async () => {
    const h = harness(() => new Response('{}', { status: 200 }));
    const result = await probeChannel({ ...FEISHU, botWebhook: undefined }, { fetchImpl: h.fetchImpl });
    assert.equal(result.ok, false);
    assert.match(result.message, /机器人 webhook/);
    assert.equal(h.calls.length, 0);
  });
});

describe('probeChannel：通用 webhook', () => {
  test('出站 2xx：报成功，带 Bearer 与宿主同形状的正文', async () => {
    const h = harness(() => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const result = await probeChannel(WEBHOOK, { fetchImpl: h.fetchImpl });
    assert.equal(result.ok, true);
    assert.equal(h.calls[0]?.url, 'https://relay.test/out');
    const headers = (h.calls[0]?.init?.headers ?? {}) as Record<string, string>;
    assert.equal(headers.authorization, 'Bearer in-secret');
    assert.deepEqual(bodyOf(h.calls[0]), {
      conversationId: 'probe',
      kind: 'notice',
      text: CHANNEL_PROBE_TEXT,
    });
    // 超时兜底：请求一定带着可中止的信号。
    assert.equal(h.calls[0]?.init?.signal instanceof AbortSignal, true);
  });

  test('出站非 2xx：报 HTTP 状态，不假装成功', async () => {
    const h = harness(() => new Response('nope', { status: 500 }));
    const result = await probeChannel(WEBHOOK, { fetchImpl: h.fetchImpl });
    assert.equal(result.ok, false);
    assert.match(result.message, /HTTP 500/);
  });

  test('缺出站地址或共享密钥：不发请求，直接说缺什么', async () => {
    const h = harness(() => new Response('{}', { status: 200 }));
    const noUrl = await probeChannel({ ...WEBHOOK, outboundUrl: undefined }, { fetchImpl: h.fetchImpl });
    assert.equal(noUrl.ok, false);
    assert.match(noUrl.message, /出站地址/);
    const noSecret = await probeChannel({ ...WEBHOOK, inboundSecret: undefined }, { fetchImpl: h.fetchImpl });
    assert.equal(noSecret.ok, false);
    assert.match(noSecret.message, /共享密钥/);
    assert.equal(h.calls.length, 0);
  });
});

describe('probeChannel：Telegram', () => {
  test('getMe 通 = 就绪（不往会话里发测试消息）', async () => {
    const h = harness(
      () => new Response(JSON.stringify({ ok: true, result: { id: 1, username: 'xiaobai_bot' } }), { status: 200 }),
    );
    const entry = {
      id: 'telegram',
      type: 'telegram' as const,
      enabled: true,
      botToken: '123:abc',
      allowedSenders: ['42'],
      allowedChats: [],
    };
    const result = await probeChannel(entry, { fetchImpl: h.fetchImpl, apiBase: 'https://tg.test' });
    assert.equal(result.ok, true);
    assert.match(result.message, /@xiaobai_bot/);
    assert.deepEqual(
      h.calls.map((one) => one.url),
      ['https://tg.test/bot123:abc/getMe'],
    );
  });

  test('把隐私模式说出来：能读群里所有消息 vs 只收到 @ 它的', async () => {
    // 用户看到「群里没 @ 也回了」，就是 getMe 的 can_read_all_group_messages=true（隐私模式关）。
    const entry = {
      id: 'telegram',
      type: 'telegram' as const,
      enabled: true,
      botToken: '123:abc',
      allowedSenders: ['42'],
      allowedChats: [],
    };
    const readAll = harness(
      () =>
        new Response(
          JSON.stringify({ ok: true, result: { id: 1, username: 'xiaobai_bot', can_read_all_group_messages: true } }),
          { status: 200 },
        ),
    );
    const all = await probeChannel(entry, { fetchImpl: readAll.fetchImpl, apiBase: 'https://tg.test' });
    assert.equal(all.ok, true);
    assert.match(all.message, /隐私模式关/);
    assert.match(all.message, /不 @ 也会回/);

    const mentioned = harness(
      () =>
        new Response(
          JSON.stringify({ ok: true, result: { id: 1, username: 'xiaobai_bot', can_read_all_group_messages: false } }),
          { status: 200 },
        ),
    );
    const some = await probeChannel(entry, { fetchImpl: mentioned.fetchImpl, apiBase: 'https://tg.test' });
    assert.equal(some.ok, true);
    assert.match(some.message, /隐私模式开/);
    assert.match(some.message, /真 mention/);
    assert.match(some.message, /手打的纯文本不算/);
    assert.match(some.message, /群管理员/);
  });

  test('token 无效 → 失败并带上 Telegram 的原话；缺 token 不发请求', async () => {
    const h = harness(() => new Response(JSON.stringify({ ok: false, description: 'Unauthorized' }), { status: 401 }));
    const entry = {
      id: 'telegram',
      type: 'telegram' as const,
      enabled: true,
      botToken: 'bad',
      allowedSenders: ['42'],
      allowedChats: [],
    };
    const result = await probeChannel(entry, { fetchImpl: h.fetchImpl, apiBase: 'https://tg.test' });
    assert.equal(result.ok, false);
    assert.match(result.message, /Unauthorized|无效/);

    const noToken = harness(() => new Response('{}', { status: 200 }));
    const missing = await probeChannel(
      { ...entry, botToken: undefined },
      { fetchImpl: noToken.fetchImpl, apiBase: 'https://tg.test' },
    );
    assert.equal(missing.ok, false);
    assert.match(missing.message, /Bot token/);
    assert.equal(noToken.calls.length, 0);
  });
});
