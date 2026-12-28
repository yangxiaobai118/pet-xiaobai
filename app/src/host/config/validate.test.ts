/**
 * 配置段校验：`mcp` 段的权限覆盖 / runner 白名单，以及外观主题的四个合法名。
 *
 * 为什么单独测：`mcp.permissions` 直接决定「哪些工具不用人工确认」，形状错了必须整段回默认
 * 而不是猜——猜错等于给了个绕过审批的后门；外观非法值则必须回退 classic，不能让升级后变样。
 *
 * 跑法：node --experimental-strip-types --test src/host/config/validate.test.ts
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { mcpValid, topFieldValid } from './validate.ts';

describe('mcpValid —— MCP 段', () => {
  test('缺省两个子键都合法（不给覆盖、用内置 runner 名单）', () => {
    assert.equal(mcpValid({}), true);
    assert.equal(mcpValid({ permissions: {} }), true);
    assert.equal(mcpValid({ allowedRunners: ['node', 'npx'] }), true);
    assert.equal(mcpValid({ autoApproveReadOnly: true }), true);
    assert.equal(mcpValid({ autoApproveReadOnly: false }), true);
    assert.equal(mcpValid({ approvalTimeoutSec: 30 }), true);
    assert.equal(mcpValid({ approvalTimeoutSec: 5 }), true);
    assert.equal(mcpValid({ approvalTimeoutSec: 300 }), true);
  });

  test('权限条目：只认合法工具引用与 { risk?: 0-3, allow?: boolean }', () => {
    assert.equal(mcpValid({ permissions: { 'mcp:fs:read_file': { risk: 0, allow: true } } }), true);
    assert.equal(mcpValid({ permissions: { 'builtin:file.read': { risk: 1 } } }), true);
    assert.equal(mcpValid({ permissions: { 'not-a-ref': { risk: 0 } } }), false);
    assert.equal(mcpValid({ permissions: { 'mcp:fs:read_file': { risk: 9 } } }), false);
    assert.equal(mcpValid({ permissions: { 'mcp:fs:read_file': { risk: 1.5 } } }), false);
    assert.equal(mcpValid({ permissions: { 'mcp:fs:read_file': { allow: 'yes' } } }), false);
    assert.equal(mcpValid({ permissions: { 'mcp:fs:read_file': {} } }), false, '空条目等于什么都没说');
    assert.equal(mcpValid({ permissions: [] }), false);
  });

  test('runner 名单：字符串数组，不能是空串', () => {
    assert.equal(mcpValid({ allowedRunners: ['node', 'C:/tools/mytool.exe'] }), true);
    assert.equal(mcpValid({ allowedRunners: [''] }), false);
    assert.equal(mcpValid({ allowedRunners: [42] }), false);
    assert.equal(mcpValid({ allowedRunners: 'node' }), false);
  });

  test('不认识的子键、非对象整段都判非法（早暴露手误）', () => {
    assert.equal(mcpValid({ permisions: {} }), false);
    assert.equal(mcpValid({ autoApproveReadOnly: 'yes' }), false);
    assert.equal(mcpValid({ approvalTimeoutSec: 4 }), false);
    assert.equal(mcpValid({ approvalTimeoutSec: 301 }), false);
    assert.equal(mcpValid({ approvalTimeoutSec: 30.5 }), false);
    assert.equal(mcpValid({ approvalTimeoutSec: '30' }), false);
    assert.equal(mcpValid({ permissions: {}, extra: 1 }), false);
    assert.equal(mcpValid(null), false);
    assert.equal(mcpValid([]), false);
    assert.equal(mcpValid('mcp'), false);
  });
});

describe('topFieldValid —— appearance', () => {
  test('macos 合法', () => {
    assert.equal(topFieldValid('appearance', 'macos'), true);
  });

  test('nope 非法', () => {
    assert.equal(topFieldValid('appearance', 'nope'), false);
  });

  test('1 非法', () => {
    assert.equal(topFieldValid('appearance', 1), false);
  });
});

describe('topFieldValid —— scheme', () => {
  test('light / dark / system 合法', () => {
    for (const value of ['light', 'dark', 'system']) {
      assert.equal(topFieldValid('scheme', value), true, value);
    }
  });

  test('未知值 / 数字非法', () => {
    assert.equal(topFieldValid('scheme', 'auto'), false);
    assert.equal(topFieldValid('scheme', 1), false);
    assert.equal(topFieldValid('scheme', null), false);
  });
});

describe('topFieldValid —— web', () => {
  test('web 段走 webValid：来源白名单与端口形状都要合法', () => {
    assert.equal(topFieldValid('web', { enabled: true, allowedOrigins: ['https://www.soulcold.com'] }), true);
    assert.equal(topFieldValid('web', { allowedOrigins: ['*'] }), false);
    assert.equal(topFieldValid('web', { port: 0 }), false);
    assert.equal(topFieldValid('web', []), false);
  });
});
