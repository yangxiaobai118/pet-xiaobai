import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createRequestSecurity } from './request-security.ts';

function request(headers: Record<string, string> = {}, url = '/private', method = 'GET'): IncomingMessage {
  return {
    headers: { host: '127.0.0.1:3080', ...headers },
    socket: { localPort: 3080 },
    method,
    url,
  } as IncomingMessage;
}
function response() {
  return {
    status: 0,
    headers: {} as Record<string, string>,
    writeHead(status: number, headers: Record<string, string>) {
      this.status = status;
      Object.assign(this.headers, headers);
    },
    setHeader(name: string, value: string) {
      this.headers[name.toLowerCase()] = String(value);
    },
    end() {},
  };
}
test('capabilities are random, fragment-only, and process-bound', () => {
  const a = createRequestSecurity();
  const b = createRequestSecurity();
  assert.notEqual(a.token, b.token);
  const url = new URL(a.authenticatedUrl('http://127.0.0.1:3080/pet-xiaobai'));
  assert.equal(url.pathname, '/standalone-ai/');
  assert.equal(url.search, '');
  assert.equal(new URLSearchParams(url.hash.slice(1)).get('token'), a.token);
  assert.throws(() => a.authenticatedUrl('https://evil.test/'));
});

test('encoded private routes still require a capability; invalid encodings fail explicitly', () => {
  const security = createRequestSecurity();
  for (const path of [
    '/pet-xiaobai/%63hat?pet=main',
    '/pet-xiaobai/ch%61t',
    '/pet-xiaobai/chat%2Fhistory',
    '/pet-xiaobai/%77hisper',
  ]) {
    for (const method of ['GET', 'HEAD']) {
      const res = response();
      assert.equal(security.authorize(request({}, path, method), res as unknown as ServerResponse), false);
      assert.equal(res.status, 403);
      assert.equal(
        security.authorize(
          request({ 'x-pet-xiaobai-token': security.token }, path, method),
          response() as unknown as ServerResponse,
        ),
        true,
      );
    }
  }
  for (const method of ['GET', 'POST']) {
    const res = response();
    assert.equal(
      security.authorize(
        request({ 'x-pet-xiaobai-token': security.token }, '/pet-xiaobai/%ZZ', method),
        res as unknown as ServerResponse,
      ),
      false,
    );
    assert.equal(res.status, 400);
  }
  assert.equal(
    security.authorize(request({}, '/pet-xiaobai/thumb/main/%E7%9C%8B.webm'), response() as unknown as ServerResponse),
    true,
  );
});

test('desktop file-origin exception always needs a capability and never relaxes Host checks', () => {
  const security = createRequestSecurity();
  const fileHeaders = { origin: 'null', 'sec-fetch-site': 'cross-site' };
  for (const path of ['/pet-xiaobai/config', '/pet-xiaobai/chat']) {
    assert.equal(security.authorize(request(fileHeaders, path), response() as unknown as ServerResponse, true), false);
    const headers = { ...fileHeaders, 'x-pet-xiaobai-token': security.token };
    assert.equal(security.authorize(request(headers, path), response() as unknown as ServerResponse, true), true);
    assert.equal(security.authorize(request(headers, path), response() as unknown as ServerResponse), false);
    assert.equal(
      security.authorize(
        request({ ...headers, host: 'evil.test:3080' }, path),
        response() as unknown as ServerResponse,
        true,
      ),
      false,
    );
    assert.equal(
      security.authorize(
        request({ ...headers, origin: 'https://evil.test' }, path),
        response() as unknown as ServerResponse,
        true,
      ),
      false,
    );
  }
});
test('all private reads and mutations need the header, never a query capability', () => {
  const security = createRequestSecurity();
  for (const method of ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS']) {
    for (const token of ['', 'wrong']) {
      const res = response();
      assert.equal(
        security.authorize(
          request({ 'x-pet-xiaobai-token': token }, '/private?token=' + security.token, method),
          res as unknown as ServerResponse,
        ),
        false,
      );
      assert.equal(res.status, 403);
    }
    assert.equal(
      security.authorize(
        request({ 'x-pet-xiaobai-token': security.token }, '/private', method),
        response() as unknown as ServerResponse,
      ),
      true,
    );
  }
});
test('DNS rebinding, null/foreign origins, wrong ports and cross-site fetches fail before auth', () => {
  const security = createRequestSecurity();
  const headersList: Array<Record<string, string>> = [
    { host: 'evil.test:3080' },
    { host: '127.0.0.1:9999' },
    { host: '' },
    { host: '127.0.0.1:3080.evil.test' },
    { origin: 'null' },
    { origin: 'http://evil.test' },
    { origin: 'http://localhost:3080' },
    { 'sec-fetch-site': 'cross-site' },
  ];
  for (const headers of headersList) {
    const res = response();
    assert.equal(
      security.authorize(
        request({ ...headers, 'x-pet-xiaobai-token': security.token }),
        res as unknown as ServerResponse,
      ),
      false,
      JSON.stringify(headers),
    );
  }
  assert.equal(
    security.authorize(
      request({ origin: 'http://127.0.0.1:3080', 'x-pet-xiaobai-token': security.token }),
      response() as unknown as ServerResponse,
    ),
    true,
  );
});
test('only minimal health, settings shell and known media GET are public; public routes still check origin/host', () => {
  const security = createRequestSecurity();
  for (const path of [
    '/',
    '/health',
    '/standalone-ai/',
    '/standalone-ai/settings.js',
    '/pet-xiaobai/thumb/main/idle.webm',
    '/pet-xiaobai/pic/memes/main/a.png',
  ]) {
    assert.equal(security.authorize(request({}, path), response() as unknown as ServerResponse), true, path);
    assert.equal(
      security.authorize(request({ origin: 'null' }, path), response() as unknown as ServerResponse),
      false,
      path,
    );
    assert.equal(security.authorize(request({}, path, 'POST'), response() as unknown as ServerResponse), false, path);
  }
  for (const path of [
    '/standalone-ai/settings',
    '/pet-xiaobai/whisper',
    '/pet-xiaobai/chat',
    '/pet-xiaobai/assistant/outbox',
    '/shutdown',
  ]) {
    assert.equal(security.authorize(request({}, path), response() as unknown as ServerResponse), false, path);
  }
  for (const path of ['/pet-xiaobai/config', '/pet-xiaobai/state']) {
    assert.equal(security.authorize(request({}, path), response() as unknown as ServerResponse), true, path);
    assert.equal(
      security.authorize(request({ origin: 'http://evil.test' }, path), response() as unknown as ServerResponse),
      false,
      path,
    );
  }
});

test('改名前的 /dsh-pet-7340 仍按插件路由的口径鉴权（只读放行、敏感路径要令牌）', () => {
  const security = createRequestSecurity();
  // 兼容段必须与旧行为一致：否则改名之后老链接会突然 401（设置页与桌宠都会失联）。
  for (const path of ['/dsh-pet-7340/state', '/dsh-pet-7340/thumb/main/idle.webm', '/dsh-pet-7340/config']) {
    assert.equal(security.authorize(request({}, path), response() as unknown as ServerResponse), true, path);
    assert.equal(security.authorize(request({}, path, 'POST'), response() as unknown as ServerResponse), false, path);
    assert.equal(
      security.authorize(request({ origin: 'http://evil.test' }, path), response() as unknown as ServerResponse),
      false,
      path,
    );
  }
  for (const path of ['/dsh-pet-7340/whisper', '/dsh-pet-7340/chat', '/dsh-pet-7340/chat/memory']) {
    assert.equal(security.authorize(request({}, path), response() as unknown as ServerResponse), false, path);
  }
});

test('首次头部认证后换取会话 cookie，刷新时凭 cookie 继续，且不重复下发', () => {
  const security = createRequestSecurity();

  const first = response();
  assert.equal(
    security.authorize(request({ 'x-pet-xiaobai-token': security.token }), first as unknown as ServerResponse),
    true,
  );
  const cookie = first.headers['set-cookie'] ?? '';
  assert.match(cookie, /^dsh_pet_token=[^;]+; HttpOnly; SameSite=Strict; Path=\/$/);
  assert.equal(cookie.includes(security.token), true);
  assert.equal(cookie.includes('Max-Age'), false, '会话 cookie 不该带 Max-Age');

  // 刷新：地址栏里的令牌已被清掉，只剩 cookie，且它可能夹在别的 cookie 中间。
  const refreshed = response();
  assert.equal(
    security.authorize(
      request({ cookie: `other=1; dsh_pet_token=${security.token}; tail=2` }),
      refreshed as unknown as ServerResponse,
    ),
    true,
  );
  assert.equal(refreshed.headers['set-cookie'], undefined, '已有 cookie 时不该再下发');
});

test('cookie 必须是本进程令牌：别的进程的值、错形状与空值一律拒绝', () => {
  const security = createRequestSecurity();
  const foreign = createRequestSecurity();
  for (const cookie of [`dsh_pet_token=${foreign.token}`, 'dsh_pet_token=short', 'dsh_pet_token=', 'dsh_pet_token']) {
    const res = response();
    assert.equal(security.authorize(request({ cookie }), res as unknown as ServerResponse), false, cookie);
    assert.equal(res.status, 403);
  }
});

test('IM webhook 入站单独放行：凭证在通道手里，且只放行 POST 的那一条路径', () => {
  const security = createRequestSecurity();
  const webhookPath = '/pet-xiaobai/assistant/webhook/feishu';

  // 不带进程令牌、Host 是隧道域名（IM 就这样敲门）：放行到路由，由通道验自己的 token。
  const ok = response();
  assert.equal(
    security.authorize(request({ host: 'pet.example.com' }, webhookPath, 'POST'), ok as unknown as ServerResponse),
    true,
  );
  assert.equal(ok.status, 0);

  // 同一路径的其它方法不豁免。
  const get = response();
  assert.equal(security.authorize(request({}, webhookPath, 'GET'), get as unknown as ServerResponse), false);
  assert.equal(get.status, 403);

  // 别的入站路径照旧要令牌（不能借这条豁免绕到 /assistant/inbound）。
  const inbound = response();
  assert.equal(
    security.authorize(request({}, '/pet-xiaobai/assistant/inbound', 'POST'), inbound as unknown as ServerResponse),
    false,
  );
  assert.equal(inbound.status, 403);

  // 路径形状不合规（层级过深/非法字符）也不豁免。
  const odd = response();
  assert.equal(
    security.authorize(
      request({}, '/pet-xiaobai/assistant/webhook/feishu/extra', 'POST'),
      odd as unknown as ServerResponse,
    ),
    false,
  );
  assert.equal(odd.status, 403);
});
