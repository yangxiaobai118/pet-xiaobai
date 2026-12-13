/**
 * 插件运行时（P5）的单元测试：**真的起子进程**，验握手、能力白名单、超时、崩溃与停止。
 *
 * 为什么用真子进程：这一层的价值全在「另一头是个独立进程」——进程边界、IPC 形状、
 * 崩溃只死它一个，假对象测不出来。夹具是写到临时目录的几行 JS（不污染仓库）。
 *
 * 跑法：node --experimental-strip-types --test src/host/plugin-host/runtime.test.ts
 */
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { createPluginRuntime } from './runtime.ts';
import { RUNTIME_API_VERSION } from './runtime-protocol.ts';

let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pet-plugin-runtime-'));
});

afterEach(async () => {
  // Windows 上子进程刚 kill 掉的几十毫秒里目录还删不掉（进程 cwd 在里面）：重试几次而不是判失败。
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
});

/** 写一个插件入口（内容自己给），返回文件名。 */
function entryOf(body: string, name = 'index.js'): string {
  writeFileSync(join(dir, name), body, 'utf8');
  return name;
}

/**
 * 一个正常的语音插件：握手自报一个音色；`voice.synthesize` 回 4 个字节；其它方法回错。
 */
function goodPlugin(apiVersion = RUNTIME_API_VERSION): string {
  return entryOf(`
process.on('message', (message) => {
  if (message.type === 'init') {
    process.send({
      type: 'ready',
      apiVersion: ${String(apiVersion)},
      provides: { voice: { name: '假语音', voices: [{ id: 'a', name: '音色 A' }], format: 'wav' } },
    });
    return;
  }
  if (message.type === 'call') {
    if (message.method === 'voice.synthesize') {
      process.send({ type: 'result', id: message.id, ok: true, value: { audioBase64: Buffer.from('RIFF').toString('base64') } });
      return;
    }
    process.send({ type: 'result', id: message.id, ok: false, error: '不支持的方法：' + message.method });
  }
});
`);
}

/** 造一个运行时（默认只声明语音能力）。 */
function runtimeOf(entry: string, overrides: Partial<Parameters<typeof createPluginRuntime>[0]> = {}) {
  return createPluginRuntime({
    pluginDir: dir,
    pluginId: 'demo',
    entry,
    capabilities: ['voice'],
    startTimeoutMs: 5_000,
    timeoutMs: 5_000,
    ...overrides,
  });
}

describe('握手', () => {
  test('起进程 → ready，并带回自报的音色', async () => {
    const runtime = runtimeOf(goodPlugin());
    await runtime.start();
    const status = runtime.status();
    assert.equal(status.state, 'ready', String(status.error));
    assert.equal(status.provides?.voice?.name, '假语音');
    assert.deepEqual(status.provides?.voice?.voices, [{ id: 'a', name: '音色 A' }]);
    runtime.dispose();
    assert.equal(runtime.status().state, 'stopped');
  });

  test('协议版本不匹配 → failed，且不注册任何能力', async () => {
    const runtime = runtimeOf(goodPlugin(RUNTIME_API_VERSION + 1));
    await runtime.start();
    assert.equal(runtime.status().state, 'failed');
    assert.match(String(runtime.status().error), /协议版本不匹配/);
    runtime.dispose();
  });

  test('入口不存在 → failed（构造时不抛）', async () => {
    const runtime = runtimeOf('missing.js');
    await runtime.start();
    assert.equal(runtime.status().state, 'failed');
    assert.match(String(runtime.status().error), /入口文件不存在/);
    runtime.dispose();
  });

  test('插件一起手就退出 → failed，原因里有退出码', async () => {
    const entry = entryOf('process.exit(3);\n');
    const runtime = runtimeOf(entry);
    await runtime.start();
    assert.equal(runtime.status().state, 'failed');
    assert.match(String(runtime.status().error), /插件进程退出 code=3/);
    runtime.dispose();
  });

  test('握手不给 provides.voice → ready 但元数据为空（由上层判「声明了却没提供」）', async () => {
    const entry = entryOf(`
process.on('message', (m) => { if (m.type === 'init') process.send({ type: 'ready', apiVersion: ${String(RUNTIME_API_VERSION)} }); });
`);
    const runtime = runtimeOf(entry);
    await runtime.start();
    assert.equal(runtime.status().state, 'ready');
    assert.equal(runtime.status().provides?.voice, undefined);
    runtime.dispose();
  });
});

describe('调用', () => {
  test('调声明过的方法 → 拿到返回值', async () => {
    const runtime = runtimeOf(goodPlugin());
    await runtime.start();
    const value = await runtime.call<{ audioBase64: string }>('voice.synthesize', {
      text: '你好',
      voice: 'a',
      rate: 0,
    });
    assert.equal(Buffer.from(value.audioBase64, 'base64').toString('utf8'), 'RIFF');
    runtime.dispose();
  });

  test('没声明的能力 / 协议里没有的方法：宿主侧就拒，不发出去', async () => {
    const runtime = runtimeOf(goodPlugin());
    await runtime.start();
    await assert.rejects(() => runtime.call('balance.fetch', {}), /没有在 plugin.json 里声明：balance/);
    await assert.rejects(() => runtime.call('shell.run', {}), /协议里没有这个方法/);
    runtime.dispose();
  });

  test('插件回错 → 调用 reject，带插件给的原因', async () => {
    const runtime = runtimeOf(goodPlugin());
    await runtime.start();
    // voice.describe 不在夹具的实现里：插件自己回 ok:false。
    await assert.rejects(() => runtime.call('voice.describe', {}), /不支持的方法：voice.describe/);
    runtime.dispose();
  });

  test('超时：插件不回 → 调用 reject，运行时不挂', async () => {
    const entry = entryOf(`
process.on('message', (m) => { if (m.type === 'init') process.send({ type: 'ready', apiVersion: ${String(RUNTIME_API_VERSION)}, provides: { voice: { name: 'x', voices: [{ id: 'a', name: 'A' }] } } }); });
`);
    const runtime = runtimeOf(entry, { timeoutMs: 150 });
    await runtime.start();
    await assert.rejects(() => runtime.call('voice.synthesize', {}), /插件调用超时/);
    assert.equal(runtime.status().state, 'ready');
    runtime.dispose();
  });

  test('调用中插件崩了 → 在途请求 reject', async () => {
    const entry = entryOf(`
process.on('message', (m) => {
  if (m.type === 'init') { process.send({ type: 'ready', apiVersion: ${String(RUNTIME_API_VERSION)}, provides: { voice: { name: 'x', voices: [{ id: 'a', name: 'A' }] } } }); return; }
  if (m.type === 'call') process.exit(9);
});
`);
    const runtime = runtimeOf(entry);
    await runtime.start();
    await assert.rejects(() => runtime.call('voice.synthesize', {}), /插件运行时已失败/);
    assert.equal(runtime.status().state, 'failed');
    runtime.dispose();
  });

  test('中止信号：abort 之后立刻 reject', async () => {
    const entry = entryOf(`
process.on('message', (m) => { if (m.type === 'init') process.send({ type: 'ready', apiVersion: ${String(RUNTIME_API_VERSION)}, provides: { voice: { name: 'x', voices: [{ id: 'a', name: 'A' }] } } }); });
`);
    const runtime = runtimeOf(entry, { timeoutMs: 5_000 });
    await runtime.start();
    const controller = new AbortController();
    const call = runtime.call('voice.synthesize', {}, controller.signal);
    controller.abort();
    await assert.rejects(() => call, /调用已取消/);
    runtime.dispose();
  });

  test('没起来就调用 → 直接 reject（不排队）', async () => {
    const runtime = runtimeOf(goodPlugin());
    await assert.rejects(() => runtime.call('voice.synthesize', {}), /插件运行时没在运行/);
  });

  test('stop 之后调用 reject，且可以再 start', async () => {
    const runtime = runtimeOf(goodPlugin());
    await runtime.start();
    runtime.stop();
    assert.equal(runtime.status().state, 'stopped');
    await assert.rejects(() => runtime.call('voice.synthesize', {}), /没在运行/);
    await runtime.start();
    assert.equal(runtime.status().state, 'ready');
    runtime.dispose();
  });
});
