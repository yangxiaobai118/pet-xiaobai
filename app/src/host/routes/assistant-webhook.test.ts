/**
 * 助理 P1 的 HTTP 面契约测试：IM webhook 入站 + 通道清单（含没起起来的通道）。
 *
 * 断言的是**协议**：挑战原样回、鉴权失败给真实状态码、解析出的消息真的进了执行核、
 * 通道清单带 pending 与状态。通道本身的口径在 `../assistant/channels/*.test.ts` 里已钉住。
 *
 * 跑法：node --experimental-strip-types --test src/host/routes/assistant-webhook.test.ts
 */
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { createApprovalGate } from '../agent/approval-gate.ts';
import { createChannelConfig, type ChannelConfigService } from '../assistant/channel-config.ts';
import { createFeishuChannel } from '../assistant/channels/feishu.ts';
import { createWebhookChannel } from '../assistant/channels/webhook.ts';
import { createAssistantSurface, type AssistantSurface } from '../assistant/surface.ts';
import type { PetImageRef } from '../image-attachment.ts';
import { handleAssistantRoutes } from './assistant.ts';
import type { PetRouteDeps, RouteInput } from './types.ts';

const TOKEN = 'verify-1';
const SECRET = 's3cret';

let dir = '';
let surface: AssistantSurface | undefined;
let channelConfig: ChannelConfigService;
let lastText = '';
let lastImages: readonly PetImageRef[] = [];

beforeEach(() => {
  lastText = '';
  lastImages = [];
  dir = mkdtempSync(join(tmpdir(), 'assistant-webhook-routes-'));
  channelConfig = createChannelConfig({ file: join(dir, 'assistant-channels.json'), env: {} });
  const gate = createApprovalGate({ timeoutMs: 5_000 });
  const noFetch = (async () =>
    ({ ok: true, status: 200, json: async () => ({ code: 0 }) }) as unknown as Response) as typeof fetch;
  surface = createAssistantSurface({
    userRoot: dir,
    approvals: gate,
    chatWithPet: async (_petId, text, _image, _origin, _hooks, images) => {
      lastText = text;
      lastImages = images ?? [];
      return { ok: true, text: '回：' + text };
    },
    resolvePetId: () => 'main',
    saveImage: async (image) => ({
      attachmentId: 'sha256:' + 'a'.repeat(64),
      mediaType: image.mediaType,
      bytes: image.data.byteLength,
      width: 1,
      height: 1,
    }),
    log: { info: () => undefined, warn: () => undefined },
    extraChannels: [
      createFeishuChannel({
        verificationToken: TOKEN,
        botWebhook: 'https://hook.test/bot',
        allowedSenders: ['ou_owner'],
        allowedChats: [],
        allowAll: false,
        fetchImpl: noFetch,
      }).channel,
      createWebhookChannel({
        inboundSecret: SECRET,
        outboundUrl: 'https://relay.test/hook',
        allowedSenders: ['alice'],
        allowAll: false,
        fetchImpl: noFetch,
      }).channel,
    ],
    pendingChannels: [{ id: 'signal', label: 'Signal', reason: '缺少 DSH_PET_SIGNAL_X' }],
  });
});

afterEach(async () => {
  await surface?.sessions.flush();
  surface?.dispose();
  surface = undefined;
  rmSync(dir, { recursive: true, force: true });
});

/** 一次路由调用（可带请求头）。 */
async function call(
  rest: string,
  method: string,
  options: { body?: string; headers?: Record<string, string> } = {},
): Promise<unknown> {
  const deps = {
    assistant: surface as AssistantSurface,
    assistantChannels: channelConfig,
  } as unknown as PetRouteDeps;
  const url = new URL('http://127.0.0.1/pet-xiaobai/' + rest);
  return handleAssistantRoutes(deps, {
    url,
    rest,
    method,
    ...(options.body === undefined ? {} : { body: options.body }),
    ...(options.headers === undefined ? {} : { headers: options.headers }),
  } as RouteInput);
}

/** 取应答实体。 */
function objOf(result: unknown): Record<string, unknown> {
  return (result as { obj: Record<string, unknown> }).obj;
}

/** 等一个条件成立。 */
async function until(check: () => boolean, label: string, ms = 2_000): Promise<void> {
  const startedAt = Date.now();
  while (!check()) {
    if (Date.now() - startedAt > ms) throw new Error('等待超时：' + label);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('通道清单', () => {
  test('列出已注册通道（带 webhook 标记与状态）与没起起来的通道', async () => {
    const body = objOf(await call('assistant/channels', 'GET'));
    const channels = body.channels as {
      id: string;
      webhook: boolean;
      approvals: boolean;
      status: Record<string, unknown>;
    }[];
    assert.deepEqual(
      channels.map((channel) => channel.id),
      ['loopback', 'feishu', 'webhook'],
    );
    const feishu = channels.find((channel) => channel.id === 'feishu');
    assert.equal(feishu?.webhook, true);
    assert.equal(feishu?.approvals, true);
    assert.deepEqual(feishu?.status.allowedSenders, 1);
    // 回环通道没有 webhook 入站：不谎报能力。
    assert.equal(channels.find((channel) => channel.id === 'loopback')?.webhook, false);
    assert.deepEqual(body.pending, [{ id: 'signal', label: 'Signal', reason: '缺少 DSH_PET_SIGNAL_X' }]);
  });
});

describe('飞书 webhook 入站', () => {
  test('订阅校验：挑战原样回', async () => {
    const result = objOf(
      await call('assistant/webhook/feishu', 'POST', {
        body: JSON.stringify({ type: 'url_verification', challenge: 'chal-1', token: TOKEN }),
      }),
    );
    assert.deepEqual(result, { challenge: 'chal-1' });
  });

  test('token 不对：真实 403（不是 200）', async () => {
    const response = (await call('assistant/webhook/feishu', 'POST', {
      body: JSON.stringify({ type: 'url_verification', challenge: 'x', token: 'nope' }),
    })) as { status: number };
    assert.equal(response.status, 403);
  });

  test('文本事件进执行核，回 200 + accepted', async () => {
    const body = objOf(
      await call('assistant/webhook/feishu', 'POST', {
        body: JSON.stringify({
          schema: '2.0',
          header: { event_id: 'ev-1', event_type: 'im.message.receive_v1', token: TOKEN },
          event: {
            sender: { sender_id: { open_id: 'ou_owner' }, sender_type: 'user' },
            message: { chat_id: 'oc_1', message_type: 'text', content: JSON.stringify({ text: '帮我看看磁盘' }) },
          },
        }),
      }),
    );
    assert.deepEqual(body, { ok: true, accepted: 1 });
    await until(() => lastText !== '', '执行核收到正文');
    assert.equal(lastText, '帮我看看磁盘');
  });

  test('重复投递：第二条回 ignored，不重复执行', async () => {
    const event = {
      schema: '2.0',
      header: { event_id: 'ev-dup', event_type: 'im.message.receive_v1', token: TOKEN },
      event: {
        sender: { sender_id: { open_id: 'ou_owner' }, sender_type: 'user' },
        message: { chat_id: 'oc_1', message_type: 'text', content: JSON.stringify({ text: '一' }) },
      },
    };
    assert.equal(objOf(await call('assistant/webhook/feishu', 'POST', { body: JSON.stringify(event) })).accepted, 1);
    const again = objOf(await call('assistant/webhook/feishu', 'POST', { body: JSON.stringify(event) }));
    assert.equal(again.ok, true);
    assert.equal(again.ignored, '重复投递');
  });

  test('非 JSON 体 400；方法不对 405；未知通道 404；无 webhook 的通道 400', async () => {
    assert.equal(
      ((await call('assistant/webhook/feishu', 'POST', { body: '{oops' })) as { status: number }).status,
      400,
    );
    assert.equal(((await call('assistant/webhook/feishu', 'GET')) as { status: number }).status, 405);
    assert.equal(((await call('assistant/webhook/nope', 'POST', { body: '{}' })) as { status: number }).status, 404);
    assert.equal(
      ((await call('assistant/webhook/loopback', 'POST', { body: '{}' })) as { status: number }).status,
      400,
    );
  });
});

describe('通用 webhook 入站', () => {
  test('密钥对就把消息送进执行核；不对回 401', async () => {
    const ok = objOf(
      await call('assistant/webhook/webhook', 'POST', {
        body: JSON.stringify({ conversationId: 'c1', senderId: 'alice', text: '在吗' }),
        headers: { authorization: 'Bearer ' + SECRET },
      }),
    );
    assert.equal(ok.accepted, 1);
    await until(() => lastText !== '', '执行核收到正文');
    assert.equal(lastText, '在吗');

    const rejected = (await call('assistant/webhook/webhook', 'POST', {
      body: JSON.stringify({ conversationId: 'c1', senderId: 'alice', text: 'x' }),
      headers: { authorization: 'Bearer nope' },
    })) as { status: number };
    assert.equal(rejected.status, 401);
  });

  test('带图消息：图片经桥接落盘后整批进执行核；坏图回 400', async () => {
    const data = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
    const accepted = objOf(
      await call('assistant/webhook/webhook', 'POST', {
        body: JSON.stringify({
          conversationId: 'c1',
          senderId: 'alice',
          images: [{ mediaType: 'image/png', data }],
        }),
        headers: { authorization: 'Bearer ' + SECRET },
      }),
    );
    assert.equal(accepted.accepted, 1);
    await until(() => lastImages.length > 0, '执行核收到图片');
    assert.equal(lastText, '');
    assert.equal(lastImages[0]?.mediaType, 'image/png');
    assert.equal(lastImages[0]?.bytes, 4);

    const bad = (await call('assistant/webhook/webhook', 'POST', {
      body: JSON.stringify({ conversationId: 'c1', senderId: 'alice', text: 'x', images: '不是数组' }),
      headers: { authorization: 'Bearer ' + SECRET },
    })) as { status: number };
    assert.equal(bad.status, 400);
  });
});
