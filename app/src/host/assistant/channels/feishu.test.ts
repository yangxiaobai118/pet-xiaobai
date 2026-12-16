/**
 * 飞书通道的单元测试：事件鉴权 / 解密 / 解析 / 去重 / 白名单 / 出站与短码审批。
 *
 * 用假的 `fetch`（记录请求、按脚本回执）证明的是**报文口径**：飞书发什么形状、我们回什么形状。
 * 真实租户联调不在这里（见 ASSISTANT-P1.md 的验证边界）。
 *
 * 跑法：node --experimental-strip-types --test src/host/assistant/channels/feishu.test.ts
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash } from 'node:crypto';

import { approvalCode, parseApprovalCommand } from './approval-commands.ts';
import { createFeishuChannel, decryptFeishu, feishuSign } from './feishu.ts';
import type { ApprovalCard } from '../channel.ts';

const TOKEN = 'verification-token-1';
const WEBHOOK = 'https://open.feishu.test/open-apis/bot/v2/hook/abc';
const NOW = Date.UTC(2024, 0, 2, 3, 4, 5);

/** 一次假 fetch 响应（文本回执 / 图片字节共用）。 */
interface FakeReceipt {
  readonly status?: number;
  readonly body?: unknown;
  readonly bytes?: Uint8Array;
  readonly headers?: Record<string, string>;
}

/** 一次被假 fetch 记下来的请求。 */
interface Recorded {
  readonly url: string;
  readonly body: Record<string, unknown>;
  readonly headers: Record<string, string>;
}

/** 假 fetch：记录请求，按队列回执（用完回 `{code:0}`）。 */
function fakeFetch(receipts: FakeReceipt[] = []): {
  fetchImpl: typeof fetch;
  calls: Recorded[];
} {
  const calls: Recorded[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    calls.push({ url: String(input), body, headers });
    const next = receipts.shift() ?? { body: { code: 0, msg: 'success' } };
    const bytes = next.bytes ?? new Uint8Array();
    return {
      ok: (next.status ?? 200) < 400,
      status: next.status ?? 200,
      headers: new Headers(next.headers ?? {}),
      json: async () => next.body ?? { code: 0 },
      arrayBuffer: async () => {
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        return copy.buffer;
      },
    } as unknown as Response;
  }) as typeof fetch;
  return { fetchImpl, calls };
}

/** 飞书口径的加密（与 decryptFeishu 对称，用来造加密事件）。 */
function encryptFeishu(plain: string, encryptKey: string): string {
  const key = createHash('sha256').update(encryptKey, 'utf8').digest();
  const iv = Buffer.from('1234567890abcdef', 'utf8');
  const cipher = createCipheriv('aes-256-cbc', key, iv);
  return Buffer.concat([iv, cipher.update(plain, 'utf8'), cipher.final()]).toString('base64');
}

/** 从记下来的请求里取 `content.text`（飞书文本消息体）。 */
function sentText(record: Recorded | undefined): string {
  const content = record?.body.content;
  return content !== null && typeof content === 'object' ? String((content as { text?: unknown }).text ?? '') : '';
}

/** 一条飞书 2.0 消息事件（文本 / 图片共用）。 */
function messageEvent(options: {
  token?: string;
  eventId?: string;
  chatId?: string;
  senderId?: string;
  text?: string;
  messageType?: string;
  imageKey?: string;
  senderType?: string;
}): Record<string, unknown> {
  const messageType = options.messageType ?? 'text';
  return {
    schema: '2.0',
    header: {
      event_id: options.eventId ?? 'ev-1',
      event_type: 'im.message.receive_v1',
      create_time: String(NOW),
      token: options.token ?? TOKEN,
      app_id: 'cli_x',
    },
    event: {
      sender: {
        sender_id: { open_id: options.senderId ?? 'ou_owner', union_id: 'on_x' },
        sender_type: options.senderType ?? 'user',
      },
      message: {
        message_id: 'om_1',
        chat_id: options.chatId ?? 'oc_chat',
        chat_type: 'p2p',
        message_type: messageType,
        content: JSON.stringify(
          messageType === 'image' ? { image_key: options.imageKey ?? 'img_key_1' } : { text: options.text ?? '你好' },
        ),
      },
    },
  };
}

/** 造一个已配好的通道（默认白名单里有 ou_owner）。 */
function channelOf(overrides: Partial<Parameters<typeof createFeishuChannel>[0]> = {}) {
  const { fetchImpl, calls } = fakeFetch();
  const created = createFeishuChannel({
    verificationToken: TOKEN,
    botWebhook: WEBHOOK,
    allowedSenders: ['ou_owner'],
    allowedChats: [],
    allowAll: false,
    now: () => NOW,
    fetchImpl,
    ...overrides,
  });
  return { channel: created.channel, pending: created.pending, calls };
}

describe('飞书入站：鉴权与解密', () => {
  test('订阅地址校验：token 对就原样回挑战', async () => {
    const { channel } = channelOf();
    const outcome = await channel.handleWebhook({ type: 'url_verification', challenge: 'abc123', token: TOKEN }, {});
    assert.deepEqual(outcome, { kind: 'challenge', body: { challenge: 'abc123' } });
  });

  test('token 不对回 403、缺 token 回 401，且都不带内容', async () => {
    const { channel } = channelOf();
    assert.deepEqual(await channel.handleWebhook({ type: 'url_verification', challenge: 'x', token: 'nope' }, {}), {
      kind: 'rejected',
      status: 403,
      message: 'verification token 不匹配',
    });
    assert.equal(((await channel.handleWebhook({ challenge: 'x' }, {})) as { status: number }).status, 401);
  });

  test('配了 Encrypt Key：加密事件能解开，解不开回 400', async () => {
    const encryptKey = 'k-1';
    const { channel } = channelOf({ encryptKey });
    const plain = JSON.stringify(messageEvent({ text: '加密来的' }));
    const outcome = await channel.handleWebhook({ encrypt: encryptFeishu(plain, encryptKey) }, {});
    assert.equal(outcome.kind, 'accepted');
    assert.equal(outcome.kind === 'accepted' ? outcome.messages[0]?.text : '', '加密来的');

    const tampered = await channel.handleWebhook({ encrypt: encryptFeishu(plain, 'wrong-key') }, {});
    assert.equal(tampered.kind, 'rejected');
    assert.equal(decryptFeishu(encryptFeishu(plain, encryptKey), encryptKey), plain);
  });

  test('事件是加密的但没配 Encrypt Key：明确拒绝（不猜）', async () => {
    const { channel } = channelOf();
    const outcome = await channel.handleWebhook({ encrypt: encryptFeishu('{}', 'k') }, {});
    assert.equal(outcome.kind, 'rejected');
    assert.match(outcome.kind === 'rejected' ? outcome.message : '', /没配 Encrypt Key/);
  });
});

describe('飞书入站：解析与白名单', () => {
  test('文本消息折成入站消息：会话取 chat_id、发送者取 open_id、@ 占位符去掉', async () => {
    const { channel } = channelOf();
    const outcome = await channel.handleWebhook(
      messageEvent({ text: '@_user_1 帮我看下磁盘', chatId: 'oc_group', senderId: 'ou_owner' }),
      {},
    );
    assert.equal(outcome.kind, 'accepted');
    const message = outcome.kind === 'accepted' ? outcome.messages[0] : undefined;
    assert.equal(message?.channelId, 'feishu');
    assert.equal(message?.conversationId, 'oc_group');
    assert.equal(message?.senderId, 'ou_owner');
    assert.equal(message?.text, '帮我看下磁盘');
  });

  test('不在白名单的发送者 / 会话回 403', async () => {
    const { channel } = channelOf({ allowedChats: ['oc_allowed'] });
    const stranger = await channel.handleWebhook(messageEvent({ eventId: 'ev-a', senderId: 'ou_stranger' }), {});
    assert.equal(stranger.kind === 'rejected' ? stranger.status : 0, 403);

    const otherChat = await channel.handleWebhook(messageEvent({ eventId: 'ev-b', chatId: 'oc_other' }), {});
    assert.equal(otherChat.kind === 'rejected' ? otherChat.status : 0, 403);

    const ok = await channel.handleWebhook(messageEvent({ eventId: 'ev-c', chatId: 'oc_allowed' }), {});
    assert.equal(ok.kind, 'accepted');
  });

  test('空白名单不等于全放：默认谁都进不来', async () => {
    const { channel } = channelOf({ allowedSenders: [] });
    const outcome = await channel.handleWebhook(messageEvent({ senderId: 'ou_owner' }), {});
    assert.equal(outcome.kind, 'rejected');
    assert.equal(channel.describe?.().allowAll, false);
  });

  test('allowAll 显式放开才全放', async () => {
    const { channel } = channelOf({ allowedSenders: [], allowAll: true });
    const outcome = await channel.handleWebhook(messageEvent({ senderId: 'ou_anyone' }), {});
    assert.equal(outcome.kind, 'accepted');
  });

  test('重复投递（同一 event_id）第二条被忽略', async () => {
    const { channel } = channelOf();
    const payload = messageEvent({ eventId: 'ev-dup' });
    assert.equal((await channel.handleWebhook(payload, {})).kind, 'accepted');
    const again = await channel.handleWebhook(payload, {});
    assert.deepEqual(again, { kind: 'ignored', reason: '重复投递' });
  });

  test('非文本消息、机器人自己发的、非消息事件都不进执行核', async () => {
    const { channel } = channelOf();
    const image = await channel.handleWebhook(messageEvent({ messageType: 'image' }), {});
    assert.equal(image.kind, 'ignored');
    const bot = await channel.handleWebhook(messageEvent({ senderType: 'app' }), {});
    assert.equal(bot.kind, 'ignored');
    const other = await channel.handleWebhook(
      { schema: '2.0', header: { event_type: 'im.chat.updated_v1', token: TOKEN }, event: {} },
      {},
    );
    assert.equal(other.kind, 'ignored');
  });

  test('图片消息回一条「暂不支持图片」提示，同一 event_id 重投不再重复回', async () => {
    const { channel, calls } = channelOf();
    const payload = messageEvent({ eventId: 'ev-img', messageType: 'image' });
    const outcome = await channel.handleWebhook(payload, {});
    assert.equal(outcome.kind, 'ignored');
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.match(sentText(calls[0]), /暂不支持图片消息/);

    const again = await channel.handleWebhook(payload, {});
    assert.deepEqual(again, { kind: 'ignored', reason: '重复投递' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(calls.length, 1);
  });
});

describe('飞书图片消息（App ID / App Secret）', () => {
  /** 一张最小 PNG 头（只用于断言字节原样交给桥接层）。 */
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  /** 换 tenant_access_token 的回执。 */
  const tokenReceipt = (): FakeReceipt => ({
    body: { code: 0, msg: 'ok', tenant_access_token: 'tenant-token-1', expire: 7200 },
  });

  /** 下载图片的回执。 */
  const imageReceipt = (contentType = 'image/png', bytes: Uint8Array = PNG): FakeReceipt => ({
    bytes,
    headers: { 'content-type': contentType, 'content-length': String(bytes.byteLength) },
  });

  /** 配了收图凭证的通道：假 fetch 按队列回执（先换 token，再下图片，最后是出站提示）。 */
  function imageChannelOf(
    receipts: FakeReceipt[] = [],
    overrides: Partial<Parameters<typeof createFeishuChannel>[0]> = {},
  ) {
    const { fetchImpl, calls } = fakeFetch(receipts);
    const created = createFeishuChannel({
      verificationToken: TOKEN,
      botWebhook: WEBHOOK,
      allowedSenders: ['ou_owner'],
      allowedChats: [],
      allowAll: false,
      appId: 'cli_app',
      appSecret: 'app-secret',
      now: () => NOW,
      fetchImpl,
      ...overrides,
    });
    return { channel: created.channel, calls };
  }

  test('换 tenant token 后按 message_id + image_key 下载，交出带 image 的入站消息', async () => {
    const { channel, calls } = imageChannelOf([tokenReceipt(), imageReceipt()]);
    const payload = messageEvent({ eventId: 'ev-img-1', messageType: 'image', imageKey: 'img_key_1' });
    const outcome = await channel.handleWebhook(payload, {});
    assert.equal(outcome.kind, 'accepted');
    const message = outcome.kind === 'accepted' ? outcome.messages[0] : undefined;
    assert.equal(message?.channelId, 'feishu');
    assert.equal(message?.conversationId, 'oc_chat');
    assert.equal(message?.senderId, 'ou_owner');
    assert.equal(message?.text, '', '纯图片没有正文');
    assert.deepEqual(message?.image, { mediaType: 'image/png', data: PNG });

    assert.equal(calls.length, 2, '只有换 token 与下载两次请求');
    assert.equal(calls[0]?.url, 'https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal');
    assert.deepEqual(calls[0]?.body, { app_id: 'cli_app', app_secret: 'app-secret' });
    assert.equal(calls[1]?.url, 'https://open.feishu.cn/open-apis/im/v1/messages/om_1/resources/img_key_1?type=image');
    assert.equal(calls[1]?.headers.authorization, 'Bearer tenant-token-1');

    const again = await channel.handleWebhook(payload, {});
    assert.deepEqual(again, { kind: 'ignored', reason: '重复投递' });
    assert.equal(calls.length, 2, '重投不再下载');
  });

  test('tenant token 缓存到过期前 60 秒；过期后重新换', async () => {
    let clock = NOW;
    const { channel, calls } = imageChannelOf(
      [tokenReceipt(), imageReceipt(), imageReceipt(), tokenReceipt(), imageReceipt()],
      { now: () => clock },
    );
    const first = await channel.handleWebhook(messageEvent({ eventId: 'ev-c-1', messageType: 'image' }), {});
    assert.equal(first.kind, 'accepted');
    const second = await channel.handleWebhook(messageEvent({ eventId: 'ev-c-2', messageType: 'image' }), {});
    assert.equal(second.kind, 'accepted');
    const tokenCalls = (): number => calls.filter((one) => one.url.includes('tenant_access_token')).length;
    assert.equal(tokenCalls(), 1, '同一时段只换一次 token');
    clock = NOW + (7200 - 60) * 1000 + 1;
    const third = await channel.handleWebhook(messageEvent({ eventId: 'ev-c-3', messageType: 'image' }), {});
    assert.equal(third.kind, 'accepted');
    assert.equal(tokenCalls(), 2, '过期后重新换');
  });

  test('image/jpg 归一化成 image/jpeg；未知 MIME 拒收并回提示', async () => {
    const jpg = imageChannelOf([tokenReceipt(), imageReceipt('image/jpg; charset=binary')]);
    const ok = await jpg.channel.handleWebhook(messageEvent({ eventId: 'ev-jpg', messageType: 'image' }), {});
    assert.equal(ok.kind === 'accepted' ? ok.messages[0]?.image?.mediaType : '', 'image/jpeg');

    const bad = imageChannelOf([tokenReceipt(), imageReceipt('text/html')]);
    const outcome = await bad.channel.handleWebhook(messageEvent({ eventId: 'ev-bad-mime', messageType: 'image' }), {});
    assert.equal(outcome.kind, 'ignored');
    assert.match(String(bad.channel.describe?.().lastError), /图片格式不支持/);
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.match(sentText(bad.calls[bad.calls.length - 1]), /图片没收下来/);
  });

  test('下载失败 / 空图 / 超 20 MiB：写 lastError、回一句重发提示，不进执行核', async () => {
    const notFound = imageChannelOf([tokenReceipt(), { status: 404 }]);
    const a = await notFound.channel.handleWebhook(messageEvent({ eventId: 'ev-404', messageType: 'image' }), {});
    assert.equal(a.kind, 'ignored');
    assert.match(String(notFound.channel.describe?.().lastError), /图片下载失败：HTTP 404/);

    const empty = imageChannelOf([
      tokenReceipt(),
      { bytes: new Uint8Array(), headers: { 'content-type': 'image/png' } },
    ]);
    const b = await empty.channel.handleWebhook(messageEvent({ eventId: 'ev-empty', messageType: 'image' }), {});
    assert.equal(b.kind, 'ignored');
    assert.match(String(empty.channel.describe?.().lastError), /图片为空/);

    const huge = imageChannelOf([
      tokenReceipt(),
      {
        bytes: PNG,
        headers: { 'content-type': 'image/png', 'content-length': String(20 * 1024 * 1024 + 1) },
      },
    ]);
    const c = await huge.channel.handleWebhook(messageEvent({ eventId: 'ev-huge', messageType: 'image' }), {});
    assert.equal(c.kind, 'ignored');
    assert.match(String(huge.channel.describe?.().lastError), /图片过大/);
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.match(sentText(huge.calls[huge.calls.length - 1]), /图片没收下来/);
  });

  test('换 token 被拒（HTTP 200 但 code 非 0）：不下载、写原因、回提示；apiBase 可注入', async () => {
    const { channel, calls } = imageChannelOf([{ body: { code: 99991663, msg: 'app secret invalid' } }], {
      apiBase: 'https://api.feishu.test/',
    });
    const outcome = await channel.handleWebhook(messageEvent({ eventId: 'ev-token-bad', messageType: 'image' }), {});
    assert.equal(outcome.kind, 'ignored');
    assert.equal(calls[0]?.url, 'https://api.feishu.test/open-apis/auth/v3/tenant_access_token/internal');
    assert.equal(
      calls.some((one) => one.url.includes('/resources/')),
      false,
      'token 没换到就不请求图片',
    );
    assert.match(String(channel.describe?.().lastError), /飞书 tenant token 获取失败：app secret invalid/);
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.match(sentText(calls[calls.length - 1]), /图片没收下来/);
  });

  test('只填一半凭证或字段缺失：不发网络请求，按旧口径 / 缺字段提示', async () => {
    const half = imageChannelOf([], { appSecret: undefined });
    const a = await half.channel.handleWebhook(messageEvent({ eventId: 'ev-half', messageType: 'image' }), {});
    assert.equal(a.kind, 'ignored');
    assert.equal(
      half.calls.every((one) => one.url === WEBHOOK),
      true,
      '没有凭证时只发提示，不换 token',
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.match(sentText(half.calls[0]), /暂不支持图片消息（飞书通道还没配收图凭证）/);

    const noKey = imageChannelOf([], {});
    const payload = messageEvent({ eventId: 'ev-nokey', messageType: 'image' });
    const record = payload as { event: { message: Record<string, unknown> } };
    record.event.message.content = JSON.stringify({});
    const b = await noKey.channel.handleWebhook(payload, {});
    assert.equal(b.kind, 'ignored');
    assert.match(String(noKey.channel.describe?.().lastError), /缺少 message_id 或 image_key/);
    assert.equal(
      noKey.calls.every((one) => one.url === WEBHOOK),
      true,
    );
  });

  test('待确认期间发图片：不下载，只提醒去裁决', async () => {
    const { channel, calls } = imageChannelOf([tokenReceipt(), imageReceipt()]);
    const card: ApprovalCard = {
      id: '3f2a1b4c-0000-4000-8000-000000000000',
      riskLevel: 2,
      riskLabel: 'L2 写文件',
      tool: 'builtin:file.write',
      argsSummary: 'a.txt',
      reason: '写文件需要确认',
      expiresAt: NOW + 30_000,
      verdict: 'pending',
    };
    const waiting = channel.awaitApproval({ card, conversationId: 'oc_chat' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const outcome = await channel.handleWebhook(messageEvent({ eventId: 'ev-img-wait', messageType: 'image' }), {});
    assert.deepEqual(outcome, { kind: 'ignored', reason: '审批等待中' });
    assert.equal(
      calls.some((one) => one.url.includes('tenant_access_token')),
      false,
      '待确认期间不发起下载',
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.match(sentText(calls[calls.length - 1]), /这条消息等确认完再发一次/);
    channel.settleApproval?.(card.id, 'approved');
    assert.equal(await waiting, 'aborted');
  });
});

describe('飞书出站', () => {
  test('发文本到自定义机器人；配了签名就带 timestamp + sign', async () => {
    const { channel, calls } = channelOf({ signSecret: 'shh' });
    const sent = await channel.send({ conversationId: 'oc_chat', kind: 'reply', text: '好的' });
    assert.equal(sent.seq, 1);
    assert.equal(sent.at, NOW);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.url, WEBHOOK);
    assert.deepEqual(calls[0]?.body.content, { text: '好的' });
    assert.equal(calls[0]?.body.msg_type, 'text');
    const timestamp = String(calls[0]?.body.timestamp ?? '');
    assert.equal(calls[0]?.body.sign, feishuSign(timestamp, 'shh'));
  });

  test('HTTP 200 但 code 非 0 也算失败（飞书这么回频率/关键词错误）', async () => {
    const { fetchImpl } = fakeFetch([{ body: { code: 19021, msg: 'sign match fail' } }]);
    const { channel } = channelOf({ fetchImpl, signSecret: 'shh' });
    await assert.rejects(
      () => channel.send({ conversationId: 'oc_chat', kind: 'reply', text: 'x' }),
      /飞书机器人拒收：sign match fail/,
    );
    assert.match(String(channel.describe?.().lastError), /sign match fail/);
  });
});

describe('飞书短码审批', () => {
  /** 一张最小卡片。 */
  const card: ApprovalCard = {
    id: '3f2a1b4c-0000-4000-8000-000000000000',
    riskLevel: 2,
    riskLabel: 'L2 写文件',
    tool: 'builtin:file.write',
    argsSummary: 'a.txt',
    reason: '写文件需要确认',
    expiresAt: NOW + 30_000,
    verdict: 'pending',
  };

  test('短码取 id 前 8 位；命令解析认中英文', () => {
    assert.equal(approvalCode(card.id), '3f2a1b4c');
    assert.deepEqual(parseApprovalCommand('批准 3f2a1b4c'), { verdict: 'approved', code: '3f2a1b4c' });
    assert.deepEqual(parseApprovalCommand('/deny 3F2A1B4C'), { verdict: 'denied', code: '3f2a1b4c' });
    assert.deepEqual(parseApprovalCommand('批准'), { verdict: 'approved' });
    assert.equal(parseApprovalCommand('批准一下这个方案'), undefined);
    assert.equal(parseApprovalCommand('今天天气不错'), undefined);
  });

  test('发卡片文本 → 回「批准 <码>」解开等待 → 回执也发出去', async () => {
    const { channel, calls, pending } = channelOf();
    const waiting = channel.awaitApproval({ card, conversationId: 'oc_chat' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const prompt = sentText(calls[0]);
    assert.match(prompt, /需要你确认（L2 写文件）/);
    assert.match(prompt, /回复「批准」继续，或「拒绝」放弃/);
    assert.equal(prompt.includes(approvalCode(card.id)), false, '单条待确认的卡片不该先摆短码');
    assert.deepEqual(pending(), [approvalCode(card.id)]);

    const outcome = await channel.handleWebhook(
      messageEvent({ eventId: 'ev-approve', text: '批准 ' + approvalCode(card.id) }),
      {},
    );
    assert.deepEqual(outcome, { kind: 'ignored', reason: '审批命令已处理' });
    assert.equal(await waiting, 'approved');
    assert.match(sentText(calls[1]), /已批准 3f2a1b4c/);
    assert.deepEqual(pending(), []);
  });

  test('拒绝也是裁决；码对不上回失效提示，不再交给执行核', async () => {
    const { channel, calls } = channelOf();
    const waiting = channel.awaitApproval({ card, conversationId: 'oc_chat' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const stranger = await channel.handleWebhook(messageEvent({ eventId: 'ev-2', text: '批准 deadbeef' }), {});
    assert.deepEqual(stranger, { kind: 'ignored', reason: '审批提示已回复' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.match(sentText(calls[calls.length - 1]), /没找到待确认的短码 deadbeef/);

    await channel.handleWebhook(messageEvent({ eventId: 'ev-3', text: '拒绝 ' + approvalCode(card.id) }), {});
    assert.equal(await waiting, 'denied');
  });

  test('裸「批准」解开唯一待确认；没有待确认时仍按普通消息处理', async () => {
    const { channel, calls } = channelOf();
    const waiting = channel.awaitApproval({ card, conversationId: 'oc_chat' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const outcome = await channel.handleWebhook(messageEvent({ eventId: 'ev-bare', text: '批准' }), {});
    assert.deepEqual(outcome, { kind: 'ignored', reason: '审批命令已处理' });
    assert.equal(await waiting, 'approved');
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.match(sentText(calls[calls.length - 1]), /已批准，继续执行/);
    assert.equal(sentText(calls[calls.length - 1]).includes(approvalCode(card.id)), false);

    const normal = await channel.handleWebhook(messageEvent({ eventId: 'ev-normal', text: '批准' }), {});
    assert.equal(normal.kind, 'accepted', '没有待确认时「批准」是普通聊天，不能吞掉');
  });

  test('多条待确认：裸「批准」回短码清单，不误批；带短码才生效', async () => {
    const { channel, calls } = channelOf();
    const second: ApprovalCard = { ...card, id: '9a8b7c6d-0000-4000-8000-000000000000' };
    const first = channel.awaitApproval({ card, conversationId: 'oc_chat' });
    const other = channel.awaitApproval({ card: second, conversationId: 'oc_chat' });
    await new Promise((resolve) => setTimeout(resolve, 5));

    const outcome = await channel.handleWebhook(messageEvent({ eventId: 'ev-multi', text: '批准' }), {});
    assert.deepEqual(outcome, { kind: 'ignored', reason: '审批提示已回复' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const hint = sentText(calls[calls.length - 1]);
    assert.match(hint, /同时有 2 条待确认/);
    assert.match(hint, /批准 3f2a1b4c/);
    assert.match(hint, /批准 9a8b7c6d/);

    await channel.handleWebhook(messageEvent({ eventId: 'ev-multi-ok', text: '批准 ' + approvalCode(card.id) }), {});
    assert.equal(await first, 'approved');
    await channel.handleWebhook(messageEvent({ eventId: 'ev-multi-no', text: '拒绝 ' + approvalCode(second.id) }), {});
    assert.equal(await other, 'denied');
  });

  test('网关先出结果（settle）→ 等待按 aborted 收尾，并回一句「不用回了」', async () => {
    const { channel, calls } = channelOf();
    const waiting = channel.awaitApproval({ card, conversationId: 'oc_chat' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    channel.settleApproval?.(card.id, 'approved');
    assert.equal(await waiting, 'aborted');
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.match(sentText(calls[1]), /已由本机界面处理/);
  });

  test('等卡片期间被取消（signal abort）→ aborted', async () => {
    const { channel } = channelOf();
    const controller = new AbortController();
    const waiting = channel.awaitApproval({ card, conversationId: 'oc_chat', signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort();
    assert.equal(await waiting, 'aborted');
  });

  test('卡片发不出去就直接收尾（不让人干等 30 秒）', async () => {
    const { fetchImpl } = fakeFetch([{ status: 500 }]);
    const { channel } = channelOf({ fetchImpl });
    assert.equal(await channel.awaitApproval({ card, conversationId: 'oc_chat' }), 'aborted');
  });
});
