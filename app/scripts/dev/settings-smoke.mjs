#!/usr/bin/env node
/**
 * 设置页交互冒烟（开发工具）：起一个临时独立模式实例，用离屏 Electron 把九个分区的主要交互点一遍，
 * 打出一份结构化报告；任一步失败都以非零退出码结束。
 *
 * 为什么要它：设置页的下拉、外观胶囊、开关、增删行都没有浏览器自动化可用，肉眼验收每次都要人点一遍；
 * 这一支脚本把「点了会怎样」变成可重跑的断言，改完设置页跑一次就知道有没有碰坏别的分区。
 *
 * 与 `scripts/dev/settings-shot.mjs` 的关系：启动方式照抄它（同一套 Electron 定位、同一套
 * 「参数只走环境变量」的约束、同一套「主进程 stdout 拿不到就靠日志文件」的兜底），差别是本脚本
 * 不截图、只断言。全程只碰临时数据根（`APPDATA`/`DSH_HOME` 指向 `os.tmpdir()` 下的临时目录），
 * 不读也不写用户真实配置，也不装任何真实密钥。
 *
 * 另起一个本地 mock HTTP 端点（回环随机端口，只认 `GET /v1/models`）：`models` 那一步要靠它验
 * 「拉取模型打的是表单草稿里的地址」——不碰外网，也不要真密钥。
 *
 * 记忆分区需要「有一条记忆可删」才能验删除，而界面本来就没有「新增记忆」入口（记忆由对话产生，
 * 要真模型密钥），所以那一轮由本脚本写进临时数据根的 `memory.json` 预置——它只存在于临时目录。
 *
 * 用法（在 `app/` 下，先 `pnpm run bundle`）：
 *   node scripts/dev/settings-smoke.mjs
 *   pnpm run smoke:settings
 *
 * 退出码：0 = 全 PASS；1 = 有 FAIL；2 = 起不来；3 = 超时。
 * 报告：一行 JSON 打到 stdout（`{pass, fail, steps:[{id, ok, detail}]}`），失败步骤另起一行写到 stderr。
 * @module pet-xiaobai/scripts/dev/settings-smoke
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
/** 主进程跑完八步的总预算；到点主进程自己 `app.exit(3)`，外壳再加 30 秒看门狗兜底。 */
const BUDGET_MS = Number(process.env.SETTINGS_SMOKE_TIMEOUT_MS || '120000');
/** 外壳的看门狗：主进程连「超时退出」都没做到（例如渲染进程无响应）时强杀。 */
const WATCHDOG_MS = BUDGET_MS + 30_000;
/** 退出码与任务书一致：0 全过 / 1 有失败 / 2 起不来 / 3 超时。 */
const EXIT = { ok: 0, fail: 1, boot: 2, timeout: 3 };

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * 带退出码的失败：外壳据此区分「起不来」（2）与别的失败。
 */
class SmokeError extends Error {
  /**
   * @param message - 给人看的原因。
   * @param code - 退出码。
   */
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

/** 等一个条件成立（只在起独立模式时用：那时还没有页面可以跑脚本）。 */
async function until(label, ok, timeoutMs = 60_000) {
  const startedAt = Date.now();
  while (!ok()) {
    if (Date.now() - startedAt > timeoutMs) throw new SmokeError('等待超时：' + label, EXIT.boot);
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

/** 目录不存在就建（含中间层），返回同一个路径。 */
function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * 强杀进程树：Electron 有渲染子进程，只 kill 父进程会留孤儿。
 *
 * @param child - 子进程句柄（可能已退出）。
 */
function killTree(child) {
  if (!child || child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    return;
  }
  child.kill('SIGKILL');
}

/** 读主进程写出的报告；拿不到返回 null。 */
function readReport(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return parsed && Array.isArray(parsed.steps) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * 兜底：从子进程 stdout/stderr 里捞最后一行 JSON 报告。
 *
 * @param output - 子进程累计输出。
 * @returns 报告；没有则 null。
 */
function reportFromOutput(output) {
  const lines = output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('{') && line.endsWith('}'));
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      const parsed = JSON.parse(lines[index]);
      if (parsed && Array.isArray(parsed.steps)) return parsed;
    } catch {
      /* 不是报告行，继续往前找 */
    }
  }
  return null;
}

/**
 * 打印报告：失败步骤各一行到 stderr，报告本体一行 JSON 到 stdout。
 *
 * @param report - 主进程给出的结果。
 * @param note - 附在摘要前的说明（超时等）。
 */
function printReport(report, note) {
  if (note) console.error('[settings-smoke] ' + note);
  const skipped = report.steps.filter((step) => step.ok === 'skipped').length;
  for (const step of report.steps) {
    if (step.ok === true) continue;
    const kind = step.ok === 'skipped' ? 'SKIP' : 'FAIL';
    console.error('[' + kind + '] ' + step.id + '：' + step.detail);
  }
  console.error(
    '[settings-smoke] 通过 ' +
      String(report.pass) +
      ' 步，失败 ' +
      String(report.fail) +
      ' 步' +
      (skipped > 0 ? '，跳过 ' + String(skipped) + ' 步' : ''),
  );
  console.log(JSON.stringify({ pass: report.pass, fail: report.fail, steps: report.steps }));
}

/**
 * 起本地 mock 端点（`models` 那一步要用）：只认 `GET /v1/models`，其余一律 404。
 *
 * 为什么在冒烟里自己起一个：设置页「拉取模型」会拿**表单草稿里的地址**去向端点要清单，
 * 不指向一个可控的假端点就只能打真服务商——冒烟不碰外网、也不要真密钥。
 * 每个进来的请求都记一行到日志文件，供主进程回读核对「请求真的打到了这儿」。
 *
 * @param logFile - 请求日志落盘路径（主进程回读用）。
 * @returns 端口、`/v1` 基址、已收请求与关闭函数。
 */
function startMockServer(logFile) {
  const hits = [];
  const server = createServer((req, res) => {
    let pathname = '/';
    try {
      pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    } catch {
      pathname = '/';
    }
    const method = String(req.method ?? 'GET').toUpperCase();
    const line = method + ' ' + pathname;
    hits.push(line);
    try {
      appendFileSync(logFile, line + '\n');
    } catch {
      /* 记不了日志不影响断言 */
    }
    if (method === 'GET' && pathname === '/v1/models') {
      const body = JSON.stringify({
        object: 'list',
        data: [
          { id: 'mock-alpha', object: 'model' },
          { id: 'mock-beta', object: 'model' },
        ],
      });
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(body),
      });
      res.end(body);
      return;
    }
    const notFound = JSON.stringify({ error: 'not found' });
    res.writeHead(404, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(notFound),
    });
    res.end(notFound);
  });
  return new Promise((done, fail) => {
    server.once('error', fail);
    // 绑回环的随机端口：不抢固定端口，也不对外面开。
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? Number(address.port) : 0;
      done({
        port,
        base: 'http://127.0.0.1:' + String(port) + '/v1',
        hits,
        close: () => server.close(),
      });
    });
  });
}

/** 起临时独立模式，等它写出运行状态并在 /health 上应答。 */
async function startStandalone(env) {
  const port = 3400 + Math.floor(Math.random() * 500);
  const child = spawn(process.execPath, [join(PACKAGE_ROOT, 'lib', 'standalone.js'), '--port', String(port)], {
    cwd: PACKAGE_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = [];
  child.stdout.on('data', (chunk) => log.push(String(chunk)));
  child.stderr.on('data', (chunk) => log.push(String(chunk)));
  const tail = () => log.join('').split('\n').slice(-20).join('\n');
  return { child, tail };
}

/** 主流程：返回退出码（不在这里 process.exit，好让 finally 收尾）。 */
async function main() {
  const exe = electronPath();
  if (!existsSync(exe)) {
    throw new SmokeError('找不到 Electron：' + exe + '\n先跑 `pnpm run ensure:electron`。', EXIT.boot);
  }
  for (const file of ['standalone.js', 'settings.js']) {
    if (!existsSync(join(PACKAGE_ROOT, 'lib', file))) {
      throw new SmokeError('缺少 lib/' + file + '：先跑 `pnpm run bundle`。', EXIT.boot);
    }
  }

  // 临时数据根：APPDATA / DSH_HOME 全指到这里，用户真实配置一次都不碰。
  const tempRoot = mkdtempSync(join(tmpdir(), 'settings-smoke-'));
  const appData = ensureDir(join(tempRoot, 'appdata'));
  const home = ensureDir(join(tempRoot, 'home'));
  const dataDir = ensureDir(join(appData, 'independent-ai-pet'));
  // 只显示在网页端：冒烟不需要（也不该）弹桌面小窗、拉桌面 Helper。
  // mcp.allowedRunners 是给 `mcp-save` 那一步用的测试夹具：宿主只允许白名单里的命令拉起 stdio 服务
  // （agent/mcp-form.ts 的 runnerAllowed），名单外的会**整份拒绝保存**。任务书要求用 `echo` 验证
  // 「保存真的写盘」，所以这份临时配置在默认名单后补一个 echo——只影响这次冒烟的临时数据根。
  writeFileSync(
    join(dataDir, 'main-config.jsonc'),
    JSON.stringify({
      appearance: 'classic',
      pets: [{ id: 'main', display: 'web' }],
      mcp: { permissions: {}, allowedRunners: ['node', 'npx', 'python', 'py', 'uvx', 'dotnet', 'java', 'echo'] },
    }),
    'utf8',
  );
  // 记忆分区的「删掉它」需要一轮现成的记忆：界面没有新增入口（记忆由对话产生），
  // 所以直接写临时数据根的 memory.json（结构见 host/plugin/chat-memory 的双层桶）。
  const seededTs = Date.now();
  writeFileSync(
    join(dataDir, 'memory.json'),
    JSON.stringify(
      {
        main: {
          main: {
            messages: [
              { role: 'user', content: '冒烟预置：这一轮只用来验证「删这一轮」', ts: seededTs },
              { role: 'assistant', content: '冒烟预置：删掉之后概览应该回到空态', ts: seededTs },
            ],
          },
        },
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  const reportPath = join(tempRoot, 'report.json');
  const logPath = join(tempRoot, 'settings-smoke.log');
  const mockLogPath = join(tempRoot, 'mock-requests.log');
  const standalone = await startStandalone({
    ...process.env,
    APPDATA: appData,
    DSH_HOME: home,
    DSH_PET_LOG_DEBUG: '0',
  });
  let electron = null;
  let mock = null;
  try {
    const runtimeFile = join(dataDir, 'standalone-runtime.json');
    await until('独立模式写出运行状态', () => existsSync(runtimeFile));
    const runtime = JSON.parse(readFileSync(runtimeFile, 'utf8'));
    const baseUrl = 'http://127.0.0.1:' + String(runtime.port);
    let healthy = false;
    for (let i = 0; i < 300 && !healthy; i += 1) {
      try {
        healthy = (await fetch(baseUrl + '/health')).ok;
      } catch {
        healthy = false;
      }
      if (!healthy) await sleep(100);
    }
    if (!healthy) throw new SmokeError('独立模式没有在 /health 上应答', EXIT.boot);

    const url = baseUrl + '/standalone-ai/#token=' + encodeURIComponent(runtime.token);
    // 本地 mock 端点：`models` 那一步把表单里的 Base URL 指到这里来拉模型清单。
    mock = await startMockServer(mockLogPath);
    // 只传脚本路径，其余走环境变量：argv 里带 URL 时 Electron 在 Windows 上会误判「找不到 app」。
    // 脚本路径必须是 Windows 绝对路径：传 MSYS 的 /tmp/... 会弹错误框把进程卡死。
    const env = {
      ...process.env,
      // Electron 自己也用临时 APPDATA：别把这次运行写进用户真实的 Electron 配置与会话 cookie。
      APPDATA: appData,
      DSH_HOME: home,
      SETTINGS_SMOKE_URL: url,
      SETTINGS_SMOKE_REPORT: reportPath,
      SETTINGS_SMOKE_LOG: logPath,
      SETTINGS_SMOKE_DATA_DIR: dataDir,
      SETTINGS_SMOKE_TIMEOUT_MS: String(BUDGET_MS),
      // 页面回读服务端要用的令牌（与页内请求同一个头）；mock 地址给「拉取模型」那一步填表单。
      SETTINGS_SMOKE_TOKEN: String(runtime.token),
      SETTINGS_SMOKE_MOCK_BASE: mock.base,
      SETTINGS_SMOKE_MOCK_LOG: mockLogPath,
    };
    // ELECTRON_RUN_AS_NODE 会从 DSH 继承下来（见 HANDOFF 6.3）：带着它启动时 Electron 不注册内置
    // `electron` 模块，主进程 `require('electron')` 直接 MODULE_NOT_FOUND——所以必须删掉。
    delete env['ELECTRON_RUN_AS_NODE'];

    electron = spawn(exe, [join(PACKAGE_ROOT, 'scripts', 'dev', 'settings-smoke-main.cjs')], {
      cwd: PACKAGE_ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    electron.stdout.on('data', (chunk) => (output += String(chunk)));
    electron.stderr.on('data', (chunk) => (output += String(chunk)));
    const exited = new Promise((done) => {
      electron.once('error', (error) => done({ code: null, output: output + '\n' + String(error && error.message) }));
      electron.once('exit', (code) => done({ code, output }));
    });
    const outcome = await Promise.race([
      exited,
      sleep(WATCHDOG_MS).then(() => ({ code: null, output, watchdog: true })),
    ]);
    if (outcome.watchdog === true) {
      killTree(electron);
      const partial = readReport(reportPath) ?? reportFromOutput(outcome.output);
      if (partial) printReport(partial, '超时：主进程没有在预算内退出，已强杀（下面是它退出前的结果）');
      else console.error('[settings-smoke] 超时：主进程没有在预算内退出，已强杀；没有拿到报告');
      return EXIT.timeout;
    }

    const report = readReport(reportPath) ?? reportFromOutput(outcome.output);
    if (outcome.code === EXIT.timeout) {
      if (report) printReport(report, '超时：主进程按硬超时退出了');
      else console.error('[settings-smoke] 超时：主进程按硬超时退出，没有拿到报告');
      return EXIT.timeout;
    }
    if (!report) {
      const tail = String(outcome.output || '')
        .split('\n')
        .slice(-25)
        .join('\n');
      console.error(
        '[settings-smoke] 没拿到报告（Electron 退出码 ' +
          String(outcome.code) +
          '）' +
          (tail.trim() ? '\n' + tail : ''),
      );
      return EXIT.boot;
    }
    printReport(report);
    return report.fail === 0 ? EXIT.ok : EXIT.fail;
  } finally {
    // 先收进程再判成败：收尾本身不该改变结论。
    killTree(electron);
    standalone.child.kill();
    if (mock !== null) mock.close();
    const finalReport = readReport(reportPath);
    if (!finalReport || finalReport.fail > 0) {
      console.error('[settings-smoke] 临时数据根：' + tempRoot + '（过程日志：' + logPath + '）');
      if (mock !== null) {
        console.error('[settings-smoke] 本地 mock 收到的请求：' + (mock.hits.join('、') || '（一条都没有）'));
      }
      const tail = standalone.tail();
      if (tail.trim() !== '') console.error('[settings-smoke] 独立模式日志末 20 行：\n' + tail);
    }
  }
}

main()
  .then((code) => exitAfterFlush(code))
  .catch((error) => {
    const code = error instanceof SmokeError ? error.code : EXIT.boot;
    console.error('[settings-smoke] ' + (error instanceof Error ? error.message : String(error)));
    exitAfterFlush(code);
  });

/**
 * 打完报告再退出：stdout 是管道时写入是异步的，直接 `process.exit` 有可能把那一行 JSON 截掉。
 *
 * @param code - 退出码。
 */
function exitAfterFlush(code) {
  process.stdout.write('', () => process.exit(code));
  // 兜底：万一 stdout 的回调不来（管道已断），一秒后照样退出，不留进程。
  setTimeout(() => process.exit(code), 1000).unref();
}
