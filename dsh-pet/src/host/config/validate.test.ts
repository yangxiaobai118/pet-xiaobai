/**
 * 配置段校验（本文件先只覆盖 P3 新增的 `mcp` 段）：权限覆盖与 runner 白名单的形状。
 *
 * 为什么单独测：`mcp.permissions` 直接决定「哪些工具不用人工确认」，形状错了必须整段回默认
 * 而不是猜——猜错等于给了个绕过审批的后门。
 *
 * 跑法：node --experimental-strip-types --test src/host/config/validate.test.ts
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { mcpValid } from './validate.ts';

describe('mcpValid —— MCP 段', () => {
  test('缺省两个子键都合法（不给覆盖、用内置 runner 名单）', () => {
    assert.equal(mcpValid({}), true);
    assert.equal(mcpValid({ permissions: {} }), true);
    assert.equal(mcpValid({ allowedRunners: ['node', 'npx'] }), true);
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
    assert.equal(mcpValid({ permissions: {}, extra: 1 }), false);
    assert.equal(mcpValid(null), false);
    assert.equal(mcpValid([]), false);
    assert.equal(mcpValid('mcp'), false);
  });
});
