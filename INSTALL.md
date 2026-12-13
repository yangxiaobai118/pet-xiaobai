# 安装（pet-xiaobai）

pet-xiaobai 是一个**独立的桌面应用**：装好即可运行，不需要 DSH、不需要浏览器。
下面三条路任选一条；**推荐路径是一**（免构建）。

---

## 前置要求

| 组件 | 版本 | 说明 |
| --- | --- | --- |
| 操作系统 | Windows 10/11（主） | Linux / macOS 可构建，尚未进验收门禁 |
| Node.js | ≥ 22.12 | 仅「从源码构建」与「独立模式 CLI」需要 |
| pnpm | 12.x | 仓库只带 `pnpm-lock.yaml`，**不要用 `npm ci`**（npm 不认 `pnpm-workspace.yaml` 里的 overrides） |
| Electron | 45.5.0 | 由 `pnpm run ensure:electron` 自动下载，不用全局安装 |

---

## 方式一：绿色包（推荐，无需构建）

1. 取得 `win-unpacked` 目录（来自 Release，或自己按下方「方式三」打包）。
2. **把整个目录放到非工作区盘**（例如 `E:\pet-xiaobai\`）。
   - 实测：同样的产物放在某些受策略限制的工作区盘（如某些开发机的 `D:\` 工作目录）下会启动失败并返回 `0x80000003`；复制到普通目录即可正常运行。这是环境限制，不是应用缺陷。
3. 双击 `pet-xiaobai.exe`。首次启动会在桌面出现透明小窗角色，并在 `%APPDATA%\independent-ai-pet` 建立数据目录。

卸载：结束进程后删除整个目录，再删除 `%APPDATA%\independent-ai-pet` 即可。

---

## 方式二：从源码构建并运行

```bash
git clone https://github.com/yangxiaobai118/pet-xiaobai.git
cd pet-xiaobai/pet-xiaobai

pnpm install --frozen-lockfile   # 必须用 pnpm：仓库没有 package-lock.json
pnpm run typecheck               # 可选：先确认类型没问题
pnpm run bundle                  # tsdown 5 个入口 → lib/
pnpm run ensure:electron         # 下载 Electron 45.5.0 到 $DSH_HOME/electron
```

然后二选一：

```bash
pnpm run start:desktop           # 桌面模式：Electron 主进程 + 桌宠窗口（依赖上面两步）
pnpm run standalone              # 独立模式：只有本机服务 + 桌面小窗，默认 http://127.0.0.1:3080
```

> 顺序不能反：`start:desktop` 依赖 `lib/`（先 `bundle`）与已下载的 Electron（先 `ensure:electron`）。
> 顺序错了会看到「项目跑不起来」的假象。

---

## 方式三：打包成绿色包

```bash
pnpm run dist                    # → dist-app/win-unpacked（asar 打包，免安装）
```

`scripts/dist.mjs` 会用本机已解压的 Electron 作为 `electronDist`，所以先跑过 `pnpm run ensure:electron`。

> ⚠️ **不要**用 `pnpm run build` 代替 `bundle`：`build` 会执行 `scripts/prepare.js` 并改写
> `package.json` 的 `files` 字段。真要跑，请先提交干净基线，跑完 `git diff -- package.json` 人工确认。

---

## 语音（TTS）

内置两个官方实现，**默认不需要任何配置**就能选择音色；要真正发声需按实现提供密钥：

| provider | 音色 id | 密钥 |
| --- | --- | --- |
| `azure` — Azure AI Speech（REST，无 SDK） | `azure/zh-CN-XiaoyiNeural` 等 4 个中文音色 | 设置页「Azure 语音密钥 / 资源区域」；也可用 DSH 凭据通道或环境变量 `AZURE_SPEECH_KEY` + `AZURE_SPEECH_REGION`（如 `eastasia`） |
| `deepseek` — DeepSeek 官方 `/v1/tools/tts` | `deepseek/stella`、`deepseek/tide` | 复用对话用的 `DEEPSEEK_API_KEY` |

**推荐做法**：在设置页「模型连接」卡里填「Azure 语音密钥」与「Azure 资源区域」，点保存。
密钥写进受控的本机密钥文件（`standalone-ai.json`，权限只给当前用户），不进
`main-config.jsonc`、页面不回显；要换或删都在同一个地方。

没有设置页的场合（CI、脚本、DSH 里的插件形态）按下面的次序自动回落，**逐字段**判断：

| 次序 | 来源 | 说明 |
| --- | --- | --- |
| 1 | 设置页 | 独立模式与桌面应用都有 |
| 2 | DSH 凭据通道 | 与 `DEEPSEEK_API_KEY` 同一条路，密钥不落明文配置 |
| 3 | 环境变量 | 端口化之前的旧口径 |

```powershell
# Windows PowerShell 示例（仅在没有前两处时）
$env:AZURE_SPEECH_KEY = "<你的订阅密钥>"
$env:AZURE_SPEECH_REGION = "eastasia"
```

三处都没有时不会静默降级：该次合成会明确失败并记一条日志。
配置里残留的旧前缀 `edge/<音色>` 会自动映射为 `azure/<音色>`，老配置不必改写。
设置页里的可视化配置在 M2 补。

---

## 密钥存储

| 运行形态 | 存储方式 | 说明 |
| --- | --- | --- |
| 桌面应用（Electron） | **系统密钥加密**：Windows DPAPI / macOS Keychain / Linux libsecret（kwallet） | 密文写进 `standalone-ai.json`（信封 `pet-xiaobai-secret`），磁盘上搜不到明文；升级前的明文文件在首次启动时自动改写为密文 |
| 独立 CLI（纯 Node，无 Electron） | 明文 + 文件权限（0600 / Windows 上仅当前用户 SID） | 没有系统密钥可用时**绝不假装加密**；启动日志会写明当前用的是哪一种 |

两种形态共用同一个文件：CLI 读到应用写的密文时会**明确报错**（`Cannot securely load standalone AI settings
(needs-cipher)`）而不是当成空配置覆盖掉——重新用桌面应用打开即可继续使用，或在应用里重新保存。

---

## 数据位置

| 平台 | 数据根 |
| --- | --- |
| Windows | `%APPDATA%\independent-ai-pet` |
| macOS | `~/Library/Application Support/independent-ai-pet` |
| Linux | `$XDG_DATA_HOME/independent-ai-pet`（缺省 `~/.local/share`） |

配置（`main-config.jsonc`）、日志、宠物素材、语音缓存都在这里。
**首次启动**会从旧位置 `<DSH 主目录>/pet-xiaobai` 复制一次，源目录保留不删。

便携模式：在程序根下建 `data/` 并放一个 `.enabled` 标记，数据就跟着程序走。

---

## 常见问题

| 现象 | 原因与处理 |
| --- | --- |
| `npm ci` 报错或装出的依赖树不对 | 仓库只有 `pnpm-lock.yaml`，请用 `pnpm install --frozen-lockfile` |
| 双击 exe 没反应 / 返回 `0x80000003` | 先试「把整个目录换个盘」；仍失败见 `docs/audit/M1-GATE.md` 第五节 |
| `start:desktop` 启动失败 | 确认先跑过 `bundle` 与 `ensure:electron` |
| 念不出声 | 见上面「语音」一节；未配密钥时是明确失败，不是 bug |
| 数据想搬走 | 直接用便携模式，或把 `%APPDATA%\independent-ai-pet` 整个目录移走 |

---

## 附录：DSH 插件形态（非主路径）

本包仍可作为 DSH 插件安装，用于在 DSH 内部复用同一套桌宠与事件联动。**这不是推荐路径**，
独立运行已经覆盖全部功能。需要时：

```bash
cd app
pnpm install --frozen-lockfile && pnpm run bundle

# dsh web 场景
dsh plugin --profile web add file:<仓库绝对路径>/pet-xiaobai
# DSH 桌面应用场景
dsh plugin --profile desktop add file:<仓库绝对路径>/pet-xiaobai
```

插件形态的数据目录是 `<DSH 主目录>/pet-xiaobai`（与独立模式分开），两者互不影响。
