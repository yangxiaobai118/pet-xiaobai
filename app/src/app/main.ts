/**
 * pet-xiaobai 独立应用主进程：同一个 Electron 进程里装本机 HTTP 服务、插件宿主半侧与桌面 Helper。
 * 只做启动装配与日志落盘：不实现路由（见 router.ts），不实现窗口/托盘/物理（复用桌面 Helper）。
 * 依赖宿主半侧的 apply()、standalone 的配置与安全模块，以及 runtime/electron-helper/main.js。
 * 始终成立：端口先于 Helper 就位（它在 ready 前就要用配置地址），令牌只经请求头与环境变量传递。
 * @module pet-xiaobai/src/app/main
 */

import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { flattenPetList, readAllConfig } from '../host/config.ts';
import { localDataDir, petDataDir } from '../host/dsh-home.ts';
import { shouldForceXWayland } from '../host/helper/electron.ts';
import { dshHomeDir } from '../host/helper-process.ts';
import { apply } from '../host/index.ts';
import {
  DATA_DIR_ENV,
  LOCAL_DATA_DIR_ENV,
  appDataDir,
  currentPetDataDir,
  migrateLegacyDataDir,
  resolveStartupDataDir,
} from '../host/pet-data-location.ts';
import { createFileLogger, setDefaultLogger } from '../host/log-file.ts';
import { probeAiSettings, quarantineBrokenAiSettings, restoreBrokenAiSettings } from '../standalone/ai-recovery.ts';
import { readAiSettings } from '../standalone/ai-storage.ts';
import { adoptLegacyProfileKey } from './legacy-profile.ts';
import { writeStandaloneRuntime } from '../standalone/runtime-state.ts';
import { createStandaloneAi } from '../standalone/ai-provider.ts';
import { createSafeStorageCipher, type SafeStorageLike } from './safe-storage-cipher.ts';
import { createDeferredAi, type AiSlot } from './deferred-ai.ts';
import { packageVersion } from '../standalone/check.ts';
import { createStandaloneContext, type RegisteredRoute } from '../core/host-api/context.ts';
import { configPathsFor } from '../standalone/options.ts';
import { createRequestSecurity } from '../standalone/request-security.ts';

import { installDesktopAuth, type DesktopSession } from './desktop-auth.ts';
import { startRouter } from './router.ts';
import { ROUTE_SEGMENT } from '../shared/constants.ts';

/**
 * `electron` 由 Electron 运行时提供，不是本包依赖；只声明实际用到的成员。
 * 静态 `import 'electron'` 会让 `tsc --noEmit` 找不到类型而整仓变红。
 */
interface WebContentsLike {
  on(
    event: 'console-message',
    listener: (event: unknown, level: number, message: string, line: number, sourceId: string) => void,
  ): void;
}
interface ElectronApp {
  whenReady(): Promise<void>;
  requestSingleInstanceLock(): boolean;
  exit(code?: number): void;
  /** 是否已打包；未打包时 exe 位于 node_modules，不能当程序根。 */
  readonly isPackaged: boolean;
  /** 取指定路径：exe 用来推程序根，userData/appData 用来接旧 version 的加密主密钥。 */
  getPath(name: 'exe' | 'userData' | 'appData'): string;
  commandLine: {
    appendSwitch(name: string, value?: string): void;
    hasSwitch(name: string): boolean;
    getSwitchValue(name: string): string;
  };
  relaunch(options?: { args?: string[] }): void;
  on(event: 'web-contents-created', listener: (event: unknown, contents: WebContentsLike) => void): void;
  on(event: 'second-instance', listener: () => void): void;
  on(event: 'will-quit', listener: () => void): void;
}
const { app, session, safeStorage } = createRequire(import.meta.url)('electron') as {
  app: ElectronApp;
  session: { defaultSession: DesktopSession };
  /** 系统密钥加密（Windows DPAPI 等）：密钥文件的加密接缝，见 ./safe-storage-cipher。 */
  safeStorage?: SafeStorageLike;
};

/** 包根目录：与 helper-process.ts 的 packageRoot 同一口径（模块所在目录的上一级） */
const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(here, '..');
const helperMain = join(packageRoot, 'runtime', 'electron-helper', 'main.js');

/**
 * 程序根：打包后是 exe 所在目录；开发态回落到包根——此时 exe 在 node_modules 里，
 * 当根会把数据写进依赖目录。托盘开关与本地数据目录都以它为基准。
 */
const programRoot = app.isPackaged ? dirname(app.getPath('exe')) : packageRoot;
const localDataRoot = localDataDir(programRoot);
/** 本次启动的数据根：标记存在时用本地目录，否则用产品数据目录（%APPDATA%/independent-ai-pet）。 */
const dataRoot = resolveStartupDataDir(localDataRoot);
// 旧版默认目录是 <DSH 主目录>/pet-xiaobai：第一次用新目录时把配置与素材搬过来，源目录保留
const migratedData = migrateLegacyDataDir(petDataDir(dshHomeDir()), dataRoot);
process.env[DATA_DIR_ENV] = dataRoot;
process.env[LOCAL_DATA_DIR_ENV] = localDataRoot;
// 托盘「配置存到程序目录」切回用户目录时要知道目标在哪：把产品数据目录也交出去。
process.env.DSH_PET_PRODUCT_DATA_DIR = appDataDir();

/**
 * 把 GPU 进程并入浏览器进程。
 *
 * 实测（同名产物从非工作区盘启动，采样 30s）：进程 4→3、空闲 CPU 0%、峰值 RSS
 * 301.8→257.3 MB；截屏目视确认宠物窗口的透明、角色与气泡渲染正常。
 * 设 DSH_PET_IN_PROCESS_GPU=0 可退回独立 GPU 进程（虚拟显示器/显卡异常时用）。
 */
if (process.env.DSH_PET_IN_PROCESS_GPU !== '0') {
  app.commandLine.appendSwitch('in-process-gpu');
}

/**
 * 把网络服务与音频服务并入主进程。
 *
 * Chromium 默认给这两件事各起一个 utility 进程。打包态实测（同一台机器、健康渲染、WS 求和口径）：
 *
 * | 形态 | 进程 | WS 峰值 | 私有工作集合计 |
 * | --- | --- | --- | --- |
 * | 默认 | 3 | 391.7 MB | 146 MB |
 * | `NetworkServiceInProcess2` | 2 | 336.9 MB | 131 MB |
 * | 上者 + 关 `AudioServiceOutOfProcess`（播过音效） | 2 | 369.6 MB | 139 MB |
 * | 默认（播过音效） | 4 | 524.9 MB | 154 MB |
 *
 * 网络服务私有只占 7.4 MB、音频服务 6.0 MB，所以「私有」几乎不变；**WS 求和降得多，是因为
 * 共享页（Chromium DLL / .pak / 字体）不再按进程各算一遍**——这正是 M1 那个 420.5 MB 被高估的原因。
 * fps 不受影响（164.2，与默认态 164.3 同档），宠物窗口透明与气泡渲染经截屏确认。
 *
 * 两个开关都只改进程拓扑、不改渲染路径；网络服务沙箱在 Electron 下本来就是关的，安全面不变。
 * 设 DSH_PET_FOLD_SERVICES=0 可退回多进程形态（排障：怀疑音频/网络偶发问题时先退回）。
 */
if (process.env.DSH_PET_FOLD_SERVICES !== '0') {
  const folded: ReadonlyArray<readonly [string, string]> = [
    ['enable-features', 'NetworkServiceInProcess2'],
    ['disable-features', 'AudioServiceOutOfProcess'],
  ];
  for (const [name, value] of folded) {
    // 与既有开关合并：直接 append 会把同一开关的另一份值顶掉（Chromium 只认最后一份）。
    const existing = app.commandLine.getSwitchValue(name);
    app.commandLine.appendSwitch(name, existing ? `${existing},${value}` : value);
  }
}

const log = (message: string): void => console.log(`[pet-xiaobai-app] ${message}`);
if (migratedData === 'migrated') log(`已把数据迁到 ${dataRoot}（旧目录保留）`);

// 独立包没有宿主替它加开关：Wayland 原生下小窗的置顶、点击穿透、隐藏任务栏都不可用——这些能力在 Linux
// 全走 X11 EWMH，判据与宿主同一份 shouldForceXWayland。
//
// 只能走命令行参数，不能 appendSwitch：Chromium 在 JS 执行前就选好了 ozone 平台，实测 appendSwitch
// 为时已晚。带参数重启一次即可；重启后读到的值就是 x11，不会循环。
const ozonePlatform = app.commandLine.getSwitchValue('ozone-platform');
if (shouldForceXWayland() && ozonePlatform !== 'x11') {
  log('Wayland 会话：带 --ozone-platform=x11 重新启动');
  app.relaunch({ args: ['--ozone-platform=x11', ...process.argv.slice(1)] });
  app.exit(0);
}

/** 单实例：第二次双击直接退出（共用 userData 的 Chromium profile 会互踢） */
const locked = app.requestSingleInstanceLock();
if (!locked) {
  app.exit(0);
} else {
  await boot();
}

/**
 * 启动应用。
 *
 * 外层必须 `await`：端口要在 `require(helperMain)` 之前确定（Helper 在 ready 回调里就要用配置地址），
 * 而 Helper 又必须在 ready 之前被 require（内部有 `app.commandLine.appendSwitch`，ready 后再加不生效）。
 */
async function boot(): Promise<void> {
  // 独立应用没有控制台：插件日志、standalone 日志与同进程 Helper/渲染端的 console 全部落盘。
  // 原始 console 方法要先快照——包装后的 console 会转给文件 logger，logger 的 base 必须指向原始方法，
  // 否则 logger → console → logger 无限递归。
  const logFile = join(dataRoot, 'logs.txt');
  const rawConsole = {
    log: console.log.bind(console),
    info: console.info.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console),
    debug: console.debug.bind(console),
  };
  const logger = createFileLogger({
    file: logFile,
    base: rawConsole,
    debugEnabled: process.env.DSH_PET_LOG_DEBUG === '1',
  });
  const toLine = (args: unknown[]): string => args.map((a) => (typeof a === 'string' ? a : String(a))).join(' ');
  for (const level of ['info', 'warn', 'error', 'debug'] as const) {
    console[level] = (...args: unknown[]): void => {
      rawConsole[level](...args);
      logger[level](toLine(args));
    };
  }
  console.log = (...args: unknown[]): void => {
    rawConsole.log(...args);
    logger.info(toLine(args));
  };
  // 纯模块（config/chat/whisper）没有 ctx.logger，靠默认出口落盘
  setDefaultLogger(logger);

  const routes: RegisteredRoute[] = [];
  let port = 0;

  // 与 CLI 同一套安全模型：令牌只经「配置页地址的 #token=」递给浏览器，不进日志
  const security = createRequestSecurity();
  // AI 服务先给转发壳：真实现要等 app ready 之后才装（safeStorage 只在 ready 后可用的原因，
  // 以及这样做的装配顺序原因，见 ./deferred-ai 的文件头）。
  const aiSlot: AiSlot = {};
  const ai = createDeferredAi(aiSlot);
  const context = createStandaloneContext({
    port: () => port,
    logger,
    routes,
    ai,
    authenticatedUrl: security.authenticatedUrl,
  });

  const server = await startRouter(routes, { security, ai, log, status, landingPage });
  port = server.port;
  const origin = `http://127.0.0.1:${port}`;
  log(`本机服务 ${origin}`);
  log(`数据目录 ${dataRoot}（${dataRoot === localDataRoot ? '程序目录' : 'DSH 目录'}）`);
  // 把「本机服务在哪」写进数据根：应用端口是随机分配的，外部工具（TG 桥、启动器）
  // 只能靠这份运行状态找到它。写失败不该拦启动——只是外部工具要自己填地址。
  let releaseRuntime: (() => void) | undefined;
  try {
    releaseRuntime = writeStandaloneRuntime(dshHomeDir(), {
      port,
      token: security.token,
      settingsUrl: security.authenticatedUrl(origin),
      pluginRoot: packageRoot,
    });
  } catch (error) {
    log('写运行状态失败（外部工具要自己填地址）：' + (error instanceof Error ? error.message : String(error)));
  }

  // 先把「我自己就是应用」告诉插件，再 apply：apply 内部据此短路 spawn 与下载
  process.env.DSH_PET_IN_PROCESS = '1';
  process.env.DSH_PET_APP_MODE = '1';
  // 独立模式点首项打开的是本机 AI 设置页，不是 DSH 站点：形态必须显式标成 standalone。
  process.env.DSH_PET_OPEN_TARGET = 'standalone';
  // 不注入宿主 PID：helper 的「宿主没了就退出」只对双进程有意义，同进程里设了会自己杀自己
  delete process.env.DSH_PET_HOST_PID;
  process.env.DSH_PET_CONFIG_URL = `${origin}${ROUTE_SEGMENT}/config`;
  // 右键「打开 AI 设置」用它：带令牌的配置页（与 CLI 行为一致）。裸 origin 在应用里没有页面可看。
  process.env.DSH_PET_SITE_URL = security.authenticatedUrl(origin);
  if (!process.env.DSH_PET_SCALE) process.env.DSH_PET_SCALE = '1';

  // 伪 ctx 是运行时装配出来的对象，契约由 core/host-api 的单元测试保证；apply 自己收窄。
  apply(context.ctx);
  log(`apply() 完成：routes=${routes.length} 失败=${context.failures.length}`);

  // helper 读它决定建几个窗口；读不到时它会回落到单个默认窗口，首帧再由渲染端自校正
  process.env.DSH_PET_PETS = JSON.stringify(desktopPets());

  // 同进程跑 Helper：建窗、托盘、IPC、碰撞都在它内部完成（CJS，需要 require）。
  // 渲染端日志必须转出来——打包后的应用没有控制台，渲染端报错只会表现成「窗口透明」。
  app.on('web-contents-created', (_event, contents) => {
    contents.on('console-message', (_e, level, message, line, source) => {
      log(`渲染端[${level}] ${message} (${source}:${line})`);
    });
  });
  // 必须早于 Helper 的 whenReady 回调建出 file 渲染页。
  void app.whenReady().then(() => {
    installDesktopAuth(
      session.defaultSession,
      origin,
      join(packageRoot, 'runtime/electron-helper/index.html'),
      security.token,
    );
  });
  process.env.DSH_PET_APP_TOKEN = security.token;
  try {
    createRequire(import.meta.url)(helperMain);
  } finally {
    delete process.env.DSH_PET_APP_TOKEN;
  }
  // 密钥（safeStorage）的 OSCrypt key 就存在这个目录里：换一个 profile 同一份密文就解不开。
  // 排障时第一眼看这一行——它必须跨版本稳定。
  log('Electron profile ' + app.getPath('userData'));

  // Helper 的启动开关（autoplay-policy / DPI 线性化 / GPU 沙箱）都必须在 ready 之前生效，
  // 到此为止已经全部 require 完成。真实现的装配放在 ready 之后、且**走回调而不是 await**：
  // Electron 的 ready 只在本文件加载完成后才触发，模块顶层 `await app.whenReady()` 会互相等死。
  void app
    .whenReady()
    .then(async () => {
      // safeStorage 只在 ready 之后可用（ready 前 isEncryptionAvailable() 恒为 false）。
      const cipher = await createSafeStorageCipher(safeStorage);
      // 明确告知运行形态：用户与排障脚本据此判断密钥是「系统加密」还是「仅文件权限」。
      // 只写模式，不写任何密钥/路径内容。
      log('密钥存储：' + (cipher === undefined ? '文件权限保护（系统加密不可用）' : '系统加密 ' + cipher.id));
      // 产品改名（dsh-pet → pet-xiaobai）会换掉 Electron 的 userData 目录，而 safeStorage 的
      // 主密钥就存在那个目录里：新目录生成新主密钥，旧版本存的密钥文件于是解不开。
      // 只有在「当前主密钥确实读不出已保存的配置」时才把旧主密钥接过来，并且必须重启一次
      // （OSCrypt 的主密钥在进程启动时就读进内存了，本进程里换文件不生效）。
      const home = dshHomeDir();
      if (cipher !== undefined) {
        const adopted = adoptLegacyProfileKey({
          appData: app.getPath('appData'),
          userData: app.getPath('userData'),
          probe: await probeAiSettings(home, cipher),
        });
        if (adopted.action === 'adopted') {
          log('密钥主密钥：' + adopted.reason + '；重启一次让新主密钥生效');
          // app.exit(0) 不走 will-quit 的 flush：先把这行同步落盘，否则排障时只看到
          // 「为什么莫名其妙重启了一次」而找不到原因。
          logger.dispose();
          app.relaunch();
          app.exit(0);
          return;
        }
        if (adopted.action === 'kept') log('密钥主密钥：' + adopted.reason);
        // 被隔离的旧密钥文件只要现在解得开就恢复成正式配置——否则用户看到的是「密钥没了」，
        // 还得凭记忆重填一遍（内容本来还完整地躺在 .broken-* 里）。
        const restored = await restoreBrokenAiSettings(currentPetDataDir(home), () => readAiSettings(home, cipher));
        if (restored !== undefined) log('已从被隔离的文件恢复密钥配置：' + restored);
      }
      // 装配要等密钥文件读完（加密接缝可能是异步的）：await 在原来就异步的这条链里，
      // HTTP 服务早已起来，加载 AI 存储不会阻塞它；失败照旧由下面的 catch 按「不启动」处理。
      aiSlot.current = await createStandaloneAi(home, logger, cipher === undefined ? {} : { cipher });
    })
    .catch(async (error: unknown) => {
      // 装配失败（密钥文件损坏 / 解不开 / 权限不安全）。
      // 不能 app.exit(1)：双击之后没有任何窗口，用户只看到「没反应」，也没有入口去重填密钥。
      // 只记失败原因，不记文件内容。
      // 失败原因可能套了三层（createStandaloneAi → createAiConfig → 原始错误）：全打出来，排障才不用猜。
      const chain: string[] = [];
      let current: unknown = error;
      for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
        chain.push(current.message);
        current = current.cause;
      }
      log('独立 AI 服务装配失败：' + (chain.length > 0 ? chain.join(' ← ') : String(error)));
      const moved = quarantineBrokenAiSettings(currentPetDataDir(dshHomeDir()));
      if (moved === undefined) {
        // 没有可隔离的文件（或改名失败）：保持「AI 不可用」，应用照常起来。
        log('AI 功能保持不可用；到设置页重新填写密钥即可恢复。');
        return;
      }
      log('读不出的密钥文件已改名为 ' + moved + '（内容保留，未删除）；用空配置继续启动，请到设置页重新填写密钥。');
      try {
        const cipher = await createSafeStorageCipher(safeStorage);
        aiSlot.current = await createStandaloneAi(dshHomeDir(), logger, cipher === undefined ? {} : { cipher });
      } catch (again) {
        log('用空配置重建 AI 服务仍失败：' + (again instanceof Error ? again.message : String(again)));
      }
    });

  app.on('second-instance', () => log('已有一个实例在运行，忽略本次启动'));
  app.on('will-quit', () => {
    // 先删运行状态：外部工具据此判断「这台机器上还有没有活着的实例」。
    try {
      releaseRuntime?.();
    } catch (error) {
      log('清理运行状态失败：' + (error instanceof Error ? error.message : String(error)));
    }
    // 退出前把最后一批日志刷出去（定时器最多 1s，这里显式补一次）
    void logger.flush();
    logger.dispose();
    void ai.dispose();
    void context.dispose().catch(() => undefined);
    void server.close().catch(() => undefined);
  });
}

/**
 * 桌面可见宠物清单（[{id,size}]）。
 * 与 `src/host/index.ts` 的 isDesktopVisible 同口径：display 含 desktop/both 才建窗。
 */
function desktopPets(): Array<{ id: string; size: number }> {
  try {
    const pets = flattenPetList(readAllConfig(configPathsFor(packageRoot, dshHomeDir(), dataRoot)));
    const desktop = pets
      .filter((pet) => pet.display === 'desktop' || pet.display === 'both')
      .map((pet) => ({ id: String(pet.id), size: Number(pet.size) }));
    log(`桌面宠物 ${JSON.stringify(desktop)}`);
    return desktop;
  } catch (error) {
    log(`读配置失败（回落单窗）：${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

/** 状态接口与落地页共用的数据源；配置读不出来时如实显示 0 只，不让页面 500。 */
function status(port: number): Record<string, unknown> {
  const paths = configPathsFor(packageRoot, dshHomeDir(), dataRoot);
  let pets: Array<Record<string, unknown>> = [];
  try {
    pets = flattenPetList(readAllConfig(paths));
  } catch {
    /* 落地页/状态接口不该因配置坏掉而 500：下面如实显示 0 只 */
  }
  return {
    name: 'pet-xiaobai-app',
    version: packageVersion(packageRoot),
    pid: process.pid,
    port,
    pluginRoot: packageRoot,
    configFile: paths.userFile,
    pets: pets.map((pet) => ({ id: pet.id, name: pet.name, display: pet.display })),
  };
}

/** 落地页：配置项只能改文件，可视化配置在 /standalone-ai/（需令牌）。 */
function landingPage(port: number): string {
  const info = status(port);
  const pets = (info.pets as Array<Record<string, unknown>>) ?? [];
  const petLines = pets.length
    ? pets
        .map((pet) => `<li>${escapeHtml(String(pet.name ?? pet.id))}（${escapeHtml(String(pet.display))}）</li>`)
        .join('')
    : '<li>（未读到宠物，检查配置文件）</li>';
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>pet-xiaobai</title>
<style>
  body{font:14px/1.7 "Segoe UI",system-ui,sans-serif;margin:0;padding:32px;background:#f6f8fa;color:#1f2328}
  main{max-width:720px;margin:0 auto;background:#fff;border:1px solid #d0d7de;border-radius:12px;padding:28px 32px}
  h1{font-size:20px;margin:0 0 4px} .sub{color:#656d76;margin-bottom:20px}
  h2{font-size:14px;margin:22px 0 6px} code{background:#f6f8fa;border:1px solid #d0d7de;border-radius:6px;padding:1px 6px;font-size:12px}
  ul{margin:6px 0;padding-left:20px} a{color:#0969da}
</style></head>
<body><main>
  <h1>pet-xiaobai 桌宠</h1>
  <div class="sub">版本 ${escapeHtml(String(info.version))} · 端口 ${port}</div>
  <h2>宠物</h2><ul>${petLines}</ul>
  <h2>配置文件</h2>
  <p><code>${escapeHtml(String(info.configFile))}</code></p>
  <p>改完配置后从托盘退出、重新打开应用即可生效（本模式没有「重载配置」菜单）。</p>
  <h2>AI 设置</h2>
  <p>AI 模型与密钥的配置页需要令牌，请<strong>右键桌宠 →「打开 AI 设置」</strong>，会直接打开已授权的页面。</p>
  <h2>状态</h2>
  <p><a href="/health">/health</a> · <a href="/standalone-ai/">配置页（未授权时读写会返回 403）</a></p>
</main></body></html>`;
}

/** HTML 转义：落地页拼字符串用。 */
function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch,
  );
}
