# 开发交接（HANDOFF）

给接手的人 / 新会话读。**先读这份，再读 `M0-SUMMARY.md`。**

| 项 | 值 |
| --- | --- |
| 仓库 | `yangxiaobai118/pet-xiaobai`（Private），本地 `<WORKSPACE>\pet-xiaobai` |
| 工作分支 | `independent-main`（上游 `main` 保存在 remote `upstream`） |
| 上游基线 | `PC2005-cloud/dsh-pet` @ `7446334`，tag `baseline-v0.4.13` |
| 包目录 | `dsh-pet/`（**目录名仍是 dsh-pet，是有意保留**，见「不要做的事」） |
| 当前进度 | M1 收口完成，M2 未开始 |

## 一、这个仓库现在是什么

从上游 fork 出来的**独立 AI 桌面宠物**，不再依赖 DSH 运行。已完成：

1. **M0 审计**：`docs/audit/` 九份报告（运行时基线、耦合面、迁移映射、风险登记等）。
2. **改名**：应用名/包名/appId/产品名/文案/桌面项 → `pet-xiaobai`；用户数据切 `%APPDATA%\independent-ai-pet`（带一次性迁移）。
3. **许可合规**：移除 GPL-3.0 的 `@andresaya/edge-tts`，改为自研 Azure AI Speech REST 实现（产物级验证 `app.asar` 内 0 命中）。
4. **可验证性**：8 项门禁（`docs/audit/gate.sh`，密钥扫描在第一位）、M1 指标实测（`M1-GATE.md`）。
5. **安全**：提交前密钥扫描（含历史模式）、本机路径脱敏（工作区 + 全历史已改写）。
6. **文档**：README / INSTALL 重写为独立产品口径。

## 二、环境特殊性（**不读这段会浪费几小时**）

| 现象 | 原因与对策 |
| --- | --- |
| 打包产物 `pet-xiaobai.exe` 在工作区盘下启动即崩（`0x80000003`） | **不是代码问题**。同一份字节复制到其他盘即可正常运行。验证方法：`Copy-Item dist-app\win-unpacked\* E:\verify -Recurse` 后运行 |
| Electron 启动后秒退、`--version` 无输出 | shell 里继承了 `ELECTRON_RUN_AS_NODE=1`，Electron 会当普通 Node 跑。启动前 `Remove-Item Env:ELECTRON_RUN_AS_NODE` |
| `npm ci` / `npm install` 报错或依赖树不对 | 仓库只有 `pnpm-lock.yaml`。**必须** `pnpm install --frozen-lockfile` |
| PowerShell 执行 `.ps1` 解析报错 | Windows PowerShell 按 ANSI 读脚本，含中文的 ps1 需存成 **UTF-8 with BOM** |
| 单测偶发 1 例失败（`speak.test.ts` 等待超时） | 已知负载敏感用例（RISK-REGISTER R-16），隔离运行必过。别当成回归 |
| Actions 标签页是空的 | 有意关闭：私有仓库 windows runner 按 2 倍计费。`quality.yml.draft`、`site.yml.disabled` 均不触发 |

## 三、下一步任务（按优先级）

### T1 凭据端口化 + Azure 密钥走凭据通道（M2 第一件）

**问题**：Azure TTS 的密钥目前只从环境变量 `AZURE_SPEECH_KEY` / `AZURE_SPEECH_REGION` 读，普通用户配不出来；而把密钥写进 `main-config.jsonc` 是明文存储，不可接受。

**做法**：把 `credentials` / `paths` / `llm.messages` 三件事收进 `HostApi` 契约（见 `DSH-COUPLING.md` 第三节），由 `adapters/dsh` 注入真实现、独立模式注入替身；Azure 密钥从凭据通道解析，与 `DEEPSEEK_API_KEY` 同一条路。这样同时收掉 R-06 的尾巴（`src/host/index.ts:38` 等 6 处 `@deepseek-ai/*` 值导入）。

**验收**：`grep -rn "from '@deepseek-ai" dsh-pet/src --include=*.ts | grep -v adapters/dsh` 为空；8 项门禁绿；单测 3264 条 0 失败。

**注意**：DSH 侧行为在本机无法验证（没有可用的 DSH 宿主），改动必须保持 DSH 路径的语义等价，并在提交信息里写明未验证部分。

### T2 动画 fps 埋点

在 `runtime/electron-helper/renderer.js` 加 rAF 帧计数，经 `pet:*` 通道上报，补上 M1 唯一未测指标（60 fps）。

### T3 其它（低优先）

- 路由前缀 `/dsh-pet-7340` → 带兼容别名迁移（286 处、54 个测试，单独提交）。
- 发版前把 `release-app.yml` 改成只构建 Windows（省分钟）。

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
pnpm test                           # 3264 条单测
node scripts/check-secrets.mjs      # 提交前扫暂存内容；--all / --history 见脚本头
pnpm run bundle && pnpm run dist    # 产物：dist-app/win-unpacked
```
