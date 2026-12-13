/**
 * 请求体上限的契约：普通请求 1 MiB、设置 16 KiB、**带图对话 16 MiB**。
 *
 * 最后一档是修 bug 来的：1 MiB 卡不住 base64 图片（比原字节大 1/3），用 1 MiB 卡它，
 * 用户贴两张截图就会收到一句莫名其妙的 `bad-request`。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { MAX_CHAT_BYTES, MAX_REQUEST_BYTES, MAX_SETTINGS_BYTES, limitForPath } from './request-body.ts';

describe('limitForPath —— 按路径取上限', () => {
  test('设置页最紧、带图对话最宽、其余用默认', () => {
    assert.equal(limitForPath('/standalone-ai/settings'), MAX_SETTINGS_BYTES);
    assert.equal(limitForPath('/pet-xiaobai/chat'), MAX_CHAT_BYTES);
    assert.equal(limitForPath('/pet-xiaobai/state'), MAX_REQUEST_BYTES);
  });

  test('chat 的上限必须明显大于普通请求（否则等于没放宽）', () => {
    assert.ok(MAX_CHAT_BYTES > MAX_REQUEST_BYTES * 4);
    assert.equal(MAX_CHAT_BYTES, 16 * 1024 * 1024);
  });

  test('形似但不同的路径不被放宽（避免把整个前缀都放开）', () => {
    assert.equal(limitForPath('/pet-xiaobai/chat/history'), MAX_REQUEST_BYTES);
    assert.equal(limitForPath('/pet-xiaobai/chatty'), MAX_REQUEST_BYTES);
  });
});
