/**
 * MCP 清单解析的契约测试：两种形态、名字规则、重复与必填项。
 *
 * 这里不出现任何具体服务名——清单是通用的，测试也只用中性名字。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { parseMcpConfig } from './mcp-config.ts';

describe('parseMcpConfig —— 通用清单', () => {
  test('stdio 与 http 各一条都能解析', () => {
    const parsed = parseMcpConfig({
      servers: [
        { name: 'local', type: 'stdio', command: 'npx', args: ['-y', 'some-mcp'], env: { TOKEN: 'x' } },
        { name: 'remote', type: 'http', url: 'https://example.test/mcp', headers: { authorization: 'k' } },
      ],
    });
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.ok ? parsed.servers.map((one) => [one.name, one.type]) : [], [
      ['local', 'stdio'],
      ['remote', 'http'],
    ]);
  });

  test('没有 servers 字段 → 空清单（未配置等于没开）', () => {
    const parsed = parseMcpConfig({});
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.ok ? parsed.servers : [], []);
  });

  test('名字不合规 / 重复 → 明确报错（它会进工具引用）', () => {
    for (const servers of [
      [{ name: 'Bad Name', type: 'http', url: 'http://x' }],
      [
        { name: 'a', type: 'http', url: 'http://x' },
        { name: 'a', type: 'http', url: 'http://y' },
      ],
    ]) {
      const parsed = parseMcpConfig({ servers });
      assert.equal(parsed.ok, false);
    }
  });

  test('stdio 缺 command → 报错；http 地址非法 → 报错', () => {
    assert.equal(parseMcpConfig({ servers: [{ name: 'a', type: 'stdio' }] }).ok, false);
    assert.equal(parseMcpConfig({ servers: [{ name: 'a', type: 'http', url: 'ftp://x' }] }).ok, false);
    assert.equal(parseMcpConfig({ servers: [{ name: 'a', type: 'http', url: 'not a url' }] }).ok, false);
  });

  test('type 不认识 → 报错（不静默跳过，否则用户以为连上了）', () => {
    const parsed = parseMcpConfig({ servers: [{ name: 'a', type: 'sse', url: 'http://x' }] });
    assert.equal(parsed.ok, false);
    assert.match(parsed.ok === false ? parsed.message : '', /stdio 或 http/);
  });

  test('args / env / headers 类型不对 → 报错而不是悄悄忽略', () => {
    assert.equal(parseMcpConfig({ servers: [{ name: 'a', type: 'stdio', command: 'x', args: 'nope' }] }).ok, false);
    assert.equal(parseMcpConfig({ servers: [{ name: 'a', type: 'stdio', command: 'x', env: { A: 1 } }] }).ok, false);
    assert.equal(
      parseMcpConfig({ servers: [{ name: 'a', type: 'http', url: 'http://x', headers: 'nope' }] }).ok,
      false,
    );
  });
});
