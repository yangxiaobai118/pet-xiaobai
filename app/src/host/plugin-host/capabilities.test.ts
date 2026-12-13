/**
 * 能力代理与编排（P5）的单元测试：注册形状、能力缺失的判定、启停与重启。
 *
 * 用真的运行时（真子进程夹具）+ **假的注册表**：注册表本身已有自己的测试，
 * 这里要钉的是「插件声明的能力 → 宿主注册表里出现什么、消失得干不干净」。
 *
 * 跑法：node --experimental-strip-types --test src/host/plugin-host/capabilities.test.ts
 */
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import type { BalanceProvider } from '../balance/types.ts';
import type { ChatMemoryProvider } from '../chat-memory-provider.ts';
import type { VoiceProvider } from '../voice/types.ts';
import { registerPluginCapabilities } from './capabilities.ts';
import { createPluginRuntime } from './runtime.ts';
import { RUNTIME_API_VERSION } from './runtime-protocol.ts';
import { createPluginSupervisor } from './supervisor.ts';
import type { InstalledPlugin } from './store.ts';

let root = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pet-plugin-caps-'));
});

afterEach(async () => {
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      rmSync(root, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
});

/** 一个「三种能力都有」的插件夹具。 */
const FULL_PLUGIN = `
process.on('message', (message) => {
  if (message.type === 'init') {
    process.send({
      type: 'ready',
      apiVersion: ${String(RUNTIME_API_VERSION)},
      provides: {
        voice: { name: '插件语音', voices: [{ id: 'v1', name: '音色一' }], format: 'wav' },
        memory: { name: '插件记忆' },
        balance: { name: '插件余额' },
      },
    });
    return;
  }
  if (message.type === 'call') {
    if (message.method === 'voice.synthesize') {
      process.send({ type: 'result', id: message.id, ok: true, value: { audioBase64: Buffer.from('RIFF').toString('base64') } });
      return;
    }
    if (message.method === 'memory.recall') {
      process.send({ type: 'result', id: message.id, ok: true, value: { system: 's', history: [], userText: 'u' } });
      return;
    }
    if (message.method === 'balance.fetch') {
      process.send({ type: 'result', id: message.id, ok: true, value: { display: { kind: 'money', amount: 1, currency: 'CNY' } } });
      return;
    }
    process.send({ type: 'result', id: message.id, ok: false, error: '不支持：' + message.method });
  }
});
`;

/** 在临时根下造一个插件包目录，返回包目录。 */
function packOf(id: string, entryBody: string): string {
  const dir = join(root, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.js'), entryBody, 'utf8');
  writeFileSync(
    join(dir, 'plugin.json'),
    JSON.stringify({
      id,
      name: '演示能力插件',
      version: '1.0.0',
      description: '只占能力、不占工具',
      runtime: { entry: 'index.js', capabilities: ['voice', 'memory', 'balance'], timeoutMs: 5_000 },
      servers: [],
    }),
    'utf8',
  );
  return dir;
}

/** 记录注册内容的假注册表。 */
function fakeRegistrar() {
  const voices = new Map<string, VoiceProvider>();
  const memories = new Map<string, ChatMemoryProvider>();
  const balances = new Map<string, BalanceProvider>();
  return {
    voices,
    memories,
    balances,
    registrar: {
      registerVoiceProvider: (def: VoiceProvider) => {
        if (voices.has(def.id)) throw new TypeError('duplicate voice ' + def.id);
        voices.set(def.id, def);
        return () => voices.delete(def.id);
      },
      registerChatMemoryProvider: (def: ChatMemoryProvider) => {
        if (memories.has(def.id)) throw new TypeError('duplicate memory ' + def.id);
        memories.set(def.id, def);
        return () => memories.delete(def.id);
      },
      registerBalanceProvider: (def: BalanceProvider) => {
        if (balances.has(def.id)) throw new TypeError('duplicate balance ' + def.id);
        balances.set(def.id, def);
        return () => balances.delete(def.id);
      },
    },
  };
}

describe('能力代理', () => {
  test('三种能力都注册进注册表，且调用真的走到子进程', async () => {
    const dir = packOf('demo', FULL_PLUGIN);
    const runtime = createPluginRuntime({
      pluginDir: dir,
      pluginId: 'demo',
      entry: 'index.js',
      capabilities: ['voice', 'memory', 'balance'],
    });
    await runtime.start();
    const fake = fakeRegistrar();
    const binding = registerPluginCapabilities({
      runtime,
      pluginId: 'demo',
      capabilities: ['voice', 'memory', 'balance'],
      registrar: fake.registrar,
    });
    assert.deepEqual([...binding.registered].sort(), ['balance', 'memory', 'voice']);
    assert.deepEqual(binding.missing, []);

    const voice = fake.voices.get('demo');
    assert.equal(voice?.name, '插件语音');
    assert.equal(voice?.format, 'wav');
    assert.deepEqual(voice?.voices, [{ id: 'v1', name: '音色一' }]);
    const audio = await voice?.synthesize({ text: '你好', voice: 'v1', rate: 0 });
    assert.equal(Buffer.from(audio as Uint8Array).toString('utf8'), 'RIFF');

    const memory = fake.memories.get('demo');
    assert.equal(memory?.name, '插件记忆');
    assert.ok(memory?.recall !== undefined);
    const recalled = await memory.recall({ request: {} } as never, new AbortController().signal);
    assert.equal((recalled as { userText?: string } | undefined)?.userText, 'u');

    const balance = fake.balances.get('demo');
    const fetched = await balance?.fetch({ provider: 'demo', key: 'k' });
    assert.equal((fetched as { display?: { amount?: number } } | undefined)?.display?.amount, 1);

    binding.dispose();
    assert.equal(fake.voices.size, 0);
    assert.equal(fake.memories.size, 0);
    assert.equal(fake.balances.size, 0);
    runtime.dispose();
  });

  test('声明了但握手没提供的能力：不注册，记进 missing', async () => {
    const dir = packOf(
      'half',
      `
process.on('message', (m) => { if (m.type === 'init') process.send({ type: 'ready', apiVersion: ${String(RUNTIME_API_VERSION)}, provides: { voice: { name: 'v', voices: [{ id: 'a', name: 'A' }] } } }); });
`,
    );
    const runtime = createPluginRuntime({
      pluginDir: dir,
      pluginId: 'half',
      entry: 'index.js',
      capabilities: ['voice', 'memory'],
    });
    await runtime.start();
    const fake = fakeRegistrar();
    const binding = registerPluginCapabilities({
      runtime,
      pluginId: 'half',
      capabilities: ['voice', 'memory'],
      registrar: fake.registrar,
    });
    assert.deepEqual(binding.registered, ['voice']);
    assert.deepEqual(binding.missing, ['memory']);
    assert.equal(fake.memories.size, 0);
    binding.dispose();
    runtime.dispose();
  });

  test('空音频按失败处理（不让 0 字节进缓存）', async () => {
    const dir = packOf(
      'silent',
      `
process.on('message', (m) => {
  if (m.type === 'init') { process.send({ type: 'ready', apiVersion: ${String(RUNTIME_API_VERSION)}, provides: { voice: { name: 'v', voices: [{ id: 'a', name: 'A' }] } } }); return; }
  if (m.type === 'call') process.send({ type: 'result', id: m.id, ok: true, value: { audioBase64: '' } });
});
`,
    );
    const runtime = createPluginRuntime({
      pluginDir: dir,
      pluginId: 'silent',
      entry: 'index.js',
      capabilities: ['voice'],
    });
    try {
      await runtime.start();
      const fake = fakeRegistrar();
      const binding = registerPluginCapabilities({
        runtime,
        pluginId: 'silent',
        capabilities: ['voice'],
        registrar: fake.registrar,
      });
      try {
        await assert.rejects(
          () => fake.voices.get('silent')?.synthesize({ text: 'x', voice: 'a', rate: 0 }) as Promise<Uint8Array>,
          /空音频/,
        );
      } finally {
        binding.dispose();
      }
    } finally {
      runtime.dispose();
    }
  });
});

describe('编排：启停与重启', () => {
  /** 假插件存储：只回 list()。 */
  function storeOf(plugins: InstalledPlugin[]): { list(): InstalledPlugin[] } {
    return { list: () => plugins };
  }

  /** 一份“已安装且启用”的插件描述。 */
  function installedOf(id: string, dir: string): InstalledPlugin {
    return {
      id,
      name: '演示能力插件',
      version: '1.0.0',
      description: '只占能力',
      enabled: true,
      dir,
      servers: [],
      tools: [],
      runtime: { entry: 'index.js', capabilities: ['voice', 'memory', 'balance'], timeoutMs: 5_000 },
    };
  }

  test('启用 → 起子进程并注册；禁用（list 不再启用）→ 停掉并注销', async () => {
    const dir = packOf('demo', FULL_PLUGIN);
    const fake = fakeRegistrar();
    let enabled = true;
    const supervisor = createPluginSupervisor({
      store: {
        list: () => [{ ...installedOf('demo', dir), enabled }],
      },
      registrar: fake.registrar,
    });
    await supervisor.refresh();
    assert.equal(fake.voices.size, 1);
    assert.deepEqual([...supervisor.describe().demo.registered].sort(), ['balance', 'memory', 'voice']);

    enabled = false;
    await supervisor.refresh();
    assert.equal(fake.voices.size, 0, '禁用后能力要注销');
    assert.equal(supervisor.describe().demo.registered.length, 0);
    supervisor.dispose();
  });

  test('重启：换一份新入口后 restart 生效', async () => {
    const dir = packOf('demo', FULL_PLUGIN);
    const fake = fakeRegistrar();
    const supervisor = createPluginSupervisor({
      store: storeOf([installedOf('demo', dir)]),
      registrar: fake.registrar,
    });
    await supervisor.refresh();
    assert.equal(fake.voices.size, 1);

    writeFileSync(join(dir, 'index.js'), FULL_PLUGIN.replace('插件语音', '插件语音 v2'), 'utf8');
    await supervisor.restart('demo');
    assert.equal(fake.voices.get('demo')?.name, '插件语音 v2');
    supervisor.dispose();
    assert.equal(fake.voices.size, 0);
  });

  test('入口缺失 / 启动失败：不进注册表，describe 给出原因', async () => {
    const dir = join(root, 'broken');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'plugin.json'), '{}', 'utf8');
    const fake = fakeRegistrar();
    const supervisor = createPluginSupervisor({
      store: storeOf([installedOf('broken', dir)]),
      registrar: fake.registrar,
    });
    await supervisor.refresh();
    assert.equal(fake.voices.size, 0);
    const view = supervisor.describe().broken;
    assert.equal(view.registered.length, 0);
    supervisor.dispose();
  });

  test('没有任何 runtime 段的插件：state 是 none，不受影响', async () => {
    const plugin: InstalledPlugin = {
      id: 'plain',
      name: '纯工具包',
      version: '1.0.0',
      description: '用 MCP',
      enabled: true,
      dir: join(root, 'plain'),
      servers: [{ name: 'x', type: 'http', target: 'https://example.test' }],
      tools: [],
    };
    const supervisor = createPluginSupervisor({ store: storeOf([plugin]), registrar: fakeRegistrar().registrar });
    await supervisor.refresh();
    assert.equal(supervisor.describe().plain.state, 'none');
    supervisor.dispose();
  });
});
