/**
 * 原生工具定义（tool-schema）的契约测试。
 *
 * 钉三件：函数名合法且稳定、内置工具带正经的 JSON Schema（MCP 声明了 inputSchema 就原样用）、
 * 反向映射能对上号且撞名会被报出来。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { functionNameOf, nativeToolDef, nativeToolIndex } from './tool-schema.ts';
import type { RegisteredTool } from './tool-registry.ts';

/** 造一条注册信息（只填判定用到的字段）。 */
function info(ref: string, extra: Partial<RegisteredTool> = {}): RegisteredTool {
  return {
    ref,
    name: ref.split(/[:.]/).pop() ?? ref,
    riskLevel: 2,
    origin: 'mcp',
    readOnly: false,
    ...extra,
  } as RegisteredTool;
}

/** OpenAI 函数名规则：`[a-zA-Z0-9_-]{1,64}`。 */
const OPENAI_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

describe('functionNameOf —— 引用 → 函数名', () => {
  test('三种来源的引用都翻成合法函数名', () => {
    for (const ref of ['builtin:file.read', 'mcp:telegram:search_messages', 'plugin:demo.lookup']) {
      const name = functionNameOf(ref);
      assert.match(name, OPENAI_NAME, `${ref} → ${name} 必须符合 OpenAI 的命名规则`);
    }
  });

  test('同一个引用总是得到同一个名字（稳定，不能每次请求都变）', () => {
    assert.equal(functionNameOf('mcp:fs:read'), functionNameOf('mcp:fs:read'));
  });

  test('不以数字开头、不含冒号与点', () => {
    const name = functionNameOf('plugin:1password.get');
    assert.equal(name.startsWith('tool_'), true);
    assert.equal(name.includes(':'), false);
    assert.equal(name.includes('.'), false);
  });
});

describe('nativeToolDef —— 内置工具带正经 schema', () => {
  test('file.read 的 schema 声明 path 且 required', () => {
    const def = nativeToolDef(info('builtin:file.read', { origin: 'builtin', riskLevel: 0, readOnly: true }));
    const params = def.parameters as { properties?: Record<string, unknown>; required?: string[] };
    assert.deepEqual(Object.keys(params.properties ?? {}), ['path']);
    assert.deepEqual(params.required, ['path']);
  });

  test('file.write 的 schema 声明 path + content 且都 required', () => {
    const def = nativeToolDef(info('builtin:file.write', { origin: 'builtin', riskLevel: 2 }));
    const params = def.parameters as { required?: string[] };
    assert.deepEqual(params.required, ['path', 'content']);
  });

  test('未知工具退化成「任意对象」，不臆造字段', () => {
    const def = nativeToolDef(info('mcp:telegram:search'));
    assert.deepEqual(def.parameters, { type: 'object', additionalProperties: true });
  });

  test('描述缺失时用名字兜底（不能让模型看到空描述）', () => {
    const def = nativeToolDef(info('mcp:x:y', { description: undefined }));
    assert.equal(def.description.length > 0, true);
  });

  test('MCP 注册时带了 inputSchema → 原样作为参数 schema（模型才知道字段名）', () => {
    const schema = {
      type: 'object',
      properties: { email: { type: 'string', description: '客户端邮箱' } },
      required: ['email'],
    };
    const def = nativeToolDef(info('mcp:us-xs-ui:get_client', { inputSchema: schema }));
    assert.deepEqual(def.parameters, schema);
  });

  test('inputSchema 不是对象（null / 数组）→ 退回任意对象，不把非法值发给服务商', () => {
    for (const bad of [null, [], 'oops']) {
      const def = nativeToolDef(info('mcp:x:y', { inputSchema: bad }));
      assert.deepEqual(def.parameters, { type: 'object', additionalProperties: true });
    }
  });
});

describe('nativeToolIndex —— 函数名回指引用', () => {
  test('能按函数名翻回原引用', () => {
    const { byName, collisions } = nativeToolIndex([info('builtin:file.read'), info('mcp:telegram:search')]);
    assert.deepEqual(collisions, []);
    assert.equal(byName.get(functionNameOf('builtin:file.read')), 'builtin:file.read');
    assert.equal(byName.get(functionNameOf('mcp:telegram:search')), 'mcp:telegram:search');
  });

  test('两个引用压成同一个函数名 → 报撞名，且不让后来的覆盖前面的', () => {
    // 前缀相同、只用分隔符区分的两条引用会被压成同一个函数名（`plugin:a.b` 与 `plugin:a:b`）：
    // 这是有损映射的真实风险，必须报出来而不是静默覆盖
    const { byName, collisions } = nativeToolIndex([info('plugin:a.b'), info('plugin:a:b')]);
    assert.equal(collisions.length, 1);
    // 撞名清单里两条引用都要出现，才能看出是谁和谁撞了
    assert.match(collisions[0] ?? '', /plugin:a:b/);
    assert.match(collisions[0] ?? '', /plugin:a\.b/);
    assert.equal(byName.get(functionNameOf('plugin:a.b')), 'plugin:a.b', '先注册的保留');
  });
});
