/**
 * 设置处理器：GET 只回公开字段，并带上「被隔离的旧密钥文件名」。
 *
 * 跑法：node --experimental-strip-types --test src/standalone/server/handlers.test.ts
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { settingsHandler } from './handlers.ts';
import type { StandaloneSettingsService } from '../settings.ts';

/** 最小设置服务：只实现 GET 需要的 getSettings。 */
const ai = {
  getSettings: () => ({ service: 'custom', hasKey: false, savedKeys: ['CUSTOM_API_KEY'] }),
  saveSettings: async () => ({}),
} as unknown as StandaloneSettingsService;

/** 发一次请求，回状态码与 JSON 体。 */
async function call(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
  method: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  let status = 0;
  let payload = '';
  const res = {
    writeHead(code: number) {
      status = code;
    },
    end(body?: unknown) {
      payload = String(body ?? '');
    },
  } as unknown as ServerResponse;
  const req = { method } as unknown as IncomingMessage;
  await handler(req, res);
  return { status, body: payload ? (JSON.parse(payload) as Record<string, unknown>) : {} };
}

describe('settingsHandler', () => {
  test('GET 回公开设置，并带上被隔离的旧密钥文件名', async () => {
    const handler = settingsHandler(ai, { brokenKeyFiles: () => ['standalone-ai.json.broken-20260101'] });
    const { status, body } = await call(handler, 'GET');
    assert.equal(status, 200);
    assert.equal(body.service, 'custom');
    assert.equal(body.hasKey, false);
    assert.deepEqual(body.brokenKeyFiles, ['standalone-ai.json.broken-20260101'], '面板据此提示重填');
  });

  test('没有隔离文件时字段是空数组（面板不必判空）', async () => {
    const handler = settingsHandler(ai);
    const { body } = await call(handler, 'GET');
    assert.deepEqual(body.brokenKeyFiles, []);
  });

  test('没注入设置服务回 503；方法不对回 405', async () => {
    const off = await call(settingsHandler(undefined), 'GET');
    assert.equal(off.status, 503);
    const wrong = await call(settingsHandler(ai), 'PUT');
    assert.equal(wrong.status, 405);
  });
});
