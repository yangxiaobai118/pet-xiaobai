/**
 * 托盘「打开配置文件夹 / 配置存到程序目录（便携模式）」的契约。
 *
 * 被测模块是 runtime 侧 CommonJS，直接加载真实实现，只把 Electron 的 Tray/Menu/shell/app 换成假对象；
 * 数据目录用临时目录，绝不碰真实用户数据。
 * 跑法：node --test scripts/tests/tray-data-location.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { createTray } = require('../../runtime/electron-helper/main/tray.js');

/** 托盘图标的假实现（不读真实素材）。 */
const nativeImage = {
  createFromPath: () => ({
    isEmpty: () => false,
    resize: (size) => ({ resizedTo: size, setTemplateImage() {} }),
  }),
};

/** 一次托盘环境：假 app / Tray / Menu / shell + 临时数据根。 */
function harness({ appMode = true, marker = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'pet-xiaobai-tray-'));
  const local = join(root, 'local');
  const product = join(root, 'product');
  const app = {
    relaunched: 0,
    exits: [],
    relaunch() {
      app.relaunched += 1;
    },
    exit(code) {
      app.exits.push(code);
    },
    quit() {},
    getLoginItemSettings: () => ({ openAtLogin: false }),
  };
  const opened = [];
  const balloons = [];
  class Tray {
    constructor() {
      this.menu = null;
    }
    setToolTip() {}
    setContextMenu(menu) {
      this.menu = menu;
    }
    on() {}
    popUpContextMenu() {}
    destroy() {}
    displayBalloon(balloon) {
      balloons.push(balloon);
    }
  }
  const menus = [];
  const Menu = {
    buildFromTemplate(template) {
      menus.push(template);
      return template;
    },
  };
  const shell = {
    async openPath(target) {
      opened.push(target);
      return '';
    },
  };
  const hostRequest = async () => ({
    body: JSON.stringify({
      main: { trayEnabled: true, pets: [{ id: 'main', name: '小女仆', display: 'both' }] },
    }),
  });
  if (marker) {
    // 开关状态只认标记文件：先建出来表示「已启用程序目录」。
    mkdirSync(local, { recursive: true });
    writeFileSync(join(local, '.enabled'), '', 'utf8');
  }
  process.env.DSH_PET_LOCAL_DATA_DIR = local;
  process.env.DSH_PET_DATA_DIR = marker ? local : product;
  process.env.DSH_PET_PRODUCT_DATA_DIR = product;
  const tray = createTray({
    app,
    Tray,
    Menu,
    nativeImage,
    shell,
    hostRequest,
    callbackUrl: () => '',
    isBridge: false,
    appMode,
    petRoute: '/pet-xiaobai',
    platform: { leftClickPopsMenu: true, templateImage: false },
    helperDir: join(root, 'helper'),
  });
  return {
    root,
    local,
    product,
    app,
    opened,
    balloons,
    menus,
    tray,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** 从最近一次构建的菜单里按标题找项。 */
function itemOf(h, label) {
  const menu = h.menus[h.menus.length - 1];
  return menu.find((one) => one.label === label);
}

test('托盘菜单：有「打开配置文件夹」，开关叫「配置存到程序目录（便携模式）」', async () => {
  const h = harness();
  try {
    await h.tray.start();
    assert.ok(itemOf(h, '打开配置文件夹'), '打开配置文件夹');
    assert.ok(itemOf(h, '配置存到程序目录（便携模式）'), '新名字说清是切换存放位置');
    assert.equal(itemOf(h, '本地配置'), undefined, '旧名字不再出现');
  } finally {
    h.cleanup();
  }
});

test('打开配置文件夹：打开当前生效的数据根（没有就先建出来）', async () => {
  const h = harness();
  try {
    await h.tray.start();
    itemOf(h, '打开配置文件夹').click();
    await new Promise((done) => setTimeout(done, 10));
    assert.deepEqual(h.opened, [h.product]);
    assert.equal(existsSync(h.product), true);
  } finally {
    h.cleanup();
  }
});

test('切到程序目录：建标记、把提示留给新实例、独立应用自己重启', async () => {
  const h = harness({ appMode: true });
  try {
    await h.tray.start();
    itemOf(h, '配置存到程序目录（便携模式）').click();
    await new Promise((done) => setTimeout(done, 10));
    assert.equal(existsSync(join(h.local, '.enabled')), true, '标记即状态');
    const notice = readFileSync(join(h.local, '.switch-notice'), 'utf8');
    assert.match(notice, /程序目录/);
    assert.equal(h.app.relaunched, 1, '独立应用重启生效');
    assert.deepEqual(h.app.exits, [0]);
  } finally {
    h.cleanup();
  }
});

test('切回用户目录：删标记、提示写回用户目录', async () => {
  const h = harness({ marker: true });
  try {
    await h.tray.start();
    const toggle = itemOf(h, '配置存到程序目录（便携模式）');
    assert.equal(toggle.checked, true, '已启用时勾上');
    toggle.click();
    await new Promise((done) => setTimeout(done, 10));
    assert.equal(existsSync(join(h.local, '.enabled')), false);
    const notice = readFileSync(join(h.product, '.switch-notice'), 'utf8');
    assert.match(notice, /用户目录/);
  } finally {
    h.cleanup();
  }
});

test('切换提示：新实例起来后弹一次气泡并删掉提示文件', async () => {
  const h = harness();
  try {
    mkdirSync(h.product, { recursive: true });
    writeFileSync(join(h.product, '.switch-notice'), '配置已切到程序目录：X', 'utf8');
    await h.tray.start();
    assert.equal(h.balloons.length, 1);
    assert.match(h.balloons[0].content, /程序目录/);
    // 气泡图标走 64×64，别拿 16×16 的托盘图去放大（用户看到的就是模糊）。
    assert.deepEqual(h.balloons[0].icon.resizedTo, { width: 64, height: 64 });
    assert.equal(existsSync(join(h.product, '.switch-notice')), false, '只提示一次');
  } finally {
    h.cleanup();
  }
});
