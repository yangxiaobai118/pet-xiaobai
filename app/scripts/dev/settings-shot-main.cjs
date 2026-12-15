/**
 * 设置页离屏截图（Electron 主进程侧）：加载一个 URL，切到指定分区，按滚动位置分段拍成 PNG。
 *
 * 由 `scripts/dev/settings-shot.mjs` 拉起，参数全走环境变量（`SETTINGS_SHOT_*`）——Electron 在
 * Windows 上对 argv 的解析出过「找不到 app」的误判，argv 只留一个脚本路径才是实测稳定的形态。
 *
 * 为什么分段而不是整页一张：离屏窗口「先量高度再 setContentSize」时 capturePage 会抛
 * `UnknownVizError`，而「另开一个超高窗口」实测加载失败（ERR_FAILED）。一次加载 + 滚动拍摄
 * 避开这两条，代价是宽页会出 2–3 张图（每张一个视口高）。
 *
 * 必须始终：窗口不显示（show:false）且渲染走离屏；拿不到截图就以非零退出码结束，不留下空文件。
 * @module pet-xiaobai/scripts/dev/settings-shot-main
 */
const { app, BrowserWindow } = require('electron');
const { appendFileSync, writeFileSync } = require('node:fs');

const url = process.env.SETTINGS_SHOT_URL ?? '';
const out = process.env.SETTINGS_SHOT_OUT ?? '';
const width = Number(process.env.SETTINGS_SHOT_WIDTH ?? '1680');
const tab = process.env.SETTINGS_SHOT_TAB ?? 'config';
/** 可选：切到「宠物」分区后再点某个条目页签（文件宠物的素材根）。 */
const entry = process.env.SETTINGS_SHOT_ENTRY ?? '';
/** 可选：切完分区/条目后再点一次「文字等于它」的按钮（验证弹窗这类交互态）。 */
const click = process.env.SETTINGS_SHOT_CLICK ?? '';
/** 第二次点击（第一步打开了确认框时用：先点「删除」，再点「确认删除」）。 */
const click2 = process.env.SETTINGS_SHOT_CLICK2 ?? '';
/** 每个分区最多拍几屏（再多也没人看，反而拖慢迭代）。 */
const MAX_PAGES = Number(process.env.SETTINGS_SHOT_PAGES ?? '3');
/** 视口高：够一屏内容，又不至于让离屏表面过大。 */
const VIEWPORT_HEIGHT = Number(process.env.SETTINGS_SHOT_HEIGHT ?? '1100');

/** 过程日志：主进程的 stdout 在某些启动方式下拿不到，失败时靠它定位。 */
function trace(line) {
  try {
    appendFileSync(out + '.log', line + '\n');
  } catch {
    /* 写不了日志不影响截图本身 */
  }
}

/** 等一会儿：页面的数据请求是异步的，拍早了只能拍到骨架。 */
const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 第 i 张图存哪儿：`x.png` → `x.png` / `x-2.png` / `x-3.png`。 */
function pagePath(index) {
  if (index === 0) return out;
  return out.replace(/\.png$/i, '') + '-' + String(index + 1) + '.png';
}

app.disableHardwareAcceleration();
trace('start url=' + url + ' out=' + out + ' width=' + width + ' tab=' + tab);

app
  .whenReady()
  .then(async () => {
    trace('ready');
    // 只开一次窗、只加载一次：切分区与滚动都在同一个页面里做（见模块头）。
    const win = new BrowserWindow({ width, height: VIEWPORT_HEIGHT, show: false, webPreferences: { offscreen: true } });
    // 页面有未保存草稿时 beforeunload 会拦关闭（真实使用里是防误关）；拍图工具必须能退出，
    // 所以忽略这次拦截（临时数据根，草稿没有保存价值）。
    win.webContents.on('will-prevent-unload', (event) => event.preventDefault());
    // 页面脚本出错时屏幕上一片空白，只有控制台说得出原因——拍图工具必须把它带进日志。
    win.webContents.on('console-message', (_event, level, message) => {
      if (level >= 2) trace('console[' + String(level) + '] ' + String(message));
    });
    win.webContents.on('render-process-gone', (_event, details) => trace('render-gone ' + JSON.stringify(details)));
    await win.loadURL(url);
    await settle(1500);

    const metrics = await win.webContents.executeJavaScript(
      `(async () => {
        const cell = document.querySelector('[data-tab=${JSON.stringify(tab)}]');
        if (cell) cell.click();
        await new Promise((resolve) => setTimeout(resolve, 900));
        const entry = ${JSON.stringify(entry)};
        if (entry) {
          const wanted = Array.prototype.find.call(
            document.querySelectorAll('#pet-cards .tab'),
            (node) => node.textContent === entry,
          );
          if (wanted) wanted.click();
          await new Promise((resolve) => setTimeout(resolve, 700));
        }
        const click = ${JSON.stringify(click)};
        if (click) {
          const target =
            click.startsWith('#') || click.startsWith('.')
              ? document.querySelector(click)
              : Array.prototype.find.call(
                  document.querySelectorAll('button,summary'),
                  (node) => node.textContent === click || node.getAttribute('aria-label') === click,
                );
          if (target) target.click();
          await new Promise((resolve) => setTimeout(resolve, 900));
        }
        const click2 = ${JSON.stringify(click2)};
        if (click2) {
          const target = Array.prototype.find.call(
            document.querySelectorAll('button'),
            (node) => node.textContent === click2 || node.getAttribute('aria-label') === click2,
          );
          if (target) target.click();
          await new Promise((resolve) => setTimeout(resolve, 900));
        }
        const panel = document.getElementById('panel-' + ${JSON.stringify(tab)});
        const scroll = panel ? panel.querySelector('.scroll') : null;
        const host = scroll || document.scrollingElement;
        return { scrollHeight: host.scrollHeight, clientHeight: host.clientHeight };
      })()`,
      true,
    );
    trace('metrics ' + JSON.stringify(metrics));

    const total = Math.ceil((Number(metrics.scrollHeight) || 0) / Math.max(1, Number(metrics.clientHeight) || 1));
    const pages = Math.max(1, Math.min(Number.isFinite(MAX_PAGES) ? MAX_PAGES : 3, total || 1));
    trace('pages=' + String(pages));

    const written = [];
    for (let index = 0; index < pages; index += 1) {
      await win.webContents.executeJavaScript(
        `(() => {
          const panel = document.getElementById('panel-' + ${JSON.stringify(tab)});
          const scroll = panel ? panel.querySelector('.scroll') : null;
          const host = scroll || document.scrollingElement;
          host.scrollTop = ${String(index)} * (host.clientHeight || 0);
          return host.scrollTop;
        })()`,
        true,
      );
      await settle(350);
      const image = await win.capturePage();
      const png = image.toPNG();
      if (png.length === 0) throw new Error('第 ' + String(index + 1) + ' 屏是空的');
      const file = pagePath(index);
      writeFileSync(file, png);
      written.push({ file, bytes: png.length });
      trace('wrote ' + file + ' bytes=' + String(png.length));
    }
    console.log(JSON.stringify({ width, height: VIEWPORT_HEIGHT, pages: written }));
    app.quit();
  })
  .catch((error) => {
    trace('ERR ' + (error instanceof Error ? error.message : String(error)));
    console.error('[settings-shot] ' + (error instanceof Error ? error.message : String(error)));
    app.exit(1);
  });
