/**
 * 插件包存储的单元测试：安装 → 默认禁用 → 启用才贡献 MCP server → 卸载进回收目录。
 *
 * 重点钉住三件事：① 命令白名单真的挡得住（不在名单 / 指向包外 → 整包不挂）；
 * ② 相对脚本参数被解析成包内绝对路径（不依赖 cwd）；③ 卸载是移动而不是删除（可恢复）。
 *
 * 跑法：node --experimental-strip-types --test src/host/plugin-host/store.test.ts
 */
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { createPluginStore } from './store.ts';

let root = '';
let source = '';

/** 造一个可选修改的插件包源目录。 */
function makePack(overrides: Record<string, unknown> = {}, files: Record<string, string> = {}): string {
  const packDir = join(source, 'pack');
  rmSync(packDir, { recursive: true, force: true });
  mkdirSync(packDir, { recursive: true });
  const manifest = {
    id: 'weather-pack',
    name: '天气工具包',
    version: '1.0.0',
    description: '查城市天气',
    note: '会联网查天气，不碰本地文件',
    servers: [{ name: 'weather', type: 'stdio', command: 'node', args: ['server.js'] }],
    ...overrides,
  };
  writeFileSync(join(packDir, 'plugin.json'), JSON.stringify(manifest), 'utf8');
  writeFileSync(join(packDir, 'server.js'), '// stub', 'utf8');
  for (const [name, text] of Object.entries(files)) writeFileSync(join(packDir, name), text, 'utf8');
  return packDir;
}

/** 造一个存储（默认 runner 名单与内置一致）。 */
function makeStore(allowedRunners: readonly string[] = ['node', 'npx', 'python']) {
  return createPluginStore({ root, allowedRunners: () => allowedRunners });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pet-plugins-'));
  source = mkdtempSync(join(tmpdir(), 'pet-plugins-src-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(source, { recursive: true, force: true });
});

describe('安装 —— 复制进 plugins/<id>，默认禁用', () => {
  test('装完能列出来，enabled=false，server 的展示字段对得上', () => {
    const store = makeStore();
    const installed = store.install(makePack());
    assert.equal(installed.id, 'weather-pack');
    assert.equal(installed.enabled, false, '装进来先禁用');
    assert.equal(installed.problem, undefined);
    assert.deepEqual(installed.servers, [{ name: 'weather', type: 'stdio', target: 'node' }]);
    assert.equal(existsSync(join(root, 'plugins', 'weather-pack', 'server.js')), true, '包内文件一起复制');
    assert.equal(store.list().length, 1);
  });

  test('同 id 再装一次报错（不覆盖）', () => {
    const store = makeStore();
    store.install(makePack());
    assert.throws(() => store.install(makePack()), /已经装过/);
  });

  test('清单坏 / 缺 plugin.json / 不是目录都拒绝', () => {
    const store = makeStore();
    const broken = join(source, 'broken');
    mkdirSync(broken, { recursive: true });
    writeFileSync(join(broken, 'plugin.json'), '{ 不是 JSON', 'utf8');
    assert.throws(() => store.install(broken), /不是合法 JSON/);
    assert.throws(() => store.install(join(source, 'nope')), /不是目录/);
    const noManifest = join(source, 'no-manifest');
    mkdirSync(noManifest, { recursive: true });
    assert.throws(() => store.install(noManifest), /plugin.json/);
  });
});

describe('启用 —— 只有启用的包才贡献 MCP server', () => {
  test('启用后 enabledServers 给出带前缀的名字，脚本参数解析成包内绝对路径', () => {
    const store = makeStore();
    store.install(makePack());
    assert.deepEqual(store.enabledServers(), [], '没启用时什么都不挂');

    store.setEnabled('weather-pack', true);
    const servers = store.enabledServers();
    assert.equal(servers.length, 1);
    const server = servers[0];
    assert.equal(server?.name, 'weather-pack-weather', 'server 名带插件前缀，避免两个包撞名');
    assert.equal(server?.type, 'stdio');
    assert.equal('command' in server ? server.command : '', 'node');
    const args = 'args' in server ? (server.args ?? []) : [];
    assert.equal(args[0], join(root, 'plugins', 'weather-pack', 'server.js'), '相对脚本解析成包内绝对路径');

    store.setEnabled('weather-pack', false);
    assert.deepEqual(store.enabledServers(), []);
  });

  test('命令不在白名单：整包带 problem，且不贡献任何 server', () => {
    const store = makeStore(['node']);
    store.install(makePack({ servers: [{ name: 'weather', type: 'stdio', command: 'powershell', args: [] }] }));
    store.setEnabled('weather-pack', true);
    const [plugin] = store.list();
    assert.match(String(plugin?.problem), /白名单/);
    assert.deepEqual(store.enabledServers(), []);
  });

  test('命令指向包外：同样整包不挂', () => {
    const outside = join(source, 'outside.exe');
    writeFileSync(outside, 'stub', 'utf8');
    const store = makeStore(['node']);
    store.install(makePack({ servers: [{ name: 'weather', type: 'stdio', command: outside }] }));
    store.setEnabled('weather-pack', true);
    assert.match(String(store.list()[0]?.problem), /包目录之外/);
    assert.deepEqual(store.enabledServers(), []);
  });

  test('http 类型的 server 原样贡献（带插件前缀）', () => {
    const store = makeStore();
    store.install(makePack({ servers: [{ name: 'api', type: 'http', url: 'https://example.test/mcp' }] }));
    store.setEnabled('weather-pack', true);
    const [server] = store.enabledServers();
    assert.equal(server?.name, 'weather-pack-api');
    assert.equal(server?.type, 'http');
    assert.equal('url' in server ? server.url : '', 'https://example.test/mcp');
  });
});

describe('卸载 —— 移到回收目录（可恢复）', () => {
  test('卸载后目录不在 plugins/，但在 plugins-trash/ 里还能找到', () => {
    const store = makeStore();
    store.install(makePack());
    store.setEnabled('weather-pack', true);
    const keepFile = join(root, 'plugins', 'weather-pack', 'plugin.json');
    assert.equal(existsSync(keepFile), true);

    store.uninstall('weather-pack');
    assert.equal(existsSync(join(root, 'plugins', 'weather-pack')), false);
    const trashDir = join(root, 'plugins-trash');
    assert.equal(existsSync(trashDir), true);
    const [entry] = readdirSync(trashDir);
    assert.match(String(entry), /^weather-pack-/);
    assert.equal(existsSync(join(trashDir, String(entry), 'plugin.json')), true, '回收目录里内容完整');
  });

  test('卸载不存在的插件报错；id 不合法直接拒绝（挡路径穿越）', () => {
    const store = makeStore();
    assert.throws(() => store.uninstall('nope'), /没有这个插件/);
    assert.throws(() => store.uninstall('../escape'), /不合法/);
  });
});
