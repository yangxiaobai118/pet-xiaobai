# pet-xiaobai 🐾

一只住在桌面上的 AI 宠物：以角色为交互入口，以 Agent 为内核，以 MCP 与插件为扩展能力。**不安装 DSH 也能启动、对话、执行工具**——DSH 插件形态保留为可选适配层。

Windows 10/11 优先，Linux / macOS 可构建（尚未进验收门禁）。

> 本仓库是 [PC2005-cloud/pet-xiaobai](https://github.com/PC2005-cloud/pet-xiaobai) 的独立化分支，基线为上游 `0.4.13`（提交 `7446334`）。

## 它是什么

桌面上的一只透明小窗角色，承担**状态可见性**与**情感连接**：思考、执行、等待审批、成功、失败都有对应的动作与气泡；真正的能力在 Agent Runtime、模型接入与工具生态。

- **桌宠表现层**：115 段 VP9-alpha 透明动画、双 `<video>` 交叉淡化无缝衔接；拖动 / 甩抛 / 行走 / 碰撞；DPI 线性化、多屏、点击穿透、托盘、开机自启。
- **独立运行**：自带 Electron 主进程与本地 HTTP 服务，模型走 OpenAI 兼容或 Anthropic 协议，密钥只由本机保管。
- **扩展位**：MCP 客户端与插件宿主（v1 规划），DSH 作为可选适配层（`src/adapters/dsh`）。
- **现成能力**：8 语言、多宠物 / 多材质包、语音朗读与识别、待办、笔记、余额、碎碎念与对话。

## 快速开始

前置：Node.js ≥ 22.12、pnpm 12、Windows 10/11。

```bash
git clone https://github.com/yangxiaobai118/pet-xiaobai.git
cd pet-xiaobai/pet-xiaobai
pnpm install --frozen-lockfile      # 仓库只带 pnpm-lock.yaml，不要用 npm ci
pnpm run bundle                     # tsdown 5 个入口 → lib/
pnpm run ensure:electron            # 下载 Electron 45.5.0 到 $DSH_HOME/electron
pnpm run start:desktop              # 桌面模式
```

不想要 Electron 也能单独跑宿主半侧：

```bash
pnpm run standalone                 # 本机服务 + 桌面小窗，默认 http://127.0.0.1:3080
```

打包绿色版：

```bash
pnpm run dist                       # → dist-app/win-unpacked（asar + 免安装）
```

> ⚠️ `pnpm run build`（`scripts/prepare.js`）会改写 `package.json` 的 `files` 字段；请在干净基线上跑，跑完 `git diff -- package.json` 人工确认。

## 语音

内置两个官方 TTS 实现，音色 id 沿用 Azure 语音的 short name：

| provider | 音色 id 示例 | 密钥来源 |
| --- | --- | --- |
| `azure`（Azure AI Speech REST，无 SDK 依赖） | `azure/zh-CN-XiaoyiNeural` | 设置页「Azure 语音密钥 / 资源区域」；也可用 DSH 凭据通道或环境变量 `AZURE_SPEECH_KEY` + `AZURE_SPEECH_REGION` |
| `deepseek`（官方 `/v1/tools/tts`） | `deepseek/stella` | 复用对话用的 `DEEPSEEK_API_KEY` |

密钥存在哪：桌面应用（Electron）里用**系统密钥加密**（Windows 走 DPAPI，macOS 走 Keychain，
Linux 走 libsecret/kwallet）后写入 `standalone-ai.json`，磁盘上搜不到明文；不支持的机器与纯 Node 的
独立 CLI 退回「明文 + 文件权限」（0600 / 仅当前用户），并会在启动日志里明说用了哪一种。
配置里残留的旧前缀 `edge/<音色>` 会在启动时自动映射到 `azure/<音色>`，老配置不必改写。Azure 的密钥按「设置页 → DSH 凭据通道 → 环境变量」逐字段回落，密钥落在受控的本机密钥文件里（`standalone-ai.json`，仅当前用户可读），不进 `main-config.jsonc`、不回显。

## HTTP 前缀

宿主向 DSH 的 Web 服务注册 `/pet-xiaobai`（`/dsh-pet-7340` 是改名前的旧段，仍然可用，两段共用同一份实现）。
接口一览见 [API.md](API.md)，完整契约见 [openapi.yaml](openapi.yaml)。

## 目录结构

```
app/
  src/
    app/          Electron 主进程：窗口、托盘、单实例
    client/       React UI：桌宠渲染、设置中心、聊天面板、8 语言
    core/         领域内核与宿主服务契约（host-api）
    shared/       纯函数、类型、常量
    standalone/   独立模式：本机 HTTP、AI 接入、设置页
    runtime/      随包 helper 的源码侧入口
    adapters/dsh/ DSH 兼容层（3 个 peer 替身）
  runtime/        bootstrap.mjs + electron-helper（纯 CJS，不进构建）
  assets/         webm / fonts / pic / memes / sound / config.jsonc
  scripts/        构建、打包、发布、门禁
  docs/audit/     审计与验收报告（见下）
```

## 开发与门禁

仓库自带 9 项门禁（含 8 语言字典检查），一条命令跑完：

```bash
bash docs/audit/gate.sh            # secret-scan → typecheck → lint → format → cycles → runtime-lint → openapi → bundle
bash docs/audit/gate.sh quick      # 跳过单测，只跑静态检查与构建
```

**第一项是密钥扫描**（`app/scripts/check-secrets.mjs`）：凭据一旦进入 Git 历史就删不掉，只能轮换，所以拦在提交之前。支持 `--all`（全部已跟踪文件）与 `--history`（全历史）。

单测：`pnpm test`（3264 条）；脚本测试：`pnpm run test:scripts`（62 条）。

## 已验证的事实

以下数字来自 `docs/audit/M1-GATE.md` 的实测记录，不是估计：

| 指标 | 门槛 | 实测 |
| --- | --- | --- |
| 不装 DSH 可启动 | 必须 | 独立模式 / 桌面模式 / 打包产物 三形态均通过 |
| 冷启动 | < 3 s | 独立模式 868 ms；打包产物首启 2803 ms、二次 383 ms |
| 空闲 CPU | < 2% | 0 – 0.1% |
| 常驻内存 | < 300 MB | 打包产物 254.3 MB（三次中位） |
| 125% / 150% 缩放 | 不错位 | 缩放链路正确（`petScale = 主屏缩放 × 用户倍率`），视觉对齐待人工确认 |

**打包产物在本仓库工作区盘下无法运行**是环境限制（同一份二进制复制到其他盘可正常运行），与本项目无关——详见 `docs/audit/M1-GATE.md` 第五节。

## 文档

- 审计与验收：`docs/audit/` —— `M0-SUMMARY.md`（总览）、`RUNTIME-BASELINE.md`、`DSH-COUPLING.md`、`MIGRATION-MAP.md`、`RISK-REGISTER.md`、`M1-GATE.md`、`CAPABILITY-INVENTORY.md`、`DEPENDENCY-REPORT.md`、`SOURCE-INVENTORY.md`、`ELECTRON-ARCHITECTURE.md`。
- 上游形态文档：`INSTALL.md` / `FEATURES.md` / `CONFIG.md` / `API.md` / `CORDIS.md` / `MAKE-YOUR-OWN-PET.md` 仍按「DSH 插件」口径书写，独立化后的版本待补。
- 自制宠物素材链：`prompts/`（AI 生成提示词）→ `scripts/`（源视频 → 透明动画）→ `assets/webm/`。

## 用户数据

独立模式的数据根在 `%APPDATA%\independent-ai-pet`（macOS `~/Library/Application Support/`，Linux `$XDG_DATA_HOME`）。首次启动会从旧位置 `<DSH 主目录>/pet-xiaobai` 复制一次，**源目录保留不删**。便携模式（程序根下 `data/` + `.enabled` 标记）仍然有效。

## 许可

代码 MIT。素材（角色形象、动画、图片、音频、字体）沿上游声明**禁止商用**，逐项授权状态见 `docs/audit/DEPENDENCY-REPORT.md` 第六节与待建的 `ASSET-LICENSES.md`。原上游依赖中的 GPL-3.0 组件已移除（改为自研 Azure REST 实现），仓库内不再有强 copyleft 依赖。

## 致谢

上游 [PC2005-cloud/pet-xiaobai](https://github.com/PC2005-cloud/pet-xiaobai) 提供了完整的桌宠实现与素材链；本分支在其基础上做独立化、可验证性与许可合规改造。
