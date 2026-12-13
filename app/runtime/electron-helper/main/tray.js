'use strict';
/**
 * 系统托盘：桌面模式的显示开关、配置存放位置、「开机自启」与「退出」入口。
 *
 * 托盘是桌面模式唯一不进浏览器的入口——某只宠物改成 web/none 后窗口与右键菜单一起消失，
 * 只有托盘还能把它切回来。菜单是静态的：切换 display 后宿主会重启本进程，新进程按新配置重建。
 * 配置位置只对独立模式开放：DSH 内的插件不设 DSH_PET_LOCAL_DATA_DIR，这一项因此不出现。
 * 「配置存到程序目录」是**切换存放位置**（下次启动生效，独立应用会自己重启），不是「打开配置」；
 * 想找配置文件用旁边的「打开配置文件夹」。
 * @module pet-xiaobai/runtime/electron-helper/main/tray
 */

const path = require('node:path');
const fs = require('node:fs');
const autostart = require('./autostart.js');

/**
 * 造托盘能力。
 *
 * @param deps.app - Electron app（退出）。
 * @param deps.Tray - Electron Tray 构造器。
 * @param deps.Menu - Electron Menu（模板 → 菜单）。
 * @param deps.nativeImage - Electron nativeImage（图标）。
 * @param deps.hostRequest - 与宿主通信（读配置、改 display、请求退出）。
 * @param deps.callbackUrl - bridge 回调地址（建托盘前要等它就绪）。
 * @param deps.isBridge - 是否由宿主以 bridge 模式拉起。
 * @param deps.appMode - 是否同进程应用模式。
 * @param deps.petRoute - 宠物路由前缀。
 * @param deps.platform - 托盘平台差异（tray-platform.js 的判定结果）。
 * @param deps.helperDir - runtime/electron-helper 的绝对目录（图标在包的 assets/ 下）。
 * @param deps.shell - Electron shell（openPath 打开配置文件夹）。
 */
function createTray({
  app,
  Tray,
  Menu,
  nativeImage,
  shell,
  hostRequest,
  callbackUrl,
  isBridge,
  appMode,
  petRoute,
  platform,
  helperDir,
}) {
  const isDesktopDisplay = (display) => display === 'desktop' || display === 'both';

  /** 翻转「桌面位」：both↔web、desktop↔none——浏览器位保持不动，因此不制造新的单向门 */
  const toggleDisplay = (display) =>
    display === 'both' ? 'web' : display === 'web' ? 'both' : display === 'desktop' ? 'none' : 'desktop';

  let tray = null;

  // 本地数据目录由宿主按程序根算好后经环境变量传来；没设说明当前形态不提供切换（DSH 内的插件）。
  const localDataDir = process.env.DSH_PET_LOCAL_DATA_DIR || '';
  // 本次生效的数据根与「切回用户目录」时的目标：都由宿主注入，这里不猜路径。
  const currentDataRoot = process.env.DSH_PET_DATA_DIR || '';
  const productDataRoot = process.env.DSH_PET_PRODUCT_DATA_DIR || '';
  /** 切换后留给下次启动的提示文件：重启杀掉当前进程，气泡只能等新实例起来再弹。 */
  const SWITCH_NOTICE = '.switch-notice';
  // 标记存在即本地配置启用；开关没有第二份状态。
  const dataLocationMarker = localDataDir ? path.join(localDataDir, '.enabled') : '';

  /**
   * 切换配置位置：只增删标记，不动任何数据。
   *
   * 与桌宠显示开关同一套交互——写完配置由进程重启生效，不额外弹窗打断用户。
   * 同进程应用模式可以自己重开；bridge 模式由宿主拉起，无权重启宿主，只能等下次启动。
   */
  async function toggleDataLocation() {
    if (!dataLocationMarker) return;
    const enabling = !fs.existsSync(dataLocationMarker);
    const nextRoot = enabling ? localDataDir : productDataRoot;
    try {
      if (enabling) {
        fs.mkdirSync(localDataDir, { recursive: true });
        fs.writeFileSync(dataLocationMarker, '', 'utf8');
      } else {
        fs.rmSync(dataLocationMarker, { force: true });
      }
    } catch (e) {
      console.error(
        '[pet-xiaobai-desktop-helper] data location switch failed:',
        String(e && e.message ? e.message : e),
      );
      return;
    }
    // 切换是「下次启动按新目录跑」：把提示写进新目录，等重启后的实例弹气泡说明。
    if (nextRoot) {
      try {
        fs.mkdirSync(nextRoot, { recursive: true });
        fs.writeFileSync(
          path.join(nextRoot, SWITCH_NOTICE),
          (enabling ? '配置已切到程序目录：' : '配置已切回用户目录：') + nextRoot,
          'utf8',
        );
      } catch (e) {
        console.error(
          '[pet-xiaobai-desktop-helper] write switch notice failed:',
          String(e && e.message ? e.message : e),
        );
      }
    }
    if (appMode) {
      app.relaunch();
      app.exit(0);
      return;
    }
    await refreshTray();
  }

  /** 打开当前生效的数据根：托盘里的「打开配置文件夹」。 */
  async function openDataFolder() {
    if (!currentDataRoot || !shell) return;
    try {
      fs.mkdirSync(currentDataRoot, { recursive: true });
      const error = await shell.openPath(currentDataRoot);
      if (error) console.error('[pet-xiaobai-desktop-helper] open data folder failed:', String(error));
    } catch (e) {
      console.error('[pet-xiaobai-desktop-helper] open data folder failed:', String(e && e.message ? e.message : e));
    }
  }

  /** 弹一条托盘气泡（Windows 支持；别的平台没有就安静跳过）。 */
  function showBalloon(title, content) {
    if (!tray) return;
    try {
      if (typeof tray.displayBalloon !== 'function') return;
      const icon = balloonIcon();
      tray.displayBalloon(icon === undefined ? { title, content } : { title, content, icon });
    } catch (e) {
      console.error('[pet-xiaobai-desktop-helper] tray balloon failed:', String(e && e.message ? e.message : e));
    }
  }

  /** 若上一个实例留下了切换提示，起托盘后说明一次并删掉。 */
  function announceSwitch() {
    if (!tray || !currentDataRoot) return;
    const file = path.join(currentDataRoot, SWITCH_NOTICE);
    let text = '';
    try {
      if (!fs.existsSync(file)) return;
      text = fs.readFileSync(file, 'utf8').trim();
      fs.rmSync(file, { force: true });
    } catch (e) {
      console.error('[pet-xiaobai-desktop-helper] read switch notice failed:', String(e && e.message ? e.message : e));
      return;
    }
    showBalloon('配置位置已切换', text || '现在使用：' + currentDataRoot);
  }

  /** 写回某只宠物的 display：宿主写完配置会重启本进程，响应可能永远不回（同 sprite.js 的 setPetDisplay） */
  function traySetPetDisplay(id, display) {
    hostRequest('POST', petRoute + '/pet-display', JSON.stringify({ id, display })).catch((e) => {
      console.error('[pet-xiaobai-desktop-helper] tray pet-display failed:', String(e && e.message ? e.message : e));
    });
  }

  /** 托盘图标：包内 logo 缩到 16×16（macOS 要模板图，否则深色菜单栏下看不见） */
  function trayIcon() {
    const file = path.join(helperDir, '..', '..', 'assets', 'logo.png');
    let img = nativeImage.createFromPath(file);
    if (img.isEmpty()) {
      // 读不到图标 = 托盘不可见但菜单逻辑照跑，最难查的一种坏法：必须留下能定位的日志
      console.error('[pet-xiaobai-desktop-helper] tray icon missing or unreadable: ' + file);
      return img;
    }
    img = img.resize({ width: 16, height: 16 });
    if (platform.templateImage) img.setTemplateImage(true);
    return img;
  }

  /**
   * 气泡图标：单独给一张 64×64。
   *
   * 托盘图是 16×16（Windows 通知区就那么大），系统会把它放大到气泡里，糊成一块；
   * 素材本身是 256×256，直接缩到 64 给通知用，清晰度才够。
   */
  function balloonIcon() {
    const file = path.join(helperDir, '..', '..', 'assets', 'logo.png');
    const img = nativeImage.createFromPath(file);
    if (img.isEmpty()) return undefined;
    return img.resize({ width: 64, height: 64 });
  }

  /**
   * 托盘「退出」是否该出现。
   *
   * 独立应用与手动 start-desktop 流可以自己 app.quit()；isBridge 下本进程由宿主拉起，
   * 自己退会被当成崩溃按退避重启，必须先问宿主（GET /quit 的 canQuit）。
   * @returns 可以自己退出时为 true；探测失败按不支持处理，菜单项因此不出现。
   */
  async function canQuitSelf() {
    if (appMode || !isBridge) return true;
    try {
      return JSON.parse((await hostRequest('GET', petRoute + '/quit')).body || '{}').canQuit === true;
    } catch (e) {
      console.error(
        '[pet-xiaobai-desktop-helper] quit capability probe failed:',
        String(e && e.message ? e.message : e),
      );
      return false;
    }
  }

  // Linux 没有 Electron 登录项实现，自启落在 XDG autostart 目录的一个 .desktop 里；
  // 其余平台仍用系统登录项。两边的读法都只认系统现状，不另存一份开关状态。
  const usesAutostartFile = process.platform === 'linux';

  /** 读系统里的自启状态：系统是唯一真源，不另存配置文件。 */
  function isAutostartOn() {
    if (usesAutostartFile) return autostart.isEnabled();
    try {
      return app.getLoginItemSettings().openAtLogin === true;
    } catch (e) {
      console.error('[pet-xiaobai-desktop-helper] read login item failed:', String(e && e.message ? e.message : e));
      return false;
    }
  }

  /**
   * 翻转自启后重建菜单。
   *
   * 成败都以系统回读为准：写失败时菜单显示原值，不假装已经打开。
   */
  async function toggleAutostart() {
    if (usesAutostartFile) {
      try {
        autostart.setEnabled(!isAutostartOn());
      } catch (e) {
        console.error(
          '[pet-xiaobai-desktop-helper] write autostart entry failed:',
          String(e && e.message ? e.message : e),
        );
      }
      await refreshTray();
      return;
    }
    try {
      app.setLoginItemSettings({ openAtLogin: !isAutostartOn() });
    } catch (e) {
      console.error('[pet-xiaobai-desktop-helper] set login item failed:', String(e && e.message ? e.message : e));
    }
    await refreshTray();
  }

  /**
   * 按当前配置拼托盘菜单；返回 null 表示此时不该有托盘（开关关掉 / 配置里没有宠物）。
   *
   * 独立成函数是为了应用模式的重建：那边改 display 只重建窗口、不重启进程，
   * 勾选状态得靠这里重读一次刷新，否则菜单和配置对不上。
   */
  async function buildMenu() {
    const resp = await hostRequest('GET', petRoute + '/config');
    const merged = JSON.parse(resp.body || '{}');
    // 托盘开关（main 条目的 trayEnabled）：只有显式 false 才不建，缺失或写坏时保持建，
    // 免得一份老配置或一个错值让托盘无声消失。与下面的 pets 取自同一份成品配置。
    if (merged && merged.main && merged.main.trayEnabled === false) return null;
    // 成品聚合的形状是 { <条目>: <整份配置文档> }：顶层键不是宠物，宠物在各条目的 pets 数组里
    // （与渲染端同一契约）。托盘只要 id/name/display，所以不吹条目级字段。
    const pets = Object.values(merged)
      .flatMap((conf) => (conf && Array.isArray(conf.pets) ? conf.pets : []))
      .map((pet) => ({
        id: String((pet && pet.id) || ''),
        name: String((pet && pet.name) || '').trim(), // host 已保证 name 缺失时回落 id
        display: String((pet && pet.display) || ''),
      }))
      .filter((pet) => pet.id);
    if (!pets.length) return null; // 配置里没有任何宠物：没有可切换的对象，不建托盘
    const canQuit = await canQuitSelf();
    // 只给独立应用：bridge 下 helper 由宿主拉起，自己起来会被存活检查判死。
    // 三个平台都有自己的落地方式：win/mac 用系统登录项，Linux 用 XDG autostart 条目。
    const canAutostart =
      appMode &&
      !isBridge &&
      (process.platform === 'linux' || process.platform === 'win32' || process.platform === 'darwin');
    const quitApp = () => {
      if (!isBridge || appMode) {
        app.quit();
        return;
      }
      // 交给宿主停机：它会先停本进程再退，所以这条请求不用等结果
      hostRequest('POST', petRoute + '/quit').catch((e) => {
        console.error('[pet-xiaobai-desktop-helper] tray quit failed:', String(e && e.message ? e.message : e));
      });
    };
    // 宠物勾选是「每只宠物显示在哪」，自启与退出是应用级动作：靠一条分隔线把两类分开，
    // 免得「开机自启」看起来像某只宠物的属性。
    const appItems = [
      ...(dataLocationMarker
        ? [
            {
              label: '打开配置文件夹',
              click: () => void openDataFolder(),
            },
            {
              label: '配置存到程序目录（便携模式）',
              type: 'checkbox',
              checked: fs.existsSync(dataLocationMarker),
              click: () => void toggleDataLocation(),
            },
          ]
        : []),
      ...(canAutostart
        ? [
            {
              label: '开机自启',
              type: 'checkbox',
              checked: isAutostartOn(),
              click: () => void toggleAutostart(),
            },
          ]
        : []),
      ...(canQuit ? [{ label: '退出', click: quitApp }] : []),
    ];
    return Menu.buildFromTemplate([
      ...pets.map((pet) => ({
        label: pet.name || pet.id,
        type: 'checkbox',
        checked: isDesktopDisplay(pet.display),
        click: () => traySetPetDisplay(pet.id, toggleDisplay(pet.display)),
      })),
      ...(appItems.length ? [{ type: 'separator' }, ...appItems] : []),
    ]);
  }

  /**
   * 建托盘：列出配置里全部宠物（含 display 为 web/none 的——它们当前勾是空的，点一下就能送回来，
   * 这是托盘相对宠物右键菜单的增量）。勾 = 当前 display 含 desktop/both。
   */
  async function startTray() {
    try {
      // 请求行要携带回调 URL，而端口在 startBridgeCallback 的 listen 回调里才有值（最多等 2s）
      for (let i = 0; isBridge && !callbackUrl() && i < 100; i += 1) {
        await new Promise((r) => setTimeout(r, 20));
      }
      const menu = await buildMenu();
      if (menu === null) return;
      tray = new Tray(trayIcon());
      // 提示里带上当前数据根：通知被系统静音时，悬停托盘也能看到「配置在哪」。
      tray.setToolTip('pet-xiaobai 桌面宠物' + (currentDataRoot ? ' · 配置：' + currentDataRoot : ''));
      tray.setContextMenu(menu);
      // Windows 上 setContextMenu 只接管右键，左键默认什么都不做（macOS 相反：左键即弹菜单）
      if (platform.leftClickPopsMenu) tray.on('click', () => tray.popUpContextMenu());
      announceSwitch();
    } catch (e) {
      console.error('[pet-xiaobai-desktop-helper] tray init failed:', String(e && e.message ? e.message : e));
    }
  }

  /** 重读配置并刷新菜单勾选；没建托盘时什么都不做（应用模式重建窗口后调用）。 */
  async function refreshTray() {
    if (!tray) return;
    try {
      const menu = await buildMenu();
      if (menu !== null) tray.setContextMenu(menu);
    } catch (e) {
      console.error('[pet-xiaobai-desktop-helper] tray refresh failed:', String(e && e.message ? e.message : e));
    }
  }

  return {
    start: startTray,
    refresh: refreshTray,
    exists: () => tray !== null,
    destroy() {
      if (!tray) return;
      try {
        tray.destroy();
      } catch (e) {
        console.error('[pet-xiaobai-desktop-helper] tray destroy failed:', String(e && e.message ? e.message : e));
      }
      tray = null;
    },
  };
}

module.exports = { createTray };
