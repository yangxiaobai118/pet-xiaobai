/**
 * 公开网关的 HTTP 行为：来源白名单、匿名会话、SSE、历史隔离与限流。
 *
 * 用一个假 chat 实现启动真的回环 HTTP 服务，避免测试依赖模型网络；
 * 也证明了网关自身不认识 / 不转发主服务的任何路由。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import type { ConfigPaths } from '../../host/config/constants.ts';
import { WEB_DEFAULTS } from '../../host/config/web.ts';
import type { ChatGenerateResult } from '../../host/chat.ts';
import { listenWebGateway } from './server.ts';
import type { WebChatRequest } from './chat.ts';

const ALLOWED = 'https://www.soulcold.com';
const ASSETS_DIR = fileURLToPath(new URL('../../../assets', import.meta.url));

const logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
};

function mergedConfig(webOverrides: Record<string, unknown> = {}) {
  return {
    main: {
      web: {
        ...WEB_DEFAULTS,
        allowedOrigins: [ALLOWED],
        ...webOverrides,
      },
      whisperPrompt: '你是测试宠物，说话简短。',
      pets: [{ id: 'main', name: '小白', size: 462 }],
      chatModel: { provider: '', model: '' },
      animations: { idle: ['待机呼吸休闲'] },
    },
  };
}

interface Harness {
  readonly base: string;
  readonly seen: WebChatRequest[];
  readonly close: () => Promise<void>;
}

async function startHarness(
  options: {
    web?: Record<string, unknown>;
    chat?: (request: WebChatRequest) => Promise<ChatGenerateResult>;
  } = {},
): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'pet-web-'));
  const configPaths: ConfigPaths = {
    defaultFile: join(ASSETS_DIR, 'config.jsonc'),
    userFile: join(dir, 'main-config.jsonc'),
    legacyUserFile: join(dir, 'main-config.json'),
    petDir: join(dir, 'pet'),
  };
  const seen: WebChatRequest[] = [];
  const chat =
    options.chat ??
    (async (request: WebChatRequest): Promise<ChatGenerateResult> => {
      seen.push(request);
      request.onDelta?.('你');
      request.onDelta?.('好');
      return { ok: true, text: '你好' };
    });
  const gateway = await listenWebGateway({
    readConfig: () => mergedConfig(options.web),
    chat,
    logger,
    configPaths,
    assetsDir: ASSETS_DIR,
    port: 0,
    maxSessions: 20,
    readWidgetScript: () => 'window.__widget = 1;',
    readWidgetCss: () => ':host{--x:1}',
  });
  return {
    base: 'http://127.0.0.1:' + String(gateway.port),
    seen,
    close: async () => {
      await gateway.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function jsonHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { origin: ALLOWED, 'content-type': 'application/json', ...extra };
}

function cookieOf(response: Response): string {
  return (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
}

function sseEvents(text: string): { type?: string; text?: string }[] {
  return text
    .split('\n\n')
    .filter((block) => block.trim() !== '')
    .map((block) => JSON.parse(block.replace(/^data:\s*/, '')) as { type?: string; text?: string });
}

test('公开配置 / 静态 widget / CORS：只回白名单字段，跨源白名单精确匹配', async () => {
  const harness = await startHarness();
  try {
    const response = await fetch(harness.base + '/web/config', { headers: { origin: ALLOWED } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), ALLOWED);
    const body = (await response.json()) as {
      ok?: boolean;
      pet?: { name?: string };
      chatAvailable?: boolean;
      avatarUrl?: string;
      endpoints?: { chatStream?: string };
    };
    assert.equal(body.ok, true);
    assert.equal(body.pet?.name, '小白');
    assert.equal(body.chatAvailable, true);
    assert.equal(body.avatarUrl, '/web/avatar');
    assert.equal(body.endpoints?.chatStream, '/web/chat/stream');
    // 公开配置接口是白名单：人设与模型配置等内部字段不应跟着返回。
    const serialized = JSON.stringify(body);
    assert.equal(serialized.includes('whisperPrompt'), false);
    assert.equal(serialized.includes('chatModel'), false);

    const widget = await fetch(harness.base + '/web/pet-widget.js');
    assert.equal(widget.status, 200);
    assert.equal(widget.headers.get('access-control-allow-origin'), '*');
    assert.equal(await widget.text(), 'window.__widget = 1;');
    const css = await fetch(harness.base + '/web/pet-widget.css');
    assert.match(await css.text(), /:host/);

    const evil = await fetch(harness.base + '/web/config', { headers: { origin: 'https://evil.example' } });
    assert.equal(evil.status, 403);
    assert.equal(evil.headers.get('access-control-allow-origin'), null);

    const preflight = await fetch(harness.base + '/web/chat', {
      method: 'OPTIONS',
      headers: { origin: ALLOWED, 'access-control-request-method': 'POST' },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), ALLOWED);
    assert.match(preflight.headers.get('access-control-allow-methods') ?? '', /POST/);
  } finally {
    await harness.close();
  }
});

test('匿名会话、SSE 聊天；历史只在同一 cookie 会话内可见，删除后清空', async () => {
  const harness = await startHarness();
  try {
    const firstHistory = await fetch(harness.base + '/web/history', { headers: { origin: ALLOWED } });
    assert.equal(firstHistory.status, 200);
    const setCookie = firstHistory.headers.get('set-cookie') ?? '';
    assert.match(setCookie, /pet_web_session=/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Lax/);
    const cookie = cookieOf(firstHistory);
    const initial = (await firstHistory.json()) as { messages: unknown[] };
    assert.deepEqual(initial.messages, []);

    const stream = await fetch(harness.base + '/web/chat/stream', {
      method: 'POST',
      headers: jsonHeaders({ cookie }),
      body: JSON.stringify({ text: '你好' }),
    });
    assert.equal(stream.status, 200);
    assert.match(stream.headers.get('content-type') ?? '', /text\/event-stream/);
    const events = sseEvents(await stream.text());
    assert.equal(events[0]?.type, 'start');
    assert.ok(events.some((event) => event.type === 'delta'));
    assert.equal(events[events.length - 1]?.type, 'done');
    assert.equal(events[events.length - 1]?.text, '你好');

    const after = await fetch(harness.base + '/web/history', { headers: { origin: ALLOWED, cookie } });
    const body = (await after.json()) as { messages: { role: string; content: string }[] };
    assert.deepEqual(
      body.messages.map((message) => [message.role, message.content]),
      [
        ['user', '你好'],
        ['assistant', '你好'],
      ],
    );

    // 另一个访客（新 cookie）看不到上面的对话。
    const other = await fetch(harness.base + '/web/history', { headers: { origin: ALLOWED } });
    const otherBody = (await other.json()) as { messages: unknown[] };
    assert.deepEqual(otherBody.messages, []);

    const second = await fetch(harness.base + '/web/chat', {
      method: 'POST',
      headers: jsonHeaders({ cookie }),
      body: JSON.stringify({ text: '第二句' }),
    });
    assert.equal(second.status, 200);
    assert.equal(harness.seen.length, 2);
    assert.equal(harness.seen[1]?.messages.length, 2);
    assert.equal(harness.seen[1]?.messages[0]?.content, '你好');

    const deleted = await fetch(harness.base + '/web/history', {
      method: 'DELETE',
      headers: { origin: ALLOWED, cookie },
    });
    assert.equal(deleted.status, 200);
    const cleared = await fetch(harness.base + '/web/history', { headers: { origin: ALLOWED, cookie } });
    assert.deepEqual(((await cleared.json()) as { messages: unknown[] }).messages, []);
  } finally {
    await harness.close();
  }
});

test('输入校验：非 JSON、空文本、过长文本都不触发生成', async () => {
  const harness = await startHarness({ web: { maxInputChars: 10 } });
  try {
    const notJson = await fetch(harness.base + '/web/chat', {
      method: 'POST',
      headers: { origin: ALLOWED, 'content-type': 'text/plain' },
      body: 'hello',
    });
    assert.equal(notJson.status, 415);

    const empty = await fetch(harness.base + '/web/chat', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ text: '   ' }),
    });
    assert.equal(empty.status, 400);

    const tooLong = await fetch(harness.base + '/web/chat', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ text: '一二三四五六七八九十十一' }),
    });
    assert.equal(tooLong.status, 413);
    assert.equal(harness.seen.length, 0);
  } finally {
    await harness.close();
  }
});

test('按来源限流：配置每分钟 1 次时第二次聊天返回 429', async () => {
  const harness = await startHarness({ web: { requestsPerMinute: 1 } });
  try {
    const first = await fetch(harness.base + '/web/chat', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ text: '第一句' }),
    });
    assert.equal(first.status, 200);
    const cookie = cookieOf(first);
    const second = await fetch(harness.base + '/web/chat', {
      method: 'POST',
      headers: jsonHeaders({ cookie }),
      body: JSON.stringify({ text: '第二句' }),
    });
    assert.equal(second.status, 429);
    assert.equal(second.headers.get('retry-after'), '60');
    assert.equal(harness.seen.length, 1);
  } finally {
    await harness.close();
  }
});

test('主服务路由不由公开网关转发（/standalone-ai、/pet-xiaobai 都是 404）', async () => {
  const harness = await startHarness();
  try {
    for (const path of ['/standalone-ai/', '/pet-xiaobai/config', '/agent/mcp']) {
      const response = await fetch(harness.base + path, { headers: { origin: ALLOWED } });
      assert.equal(response.status, 404, path);
    }
  } finally {
    await harness.close();
  }
});
