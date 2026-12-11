# 开发交接（HANDOFF）

给接手的人 / 新会话读。**先读这份，再读 `M0-SUMMARY.md`。**

| 项 | 值 |
| --- | --- |
| 仓库 | `yangxiaobai118/pet-xiaobai`（Private），本地 `<WORKSPACE>\pet-xiaobai` |
| 工作分支 | `independent-main`（上游 `main` 保存在 remote `upstream`） |
| 上游基线 | `PC2005-cloud/dsh-pet` @ `7446334`，tag `baseline-v0.4.13` |
| 包目录 | `dsh-pet/`（**目录名仍是 dsh-pet，是有意保留**，见「不要做的事」） |
| 当前进度 | M1 收口完成；M2 已开工：**T1（凭据端口化 + Azure 密钥走凭据通道）已闭环**，下一件 T2 |

## 一、这个仓库现在是什么

从上游 fork 出来的**独立 AI 桌面宠物**，不再依赖 DSH 运行。已完成：

1. **M0 审计**：`docs/audit/` 九份报告（运行时基线、耦合面、迁移映射、风险登记等）。
2. **改名**：应用名/包名/appId/产品名/文案/桌面项 → `pet-xiaobai`；用户数据切 `%APPDATA%\independent-ai-pet`（带一次性迁移）。
3. **许可合规**：移除 GPL-3.0 的 `@andresaya/edge-tts`，改为自研 Azure AI Speech REST 实现（产物级验证 `app.asar` 内 0 命中）。
4. **可验证性**：8 项门禁（`docs/audit/gate.sh`，密钥扫描在第一位）、M1 指标实测（`M1-GATE.md`）。
5. **安全**：提交前密钥扫描（含历史模式）、本机路径脱敏（工作区 + 全历史已改写）。
6. **文档**：README / INSTALL 重写为独立产品口径。
7. **T1 凭据端口化（M2 第一件）**：`credentials` / `paths` / `llm.messages` 三件事从「host 直接 import 宿主包」改为 `core/host-api` 契约 + `adapters/dsh` 注入；Azure TTS 密钥/区域改为凭据通道优先、环境变量兜底。**结果**：`dsh-pet/src` 里 `from '@deepseek-ai` 只剩 `adapters/dsh/` 内；产物侧 `lib/standalone.js`、`lib/app.js` 的 `@deepseek-ai` 引用数均为 **0**，`lib/index.js` 恰好 3 个外部引用（就是这三个端口）。

## 二、环境特殊性（**不读这段会浪费几小时**）

| 现象 | 原因与对策 |
| --- | --- |
| 打包产物 `pet-xiaobai.exe` 在工作区盘下启动即崩（`0x80000003`） | **不是代码问题**。同一份字节复制到其他盘即可正常运行。验证方法：`Copy-Item dist-app\win-unpacked\* E:\verify -Recurse` 后运行 |
| Electron 启动后秒退、`--version` 无输出 | shell 里继承了 `ELECTRON_RUN_AS_NODE=1`，Electron 会当普通 Node 跑。启动前 `Remove-Item Env:ELECTRON_RUN_AS_NODE` |
| `npm ci` / `npm install` 报错或依赖树不对 | 仓库只有 `pnpm-lock.yaml`。**必须** `pnpm install --frozen-lockfile` |
| PowerShell 执行 `.ps1` 解析报错 | Windows PowerShell 按 ANSI 读脚本，含中文的 ps1 需存成 **UTF-8 with BOM** |
| 单测偶发 1 例失败（`speak.test.ts` 等待超时） | 已知负载敏感用例（RISK-REGISTER R-16），隔离运行必过。别当成回归 |
| Actions 标签页是空的 | 有意关闭：私有仓库 windows runner 按 2 倍计费。`quality.yml.draft`、`site.yml.disabled` 均不触发 |
| Bash 在 `workspace-write` 沙箱下起不来（`git`/`node` 一律失败） | MSYS 命名管道限制，不是权限配置错。**对策：会话的文件策略必须设成 `danger-full-access`**；若同时禁用了审批（never ask），不要再请求沙箱升级——那会被自动拒，直接以 full-access 开会话即可 |

## 三、下一步任务（按优先级）

### T1 凭据端口化 + Azure 密钥走凭据通道（M2 第一件）—— **已闭环**（`091d3e8`）

**落地形态**（接手时按这个理解代码，别再照 M0 的「如」猜）：

| 契约（`core/host-api/types.ts`） | 真实现（`src/adapters/dsh/ports.ts`） | 独立模式 |
| --- | --- | --- |
| `HostCredentialPort.resolveByName(name)` | `credentialRef(name)` → 宿主 `credentials.resolve` | `shims/dsh-credentials`（恒 undefined） |
| `HostPathsPort.dshHome()` | `resolveDshHome()`（`$DSH_HOME` / `~/.dsh`） | `shims/dsh-home-paths`（插件同口径） |
| `HostLlmMessages`（消息工厂 + 流拼装） | `dsh-llm` 的 `createUserMessage` / `createAssistantMessage` / `ReasoningEffortId` / `BlockAssembler` | `shims/dsh-llm` → `core/host-api/llm-messages.ts` |

- `apply(raw)` 里 `createDshHostPorts(ctx)` 造端口，再交给 `createHostSetup(ctx, ports)`；`HostSetup` 把 `credentials` / `messages` 带进 `balance-poll`、`chat-memory`、`azure` 三个消费方。**没有改 `apply` 的对外签名**，DSH 侧入口仍是 `lib/index.js` 的 `apply(ctx)`。
- `chat.ts` / `whisper.ts` 的端口是**可选第三参**（`deps?: { messages }`），缺省用内核替身——所以直接调它们的单测不用改，而 `apply` 路径一定拿真实现。
- Azure：`createAzureConfigResolver(credentials)` 先读凭据通道的 `AZURE_SPEECH_KEY` / `AZURE_SPEECH_REGION`，读不到回落同名环境变量；`ResolveAzureConfig` 允许异步。
- 替身只有一份：`core/host-api/llm-messages.ts`（shim 只做再导出），它认两种协议（独立模式的整块 + DSH 的 `text-delta`/`block-end`/`finish`）——端口化之前独立模式只认整块，遇到 delta 会读成空文本。

**验收（实测）**：`grep -rn "from '@deepseek-ai" dsh-pet/src --include=*.ts | grep -v adapters/dsh` **为空**；`bash docs/audit/gate.sh` 8 项全绿；单测 **3287 条 / 0 失败 / 1 skip**（原 3264 条 + 新增 23 条：端口契约、替身拼装、Azure 通道优先级）。

**未验证**：DSH 宿主侧只做了「语义等价 + 产物级检查」，本机没有可跑的 DSH；`lib/index.js` 里三个 `@deepseek-ai/*` 仍是外部依赖（由宿主提供），行为需在装了 DSH 的机器上对照一次。

### T2 动画 fps 埋点

在 `runtime/electron-helper/renderer.js` 加 rAF 帧计数，经 `pet:*` 通道上报，补上 M1 唯一未测指标（60 fps）。

### T3 其它（低优先）

- Azure 的可视化配置（设置页填密钥/区域，写进凭据通道而不是明文配置文件）——T1 只做了读取侧。
- 路由前缀 `/dsh-pet-7340` → 带兼容别名迁移（286 处、54 个测试，单独提交）。
- 发版前把 `release-app.yml` 改成只构建 Windows（省分钟）——**已完成**（`8ecfcf2`，`build-linux` / `build-macos` 各加 `if: false`）。
- `powercontext.test.ts` 的负载敏感用例（R-21）仍未修：全量跑时偶发红，隔离跑必过。

## 四、不要做的事

- **不要改 `dsh-pet/` 目录名**：所有脚本、CI、文档、`files` 白名单都按它写死，收益仅为观感。
- **不要改 `docs/audit/*` 里的 `dsh-pet` 路径**：那是审计当时的真实事实（包目录至今仍叫 dsh-pet），改了等于伪造证据。
- **不要用 `pnpm run build` 代替 `bundle`**：前者会改写 `package.json` 的 `files` 字段。
- **不要让 `tsdown` 带着旧 `lib/` 构建**：配置是 `clean: false`，移除依赖后旧 chunk 会残留（R-18 就是这样发现的）。改依赖后先 `rm -rf lib dist-app`。

## 五、常用命令

```bash
cd dsh-pet
pnpm install --frozen-lockfile
bash ../docs/audit/gate.sh          # 8 项门禁（含密钥扫描）
pnpm test                           # 3287 条单测
node scripts/check-secrets.mjs      # 提交前扫暂存内容；--all / --history 见脚本头
pnpm run bundle && pnpm run dist    # 产物：dist-app/win-unpacked
```
