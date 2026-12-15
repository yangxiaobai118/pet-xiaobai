/**
 * 通用 webhook 通道的单元测试：共享密钥、发送者白名单、短码审批、图片与出站形状。
 *
 * 跑法：node --experimental-strip-types --test src/host/assistant/channels/webhook.test.ts
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { approvalCode } from './approval-commands.ts';
import { createWebhookChannel } from './webhook.ts';
import type { ApprovalCard } from '../channel.ts';

const SECRET = 's3cret';
const OUT = 'https://relay.test/hook';
const NOW = Date.UTC(2024, 0, 2, 3, 4, 5);

/** 假 fetch：记录请求，按队列回执。 */
function fakeFetch(responses: { status?: number }[] = []): { fetchImpl: typeof fetch; calls: Recorded[] } {
  const calls: Recorded[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {},
    });
    const next = responses.shift() ?? {};
    return { ok: (next.status ?? 200) < 400, status: next.status ?? 200 } as unknown as Response;
  }) as typeof fetch;
  return { fetchImpl, calls };
}

/** 一次被记录下来的请求。 */
interface Recorded {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: Record<string, unknown>;
}

/** 造一个通道（默认白名单里有 alice）。 */
function channelOf(overrides: Partial<Parameters<typeof createWebhookChannel>[0]> = {}) {
  const { fetchImpl, calls } = fakeFetch();
  const created = createWebhookChannel({
    inboundSecret: SECRET,
    outboundUrl: OUT,
    allowedSenders: ['alice'],
    allowAll: false,
    now: () => NOW,
    fetchImpl,
    ...overrides,
  });
  return { channel: created.channel, pending: created.pending, calls };
}

describe('通用 webhook：入站', () => {
  test('Bearer 密钥对就收；少了或不对回 401', async () => {
    const { channel } = channelOf();
    const ok = await channel.handleWebhook(
      { conversationId: 'c1', senderId: 'alice', text: '你好' },
      {
        authorization: 'Bearer ' + SECRET,
      },
    );
    assert.equal(ok.kind, 'accepted');
    assert.equal(ok.kind === 'accepted' ? ok.messages[0]?.text : '', '你好');

    assert.equal(
      (
        await channel.handleWebhook(
          { conversationId: 'c1', senderId: 'alice', text: 'x' },
          { authorization: 'Bearer nope' },
        )
      ).kind,
      'rejected',
    );
    assert.equal(
      (await channel.handleWebhook({ conversationId: 'c1', senderId: 'alice', text: 'x' }, {})).kind,
      'rejected',
    );
  });

  test('x-pet-assistant-token 头也认（对接方少改一行）', async () => {
    const { channel } = channelOf();
    const ok = await channel.handleWebhook(
      { conversationId: 'c1', senderId: 'alice', text: 'hi' },
      {
        'x-pet-assistant-token': SECRET,
      },
    );
    assert.equal(ok.kind, 'accepted');
  });

  test('缺字段回 400；不在白名单回 403；allowAll 才全放', async () => {
    const { channel } = channelOf();
    assert.equal(
      (await channel.handleWebhook({ senderId: 'alice', text: 'x' }, { authorization: 'Bearer ' + SECRET })).kind ===
        'rejected',
      true,
    );
    assert.equal(
      (
        await channel.handleWebhook(
          { conversationId: 'c1', senderId: 'bob', text: 'x' },
          { authorization: 'Bearer ' + SECRET },
        )
      ).kind,
      'rejected',
    );
    const open = channelOf({ allowedSenders: [], allowAll: true });
    assert.equal(
      (
        await open.channel.handleWebhook(
          { conversationId: 'c9', senderId: 'bob', text: 'x' },
          { authorization: 'Bearer ' + SECRET },
        )
      ).kind,
      'accepted',
    );
  });
});

describe('通用 webhook：出站与审批', () => {
  test('出站 POST 同一个形状，带同一把密钥', async () => {
    const { channel, calls } = channelOf();
    const sent = await channel.send({ conversationId: 'c1', kind: 'reply', text: '收到' });
    assert.equal(sent.seq, 1);
    assert.equal(sent.at, NOW);
    assert.equal(calls[0]?.url, OUT);
    assert.equal(calls[0]?.headers.authorization, 'Bearer ' + SECRET);
    assert.deepEqual(calls[0]?.body, { conversationId: 'c1', kind: 'reply', text: '收到' });
  });

  test('出站非 2xx 抛错并留 lastError', async () => {
    const { fetchImpl } = fakeFetch([{ status: 502 }]);
    const { channel } = channelOf({ fetchImpl });
    await assert.rejects(() => channel.send({ conversationId: 'c1', kind: 'reply', text: 'x' }), /HTTP 502/);
    assert.match(String(channel.describe?.().lastError), /HTTP 502/);
  });

  test('审批：卡片文本说清怎么回，回「批准 <码>」解开并回执', async () => {
    const card: ApprovalCard = {
      id: 'aaaabbbb-1111-2222-3333-444455556666',
      riskLevel: 3,
      riskLabel: 'L3 执行命令',
      tool: 'builtin:shell.run',
      argsSummary: 'ls',
      reason: '执行命令需要确认',
      expiresAt: NOW + 30_000,
      verdict: 'pending',
    };
    const { channel, calls, pending } = channelOf();
    const waiting = channel.awaitApproval({ card, conversationId: 'c1' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.match(String(calls[0]?.body.text ?? ''), /回复「批准」继续/);
    assert.equal(String(calls[0]?.body.text ?? '').includes(approvalCode(card.id)), false);
    assert.equal(calls[0]?.body.kind, 'approval');
    assert.deepEqual(pending(), [approvalCode(card.id)]);

    await channel.handleWebhook(
      { conversationId: 'c1', senderId: 'alice', text: '批准 ' + approvalCode(card.id) },
      {
        authorization: 'Bearer ' + SECRET,
      },
    );
    assert.equal(await waiting, 'approved');
    assert.match(String(calls[1]?.body.text ?? ''), /已批准 aaaabbbb/);
  });

  test('审批：裸「批准」解开唯一等待', async () => {
    const card: ApprovalCard = {
      id: 'bbbbcccc-1111-2222-3333-444455556666',
      riskLevel: 2,
      riskLabel: 'L2 需确认',
      tool: 'mcp:us-xs-ui:list_nodes',
      argsSummary: '{}',
      reason: '不是本机直接输入',
      expiresAt: NOW + 30_000,
      verdict: 'pending',
    };
    const { channel, calls, pending } = channelOf();
    const waiting = channel.awaitApproval({ card, conversationId: 'c1' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.match(String(calls[0]?.body.text ?? ''), /参数：无/);
    assert.deepEqual(pending(), [approvalCode(card.id)]);

    const outcome = await channel.handleWebhook(
      { conversationId: 'c1', senderId: 'alice', text: '批准' },
      { authorization: 'Bearer ' + SECRET },
    );
    assert.deepEqual(outcome, { kind: 'ignored', reason: '审批命令已处理' });
    assert.equal(await waiting, 'approved');
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.match(String(calls[calls.length - 1]?.body.text ?? ''), /已批准，继续执行/);
  });

  test('网关先出结果：等待收尾并回一句「不用回了」', async () => {
    const card: ApprovalCard = {
      id: 'ccccdddd-1111-2222-3333-444455556666',
      riskLevel: 2,
      riskLabel: 'L2 写文件',
      tool: 'builtin:file.write',
      argsSummary: 'b.txt',
      reason: '写文件需要确认',
      expiresAt: NOW + 30_000,
      verdict: 'pending',
    };
    const { channel, calls } = channelOf();
    const waiting = channel.awaitApproval({ card, conversationId: 'c1' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    channel.settleApproval?.(card.id, 'denied');
    assert.equal(await waiting, 'aborted');
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.match(String(calls[1]?.body.text ?? ''), /已由本机界面处理（denied）/);
  });
});

describe('通用 webhook：图片', () => {
  const AUTH = { authorization: 'Bearer ' + SECRET };
  const png = { mediaType: 'image/png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64') };
  const jpeg = { mediaType: 'image/jpeg', data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64') };

  test('images 解析成 InboundImage；只有图没有字也收', async () => {
    const { channel } = channelOf();
    const outcome = await channel.handleWebhook({ conversationId: 'c1', senderId: 'alice', images: [png] }, AUTH);
    assert.equal(outcome.kind, 'accepted');
    const message = outcome.kind === 'accepted' ? outcome.messages[0] : undefined;
    assert.equal(message?.text, '');
    assert.deepEqual(message?.images?.[0], {
      mediaType: 'image/png',
      data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    });
  });

  test('多图按入参顺序保留，text 作为 caption 一起带过去', async () => {
    const { channel } = channelOf();
    const outcome = await channel.handleWebhook(
      { conversationId: 'c1', senderId: 'alice', text: '看这两张', images: [png, jpeg] },
      AUTH,
    );
    assert.equal(outcome.kind, 'accepted');
    const message = outcome.kind === 'accepted' ? outcome.messages[0] : undefined;
    assert.equal(message?.text, '看这两张');
    assert.deepEqual(
      message?.images?.map((one) => one.mediaType),
      ['image/png', 'image/jpeg'],
    );
  });

  test('images 形状 / base64 / 类型 / 张数不合法都回 400（白名单先判）', async () => {
    const { channel } = channelOf();
    const cases: Array<[unknown, RegExp]> = [
      ['不是数组', /images 必须是数组/],
      [[{ mediaType: 'image/tiff', data: png.data }], /mediaType/],
      [[{ mediaType: 'image/png', data: 'not-base64!!' }], /base64/],
      [Array.from({ length: 21 }, () => png), /最多带 20 张图/],
    ];
    for (const [images, pattern] of cases) {
      const outcome = await channel.handleWebhook({ conversationId: 'c1', senderId: 'alice', text: 'x', images }, AUTH);
      assert.equal(outcome.kind, 'rejected', JSON.stringify(images));
      assert.equal(outcome.kind === 'rejected' ? outcome.status : 0, 400);
      assert.match(outcome.kind === 'rejected' ? outcome.message : '', pattern);
    }
    // 不在白名单的发送者带坏图：先鉴权，回 403 而不是 400。
    const outsider = await channel.handleWebhook({ conversationId: 'c1', senderId: 'bob', images: '不是数组' }, AUTH);
    assert.equal(outsider.kind === 'rejected' ? outsider.status : 0, 403);
  });

  test('空 images 数组按没带图处理；没 text 也没图才是 400', async () => {
    const { channel } = channelOf();
    const withText = await channel.handleWebhook(
      { conversationId: 'c1', senderId: 'alice', text: '你好', images: [] },
      AUTH,
    );
    assert.equal(withText.kind, 'accepted');
    const message = withText.kind === 'accepted' ? withText.messages[0] : undefined;
    assert.equal(message?.images, undefined);

    const empty = await channel.handleWebhook({ conversationId: 'c1', senderId: 'alice', images: [] }, AUTH);
    assert.equal(empty.kind, 'rejected');
    assert.equal(empty.kind === 'rejected' ? empty.status : 0, 400);
    assert.match(empty.kind === 'rejected' ? empty.message : '', /text 与 images 不能都为空/);
  });

  test('带图消息不解析审批命令（caption 写「批准」也不解开等待）', async () => {
    const card: ApprovalCard = {
      id: 'ddddeeee-1111-2222-3333-444455556666',
      riskLevel: 2,
      riskLabel: 'L2 需确认',
      tool: 'builtin:file.write',
      argsSummary: 'b.txt',
      reason: '写文件需要确认',
      expiresAt: NOW + 30_000,
      verdict: 'pending',
    };
    const { channel, pending } = channelOf();
    const waiting = channel.awaitApproval({ card, conversationId: 'c1' });
    await new Promise((resolve) => setTimeout(resolve, 5));

    const outcome = await channel.handleWebhook(
      { conversationId: 'c1', senderId: 'alice', text: '批准', images: [png] },
      AUTH,
    );
    // 有待确认时带图消息也先被拦住，但等待没被解开。
    assert.deepEqual(outcome, { kind: 'ignored', reason: '审批等待中' });
    assert.deepEqual(pending(), [approvalCode(card.id)]);

    await channel.handleWebhook({ conversationId: 'c1', senderId: 'alice', text: '批准' }, AUTH);
    assert.equal(await waiting, 'approved');
  });
});
