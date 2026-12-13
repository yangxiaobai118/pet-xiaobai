#!/usr/bin/env node
/**
 * 代码插件（P5）的端到端自测：**不需要 Electron，也不需要真实语音服务**。
 *
 * 干的事：起独立模式（临时数据根）→ 往临时目录里写一个「假语音插件」（`plugin.json` 声明 runtime
 * + `index.js` 在子进程里回一段固定 WAV）→ 走 HTTP 装进来 → 启用 → 断言它的音色出现在
 * `GET /voice/voices` 里，并且 `POST /voice/speak` 真的拿到**子进程**给的那段字节 →
 * 禁用后音色消失 → 卸载后目录进回收站。
 *
 * 它验的是 P5 这条链：清单 → 子进程握手 → 能力注册进宿主注册表 → HTTP 面消费 → 禁用即注销。
 *
 * 用法（先构建：`pnpm run bundle`，然后）：
 *   node scripts/dev/plugin-runtime-e2e.mjs
 *
 * 全程只碰临时目录（`APPDATA` / `DSH_HOME` 都指向它），不读也不写用户真正的那份数据。
 *
 * 退出码：0 = 全部断言通过；1 = 有断言失败（打印失败项与数据根）。
 * 必须始终：子进程收尾在 finally 里（失败也不能留下孤儿进程）。
 * @module pet-xiaobai/scripts/dev/plugin-runtime-e2e
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
/** 断言失败项。 */
const failures = [];
/** 中断型失败（超时、进程没起来）。 */
let thrown = null;

/** 打一条断言结果。 */
function check(ok, label, extra) {
  console.log(`${ok ? '  ✓' : '  ✗'} ${label}${extra === undefined ? '' : `（${String(extra)}）`}`);
  if (!ok) failures.push(label);
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** 等到 ok() 为真；超时抛错。 */
async function until(label, ok, timeoutMs = 20_000) {
  const startedAt = Date.now();
  while (!ok()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error(`等待超时：${label}`);
    await sleep(50);
  }
}

/** 带令牌请求（JSON），返回 { status, body }。 */
async function call(base, token, path, init = {}) {
  const response = await fetch(base + path, {
    ...init,
    headers: {
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      'x-pet-xiaobai-token': token,
      ...(init.headers ?? {}),
    },
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  const text = buffer.toString('utf8');
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: response.status, body, buffer, contentType: response.headers.get('content-type') };
}

/** 一段固定的 WAV（44 字节头 + 静音）：插件合成回它，宿主原样落盘后我们再读回来比。 */
function fixedWav() {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(8000, 24);
  header.writeUInt32LE(8000, 28);
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(0, 40);
  return header;
}

/** 在临时目录里写一个假语音插件包，返回包目录。 */
function writeFixturePack(root) {
  const packDir = join(root, 'demo-voice-pack');
  mkdirSync(packDir, { recursive: true });
  writeFileSync(
    join(packDir, 'plugin.json'),
    JSON.stringify(
      {
        id: 'demo-voice',
        name: '演示语音插件',
        version: '1.0.0',
        description: '在子进程里跑，只占语音能力（e2e 用）',
        runtime: { entry: 'index.js', capabilities: ['voice'], timeoutMs: 5_000 },
        servers: [],
      },
      null,
      2,
    ),
    'utf8',
  );
  const wavBase64 = fixedWav().toString('base64');
  writeFileSync(
    join(packDir, 'index.js'),
    `// 假语音插件：握手自报一个音色，合成时回一段固定 WAV（base64 过 IPC）。
process.on('message', (message) => {
  if (message.type === 'init') {
    process.send({
      type: 'ready',
      apiVersion: 1,
      provides: { voice: { name: '演示语音', voices: [{ id: 'v1', name: '音色一', tag: 'e2e' }], format: 'wav' } },
    });
    return;
  }
  if (message.type === 'call' && message.method === 'voice.synthesize') {
    process.send({ type: 'result', id: message.id, ok: true, value: { audioBase64: '${wavBase64}' } });
  }
});
`,
    'utf8',
  );
  return packDir;
}

/** 起独立模式子进程（临时数据根）。 */
function startStandalone(appData, home, port) {
  const child = spawn(process.execPath, [join(PACKAGE_ROOT, 'lib', 'standalone.js'), '--port', String(port)], {
    cwd: PACKAGE_ROOT,
    env: { ...process.env, APPDATA: appData, DSH_HOME: home, DSH_PET_LOG_DEBUG: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = [];
  child.stdout.on('data', (chunk) => log.push(String(chunk)));
  child.stderr.on('data', (chunk) => log.push(String(chunk)));
  return { child, log };
}

/** 跑完整条自测。 */
async function main() {
  if (!existsSync(join(PACKAGE_ROOT, 'lib', 'standalone.js'))) {
    console.error('缺少 lib/standalone.js：先跑 `pnpm run bundle`。');
    process.exitCode = 1;
    return;
  }
  const tempRoot = mkdtempSync(join(tmpdir(), 'plugin-runtime-e2e-'));
  const appData = join(tempRoot, 'appdata');
  const home = join(tempRoot, 'home');
  const dataDir = join(appData, 'independent-ai-pet');
  mkdirSync(dataDir, { recursive: true });
  // 只显示在网页端：自测要的是 HTTP，不必弹桌面小窗。
  writeFileSync(join(dataDir, 'main-config.jsonc'), JSON.stringify({ pets: [{ id: 'main', display: 'web' }] }), 'utf8');
  const packDir = writeFixturePack(tempRoot);
  const port = 3600 + Math.floor(Math.random() * 300);
  const { child, log } = startStandalone(appData, home, port);
  const base = `http://127.0.0.1:${String(port)}`;
  const runtimeFile = join(dataDir, 'standalone-runtime.json');
  try {
    console.log(`数据根：${dataDir}\n插件包：${packDir}\n独立模式端口：${String(port)}`);
    await until('独立模式写出运行状态', () => existsSync(runtimeFile), 40_000);
    const runtime = JSON.parse(readFileSync(runtimeFile, 'utf8'));
    const baseUrl = `http://127.0.0.1:${String(runtime.port)}`;
    const token = runtime.token;
    let healthy = false;
    for (let i = 0; i < 400 && !healthy; i += 1) {
      try {
        healthy = (await fetch(baseUrl + '/health')).ok;
      } catch {
        healthy = false;
      }
      if (!healthy) await sleep(100);
    }
    check(healthy, '独立模式起来并回答了 /health');

    const before = await call(baseUrl, token, '/pet-xiaobai/voice/voices');
    const voicesOf = (body) =>
      (Array.isArray(body?.providers) ? body.providers : []).flatMap((group) =>
        (group.voices ?? []).map((one) => one.id),
      );
    check(!voicesOf(before.body).includes('demo-voice/v1'), '装之前没有这个音色');

    const installed = await call(baseUrl, token, '/pet-xiaobai/plugins/install', {
      method: 'POST',
      body: JSON.stringify({ sourceDir: packDir }),
    });
    check(installed.body?.ok === true, '插件包装进来了', JSON.stringify(installed.body));
    check(installed.body?.plugin?.runtime?.entry === 'index.js', '清单带 runtime 段（代码插件）');
    check(installed.body?.plugin?.enabled === false, '装进来先禁用（不自动起子进程）');
    const disabledRuntime = (await call(baseUrl, token, '/pet-xiaobai/plugins')).body?.plugins?.find?.(
      (one) => one.id === 'demo-voice',
    );
    check(disabledRuntime?.runtime?.state === 'stopped', '禁用状态下运行时没起来', disabledRuntime?.runtime?.state);

    const enabled = await call(baseUrl, token, '/pet-xiaobai/plugins/demo-voice/enable', { method: 'POST' });
    check(enabled.body?.ok === true, '启用成功');
    const plugins = await call(baseUrl, token, '/pet-xiaobai/plugins');
    const row = (plugins.body?.plugins ?? []).find((one) => one.id === 'demo-voice');
    check(row?.runtime?.state === 'ready', '子进程握手完成', JSON.stringify(row?.runtime));
    check(
      Array.isArray(row?.runtime?.registered) && row.runtime.registered.includes('voice'),
      '语音能力注册进注册表',
      JSON.stringify(row?.runtime?.registered),
    );

    const after = await call(baseUrl, token, '/pet-xiaobai/voice/voices');
    check(voicesOf(after.body).includes('demo-voice/v1'), '音色出现在 GET /voice/voices 里');

    const spoken = await call(baseUrl, token, '/pet-xiaobai/voice/speak', {
      method: 'POST',
      body: JSON.stringify({ text: '你好', voice: 'demo-voice/v1' }),
    });
    check(
      spoken.status === 200,
      'POST /voice/speak 合成成功',
      `status=${String(spoken.status)} ${JSON.stringify(spoken.body)}`,
    );
    check(
      spoken.buffer.length === fixedWav().length && spoken.buffer.equals(fixedWav()),
      '拿到的就是子进程给的那段 WAV',
      `bytes=${String(spoken.buffer.length)} type=${String(spoken.contentType)}`,
    );

    const disabled = await call(baseUrl, token, '/pet-xiaobai/plugins/demo-voice/disable', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    check(disabled.body?.ok === true, '禁用成功');
    const gone = await call(baseUrl, token, '/pet-xiaobai/voice/voices');
    check(!voicesOf(gone.body).includes('demo-voice/v1'), '禁用后音色从注册表消失（子进程已停）');

    // 再启用后重启：restart 应该回到 ready（崩溃/改代码后的人工手段）。
    await call(baseUrl, token, '/pet-xiaobai/plugins/demo-voice/enable', { method: 'POST' });
    const restarted = await call(baseUrl, token, '/pet-xiaobai/plugins/demo-voice/restart', { method: 'POST' });
    check(restarted.body?.ok === true, '重启动作被接受');
    check(restarted.body?.runtime?.state === 'ready', '重启后运行时回到 ready', restarted.body?.runtime?.state);

    const uninstalled = await call(baseUrl, token, '/pet-xiaobai/plugins/demo-voice/uninstall', { method: 'POST' });
    check(uninstalled.body?.ok === true, '卸载成功', JSON.stringify(uninstalled.body));
    check(
      existsSync(join(dataDir, 'plugins-trash')) &&
        readdirSync(join(dataDir, 'plugins-trash')).some(
          (name) => name.startsWith('demo-voice') && existsSync(join(dataDir, 'plugins-trash', name, 'plugin.json')),
        ),
      '卸载进回收目录（可恢复）',
    );
    const afterUninstall = await call(baseUrl, token, '/pet-xiaobai/voice/voices');
    check(!voicesOf(afterUninstall.body).includes('demo-voice/v1'), '卸载后音色也不在注册表里');
    thrown = null;
  } catch (error) {
    thrown = error;
  } finally {
    child.kill();
    const tail = log.join('').split('\n').slice(-25).join('\n');
    const broken = thrown !== null || failures.length > 0;
    if (broken) {
      console.error(`\n失败。数据根：${dataDir}`);
      if (thrown !== null)
        console.error('自测中途失败：' + (thrown instanceof Error ? thrown.message : String(thrown)));
      if (failures.length > 0) console.error(`断言失败 ${String(failures.length)} 项：\n- ` + failures.join('\n- '));
      if (tail.trim() !== '') console.error('—— 独立模式日志（末 25 行）——\n' + tail);
    } else {
      console.log(`\n全部通过 ✓ 数据根（临时目录，可删）：${dataDir}`);
    }
  }
  if (thrown !== null || failures.length > 0) process.exitCode = 1;
}

await main();
