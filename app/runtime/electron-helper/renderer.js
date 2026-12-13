/**
 * 桌面 Helper 渲染端入口：配置加载、错误处理、启动装配与素材注入。
 * 依赖链（index.html 顺序加载）：shared-core.js → constants.js → sprite.js → events.js → 本文件。
 * 配置唯一来源是宿主 /config 的成品聚合（一步 fetch → S.flattenConfigPets 拍平），失败大声报错并每 5s
 * 重试，没有静默兜底。窗口 = 宠物包围盒 + 四周外扩余量，宠物移动由本页逐帧上报给主进程。
 * 不实现宠物行为与系统通知（见 sprite.js）。
 * @module pet-xiaobai/runtime/electron-helper/renderer
 */
'use strict';

// 配置（大声报错；失败 5s 重试）
function showError(message) {
  console.error('[pet-xiaobai] ' + message);
  window.__dshPetDebug.configOk = false;
  errorEl.textContent = 'pet-xiaobai 配置错误：' + message;
  errorEl.classList.add('visible');
}
function hideError() {
  errorEl.classList.remove('visible');
  errorEl.textContent = '';
}
function scheduleReboot() {
  if (bootTimer) return;
  bootTimer = setTimeout(() => {
    bootTimer = null;
    void boot();
  }, 5000);
}

/**
 * 连续启动失败次数（成功一次即清零）。首次失败多半是启动竞态：主进程不等 bridge 回调服务就绪
 * 就建窗，首帧 fetch 会打空；5s 重试就自愈，不该闪红条。持续失败才是真配置错误，照旧大声报。
 */
let bootFailures = 0;

async function loadConfig() {
  // 唯一配置入口：宿主 /config 的成品聚合（已合并并保证绝对正确），一步拉取 → 拍平，零校验零兜底
  const res = await fetch(BASE + '/config', { cache: 'no-store' });
  if (!res.ok) throw new Error(`config http ${res.status}`);
  const merged = await res.json();
  // 接口统一 200 + 实体：失败时状态码仍是 200，得看体里的 ok。
  if (merged && merged.ok === false) throw new Error('config ' + String(merged.reason ?? 'failed'));
  return {
    pets: S.flattenConfigPets(merged),
    // 拖拽抛掷物理参数（顶层全局，所有宠物共用；合并器已填内置默认）
    physics: (merged && merged.main && merged.main.physics) || S.DEFAULT_PHYSICS,
    // 抛掷锁定在当前屏幕（根字段；合并器已填内置默认 false）
    confineToScreen: (merged && merged.main && merged.main.confineToScreen) === true,
    // 点击音效开关（全局一份，只读 main 条目；合并器已填内置默认 false = 静音）
    clickSoundEnabled: (merged && merged.main && merged.main.clickSoundEnabled) === true,
    // 悬浮名字提示（全局一份，只读 main 条目；缺键按 true 处理 = 旧配置行为不变）
    nameTooltipEnabled: (merged && merged.main && merged.main.nameTooltipEnabled) !== false,
    // 字体（全局一份，合并器已填内置默认）：字体族在此注入全局变量，字号由每只宠物按自己的尺寸算
    font: (merged && merged.main && merged.main.font) || S.DEFAULT_FONT,
    // 语音：音色与音量（缺省由共享层按默认音色 / 最大音量处理）
    voiceName: (merged && merged.main && merged.main.voiceName) || '',
    // 音量只在播放入口用，缺省由共享层按最大音量处理，这里不兜 1
    voiceVolume: merged && merged.main ? merged.main.voiceVolume : undefined,
    // 唤窗口用的协议名（全局一份，只读 main 条目）：点「打开软件」/ 工作气泡时随 IPC 交给主进程。
    // 缺键传空串，由主进程按空值回落成打开站点——这里不复制默认协议名。
    revealScheme: (merged && merged.main && merged.main.revealScheme) || '',
  };
}

// 帧率埋点（M1-GATE 第四节）：webm 解码、视频合成与 requestAnimationFrame 都在本进程，
// 主进程采不到。每 FPS_WINDOW_MS 数一格 rAF：窗口被遮挡/最小化时 rAF 会被节流甚至停摆，
// 那不是「动画卡」而是「没人看」——这一格直接丢弃、不上报，否则指标会长期为 0。
// 样本经 pet:* 通道交给主进程，再由主进程转成宿主的一条 POST /fps。
const FPS_WINDOW_MS = 2000;
let fpsStarted = false;
function startFpsMeter() {
  if (fpsStarted) return;
  const bridge = window.petBridge;
  // 老版本 preload 没有这个方法：没有埋点不影响桌宠，直接不采。
  if (!bridge || typeof bridge.reportFps !== 'function') return;
  fpsStarted = true;
  let frames = 0;
  let windowStart = performance.now();
  const count = () => {
    frames += 1;
    requestAnimationFrame(count);
  };
  requestAnimationFrame(count);
  setInterval(() => {
    const now = performance.now();
    const elapsed = now - windowStart;
    if (document.visibilityState !== 'visible') {
      frames = 0;
      windowStart = now;
      return;
    }
    // setInterval 会提前触发：窗口不足一个采样周期就再等一格，避免把半格当整格。
    if (elapsed < FPS_WINDOW_MS) return;
    const fps = Math.round((frames * 1000) / elapsed);
    frames = 0;
    windowStart = now;
    // 冒烟自检（DSH_PET_SMOKE=1）直接读这里，不必再走一趟网络
    window.__dshPetDebug.fps = fps;
    bridge.reportFps(fps);
  }, FPS_WINDOW_MS);
}

// 启动（配置校验通过才建 sprite；失败大声报错 + 5s 自动重试）
async function boot() {
  try {
    const cfg = await loadConfig();
    config = cfg;
    // 语音：本窗口固定是桌面端；音色、总开关与音量直接取成品配置，不走懒加载——
    // 懒加载要等第一次播放才去拉 /config，撞上 bridge 起步竞态就永远读不到开关（读失败只试一次）。
    S.setVoiceBase(BASE);
    S.setSurface('desktop');
    S.setVoiceConfig(cfg.voiceName, cfg.voiceVolume);
    bootFailures = 0;
    hideError();
    // 字体族进 documentElement：对话窗/得分弹窗挂在 body 下、继承不到宠物根容器，只能走全局变量。
    // 必须等 /config 拉回来之后才设（字体族来自配置）。
    document.documentElement.style.setProperty('--pet-xiaobai-font-family', S.fontStackOf(cfg.font.family));
    const pets = cfg.pets.filter((p) => S.isDesktopVisible(p.display));
    if (pets.length === 0) {
      // 全部宠物只在网页显示是合法状态，不是配置错误：没有桌面宠物就表示本窗口没活儿干，
      // 安静关掉、不弹条、不重试。托盘是否还在看 main 条目的 trayEnabled，与这里无关。
      // 宿主流由 syncDesktop() 在配置变化时重建 Helper；手动流需自行重启。
      hideError();
      console.info('[pet-xiaobai] no desktop pets; closing this helper window (tray kept only if trayEnabled)');
      window.close();
      return;
    }
    // 本窗口只承载一只宠物：petIndex 由主进程按 DSH_PET_PETS 顺序注入
    const pet = pets[CONFIG.petIndex];
    if (!pet) {
      showError('petIndex=' + CONFIG.petIndex + ' 超出桌面宠物列表（共 ' + pets.length + ' 只），本窗口不创建宠物');
      scheduleReboot();
      return;
    }
    for (const s of sprites) s.dispose();
    sprites = [new PetSprite(pet)];
    window.__dshPetDebug.configOk = true;
    window.__dshPetDebug.spriteCount = sprites.length;
    for (const s of sprites) s.playIdle();
    startLoops();
    startFpsMeter();
  } catch (e) {
    const msg = '配置加载失败：' + (e && e.message ? String(e.message) : String(e));
    // 首次失败先静默（多半是启动竞态，见 bootFailures 的说明），下一次 5s 重试仍失败才报。
    bootFailures += 1;
    if (bootFailures > 1) showError(msg);
    else console.error('[pet-xiaobai] ' + msg + ' (first boot, retrying)');
    scheduleReboot();
  }
}

// 注入打字资源：气泡字体 + 点击/拖拽光标图标（与浏览器同一套素材，host 经 /pet-xiaobai/ 提供）
function injectAssets() {
  const style = document.createElement('style');
  style.textContent =
    '@font-face{font-family:"ShangshouSoftCandy";src:url("' +
    BASE +
    '/font/' +
    encodeURIComponent('上首软糖体') +
    '.ttf") format("truetype");font-display:swap;font-weight:400}' +
    '.pet-hit{cursor:url("' +
    BASE +
    '/pic/cursor-grab.png") 16 16, grab}' +
    '.pet-hit.dragging{cursor:url("' +
    BASE +
    '/pic/cursor-grabbing.png") 16 16, grabbing}';
  document.head.appendChild(style);
  // 统一右键菜单样式（与浏览器注入同一份 MENU_CSS）
  const menuStyle = document.createElement('style');
  menuStyle.textContent = S.MENU_CSS;
  document.head.appendChild(menuStyle);
  // 悬浮提示样式（与浏览器注入同一份 TOOLTIP_CSS，取代命中层上的原生 title 提示）
  const tipStyle = document.createElement('style');
  tipStyle.textContent = S.TOOLTIP_CSS;
  document.head.appendChild(tipStyle);
}

// 显示器几何变化（改分辨率/缩放、插拔屏、旋转）：主进程重算后推来，渲染端就地重挂视口与边界。
if (window.petBridge && window.petBridge.onDisplays) {
  window.petBridge.onDisplays((geo) => {
    // 变化前的视口原点必须在 applyDeskGeometry 之前取：relayout 靠它把旧视口相对坐标还原成
    // 世界坐标，否则合盖/开盖时视口原点一平移，宠物就会被误判越界。
    const prevView = { x: VIEW.x, y: VIEW.y, w: VIEW.w, h: VIEW.h };
    if (!applyDeskGeometry(geo)) return;
    for (const s of sprites) s.relayout(prevView);
  });
}

// 窗口内容区尺寸异常时按当前位置重新规整。
// 守卫：拖拽/飞行/漫游中绝不重设位置——这三种状态下位置由输入或物理驱动，而 position() 会把
// 宠物拉回 customPos。跨屏时 Windows 会因 WM_DPICHANGED 主动改窗口尺寸，不设防就会看到宠物跳回上一个落点。
//
// 第二道守卫（issue #403）：位置没变就不重发 setContentBounds。窗口骑在两块缩放不同的屏上时，
// 系统会在带内翻转 backing scale，每次翻转都发一次 resize；而 position() 会原样再发一遍同一个
// 矩形，又把翻转触发回来——一次翻转被放大成 ~17 次/秒的持续抖动。这里先比对落位，没变就跳过。
window.addEventListener('resize', () => {
  for (const s of sprites) {
    if (s.dragState.active || s.throwRef !== null || s.moveRef !== null) continue;
    s.position();
  }
});

// 1/255 alpha 修正滤镜：开关是共享常量 PET_ALPHA_FIX_ENABLED，静态样式表读不到它，
// 所以在这里把开关落成 class（样式在 index.html 的 html.pet-alpha-fix）。
if (S.PET_ALPHA_FIX_ENABLED) document.documentElement.classList.add('pet-alpha-fix');
injectAssets();
void boot();
