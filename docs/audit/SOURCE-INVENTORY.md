# dsh-pet 源码清单（SOURCE-INVENTORY）

审计对象：本机克隆 `<REPO_ROOT>`（上游 `PC2005-cloud/dsh-pet`），HEAD = `7446334cdb0293a8c3889bde5f57e6da02169c69`，提交日期 2026-12-10；包根目录为 `dsh-pet/`（`package.json` 位于 `dsh-pet/package.json`，不在仓库根）。
审计日期：2026-12-11。
审计方法：只读源码 + 引用关系核对（`read` / `glob` / `grep`），未执行任何构建、测试或 git 操作；仓库内文件计数以 glob 实际结果为据，交接给定值另行标注。

## 1. 仓库根目录职责表

| 路径 | 职责（依据） | 规模 / 关键文件 |
| --- | --- | --- |
| `dsh-pet/` | 插件包根，可独立 npm 发布；全部可执行代码在此（`dsh-pet/package.json:1-101`） | 见第 2 节 |
| `assets/screenshots/` | 仅供 README 展示的运行截图，不含任何运行时代码（`README.md:98-107` 引用 8 张 png；`glob` 实测仅 `dsh-pet-running-1..8.png`） | 8 个 png |
| `scripts/` | 素材生成链（源视频 → 透明动画），Python / zsh / Swift，与插件运行时无关（各文件头） | 11 个文件，见下表 |
| `prompts/` | 动画生成提示词配方（绿幕规范 + 按秒分解），README 称「① 提示词（配方）」 | 3 个 md：`桌面宠物 10 秒动作提示词.md`、`睡觉动作提示词.md`、`系统通知图标 AI 生成提示词.md` |
| `tools/` | 开发工具：HTTP 接口调试页 + Cordis 客户端探针 + DPI 探针 + 透明 webm 预览页 | `api-tester.cjs`（同源代理 + CORS 补齐，`tools/api-tester.cjs:1-14`）、`api-tester.html`、`preview.html`（透明 WebM 预览）、`probe-dpi.cjs`（多屏异构 DPI 探针，`tools/probe-dpi.cjs:1-14`）、`cordis-probe/`（同页客户端插件示例 + mock 服务商，含 `test/*.test.mjs`） |
| `site/` | GitHub Pages 数据看板：`index.html` + `fetch_metrics.py`（用 gh CLI 抓 GitHub 指标、npm registry 抓下载量，写 `data.js`）+ `CNAME` + `logo.png`；由 `.github/workflows/site.yml` 定时部署 | 4 个文件 |
| `video/` | 素材源视频目录，`.mp4` 被 `.gitignore:8` 排除，仓库内只留水印 mask | `watermark_mask_v5.mkv`（`glob` 实测仅此一个） |
| `.github/workflows/` | 3 条流水线：`hevc-alpha.yml`（手动，VP9-alpha → HEVC-with-Alpha .mov，发布 `assets-mov` Release）、`release-app.yml`（tag `v*` 触发，构建三端绿色包并挂到已存在的 Release）、`site.yml`（定时抓指标并部署 Pages） | 3 个 yml |
| `.gitignore` / `.gitattributes` | 忽略 `step01..step04`、`pr/`、`prproj/`、`video/*.mp4`、`.tools/`、`dsh-pet/lib/`、`dsh-pet/runtime/electron-helper/shared-core.js`、`dsh-pet/dist-app/`、`dsh-pet/data/`（`.gitignore:1-46`） | — |
| 根文档 | `README.md`、`INSTALL.md`、`FEATURES.md`、`CONFIG.md`、`API.md`、`CORDIS.md`、`CORDIS-API.md`、`MAKE-YOUR-OWN-PET.md`、`openapi.yaml`（OpenAPI 3.1 契约，由 `dsh-pet/scripts/check-openapi.mjs` 校验）、`LICENSE`（MIT） | `glob pet-xiaobai/*.*` 实测 11 项 + `LICENSE` |
| `docs/` | 本次审计新建的文档目录，仓库此前不存在（`glob pet-xiaobai/docs/**` 无命中） | 本文件所在目录 |
| `.agents/` | 仓库自带的开发规范技能：`skills/{dsh-pet-dev,dsh-plugin-comment-spec,dsh-plugin-standards,git-commit,npm-release,task-guardrails}/SKILL.md`（`find .agents -type f` 实测 6 个文件）。**注意：`glob` 工具不匹配隐藏目录，用 `find` 复核才发现** | 6 个 SKILL.md |

仓库根 `scripts/`（素材链）11 个脚本，逐个依据文件头确认：

| 文件 | 作用（文件头依据） |
| --- | --- |
| `watermark_step01.py` | step01 去水印：`video/*.mp4` → `step01/*.mp4`，按 `video/watermark_mask_v5.mkv` 遮罩用第 5 近背景色填充（`scripts/watermark_step01.py:1-12`） |
| `chroma_step02.py` | step02 绿幕抠像：`step01` → `step02` 透明 WebM（`scripts/chroma_step02.py:1-16`） |
| `pr_import_step02.py` | 手工抠像导入：把 PR 导出的透明 `.mov` 从 `pr/` 直接转成 `step02/*.webm`，覆盖自动抠像结果（`scripts/pr_import_step02.py:1-12`） |
| `normalize_step03.py` | step03 归一化：等比缩放 + 脚底对齐到 2160×1215 透明画布（`scripts/normalize_step03.py:1-8`） |
| `encode_thumbs.py` | step04 转码：step03 母版 → 播放变体（`scripts/encode_thumbs.py:1-12`） |
| `encode_preview_gifs.py` | 附属步骤：`dsh-pet/assets/webm` → `dsh-pet/assets/preview` 的 README 用 GIF（`scripts/encode_preview_gifs.py:1-13`） |
| `check_alpha.py` | 校验 HEVC-with-Alpha `.mov` 的 alpha 通道是否真实存在（提取首帧 RGBA 判阈值，`scripts/check_alpha.py:1-7`） |
| `make_mask_black.py` | 从纯黑视频按亮度阈值生成精确水印 mask（`scripts/make_mask_black.py:1-4`） |
| `fill_nn.py` | 水印填充的底层实现：最近邻取色（scipy `distance_transform_edt`），被 step01 调用（`scripts/fill_nn.py:1-8`） |
| `encode_hevc_alpha.sh` | macOS 批量 HEVC-with-Alpha 编码：ffmpeg 解 VP9-alpha → BGRA 帧 → Swift 编码器（`scripts/encode_hevc_alpha.sh:1-16`） |
| `hevc_alpha_encoder.swift` | AVFoundation / VideoToolbox 的 `hevcWithAlpha` 编码器（`scripts/hevc_alpha_encoder.swift:1-16`） |

## 2. 包根 `dsh-pet/` 目录表

| 路径 | 职责（依据） |
| --- | --- |
| `src/` | 全部源码，5 个领域目录共 741 个文件（第 4 节） |
| `runtime/` | 桌面模式运行壳：`bootstrap.mjs` + `electron-helper/` 36 个文件（纯 CJS/经典脚本，**不参与 tsdown 构建**，直接作为资源发布，`dsh-pet/package.json:65`、`.gitignore:40`） |
| `assets/` | `webm/`（VP9-alpha 播放素材）、`preview/`（README GIF，不入包）、`fonts/`、`pic/`、`memes/`、`sound/`、`logo.png`、`main-character.png`、`config.jsonc`（内置默认配置） |
| `scripts/` | 构建 / 发布 / 开发脚本 17 个（第 5 节） |
| `lib/` | tsdown 构建产物（`lib/client.js`、`lib/index.js`、`lib/standalone.js`、`lib/app.js`、`lib/chat-panel.js`）与 `gen-types.mjs` 生成的 `lib/types/`；不入库（`.gitignore:39`） |
| `dist-app/` | electron-builder 输出（`win-unpacked` / `linux-unpacked` / `mac-arm64`），不入库（`.gitignore:43`） |
| `data/` | 独立模式本地数据目录，不入库（`.gitignore:46`） |
| `package.json` | 包清单；字段语义被作者逐条写在 `_comment` 数组里（`dsh-pet/package.json:25-42`） |
| `tsdown.config.mjs` | 构建配置，5 个入口（第 3 节） |
| `electron-builder.yml` | 应用打包配置（asar=true、npmRebuild=false、三端只出 `dir`） |
| `cordis.patch.yml` | DSH bundle patch，仅一条 `insert` 条目（`cordis.patch.yml:23-25`） |
| `tsconfig.json` / `tsconfig.test.json` / `tsconfig.types.json` | 三份 TS 配置（第 6 节） |
| `eslint.config.js` / `eslint.runtime.config.js` / `.prettierrc.json` / `.prettierignore` | 代码门禁（第 6 节） |
| `pnpm-workspace.yaml` / `pnpm-lock.yaml` | 单包工程 + 锁文件（`packages: []`，`pnpm-workspace.yaml:3`） |
| `README.md` | 包级说明（与仓库根 README 不同文件） |

## 3. 入口清单

`package.json` 声明的入口（`dsh-pet/package.json:43-60`）：

| 字段 | 值 | 说明 |
| --- | --- | --- |
| `type` | `module` | 本包是 ESM |
| `main` | `lib/index.js` | 宿主半侧入口（Cordis 插件：`name` / `inject` / `apply`，见 `src/host/index.ts:48-58`） |
| `bin` | `dsh-pet-standalone` → `lib/standalone.js` | 独立模式 CLI（`src/standalone/cli.ts`） |
| `exports["."]` | types `./lib/types/index.d.ts`，default `./lib/index.js` | 宿主半侧 |
| `exports["./client"]` | types `./lib/types/client/index.d.ts`，default `./lib/client.js` | 浏览器半侧，DSH 模块系统据此提供 `/plugins/dsh-pet/client.js`（`dsh-pet/package.json:30`） |
| `exports["./src/*"]`、`./cordis.patch.yml`、`./package.json` | 源码与 patch 直通导出 | — |

tsdown 5 个入口（`tsdown.config.mjs:36-127`）与产物：

| 入口名 | 源码 | 产物 | 关键配置 |
| --- | --- | --- | --- |
| `client` | `src/client/index.ts` | `lib/client.js` | platform node/target es2020；`@deepseek-ai/*`、`@electron/*`、`node:` 外部化；产物包 IIFE（`banner: ';(()=>{'`）以便同页重复执行不报重复声明（`tsdown.config.mjs:36-51`） |
| `index` | `src/host/index.ts` | `lib/index.js` | 保持 ESM，绝不包 IIFE（`tsdown.config.mjs:52-59`） |
| `standalone` | `src/standalone/cli.ts` | `lib/standalone.js` | target es2022（避开 `@oxc-project/runtime` 裸导入）；3 个 DSH 专有包用 `src/standalone/shims/*` alias 替换（`tsdown.config.mjs:60-82`） |
| `app` | `src/app/main.ts` | `lib/app.js` | target es2022；`electron` 外部化；`zod` / `openai` / `@anthropic-ai/sdk` / `@andresaya/edge-tts` 打进包，做到无 node_modules 也能跑（`tsdown.config.mjs:83-112`） |
| `chat-panel` | `src/standalone/settings-page/chat-mount.ts` | `lib/chat-panel.js` | platform browser；react/react-dom 打进包；同样包 IIFE（`tsdown.config.mjs:113-127`） |

补充：`npm run bundle` 只跑 tsdown；桌面渲染端另需 `npm run build:desktop-core` 生成 `runtime/electron-helper/shared-core.js`（`src/shared` 的 iife，挂 `window.PetShared`，`scripts/build-desktop-core.mjs:1-8`），`npm run types` 生成 `lib/types`（`scripts/gen-types.mjs:1-10`）。三者由 `npm run build`（`scripts/prepare.js`）串起来。

## 4. src 五个领域

| 域 | 文件数 | 职责 | 子目录 | 代表文件 |
| --- | --- | --- | --- | --- |
| `src/app` | 5 | 独立应用主进程：本机 HTTP 服务 + 插件宿主半边 + 桌面 Helper 同进程装配（`src/app/main.ts:1-7`） | 无子目录 | `main.ts`（启动装配、单实例锁、日志落盘）、`router.ts`（本机服务路由）、`desktop-auth.ts`（为本机 file 渲染端注入路由令牌）、`router.test.ts`、`desktop-auth.test.ts` |
| `src/client` | 237 | 浏览器/渲染半侧：宠物渲染、动画链、设置页、聊天面板（bundle 外壳 `src/client/index.ts:1-20`） | `pet/`、`chat/`、`settings/`、`baifan/` | `index.ts`（`window.__ModuleLoader__.load`）、`app.ts`（`makeFactory`）、`pet.ts`、`pet/playback-report.ts`、`settings/ui.ts`、`chat/panel.ts`、`baifan/scene.ts` |
| `src/host` | 272 | 宿主半侧：配置读写、HTTP 路由、余额、工作状态、桌面 Helper 的子进程管理、语音/记忆/待办/笔记 | `balance/`、`config/`、`helper/`、`memory/`、`note/`、`playback/`、`plugin/`、`routes/`、`todo/`、`voice/` | `index.ts`（Cordis `apply`，`inject` 6 个服务）、`plugin/setup.ts`、`routes/index.ts`、`routes/assets.ts`（素材服务）、`helper/child.ts`（唯一 spawn 点）、`config/validate.ts`、`http.ts`（Range/流式应答） |
| `src/shared` | 161 | 双端共用纯逻辑：物理、菜单、待办、笔记、聊天 DOM、余额档位；同时作为桌面渲染端的 `shared-core.js` 源 | `balance/`、`chat/`、`menu/`、`note/`、`physics/`、`todo/` | `index.ts`（iife 入口）、`constants.ts`、`physics/{collide,throw,squash,spring}.ts`、`menu/tree.ts`、`note/panel.ts`、`todo/render.ts` |
| `src/standalone` | 66 | 不依赖 DSH 的独立模式：伪 ctx、本机服务、AI 提供方、设置页、对 3 个 DSH 包的本地替身 | `ai-provider/`、`server/`、`settings-page/`、`shims/` | `cli.ts`（CLI 入口）、`context.ts`（伪 ctx）、`request-security.ts`（令牌）、`ai-provider/create.ts`、`settings-page/chat-mount.ts`（`lib/chat-panel.js` 入口）、`shims/dsh-llm.ts` |

合计 5 + 237 + 272 + 161 + 66 = 741（与交接实测一致；其中 `src/host` 272、`src/app` 5 经本次 glob 复核）。

## 5. dsh-pet/scripts 逐个说明

实测 17 个非测试文件（根级 13 + `dev/` 2 + `packaging/` 2），另有 `tests/` 11 个文件（第 7 节）。交接材料写「16 个」，与本次 glob 结果差 1，统计口径待人工确认（可能是把 `packaging/` 的两个资源文件算作一个或未计入）。

| 文件 | 用途（读文件头确认） | 关联 npm script |
| --- | --- | --- |
| `prepare.js` | 发布前完整构建 + 把 `package.json` 的 `files` 收敛成发布清单；幂等，唯一写操作是改 `files`（`scripts/prepare.js:1-10`、`47-50`） | `build` |
| `build-desktop-core.mjs` | 用 rolldown 把 `src/shared` 打成 `runtime/electron-helper/shared-core.js`（iife，`window.PetShared`），必须是经典脚本：`file://` 页面加载 ESM 受 CORS 限制（`scripts/build-desktop-core.mjs:1-8`） | `build:desktop-core` |
| `gen-types.mjs` | 用本地 tsc 生成 `lib/types`，布局对齐 `exports` 的 types 路径；tsdown 的 dts 管线与双入口不兼容故单列（`scripts/gen-types.mjs:1-10`） | `types` |
| `ensure-electron.mjs` | 下载并解压 Electron 到 `$DSH_HOME/electron`：`@electron/get` 负责下载/校验，`@electron-internal/extract-zip` 负责解压；默认版本 `45.5.0`、镜像 npmmirror（`scripts/ensure-electron.mjs:1-21`） | `ensure:electron` |
| `start-desktop.mjs` | 不经宿主手动拉起桌面 Helper：参数是成品配置地址，透传 `DSH_PET_CONFIG_URL`/缩放/Electron 路径，删 `ELECTRON_RUN_AS_NODE` 并注入 `DSH_PET_HOST_PID`（`scripts/start-desktop.mjs:1-20`） | `start:desktop` |
| `start-app.mjs` | 开发期直接拉起单进程应用（本机 Electron 跑 `lib/app.js`），不打包、不下载（`scripts/start-app.mjs:1-18`） | `start:app` |
| `dist.mjs` | electron-builder 薄封装，只出解包目录；默认只认本机已解压 Electron（`DSH_PET_ELECTRON_DIST` / `DSH_PET_ELECTRON_PATH` / `$DSH_HOME/electron`），`DSH_PET_ALLOW_ELECTRON_DOWNLOAD=1` 才允许下载（`scripts/dist.mjs:1-50`） | `dist` |
| `publish.mjs` | `npm publish` 封装：把 registry 钉死到 npmjs（全局是只读镜像），先核对登录与版本占用，脏工作区拒绝发布（`scripts/publish.mjs:1-25`） | `release` |
| `prepack-check.js` | 发布前健康检查：必需文件、待机素材、母版误入包、`client.js` 的官方 bundle 形态、`dsh.bundle`/`dsh.client` 声明、表情包与配置键对齐、包体积上限、`@oxc-project/runtime` helper 泄漏（`scripts/prepack-check.js:1-10`） | 被 `prepack` 调用 |
| `check-openapi.mjs` | 校验仓库根 `openapi.yaml`：YAML 可解析、`$ref` 可解析、3.1 基本要求、文档路径必须真实存在于 `src/host/routes`（防漂移）（`scripts/check-openapi.mjs:1-19`） | `check:openapi` |
| `check-import-cycles.mjs` | 相对导入环检测（只算运行时边，`import type` 不计）（`scripts/check-import-cycles.mjs:1-17`） | `check:cycles` |
| `test-register.mjs` | 测试入口预载：把 `test-ts-resolver.mjs` 注册成模块解析钩子，只注册不改策略（`scripts/test-register.mjs:1-9`） | 被 `test` 以 `--import` 引入 |
| `test-ts-resolver.mjs` | 测试进程专用解析钩子：给 `src/` 里无扩展名的相对 import 补 `.ts` / `/index.ts`（源码按 Bundler 解析写，Node ESM 要求完整说明符）（`scripts/test-ts-resolver.mjs:1-23`） | 同上 |
| `dev/mock-server.mjs` | 桌面 Helper 自测的 mock 宿主：只实现 `/dsh-pet-7340` 下 4 条只读端点，素材从包内 `assets/webm` 读，thumb 路径越界即 400（`scripts/dev/mock-server.mjs:1-19`） | `dev:mock` |
| `dev/subpath-proxy.mjs` | 子路径部署复现工具：剥掉 `/app/DeepSeek-Harness/fngateway` 前缀转发给本机 DSH，Cookie 与请求头原样透传（复现 issue #242）（`scripts/dev/subpath-proxy.mjs:1-18`） | `dev:subpath` |
| `packaging/linux-launcher.sh` | Linux 绿色包启动入口：正常启动，失败时用 `--no-sandbox` 重试一次（与宿主 `child.ts` 的回退语义一致）（`scripts/packaging/linux-launcher.sh:1-18`） | 由 `electron-builder.yml:66-68` 作为 extraFiles 带入 |
| `packaging/dsh-pet.desktop` | 自定位的 .desktop 启动器（`Exec` 用 `%k` 找自身目录，不写死绝对路径、不写 Icon）（`scripts/packaging/dsh-pet.desktop:1-13`） | 同上 |

## 6. 配置文件清单

| 文件 | 内容要点 |
| --- | --- |
| `tsconfig.json` | target ES2020、module ESNext、`moduleResolution: Bundler`、`strict`、`allowImportingTsExtensions`、`verbatimModuleSyntax`；`include: ["src"]`，`exclude: ["src/**/*.test.ts"]`（`tsconfig.json:1-21`） |
| `tsconfig.test.json` | 测试专用（覆盖被 exclude 的 `*.test.ts`），由 `typecheck` 的第二条 `tsc -p` 使用（`dsh-pet/package.json:92`） |
| `tsconfig.types.json` | 声明生成专用，被 `scripts/gen-types.mjs` 调用（`scripts/gen-types.mjs:1-10`） |
| `eslint.config.js` | flat config：`js.recommended` + `typescript-eslint.recommended` + `react-hooks`（仅 `src/client/**/*.ts`）；忽略 `lib/**`、`scripts/**`、`assets/**`、`runtime/**`；TS 文件关闭 `no-undef`（`eslint.config.js:1-30`） |
| `eslint.runtime.config.js` | 桌面 Helper 门禁，**只查 `no-undef`**：这批是经典脚本、无 tsc，靠 `index.html` 的加载顺序共享顶层全局，故显式声明契约全局，其余一律报错（`eslint.runtime.config.js:1-11`）；入口 `npm run check:runtime` |
| `.prettierrc.json` | `singleQuote`、`trailingComma: all`、`printWidth: 120` |
| `.prettierignore` | 格式化忽略清单 |
| `tsdown.config.mjs` | 5 入口构建配置（第 3 节） |
| `electron-builder.yml` | `asar: true`、`npmRebuild: false`、`electronVersion: 45.5.0`；`files` 白名单只带 `lib/**`、`runtime/**`、`assets/{webm,fonts,pic,memes,sound}` + `config.jsonc` + `logo.png`；`win/linux/mac` 的 `target` 均为 `dir`（`electron-builder.yml:21-81`）；`extraMetadata.main: runtime/bootstrap.mjs`（第 18-19 行） |
| `cordis.patch.yml` | 一条 `insert`：`id: dsh-pet`、`name: dsh-pet`（`cordis.patch.yml:23-25`）；文件头写明 id 必须与包名一致、插件行不能写行尾注释（商城预检正则） |
| `pnpm-workspace.yaml` | `packages: []`（单包工程）+ `allowBuilds`、`minimumReleaseAgeExclude`（一串 `@deepseek-ai/*` 与 `openai`）、`overrides.rolldown: 1.0.0-beta.7`（`pnpm-workspace.yaml:1-35`） |
| `pnpm-lock.yaml` | lockfileVersion 9.0（交接实测） |

## 7. 测试布局

- 单元测试：`node:test` + `--experimental-strip-types` 直跑 TS 源文件，命令为 `node --experimental-strip-types --import ./scripts/test-register.mjs --test "src/**/*.test.ts"`（`dsh-pet/package.json:91`）。`test-register.mjs` 只注册 `test-ts-resolver.mjs`（补 `.ts` 扩展名），不改解析策略（`scripts/test-register.mjs:1-9`）。测试文件数 **271 个 `*.test.ts`**（交接实测；本次未逐一枚举）。
- 脚本测试：`scripts/tests/` 下 10 个 `*.test.mjs`（`autostart`、`desktop-macos`、`flight-broadcast`、`linux-activate`、`packaged-dpi-probe-entry`、`range`、`settings`、`user-data`、`x11-pointer`、`x11-taskbar`）+ `settings.fixture.js` + `README.md`。`npm run test:scripts` 显式列了 8 个纯 Node 用例（不含 `settings` 与 `desktop-macos`）（`dsh-pet/package.json:99`），`npm run test:ui` 跑整目录（`dsh-pet/package.json:98`）。
- Playwright：devDependency `playwright@1.63.0`（`dsh-pet/package.json:164`），只出现在两个文件——`scripts/tests/settings.test.mjs` 用 `chromium`（文件头提示首次需 `pnpm exec playwright install chromium`），`scripts/tests/desktop-macos.test.mjs` 用 `_electron` 拉起打包产物。
- CI 现状：`.github/workflows` 只有 `hevc-alpha.yml` / `release-app.yml` / `site.yml`，**没有单测 CI**；`release-app.yml` 在打包前跑 `npm run test:scripts`（`release-app.yml:109-110`），Playwright 两个用例不在任何 workflow 中。

## 8. 与文档 v1.3 的差异

前提说明：本次审计任务未提供 v1.3 正文，以下差异按交接说明中「v1.3 依据 704 文件快照、pnpm workspace、cordis 耦合几乎消失」等表述与仓库实测逐条对照；凡无法用源码直接判定的，标注待人工确认。

1. **文件规模：704 → 741。** 实测 `src` 741 个文件（app 5 / client 237 / host 272 / shared 161 / standalone 66），其中 `src/host` 272 与 `src/app` 5 经本次 glob 复核一致；`scripts` 另有 17 个非测试文件、`runtime` 37 个文件。v1.3 的 704 属旧快照，所有「按文件计」的结论都需按 741 重算。
2. **pnpm 不是多包 workspace。** `pnpm-workspace.yaml:3` 为 `packages: []`，文件头写明「单包工程」；该文件真正的作用是 `allowBuilds`、`minimumReleaseAgeExclude` 与 `overrides.rolldown`。若 v1.3 把它描述成 workspace 多包结构，需改为「单包 + pnpm 配置载体」。
3. **cordis 耦合不是「几乎消失」，而是「入口仍在、patch 收缩」。** 一方面 `cordis.patch.yml` 只剩 1 条 `insert` 条目（`cordis.patch.yml:23-25`）；另一方面 `src/host/index.ts:50` 仍 `inject` 6 个服务（`webServer`/`agentDefaultModel`/`credentials`/`llm`/`commands`/`connection`），`package.json` 仍保留 9 个 `@deepseek-ai/*` peerDependencies（`dsh-pet/package.json:132-144`），`tsdown` 仍把 `@deepseek-ai/*` 外部化（`tsdown.config.mjs:42`）。准确表述应为「Cordis 装配面从配置树收缩到单条 patch，但运行时服务注入与 peer 依赖仍是强耦合」。
4. **构建入口是 5 个，不是 4 个。** `tsdown.config.mjs` 有 5 份配置（client / index / standalone / app / chat-panel，`tsdown.config.mjs:36-127`）；仓库内仍留旧说法：`release-app.yml:95`、`219`、`336` 的步骤名写作「构建 lib（四个入口）」。若 v1.3 采信了该注释，需改为 5 个。
5. **`src` 是 5 个领域目录，不是 4 个。** 仓库根 `README.md:306-314` 的项目结构树只列 `host`/`client`/`shared`/`standalone`，漏掉 `src/app`（独立应用主进程，5 个文件，含单实例锁与令牌注入）。以 README 为基准的文档会低估入口形态。
6. **测试门禁不是「零」。** 无单测 CI 成立，但 `release-app.yml:109-110` 会跑 `npm run test:scripts`（8 个 `.mjs`），且 `prepack` 链路上挂了 `typecheck`/`lint`/`check:cycles`/`check:runtime`/`format:check`/`prepack-check`/`check:openapi`（`dsh-pet/package.json:89`）。若 v1.3 断言「完全没有测试进入流水线」，需修正为「单测（含 Playwright UI 用例）不进 CI，脚本级测试进发版流水线」。
7. **仓库内文档漂移（可作为 v1.3 引用的风险提示）。** `.gitignore:35` 仍提示「克隆后先 `npm run prepare:webm`」，但 `package.json` 已无该脚本；`scripts/encode_thumbs.py:11-12` 仍写「同步到 `dsh-pet/assets/thumb/`」，实际发布目录是 `assets/webm`（`dsh-pet/package.json:64`）。引用仓库注释做结论时需以 `package.json` / `tsdown.config.mjs` 为准。
8. **未能核对的部分。** v1.3 若无正文，其关于「无原生模块 / 无数据库（JSONC 持久化）」的表述与实测一致：`electron-builder.yml:8` 明确「没有原生模块需要 unpack」，配置走 JSONC（`src/host/config/jsonc.ts` 存在），`package.json` 无数据库依赖。其余章节级差异（尤其窗口/IPC 描述）见 `ELECTRON-ARCHITECTURE.md` 第 7 节的差距表。