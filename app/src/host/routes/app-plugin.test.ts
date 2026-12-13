/**
 * 应用级开关与插件的 HTTP 面契约测试（P3 自启 + P4 插件）。
 *
 * 用真的 store/autostart（注入临时目录与假平台命令），只伪造「路由依赖表」这一层——
 * 断言的是**协议**：方法错 405、坏输入 200 + bad-request、写操作走真 store。
 *
 * 跑法：node --experimental-strip-types --test src/host/routes/app-plugin.test.ts
 */
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { createAutostart } from '../autostart.ts';
import { createPluginSupervisor } from '../plugin-host/supervisor.ts';
import { createPluginStore } from '../plugin-host/store.ts';
import { handleAppRoutes } from './app.ts';
import { handlePluginRoutes } from './plugins.ts';
import type { PetRouteDeps, RouteInput } from './types.ts';

/** 取应答实体。 */
function objOf(result: unknown): Record<string, unknown> {
  return (result as { obj: Record<string, unknown> }).obj;
}

/** 一次路由调用。 */
async function call(deps: Record<string, unknown>, rest: string, method = 'GET', body?: string): Promise<unknown> {
  const handler = rest.startsWith('app/') ? handleAppRoutes : handlePluginRoutes;
  return handler(
    deps as unknown as PetRouteDeps,
    {
      url: new URL('http://127.0.0.1/pet-xiaobai/' + rest),
      rest,
      method,
      ...(body === undefined ? {} : { body }),
    } as RouteInput,
  );
}

let root = '';
let source = '';
let home = '';

/** 一份最小插件包。 */
function makePack(): string {
  const packDir = join(source, 'pack');
  mkdirSync(packDir, { recursive: true });
  writeFileSync(
    join(packDir, 'plugin.json'),
    JSON.stringify({
      id: 'demo-pack',
      name: '演示包',
      version: '1.0.0',
      description: '一个演示用的配置式工具包',
      servers: [{ name: 'demo', type: 'http', url: 'https://example.test/mcp' }],
    }),
    'utf8',
  );
  return packDir;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pet-route-plugins-'));
  source = mkdtempSync(join(tmpdir(), 'pet-route-plugins-src-'));
  home = mkdtempSync(join(tmpdir(), 'pet-route-plugins-home-'));
});

afterEach(() => {
  for (const dir of [root, source, home]) rmSync(dir, { recursive: true, force: true });
});

/** 造一份最小 deps：自启（Linux 临时 home）+ 插件存储 + 假 mcp.reload。 */
function deps(reloads: { count: number }) {
  const plugins = createPluginStore({ root, allowedRunners: () => ['node'] });
  const autostart = createAutostart({
    platform: 'linux',
    home,
    execPath: '/usr/bin/node',
    entry: '/opt/pet/lib/standalone.js',
  });
  // 运行时编排：用真 supervisor + 空注册表（这些用例的插件都没有 runtime 段，refresh 不会起子进程）。
  const noop = (): (() => void) => () => undefined;
  const pluginRuntime = createPluginSupervisor({
    store: plugins,
    registrar: {
      registerVoiceProvider: noop,
      registerChatMemoryProvider: noop,
      registerBalanceProvider: noop,
    },
  });
  return {
    deps: { autostart, plugins, pluginRuntime, mcp: { reload: async () => void (reloads.count += 1) } },
    plugins,
  };
}

describe('GET|POST /app/autostart', () => {
  test('GET 读状态（默认关闭）；POST 打开后 GET 变成已开启；再关掉', async () => {
    const { deps: d } = deps({ count: 0 });
    const before = objOf(await call(d, 'app/autostart'));
    assert.equal(before.enabled, false);
    assert.equal(before.supported, true);
    assert.match(String(before.command), /standalone\.js/);

    const on = objOf(await call(d, 'app/autostart', 'POST', JSON.stringify({ enabled: true })));
    assert.equal(on.enabled, true);
    assert.equal(existsSync(join(home, '.config', 'autostart', 'pet-xiaobai.desktop')), true);

    const off = objOf(await call(d, 'app/autostart', 'POST', JSON.stringify({ enabled: false })));
    assert.equal(off.enabled, false);
    assert.equal(existsSync(join(home, '.config', 'autostart', 'pet-xiaobai.desktop')), false);
  });

  test('坏 body / 缺 enabled / 方法错各有明确结论', async () => {
    const { deps: d } = deps({ count: 0 });
    assert.equal(objOf(await call(d, 'app/autostart', 'POST', '{')).reason, 'bad-request');
    assert.equal(
      objOf(await call(d, 'app/autostart', 'POST', JSON.stringify({ enabled: 'yes' }))).reason,
      'bad-request',
    );
    assert.equal(((await call(d, 'app/autostart', 'DELETE')) as { status: number }).status, 405);
  });
});

describe('/plugins —— 清单、安装、启停、卸载', () => {
  test('GET 空清单；安装后默认禁用；启用与禁用都会触发一次 MCP 重挂', async () => {
    const reloads = { count: 0 };
    const { deps: d } = deps(reloads);
    const empty = objOf(await call(d, 'plugins'));
    assert.deepEqual(empty.plugins, []);
    assert.match(String(empty.dir), /plugins$/, '插件目录回给界面');

    const installed = objOf(await call(d, 'plugins/install', 'POST', JSON.stringify({ sourceDir: makePack() })));
    assert.equal(installed.ok, true);
    assert.equal((installed.plugin as Record<string, unknown>).enabled, false);
    assert.equal(reloads.count, 1, '装完也重挂一次（虽然是禁用状态）');

    const enabled = objOf(await call(d, 'plugins/demo-pack/enable', 'POST'));
    assert.equal((enabled.plugin as Record<string, unknown>).enabled, true);
    assert.equal(reloads.count, 2);

    const disabled = objOf(await call(d, 'plugins/demo-pack/disable', 'POST'));
    assert.equal((disabled.plugin as Record<string, unknown>).enabled, false);
    assert.equal(reloads.count, 3);
  });

  test('卸载把它移出清单；不存在的插件回业务失败', async () => {
    const { deps: d } = deps({ count: 0 });
    await call(d, 'plugins/install', 'POST', JSON.stringify({ sourceDir: makePack() }));
    const removed = objOf(await call(d, 'plugins/demo-pack/uninstall', 'POST'));
    assert.equal(removed.ok, true);
    assert.deepEqual(objOf(await call(d, 'plugins')).plugins, []);

    const missing = objOf(await call(d, 'plugins/nope/enable', 'POST'));
    assert.equal(missing.ok, false);
    assert.match(String(missing.message), /没有这个插件/);
  });

  test('坏输入：缺 sourceDir / 坏 id / 未知动作 / 方法错', async () => {
    const { deps: d } = deps({ count: 0 });
    assert.equal(objOf(await call(d, 'plugins/install', 'POST', JSON.stringify({}))).reason, 'bad-request');
    assert.equal(objOf(await call(d, 'plugins/../escape/enable', 'POST')).reason, 'bad-request');
    assert.equal(objOf(await call(d, 'plugins/demo/bogus', 'POST')).reason, 'bad-request');
    assert.equal(((await call(d, 'plugins', 'POST')) as { status: number }).status, 405);
  });
});
