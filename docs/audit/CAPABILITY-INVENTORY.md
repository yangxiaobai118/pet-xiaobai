# dsh-pet 能力清单（M0 源码审计 · CAPABILITY-INVENTORY）

- **审计对象**：本机 clone `<REPO_ROOT>`（上游 `PC2005-cloud/dsh-pet`），HEAD `7446334cdb0293a8c3889bde5f57e6da02169c69`，提交日期 2026-12-10；npm 包根为 `dsh-pet/`（`dsh-pet/package.json` 版本 **0.4.13**）。仓库根与被审包不是同一层：根目录放文档与素材链，`dsh-pet/` 才是可发布包。
- **审计日期**：2026-12-11
- **审计方法**：纯只读源码审计——仅使用 `read` / `glob` / `grep` 采集证据，不执行构建、不安装依赖、不联网、不做 git 操作、不修改任何源码。文件数一律以 `glob` 实际返回条数为准；函数/契约结论以模块头注释与该模块导出签名为准；行号取自 `read` 结果。凡本次无法证实的一律标注「**待人工确认**」，不做推断性断言。
- **口径说明**：本文「规模」中的行数为 `read` 读到的文件总行数（非代码行，含注释与空行）；文件数为 `glob` 实测条数。src 总量 741（app 5 / client 237 / host 272 / shared 161 / standalone 66）为本轮基线事实。

---

## 1. 仓库与包概览

### 1.1 代码规模与入口

| 项 | 值 | 证据 |
| --- | --- | --- |
| 包类型 | ESM（`"type": "module"`） | `dsh-pet/package.json:43` |
| 宿主半侧入口 | `main: lib/index.js`，Cordis 插件（`name` / `inject` / `apply`） | `dsh-pet/package.json:44`；`dsh-pet/src/host/index.ts:48-58` |
| 浏览器半侧入口 | `exports["./client"] → lib/client.js`，经 `window.__ModuleLoader__.load` 注入 | `dsh-pet/package.json:53-56`；`dsh-pet/src/client/index.ts:17-19` |
| 独立模式入口 | `bin.dsh-pet-standalone → lib/standalone.js` | `dsh-pet/package.json:45-47` |
| src 总量 | 741 文件：app 5 / client 237 / host 272 / shared 161 / standalone 66 | 基线事实；`standalone` 66 已用 `glob` 复核 |
| 桌面运行壳 | `runtime/electron-helper/` 36 文件 + `runtime/bootstrap.mjs` | `glob dsh-pet/runtime/**` |
| 构建/脚本链 | `scripts/`（prepare/build-desktop-core/dist/publish/prepack-check/check-openapi/tests…） | `dsh-pet/package.json:76-101` |

### 1.2 素材与产物（决定「规模」与「可否裁剪」）

| 素材 | 数量 | 体积 | 是否入 npm 包 | 证据 |
| --- | --- | --- | --- | --- |
| `assets/webm/`（VP9-alpha 动画） | **115** | 55.8 MB | 是 | `glob` 返回「100 of 115」；`package.json:61-75` files 白名单 |
| `assets/preview/`（README 用 GIF） | **110** | 66.6 MB | **否**（不入包） | `glob` 返回「100 of 110」；`package.json:34` 注释；`electron-builder.yml:24-27` |
| `assets/fonts/` | **1**（`上首软糖体.ttf`） | 3.9 MB | 是 | `glob dsh-pet/assets/fonts/*` |
| `assets/memes/` | **27** PNG | 4.7 MB | 是 | `glob dsh-pet/assets/memes/*` |
| `assets/pic/` | **8** PNG（光标/通知图标） | 588 KB | 是 | `glob dsh-pet/assets/pic/*` |
| `assets/sound/` | **1**（`click-duck.wav`） | 32 KB | 是 | `glob dsh-pet/assets/sound/*` |
| `assets/config.jsonc` / `logo.png` / `main-character.png` | 各 1 | — | 是 | `glob dsh-pet/assets/*` |

> 注：`preview` 110 段 GIF 与 `webm` 115 段动画**数量不相等**，即 README 预览覆盖不全（差 5 段）。这不是缺陷，但素材链若要「一动画一预览」需补 5 段。

### 1.3 依赖与许可摘要

- 运行时依赖 6 个、peer 依赖 11 个（**9 个 `@deepseek-ai/*`** + react/react-dom）、dev 依赖 26 个；详见 [DEPENDENCY-REPORT.md](./DEPENDENCY-REPORT.md)。
- 代码许可 MIT（`dsh-pet/LICENSE:1-3`）；素材与形象**非商用**（`README.md:334-340`、`dsh-pet/README.md:7`），是迁移中最大的硬约束，详见依赖报告的许可章节。

---

## 2. 能力对账总表

> **关于「目标阶段（M1-M6）」列**：M1–M6 的阶段定义不在本仓库、也不在本轮可见材料内（仓库无 `docs/` 目录，`v1.3` 原文在本次审计环境中不可达）。本列按**本审计自定的阶段口径**给出建议，需由 M0 决策方校准后替换：
> M1 骨架与桌宠窗口最小可用 → M2 动画/交互/菜单/气泡 → M3 语音与 i18n → M4 钱包/待办/笔记/时间上下文 → M5 对话/记忆/模型 → M6 对外接口/独立模式/发布链。
> 标注 `M?` 表示该能力跨越多个阶段或需产品决策后才能定阶段。

| 能力 | 现状实现位置（真实路径） | 规模 | 能否复用 | 迁移处置 | 目标阶段 | 证据 |
| --- | --- | --- | --- | --- | --- | --- |
| 1. 桌宠窗口（透明/置顶/无边框/跳过任务栏/全工作区） | `dsh-pet/runtime/electron-helper/main/windows.js`、`main/dpi.js`、`main/displays.js`、`desktop-geometry.js`、`dpi-linearization.js` | 36 文件；`windows.js` 455 行、`dpi.js` 228 行 | **直接复用**（纯 Electron，无 DSH 依赖） | 保留并移植；只把配置注入方式从 Helper 协议改为新宿主 | M1 | `windows.js:298-301`（`transparent/frame/alwaysOnTop/skipTaskbar`）、`:323`（`setVisibleOnAllWorkspaces`）、`:191-207`（Linux X11 任务栏） |
| 2. 命中穿透（整窗穿透 + 身体/菜单/聊天局部矩形） | `runtime/electron-helper/pointer-target.js`、`main/windows.js` | 命中判定 1 文件 + 窗口侧 9 张按窗口索引的状态表 | **直接复用** | 保留；穿透状态机是窗口能力的核心，不可重写为「整窗忽略鼠标」 | M1 | `windows.js:50-67,151`（`setIgnoreMouseEvents(ignore,{forward:true})`）、`pointer-target.js:73` |
| 3. DPI 与多屏（主屏缩放缓存、强制 DSF、异构 DPI） | `main/dpi.js`、`dpi-linearization.js`、`main/displays.js`、`desktop-geometry.js`、`src/shared/displays.ts`、`src/shared/physics.ts` | 5 个 runtime 文件 + 2 个 shared 文件 | **直接复用** | 保留；`primary-scale.json` 缓存与探测子进程设计需在新宿主复刻 | M1 | `dpi.js:39-42`（userData 下 `primary-scale.json`）、`dpi.js:1-9`（ready 前 appendSwitch） |
| 4. 桌面 Helper 生命周期（单实例、托盘、自愈看门狗） | `runtime/electron-helper/main.js`、`main/tray.js`、`main/autostart.js`、`main/user-data.js`、`topmost-watchdog.js`、`taskbar-watchdog.js`、`tray-platform.js`；宿主侧 `src/host/helper/*`（8 文件） | Helper 侧 8+ 文件；宿主侧 8 文件 | **直接复用** | 保留；看门狗是长时间挂桌面的可用性保障 | M1-M2 | `glob dsh-pet/src/host/helper/*`；`runtime/electron-helper/taskbar-watchdog.js:3-18` |
| 5. 动画播放器（A/B 双 video 交叉换源、blob 生命周期、世代号防迟到） | `src/client/pet/animation/animation.ts`、`animation/media.ts`、`animation/assets.ts`、`animation/asset-loader.ts`；视图 `src/client/pet/card/view.ts`、`card/runtime.ts` | 11 文件；`animation.ts` 296 行 | **直接复用**（纯前端，不依赖 DSH） | 保留；换源状态机与回执语义不可简化 | M2 | `view.ts:104-105`（两个 `<video>`）、`runtime.ts:108-109,159-160`、`animation.ts:43-45,118` |
| 6. 动画决策（权重掷骰、播完 cues、工作状态档位轮换） | `src/client/pet/animation/next-animation.ts`、`cues.ts`；`src/shared/weights.ts`、`src/shared/pickers.ts` | `cues.ts` 63 行、`next-animation.ts` 50 行、`weights.ts` 70 行 | **直接复用** | 保留；纯函数、已有单测，最适合原样搬 | M2 | `cues.ts:44-60`（`decideEndedCue` 6 分支）、`next-animation.ts:40-49`、`weights.ts:9-15,39-41` |
| 7. 右键菜单（数据/判据/样式/挂载四层，双端共用） | `src/shared/menu.ts` + `src/shared/menu/`（14 文件）、`src/client/baifan/menu.ts`、`src/host/menu.ts`、`src/host/routes/menu.ts` | 14 + 3 文件 | **直接复用** | 保留；菜单项枚举与「桌面端专属项」判定要一并迁移 | M2 | `shared/menu.ts:10-24`（`MENU_ORDER`/`MENU_LABELS`/`MENU_DESKTOP_ONLY`/`buildMenuTree`/`mountContextMenu`） |
| 8. 气泡（余额/碎碎念/环境/表情包） | `src/client/bubble.ts`、`src/shared/bubble-hold.ts`、`src/shared/whisper.ts`、`src/shared/balance/index.ts`、`src/shared/env-view.ts` | `bubble.ts` 530 行 | **直接复用** | 保留；气泡与窗口余量（`winMargins`）耦合，迁移时不能只搬 DOM 结构 | M2 | `bubble.ts:1-6,31-32`；`windows.js:56-57`（上边距按气泡加高） |
| 9. 多宠物与「宠物种类」 | `src/shared/config.ts:22-50`（`flattenConfigPets`）、`src/host/config/read.ts`、`src/host/plugin/setup.ts:164-180`（`petDir`）、`src/client/pet/card/registry.ts`、`runtime` 侧 `windows.js:48-49`（`petId → BrowserWindow`） | 贯穿 host/client/shared | **直接复用** | 保留；多实例「条目级字段共享」的语义必须保留，否则每只宠物会各读一份配置 | M2 | `shared/config.ts:19-21`；`windows.js:48-49`；`host/config/constants.ts:86-95`（`ConfigPaths.petDir`） |
| 10. 交互与物理（拖拽/甩抛/碰撞/倾斜/触屏） | `src/shared/physics/constants.ts`、`src/shared/physics.ts`、`src/client/pet/card/drag.ts`、`card/motion.ts`、`runtime/electron-helper/sprite/motion.js`、`sprite/tilt.js` | shared 物理 + 两端各一套驱动 | **直接复用** | 保留；双端同一套参数（`physics` 配置段） | M2 | `shared/physics/constants.ts:5`（与包内 `config.jsonc` 的 physics 段必须同步）；`sprite/motion.js`、`sprite/tilt.js` |
| 11. 语音 TTS（4 个内置实现 + 音色注册表 + 串行队列 + 磁盘缓存） | `src/host/voice/`（**24 文件**：`speak.ts`、`edge.ts`、`builtin-edge.ts`、`builtin-dsh.ts`、`builtin-deepseek-tts.ts`、`cache.ts`、`registry.ts`、`voices.ts`、`types.ts` + 测试） | 24 文件；`speak.ts` 280 行 | **需适配**（`edge-tts` 为 GPL-3.0，见依赖报告） | 保留架构（provider 注册表 + 队列 + 缓存）；**GPL 实现需法务结论后再定去留** | M3 | `speak.ts:14-17,25-26`（`MAX_TEXT_CHARS=500`、`MAX_QUEUE=3`、28s 排队门禁）、`builtin-edge.ts:13-33`、`edge.ts:39`（动态 import） |
| 12. 语音识别 ASR | `src/host/voice/hear.ts`、`builtin-dsh.ts`、`builtin-deepseek-asr.ts`、`speech-registry.ts`、`src/host/routes/voice.ts`、`src/client/voice-notify.ts` | 5 + 2 文件 | **需适配**（DSH `speechToText` 可选服务） | 保留；未装语音输入插件时按 `unsupported` 降级的语义要保留 | M3 | `src/host/index.ts:141`（`setup.optionalService('speechToText')`）、`index.ts:219-224`（`createHearService`） |
| 13. i18n（8 语言 × 2 命名空间） | `src/client/settings/locales/`（de/en/es/fr/ja/pt/ru/zh + `index.ts` + `index.test.ts` = 10 文件）、`src/client/chat/locales/`（同 8 语言 + index） | 10 + 10 文件 | **直接复用**（数据文件） | 保留；`zh` 是键集真源，缺失键在类型检查期报错 | M3 | `settings/locales/index.ts:1-20`（`NS='pet.config'`、`dicts` 8 语言）、`index.ts:4`（宿主 0.2.2 起内置 8 语言，其余回落 en） |
| 14. 钱包 / 余额（4 内置服务商 + 第三方注册表 + 分档动画） | `src/host/balance/`（9 文件：`index.ts`、`registry.ts`、`types.ts`、`deepseek-common.ts`、`internal.ts`、`providers/{deepseek-official,deepseek-account,commandcode,opencode-go}.ts`）、`src/host/plugin/balance-poll.ts`、`src/host/routes/balance.ts`、`src/shared/balance/index.ts` | host 9 + shared 若干 | **需适配**（凭证走 DSH `credentialRef`） | 保留服务商抽象；凭证解析层需重新对接 | M4 | `balance/index.ts:47-53`（未注册即 `unsupported`，不伪造 0 余额）、`src/host/index.ts:133-136`（4 个 `ensure*Provider`） |
| 15. 待办（单文件 JSON + 串行队列 + 到期提醒播报） | `src/host/todo/`（5 文件：`store.ts`、`policy.ts`、`types.ts` + 测试）、`src/host/plugin/todo-reminders.ts`、`src/host/routes/todos.ts`、`src/client/todo-bubble.ts` | 5 + 3 文件；`store.ts` 200 行 | **直接复用** | 保留；`todos.json` 为用户级单文件（不分宠物） | M4 | `todo/store.ts:15`（`TODO_FILE_NAME='todos.json'`）、`src/host/index.ts:112-113` |
| 16. 笔记（Markdown 正文/分类/置顶/归档/自动保存） | `src/host/note/`（4 文件）、`src/host/routes/notes.ts`、`src/client/note-bubble.ts`、`src/client/settings/paths-cards.ts` | 4 + 3 文件 | **直接复用** | 保留；与待办分文件、分队列（互不阻塞）的设计要保留 | M4 | `src/host/index.ts:115-117`（`NoteStore`，注释说明两文件两条队列） |
| 17. 时间上下文（时段/星期/节日/农历 + 历史消息时间前缀） | `src/host/time-context/`（`constants.ts`、`context.ts`、`entries.ts`、`lunar.ts`）、`src/host/time-context.ts` | 4 文件 + 再导出 | **直接复用** | 保留；不读时钟（Date 由调用方传入）便于测试 | M4 | `time-context.ts:1-11`（`festivalOf`/`historyStampOf`/`timeContextOf`） |
| 18. IM 接入（platform/ 目录） | **不存在** | 0 | **不可复用** | 若目标需要，属新建能力；本 commit 无任何 IM 代码 | 待人工确认 | `glob dsh-pet/**/platform/*` 无结果；`grep telegram\|discord\|feishu\|wechat\|onebot\|qqbot\|dingtalk` 在 `src/**/*.ts` 零命中 |
| 19. 对话与模型接入（宿主 `ctx.llm` + 独立模式自建 provider） | `src/host/chat.ts`、`src/host/whisper.ts`、`src/host/llm-call.ts`、`src/host/model-selection.ts`；独立模式 `src/standalone/ai-provider/`（8 文件）、`ai-transport.ts`、`ai-config.ts`、`llm-facade.ts`、`shims/dsh-llm.ts` | chat 259 行、whisper 162 行；standalone 侧 10+ 文件 | **需适配**（生成口是 DSH `llm` 服务契约） | 保留两套：宿主走注入服务，独立模式走 OpenAI/Anthropic 客户端 | M5 | `chat.ts:13`（`@deepseek-ai/dsh-llm`）、`whisper.ts:13`、`llm-facade.ts:1-33`（`ctx.llm` 替身契约） |
| 20. 记忆（对话记忆 `memory.json` + 长期记忆 PowerContext） | `src/host/plugin/chat-memory.ts`（646 行）、`src/host/chat-memory-provider.ts`、`src/host/memory/powercontext.ts`（436 行）、`src/host/plugin/memory-orphans.ts`、`src/shared/memory.ts` | 5 文件核心 | **需适配**（PowerContext 是本机自建 HTTP 服务） | 保留 provider 抽象；PowerContext 依赖需产品确认 | M5 | `chat-memory.ts:118`（`join(userRoot,'memory.json')`）、`powercontext.ts:24-28`（每宠物一个 scope）、`src/host/index.ts:170-187` |
| 21. 配置与持久化（JSONC 双端） | `src/host/config/`（8 文件：`jsonc.ts`/`read.ts`/`merge.ts`/`save.ts`/`validate.ts`/`constants.ts` + 测试）、`src/shared/config.ts`、`src/client/settings/config/`（12 文件） | 8 + 12 文件 | **直接复用** | 保留；JSONC 容忍读取 + 白名单透传是用户手改配置的前提 | M1/M4 | `config/jsonc.ts:12-50`（`stripJsonc`/`readJsonc`）、`constants.ts:86-95`（`ConfigPaths`）、`plugin/setup.ts:164-180` |
| 22. HTTP 对外接口（`/dsh-pet-7340` 前缀，23 个领域处理器） | `src/host/routes/`（顶层 **42 文件** + `routes/config/` 子目录 7 文件 = 49）、`src/host/routes/index.ts`、`src/host/http.ts`、`src/host/plugin/http-route.ts` | 49 文件；`index.ts` 112 行 | **需适配**（路由挂 `webServer` 服务） | 保留；这是「其他插件驱动桌宠」的契约面，优先级高 | M6 | `routes/index.ts:36-60`（23 个 handler，素材兜底必须最后）、`index.ts:69-70`（睡觉期打扰端点白名单） |
| 23. Cordis 对外服务（页面内 `ctx.get('petApi7340')`） | `src/client/app.ts`（注册）、`src/client/menu-service.ts`、`src/client/state-service.ts`、`src/client/baifan/transport.ts` | 4 文件 | **需适配** | 保留；同页插件零网络调用的唯一通道 | M6 | `app.ts:1-7`、`baifan.ts:6-8`（`petApi7340.menuEvents`） |
| 24. 设置页（多卡片表单 + 模型/音色选择器 + 路径卡片） | `src/client/settings/`（**87 文件**，含 `locales` 10）、`src/client/settings/config/` | 87 文件 | **需适配**（依赖 `slots`/`locale`/`remote` 服务） | 保留；卡片拆分与 `validate-form` 可整块搬迁 | M4-M6 | `glob dsh-pet/src/client/settings/**`；`app.ts:13`（`makePetConfigSection`） |
| 25. 独立模式（伪 ctx + 本机 HTTP + 自建设置页 + 打包） | `src/standalone/`（66 文件）、`src/app/`（5 文件：`main.ts`/`router.ts`/`desktop-auth.ts` + 测试）、`scripts/dist.mjs`、`electron-builder.yml` | 66 + 5 文件 | **直接复用** | 保留；`shims/dsh-*.ts` 三个替身是「脱离 DSH」的关键 | M6 | `glob dsh-pet/src/standalone/**`（66 条）；`standalone/shims/{dsh-llm,dsh-credentials,dsh-home-paths}.ts` |
| 26. 玩法「吃白饭」 | `src/client/baifan.ts` + `src/client/baifan/`（10 文件） | 11 文件 | **直接复用** | 保留（仅网页版）；桌面/独立模式菜单无此项 | M6 | `baifan.ts:1-9`、`package.json:34`(webm 说明)、`README.md:64` |
| 27. 系统通知（完成/需批准/待回答 + 点击回会话） | `src/host/plugin/session-notify.ts`、`src/host/notify-events.ts`、`src/client/notify.ts`、`src/host/routes/session.ts` | 4 文件 | **需适配**（事件来自 DSH session 投影） | 保留；「点通知回会话」靠重启宿主唤前台，属平台技巧 | M5 | `src/host/index.ts:85-97`（`sessionNotify` 装配）、`README.md:62` |
| 28. 构建与发布链 | `dsh-pet/package.json:76-101`（bundle/watch/build/prepack/dist/release）、`tsdown.config.mjs`、`scripts/prepare.js`、`scripts/ensure-electron.mjs`、`electron-builder.yml` | 脚本目录 + 配置 5 处 | **需适配** | 保留；`prepack` 链与 `files` 收敛是发布正确性的来源 | M6 | `electron-builder.yml:21-39`（files 白名单 + `npmRebuild:false`） |

---

## 3. 逐项证据与判断

### 3.1 桌宠窗口（透明、置顶、DPI、命中穿透、多屏）

- **实现位置**：`dsh-pet/runtime/electron-helper/`（36 文件）。窗口属性集中在 `main/windows.js`；DPI 在 `main/dpi.js` + `dpi-linearization.js`；多屏几何在 `desktop-geometry.js` + `main/displays.js`；穿透在 `pointer-target.js` + `windows.js`。
- **证据**：`windows.js:298-301` 一次给出 `transparent: true` / `frame: false` / `alwaysOnTop: true` / `skipTaskbar: true`；`:151` 是唯一的穿透开关入口 `win.setIgnoreMouseEvents(ignore, { forward: true })`；`:323` `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })`；`:191-207` 说明 Linux 上 `skipTaskbar` 不生效、改走 X11 EWMH（`x11-taskbar.js`）；`dpi.js:39-42` 把主屏 `scaleFactor` 缓存进 `userData/primary-scale.json`，`:1-9` 说明线性化必须在 `ready` 之前 `appendSwitch`。
- **判断**：**可直接复用**。这一层不 import 任何 `@deepseek-ai/*`，只依赖 Electron。迁移时唯一要改的是「配置从哪来」（现在是宿主经 Helper 协议下发），以及 `DSh_PET_*` 环境变量前缀（`main.js` 用到 `DSH_PET_TASKBAR_WATCHDOG` 等）。
- **风险点**：穿透不是「整窗忽略鼠标」，而是「光标分区 + 渲染端上报局部矩形」的多表协作（`windows.js:50-67` 九张按窗口索引的状态表：`lastRequestedBounds` / `winBounds` / `lastShapeKey` / `winMargins` / `windowIgnore` / `inputBusy` / `inputRegions` / `offBodyMs` / `lastPointerZone`）。若新宿主简化成整窗忽略，会立刻丢掉「鼠标悬停不穿透、拖拽跟手、菜单可点」这三件事——这属于**不得降级**项。

### 3.2 动画系统（115 个 webm 的播放器 / 状态机 / 权重与 cues / 右键菜单 / 气泡）

- **播放器**：`src/client/pet/animation/`（11 文件）。`animation.ts` 296 行，管 A/B 双缓冲换源、blob 生命周期、世代号丢弃迟到加载、点播回执；视图侧固定渲染两个 `<video>`（`card/view.ts:104-105`，`is-front` 类切换前台）。
- **状态机与决策**：`cues.ts`（63 行）把「播完之后」分成 6 种 `EndedCue`（`ignore` / `work-rotate` / `work-replay` / `event-done` / `turn` / `interaction-done` / `random`）；`next-animation.ts`（50 行）把掷骰结果折成「切哪个动画、是否真要切」。权重在 `src/shared/weights.ts`：`idle/turn/move` 三项可编辑、随机动作吃余量（`WEIGHTS_TOTAL=100`，`actionPercent` 兜底 0）。
- **素材格式选择**：`animation/media.ts` 42 行——macOS/iOS WebKit 用 `.mov`（HEVC-alpha），其余用 `.webm`（Chromium/Firefox/Electron 原生支持 VP9-alpha）；判据是 UA + `navigator.platform`，不依赖 `canPlayType`（`media.ts:1-6` 解释了原因：Safari 能解码但丢弃 alpha）。
- **菜单与气泡**：菜单四层（`shared/menu/{catalog,tree,filter,css,mount,memes,selection,position,types}.ts`）；气泡渲染在 `client/bubble.ts`（530 行），数据视图在 `shared/balance/index.ts`、`shared/whisper.ts`、`shared/env-view.ts`。
- **判断**：**直接复用**。这批文件是整个项目里耦合最低、单测最密的部分（`animation/` 下 6 个 `.test.ts`、`menu/` 下 5 个）。

### 3.3 多宠物（app/main.ts + 配置）

- **实现位置**：`src/shared/config.ts:22-50` 的 `flattenConfigPets(merged)` 把「条目（种类）→ 实例（宠物）」拍平：条目级字段（`animations`/`physics`/`font`/`weights`/`memes`…）由同条目多实例共享，`assetRoot` 取条目 key。`src/app/main.ts:13` 在独立模式里同样走 `flattenPetList`。桌面侧 `windows.js:48-49` 维护 `petId → BrowserWindow`。
- **配置来源**：`ConfigPaths`（`host/config/constants.ts:86-95`）定义三层：包内 `assets/config.jsonc`（内置默认）→ `~/.dsh/dsh-pet/main-config.jsonc`（用户主配置）→ `~/.dsh/dsh-pet/pet/`（文件宠物/pet pack）。`host/config/read.ts:80-86` 负责合并；`host/plugin/setup.ts:164-180` 负责装配路径；`pack-config.jsonc` 用于种类包（`config-concurrency.test.ts:63`）。
- **判断**：**直接复用**；但**「条目级字段共享」是不能改的语义**——若迁移时按实例灌配置，会出现同一只宠物的两实例动画池不一致。
- **待确认**：默认配置里 `pets` 的实例数量上限/默认值未在本次审计中逐字段核对（`assets/config.jsonc` 未逐行读完），需在 M1 配置迁移时确认。

### 3.4 语音 TTS（host/voice，真实文件数 24）

- **实现位置与规模**：`dsh-pet/src/host/voice/` 实测 **24 个文件**（12 源码 + 12 测试）：`speak.ts`(280 行)、`hear.ts`、`edge.ts`、`builtin-edge.ts`、`builtin-dsh.ts`、`builtin-deepseek-tts.ts`、`builtin-deepseek-asr.ts`、`cache.ts`、`registry.ts`、`speech-registry.ts`、`speech-types.ts`、`types.ts`、`voices.ts`。
- **机制**：`speak.ts:14-17` 单次 500 字符上限、排队上限 3、`:25-26` 排队超 28s 丢弃；`:1-8` 说明队列放在服务层（资源约束）而不是路由层，串行保证「先点先响」。缓存落 `userRoot`，命中即不再调实现。
- **实现注册**：`builtin-edge.ts:13-33`（id `edge`，4 个中文音色，mp3，28s 超时）；`src/host/index.ts:140-153` 依次 `ensureEdgeProvider` / `ensureDshSpeechProvider` / `ensureDeepseekTtsProvider` / `ensureDeepseekAsrProvider`，与第三方走同一条注册路径。
- **判断**：**需适配**。架构可保留，但 `edge.ts:39` 的 `import('@andresaya/edge-tts')` 指向 **GPL-3.0-only** 依赖（见 [DEPENDENCY-REPORT.md](./DEPENDENCY-REPORT.md) §6），是否继续使用须法务/产品决策；`builtin-dsh.ts` 依赖宿主 `speechToText` 可选服务，迁移后可能不存在。

### 3.5 i18n 8 语言

- **实现位置**：`src/client/settings/locales/`（`de/en/es/fr/ja/pt/ru/zh` + `index.ts` + `index.test.ts` = 10 文件）与 `src/client/chat/locales/`（同 8 语言 + `index.ts` + `index.test.ts`）。
- **证据**：`settings/locales/index.ts:7-20`：`import` 8 份字典，`NS = 'pet.config'`，`dicts = { zh, en, ja, es, fr, de, ru, pt }` 整包交给 `ctx.locale.register`；`:4` 注明「宿主 0.2.2 起内置 zh/en/ja/es/fr/de/ru/pt 八种语言，其余语言按 `en` 逐键回退」；`:2-3` 注明 `zh` 是键集真源（`Record<Key, string>`，漏翻在类型检查期报错）。
- **判断**：**直接复用**（纯数据 + 一条 `ctx.locale.register`）。迁移成本主要是新宿主的 locale 服务签名，而非 8 份字典。

### 3.6 钱包 / 待办 / 时间上下文（真实路径）

| 子能力 | 真实路径 | 关键证据 |
| --- | --- | --- |
| 钱包/余额 | `src/host/balance/`（9 文件）+ `src/host/balance/providers/`（4 服务商）+ `src/host/plugin/balance-poll.ts` + `src/host/routes/balance.ts` + `src/shared/balance/` | `balance/index.ts:47-53`：未注册 → `unsupported`，失败归一为 `fetch-error`，「绝不伪造 0 余额」；`src/host/index.ts:133-136` 登记顺序即 `GET /balance/providers` 展示顺序 |
| 待办 | `src/host/todo/`（5 文件）+ `src/host/plugin/todo-reminders.ts` + `src/host/routes/todos.ts` + `src/client/todo-bubble.ts` | `todo/store.ts:15` `TODO_FILE_NAME='todos.json'`；`store.ts:1-8` 单文件 + 串行队列 + 原子写；`src/host/index.ts:112-113` 用户级一份（不分宠物） |
| 时间上下文 | `src/host/time-context/`（`constants.ts`/`context.ts`/`entries.ts`/`lunar.ts`）+ `src/host/time-context.ts` | `time-context.ts:8-10` 导出 `dayKindOf`/`timeSlotOf`/`festivalOf`/`historyStampOf`/`timeContextOf`；`:5` 「不读时钟，Date 由调用方传入」 |

- **判断**：钱包 **需适配**（凭证 `credentialRef` 来自 DSH credentials 服务，`src/host/index.ts:149`）；待办、时间上下文 **直接复用**。

### 3.7 IM 接入（platform/ 目录）

- **核查结论：本 commit 不存在 IM 接入能力。**
- **证据**：① `glob dsh-pet/**/platform/*` → 无结果；② `grep 'telegram|discord|feishu|wechat|onebot|qqbot|dingtalk'` 于 `dsh-pet/src/**/*.ts` → 零命中；③ 路由域清单（`routes/index.ts:36-60`）23 个 handler 中无任何 IM/平台类入口；④ `package.json` 依赖与 `cordis.patch.yml` 均无 IM 相关声明。
- **判断**：**不可复用**；若目标体系要求 IM 接入，属**新建能力**，且需要先确认「接哪个 IM、由谁鉴权、消息如何回到 DSH 会话」三个产品问题。
- **处置**：`待人工确认`（先确认 v1.3 里 `platform/` 的出处是笔误、还是指 `src/standalone` 的「平台适配层」）。

### 3.8 对话与模型接入（standalone/ai-*、host/chat.ts、whisper.ts）

- **宿主侧**：`src/host/chat.ts`（259 行）与 `src/host/whisper.ts`（162 行）都只依赖 `@deepseek-ai/dsh-llm` 的统一抽象（`BlockAssembler` / `createUserMessage` / `ReasoningEffortId`）与注入的 `agentDefaultModel`；失败归一到 `provider-missing` / `generate-error`，并显式回落候选模型（`chat.ts:6-8`、`whisper.ts:7`）。
- **独立模式侧**：`src/standalone/ai-transport.ts` 直接 `import OpenAI from 'openai'`、`Anthropic from '@anthropic-ai/sdk'`（`:9-10`）；`ai-provider/` 8 文件负责限额、请求解析、流式、模型列表、连通性测试；`ai-config.ts`/`settings.ts`/`ai-provider/limits.ts` 用 `zod` 校验；`llm-facade.ts` 造一个形状与 `ctx.llm` 一致的替身（`:1-45`），未接入模型时**显式不可用**而不是假装成功。
- **判断**：**需适配**。宿主侧几乎只需换注入服务的命名；独立模式侧可原样保留（它不依赖 DSH）。
- **风险点**：`openai`/`@anthropic-ai/sdk` 是**重依赖**（也是唯一带第三方许可差异的两项：Apache-2.0 / MIT），若新宿主已有模型层，独立模式这套可以外置为可选组件。

### 3.9 记忆（host/memory 或 powercontext）与任务（host/todo）

- **对话记忆**：`src/host/plugin/chat-memory.ts`（646 行，最大单文件之一）；`memoryPath = join(userRoot, 'memory.json')`（`:118`）。该文件是**浏览器与桌面唯一的记忆读写方**（`routes/chat.ts:38` 注释）。`memory-orphans.ts` 负责宠物被删后清理 `memory.json` 里的孤儿分桶。
- **长期记忆**：`src/host/memory/powercontext.ts`（436 行）把本机 PowerContext 服务接到 `ChatMemoryProvider` 契约上；一只宠物一个 scope（`:24-28`）；召回失败**只放弃这一步**，不阻塞对话（`:1-9`）。装配在 `src/host/index.ts:170-187`，`memory.powercontext.{endpoint,token,optimizeQuery}` 现读现用。
- **任务**：见 §3.6 待办（`host/todo`），另有「笔记」`host/note`（`src/host/index.ts:115-117`，与待办各占一文件、各一条串行队列）。
- **判断**：对话记忆 **直接复用**；PowerContext **需适配**（本机自建服务地址/令牌、检索超时预算 5s、改写预算 0.8s 等参数需在新环境重估）。

### 3.10 配置与持久化（JSONC 在哪些文件读写）

| 文件 | 角色 | 证据 |
| --- | --- | --- |
| `dsh-pet/assets/config.jsonc` | 包内**内置默认**（带注释，绝对正确的一份） | `host/config/constants.ts:87-88`；`routes/config/index.ts:74`；`plugin/setup.ts:174` |
| `$DSH_HOME/dsh-pet/main-config.jsonc` | **用户主配置**（可编辑层，JSONC 允许 `//`） | `constants.ts:89-90`；`plugin/setup.ts:164-166` |
| `$DSH_HOME/dsh-pet/main-config.json` | 旧路径，读取回落 + 启动时一次性重命名迁移 | `constants.ts:91-92`；`config/read.ts:17` |
| `$DSH_HOME/dsh-pet/pet/<名>-config.json` + `pet/<名>-animation/` | **文件宠物 / pet pack** | `constants.ts:93-94`（`petDir`）；各语言 locale 文案（如 `locales/zh.ts:127`） |
| `pet/pack-config.jsonc` | 种类包配置（保存时写回各自包） | `src/host/config-concurrency.test.ts:63` |
| `memory.json` | 对话记忆 | `plugin/chat-memory.ts:118` |
| `todos.json` | 待办 | `todo/store.ts:15` |
| `main-animation/`（含 `mov/`） | 用户自定义动画素材根 | `MAKE-YOUR-OWN-PET.md:59`、`locales/zh.ts:316` |

- **读取器**：`config/jsonc.ts:12-50` 自研 `stripJsonc`（只删字符串之外的注释，保留转义/换行/相邻 token 分隔）+ `readJsonc`（不存在或解析失败 → `undefined`，由调用方决定回退）；`:52-58` 说明写路径**必须**用同一个容忍解析器，否则用户手写注释会让白名单重建、高级字段全丢。
- **写入器**：`config/save.ts`（原子写 + 字段白名单 + `GLOBAL_DEFAULT_KEYS` 透传，`constants.ts:44-74`）；`client/settings/config/{http,write-flow,persist,validate-form}.ts` 是前端一半。
- **判断**：**直接复用**。这是全项目最值得原样保留的一层：它同时解决了「手写注释」「未知字段保留」「并发写」三件事。

### 3.11 DSH 插件形态（cordis.patch.yml、plugin 目录）

- **打包声明**：`package.json:114-131` 的 `dsh` 字段：`bundle.patch = ./cordis.patch.yml`、`client.inject = ['@deepseek-ai/dsh-client-connection']`、`client.platform = 'web'`、`compatibility.dshReleases` 三个 release 逐项声明（`0.2.2-alpha.2` / `0.2.2-rc.1` / `0.2.2-rc.5` 全 `compatible`）。
- **挂载文件**：`dsh-pet/cordis.patch.yml`（25 行）只有一条 `insert`：`id: dsh-pet` / `name: 'dsh-pet'`（`:23-25`）；注释里写明三条硬约束——id 必须与包名一致、`id` 行不能写行尾注释（商城预检正则）、`name` 解析到 `lib/index.js`（`:12-19`）。
- **装配目录**：`src/host/plugin/`（**33 文件**）是「plugin 目录」的真实所指：`setup.ts`（配置/日志/路径装配）、`http-route.ts`、`lifecycle.ts`、`command-{balance,chat,pet}.ts`、`loops.ts`、`session-watch.ts`、`session-notify.ts`、`desktop-helper.ts`、`balance-poll.ts`、`chat-memory.ts`、`todo-reminders.ts`、`work-status-bridge.ts`、`download-report.ts`、`pet-lookup.ts`、`period.ts`、`schedule-rounds.ts`、`memory-orphans.ts`、`completion-settle.ts`、`context.ts`。
- **插件契约**：`src/host/index.ts:48-50` 导出 `name='pet'` 与 `inject=['webServer','agentDefaultModel','credentials','llm','commands','connection']`；`:56-58` 注释说明装配顺序不能改（`getHandlePetRoute` 惰性取用、`startHelper` 必须最后）。
- **判断**：**需适配**。`cordis.patch.yml` 与 `dsh` 字段是「以 DSH 插件形式发布」的全部契约；若目标宿主不是 DSH，这份声明和 33 个 plugin 模块都要重写装配层，但**被装配的能力本体**（窗口/动画/菜单/语音/配置）不受影响。

### 3.12 附加能力（不在 11 项清单内，但真实存在且规模不小）

| 能力 | 路径 | 规模 | 证据 |
| --- | --- | --- | --- |
| HTTP 对外接口 23 个领域 | `src/host/routes/` | 49 文件（顶层 42 + `routes/config/` 7） | `routes/index.ts:36-60`；前缀 `/dsh-pet-7340`（`README.md:75`） |
| Cordis 对外服务 `petApi7340` | `src/client/app.ts`、`menu-service.ts`、`state-service.ts` | 4 文件 | `README.md:76`；`baifan.ts:6-8` |
| 设置页（卡片化） | `src/client/settings/` | **87 文件** | `glob dsh-pet/src/client/settings/**` |
| 聊天面板（独立 tab + 消息视图） | `src/client/chat/` | **34 文件**（含 locales 10） | `app.ts:20-22`（`registerPetChatTab`） |
| 玩法「吃白饭」 | `src/client/baifan/` + `baifan.ts` | 11 文件 | `baifan.ts:1-9` |
| 独立模式与桌面应用 | `src/standalone/`（66）+ `src/app/`（5） | 71 文件 | `standalone/llm-facade.ts`；`app/main.ts:1-7` |
| 系统通知与会话联动 | `host/plugin/session-*.ts`、`host/notify-events.ts` | 4 文件 | `src/host/index.ts:85-97` |
| 笔记 | `host/note/` | 4 文件 | `src/host/index.ts:115-117` |

---

## 4. 不得删除、不得降级的能力清单

> 判据：**删除或降级会造成用户可感知的功能倒退、数据丢失，或破坏对外契约**。名单按「后果」排序。

| # | 能力 | 不得降级的判据 | 证据 | 降级后的具体后果 |
| --- | --- | --- | --- | --- |
| 1 | 命中穿透的分区状态机 | 不是「整窗忽略鼠标」，是「光标分区 + 局部矩形 + 兜底轮询」三路协作 | `windows.js:50-67,151`；`pointer-target.js:73`；`windows.js:16`（60ms 兜底轮询） | 宠物区域不能拖拽/点击，或整窗吃掉桌面点击（后者更糟：用户无法操作宠物下面的窗口） |
| 2 | 动画 A/B 双 video 换源 + 世代号 | 「无缝衔接」是这个项目的卖点，单 video 换源必黑帧 | `view.ts:104-105`；`animation.ts:33-38,118` | 115 段动画每次切换闪黑/卡顿；点播回执丢失，第三方点播状态永远停在 pending |
| 3 | 素材格式选择（webm/mov） | Safari/WKWebView 能解码 VP9 但**丢弃 alpha**，表现成黑底 | `animation/media.ts:1-6,18-41` | macOS 用户看到黑底方块；这是已被上游明确踩过的坑 |
| 4 | JSONC 容忍读取 + 未知字段透传 | 用户手写 `//` 注释是常态；写路径复用同一解析器才能保住高级字段 | `config/jsonc.ts:52-58`；`config/constants.ts:44-74` | 一次保存就清空用户手写的注释与未知字段（数据丢失级） |
| 5 | `memory.json` 由宿主独占读写 | 浏览器与桌面共享同一份记忆，客户端不落盘 | `plugin/chat-memory.ts:118`；`routes/chat.ts:38` | 双端记忆分裂，同一只宠物两套对话上下文 |
| 6 | 待办/笔记分文件、分队列 | 笔记保存要重写整个文件，不能排在提醒后面 | `src/host/index.ts:112-117`（注释明确） | 「保存笔记时待办提醒卡住」或反之，串行化互相阻塞 |
| 7 | 余额失败不伪造数字 | 三种失败原因统一出口，`unsupported`/`credential-missing`/`fetch-error` 各有语义 | `balance/index.ts:22-37,47-53` | 用户看到 0 余额，误判账户状态 |
| 8 | 语音队列（并发 1、上限 3、28s 门禁） | 并发合成会让「先点先响」失效并打爆上游 | `speak.ts:16-17,25-26` | 连点多次回复时音频乱序/串音 |
| 9 | 多实例共享条目级字段 | `flattenConfigPets` 把 `animations`/`physics`/`font` 从条目吹进实例 | `shared/config.ts:19-21,22-50` | 同一只宠物多开时动画池/物理参数不一致 |
| 10 | `cordis.patch.yml` 的 `id` 行格式 | 商城预检用正则抓该行值，行尾注释会让整份提交判 `SUBMISSION_ENTRY_MISSING` | `cordis.patch.yml:12-19`；`:24` | 插件无法上架（且与 id 叫什么名字无关） |
| 11 | 23 个 HTTP 路由域 | 是「其他插件/脚本驱动桌宠」的唯一跨进程契约 | `routes/index.ts:36-60`；`README.md:75-85` | 第三方集成全部失效（含已发布的 `openapi.yaml` 契约） |
| 12 | 睡觉期「打扰端点」白名单 | 用白名单而非黑名单：新增端点默认放行，漏列只是「还能用」，不会「叫不醒」 | `routes/index.ts:62-70` | 改了判定方向会把维护动作/拖拽链路一起锁死，宠物叫不醒 |
| 13 | 8 语言字典与 `zh` 键集真源 | 漏翻在类型检查期报错，是唯一的翻译完整性保障 | `settings/locales/index.ts:2-4,20` | 静默回落到 `en`，非英语用户看到混排语言 |
| 14 | 桌面看门狗（topmost/taskbar） | Windows 上 `skipTaskbar` 只是一次性 `DeleteTab`，shell 重建后按钮复现 | `taskbar-watchdog.js:3-18`；`windows.js:12-13` | 任务栏出现多余图标；置顶被其他全屏应用挤下去后不再自愈 |
| 15 | `prepack` 构建链与 `files` 白名单 | `files` 收敛决定「发布出去的包能跑」，`prepack` 链保证构建与类型/素材检查不被跳过 | `package.json:61-75,89`；`electron-builder.yml:21-36`（两处独立真相） | 发了不带 `lib/` 或漏 `assets/webm` 的包；桌面打包里素材静默失效 |

---

## 5. 与 v1.3 第 2.3 节能力对账表的差异

> **前置声明（重要）**：`v1.3` 原文在本次审计环境中**不可达**——仓库内无 `docs/` 目录（`glob docs/**` 无结果），本机也未提供该文档。因此本节只能做**两类**差异：(a) 与任务书转述的 v1.3 摘要（11 项能力 + 若干细节）对账；(b) 与 v1.3 第 3.5 节转述的依赖结论对账。**未逐条比对 v1.3 原文，不得据此认为已覆盖其全部条目。**

| # | v1.3（据任务书转述） | 本次源码实测 | 差异性质 |
| --- | --- | --- | --- |
| 1 | 「IM 接入（platform/ 目录）」列为一项能力 | `src/` 下**没有** `platform/` 目录；`grep telegram\|discord\|feishu\|wechat\|onebot\|qqbot\|dingtalk` 零命中；23 个路由域无 IM 入口 | **v1.3 记入了本 commit 不存在的能力**（或 `platform/` 是笔误，实际指 `src/standalone` 的平台适配层/`src/standalone/shims`） |
| 2 | peer 依赖「8 个 `@deepseek-ai/*` 包」 | 实测 **9 个**：`cordis`、`dsh-agent-default-model`、`dsh-client-connection`、`dsh-client-ui-primitives`、`dsh-commands`、`dsh-credentials`、`dsh-home-paths`、`dsh-host-webserver`、`dsh-llm` | 数量口径错误（少算 1 个） |
| 3 | 11 项能力清单 | 另有 **8 项**未被列入：HTTP 对外接口（49 文件/23 域）、Cordis 服务 `petApi7340`、设置页 87 文件、聊天面板 34 文件、玩法「吃白饭」、笔记、独立模式 71 文件、系统通知与会话联动 | **覆盖不足**（其中 HTTP/Cordis 是唯一对外契约，优先级最高） |
| 4 | 只提到 `host/voice`（未给数量） | 实测 **24 文件**（12 源码 + 12 测试），4 个内置实现（edge / dsh / deepseek-tts / deepseek-asr），ASR 也在同一目录 | 规模被低估：语音是「说 + 听」两条链路，各带注册表与降级语义 |
| 5 | 「i18n 8 语言」只提 `settings/locales/` | 实际有**两套命名空间**：`settings/locales/`（`NS='pet.config'`，10 文件）与 `chat/locales/`（8 语言 + index，10 文件） | 覆盖不足（聊天面板文案独立一套） |
| 6 | 素材「webm 115 / preview 66.6MB」 | webm 115 ✓；preview 实测 **110 段 GIF**（不是 115），与动画数量不等 | 数量口径需修正（差 5 段预览） |
| 7 | 桌宠窗口只写「透明、置顶、DPI、命中穿透、多屏」 | 另有命中穿透的**五张状态表 + 60ms 兜底轮询**、Linux X11 任务栏/指针双模块、topmost/taskbar 双看门狗、`primary-scale.json` 缓存与探测子进程 | 覆盖不足（窗口层的复杂度远高于 5 个属性） |
| 8 | 「多宠物（app/main.ts + 配置）」 | `app/main.ts` 只是独立模式主进程；多宠物的真实机制在 `shared/config.ts:flattenConfigPets` + `ConfigPaths` 三层配置 + `windows.js` 的 `petId→BrowserWindow` | 定位偏差：能力不在 `app/main.ts`，而在 config 拍平 + 窗口表 |
| 9 | 「记忆（host/memory 或 powercontext）」二选一的表述 | 两层**同时存在**且职责不同：`memory.json`（对话记忆，宿主独占）与 PowerContext（长期检索记忆，每宠物一个 scope） | 表述含糊：不是「或」，是「两层」 |
| 10 | 未提「笔记」 | `host/note/` 4 文件 + 路由 + 气泡，与待办并列的用户级数据 | 漏项（有独立持久化文件与并发约束） |

---

## 6. 待人工确认事项

| # | 事项 | 为什么必须人工确认 | 建议核对方式 |
| --- | --- | --- | --- |
| 1 | `v1.3` 原文（尤其 2.3 与 3.5） | 本次环境不可达，第 5 节只能做摘要级对账 | 由 M0 决策方提供 v1.3 文件或章节原文 |
| 2 | `platform/` 到底指什么 | 源码里不存在；影响「IM 接入」是漏项还是笔误 | 对照 v1.3 原文与提交历史（本审计不做 git 操作） |
| 3 | M1–M6 的阶段定义 | 决定 §2 最后一列的最终取值 | 由 M0 决策方给出阶段定义后替换本列 |
| 4 | `@andresaya/edge-tts`（GPL-3.0-only）能否继续使用 | 与 MIT 代码许可、闭源分发目标可能冲突 | 法务结论；可选替代：仅保留 `builtin-deepseek-tts` / `builtin-dsh` |
| 5 | 上首软糖体（`assets/fonts/上首软糖体.ttf`）的商用授权 | 字体许可未在仓库任何文件中声明（`grep` 未命中字体许可说明） | 向字体发行方索取授权书后填入 `ASSET-LICENSES.md` |
| 6 | 形象授权链条（CC BY-NC-SA 4.0 → 商用禁令） | 决定整个产品能否商业化，不只是素材问题 | 联系原作者（B 站 @上善无形 / @ZipZipPipe）与形象声明人 |
| 7 | `assets/preview` 110 vs `webm` 115 | 影响素材链「一动画一预览」的完整性判断 | 补齐 5 段 GIF 或确认预览非必需 |
| 8 | 默认配置里 `pets` 的实例数与种类数 | 影响多宠物默认体验与迁移脚本 | 逐行核对 `dsh-pet/assets/config.jsonc`（本次未逐行读完） |
| 9 | PowerContext 是否随迁移一起保留 | 它是本机自建 HTTP 服务（endpoint + token），不属于本仓库 | 产品决策 + 运维可行性评估 |

---

## 7. 迁移处置汇总（按建议阶段）

| 阶段 | 处置为「保留并移植」 | 处置为「需适配」 | 处置为「待决策/新建」 |
| --- | --- | --- | --- |
| M1 | 桌宠窗口、穿透、DPI/多屏、Helper 生命周期、配置读写（JSONC） | Helper 协议与配置注入方式、`DSH_PET_*` 环境变量前缀 | — |
| M2 | 动画播放器、动画决策、菜单、气泡、交互物理、多宠物 | 窗口余量与气泡尺寸联动 | — |
| M3 | 8 语言字典、音色注册表/队列/缓存架构 | TTS/ASR 实现（GPL 依赖、宿主 `speechToText` 可选服务） | edge-tts 去留 |
| M4 | 待办、笔记、时间上下文、设置页表单 | 余额（凭证解析层）、设置页依赖的 `slots`/`locale`/`remote` 服务 | — |
| M5 | 对话记忆（`memory.json`） | 对话/碎碎念（`ctx.llm` 契约）、系统通知（session 事件） | PowerContext 去留 |
| M6 | 独立模式 + 打包链、玩法「吃白饭」 | HTTP 23 路由域挂载、Cordis 服务 `petApi7340` | IM 接入（若确需） |

---

**证据完备性说明**：本文所有路径均为本机真实文件；行号取自 `read` 输出；文件数为 `glob` 实测；未读取的字段/未核实的许可一律标注「待人工确认」。本次审计**没有**执行任何构建、测试、安装或 git 命令，因此所有结论均为**静态源码结论**，未经运行期验证。