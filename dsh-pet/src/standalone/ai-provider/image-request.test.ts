/**
 * 独立模式带图的请求体（照 DSH 的降级口径）：
 * 能读到字节 → `image_url` + data URL；读不到 → DSH 那句占位文本，**不中断对话**。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { imageOmittedText, parseRequest } from './request.ts';

/** 一条最基本的合法请求（最后一条必须是 user，且模型名要对上）。 */
function optionsWith(content: unknown[]): unknown {
  return {
    provider: 'standalone',
    model: 'm',
    messages: [{ role: 'user', content }],
  };
}

const IMAGE = { type: 'image', attachment: { attachmentId: 'sha256:' + 'a'.repeat(64), mediaType: 'image/png' } };

describe('parseRequest —— 带图消息', () => {
  test('读得到字节 → 文本 + image_url(data URL)', async () => {
    const { request } = await parseRequest(
      optionsWith([{ type: 'text', text: '看图' }, IMAGE]),
      'm',
      async () => 'QUJD',
    );
    const content = request.messages[0]?.content;
    assert.equal(Array.isArray(content), true);
    const parts = content as { type: string; text?: string; image_url?: { url: string } }[];
    assert.equal(parts[0]?.type, 'text');
    assert.equal(parts[1]?.image_url?.url, 'data:image/png;base64,QUJD');
  });

  test('读不到字节 → 占位文本（措辞与 DSH 一致），对话不中断', async () => {
    const { request } = await parseRequest(
      optionsWith([{ type: 'text', text: '看图' }, IMAGE]),
      'm',
      async () => undefined,
    );
    const content = request.messages[0]?.content;
    assert.equal(typeof content, 'string', '没有图块时退回纯字符串');
    assert.match(String(content), /^看图\[image omitted because this model accepts text only/);
  });

  test('没有读图函数（未接线）→ 同样退化成占位文本，而不是抛错', async () => {
    const { request } = await parseRequest(optionsWith([IMAGE]), 'm');
    assert.match(String(request.messages[0]?.content), /image omitted/);
  });

  test('占位文本里带 sha256 前 8 位（能追溯是哪张图）', () => {
    assert.match(imageOmittedText('sha256:abcdef12' + 'a'.repeat(56)), /sha256:abcdef12/);
  });

  test('没有图的文本消息仍是纯字符串（请求体与加多模态前逐字一致）', async () => {
    const { request } = await parseRequest(optionsWith([{ type: 'text', text: '你好' }]), 'm', async () => 'x');
    assert.equal(request.messages[0]?.content, '你好');
  });
});
