/**
 * 插件清单校验的单元测试：放过合法包，把写错的字段说清楚（而不是装上了一半才炸）。
 *
 * 跑法：node --experimental-strip-types --test src/host/plugin-host/manifest.test.ts
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { parsePluginManifest, serverNameOf } from './manifest.ts';

/** 一份最小的合法清单。 */
function base(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'weather-pack',
    name: '天气工具包',
    version: '1.0.0',
    description: '查城市天气',
    servers: [{ name: 'weather', type: 'stdio', command: 'node', args: ['server.js'] }],
    ...overrides,
  };
}

/** 取失败原因。 */
function reasonOf(raw: unknown): string {
  const parsed = parsePluginManifest(raw);
  assert.equal(parsed.ok, false);
  return parsed.ok ? '' : parsed.message;
}

describe('parsePluginManifest —— 顶层字段', () => {
  test('最小合法清单：id / 版本 / 描述 / server 都归一化', () => {
    const parsed = parsePluginManifest(base());
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.manifest.id, 'weather-pack');
    assert.equal(parsed.manifest.version, '1.0.0');
    assert.equal(parsed.manifest.servers.length, 1);
    assert.deepEqual(parsed.manifest.tools, [], '没写 tools 就是空数组');
  });

  test('id / version / description / name 不合规都给出具体说法', () => {
    assert.match(reasonOf(base({ id: 'Weather Pack' })), /id 只能/);
    assert.match(reasonOf(base({ version: '1.0' })), /version/);
    assert.match(reasonOf(base({ description: '  ' })), /description/);
    assert.match(reasonOf(base({ name: '' })), /name/);
    assert.match(reasonOf(null), /必须是对象/);
  });

  test('可选字段（publisher / requires / note）保留，空串当没写', () => {
    const parsed = parsePluginManifest(base({ publisher: 'yangh', requires: '>=0.4.13', note: '会联网' }));
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.manifest.publisher, 'yangh');
    assert.equal(parsed.manifest.requires, '>=0.4.13');
    assert.equal(parsed.manifest.note, '会联网');
    const empty = parsePluginManifest(base({ publisher: '  ', note: '' }));
    assert.equal(empty.ok, true);
    if (!empty.ok) return;
    assert.equal('publisher' in empty.manifest, false);
    assert.equal('note' in empty.manifest, false);
  });
});

describe('parsePluginManifest —— servers', () => {
  test('stdio 必须有 command；http 必须给合法地址；type 只认两种', () => {
    assert.match(reasonOf(base({ servers: [{ name: 'a', type: 'stdio' }] })), /command/);
    assert.match(reasonOf(base({ servers: [{ name: 'b', type: 'http', url: 'ftp://x' }] })), /http\(s\)/);
    assert.match(reasonOf(base({ servers: [{ name: 'c', type: 'grpc' }] })), /type 只支持/);
  });

  test('server 名重复 / 名字不合法 / 一个都没有都拒绝', () => {
    const twice = base({
      servers: [
        { name: 'a', type: 'stdio', command: 'node' },
        { name: 'a', type: 'stdio', command: 'node' },
      ],
    });
    assert.match(reasonOf(twice), /重复/);
    assert.match(reasonOf(base({ servers: [{ name: 'A B', type: 'stdio', command: 'node' }] })), /server\.name/);
    assert.match(reasonOf(base({ servers: [] })), /至少要有一个，或给 runtime/);
  });

  test('env / headers 只收字符串字典', () => {
    assert.match(
      reasonOf(base({ servers: [{ name: 'a', type: 'stdio', command: 'node', env: { TOKEN: 42 } }] })),
      /env/,
    );
    assert.match(
      reasonOf(base({ servers: [{ name: 'a', type: 'http', url: 'https://x.test', headers: [] }] })),
      /headers/,
    );
  });
});

describe('parsePluginManifest —— 建议权限', () => {
  test('引用必须是合法工具引用；risk 0–3；allow 布尔；空条目拒绝', () => {
    const ok = base({ tools: [{ ref: 'mcp:weather-pack-weather:get', risk: 0, allow: true }] });
    const parsed = parsePluginManifest(ok);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.deepEqual(parsed.manifest.tools, [{ ref: 'mcp:weather-pack-weather:get', risk: 0, allow: true }]);

    assert.match(reasonOf(base({ tools: [{ ref: 'not-a-ref', risk: 0 }] })), /ref/);
    assert.match(reasonOf(base({ tools: [{ ref: 'mcp:a:b', risk: 4 }] })), /0–3/);
    assert.match(reasonOf(base({ tools: [{ ref: 'mcp:a:b', allow: 'yes' }] })), /布尔/);
    assert.match(reasonOf(base({ tools: [{ ref: 'mcp:a:b' }] })), /至少要给/);
  });
});

describe('serverNameOf —— 装到宿主后的名字', () => {
  test('包之间不撞名的约定：<插件id>-<server 名>', () => {
    assert.equal(serverNameOf('weather-pack', 'weather'), 'weather-pack-weather');
  });
});

describe('parsePluginManifest —— runtime（P5 代码插件）', () => {
  test('只给 runtime 不给 servers 也合法：能力插件不贡献工具', () => {
    const parsed = parsePluginManifest(base({ servers: [], runtime: { entry: 'index.js', capabilities: ['voice'] } }));
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.deepEqual(parsed.manifest.servers, []);
    assert.deepEqual(parsed.manifest.runtime, { entry: 'index.js', capabilities: ['voice'] });
  });

  test('能力去重、timeoutMs 带上', () => {
    const parsed = parsePluginManifest(
      base({ runtime: { entry: 'sub/x.cjs', capabilities: ['voice', 'voice', 'balance'], timeoutMs: 5000 } }),
    );
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.deepEqual(parsed.manifest.runtime?.capabilities, ['voice', 'balance']);
    assert.equal(parsed.manifest.runtime?.timeoutMs, 5000);
  });

  test('入口必须包内相对路径、只认 JS 三种扩展名', () => {
    assert.match(reasonOf(base({ runtime: { entry: '/etc/passwd', capabilities: ['voice'] } })), /必须是包内相对路径/);
    assert.match(reasonOf(base({ runtime: { entry: 'C:/x.js', capabilities: ['voice'] } })), /必须是包内相对路径/);
    assert.match(reasonOf(base({ runtime: { entry: '../evil.js', capabilities: ['voice'] } })), /不能指到包目录之外/);
    assert.match(
      reasonOf(base({ runtime: { entry: 'a/b/../../../x.js', capabilities: ['voice'] } })),
      /不能指到包目录之外/,
    );
    assert.match(reasonOf(base({ runtime: { entry: 'server.py', capabilities: ['voice'] } })), /只支持 .js/);
  });

  test('能力名与 timeoutMs 的范围都要校验', () => {
    assert.match(reasonOf(base({ runtime: { entry: 'i.js', capabilities: [] } })), /至少要声明一种能力/);
    assert.match(reasonOf(base({ runtime: { entry: 'i.js', capabilities: ['tools'] } })), /只支持 voice/);
    assert.match(reasonOf(base({ runtime: { entry: 'i.js', capabilities: ['voice'], timeoutMs: 10 } })), /100–120000/);
    assert.match(
      reasonOf(base({ runtime: { entry: 'i.js', capabilities: ['voice'], timeoutMs: 999999 } })),
      /100–120000/,
    );
    assert.match(reasonOf(base({ runtime: 'index.js' })), /runtime 必须是对象/);
  });
});
