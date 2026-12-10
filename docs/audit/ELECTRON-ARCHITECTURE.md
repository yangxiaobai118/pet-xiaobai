# dsh-pet Electron 架构审计（ELECTRON-ARCHITECTURE）

审计对象：本机克隆 `<REPO_ROOT>`（上游 `PC2005-cloud/dsh-pet`），HEAD = `7446334cdb0293a8c3889bde5f57e6da02169c69`，提交日期 2026-12-10；包根 `dsh-pet/`。Electron 版本固定 `45.5.0`（`dsh-pet/electron-builder.yml:42`、`dsh-pet/scripts/ensure-electron.mjs:19`）。
审计日期：2026-12-11。
审计方法：只读源码 + 引用关系核对（`read` / `glob` / `grep`），未启动应用、未运行测试；所有结论标注仓库相对路径与行号，无法从源码判定的一律写「待人工确认」。

## 1. 进程模型

三种运行形态，进程拓扑不同，共用同一份桌面 Helper（`dsh-pet/runtime/electron-helper/main.js`，CJS，见 `dsh-pet/runtime/electron-helper/package.json:1-7`）：

**形态 A：DSH 插件 + 双进程（`dsh web` / 桌面应用宿主内）**
- 宿主半侧（`lib/index.js`，Cordis 插件）用 `child_process.spawn` 拉起 Electron 子进程执行 `runtime/electron-helper/main.js`；spawn 是唯一入口，环境经 `helperSpawnEnv()` 构造，会删掉 `ELECTRON_RUN_AS_NODE`、注入 `DSH_PET_HOST_PID` 与每次新生成的 `DSH_PET_CALLBACK_TOKEN`（`dsh-pet/src/host/helper/child.ts:163-178`）。
- 父子通道是 **bridge 模式**（`DSH_PET_BRIDGE=1` 时）：渲染端每个请求写成一行 JSON 到子进程 stdout 上送，宿主应答不走近 0 号管道（Electron 主进程在 Windows 上收不到 piped stdin），改由 Helper 开 `127.0.0.1` 随机端口 HTTP 回调，按 id 唤醒等待中的请求（`dsh-pet/runtime/electron-helper/main.js:199-202`、`dsh-pet/runtime/electron-helper/main/bridge.js:1-8`、`41-45`）。
- 自定义 scheme `dsh-pet-bridge` 承担渲染端全部请求，注册为 `standard/secure/supportFetchAPI/stream/bypassCSP/corsEnabled`（`main.js:184-196`）。

**形态 B：独立应用 / 打包绿色包（单进程）**
- 一个 Electron 进程里同时装「本机 HTTP 服务 + 插件宿主半边 + 桌面 Helper」：`src/app/main.ts` 先 `startRouter()` 拿到端口，再 `apply(context.ctx)`，最后 `createRequire(...)(helperMain)` 把 Helper 同进程加载（`dsh-pet/src/app/main.ts:152-197`）。
- 同进程模式靠环境变量约定：`DSH_PET_IN_PROCESS=1`、`DSH_PET_APP_MODE=1`、`DSH_PET_OPEN_TARGET=standalone`，并**删除** `DSH_PET_HOST_PID`（同进程里设了会自己杀自己，`src/app/main.ts:159-168`）。Helper 侧据此注册同进程重建钩子 `globalThis.__dshPetRebuildUi`（`main.js:265-271`）。
- 该形态下渲染端不再走 bridge：`BASE = ORIGIN + '/dsh-pet-7340'`（HTTP 直连本机服务，`dsh-pet/runtime/electron-helper/constants.js:167-169`）。

**形态 C：DPI 探测臂**
- 打包应用的真正入口是 `runtime/bootstrap.mjs`（`electron-builder.yml:16-19` 的 `extraMetadata.main`）：按 `DSH_PET_DPI_PROBE === '1'` 分叉——探测臂 `require('./electron-helper/main.js')`，应用臂 `await import('../lib/app.js')`；任何异常都写一行 stderr 后 `exit(1)`（打包应用无控制台，否则只剩「双击没反应」，`dsh-pet/runtime/bootstrap.mjs:13-28`）。
- **为什么 main 不能直接指向 `lib/app.js`：** 探测子进程是用 `process.execPath` 重新拉起同一份入口并带 `--dsh-pet-dpi-probe` 的（`dsh-pet/runtime/electron-helper/main/dpi.js:106`、`153`）。若入口是 `lib/app.js`，探测进程会先执行 `requestSingleInstanceLock()` 并被父进程持有的锁挡掉、直接 `app.exit(0)`（`src/app/main.ts:94-99`），拿不到 `dsh-pet-primary-scale:` 那一行输出，父进程只能空等超时。`bootstrap.mjs` 把分叉提前到 `lib/app.js` 被求值之前，正是为了这条路（`electron-builder.yml:16-19` 的注释与 `main.js:273-279` 的探测臂一致）。

**preload**
- 每个宠物窗口一个 preload：`runtime/electron-helper/preload.js`，只做 IPC 转发、不持状态、不做判定（`preload.js:1-9`）。`ipcRenderer` 在整个 `runtime/` 里只出现在这一个文件（grep 实测），渲染端脚本通过 `window.petBridge` 访问。

**renderer**
- `runtime/electron-helper/index.html` 以**经典 script** 依次加载 `shared-core.js`（`src/shared` 的 iife，挂 `window.PetShared`）、`constants.js`、`sprite.js`、`sprite/*.js`、`events.js`、`renderer.js`（`index.html:443-455`）。用经典脚本而非 ESM 的原因是 `file://` 页面加载 ES module 受 CORS 限制（`scripts/build-desktop-core.mjs:1-8`、`index.html:440`）。
- 页面由 `win.loadFile(..., { query })` 加载本地文件，首帧几何通过 URL query 注入（`windows.js:375`、`383-406`）。

**utilityProcess / child_process 使用情况**
- `utilityProcess`：**未使用**（全仓 `grep utilityProcess` 无命中，`src` 与 `runtime` 均为零）。
- `child_process`：三处用途——① `main/dpi.js` 重拉自身做 DPI 探测（`dpi.js:12`、`106`、`153`）；② `linux-activate.js` 调 `wmctrl`/KWin 脚本把浏览器提到前台（`linux-activate.js:11`、`174`、`234`）；③ 宿主侧 `src/host/helper/child.ts:167` 拉起 Electron Helper，另有 `src/host/reveal.ts:105` 拉起宿主自身用于「叫回窗口」。
- 插件逻辑、素材、UI **全部在同一进程/同一渲染进程内**，没有按插件或按任务的隔离进程。

## 2. 窗口与桌宠窗口能力

窗口创建集中在一个装配函数里，`runtime/electron-helper/main/windows.js`：

| 模块 | 职责（依据） |
| --- | --- |
| `main/windows.js` | 每只宠物一个 `BrowserWindow`；窗口表与按窗口索引的 8 张状态表（`lastRequestedBounds`、`winBounds`、`lastShapeKey`、`winMargins`、`windowIgnore`、`inputBusy`、`inputRegions`、`offBodyMs`、`lastPointerZone`、`petStates`）由本模块独占（`windows.js:48-73`、`438-452`）；整窗穿透镜像的唯一出口 `setWindowIgnore`（`145-152`）；两条实时泵（穿透兜底 60ms、置顶看门狗）随窗口生命周期起停（`242-286`、`357-374`）；宠物碰撞站场 16ms 合并广播（`75-103`）；任务栏持续摘除（`211-232`） |
| `main/dpi.js` | 主屏缩放探测与缓存、强制缩放开关、渲染端 `scale` 换算、光标位置（`dpi.js:1-9`）。探测子进程复用同一份 `main.js` 与 `mainPath`（`21`）；启动优先读缓存，运行期由 displays 自查纠正（`32-40`） |
| `main/displays.js` | 显示器热更新：分辨率/缩放/插拔/旋转事件去抖后重算几何并 `pet:displays` 推给所有窗口（`displays.js:23-40`、`64`）；线性化生效时 screen API 只报被强制的值，真实主屏缩放需另起子进程问，建窗后 1500ms 自查一次、不一致则回写缓存并重建窗口（`11-13`、`32-40`） |
| `main/tray.js` | 系统托盘：桌面显示开关（web/none/desktop/both）、配置存放位置（仅独立模式）、开机自启、退出（`tray.js:1-9`）；菜单静态，切换 display 由宿主重启本进程重建（`6-7`） |
| `topmost-watchdog.js` | 置顶看门狗：`WS_EX_TOPMOST` 只是样式位，点击穿透的读-改-写会把位写回来，故按节拍重钉（`topmost-watchdog.js:1-8`）；节拍 1000ms、最小重钉间隔 5000ms（`13`、`16`）；层级 darwin=`floating`、其余 `screen-saver`（`19-21`）。**总开关当前为 `false`**（`29`），Timer 仍按节拍空转但一次 `SetWindowPos` 都不发 |
| `taskbar-watchdog.js` | 任务栏看门狗：Windows 的 `skipTaskbar` 只是一次 `DeleteTab`，explorer 重建任务栏后按钮会回来，故每 3000ms 重摘一次（`taskbar-watchdog.js:1-15`）；仅 Windows 生效，默认开启，`DSH_PET_TASKBAR_WATCHDOG=0/false` 关闭（`24-36`） |
| `host-liveness.js` | 宿主存活判定：每 2000ms `kill(pid, 0)`，只有 `ESRCH` 判死，`EPERM` 一律当活（`host-liveness.js:13`、`33-41`）；`EPIPE`/`ERR_STREAM_DESTROYED` 同样视为宿主已死（`43-45`，装配在 `main.js:104-109`） |
| 其它 | `main/autostart.js`（托盘「开机自启」，被 `tray.js:13` 引入）、`main/user-data.js`（受限令牌下 userData 不可写时回退，`main.js:114-127`）、`main/smoke.js`（`DSH_PET_SMOKE=1` 冒烟截图，`main.js:328-335`）、`main/bridge.js`（父子通道）、`x11-pointer.js`/`x11-taskbar.js`/`linux-activate.js`（Linux X11 能力）、`desktop-geometry.js`（逐屏几何汇总）、`pointer-target.js`（命中与穿透判定）、`range.js`（bridge 模式下按 Range 读素材文件） |

窗口参数（`windows.js:289-317`）：`transparent: true`、`frame: false`、`alwaysOnTop: true`、`skipTaskbar: true`、`resizable: false`、`hasShadow: false`、`focusable: true`、`enableLargerThanScreen: true`、`useContentSize: true`、`show: false`。显示走 `showInactive()`（`347-356`），另有 400ms 兜底显示以覆盖 `paintWhenInitiallyHidden: false` 时首帧不产出的情况。Windows 上主动关硬件加速（DWM 下透明分层窗口拖拽黑边），并在未设 `DSH_PET_GPU_SANDBOX=1` 时加 `--disable-gpu-sandbox`（虚拟显示器/远程桌面下 GPU 沙箱反复崩，`main.js:141-151`）。

## 3. IPC 面

渲染端可触达的全部通道 = `preload.js` 暴露的 13 个方法，其中 **9 条是渲染端→主进程**（8 条 `send` + 1 条 `invoke`），4 条是主进程→渲染端推送。

| 通道 | 方向 | 参数 | 主进程校验（`main/ipc.js`） | 缺口 |
| --- | --- | --- | --- | --- |
| `pet:set-bounds` | renderer→main `send` | `{x,y,width,height,boxX,boxY,size,bottomPad,vx,vy,marginL,marginT}`（`preload.js:17-31`） | `Number.isFinite` 只校验 x/y/width/height（`ipc.js:26-30`）；其他字段各自 `Number.isFinite` 后回落旧值（`43-73`）；去重比较上一次请求值而非回读值（`31-40`） | 无显示器范围钳制、无频率限制（逐帧）、无发送方来源校验；`rect` 直接喂 `setContentBounds` |
| `pet:set-interactive` | renderer→main `send` | `boolean` | 真值时按真实光标 + 控件矩形重新裁定 `decideWindowIgnore`，否则整窗穿透（`ipc.js:92-110`） | 只信渲染端上报；无来源校验 |
| `pet:input-busy` | renderer→main `send` | `boolean` | 只存标记，不直接翻窗口，唯一出口仍是 `setWindowIgnore`（`ipc.js:112-119`） | 无来源校验；无超时自愈（依赖渲染端发 `false`） |
| `pet:input-regions` | renderer→main `send` | `{dragging, rects:[{x,y,width,height}]}` | `Array.isArray(rects)` + 每项四值有限且宽高 > 0（`ipc.js:121-129`） | 无矩形数量上限、无窗口内越界裁剪、无来源校验 |
| `pet:request-keyboard-focus` | renderer→main `send` | 无 | 未聚焦且未销毁才 `win.focus()` + `webContents.focus()`（`ipc.js:131-139`） | 任意渲染端可抢焦点（当前只有一个本地页面，风险有限） |
| `pet:open-site` | renderer→main `send` | `{url, scheme}` | `url` 必须匹配 `/^https?:[/][/]/`（`ipc.js:173-175`）；`openTarget === 'desktop'` 时改用 `scheme` 唤起宿主协议，失败回落打开站点（`176-193`） | **scheme 白名单缺失**：`focusDesktopApp` 只判「非空字符串」就拼 `scheme + '://open'` 交给 `shell.openExternal`（`165-169`），任意协议名都会被系统处理；URL 只校验协议前缀，无主机/端口白名单、无长度限制 |
| `pet:focus-host` | renderer→main `send` | `{scheme}` | 仅 `openTarget === 'desktop'` 才执行，否则直接 return（`ipc.js:196-202`） | 同上的 scheme 白名单缺失（共用 `165-169`） |
| `pet:capture-screen` | renderer→main `invoke` | 无 | 取宠物所在屏（`screen.getDisplayMatching`），尺寸夹到 1..4096，`desktopCapturer.getSources` 缩略图 → JPEG 85 → base64（`ipc.js:204-224`） | **无用户确认、无权限回调、无频率限制、无发送方校验**：一次调用即返回整屏画面（含其他应用内容） |
| `pet:collide-result` | renderer→main `send` | `{targetId, vx, vy, impact}` | `targetId` 非空 + `vx`/`vy` 有限（`ipc.js:78-82`）；转发为 `pet:hit` 给目标窗口（`83-87`） | 不校验发送方是否「真的撞到」，任意窗口可给任意宠物窗口注入速度（影响面限于动画/物理状态，且数值有限） |

主进程→渲染端推送 4 条：`pet:flight-states`（碰撞站场全量，`windows.js:89`）、`pet:hit`（被撞方，`ipc.js:86`）、`pet:displays`（桌面几何，`displays.js:64`）、`pet:pointer-left`（兜底收起悬浮提示，`windows.js:257`）。

共性缺口（逐条源码可证）：
- **无发送方/帧来源校验**：9 个 handler 全部只用 `BrowserWindow.fromWebContents(event.sender)` 取窗口（`ipc.js:24`、`93`、`115`、`122`、`135`、`209`），不比对 `senderFrame.url` 或渲染页路径；当前只有本地 `file://index.html` 一个页面，但没有硬门禁。
- **无 schema 校验层**：全部是手写 `Number.isFinite` / 正则 / `Array.isArray`，没有 Zod 或等价 schema（`zod` 仅出现在 `src/standalone/ai-config.ts:10`、`settings.ts:9`、`ai-provider/limits.ts:8`）。
- **无审计**：IPC 不落审计日志；只有 `src/app/main.ts:178-182` 把渲染端 `console-message` 转进 `logs.txt`，属于调试日志而非审计。

## 4. 单实例锁、DPI 线性化、多屏、点击穿透

**单实例锁**
- 只存在于**应用形态**：`app.requestSingleInstanceLock()`，拿不到锁直接 `app.exit(0)`，理由是两个实例共用 `userData` 会互踢 Chromium profile（`src/app/main.ts:93-99`、`main.js:79-80`）；`second-instance` 只记一行日志（`src/app/main.ts:199`）。
- Helper 自身**没有锁**：插件形态下「一个宿主一个 Helper」由宿主进程语义保证，改 display/保存配置时宿主直接重启 Helper（`main.js:205-209` 的托盘注释、`260-271` 的同进程重建钩子）。
- 「叫回宿主窗口」不走单实例锁，而是走应用自注册协议 `scheme://open`（`ipc.js:161-169`、`196-202`），即 README 所述「重新拉起宿主、由单实例锁把窗口叫回来」的实现侧另一条路（`src/host/reveal.ts:105` 负责拉起）。

**DPI 线性化**
- 纯判定在 `dpi-linearization.js`：探测子进程不做、`DSH_PET_FORCE_DSF=0` 关闭、darwin 一律不启用（`dpi-linearization.js:19-24`）；强制值优先取排障覆盖，否则探测到真实主屏缩放才锁死 **1**，探测失败返回 0（宁可退回逐屏 DIP 也不做无补偿缩放，`36-40`）。
- 生效方式：`app.commandLine.appendSwitch('force-device-scale-factor', ...)` 必须在 ready 之前（`main/dpi.js:175`，装配点在 `main.js:157-167`）；代价是尺寸单位变成物理像素，靠探测到的 scaleFactor 乘进 `CONFIG.scale` 抵掉（`main.js:153-156`）。
- 探测两条路：启动时同步 `execFileSync(process.execPath, [...probeArgs, mainPath, '--dsh-pet-dpi-probe'])`（`dpi.js:106`），运行期异步版本用于自查（`dpi.js:153`）；结果缓存进 `userData`（`dpi.js:39-40`），`displays.js` 在建窗后与显示器事件后各校对一次，不一致则回写缓存 + `setPrimaryScale` + 重建窗口（`displays.js:11-13`、`32-40`）。
- 平台差异：Windows 的 DIP↔物理是逐显示器仿射变换，骑缝会横跳，这是本机制的动因（`dpi-linearization.js:1-7`）。

**多屏**
- 几何由 `desktop-geometry.js` 汇总：逐屏 `areas`/`workAreas`、外接 `hull`、`panels`、`topInsetRatio`、`primaryIndex`，以及异缩放相邻屏之间的**竖直接缝** `scaleSeams`（`desktop-geometry.js:10-25`；缝的成因是「一个窗口只能有一个 backing scale」，跨缝会让整窗瞬移，issue #403）。
- 注入方式：首帧走 URL query（`windows.js:383-406`），运行期变化经 `pet:displays` 推送（`displays.js:64`）。
- 平台差异：macOS 把工作区顶边放开到面板顶边（`desktop-geometry.js:2-3`）；Linux 的 WM 会把普通窗口钳在工作区内，故 query 里带 `isWindowClampedToWorkArea=1` 让渲染端把钳掉的量转成本体偏移（`windows.js:402-404`）。

**点击穿透**
- 默认整窗穿透：建窗即 `setWindowIgnore(win, true)`（`windows.js:330`），出口 `setIgnoreMouseEvents(ignore, { forward: true })`（`145-152`）。
- 正规链路是渲染端上报：`pet:set-interactive`（光标进出本体命中区）、`pet:input-busy`（拖拽/菜单/弹窗持租约）、`pet:input-regions`（菜单/聊天框的局部矩形）。
- 兜底链路：Windows 上 Electron 的 `forward` 鼠标钩子会静默失效，失效后点击/悬浮/右键全无反应，故主进程按 60ms 轮询光标自行裁定（`windows.js:16`、`242-264`；动因见 `pointer-target.js:1-7`）。
- 命中区算法：窗口 = 本体包围盒 + 四边余量，而上/左余量按气泡高度加高后不相等，必须由渲染端随 `setBounds` 上报 `marginL/marginT`，右侧由主进程按「窗口宽 − 本体宽 − 左偏移」反算（`pointer-target.js:17-41`；`ipc.js:41-48`）。
- Linux/XWayland 额外用 X11 `ShapeInput` 把输入区裁成本体命中盒 + 控件矩形（`windows.js:114-136`、`x11-pointer.js`）；Electron 43 起每次 bounds 变更会把输入区重置回整窗，故需清签名重刷（`ipc.js:49-50`）。

## 5. 素材加载路径（asar 内 `assets/webm` 如何被读取）

1. 渲染端不直接读文件，统一拼 URL：`BASE = BRIDGE ? 'dsh-pet-bridge://dsh-pet/dsh-pet-7340' : ORIGIN + '/dsh-pet-7340'`（`runtime/electron-helper/constants.js:167-169`）。
2. 动画地址 = `assetBase + 文件名 + '.webm'`，`assetBase = BASE + '/thumb/' + 素材根 + '/'`（`sprite.js:98-100`、`sprite/playback.js:39`）。
3. 该 URL 落到宿主半侧的 `/thumb` 路由：`src/host/routes/assets.ts` 先拆 scope，再按「用户层优先、包内兜底」的固定次序查文件，扩展名只允许 `.webm`/`.mov`，否则 400（`assets.ts:22-27`、`125-126`、`136`、`146-153`）。
4. 路径守卫与流式应答在 `src/host/http.ts`：`resolveAsset()` 把相对路径限定在给定根内（`http.ts:76`、`5`），命中后 `createReadStream` 输出，并支持单段 `Range`（视频中途补数据必须支持，`http.ts:8`、`105`、`134-168`）。
5. 打包后素材在 **asar 内**：`PACKAGE_ROOT` 由 `lib` 产物位置反推包根（`src/host/paths.ts:12`），打包即指向 `resources/app.asar`；`electron-builder.yml:8` 写明「asar 打开：素材（webm 51 MB）留在包内由主进程 fs 读取；没有原生模块需要 unpack」，即依赖 Electron 对 asar 的 fs 透明读取，未使用 `asarUnpack`。
6. bridge 模式（插件形态）二进制不过管道：宿主只回绝对路径，由 Helper 自行读盘并按 `Range` 应答（`main.js:199-202`、`main/bridge.js:12`、`runtime/electron-helper/range.js`）。
7. 前端素材白名单是两处独立真源（`package.json` 的 `files` 与 `electron-builder.yml` 的 `files`），注释明确「新增素材目录时必须两边都加，否则打包应用里那个功能静默失效」（`electron-builder.yml:26-27`；`dsh-pet/package.json:61-75`）。

## 6. 安全现状

窗口 `webPreferences` 的实际取值（`runtime/electron-helper/main/windows.js:308-315`）：

| 项 | 实际值 | 结论 |
| --- | --- | --- |
| `contextIsolation` | `true` | 隔离生效，渲染端拿不到 Electron 内部对象 |
| `nodeIntegration` | `false` | 渲染端页面**没有** Node 能力 |
| `sandbox` | `false` | **preload 运行在未沙箱化环境**，`preload.js:9` 的 `require('electron')` 依赖这一点 |
| `preload` | `runtime/electron-helper/preload.js` | 只暴露 `window.petBridge` |
| `webSecurity` | 未设置（默认 `true`） | `runtime/` 内 grep `webSecurity`/`setWindowOpenHandler`/`will-navigate`/`allowRunningInsecureContent`/`experimentalFeatures`/`setPermissionRequestHandler`/`webviewTag` **全部无命中** |
| `paintWhenInitiallyHidden` / `spellcheck` | `false` / `false` | — |

渲染端能力与暴露面：
- 页面是本地 `file://index.html`，`loadFile` 加载，无远程内容（`windows.js:375`）；`context-menu` 被 `preventDefault` 屏蔽以避免双菜单（`windows.js:327`）。
- 有 CSP（`index.html:5-8`）：`default-src 'self' http: https: data: blob:`、`script-src 'self'`、`style-src` 允许 `'unsafe-inline'`、`img/media` 放开 http/https/data/blob。**`script-src` 收得较紧，但 `default-src` 对 http/https 全开**，配合下面的 bridge `bypassCSP` 实际约束有限。
- bridge scheme 注册时给了 `bypassCSP: true` 与 `corsEnabled: true`（`main.js:184-196`），bridge 应答统一带 `access-control-allow-origin: '*'`（`main/bridge.js:129`）。即渲染端页面可以通过该 scheme 拿到不受 CSP 限制、且跨源可读的数据。
- 权限面：没有 `setPermissionRequestHandler`，也没有 `desktopCapturer` 的授权门禁；`pet:capture-screen` 一次调用即返回整屏 JPEG base64（`ipc.js:204-224`）。`runtime/` 内未发现 `getUserMedia`/`MediaRecorder`（grep 无命中），故当前无麦克风/摄像头请求路径，属「暂无需要、也无门禁」。
- 外链面：`pet:open-site` 只白名单 http/https 前缀（`ipc.js:175`），`scheme` 参数无白名单（`ipc.js:165-169`），两条通道最终都落到 `shell.openExternal`。
- 令牌面（应用形态）：`installDesktopAuth()` 在主进程默认 session 上装 `webRequest.onBeforeSendHeaders`，只有「目标 origin + 插件路由段 + 顶层 frame + 渲染页 file URL」四项同时匹配才注入访问令牌，重定向目标不携带（`src/app/desktop-auth.ts:32-45`）；令牌本身只经请求头/环境变量传递（`src/app/main.ts:141-167`、`192-197`）。
- 宿主/子进程通道：Helper 回调端口是 `127.0.0.1` 随机端口，`/quit` 用定长比较校验 `DSH_PET_CALLBACK_TOKEN`（`main/bridge.js:17-23`），退出令牌每次拉起重新生成（`src/host/helper/child.ts:156-158`）。
- 打包/分发面：macOS 用临时身份签名、`hardenedRuntime: false`（`electron-builder.yml:73-79`）；Windows 默认 `--disable-gpu-sandbox`（`main.js:141-151`）；Linux 绿色包在启动失败时自动 `--no-sandbox` 重试一次（`scripts/packaging/linux-launcher.sh:1-18`）。三条都削弱了进程级隔离，属已知取舍。

## 7. 与目标架构（v1.3 第二章）的差距表

目标口径：preload 白名单 + Zod 校验 + 审计；`utilityProcess` 跑插件；child process 跑 MCP。

| 目标能力 | 现状 | 差距性质 | 依据 |
| --- | --- | --- | --- |
| preload 方法白名单 | **部分具备**：`contextBridge` 只暴露 `window.petBridge` 的 13 个方法，`ipcRenderer` 不出 preload | 白名单是「接口级」而非「策略级」：名称固定，但每次调用无参数 schema、无来源约束 | `preload.js:11-86`（`ipcRenderer` 全仓仅此文件） |
| 参数 schema 校验（Zod） | **缺失**：手写 `Number.isFinite`/正则/`Array.isArray` | 需新增统一 schema 层；`zod@4.6.7` 已在依赖里，但仅用于独立模式 AI 配置 | `ipc.js:26-30`、`79-82`、`121-129`；`src/standalone/ai-config.ts:10`、`src/standalone/settings.ts:9`、`src/standalone/ai-provider/limits.ts:8` |
| 审计（谁在何时调了什么） | **缺失**：无 IPC 审计日志，只有渲染端 console 落 `logs.txt` | 需新增审计通道与落盘策略 | `src/app/main.ts:178-182`（console-message 转发）、`ipc.js` 全文无日志 |
| scheme / URL 白名单 | **部分具备**：http/https 前缀校验；**scheme 无白名单** | 需补协议白名单与主机白名单 | `ipc.js:165-169`、`173-175`、`196-202` |
| 渲染端权限门禁 | **缺失**：无 `setPermissionRequestHandler`，无截图授权 | 需补权限回调（至少覆盖 `desktopCapturer` 与未来媒体设备） | `runtime/` grep 无命中；`ipc.js:208-224` |
| 导航 / 新窗口限制 | **缺失**：无 `will-navigate`、无 `setWindowOpenHandler` | 当前仅加载本地文件，风险有限，但无硬门禁 | `runtime/` grep 无命中；`windows.js:375` 用 `loadFile` |
| 渲染进程沙箱 | **未开**：`sandbox: false`；Windows 默认关 GPU 沙箱 | 与「最小权限 preload」目标相反；开 `sandbox: true` 需先改造 preload（当前 `require('electron')` 依赖未沙箱化） | `windows.js:312`；`main.js:141-151` |
| `utilityProcess` 跑插件 | **不存在**：无插件宿主，`utilityProcess` 全仓零命中；`pet pack` 只是素材 + 配置数据 | 属架构级新增，不是改造 | grep `utilityProcess` 无命中；`dsh-pet/package.json:61-75`（发布物只含素材） |
| child process 跑 MCP | **不存在**：全仓无 MCP 相关代码（`grep -i mcp` 无命中） | 属全新子系统 | `src` grep 无命中 |
| 单实例 / 进程边界 | 单实例锁只在应用形态；插件形态依赖宿主；Helper 无锁 | 若目标要求「插件进程级隔离」，需引入进程边界与锁策略 | `src/app/main.ts:93-99`；`main.js:205-209` |
| 子进程通道鉴权 | **已具备**（可作为目标架构的现成基础）：每次拉起生成退出令牌、`timingSafeEqual` 定长比较、回调端口仅回环 | 可复用，但只覆盖 `/quit`，业务请求无逐条鉴权 | `src/host/helper/child.ts:156-176`；`main/bridge.js:17-23` |
| 应用形态令牌注入 | **已具备**（可复用）：四项条件同时匹配才注入，重定向不带令牌 | 覆盖面限于插件路由 + 顶层渲染 frame | `src/app/desktop-auth.ts:32-45` |