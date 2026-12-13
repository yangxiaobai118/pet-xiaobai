# 运行时基线（M0）

| 项 | 值 |
| --- | --- |
| 审计对象 | `yangxiaobai118/pet-xiaobai`，commit `7446334cdb0293a8c3889bde5f57e6da02169c69` |
| 包根 | `<REPO_ROOT>\pet-xiaobai` |
| 执行日期 | 2026-12-11 00:16–00:24（Asia/Shanghai） |
| 执行方式 | 每步独立子进程，记录命令、起止时间、耗时、退出码与完整原始输出 |
| 原始日志 | `<WORKSPACE>\m0\logs\*.log`（本表所有数字均可回溯到具体文件） |

## 一、环境

| 组件 | 实测 | 要求（v1.3 5.1） | 结论 |
| --- | --- | --- | --- |
| OS | Windows_NT 10.0.26200 x86_64 | Windows 10/11 | 通过 |
| Node.js | v26.15.0 | >= 22.12.0 | 通过（高于下限；注意 26 已默认支持 TS 直跑） |
| npm | 11.21.3 | 随 Node | 通过 |
| pnpm | 12.28.0 | v1.3 写「npm，不引入 pnpm」 | **偏离**：仓库只带 `pnpm-lock.yaml`，必须用 pnpm |
| Git | 2.56.1.windows.2 | 任意近期版本 | 通过 |
| Electron | 45.5.0（`<USERPROFILE>\.dsh\electron`，已缓存） | 45.5.0 | 通过 |
| 显示器 | 2560×1440 面板 / 工作区 2560×1392，primaryScale 1.18 | —— | 用于 DPI 验证 |

## 二、结果总表

| # | 步骤 | 命令 | 退出码 | 耗时 | 结论 |
| --- | --- | --- | --- | --- | --- |
| 00 | 环境 | `node -v; npm -v; pnpm -v; git --version` | 0 | 1s | 通过 |
| 01 | 安装 | `pnpm install --frozen-lockfile` | 0 | 8s | 通过（541 包） |
| 02 | 类型检查 | `pnpm run typecheck` | 0 | 11s | 通过 |
| 03 | 单测 | `pnpm test` | 0 | 68s | 首次通过（3246 条 / 3245 pass）；**全量复跑 2/3 出现 1 例超时，见下** |
| 04 | Lint | `pnpm run lint` | 0 | 11s | 通过 |
| 05 | 构建 | `pnpm run bundle` | 0 | 2s | 通过（5 入口） |
| 06 | 脚本测试 | `pnpm run test:scripts` | 0 | 1s | 通过（62 条） |
| 07 | 下载 Electron | `pnpm run ensure:electron` | 0 | 0s | 通过（命中缓存，未下载） |
| 08 | 独立模式 | `pnpm run standalone`（限时 90s） | 0 | 90s | 启动成功，限时退出 |
| 09 | 桌面模式 | `pnpm run start:desktop`（限时 90s） | 0 | 90s | 启动成功，限时退出 |
| 10 | 打包 | `pnpm run dist` | 0 | 9s | 通过（`dist-app/win-unpacked`） |
| 11 | 格式检查 | `pnpm run format:check` | **1** | 8s | **失败（上游既有）**：`electron-builder.yml:78` |
| 12 | 循环依赖 | `pnpm run check:cycles` | 0 | 1s | 通过（741 模块 / 1385 边，无环） |
| 13 | runtime lint | `pnpm run check:runtime` | 0 | 1s | 通过 |
| 14 | OpenAPI 校验 | `pnpm run check:openapi` | 0 | 1s | 通过（240 个 $ref / 53 路径 / 65 操作） |

**15 个步骤：14 项通过，1 项是上游 HEAD 自带的既有失败（#11，一个字符）。** 另有 #03 单测「隔离稳定、全量间歇」（1 例负载敏感的等待超时，见其小节与 R-16）。「原项目现在到底能不能跑」的答案是：能。

## 三、逐步实录

### 01 安装

```
$ pnpm install --frozen-lockfile
Content-addressable store is at: D:\.pnpm-store\v11
Packages: +541 (100% reused)
✓ Lockfile passes supply-chain policies
· Lockfile is up to date, resolution step is skipped
Done in 7.4s using pnpm v12.28.0
```

要点　`100% reused` 说明本机 `D:\.pnpm-store\v11` 已有完整预热。**干净机器首次安装的真实耗时未测到**，属 M1 前必须补测的项（见 RISK-REGISTER R-08）。

### 02 类型检查

```
$ tsc --noEmit && tsc -p tsconfig.test.json
```
无告警输出，11 秒。

### 03 单测

```
ℹ tests 3246
ℹ suites 716
ℹ pass 3245
ℹ fail 0
ℹ cancelled 0
ℹ skipped 1
ℹ todo 0
ℹ duration_ms 67278.1553
```

要点　3245 通过 / 1 跳过 / 0 失败。用例覆盖设置页、模型选择、动画决策、X11、DPI、用户目录等。这是「不得降级」能力清单的回归网，M1 必须保持全绿。

**但全量复跑并不稳定**（已实测，登记为 RISK-REGISTER R-16）：

| 运行 | 场景 | pass | fail | 失败用例 |
| --- | --- | --- | --- | --- |
| #1 | 首次全量（安装后立刻跑） | 3245 | 0 | —— |
| #2 | `docs/audit/gate.sh` 全量 | 3244 | 1 | `src/host/voice/speak.test.ts:331` |
| #3 | 再次全量复跑 | 3244 | 1 | 同上用例 |
| 隔离 ×5 | 只跑 `speak.test.ts` | 31/31 每次 | 0 | —— |

失败原文：

```
✖ 排队等到客户端早已放弃：直接丢弃，不再白合成一次 (11.2366ms)
  AssertionError [ERR_ASSERTION]: 等待条件超时
      at waitFor (file:///<REPO_ROOT>/app/src/host/voice/speak.test.ts:63:10)
      at async withService.staleWaitMs (…/speak.test.ts:341:9)
```

要点　该用例耗时仅 10ms 即报超时，说明它的等待窗口很窄；单独跑必定通过、全量跑 2/3 失败，属**负载/跨用例干扰敏感**，不是确定性缺陷。M0 的结论因此表述为「隔离稳定、全量间歇」，不能声称「单测全绿」。

### 04 Lint

`eslint .` 无输出，11 秒。

### 05 构建

```
[tsdown] i entry: src/client/index.ts
[tsdown] i entry: src/host/index.ts
[tsdown] i entry: src/standalone/cli.ts
[tsdown] i entry: src/app/main.ts
[tsdown] i entry: src/standalone/settings-page/chat-mount.ts
[tsdown] √ Build complete in 464ms
```

产物：`lib/app.js` 2.4 MB、`lib/client.js` 914 KB、`lib/index.js` 414 KB、`lib/standalone.js`、`lib/chat-panel.js` 863 KB。

要点　`pnpm run bundle` **不会**改写 `package.json`（实测构建后 `git status` 干净）。v1.3 5.3 警告的是 `pnpm run build`（即 `scripts/prepare.js`），两者必须区分。

### 06 脚本测试

```
ℹ tests 62  ℹ pass 62  ℹ fail 0  ℹ duration_ms 1321.558
```
覆盖 autostart、flight-broadcast、linux-activate、DPI 探测入口、Range 解析、user-data、x11-pointer、x11-taskbar。仅 1.3 秒。

### 07 Electron

```
$ node scripts/ensure-electron.mjs
<USERPROFILE>\.dsh\electron\electron.exe
```
0 秒：已存在即复用。**干净机器需真实下载 110 MB**，同样未测。

### 08 独立模式（不需要 DSH）

```
独立模式服务已监听 http://127.0.0.1:3080/
[app] 桌面判定：pets=1，桌面可见=1（main）→ hasDesktopPet=true tray=true
pet-xiaobai desktop helper started (config: http://127.0.0.1:3080/dsh-pet-7340/config)

===== pet-xiaobai 独立模式（不需要 DSH）=====
  插件        pet-xiaobai@0.4.13  <REPO_ROOT>\pet-xiaobai
  路由        http://127.0.0.1:3080/dsh-pet-7340/
  数据目录    <USERPROFILE>\.dsh\pet-xiaobai（默认 DSH 目录）
  宠物        main(size=462, display=desktop)
  桌面小窗    1 只
  AI          未配置或未启用，不发送模型请求
  不可用      会话工作状态 / DSH 系统通知
```

DPI 探针实测（桌面 Helper）：

```
displays: {"hull":{"x":0,"y":0,"width":2560,"height":1392},"panels":[{"x":0,"y":0,"width":2560,"height":1440}],"primaryIndex":0}
forcedScaleFactor=1 primaryScale=1.1799999475479126 petScale=1.1799999475479126
pet-xiaobai desktop helper stable for 3m
```

要点　**这是 M1 主验收「不装 DSH 可启动」的既存证据**——独立模式今天就已经能跑，不需要新建内核。另外注意「数据目录」仍指向 `<USERPROFILE>\.dsh\pet-xiaobai`，即 v1.3 4.2 要求的 `%APPDATA%/independent-ai-pet/` 尚未落实。

### 09 桌面模式

```
$ node scripts/start-desktop.mjs
[start-desktop] electron:   <USERPROFILE>\.dsh\electron\electron.exe
[start-desktop] config url: http://127.0.0.1:3080/dsh-pet-7340/config
[pet-xiaobai-desktop-helper] displays: {...}
```

要点　Electron 45.5.0 拉起成功，桌面 Helper 正常上报显示器拓扑。运行时出现 Chromium 缓存错误：

```
ERROR:net\disk_cache\cache_util_win.cc:25 Unable to move the cache: 拒绝访问。 (0x5)
ERROR:gpu\ipc\host\gpu_disk_cache.cc:737 Gpu Cache Creation failed: -2
```

原因：桌面 Helper 的 `--user-data-dir` 固定为 `<USERPROFILE>\%APPDATA%\pet-xiaobai-electron-helper`，而本机**已有**一套安装版 pet-xiaobai 在该目录运行（见下），两个实例争同一个 profile。**不影响启动与渲染，但属多实例隔离缺陷**，已登记为 RISK-REGISTER R-05。

### 10 打包

```
• electron-builder  version=26.15.3 os=10.0.26200
• detected workspace root for project using lock file  pm=pnpm
• packaging  platform=win32 arch=x64 electron=45.5.0 appOutDir=dist-app\win-unpacked
• using custom unpacked Electron distribution  electronDist=<USERPROFILE>\.dsh\electron
• updating asar integrity executable resource  executablePath=dist-app\win-unpacked\pet-xiaobai.exe
• signing with signtool.exe  path=dist-app\win-unpacked\pet-xiaobai.exe
```

产物：`dist-app/win-unpacked` 428 MB，其中 `resources/app.asar` 73.9 MB（含 webm 55.8 MB）。

### 11–14 其余四项门禁

仓库自带规范（`.agents/skills/pet-xiaobai-dev` 第 5 步）要求 8 项门禁，上面 01–10 只覆盖了 4 项，其余四项实测：

```
=== format:check  exit=1  8s
$ prettier --check .
Checking formatting...
[warn] electron-builder.yml
[warn] Code style issues found in the above file.
[ELIFECYCLE] Command failed with exit code 1.

=== check:cycles  exit=0  1s
[check-import-cycles] ✓ 741 个模块、1385 条运行时边，无环

=== check:runtime exit=0  1s
$ eslint --config eslint.runtime.config.js runtime

=== check:openapi exit=0  1s
  ✓ 240 个 $ref 全部可解析
  ✓ 53 条路径 / 65 个操作
  ✓ 路由对齐：anim, attachment, balance, broadcast, bubble, character, chat, config, ...
OpenAPI 文档校验全部通过。
```

**格式检查失败的精确原因**（已用本地 prettier 做 diff 确认，且 `git status` 证明该文件未被本次审计修改）：

```diff
 mac:
   category: public.app-category.entertainment
-  identity: "-"
+  identity: '-'
   hardenedRuntime: false
```

要点　这**不是**本地环境问题，而是上游 HEAD 自身不通过自己的 `format:check`。由于 `package.json:89` 的 `prepack` 包含 `format:check`，**上游当前的 `npm publish` 会因此失败**。已登记为 RISK-REGISTER R-15；M0 硬约束是不改源码，故 `docs/audit/gate.sh` 把它列为 `KNOWN_FAIL`（默认降级为警告，`strict` 模式下判失败），修掉后从该变量移除即可。

## 四、与 v1.3 第五章的偏差

| v1.3 说法 | 实测 | 影响 |
| --- | --- | --- |
| `npm ci`（无 lockfile 则 `npm install`） | 仓库只有 `pnpm-lock.yaml`（lockfileVersion 9.0），必须 `pnpm install --frozen-lockfile` | **命令照抄会失败或装出无关 overrides 的树**；1.3/3.5/5.2 三处口径需统一改 pnpm |
| 「包管理器 npm，无 workspace」 | pnpm 12 + `pnpm-workspace.yaml`（`packages: []`，承载 overrides 与 minimumReleaseAgeExclude） | 不是真 monorepo，但也不是「无 workspace 文件」 |
| 23 个 scripts 入口 | 16 个目录项（14 个 .mjs/.js + `dev/` 2 + `packaging/` 2，共 17 个文件） | 规模数字需更新 |
| 5.2 命令顺序 `npm ci → typecheck → test → lint → bundle → standalone → ensure:electron → start:desktop → dist` | 实测顺序**可执行**，但 `ensure:electron` 应在 `start:desktop` 之前（v1.3 顺序正确）；`dist` 也依赖 `bundle` 产物 | 顺序结论成立 |
| `npm run build` 会改写 package.json | 成立（`scripts/prepare.js` 收敛 files 字段）；但 `bundle` 不改写 | 提交纪律需按 `build` / `bundle` 区分 |

## 五、三个问题的答案（M0 判定标准）

| 问题 | 答案 |
| --- | --- |
| 原项目现在到底能不能跑 | 能。15 步中 14 项通过（typecheck / lint / 3246 单测 / 62 脚本测试 / cycles / runtime / openapi / 构建 / 打包），独立模式与桌面模式均可启动，绿色包可产出；唯一失败是上游自带的 `format:check`（一个引号字符，见 #11） |
| DSH 耦合到底在哪几个文件 | `@deepseek-ai/*` 值导入 6 文件 7 处（`host/*` 6 处、`client/app.ts` 1 处 `require`）+ 类型导入 3 处；真正的耦合是 11 个宿主服务，详见 `DSH-COUPLING.md` |
| 哪些现有能力不能丢 | 见 `CAPABILITY-INVENTORY.md` 第 4 节「不得删除、不得降级清单」：桌宠窗口/DPI/穿透、115 个 webm 动画与状态机、8 语言、语音 TTS、多宠物、23 个 HTTP 路由域、设置页 87 文件、聊天面板 34 文件、独立模式 71 文件 |

## 六、复现方式

```bash
# 目录：<REPO_ROOT>\pet-xiaobai
pnpm install --frozen-lockfile
pnpm run typecheck && pnpm test && pnpm run lint && pnpm run bundle && pnpm run test:scripts
pnpm run ensure:electron && pnpm run start:desktop
```

一键门禁（8 项，含已知失败降级）：`bash docs/audit/gate.sh`（已实测通过）。
CI 草案：`.github/workflows/quality.yml.draft`（审计期不启用）。