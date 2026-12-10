# M0 审计总结（M0-SUMMARY）

| 项 | 值 |
| --- | --- |
| 审计对象 | `yangxiaobai118/pet-xiaobai`（clone 自 `PC2005-cloud/dsh-pet`），commit `7446334cdb0293a8c3889bde5f57e6da02169c69`（2026-12-10） |
| 基线标签 | `baseline-v0.4.13` |
| 包根 | `<REPO_ROOT>\dsh-pet` |
| 审计日期 | 2026-12-11 |
| 依据文档 | `<WORKSPACE>\pet-agent-plan\独立AI桌面宠物Agent平台_实施方案_v1.3.docx`（全文见同名 `_全文.txt`，1273 行） |
| 结论 | **M0 通过。** 原项目可运行、耦合面已量化、能力清单已对账、迁移路径已给出可执行落位规则 |
| 交付状态 | 已推送 `origin/independent-main`（`yangxiaobai118/pet-xiaobai`）并打 tag `baseline-v0.4.13`（指向上游 `7446334`） |

## 一、三个必须回答的问题

| 问题 | 答案 | 证据 |
| --- | --- | --- |
| 原项目现在到底能不能跑 | **能。** 15 个基线步骤中 14 项通过：安装 8s / typecheck 11s / 单测 3246 条 / lint 11s / bundle 2s（5 入口）/ 脚本测试 62 条 / 独立模式监听 3080 并拉起桌面小窗 / 桌面模式 Electron 45.5.0 起步 / 绿色包 428 MB 产出 | `RUNTIME-BASELINE.md` |
| DSH 耦合到底在哪几个文件 | **`@deepseek-ai/*` 值导入 6 文件 7 处 + 类型导入 3 处；真正的耦合是 11 个宿主服务（`ctx.*`）散落在 30 余个文件中；`cordis` 代码引用已归零。** | `DSH-COUPLING.md` |
| 哪些现有能力不能丢 | 桌宠窗口/DPI/点击穿透（runtime 37 文件）、115 个 webm 动画与状态机（client/pet 76 文件）、8 语言、语音 TTS 25 文件、多宠物、23 个 HTTP 路由域（49 文件）、设置中心 87 文件、聊天面板 34 文件、独立模式 66 文件 | `CAPABILITY-INVENTORY.md` |

## 二、九份交付物

| 文件 | 内容 | 审计人 |
| --- | --- | --- |
| `RUNTIME-BASELINE.md` | 15 个命令的命令、耗时、退出码、原始输出；DPI 实测数据；与 v1.3 第五章的偏差 | lead |
| `SOURCE-INVENTORY.md` | 仓库根 / 包根目录职责、5 个入口、src 五域、17 个脚本、配置、测试布局 | audit-structure |
| `DSH-COUPLING.md` | `@deepseek-ai/*` 逐处清单、11 个宿主服务清单、manifest 级耦合、已有解耦资产 | lead |
| `ELECTRON-ARCHITECTURE.md` | 三种运行形态的进程拓扑、9 条 IPC 通道、单实例/DPI/穿透实现、安全现状与差距 | audit-structure |
| `CAPABILITY-INVENTORY.md` | 28 行能力对账总表（含证据列）、不得删除不得降级清单 | audit-capability |
| `DEPENDENCY-REPORT.md` | 43 个直接依赖、lockfile 595 个包、零原生模块的证据、许可风险与 ASSET-LICENSES 模板 | audit-capability |
| `MIGRATION-MAP.md` | 按依赖边界的落位规则、`src/host` 272 文件的拆分判据、`standalone` 提升清单、迁移顺序与禁止动作 | lead |
| `RISK-REGISTER.md` | 16 条风险（2 条 P0 / 5 条 P1），含 GPL 传染与包管理器事实错误 | lead |
| `M0-SUMMARY.md` | 本文件 | lead |

配套：`gate.sh`（8 项门禁一键脚本，已实测）、`.github/workflows/quality.yml.draft`（CI 草案，审计期不启用）。

## 三、真实架构（现状）

```
                    ┌────────────────────────── DSH 宿主（可选） ──────────────────────────┐
                    │  webServer  credentials  llm  agentDefaultModel  commands  connection │
                    └───────────────┬──────────────────────────────────────────────────────┘
                                    │ inject 6 个服务（apply(ctx)）
┌───────────────────────────────────▼─────────────────────────────────────────────┐
│ src/host  (272 文件)                                                             │
│   routes/ 49（23 个域）  plugin/ 41  voice/ 25  balance/ 9  todo/ 5  note/ 4     │
│   memory/ 2  chat.ts  whisper.ts  model-selection.ts  log-file.ts  …             │
└───────────────┬─────────────────────────────────────────────────────────────────┘
                │ 同一份 apply() 也跑在伪 ctx 上
┌───────────────▼───────────────┐        ┌────────────────────────────────────────┐
│ src/standalone (66 文件)      │        │ runtime/ (37 文件，纯 CJS，不入 tsdown) │
│   context.ts 伪 ctx           │        │   bootstrap.mjs（先分叉再进应用）      │
│   llm-facade.ts  services.ts  │        │   electron-helper/ 36（窗口/DPI/穿透/  │
│   ai-transport  ai-provider/10│        │   托盘/看门狗/IPC/bridge）             │
│   server/ 5  settings-page    │        └───────────────┬────────────────────────┘
└───────────────┬───────────────┘                        │ 9 条 pet:* IPC
                │                                        │
┌───────────────▼────────────────────────────────────────▼────────────────────────┐
│ src/app (5)  Electron 主进程：单实例 + 本机服务 + 同进程装配 Helper                │
└──────────────────────────────┬──────────────────────────────────────────────────┘
                               │
┌──────────────────────────────▼──────────────────────────────────────────────────┐
│ src/client (237)  React UI：pet/ 76 · settings/ 87 · chat/ 34 · 8 语言            │
└─────────────────────────────────────────────────────────────────────────────────┘
```

## 四、DSH 耦合关系（实测）

```
值导入（6 文件 7 处）                          宿主服务（11 项，30 余文件）
  host/index.ts:38        credentialRef  ─┐     ctx.webServer        ← 23 个路由域
  host/plugin/balance-poll.ts:13   同上   ├─►   ctx.credentials       ← 余额 + 对话密钥
  host/plugin/setup.ts:11 resolveDshHome ─┤     ctx.llm               ← 对话/碎碎念/推理
  host/chat.ts:13         dsh-llm       ─┤     ctx.agentDefaultModel ← 当前服务商
  host/whisper.ts:13      dsh-llm       ─┤     ctx.commands          ← /balance /chat /pet
  client/app.ts:40        require(ui-primitives) └─ ctx.connection      ← 打开 AI 设置
                                                ctx.effect            ← 生命周期/定时器
类型导入（3 处）                                ctx.on('session/event') ← 工作状态
  client/app.ts:25 / command-faces.ts:9 /       ctx.logger            ← 日志
  client/chat/runtime.ts:8                      ctx.emit              ← 入口 URL 广播
                                                ctx.locale (client)   ← 8 语言注册

cordis：0 处代码引用（1 处注释）+ cordis.patch.yml 25 行（1 条 insert）
已有替身：src/standalone/shims/ 3 个 + src/standalone/context.ts 伪 ctx（含 8 项服务）
```

## 五、建议架构（目标）

```
adapters/dsh ┄┄ 可选，只有 4 件东西：插件入口(apply/inject) · 9 个 peer shim ·
                DSH 独有服务(session/event · locale) · cordis.patch.yml
   ↑ 唯一允许 import @deepseek-ai 的目录
core/  agent · llm · memory · task · security · http · host-api(接口类型)
   ↑ 由 src/host 拆分而来；禁止裸 ctx
client / app / runtime / shared   迁移，只改 IPC 与 ui-primitives 引用
standalone  → 伪 ctx 与模型门面提升进 core
```

判据（可直接执行）：`grep -rn "from '@deepseek-ai" src --include=*.ts | grep -v adapters/dsh` 必须为空。

## 六、第一批改造文件清单（M1 进度）

按依赖顺序执行；第 4 项涉及用户数据位置，需产品决策后再动。

| 序 | 文件 | 动作 | 判据 | 状态 |
| --- | --- | --- | --- | --- |
| 1 | `dsh-pet/src/standalone/context.ts` → `src/core/host-api/context.ts` | `git mv` 搬迁（连同唯一引用它的 `llm-facade.ts`），24 处 import 路径改写 | `tsc --noEmit` 通过 | **已完成** `e11f90d` |
| 2 | `dsh-pet/src/host/index.ts` | `apply(ctx: any)` → 收宽入参 + 内部收窄为 `HostContext`，删掉 `eslint-disable`；新增 `core/host-api/types.ts` 定义 13 项服务契约 | 类型检查通过 | **已完成** `eae387d` |
| 3 | `dsh-pet/src/standalone/shims/*.ts`（3 个） | `git mv` 到 `src/adapters/dsh/shims/`，tsdown alias 与源码守卫路径同步 | 适配层目录就位 | **部分完成** `e11f90d`：目录已就位；**C1 断言仍未满足**——`adapters/dsh` 之外还有 6 处值导入（`host/chat.ts` `host/whisper.ts` 的 dsh-llm、`host/index.ts` `balance-poll.ts` 的 dsh-credentials、`setup.ts` 的 dsh-home-paths、`client/app.ts` 的 ui-primitives require）+ 3 处类型导入 |
| 4 | 用户数据根 | 新增 `appDataDir()` 与 `migrateLegacyDataDir()`；`resolveStartupDataDir` 默认分支改为产品数据目录（`%APPDATA%/independent-ai-pet`），首次启动从 `<DSH 主目录>/dsh-pet` 复制一次 | 独立模式横幅显示「产品数据目录」且数据可用 | **已完成**（R-03 闭环，见 RISK-REGISTER 第四节） |
| 5 | `dsh-pet/electron-builder.yml:78` | `identity: "-"` → `identity: '-'` | `pnpm run format:check` 转绿（R-15） | **已完成** `019ad17` |

每一步的完成判据都是「8 项门禁全绿 + 3246 条单测 0 失败」，三次提交的实测结果均为 3245 pass / 0 fail / 1 skip。

**C1 为什么不能靠换 import 达成**：`@deepseek-ai/dsh-llm` 的 `BlockAssembler` 在 DSH 里有真实拼装语义，而 `adapters/dsh/shims/dsh-llm.ts` 的替身只收集文本块；直接把 host 的 import 指向替身，等于在 DSH 内运行时把真实现换成降级实现——行为会静默变化。正确做法是**端口化**：把这三件事收进 `HostApi` 契约（如 `credentials.resolveByName(name)`、`paths.dshHome()`、`llm.messages`），由 `adapters/dsh` 注入真实现、独立模式注入替身，host 代码只依赖契约。这件事的 DSH 侧行为在本机没有宿主可验证，需在装有 DSH 的环境做一次对照，故不并入本轮。

## 六之二、M1 验收指标（实测，详见 [M1-GATE.md](M1-GATE.md)）

| 指标 | 门槛 | 实测 | 判定 |
| --- | --- | --- | --- |
| 不装 DSH 可启动 | 必须 | 独立模式 + 桌面模式均启动 | 通过 |
| 冷启动 | < 3 s | 独立模式中位 868 ms | 通过 |
| 空闲 CPU | < 2% | 0.01%（独立）/ 0.1%（桌面） | 通过 |
| 常驻内存 | < 250 MB | 95.1 MB（独立）/ **420.5 MB（桌面）** | 桌面不通过（R-20） |
| 动画 60 fps / 125%·150% / 点击穿透人工点测 | —— | 未取得数据 | 未测，不计通过 |

另：打包绿色包**启动即崩**（`0x80000003`），已排除缺文件与环境变量，登记为 R-19（P1，发布阻断）。

## 七、v1.3 的九处事实修正

| # | v1.3 说法 | 实测 | 出处 |
| --- | --- | --- | --- |
| 1 | 包管理器 npm，无 workspace | **pnpm 12 + `pnpm-lock.yaml`(9.0) + `pnpm-workspace.yaml`**（`packages: []`） | RUNTIME-BASELINE / DSH-COUPLING |
| 2 | 源码 704 文件（app5/client236/host262/shared135/standalone66） | **741 文件（app5/client237/host272/shared161/standalone66）** | SOURCE-INVENTORY |
| 3 | DSH 耦合 16 文件 / 19 处 | **10 处 / 8 文件**（+5 处注释），且 v1.3 把注释也算进去了 | DSH-COUPLING |
| 4 | cordis 14 文件 / 38 处 | **0 处代码引用**（1 处注释），patch 只剩 1 条 insert | DSH-COUPLING |
| 5 | peerDependencies 8 个 @deepseek-ai | **9 个**（漏 `@deepseek-ai/dsh-llm`） | DEPENDENCY-REPORT |
| 6 | `platform/` IM 接入 9 文件，保留 | **目录不存在**，`src` 内 IM 关键词零命中 | CAPABILITY-INVENTORY |
| 7 | scripts 23 个入口 | **17 个文件**（14 根级 + dev 2 + packaging 2） | SOURCE-INVENTORY |
| 8 | 门禁全绿是前提 | **上游 HEAD 自身 `format:check` 失败**（一个引号字符），会连带 `prepack` 失败 | RUNTIME-BASELINE / R-15 |
| 9 | 依赖均为 MIT 风格 | **运行依赖含 GPL-3.0-only**（`@andresaya/edge-tts`），且被打进产物 | RISK-REGISTER R-01 |

## 八、M0 门禁自检

| 门禁项 | 结果 |
| --- | --- |
| 原仓库可运行（命令、耗时、报错原文入档） | 通过（RUNTIME-BASELINE 15 步） |
| 七份审计报告齐备 | 通过（实交 9 份，多出 gate 脚本与 CI 草案） |
| typecheck / lint / test 全绿 | **有保留**：typecheck、lint 通过；单测在全量复跑中出现 1 例超时失败（隔离运行 5/5 通过），见 R-16 |
| CAPABILITY-INVENTORY 与 RISK-REGISTER 完成 | 通过 |
| 一键门禁脚本 | 通过（`bash docs/audit/gate.sh` 实测；`format:check` 列入 KNOWN_FAIL） |
| CI 草案 | 已提交 `.github/workflows/quality.yml.draft`（未启用） |
| 不修改源码 | 遵守：本次仅新增 `docs/` 与 `.github/workflows/*.draft`，`git status` 除新增外为空 |

## 九、需要决策的六件事

| # | 事项 | 现状 | 建议 |
| --- | --- | --- | --- |
| 1 | **GPL-3.0 依赖怎么处置** | `@andresaya/edge-tts` 是运行依赖且打进 `app.asar` | 换成 MIT/Apache 实现，或改为运行期可选依赖（不进产物）；M2 语音产品化前必须定 |
| 2 | 仓库名与目录名 | origin 实际是 `yangxiaobai118/pet-xiaobai`（空仓库），本地 `<REPO_ROOT>`；v1.3 写 `independent-ai-pet` | 沿用现名，不做重命名（重命名要改 remote 与全部文档） |
| 3 | 分支名 | 已在 `independent-main` 上打 `baseline-v0.4.13` | 沿用 `independent-main`，与上游 `main` 区分 |
| 4 | 用户数据目录 | 仍写 `%USERPROFILE%\.dsh\dsh-pet`，与已安装版 dsh-pet 共用 | M1 切到 `%APPDATA%/independent-ai-pet`，并做一次性迁移 |
| 5 | 是否启用 CI | 草案已就绪但未启用 | 等第 1 项定案后启用（避免 GPL 扫描误报把 CI 长期染红） |
| 6 | Node 版本口径 | 本机 26.15.0，`engines` 要求 >=22.12.0，CI 草案钉 22.12.0 | 本地也建议用 22.12 复测一次（R-08） |

## 十、下一步（M1 独立桌宠）

1. 执行第六节清单 1–5（纯 rename + 一个字符 + 一处类型化），每步提交后跑 `bash docs/audit/gate.sh`。
2. 把 `standalone` 的伪 ctx 提为 `core/host-api` 后，跑一次「干净用户不装 DSH 启动」验收（M1 主验收）。
3. 决策第九节第 1 项（GPL），否则 M2 无法开工。
4. 按 v1.3 10.1「M1 验收标准」补齐冷启动 <3s、空闲 CPU <2%、内存 <250 MB、动画 60fps 的实测。