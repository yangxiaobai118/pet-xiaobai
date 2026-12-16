#!/usr/bin/env node
/**
 * 设置页离屏截图（开发工具）：起一个临时独立模式实例，用 Electron 离屏窗口把设置页整页拍成 PNG。
 *
 * 为什么要它：改设置页视觉时本机没有浏览器自动化，肉眼验收需要用户开页面截图；这一步能自己拍，
 * 改前改后各一张，对比与回归都由图说话。全程只用临时数据根（`APPDATA`/`DSH_HOME` 指向临时目录），
 * 不读也不写用户真实配置；Electron 从 `~/.dsh/electron` 复用（`pnpm run ensure:electron` 会准备好）。
 *
 * 用法（在 `app/` 下，先 `pnpm run bundle`）：
 *   node scripts/dev/settings-shot.mjs                          # 仪表盘分区，1680 宽
 *   node scripts/dev/settings-shot.mjs --tab config --out shot-config.png
 *   node scripts/dev/settings-shot.mjs --tab integrations --width 1440
 *   node scripts/dev/settings-shot.mjs --tab dash --seed        # 预置两条气泡，首页的计数才有内容
 *   node scripts/dev/settings-shot.mjs --tab pets --seed-pack   # 预置一套文件宠物并导出一个宠物包
 *   node scripts/dev/settings-shot.mjs --tab pets --seed-pack --entry weather-pack  # 切到那只的条目页
 *   node scripts/dev/settings-shot.mjs --tab pets --seed-pack --entry weather-pack --click 导入  # 连点一次再拍
 *   node scripts/dev/settings-shot.mjs --tab plugins --seed-plugin  # 装一个代码插件并启用（看运行时状态）
 *   node scripts/dev/settings-shot.mjs --tab mcp --seed-mcp  # 预置 mcp.json 两台服务（看服务清单表单）
 *   node scripts/dev/settings-shot.mjs --tab assistant --seed-assistant  # 预置通道密钥文件（看通道配置表单）
 *   node scripts/dev/settings-shot.mjs --tab assistant --seed-assistant --click 删除 --click2 确认删除
 *       # 两步点击：先点行内「删除」，再点确认框的「确认删除」（验证删除真的写回去了）
 *   node scripts/dev/settings-shot.mjs --tab dash --appearance macos --out shots/theme-macos.png
 *       # 预置 main.appearance 后截图；可选 classic / macos / glass / ios
 *
 * 退出码：0 = 拍到图；非 0 = 起不来/拍失败（错误会打印独立模式的日志尾巴）。
 * @module pet-xiaobai/scripts/dev/settings-shot
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
/** 外观主题的合法取值：与 src/shared/appearance.ts 的 APPEARANCES 同步（脚本是纯 JS，不 import TS）。 */
const APPEARANCES = new Set(['classic', 'macos', 'glass', 'ios']);

/** 解析命令行参数。 */
function parseArgs(argv) {
  const options = {
    tab: 'dash',
    out: join(PACKAGE_ROOT, 'shots', 'settings.png'),
    width: 1680,
    appearance: 'classic',
    scheme: 'light',
    seed: false,
    seedPack: false,
    seedPlugin: false,
    seedMcp: false,
    seedAssistant: false,
    entry: '',
    click: '',
    click2: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--tab' && value !== undefined) {
      options.tab = value;
      i += 1;
    } else if (key === '--out' && value !== undefined) {
      options.out = resolve(value);
      i += 1;
    } else if (key === '--appearance' && value !== undefined) {
      if (!APPEARANCES.has(value)) {
        throw new Error(`--appearance 只支持 ${[...APPEARANCES].join(' / ')}，收到：${value}`);
      }
      options.appearance = value;
      i += 1;
    } else if (key === '--scheme' && value !== undefined) {
      if (!['light', 'dark', 'system'].includes(value)) {
        throw new Error(`--scheme 只支持 light / dark / system，收到：${value}`);
      }
      options.scheme = value;
      i += 1;
    } else if (key === '--seed') {
      options.seed = true;
    } else if (key === '--seed-pack') {
      options.seedPack = true;
    } else if (key === '--seed-plugin') {
      options.seedPlugin = true;
    } else if (key === '--seed-mcp') {
      options.seedMcp = true;
    } else if (key === '--seed-assistant') {
      options.seedAssistant = true;
    } else if (key === '--entry' && value !== undefined) {
      options.entry = value;
      i += 1;
    } else if (key === '--click' && value !== undefined) {
      options.click = value;
      i += 1;
    } else if (key === '--click2' && value !== undefined) {
      options.click2 = value;
      i += 1;
    } else if (key === '--width' && value !== undefined) {
      options.width = Number(value);
      i += 1;
    } else {
      throw new Error(`未知参数：${key}`);
    }
  }
  return options;
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** 等一个条件成立。 */
async function until(label, ok, timeoutMs = 40_000) {
  const startedAt = Date.now();
  while (!ok()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error(`等待超时：${label}`);
    await sleep(100);
  }
}

/** Electron 可执行文件的位置（与 scripts/ensure-electron.mjs 同一套口径）。 */
function electronPath() {
  const home = process.env.DSH_HOME || join(process.env.USERPROFILE || process.env.HOME || '', '.dsh');
  const root = join(home, 'electron');
  if (process.platform === 'win32') return join(root, 'electron.exe');
  if (process.platform === 'darwin') return join(root, 'Electron.app', 'Contents', 'MacOS', 'Electron');
  return join(root, 'electron');
}

/**
 * 跑一次 Electron，等它退出。
 *
 * `ELECTRON_RUN_AS_NODE` 会从 DSH 继承下来（见 HANDOFF 6.3）：带着它启动时 Electron 不注册内置
 * `electron` 模块，主进程 `require('electron')` 直接 MODULE_NOT_FOUND——所以这里必须删掉它。
 */
function shoot(exe, args, extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  delete env['ELECTRON_RUN_AS_NODE'];
  return new Promise((done, fail) => {
    const child = spawn(exe, args, { cwd: PACKAGE_ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (chunk) => (output += String(chunk)));
    child.stderr.on('data', (chunk) => (output += String(chunk)));
    child.once('error', fail);
    child.once('exit', (code) => {
      if (code === 0) done(output.trim());
      else fail(new Error(`Electron 退出码 ${String(code)}\n${output.trim()}`));
    });
  });
}

const options = parseArgs(process.argv.slice(2));
const exe = electronPath();
if (!existsSync(exe)) {
  console.error(`找不到 Electron：${exe}\n先跑 \`pnpm run ensure:electron\`。`);
  process.exit(1);
}
if (!existsSync(join(PACKAGE_ROOT, 'lib', 'standalone.js'))) {
  console.error('缺少 lib/standalone.js：先跑 `pnpm run bundle`。');
  process.exit(1);
}

const tempRoot = mkdtempSync(join(tmpdir(), 'settings-shot-'));
const appData = join(tempRoot, 'appdata');
const home = join(tempRoot, 'home');
const dataDir = join(appData, 'independent-ai-pet');
mkdirSync(dataDir, { recursive: true });
// 只显示在网页端：截图不需要（也不该）弹桌面小窗、拉桌面 Helper。
// 外观写进同一份 main 配置，设置页启动读 /config 后会把它落到 <html data-appearance>。
writeFileSync(
  join(dataDir, 'main-config.jsonc'),
  JSON.stringify({ appearance: options.appearance, scheme: options.scheme, pets: [{ id: 'main', display: 'web' }] }),
  'utf8',
);

if (options.seedMcp) {
  // 「服务清单」表单要能拍到「文件里已有」的样子：预置一台 stdio + 一台 http。
  // env / headers 里放的是假值，用来验证面板只显示键名、不回显值。
  writeFileSync(
    join(dataDir, 'mcp.json'),
    JSON.stringify(
      {
        servers: [
          {
            name: 'filesystem',
            type: 'stdio',
            command: 'npx',
            args: ['-y', '@modelcontextprotocol/server-filesystem', 'D:/work'],
            env: { DEMO_TOKEN: 'not-a-real-secret' },
          },
          {
            name: 'remote',
            type: 'http',
            url: 'https://example.test/mcp',
            headers: { authorization: 'Bearer not-a-real-secret' },
          },
        ],
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );
}

if (options.seedAssistant) {
  // 「通道配置」卡要能拍到「文件里已有」的样子：预置一条飞书（启用）+ 一条通用 webhook（停用）。
  // 密钥是假值，用来验证面板只显示「已保存（留空保持）」、不回显值。
  writeFileSync(
    join(dataDir, 'assistant-channels.json'),
    JSON.stringify(
      {
        channels: [
          {
            id: 'feishu',
            type: 'feishu',
            enabled: true,
            verificationToken: 'not-a-real-token',
            botWebhook: 'https://open.feishu.cn/open-apis/bot/v2/hook/not-a-real-hook',
            allowedSenders: ['ou_demo'],
            allowedChats: ['oc_demo'],
          },
          {
            id: 'webhook',
            type: 'webhook',
            enabled: false,
            inboundSecret: 'not-a-real-secret',
            outboundUrl: 'https://example.test/assistant',
            allowedSenders: ['alice'],
          },
        ],
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );
}

const port = 3400 + Math.floor(Math.random() * 500);
const standalone = spawn(process.execPath, [join(PACKAGE_ROOT, 'lib', 'standalone.js'), '--port', String(port)], {
  cwd: PACKAGE_ROOT,
  env: { ...process.env, APPDATA: appData, DSH_HOME: home, DSH_PET_LOG_DEBUG: '0' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const log = [];
standalone.stdout.on('data', (chunk) => log.push(String(chunk)));
standalone.stderr.on('data', (chunk) => log.push(String(chunk)));

try {
  const runtimeFile = join(dataDir, 'standalone-runtime.json');
  await until('独立模式写出运行状态', () => existsSync(runtimeFile));
  const runtime = JSON.parse(readFileSync(runtimeFile, 'utf8'));
  const baseUrl = `http://127.0.0.1:${String(runtime.port)}`;
  let healthy = false;
  for (let i = 0; i < 300 && !healthy; i += 1) {
    try {
      healthy = (await fetch(baseUrl + '/health')).ok;
    } catch {
      healthy = false;
    }
    if (!healthy) await sleep(100);
  }
  if (!healthy) throw new Error('独立模式没有在 /health 上应答');

  if (options.seed) {
    // 截个图不该是一片 0：用既有的 /broadcast 写两条气泡（它会走 state.writePet，正好让计数 +2）。
    // 只在临时实例上做，不碰任何真实数据。
    const configResponse = await fetch(baseUrl + '/pet-xiaobai/config');
    const config = await configResponse.json();
    const pets = Object.values(config || {}).flatMap((entry) => (entry && Array.isArray(entry.pets) ? entry.pets : []));
    const petId = pets[0] && pets[0].id ? String(pets[0].id) : 'main';
    for (const text of ['截图预置：第一条', '截图预置：第二条']) {
      // surface=any：气泡不属于某一端（broadcast 的必填参数，见 /broadcast 的契约）。
      await fetch(baseUrl + '/pet-xiaobai/broadcast?pet=' + encodeURIComponent(petId) + '&surface=any', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-pet-xiaobai-token': runtime.token },
        body: JSON.stringify({ text }),
      });
    }
    await sleep(300);
  }

  if (options.seedPack) {
    // 文件宠物靠「配置文件存在」被发现：直接写进临时数据根的 pet/，下一次 GET /config 就能看到。
    // 然后走真端点导出一次——截图里那张卡才有「导入」按钮可看，导出链路也顺带验过。
    const petDir = join(dataDir, 'pet');
    mkdirSync(join(petDir, 'weather-pack-memes'), { recursive: true });
    writeFileSync(
      join(petDir, 'weather-pack-config.json'),
      JSON.stringify({ pets: [{ id: 'weather', name: '天气', display: 'web' }] }),
      'utf8',
    );
    // 1×1 透明 PNG：表情包只按扩展名与文件名进池，截图不显示它，字节数够用即可。
    writeFileSync(
      join(petDir, 'weather-pack-memes', 'happy.png'),
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAA//8DAAHn2wVkAAAAAElFTkSuQmCC',
        'base64',
      ),
    );
    const exported = await fetch(baseUrl + '/pet-xiaobai/pet-packs/export', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-pet-xiaobai-token': runtime.token },
      body: JSON.stringify({ entry: 'weather-pack' }),
    });
    const body = await exported.json().catch(() => null);
    if (!body || body.ok !== true) throw new Error('预置宠物包失败：' + JSON.stringify(body));
    await sleep(300);
  }

  if (options.seedPlugin) {
    // 造一个「代码插件」（runtime 段 + 子进程入口），走真接口装进来再启用：
    // 截图里那张卡才有运行时状态与「重启」按钮可看，整条 P5 链路也顺带验过。
    const packDir = join(tempRoot, 'demo-voice-pack');
    mkdirSync(packDir, { recursive: true });
    writeFileSync(
      join(packDir, 'plugin.json'),
      JSON.stringify(
        {
          id: 'demo-voice',
          name: '演示语音插件',
          version: '1.0.0',
          description: '在子进程里跑，只占语音能力',
          runtime: { entry: 'index.js', capabilities: ['voice'], timeoutMs: 5000 },
          servers: [],
        },
        null,
        2,
      ),
      'utf8',
    );
    const wav = Buffer.alloc(44);
    wav.write('RIFF', 0, 'ascii');
    wav.write('WAVE', 8, 'ascii');
    writeFileSync(
      join(packDir, 'index.js'),
      `process.on('message', (message) => {
  if (message.type === 'init') {
    process.send({ type: 'ready', apiVersion: 1, provides: { voice: { name: '演示语音', voices: [{ id: 'v1', name: '音色一' }], format: 'wav' } } });
    return;
  }
  if (message.type === 'call' && message.method === 'voice.synthesize') {
    process.send({ type: 'result', id: message.id, ok: true, value: { audioBase64: '${wav.toString('base64')}' } });
  }
});
`,
      'utf8',
    );
    const headers = { 'content-type': 'application/json', 'x-pet-xiaobai-token': runtime.token };
    const installed = await fetch(baseUrl + '/pet-xiaobai/plugins/install', {
      method: 'POST',
      headers,
      body: JSON.stringify({ sourceDir: packDir }),
    });
    if (installed.ok !== true) throw new Error('预置插件安装失败：' + String(installed.status));
    const enabled = await fetch(baseUrl + '/pet-xiaobai/plugins/demo-voice/enable', { method: 'POST', headers });
    const body = await enabled.json().catch(() => null);
    if (!body || body.ok !== true) throw new Error('预置插件启用失败：' + JSON.stringify(body));
    await sleep(500);
  }

  mkdirSync(resolve(options.out, '..'), { recursive: true });
  const url = `${baseUrl}/standalone-ai/#token=${encodeURIComponent(runtime.token)}`;
  // 只传脚本路径，其余走环境变量：argv 里带 URL 时 Electron 在 Windows 上会误判「找不到 app」。
  const summary = await shoot(exe, [join(PACKAGE_ROOT, 'scripts', 'dev', 'settings-shot-main.cjs')], {
    SETTINGS_SHOT_URL: url,
    SETTINGS_SHOT_OUT: options.out,
    SETTINGS_SHOT_WIDTH: String(options.width),
    SETTINGS_SHOT_TAB: options.tab,
    SETTINGS_SHOT_ENTRY: options.entry,
    SETTINGS_SHOT_CLICK: options.click,
    SETTINGS_SHOT_CLICK2: options.click2,
  });
  console.log(
    `已拍：${options.out}（tab=${options.tab}，appearance=${options.appearance}，宽 ${String(options.width)}）`,
  );
  console.log(summary);
} catch (error) {
  console.error('[settings-shot] ' + (error instanceof Error ? error.message : String(error)));
  const tail = log.join('').split('\n').slice(-20).join('\n');
  if (tail.trim() !== '') console.error('—— 独立模式日志（末 20 行）——\n' + tail);
  process.exitCode = 1;
} finally {
  standalone.kill();
}
