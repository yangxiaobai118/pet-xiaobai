# dsh-pet 依赖审计报告（M0 · DEPENDENCY-REPORT）

- **审计对象**：本机 clone `<REPO_ROOT>`（上游 `PC2005-cloud/dsh-pet`），HEAD `7446334cdb0293a8c3889bde5f57e6da02169c69`（2026-12-10）；被审包为 `dsh-pet/`（`dsh-pet/package.json` 版本 **0.4.13**）。
- **审计日期**：2026-12-11
- **审计方法**：纯只读静态审计——只用 `read` / `glob` / `grep`，读取 `dsh-pet/package.json`、`dsh-pet/pnpm-lock.yaml`、`dsh-pet/pnpm-workspace.yaml`、`dsh-pet/electron-builder.yml`、源码 import 语句，以及 `dsh-pet/node_modules/.pnpm/` 下已安装包的 `package.json` 许可字段。**未执行** `pnpm install` / `npm ls` / `license-checker` / 任何 git 或网络操作，因此依赖树统计是**lockfile 口径**，不是运行期解析结果；所有数字均给出统计方法与误差范围。
- **口径**：`^` 依赖写「声明范围 → lock 解析版本」；未在本次读取到许可字段的一律写「待核」，不做推断。

---

## 1. 依赖总览

| 类别 | 数量 | 说明 | 证据 |
| --- | --- | --- | --- |
| `dependencies`（runtime） | **6** | 随 npm 包安装到用户侧 | `dsh-pet/package.json:106-113` |
| `peerDependencies` | **11** | 其中 **9 个 `@deepseek-ai/*`** + `react` + `react-dom`，由宿主提供，本包不打包 | `dsh-pet/package.json:132-144` |
| `devDependencies` | **26** | 构建 / 类型 / lint / 打包 / 浏览器测试 | `dsh-pet/package.json:145-172` |
| 直接依赖合计 | **43** | 6 + 11 + 26 | 同上 |
| 包管理器 | **pnpm**（lockfile v9.0） | 不是 npm | `dsh-pet/pnpm-lock.yaml:1`；`dsh-pet/pnpm-lock.yaml:3-5`（`autoInstallPeers: true`） |
| `engines.node` | `>=22.12.0` | 下限由 `@electron/get@5.1.0` 的 engines 决定 | `dsh-pet/package.json:103-105`；`:40` 注释 |

> **与任务书转述的一处修正**：peer 里的 `@deepseek-ai/*` 不是 8 个而是 **9 个**（多出 `@deepseek-ai/dsh-llm`）。见 `package.json:133-141`。

---

## 2. 直接依赖全表

### 2.1 runtime（`dependencies`，6 个）

| 包 | 声明 → 解析版本 | 用途（源码核实） | 许可 | 证据 |
| --- | --- | --- | --- | --- |
| `@andresaya/edge-tts` | `^1.9.1` → **1.9.1** | Edge 在线 TTS 的实现层，由 `host/voice/edge.ts` **动态 import**（失败收敛为单一错误类型）；`builtin-edge.ts` 把它接到 `VoiceProvider` 契约上 | **GPL-3.0-only**（重大风险，见 §6） | `src/host/voice/edge.ts:2,15,39`；`src/host/voice/builtin-edge.ts:8-33`；`node_modules/.pnpm/@andresaya+edge-tts@1.9.1/.../package.json:19` |
| `@anthropic-ai/sdk` | `0.135.0` → **0.135.0** | 独立模式下 Anthropic 兼容端点的对话流式调用 | MIT | `src/standalone/ai-transport.ts:10`；`.../@anthropic-ai+sdk@0.135.0_zod@4.6.7/.../package.json:11` |
| `@electron-internal/extract-zip` | `^1.0.5` → **1.0.5** | 解压 Electron 发行包（跨平台 symlink / 权限，不依赖系统 unzip/tar） | BSD-2-Clause | `scripts/ensure-electron.mjs:6,16`；`.../@electron-internal+extract-zip@1.0.5/.../package.json:4,52` |
| `@electron/get` | `^5.1.0` → **5.1.0** | 下载 Electron（URL 拼装、镜像、SHA256、缓存复用） | MIT | `scripts/ensure-electron.mjs:5,15`；`.../@electron+get@5.1.0_supports-color@7.2.0/.../package.json:9` |
| `openai` | `7.39.0` → **7.39.0** | 独立模式下 OpenAI 兼容端点的对话流式调用 | Apache-2.0 | `src/standalone/ai-transport.ts:9`；`.../openai@7.39.0_undici@7.30.0_ws@8.22.0_zod@4.6.7/.../package.json:10` |
| `zod` | `4.6.7` → **4.6.7** | 独立模式 AI 设置/请求 schema 校验 | MIT | `src/standalone/ai-config.ts:10`、`ai-provider/limits.ts:8`、`settings.ts:9`；`.../zod@4.6.7/.../package.json:5` |

> **更正（lead 复核，2026-12-11）**：下面这段原为静态推断，结论**错误**，已实测推翻。
>
> 事实：`tsdown.config.mjs:98-105` 对 app 与 standalone 两个入口把 `@andresaya/edge-tts` 列入 `noExternal`（注释原文「应用产物无 node_modules，必须内联」），因此 GPL 代码被**内联进构建产物**，不依赖 `node_modules` 是否随包。实测链路：
> 1. `lib/dist-DpF6qLoG.js`（149 KB）中出现 `speech.platform.bing.com` 2 次、`Sec-MS-GEC`；
> 2. `electron-builder.yml:22` 的 `files` 含 `lib/**`，该 chunk 进包；
> 3. `grep -ac "speech.platform.bing.com" dist-app/win-unpacked/resources/app.asar` = **2**。
>
> 结论：**绿色包里确实带着 GPL-3.0 代码**，`!node_modules/**` 没有规避任何许可问题。Edge 音色在桌面模式可用（`src/host/voice/edge.ts:6-9` 的注释也明说了内联意图）。

**原推断（已推翻，保留以记录判断过程）**：`electron-builder.yml:21-36` 的 `files` 排除了 `node_modules/**`，`:5-8` 注释说明 `lib/app.js` 只把 `zod` 打进来，另两个动态 import「永不执行」。由此推断绿色包里没有该依赖——该推断漏掉了 `tsdown` 的 `noExternal` 内联。

### 2.2 peer（11 个：9 个 `@deepseek-ai/*` + react/react-dom）

| 包 | 声明范围 | dev 锁定版本 | 用途（源码核实） | 许可 | 证据 |
| --- | --- | --- | --- | --- | --- |
| `@deepseek-ai/cordis` | `~4.1.0` | 4.1.0 | 插件运行时（`ctx`、`inject`、服务注册） | MIT | `package.json:133,146`；`.../@deepseek-ai+cordis@4.1.0_.../package.json:33` |
| `@deepseek-ai/dsh-agent-default-model` | `^0.2.0-rc.1` | 0.2.2-rc.5 | 取当前服务商/模型（对话与碎碎念同源） | 待核 | `package.json:134,147`；`src/host/index.ts:49-50` |
| `@deepseek-ai/dsh-client-connection` | `^0.2.0-rc.1` | 0.2.2-rc.5 | 浏览器半侧注入依赖（`dsh.client.inject`） | 待核 | `package.json:135,148,125-130` |
| `@deepseek-ai/dsh-client-ui-primitives` | `^0.2.0-rc.1` | 0.2.2-rc.5 | 设置页 UI 原语/图标（取不到只降级图标） | 待核 | `package.json:136,149`；`src/client/app.ts:37-43` |
| `@deepseek-ai/dsh-commands` | `^0.2.0-rc.1` | 0.2.2-rc.5 | 注册 `/balance` `/pet` `/chat` 斜杠命令 | 待核 | `package.json:137,150`；`src/host/index.ts:250-270` |
| `@deepseek-ai/dsh-credentials` | `^0.2.0-rc.1` | 0.2.2-rc.5 | 凭据解析 `credentialRef('DEEPSEEK_API_KEY')` | 待核 | `package.json:138,151`；`src/host/index.ts:38,149` |
| `@deepseek-ai/dsh-home-paths` | `^0.2.0-rc.1` | 0.2.2-rc.5 | 解析 `$DSH_HOME` 等路径 | 待核 | `package.json:139,152`；`src/standalone/shims/dsh-home-paths.ts` |
| `@deepseek-ai/dsh-host-webserver` | `^0.2.0-rc.1` | 0.2.2-rc.5 | 挂 `/dsh-pet-7340` 路由的 web 服务 | 待核 | `package.json:140,153`；`src/host/index.ts:231` |
| `@deepseek-ai/dsh-llm` | `^0.2.0-rc.1` | 0.2.2-rc.5 | 对话/碎碎念的统一 LLM 抽象（`BlockAssembler`/`createUserMessage`） | 待核 | `package.json:141,154`；`src/host/chat.ts:13`、`whisper.ts:13` |
| `react` | `^18.2.0` | 18.2.0 | 浏览器半侧渲染 | MIT | `package.json:142,166`；`.../react@18.2.0/.../package.json:10` |
| `react-dom` | `^18.2.0` | 18.2.0 | 图标同步渲成 SVG（`createRoot`/`flushSync`） | 待核 | `package.json:143,167`；`src/client/app.ts:48-53` |

**为什么 peer 里同时出现 devDependencies**：`package.json:39` 的 `_comment` 明说——peer 由宿主提供、本包不打包，dev 里再列一份只为类型检查与本地安装。

### 2.3 dev（26 个）

| 包 | 声明 → lock 解析 | 用途 | 证据 |
| --- | --- | --- | --- |
| `@deepseek-ai/cordis` | `4.1.0` → 4.1.0 | 见 §2.2（dev 副本供 tsc） | `package.json:146` |
| `@deepseek-ai/dsh-agent-default-model` | `0.2.2-rc.5` | 同上 | `package.json:147` |
| `@deepseek-ai/dsh-client-connection` | `0.2.2-rc.5` | 同上 | `package.json:148` |
| `@deepseek-ai/dsh-client-ui-primitives` | `0.2.2-rc.5` | 同上 | `package.json:149` |
| `@deepseek-ai/dsh-commands` | `0.2.2-rc.5` | 同上 | `package.json:150` |
| `@deepseek-ai/dsh-credentials` | `0.2.2-rc.5` | 同上 | `package.json:151` |
| `@deepseek-ai/dsh-home-paths` | `0.2.2-rc.5` | 同上 | `package.json:152` |
| `@deepseek-ai/dsh-host-webserver` | `0.2.2-rc.5` | 同上 | `package.json:153` |
| `@deepseek-ai/dsh-llm` | `0.2.2-rc.5` | 同上 | `package.json:154` |
| `@eslint/js` | `^10.0.1` | flat config 基础规则集 | `package.json:155`；`eslint.config.js` |
| `@types/node` | `^26.2.0` → 26.2.0 | Node 类型 | `package.json:156`；`tsconfig.json` |
| `@types/react` | `^18.2.0` → 18.3.31 | React 类型 | `package.json:157` |
| `@types/react-dom` | `^18.2.0` → 18.2.0 | ReactDOM 类型 | `package.json:158` |
| `electron-builder` | `^26.15.3` → 26.15.3 | 打绿色包（win/linux/mac 均为 `dir` 目标） | `package.json:159`；`electron-builder.yml:1-81` |
| `eslint` | `^10.9.0` → 10.9.0 | lint（`npm run lint` = `eslint .`） | `package.json:160,94` |
| `eslint-plugin-jsdoc` | `^65.4.2` | JSDoc 规则（模块头注释风格） | `package.json:161` |
| `eslint-plugin-react-hooks` | `^7.1.1` | hooks 规则 | `package.json:162`；`eslint.config.js` |
| `js-yaml` | `^5.4.2` | 校验 `openapi.yaml` 与 YAML 配置（脚本层） | `package.json:163`；`scripts/check-openapi.mjs:15`；`scripts/tests/packaged-dpi-probe-entry.test.mjs:15` |
| `playwright` | `1.63.0` | 设置页/桌面壳的真实浏览器冒烟（`chromium`、`_electron`） | `package.json:164`；`scripts/tests/settings.test.mjs:9`；`scripts/tests/desktop-macos.test.mjs:9` |
| `prettier` | `^3.9.6` | 格式化（`format` / `format:check`） | `package.json:165,96-97`；`.prettierrc.json` |
| `react` | `^18.2.0` → 18.2.0 | 见 §2.2 | `package.json:166` |
| `react-dom` | `^18.2.0` → 18.2.0 | 见 §2.2 | `package.json:167` |
| `rolldown` | `1.0.0-beta.7` | tsdown 的底层打包器；`pnpm-workspace.yaml:34-35` 用 `overrides` 强制全树统一 | `package.json:168`；`pnpm-workspace.yaml:34-35` |
| `tsdown` | `^0.8.0` → 0.8.0 | 双入口构建（`lib/index.js` + `lib/client.js` + `lib/standalone.js`） | `package.json:169,77`；`tsdown.config.mjs` |
| `typescript` | `^5.5.0` → 5.5.2 | 类型检查（`tsc --noEmit` + `tsconfig.test.json`） | `package.json:170,92` |
| `typescript-eslint` | `^8.67.0` → 8.67.0 | TS lint | `package.json:171` |

---

## 3. 依赖树规模（lockfile 口径）

### 3.1 统计方法（可复现）

对 `dsh-pet/pnpm-lock.yaml`（**5380 行**）做结构性 grep：

| 统计量 | 方法 | 结果 |
| --- | --- | --- |
| importer 数 | `^(packages\|snapshots\|importers):` 定位三段；`importers:` 下 2 空格键 | **1**（`.`，`:12`），即单包工程 |
| `packages:` 段（唯一「包+版本」条目） | `^    resolution: ` 命中数（每个 packages 条目恰好一行 `resolution`，snapshots 段没有） | **595** |
| `snapshots:` 段（安装实例，含 peer 组合） | 2 空格缩进键中含 `@` 的条目共 **1190**（`^  \S+@\S+:`），减去 packages 段 595 | **595** |
| lock 二级键总数 | `^  \S+:$` = **957**（其中 595 为 packages 键、361 为「键独占一行」的 snapshot 键、1 为 importer 键）；剩余 234 个 snapshot 写成 `键: {}` 单行形式，不被该式匹配 | 957 + 234 = **1191** ≈ 595 + 595 + 1 |
| 段边界 | `packages:` 在 `:112`，`snapshots:` 在 `:2693` | packages 段 2580 行 / snapshots 段 2688 行 |

### 3.2 结论与误差说明

- **lockfile 口径：595 个「包@版本」、595 个安装实例、约 1190 个 lock 条目 + 1 个 importer**。相对 43 个直接依赖，传递依赖约 **560 余个版本级条目**。
- **误差 1（口径偏大）**：595 里包含**全平台可选二进制**（`@rolldown/binding-*` 11 个、`@oxc-parser/binding-*` 10 个、`@oxc-resolver/binding-*` 12 个、`@oxc-transform/binding-*` 10 个、`node-addon-require-builtin-*` 9 个），单平台实际安装量明显小于 595。本次未按 `os`/`cpu` 字段逐条过滤——那需要执行脚本，超出只读审计范围。
- **误差 2（无法交叉验证）**：`dsh-pet/node_modules/.pnpm/` 目录存在（说明依赖已安装），但目录数需 shell 计数，本次未统计，故无法核对「lock 条数 = 实际目录数」。
- **误差 3（peer 自动安装）**：`pnpm-lock.yaml:3-5` 开 `autoInstallPeers: true`，peer 依赖被真实装进树里；`importers:` 段只列 `dependencies`/`devDependencies`，所以「直接依赖 43」与「importer 条目 32」不是同一口径（差的 11 个就是 peer）。
- **明确声明：以上为估算，不伪造精确安装包数**。要拿到精确值需在可执行环境跑 `pnpm licenses list --json` / `pnpm list --depth Infinity`。

---

## 4. 原生模块结论：**本包运行时零原生模块**

### 4.1 判断依据（5 条独立证据）

| # | 证据 | 结论 |
| --- | --- | --- |
| 1 | `electron-builder.yml:39` `npmRebuild: false`；`:8` 注释「没有原生模块需要 unpack」；`:38` `asar: true` 且无 `asarUnpack` | 打包器层面**不重建**任何原生模块，也没有需要解包出 asar 的 `.node` |
| 2 | `pnpm-lock.yaml` 中 `^    requiresBuild: true` **0 命中** | pnpm 只为「带安装脚本（node-gyp / prebuild 下载 / postinstall 编译）」的包写该标记；零命中 = 安装期**没有任何包需要跑构建脚本** |
| 3 | `grep 'node-gyp\|prebuild\|node-addon-api\|binding\.gyp\|nan@'` 于 lock：**3 命中且全是 node-gyp**（`:2054`、`:3105`、`:4751`） | 无 `prebuild-install`、无 `node-addon-api`、无 `nan`、无任何 `binding.gyp` 相关依赖 |
| 4 | `node-gyp@12.4.0` 的唯一引用方是 `@electron/rebuild@4.2.1`（`pnpm-lock.yaml:3099-3105`），而 `@electron/rebuild` 只被 `electron-builder` 的 dev 链拉入 | node-gyp 属**开发期**打包工具，不进本包运行时，也不会在用户安装时执行 |
| 5 | 6 个 runtime 依赖的传递闭包：`@andresaya/edge-tts` → `commander` + `ws`；`openai` → `undici`/`ws`/`zod`；`@anthropic-ai/sdk` → `@opentelemetry/api`/`json-schema-to-ts`/`standardwebhooks`；`zod`、`@electron/get`、`@electron-internal/extract-zip`（无依赖，`pnpm-lock.yaml:413-415`） | 全部是纯 JS 包；`extract-zip` 的 package 描述「native zip extraction」指**用 Node 原生 API**，不是原生扩展 |

### 4.2 需要区分的三类「二进制」

| 类别 | 例子 | 是否需编译器 | 是否进发布产物 |
| --- | --- | --- | --- |
| 预编译 N-API 二进制（按平台拆包） | `@rolldown/binding-win32-x64-msvc`、`@oxc-parser/binding-*`、`@oxc-resolver/binding-*`、`@oxc-transform/binding-*` | 否（下载即用） | **否**——`files` 白名单不含 `node_modules`（`package.json:61-75`），`electron-builder.yml:36` 显式 `!node_modules/**` |
| 预编译原生 addon（peer 链） | `node-addon-require-builtin@0.1.10`（9 个平台子包），是 `@deepseek-ai/cordis-plugin-loader` 的**可选 peer**（`pnpm-lock.yaml:215-217`） | 否 | **否**（peer 由宿主提供） |
| Electron 运行时本体 | `@electron/get` 下载的 `electron.exe`（`electronVersion: 45.5.0`，`electron-builder.yml:42`） | 否 | 是（打包产物的一份） |

> **结论**：`npm i dsh-pet` 与绿色包都不会触发任何 node-gyp / prebuild 编译；零原生模块成立。唯一需要留意的不是构建，而是**体积**：dev 链里为多平台准备的可选二进制让 lockfile 显得比实际安装大得多。

---

## 5. `@deepseek-ai` peer 包的可用性与缺失处置

### 5.1 可用性

| 事实 | 证据 |
| --- | --- |
| 9 个 `@deepseek-ai/*` peer 全部在公共 registry 可解析、可安装，锁定到 **0.2.2-rc.5**（`cordis` 为 4.1.0），已实测可安装 | `pnpm-lock.yaml:32-111`（importers 段逐个列出 `specifier` 与 `version`）；任务书给出的 0.2.2-rc.5 实测结论 |
| 已装进本机 `node_modules/.pnpm/`（存在 `@deepseek-ai+cordis@4.1.0…`、`@deepseek-ai+dsh-llm@0.2.2-rc.5…` 等目录） | `glob dsh-pet/node_modules/.pnpm/*/node_modules/@deepseek-ai/cordis/package.json` 命中 |
| 版本新鲜度受 pnpm 的 `minimumReleaseAge` 策略约束，故在 workspace 配置里对 25 个 `@deepseek-ai/*@0.2.2-rc.5` 与 `openai@7.39.0` 显式豁免 | `pnpm-workspace.yaml:7-33` |
| 声明的 DSH 兼容版本只有三版且全为 compatible | `package.json:118-124`（`0.2.2-alpha.2` / `0.2.2-rc.1` / `0.2.2-rc.5`） |

### 5.2 「缺失时怎么办」建议（按代价从低到高）

1. **运行期探测 + 降级（项目已具备的范式）**：`inject` 只声明必须的 6 个服务（`src/host/index.ts:50`），可选能力一律经 `setup.optionalService(...)` 取（例：语音识别 `src/host/index.ts:141`）。新宿主若缺某服务，沿用「取不到 → `unsupported`」而不是启动失败。
2. **独立模式 shim 兜底（已有现成实现）**：`src/standalone/shims/dsh-llm.ts`、`dsh-credentials.ts`、`dsh-home-paths.ts` 三个替身证明「脱离 DSH 也能跑一半能力」。若目标环境缺 peer，最省事的做法是把这三个 shim 提升为正式适配层，而不是改业务代码。
3. **peer 范围放宽**：把 `^0.2.0-rc.1` 放宽为 `>=0.2.0-rc.1 <0.3.0`（`cordis` 保持 `~4.1.0`），并在 `dsh.compatibility.dshReleases` 里同步增删版本——注意该字段要求「只保最新三版，新增一版删最旧一版」（`package.json:33`）。
4. **`peerDependenciesMeta` 标记 optional**：对 `dsh-commands` / `dsh-host-webserver` / `dsh-client-ui-primitives` 这类「缺了只少一块 UI」的包加 `optional: true`，避免宿主安装时严格校验失败。**注意**：本包当前**没有** `peerDependenciesMeta` 段，`autoInstallPeers: true` 会把它们全部强装——这在宿主版本不匹配时反而是风险源。
5. **不推荐**：把 `@deepseek-ai/*` 塞进 `dependencies`。这些包体积大、且与宿主版本强耦合，双份安装会出现「两个 Cordis 运行时」的经典故障。

---

## 6. 许可风险

### 6.1 代码许可

| 项 | 结论 | 证据 |
| --- | --- | --- |
| 本包代码 | **MIT**（Copyright (c) 2026 PC2005-cloud） | `dsh-pet/LICENSE:1-3`；`package.json:102` |
| 仓库文档是否另有许可声明 | README 只有一节「许可」，代码部分写 MIT | `README.md:334-340` |
| **运行时依赖里的强 copyleft** | **`@andresaya/edge-tts` = GPL-3.0-only**（runtime 依赖，非 dev） | `node_modules/.pnpm/@andresaya+edge-tts@1.9.1/.../package.json:19`；`package.json:107` |
| 其余 runtime | Apache-2.0（openai）、MIT（anthropic sdk / zod / @electron/get）、BSD-2-Clause（extract-zip） | 见 §2.1 |
| `@deepseek-ai/*` | 已核 `cordis` 为 MIT；其余 8 个**待核** | `.../@deepseek-ai+cordis@4.1.0.../package.json:33` |

> **后续处置（M1，2026-12-11）**：该依赖已整体移除，改为自研 Azure AI Speech REST 实现（`src/host/voice/azure.ts` + `builtin-azure.ts`，纯 `fetch` + SSML，无任何 TTS SDK 依赖）；音色 id 沿用 Azure 命名，另加 `edge/` → `azure/` 的配置迁移。产物级验证见 RISK-REGISTER 第四节的 R-01 行。下面这段风险定性保留作审计记录。

**风险定性（必须由法务裁决，本报告不给法律结论）**：
- `GPL-3.0-only` 与「MIT 代码 + 可能闭源分发」的组合存在实质冲突。当前实现方式是 `host/voice/edge.ts:39` 的**动态 import**，且该依赖被写进 `dependencies`（即 npm 安装时一定落到用户机器上）。
- 可选的三种收敛路径：
  1. **移除** `@andresaya/edge-tts`，只保留 `builtin-deepseek-tts.ts` / `builtin-dsh.ts`（代价：失去 4 个 Edge 中文音色，属**功能降级**，需产品确认）；
  2. **保留但移出默认包**：把 edge 实现改成可选插件包（单独 npm 包，独立许可声明），主包只留注册表与该 provider 的**发现逻辑**；
  3. **整体 GPL 化**：与 MIT 目标冲突，除非产品本来就打算 GPL 发布——这是产品级决策，不是工程决策。
- **分发两条路都成立，没有一条能靠打包配置规避**：① npm 包分发（`dependencies` 里就是 GPL 包）；② 绿色包分发（`tsdown` 的 `noExternal` 已把 GPL 代码内联进 `lib/dist-DpF6qLoG.js`，实测 `app.asar` 内命中该代码的特征串 2 次）。`!node_modules/**` 只影响「是否附带该包的原始目录」，不影响「产出物里含该代码」。

### 6.2 素材许可（逐类）

**仓库内的授权原文**（唯一权威来源，须以此为准）：
- `README.md:336`：代码 MIT。
- `README.md:337`：素材（动画 / 提示词 / 源视频）「允许开源使用，具体授权参考角色原型的形象授权」。
- `README.md:338`：二创在 GitHub 仓库、产品官网等公开渠道**须署名** `https://github.com/PC2005-cloud/dsh-pet`。
- `README.md:339`：形象为社区二创的 DeepSeek「大肥鱼」（鲸鱼娘），**非官方形象**；原型「溟月」出自 B 站 @上善无形，DeepSeek 版设计出自 B 站 @ZipZipPipe。
- `README.md:340`：形象授权 **CC BY-NC-SA 4.0**（署名 · **非商业** · 相同方式共享），并引用声明原文「不可以以任何形式商业化」。
- `dsh-pet/README.md:7`：`许可：代码 MIT；素材禁止商用；二创在公开渠道须署名`。
- 仓库内**没有** `ASSET-LICENSES.md` / `THIRD-PARTY-NOTICES.md`（本轮 `glob` 未发现此类文件）。

| 素材类 | 数量 / 体积 | 仓库内的授权说明 | 是否允许商用 | 证据 |
| --- | --- | --- | --- | --- |
| `assets/webm/`（动画） | 115 / 55.8 MB | 「素材允许开源使用，授权参考形象授权」+ 形象 CC BY-NC-SA 4.0 | **不允许商用**（形象层面明确禁止商业化）；开源分发需署名 + 相同方式共享 | `README.md:337-340`；`dsh-pet/README.md:7` |
| `assets/preview/`（GIF） | 110 / 66.6 MB | 与动画同源，仅展示用途 | **不允许商用** | 同上；`README.md:111` |
| `assets/fonts/上首软糖体.ttf` | 1 / 3.9 MB | **仓库内无任何字体授权说明**（grep 未命中） | **待人工确认** | `glob dsh-pet/assets/fonts/*`；`shared/fonts.ts` 仅列预设，未含许可 |
| `assets/memes/`（表情包） | 27 / 4.7 MB | 随「素材」条款；含角色形象，其中若干为网络梗图衍生 | **不允许商用**（形象层面）；单张梗图另有版权风险 → **待人工确认** | `README.md:337`；`glob dsh-pet/assets/memes/*`（27 个中文文件名梗图） |
| `assets/pic/`（光标/通知图标） | 8 / 588 KB | 随「素材」条款 | 含角色形象的图标**不允许商用**；纯图形图标**待人工确认** | `README.md:337`；`glob dsh-pet/assets/pic/*` |
| `assets/sound/click-duck.wav` | 1 / 32 KB | **无说明**（来源、作者、许可均未标注） | **待人工确认** | `glob dsh-pet/assets/sound/*` |
| `assets/logo.png`、`assets/main-character.png` | 各 1 | 形象衍生图 | **不允许商用** | `README.md:339-340` |
| `prompts/`（提示词） | 仓库根目录配方 | 被 `README.md:337` 归入「素材（动画/提示词/源视频）」 | 允许开源使用；商用取决于形象 → **待人工确认** | `README.md:337`；`MAKE-YOUR-OWN-PET.md:1-20` |
| `video/` 源视频 | 不入 git（Release `assets-videos.zip`） | 同上 | 同上 | `MAKE-YOUR-OWN-PET.md:16-20` |

**关键结论**：即便代码 MIT，**素材与形象的 CC BY-NC-SA 4.0 已经把「商业化」这条路封死**（`README.md:340` 引用原文「不可以以任何形式商业化」）。任何以商业化为前提的迁移方案，都必须先解决形象授权，而不是先解决代码许可。

### 6.3 `ASSET-LICENSES.md` 填写模板

建议放在仓库根（与 `LICENSE` 同级），一份表格 + 一段声明。模板如下（占位符须人工补齐，**不得由审计方代填**）：

```markdown
# 素材许可清单（ASSET-LICENSES）

本仓库代码以 MIT 发布（见 LICENSE）。**素材与角色形象不适用 MIT**，逐项授权如下。
未填写「权利人 / 许可证 / 商用」任一栏的条目，视为**授权未确认**，不得对外分发或商用。

## 1. 角色形象

| 项 | 内容 |
| --- | --- |
| 形象名称 | 吃白饭的蓝色大肥鱼（DeepSeek 版鲸鱼娘） |
| 原型 | 溟月，B 站 @上善无形（https://space.bilibili.com/4456176） |
| DeepSeek 版设计 | B 站 @ZipZipPipe（https://space.bilibili.com/4168597） |
| 许可证 | CC BY-NC-SA 4.0 |
| 商用 | 禁止（「不可以以任何形式商业化」） |
| 署名要求 | 公开渠道须附 https://github.com/PC2005-cloud/dsh-pet |
| 授权声明原文 | https://www.bilibili.com/opus/1247156596114456581 |
| 确认人 / 日期 | 待填 |

## 2. 逐项素材

| 路径 | 类别 | 数量 | 体积 | 权利人 | 许可证 | 允许商用 | 署名要求 | 证据 | 确认人 | 确认日期 | 备注 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| assets/webm/ | 动画（VP9-alpha） | 115 | 55.8 MB | 待填 | 形象 CC BY-NC-SA 4.0 | 否 | 是 | README.md:337-340 | 待填 | 待填 | 由 AI 生成 + PR 手工抠像，需注明生成工具与后期处理 |
| assets/preview/ | 展示 GIF | 110 | 66.6 MB | 待填 | 同上 | 否 | 是 | README.md:111 | 待填 | 待填 | 不入 npm 包 |
| assets/fonts/上首软糖体.ttf | 字体 | 1 | 3.9 MB | 待填 | 待填 | 待确认 | 待确认 | — | 待填 | 待填 | **必须补齐字体授权书** |
| assets/memes/ | 表情包 | 27 | 4.7 MB | 待填 | 待填 | 否（形象） | 是 | README.md:337 | 待填 | 待填 | 逐张核对梗图来源 |
| assets/pic/ | 图标 | 8 | 588 KB | 待填 | 待填 | 待确认 | 是 | README.md:337 | 待填 | 待填 | 含角色形象的不可商用 |
| assets/sound/click-duck.wav | 音效 | 1 | 32 KB | 待填 | 待填 | 待确认 | 待确认 | — | 待填 | 待填 | 来源未知 |
| assets/logo.png、assets/main-character.png | 形象图 | 2 | — | 待填 | 形象 CC BY-NC-SA 4.0 | 否 | 是 | README.md:339-340 | 待填 | 待填 | |
| prompts/ | 提示词配方 | 待填 | — | 待填 | 待填 | 待确认 | 是 | README.md:337 | 待填 | 待填 | |
| video/（Release） | 源视频 | 待填 | — | 待填 | 同上 | 否 | 是 | MAKE-YOUR-OWN-PET.md:16-20 | 待填 | 待填 | 不入 git |

## 3. 声明

- 本文件与 `LICENSE`（MIT，仅覆盖代码）并存；冲突时以本文件为准。
- 任何「待填」「待确认」的条目在补齐前不得进入商业发行物。
- 生成式素材（AI 生成的动画与视频）需同时记录：生成工具、生成日期、账号与服务条款版本。
```

---

## 7. 传递依赖许可扫描建议（CI）

`v1.3` 要求产出 **`THIRD-PARTY-NOTICES.md`**。实测：仓库根与 `dsh-pet/` 下**都没有**该文件（`glob THIRD-PARTY-NOTICES*` 只命中 `node_modules` 里 prettier 自带的同名文件），也**没有** `ASSET-LICENSES.md`（`glob ASSET-LICENSES.md` 无结果）。CI 只有三个 workflow，均非许可扫描：`.github/workflows/hevc-alpha.yml`（Safari/HEVC 转码）、`release-app.yml`（桌面绿色包发版，见 `INSTALL.md:122`）、`site.yml`。建议在 CI 增加「许可闸门」：

| 步骤 | 命令（示意） | 失败阈值 | 产物 |
| --- | --- | --- | --- |
| 1. 生产依赖许可清单 | `pnpm licenses list --prod --json > licenses.prod.json` | 命令失败即失败 | `licenses.prod.json` |
| 2. 强 copyleft 拦截 | 对 `licenses.prod.json` 判 `GPL-2.0* / GPL-3.0* / AGPL-3.0* / SSPL-1.0 / CC-BY-NC*` | **任一命中即 fail**（当前 `@andresaya/edge-tts` 会立即触发，正好验证闸门有效） | 报告 + PR 注释 |
| 3. 未知许可拦截 | `license` 字段为空 / `UNLICENSED` / `SEE LICENSE IN` | fail（人工加白名单后可放行） | — |
| 4. 生成 `THIRD-PARTY-NOTICES.md` | 由步骤 1 的 JSON 渲染（名称 / 版本 / 许可 / 仓库 URL / 版权行） | 与上次产物 diff 非空则要求提交 | `THIRD-PARTY-NOTICES.md` |
| 5. 产物自检 | `npm pack --dry-run --json` 核对 `files` 白名单；对 `dist-app/**` 检查 `!node_modules/**` 是否生效 | 出现 `node_modules` 或缺失 `lib/`、`assets/webm` 即 fail | 打包清单 |
| 6. 素材清单校验 | 校验 `docs/audit/ASSET-LICENSES.md` 中每条素材路径存在、数量与实测一致（webm 115 / memes 27 / pic 8 / sound 1 / fonts 1） | 数量不符或存在「待填」即 warning（发布前升为 fail） | 素材对账报告 |

补充建议：
- `THIRD-PARTY-NOTICES.md` 应同时进 **npm `files` 白名单**（`package.json:61-75` 目前没有它）与 **Release 附件**，否则「通知」到不了用户手里，等于没做。
- 桌面绿色包当前**不含** `node_modules`（`electron-builder.yml:36`），但 `lib/app.js` 内联了 `zod`（MIT）——打包产物的 notices 只需覆盖「内联进 bundle 的第三方代码」，这需要 `tsdown` 输出 metafile 才能精确列出，建议一并纳入 CI。
- 素材（非代码）许可无法由 SPDX 工具扫描，只能用 §6.3 的人工清单 + CI 存在性校验。

---

## 8. 与 v1.3 第 3.5 节的差异

> **前置声明**：`v1.3` 原文在本次审计环境中不可达（仓库无 `docs/` 目录、本机未提供该文档）。以下按任务书转述的 v1.3 第 3.5 节结论（「npm，无 workspace，lockfile 待确认」）对账。

| # | v1.3 3.5（据转述） | 本次实测 | 差异 |
| --- | --- | --- | --- |
| 1 | 包管理器 = **npm** | **pnpm**：`pnpm-lock.yaml`（`lockfileVersion: '9.0'`）、`pnpm-workspace.yaml`、`node_modules/.pnpm/` 布局、脚本里 `pnpm exec playwright …` | **结论错误**：包管理器是 pnpm，lockfile 已存在且格式明确 |
| 2 | **无 workspace** | 存在 `pnpm-workspace.yaml`，但 `packages: []` —— 它是「单包工程的 pnpm v11 settings 文件」，不是多包 workspace | **表述需修正**：不是「无 workspace 文件」，而是「有 workspace 文件但只用于 settings/overrides」 |
| 3 | **lockfile 待确认** | `dsh-pet/pnpm-lock.yaml`：5380 行、595 个包版本、595 个安装实例、1 个 importer（见 §3） | **已可确认**：lockfile 存在且可统计 |
| 4 | 未提 overrides | `pnpm-workspace.yaml:34-35` 用 `overrides: rolldown: 1.0.0-beta.7` 强制全树（含 tsdown 嵌套）统一 rolldown；`:5-6` `allowBuilds: electron-winstaller: false` | **漏项**：这两条是「依赖树可复现」的关键设置 |
| 5 | 未提 peer 安装策略 | `pnpm-lock.yaml:3-5` `autoInstallPeers: true`；`pnpm-workspace.yaml:7-33` 对 25 个 `@deepseek-ai/*@0.2.2-rc.5` + `openai@7.39.0` 做 `minimumReleaseAgeExclude` 豁免 | **漏项**：这是「0.2.2-rc.5 为什么能装」的直接原因 |
| 6 | 未提原生模块结论 | 零原生模块（5 条证据见 §4），且 `requiresBuild: true` **0 命中** | **新增结论** |
| 7 | 未提运行依赖许可 | 发现 **`@andresaya/edge-tts` = GPL-3.0-only**，是本次最高优先级风险 | **新增高危结论** |
| 8 | 文档一致性 | `INSTALL.md:55`（源码安装「② 安装依赖 `npm install`」）、`INSTALL.md:105-106`、`MAKE-YOUR-OWN-PET.md:81`（`npm publish`）仍写 npm | **仓库文档与 pnpm 实际不一致**：迁移时若照抄文档会装出两种布局（npm 会忽略 pnpm 的 overrides），建议一并修订文档 |

---

## 9. 待人工确认

| # | 事项 | 影响 | 建议核对方式 |
| --- | --- | --- | --- |
| 1 | `@andresaya/edge-tts`（GPL-3.0-only）去留 | 决定 MIT 代码能否与闭源分发共存；直接影响 TTS 音色清单 | 法务结论 + 产品对「失去 4 个 Edge 音色」的接受度 |
| 2 | `@deepseek-ai/*` 其余 8 包的许可字段 | 商用合规的前置条件（已核 `cordis` 为 MIT） | 逐个读 `node_modules/.pnpm/@deepseek-ai+*/.../package.json` 的 `license` |
| 3 | `assets/fonts/上首软糖体.ttf` 的字体授权 | 字体是最常见的「隐性商用收费」项 | 向字体发行方索取授权书 |
| 4 | `assets/sound/click-duck.wav` 来源与授权 | 音效来源未标注 | 追溯素材链 `step`/`pr` 目录记录 |
| 5 | 形象 CC BY-NC-SA 4.0 的商用边界 | 决定整个产品能否商业化 | 联系原作者/声明人，取得书面意见 |
| 6 | 是否引入 `peerDependenciesMeta.optional` | 影响宿主版本不匹配时的安装成功率 | 与 DSH 宿主安装校验逻辑对照后决定 |
| 7 | 绿色包内 Edge TTS 是否真的不可用 | §2.1 的静态推断未经运行验证 | 在打包产物里实测一次 TTS 请求 |
| 8 | `v1.3` 第 3.5 节原文 | 第 8 节只能做摘要级对账 | 由 M0 决策方提供原文 |

---

**证据完备性说明**：本文所有版本号取自 `dsh-pet/package.json` 与 `dsh-pet/pnpm-lock.yaml`；许可字段取自本机 `node_modules/.pnpm/` 下对应包 `package.json` 的 `license` 行（已注行号）；用途均以源码 `import` 语句或模块头注释为据。依赖树规模为 lockfile 口径估算，方法与误差已在 §3 明示；本次**未执行**任何安装、扫描或运行期验证。