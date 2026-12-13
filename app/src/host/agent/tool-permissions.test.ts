/**
 * 工具权限覆盖（P3）的单元测试：配置怎么读、坏条目怎么退、免审的边界在哪。
 *
 * 关键边界只有一条：**写操作（L2/L3）配了 allow 也不能免审**——这条失守等于给了一个
 * 绕过审批的后门，所以单独钉住。
 *
 * 跑法：node --experimental-strip-types --test src/host/agent/tool-permissions.test.ts
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { createToolPermissions, resolvePermission } from './tool-permissions.ts';

/** 一份可变的配置读取口。 */
function reader(block: unknown) {
  return { block, read: () => block };
}

describe('createToolPermissions —— 按引用读覆盖', () => {
  test('合法条目原样返回；没配的引用返回 undefined', () => {
    const source = reader({ 'mcp:fs:read_file': { risk: 0, allow: true } });
    const permissions = createToolPermissions({ read: source.read });
    assert.deepEqual(permissions('mcp:fs:read_file'), { risk: 0, allow: true });
    assert.equal(permissions('mcp:fs:write_file'), undefined);
  });

  test('坏条目忽略并只告警一次（不能让人以为已免审）', () => {
    const warnings: string[] = [];
    const source = reader({
      'mcp:fs:bad': { risk: 9 },
      'not-a-ref': { risk: 0, allow: true },
      'mcp:fs:ok': { allow: true },
    });
    const permissions = createToolPermissions({ read: source.read, warn: (message) => warnings.push(message) });
    assert.equal(permissions('mcp:fs:bad'), undefined);
    assert.equal(warnings.filter((one) => one.includes('mcp:fs:bad')).length, 1);
    assert.equal(permissions('mcp:fs:bad'), undefined);
    assert.equal(warnings.filter((one) => one.includes('mcp:fs:bad')).length, 1, '同一条只报一次');
    assert.deepEqual(permissions('mcp:fs:ok'), { allow: true });
  });

  test('配置段缺失或类型不对时一律当作「没有覆盖」', () => {
    for (const block of [undefined, null, [], 'nope', 42]) {
      const permissions = createToolPermissions({ read: () => block });
      assert.equal(permissions('mcp:fs:read_file'), undefined, String(block));
    }
  });
});

describe('resolvePermission —— 免审的边界', () => {
  test('覆盖 L0 风险 + allow → 免审', () => {
    assert.deepEqual(resolvePermission({ risk: 0, allow: true }, 2), { riskLevel: 0, allowed: true });
  });

  test('L1 + allow → 免审（低风险读取）', () => {
    assert.deepEqual(resolvePermission({ risk: 1, allow: true }, 3), { riskLevel: 1, allowed: true });
  });

  test('L2/L3 配了 allow 也不免审（写操作必须人点头）', () => {
    assert.deepEqual(resolvePermission({ allow: true }, 2), { riskLevel: 2, allowed: false });
    assert.deepEqual(resolvePermission({ risk: 3, allow: true }, 0), { riskLevel: 3, allowed: false });
  });

  test('只有 risk 覆盖时按新风险走，但不算免审', () => {
    assert.deepEqual(resolvePermission({ risk: 0 }, 2), { riskLevel: 0, allowed: false });
  });

  test('没有覆盖时与注册表裁定完全一致', () => {
    assert.deepEqual(resolvePermission(undefined, 2), { riskLevel: 2, allowed: false });
  });
});
