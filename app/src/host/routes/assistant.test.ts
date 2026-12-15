/**
 * 助理 HTTP 面（M5-P0）的契约测试：四个端点的方法、参数与业务结论。
 *
 * 用真的回环通道与真的会话映射（只把执行核换成假的），断言的是**协议**：
 * 入站被接受的形状、出站增量读的游标、审批卡片的回应语义，以及各处失败用哪个 reason。
 *
 * 跑法：node --experimental-strip-types --test src/host/routes/assistant.test.ts
 */
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { createApprovalGate } from '../agent/approval-gate.ts';
import { createChannelConfig, type ChannelConfigService } from '../assistant/channel-config.ts';
import { createAssistantSurface, type AssistantSurface } from '../assistant/surface.ts';
import type { PetImageRef } from '../image-attachment.ts';
import { handleAssistantRoutes } from './assistant.ts';
import type { PetRouteDeps, RouteInput } from './types.ts';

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

let dir = '';
let surface: AssistantSurface | undefined;
let channelConfig: ChannelConfigService;
let gate: ReturnType<typeof createApprovalGate>;

/** 最近一次执行核收到的正文（假执行核回它）。 */
let lastText = '';
/** 最近一次执行核收到的整批图片引用（落盘后的）。 */
let lastImages: readonly PetImageRef[] = [];
/** 「测试连接」的假实现：记录收到的通道，结论可由用例改。 */
let probed: Array<{ id: string; type: string; inboundSecret?: string; botWebhook?: string }> = [];
let probeReply: Record<string, unknown> = { ok: true, message: '已送达', durationMs: 5 };

beforeEach(() => {
  lastText = '';
  lastImages = [];
  probed = [];
  probeReply = { ok: true, message: '已送达', durationMs: 5 };
  dir = mkdtempSync(join(tmpdir(), 'assistant-routes-'));
  channelConfig = createChannelConfig({ file: join(dir, 'assistant-channels.json'), env: {} });
  let n = 0;
  gate = createApprovalGate({ timeoutMs: 5_000, newId: () => 'req-' + ++n });
  surface = createAssistantSurface({
    userRoot: dir,
    approvals: gate,
    chatWithPet: async (petId, text, _image, _origin, hooks, images) => {
      lastText = text;
      lastImages = images ?? [];
      hooks?.onRun?.({ runId: 'run-1', model: 'fake' });
      return { ok: true, text: '回：' + petId + '：' + text };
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
  });
});

afterEach(async () => {
  await surface?.sessions.flush();
  surface?.dispose();
  surface = undefined;
  rmSync(dir, { recursive: true, force: true });
});

/**
 * 发一次请求到助理路由。
 *
 * `rest` 可以带查询串：`rest` 与 `url` 按真实分发器的口径切（路径部分进 `rest`，
 * 查询串留在 `url` 里），否则「带参」的用例测不到同一件事。
 */
async function call(restWithQuery: string, method = 'GET', body?: string) {
  const deps = {
    assistant: surface as AssistantSurface,
    assistantChannels: channelConfig,
    channelProbe: async (channel: { id: string; type: string; inboundSecret?: string; botWebhook?: string }) => {
      probed.push(channel);
      return probeReply;
    },
  } as unknown as PetRouteDeps;
  const url = new URL('http://127.0.0.1/pet-xiaobai/' + restWithQuery);
  const rest = decodeURIComponent(url.pathname.slice('/pet-xiaobai/'.length));
  return handleAssistantRoutes(deps, {
    url,
    rest,
    method,
    ...(body === undefined ? {} : { body }),
  } as RouteInput);
}

/** 投一条入站并等回帖落地。 */
async function say(text: string, conversationId = 'c1'): Promise<Record<string, unknown>> {
  const accepted = objOf(await call('assistant/inbound', 'POST', JSON.stringify({ text, conversationId })));
  await until(
    () => (surface as AssistantSurface).loopback.outbox().messages.some((one) => one.kind === 'reply'),
    '回帖',
  );
  return accepted;
}

describe('GET /assistant/channels 与 /assistant/sessions', () => {
  test('通道清单：没配 IM 时只有回环通道，且声明支持审批卡片', async () => {
    const body = objOf(await call('assistant/channels'));
    assert.deepEqual(body.channels, [
      { id: 'loopback', label: '回环通道（本机自测）', approvals: true, webhook: false, status: {} },
    ]);
    // 没配任何真 IM 通道时 pending 是空数组（缺项说明只在装配层给了才有）。
    assert.deepEqual(body.pending, []);
  });

  test('会话清单：入站之后能看到映射与轮数', async () => {
    assert.deepEqual(objOf(await call('assistant/sessions')).sessions, []);
    await say('你好');
    const sessions = objOf(await call('assistant/sessions')).sessions as Array<Record<string, unknown>>;
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0]?.sessionId, 'assistant:loopback:c1');
    assert.equal(sessions[0]?.petId, 'main');
    assert.equal(sessions[0]?.turns, 1);
    assert.equal(sessions[0]?.lastTurn, 'done');
  });

  test('方法错给 405', async () => {
    for (const rest of ['assistant/channels', 'assistant/sessions', 'assistant/outbox']) {
      const result = await call(rest, 'POST');
      assert.equal((result as { status: number }).status, 405, rest);
      assert.equal(objOf(result).reason, 'method-not-allowed');
    }
  });
});

describe('/assistant/channels —— 通道配置（面板表单）', () => {
  const FEISHU = {
    id: 'feishu',
    type: 'feishu',
    enabled: true,
    verificationToken: 'vt-secret',
    botWebhook: 'https://open.feishu.cn/open-apis/bot/v2/hook/secret',
    allowedSenders: ['ou_a'],
  };
  const WEBHOOK = {
    id: 'webhook',
    type: 'webhook',
    enabled: true,
    inboundSecret: 'in-secret',
    outboundUrl: 'https://example.test/assistant',
    allowedSenders: ['alice'],
  };

  test('GET 带脱敏 config；PUT 写文件并重新装配；密钥值不回显', async () => {
    const first = objOf(await call('assistant/channels'));
    assert.equal(first.config !== undefined, true, 'GET 带配置视图');
    assert.deepEqual((first.config as { channels: unknown[] }).channels, []);

    const saved = objOf(await call('assistant/channels', 'PUT', JSON.stringify({ channels: [FEISHU, WEBHOOK] })));
    assert.equal(saved.ok, true);
    assert.deepEqual(
      (saved.channels as Array<{ id: string }>).map((channel) => channel.id),
      ['loopback', 'feishu', 'webhook'],
      '保存后立刻重新装配',
    );
    const config = saved.config as { channels: Array<Record<string, unknown>> };
    assert.deepEqual(
      config.channels.map((one) => one.id),
      ['feishu', 'webhook'],
    );
    assert.equal(config.channels[0]?.hasVerificationToken, true);
    assert.equal(config.channels[1]?.hasInboundSecret, true);
    const text = JSON.stringify(saved);
    for (const secret of ['vt-secret', 'in-secret', 'hook/secret']) {
      assert.equal(text.includes(secret), false, '密钥值不回显：' + secret);
    }
    assert.equal((surface as AssistantSurface).channels.get('webhook')?.id, 'webhook');
  });

  test('不合规整份拒绝：200 + bad-request + 逐条 issues，不写文件', async () => {
    const body = objOf(
      await call(
        'assistant/channels',
        'PUT',
        JSON.stringify({ channels: [{ id: 'Bad Id', type: 'feishu', allowedSenders: ['a'] }] }),
      ),
    );
    assert.equal(body.ok, false);
    assert.equal(body.reason, 'bad-request');
    assert.equal((body.issues as unknown[]).length, 1);
    assert.equal(existsSync(join(dir, 'assistant-channels.json')), false);
  });

  test('现有文件坏了要显式覆盖；坏 JSON 400；POST 405', async () => {
    writeFileSync(join(dir, 'assistant-channels.json'), '{oops', 'utf8');
    const refused = objOf(await call('assistant/channels', 'PUT', JSON.stringify({ channels: [WEBHOOK] })));
    assert.equal(refused.ok, false);
    assert.equal(refused.needOverwrite, true);
    const covered = objOf(
      await call('assistant/channels', 'PUT', JSON.stringify({ channels: [WEBHOOK], overwrite: true })),
    );
    assert.equal(covered.ok, true);

    assert.equal(((await call('assistant/channels', 'PUT', '{oops')) as { status: number }).status, 400);
    assert.equal(((await call('assistant/channels', 'POST')) as { status: number }).status, 405);
  });

  test('POST /assistant/channels/reload 按文件重新装配', async () => {
    assert.equal(channelConfig.save({ channels: [WEBHOOK] }).ok, true);
    assert.equal((surface as AssistantSurface).channels.get('webhook'), undefined, '还没重建');
    const body = objOf(await call('assistant/channels/reload', 'POST'));
    assert.equal(body.ok, true);
    assert.equal((surface as AssistantSurface).channels.get('webhook')?.id, 'webhook');
    assert.equal(((await call('assistant/channels/reload', 'GET')) as { status: number }).status, 405);
  });
});

describe('/assistant/channels/test —— 通道「测试连接」', () => {
  /** 一条配齐的通用 webhook 通道（与保存用例同一份形状）。 */
  const WEBHOOK = {
    id: 'webhook',
    type: 'webhook',
    enabled: true,
    inboundSecret: 'in-secret',
    outboundUrl: 'https://example.test/out',
    allowedSenders: ['alice'],
  };

  test('按草稿发测试消息：不保存、不改装配，没重填的密钥沿用文件里的', async () => {
    assert.equal(channelConfig.save({ channels: [WEBHOOK] }).ok, true);
    const before = (surface as AssistantSurface).channels.list().length;
    const body = objOf(
      await call(
        'assistant/channels/test',
        'POST',
        JSON.stringify({
          channel: {
            id: 'webhook',
            type: 'webhook',
            outboundUrl: 'https://example.test/out',
            allowedSenders: ['alice'],
          },
        }),
      ),
    );
    assert.equal(body.ok, true);
    assert.equal(body.message, '已送达');
    assert.equal(probed.length, 1);
    assert.equal(probed[0]?.inboundSecret, 'in-secret', '没重填的密钥沿用文件里的');
    assert.equal((surface as AssistantSurface).channels.list().length, before, '测试不动装配');
  });

  test('不合规的通道：bad-request，且不触发探测', async () => {
    const body = objOf(
      await call('assistant/channels/test', 'POST', JSON.stringify({ channel: { id: 'Bad Id', type: 'feishu' } })),
    );
    assert.equal(body.ok, false);
    assert.equal(body.reason, 'bad-request');
    assert.equal(probed.length, 0);
  });

  test('探测失败原样转述；方法错 405、坏 JSON 400', async () => {
    probeReply = { ok: false, message: '缺少自定义机器人 webhook', durationMs: 1 };
    const body = objOf(
      await call(
        'assistant/channels/test',
        'POST',
        JSON.stringify({ channel: { id: 'feishu', type: 'feishu', verificationToken: 'vt' } }),
      ),
    );
    assert.equal(body.ok, false);
    assert.match(String(body.message), /机器人 webhook/);
    assert.equal(((await call('assistant/channels/test')) as { status: number }).status, 405);
    assert.equal(((await call('assistant/channels/test', 'POST', '{oops')) as { status: number }).status, 400);
  });
});

describe('POST /assistant/inbound', () => {
  test('接受并回会话 id 与排队状态；正文去掉首尾空白后进执行核', async () => {
    const body = objOf(
      await call('assistant/inbound', 'POST', JSON.stringify({ text: '  你好  ', conversationId: 'c1' })),
    );
    assert.equal(body.ok, true);
    assert.equal(body.sessionId, 'assistant:loopback:c1');
    assert.equal(body.state, 'queued');
    await until(() => lastText !== '', '执行核被调用');
    assert.equal(lastText, '你好');
  });

  test('带图消息：只有图片也能投；桥接逐张落盘后把 images 整批交给执行核', async () => {
    const data = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
    const body = objOf(
      await call(
        'assistant/inbound',
        'POST',
        JSON.stringify({ conversationId: 'c1', images: [{ mediaType: 'image/png', data }] }),
      ),
    );
    assert.equal(body.ok, true);
    await until(() => lastImages.length > 0, '执行核收到图片');
    assert.equal(lastText, '');
    assert.equal(lastImages[0]?.mediaType, 'image/png');
    assert.equal(lastImages[0]?.bytes, 4);
  });

  test('images 不合法 → bad-request；空 images 又没 text 也是 bad-request', async () => {
    const bad = objOf(
      await call(
        'assistant/inbound',
        'POST',
        JSON.stringify({ text: '看看', images: [{ mediaType: 'image/tiff', data: 'AA==' }] }),
      ),
    );
    assert.equal(bad.ok, false);
    assert.equal(bad.reason, 'bad-request');
    assert.match(String(bad.message), /mediaType/);

    const empty = objOf(await call('assistant/inbound', 'POST', JSON.stringify({ text: '  ', images: [] })));
    assert.equal(empty.reason, 'bad-request');
    assert.match(String(empty.message), /text 与 images 至少要有一样/);
  });

  test('缺 text / 空 text / 坏 JSON 都是 bad-request', async () => {
    for (const [body, reason] of [
      [JSON.stringify({}), 'bad-request'],
      [JSON.stringify({ text: '   ' }), 'bad-request'],
      ['{ 不是 JSON', 'bad-request'],
      [JSON.stringify([1, 2]), 'bad-request'],
    ] as const) {
      const result = await call('assistant/inbound', 'POST', body);
      assert.equal(objOf(result).ok, false, body);
      assert.equal(objOf(result).reason, reason, body);
    }
  });

  test('未知通道 → unknown-channel', async () => {
    const result = await call('assistant/inbound', 'POST', JSON.stringify({ text: '你好', channelId: 'feishu' }));
    assert.equal(objOf(result).reason, 'unknown-channel');
  });

  test('外部 id 过长 → bad-request（映射键不该无限长）', async () => {
    const result = await call(
      'assistant/inbound',
      'POST',
      JSON.stringify({ text: '你好', conversationId: 'c'.repeat(201) }),
    );
    assert.equal(objOf(result).reason, 'bad-request');
    assert.match(String(objOf(result).message), /conversationId 过长/);
  });

  test('方法错给 405', async () => {
    assert.equal(((await call('assistant/inbound', 'GET')) as { status: number }).status, 405);
  });
});

describe('GET /assistant/outbox', () => {
  test('默认从头读；after 增量；next 是已发过的最大序号', async () => {
    await say('甲');
    const first = objOf(await call('assistant/outbox'));
    const messages = first.messages as Array<Record<string, unknown>>;
    assert.equal(messages.length, 1);
    assert.equal(messages[0]?.kind, 'reply');
    assert.equal(messages[0]?.conversationId, 'c1');
    assert.equal(first.next, 1);
    assert.deepEqual(objOf(await call('assistant/outbox?after=1')).messages, []);

    await say('乙');
    const tail = objOf(await call('assistant/outbox?after=1'));
    assert.equal((tail.messages as unknown[]).length, 1);
    assert.equal(tail.next, 2);
  });

  test('审批卡片单独给当前状态（卡片会变终态，增量读不能只看新消息）', async () => {
    await say('甲');
    const body = objOf(await call('assistant/outbox'));
    assert.deepEqual(body.approvals, [], '没有审批时给空数组，不是省略');
  });

  test('after 非法 → bad-request；非回环通道 → unsupported', async () => {
    assert.equal(objOf(await call('assistant/outbox?after=abc')).reason, 'bad-request');
    assert.equal(objOf(await call('assistant/outbox?after=-1')).reason, 'bad-request');
    assert.equal(objOf(await call('assistant/outbox?channelId=feishu')).reason, 'unsupported');
  });
});

describe('POST /assistant/approvals/{id}', () => {
  /** 让执行核在工具前等一次审批。 */
  const withApproval = (): void => {
    let n = 0;
    gate = createApprovalGate({ timeoutMs: 5_000, newId: () => 'req-' + ++n });
    surface?.dispose();
    surface = createAssistantSurface({
      userRoot: dir,
      approvals: gate,
      chatWithPet: async (_petId, _text, _image, _origin, hooks) => {
        hooks?.onRun?.({ runId: 'run-1', model: 'fake' });
        const verdict = await gate.gate.request({
          riskLevel: 2,
          tool: 'builtin:file.write',
          args: { path: 'note.txt' },
          reason: 'L2',
          runId: 'run-1',
          sessionId: 'assistant:loopback:c1',
        });
        return { ok: true, text: '裁决是：' + verdict };
      },
      resolvePetId: () => 'main',
      log: { info: () => undefined, warn: () => undefined },
    });
  };

  test('批准走通道侧的口子，卡片与回帖都落到同一条会话', async () => {
    withApproval();
    await call('assistant/inbound', 'POST', JSON.stringify({ text: '写文件' }));
    await until(() => (surface as AssistantSurface).loopback.outbox().approvals.length === 1, '审批卡片');
    const cardId = (surface as AssistantSurface).loopback.outbox().approvals[0]?.id ?? '';
    const resolved = objOf(
      await call('assistant/approvals/' + cardId, 'POST', JSON.stringify({ verdict: 'approved' })),
    );
    assert.equal(resolved.ok, true);
    assert.equal(resolved.resolved, true);
    await until(
      () => (surface as AssistantSurface).loopback.outbox().messages.some((one) => one.kind === 'reply'),
      '批准后的回帖',
    );
    assert.match(String((surface as AssistantSurface).loopback.outbox().messages.slice(-1)[0]?.text), /approved/);
    assert.equal((surface as AssistantSurface).loopback.outbox().approvals[0]?.verdict, 'approved');
  });

  test('未知 id → resolved:false（不是错误）；非法 verdict → bad-request', async () => {
    const missing = objOf(await call('assistant/approvals/nope', 'POST', JSON.stringify({ verdict: 'approved' })));
    assert.equal(missing.ok, true);
    assert.equal(missing.resolved, false);
    const bad = await call('assistant/approvals/nope', 'POST', JSON.stringify({ verdict: 'maybe' }));
    assert.equal(objOf(bad).reason, 'bad-request');
    const broken = await call('assistant/approvals/nope', 'POST', '{');
    assert.equal(objOf(broken).reason, 'bad-request');
  });

  test('方法错与空 id 各有明确结论', async () => {
    assert.equal(((await call('assistant/approvals/nope', 'GET')) as { status: number }).status, 405);
    assert.equal(objOf(await call('assistant/approvals/', 'POST', '{}')).reason, 'bad-request');
  });
});

describe('未命中的路径', () => {
  test('不认识的 assistant/* 返回 undefined（交给下一个处理器）', async () => {
    assert.equal(await call('assistant/unknown'), undefined);
  });
});
