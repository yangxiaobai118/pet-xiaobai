# 助理 / 设置页 / IM 交接（ASSISTANT-HANDOFF）

> 交接时刻：2026-12-17 01:10（Asia/Shanghai）。分支 `independent-main`，`v0.4.17` tag → `99c34c3`。
> 已发布 `v0.4.17`（包版本 `0.4.17`）：设置页 P1/P2/P3 部分 + 飞书图片支持；上一版 `v0.4.16` tag → `ba1f92b`。
> 当前工作树：**干净（文档收口提交后）**。只有用户明确说「提交」才 commit / push，明确说「发 release」才发版。
> 读法：本页是当前交接入口；逐条实现细节见 `HANDOFF.md` §10.26–§10.33，频道与审批协议见 `ASSISTANT-P1.md`，设置客户端方案见 `SETTINGS-CLIENT-PROPOSAL.md`。

## 一、现状

### 运行与发布

- `E:\verify` 当前运行的是 **v0.4.17 发行构建**（设置页 P1 + P2 + 暗色右键菜单 + P3 部分 + 飞书图片支持）：
  `resources/app.asar` md5 `d39a532366d92469f327678a97db392d`，与
  `app/dist-app/win-unpacked/resources/app.asar` 一致；构建时间 2026-12-17 00:59，asar 内 `package.json` version=0.4.17。
  已按流程将 `dist-app/win-unpacked` 覆盖到 `E:\verify`（不加 `/MIR`，`E:\verify\data` 原样保留）并重启。
- 本次复核 `/health` = **200**（version 0.4.17），`GET /pet-xiaobai/agent/mcp` =
  **1 台服务（`us-xs-ui`）/ 44 个工具**（本次复核 pid 29152、端口 2705，以 `standalone-runtime.json` 为准）。
- 本次没有改动 `E:\verify\data` 中的配置 / 记忆 / 通道文件（运行中的实例会继续写 `logs.txt`）。
  只读快照：`main.appearance=glass`；`main.scheme` 未写（默认 `light`）；
  `main.mcp.autoApproveReadOnly=true`、`approvalTimeoutSec=30`；`settings-prefs.json` 为
  `{"tab":"settings"}`。这些是用户当前配置，不要在交接时顺手改写。
- 远端 tag `v0.4.17` → `99c34c3`，已 fetch 到本地（`git describe` 显示 `v0.4.17`）；Release：
  <https://github.com/yangxiaobai118/pet-xiaobai/releases/tag/v0.4.17>（资产见 `HANDOFF.md` §10.33）。

### 代码与工作树

- 本工作树（HEAD `99c34c3`）已包含并发布设置页 P1 / P2（含 toast / 对比度 / 暗色右键菜单）/ P3 部分
  （导入导出 / 检查更新链接）与**飞书图片支持**；P0（折叠 / 保存条 / 响应式 / MCP 页签）与 `v0.4.16`
  已随 `517cbea` / `ba1f92b` 发布。
- 当前包版本 `0.4.17`；`v0.4.17` 已发布并打 tag（`99c34c3`）。后续改动等用户明确说「提交」再收口。
- 2026-12-17 复跑：`gate.sh quick` 全绿（push 前 pre-push `gate.sh full` 也通过）；`pnpm test`
  **4255 条 / 4252 通过 / 0 失败 / 3 skip**；`settings-smoke` **14/14**；`assistant-e2e` 全通过。
  已重建并部署 `E:\verify`（保留 `data/`），重启后 `/health` 200（version 0.4.17）、MCP 1 服务 / 44 工具。

### 当前设置页能力

九分区（`dash / chat / assistant / model / mcp / plugins / pets / memory / settings`）、
全页 `foldCard` 折叠与摘要、常驻保存条、20px SVG 折叠箭头、桌面 / 平板 / 手机三档响应式、
`Ctrl/⌘+K` 搜索、记住上次分区、数字步进器、四套外观 × `light / dark / system`、
toast 统一、对比度调整、设置导入导出、检查更新链接；右键菜单也跟随 `main.scheme`。

### 助理 / IM / MCP 现状

- **MCP 工具在桌宠对话里可用**：`toolsNative` 贯通、DSH `ToolSchema` 形状、OpenAI / DSH / 独立模式三种
  tool call 块解析；只有 tool_calls 的轮不再报「无文本」。设置页 MCP 区是摘要 + 服务 / 工具 / 高级页签。
- **审批**：IM 裸命令「批准 / 拒绝」生效；同会话串行、多条待确认才要求短码；待确认期间普通消息先拦住；
  Telegram 卡片带 inline 按钮；只读 MCP 工具免审开关必须同时满足 `readOnlyHint`、非破坏、
  `inputOrigin === 'channel'`、风险 ≤ L2；`approvalTimeoutSec` 可配 5–300。
- **Telegram**：照片 / 图片文件、相册 600ms 防抖合并、审批按钮、工具进度消息编辑合并；
  入站权限与白名单在 `allowedPeer` 统一校验。
- **通用 webhook / 本地入站**：`images` 支持 base64 多图，只有图片也收；带图不解析审批命令；
  桥接逐张落盘后交给执行核。
- **飞书**：文本消息、事件鉴权 / 解密 / 去重、白名单、短码审批、待确认拦截、
  自定义机器人签名发送、事件加密均已可用。**图片消息已支持**：配可选 `appId` / `appSecret`
  （环境变量 `DSH_PET_FEISHU_APP_ID` / `DSH_PET_FEISHU_APP_SECRET`，设置页「助理 → 飞书」同名输入）后，
  换 `tenant_access_token` 并按 `message_id + image_key` 调
  `GET /open-apis/im/v1/messages/:message_id/resources/:file_key?type=image` 下载，交桥接层逐张落盘；
  不配凭证时仍只回旧提示。详见 §四.3 与 `HANDOFF.md` §10.32。
- 关键测试入口：`app/scripts/dev/assistant-e2e.mjs`（假飞书机器人 + 假飞书开放平台 + 通用 webhook 图片端到端）。

## 二、P1 完成项

> 本轮 P1 的交付范围是设置搜索、记住上次分区、数字步进；P0 的折叠 / 保存条 / 响应式 / MCP 页签
> 已在 `v0.4.16` 发布，不重复计入。

1. **设置搜索**
   - 顶栏 `#settings-search`，`Ctrl/⌘+K` 聚焦；输入后现扫九个分区（含隐藏面板）的分区名、
     折叠卡与卡片标题、行标题、开关标题、工具名、字段标签，按「完全匹配 → 前缀 → 包含 →
     分区名 → 说明 → 卡片标题」排序，最多 24 条。
   - 结果下拉 `#settings-search-results` 用 `<mark>` 高亮命中；↑↓ 选择、Enter 打开、Esc 关闭。
   - 点结果会切分区、自动展开所属 `details.foldCard`、滚到目标并描边 1.8 秒。
   - 只用 DOM + 内存，不使用 `localStorage` / `sessionStorage` / cookie。
2. **记住上次分区**
   - 服务端 `settings-prefs.ts` 在数据根写 `settings-prefs.json`，只接受九个分区白名单；
     `GET / POST /standalone-ai/prefs` 在独立模式与 DSH 路由都挂载。
   - 页面侧 `prefs.ts` 在 `selectTab` 实际切换时保存；启动先画首页，读到偏好且用户还没点别的分区时再切过去。
   - 不写 `main-config.jsonc`、不落浏览器存储；坏文件 / 读失败按「没有偏好」回落首页。
3. **数字步进**
   - `widgets.ts` 的 `numberField` 把每个数字框包成 `− [input] +` 的 `.numberStepper`，input 的
     `id / min / max / step` 全部保留。
   - 按 `step`（缺省 1）步进，到 min/max 自动夹取；已在边界时按钮不再标脏；
     输入框保留原生 ↑↓，`Shift/Alt+↑↓` 一次走 10 步；手机端按钮与输入框占满整行。

## 三、P2 完成项

1. **暗色 / 跟随系统**
   - 新增 `main.scheme`（`light / dark / system`，默认 `light`），`shared/scheme.ts` 统一校验与中文名；
     配置校验、保存白名单、全局默认键都已接入。
   - `settings-page.ts` 同时注入 `data-appearance` 与 `data-scheme-pref`；`schemeScript` 作为
     `/standalone-ai/scheme.js` 在 CSS 之前同步加载，把 `system` 解析成实际的 `data-scheme`，
     并监听 `prefers-color-scheme` 变化，避免首屏闪一帧浅色。
   - 浅色 classic 仍保持 **0 条** `[data-appearance=classic]` 覆盖；深色 classic 用
     `:not([data-appearance=macos/glass/ios])` 选择器，不触碰该约束。
2. **四套外观深色**
   - classic / macOS / glass / iOS 分别补深色 token、卡片、输入框、菜单、次要文字与回退；
     液态玻璃在 `@supports not backdrop-filter` 下退成不透明深色。
3. **toast 统一**
   - `#toast-host` + `showToast()`：右下角最多 3 条、成功 2.8 秒 / 失败 4.5 秒自动消失、
     点击关闭、相同文案 1.2 秒去重；`setStatus` 的 ok / error 自动再弹 toast，行内状态保留。
4. **对比度**
   - 浅色三级文字调整：classic `#81858c → #6b7280`、macOS `#8a8a8e → #636366`、
     iOS `#8e8e93 → #6e6e73`；深色仍用各自的三级文字，并补了 iOS 深色覆盖。
5. **暗色右键菜单**
   - `Pet.scheme` 经 `flattenConfigPets` 进客户端；`mountContextMenu` 把 `system` 解析成实际
     `data-scheme`；四套外观都有深色菜单规则和 no-backdrop 回退。
6. **响应式**
   - 桌面 / 平板 / 手机三档在 v0.4.16 前的 P0 已交付；本轮 P2 未重做，回归由 14 步 smoke 覆盖。

## 四、P3 完成项

> P3 是 **部分完成**：导入导出与检查更新链接已做；**设置 i18n 未做**。
> 另：飞书图片支持已在 P3 之后追加完成（见本节 3 与 `HANDOFF.md` §10.32）。

1. **设置导入导出**
   - 新 `settings-page/app/transfer.ts`，格式为 `pet-xiaobai-settings` / version 1；只导出界面与
     全局偏好（外观、配色、通知 / 语音 / 配图等布尔、语音 / 服务商 / 城市、音量 / 记忆轮数 /
     配图上限 / 笔记缩放、physics / font / animationWeights）。
   - 白名单之外不导出：不含 API 密钥、宠物实例、MCP 权限与记忆令牌；读取时未知字段忽略、
     已知字段类型错误整份拒绝、空设置拒绝。
   - 「设置 → 高级」有导出 / 导入入口；导入只回填当前草稿并预览外观 / 配色，标脏后由用户点保存才落盘，
     不会直接写磁盘。
2. **检查更新链接**
   - 「关于」卡新增 `releases/latest` 链接，通过 `settingsBootData` 注入 `releasesUrl`；
     新窗口 + `noopener` 打开。它只是跳转 GitHub Releases，**不是内置自动更新器**。
3. **飞书图片真支持（2026-12-17 追加）**
   - `feishu.ts`：`FeishuConfig` 增可选 `appId` / `appSecret`；换
     `POST /open-apis/auth/v3/tenant_access_token/internal`，按 `expire - 60s` 缓存并合并并发换取；
     按 `GET /open-apis/im/v1/messages/:message_id/resources/:image_key?type=image` 下载
     （Bearer token，**不是** `/open-apis/im/v1/images/:image_key`）；`Content-Type` 归一为
     `image/png | image/jpeg | image/webp | image/gif`（`image/jpg → image/jpeg`）；
     20 MiB 上限（`content-length` 与实际字节都查）、空图拒收；成功后构造 `InboundImage`
     交桥接层逐张落盘。
   - 失败路径：未配齐 App ID / App Secret 保留旧提示；字段缺失 / 换 token 失败 / 下载失败 /
     格式不支持 / 超限都写 `status.lastError` 并回一句重发提示，不进执行核；
     待确认审批期间发图片只提醒去裁决、不发起下载；重复 `event_id` 不重复下载。
   - `plan.ts`：`DSH_PET_FEISHU_APP_ID` / `DSH_PET_FEISHU_APP_SECRET` 两项都填才生效；
     `DSH_PET_FEISHU_API_BASE` 只用于自测（假飞书开放平台），缺省走 `https://open.feishu.cn`。
   - `channel-config.ts`：`assistant-channels.json` 同名可选字段、`hasAppId` / `hasAppSecret`
     不回显、同名条目留空保持旧值。
   - 设置页 `assistant.ts` / `assistant-cards.ts`：飞书展开区增「App ID / App Secret（可选，收图片用）」
     两个字段，App Secret 走带眼睛的密码框，并提示两项要一起填；提交体去空白、空值不提交。
   - 测试：`feishu.test.ts` +7 条图片用例（换 token / 缓存 / 下载 / MIME 归一 / 失败路径 / 半配 /
     待确认等待）；`plan.test.ts`、`channel-config.test.ts`、`assistant.test.ts`、`assistant-cards.test.ts`
     补断言；`assistant-e2e.mjs` 用假飞书开放平台跑完整链路（`accepted=1` → 模型收到 data URL → 回帖）。

## 五、文件地图

### 设置页 / 主题 / 配置

| 文件 | 作用 |
| --- | --- |
| `app/src/standalone/settings-page.ts` | 页面壳、`PROJECT_REPO_URL` / `PROJECT_RELEASES_URL`、外观与 scheme 注入、`schemeScript`。 |
| `app/src/standalone/settings-page/chrome.ts` | head 引入 `scheme.js`、顶栏搜索框、九分区、折叠卡、`#toast-host`。 |
| `app/src/standalone/settings-page/style.ts` | 折叠卡与 SVG 箭头、保存条、三档响应式、搜索 / 步进、toast、四套外观深色、对比度。 |
| `app/src/standalone/settings-page/app/core.ts` | `syncSaveBar()`、`applyScheme()`、`showToast()`、`setStatus()` 自动 toast。 |
| `app/src/standalone/settings-page/app/search.ts` / `.test.ts` | 设置搜索排序、高亮、键盘导航、展开折叠卡。 |
| `app/src/standalone/settings-page/app/prefs.ts` | 读取 / 保存上次分区的客户端。 |
| `app/src/standalone/settings-prefs.ts` / `.test.ts` | 服务端 `settings-prefs.json` 白名单读写与 `/standalone-ai/prefs`。 |
| `app/src/standalone/settings-page/app/transfer.ts` / `.test.ts` | 设置导入导出白名单、校验、往返。 |
| `app/src/standalone/settings-page/app/globals.ts` | 外观 / 配色 chip、高级卡导出 / 导入、预览与草稿。 |
| `app/src/standalone/settings-page/app/about.ts` | 关于卡、版本、仓库、检查更新；使用 `foldCard`。 |
| `app/src/standalone/settings-page/app/boot.ts` | 分区切换、记住上次分区、安装搜索。 |
| `app/src/standalone/settings-page/app/widgets.ts` | 数字步进器、输入框原生行为与快捷键。 |
| `app/src/standalone/settings-page/app/assistant.ts` / `assistant-cards.ts` | 通道草稿 / 提交体 / 环境变量映射 / 测试连接；飞书字段（含收图 App ID / App Secret）在 `assistant-cards.ts`。 |
| `app/src/standalone/settings-page/app/mcp.ts` | MCP 摘要、服务 / 工具 / 高级页签、折叠与权限编辑。 |
| `app/src/shared/scheme.ts` | `SCHEMES`、中文名 / 提示、`isScheme` / `normalizeScheme`、默认 `light`。 |
| `app/src/host/config/validate.ts` / `save.ts` / `constants.ts`、`app/assets/config.jsonc` | `main.scheme` 校验、保存白名单、`GLOBAL_DEFAULT_KEYS` 与默认配置。 |
| `app/src/shared/types.ts` / `app/src/shared/config.ts` | `Pet.scheme`、`flattenConfigPets` 透传、`ENTRY_FIELDS`。 |
| `app/src/shared/menu/mount.ts` / `css.ts`、`app/src/client/pet/card/entry.ts` | 右键菜单 scheme 解析、四套外观深色菜单、客户端传值。 |
| `app/src/standalone/server/listener.ts` / `handlers.ts` / `options.ts`、`app/src/standalone/server.ts`、`app/src/app/router.ts`、`app/src/standalone/request-security.ts` | `/standalone-ai/prefs` 与 `/standalone-ai/scheme.js` 路由、scheme 注入、公开路径。 |
| `app/scripts/dev/settings-shot.mjs` / `settings-smoke-main.cjs` | 离屏截图（新增 `--scheme`）与 14 步 smoke（搜索 / prefs 回读 / 深色浅色）。 |
| `app/src/standalone/settings.test.ts`、`scheme-script.test.ts`、`settings-page/app/*.test.ts` | 设置页静态断言、scheme 首屏脚本、搜索 / toast / 导入导出 / 步进 / 外观。 |

### 助理 / IM（本轮未改，交接保留）

| 文件 | 作用 |
| --- | --- |
| `app/src/host/assistant/channel.ts` | `InboundImage`、`image?` / `images?`、`image-failed`。 |
| `app/src/host/assistant/bridge.ts` | 多图逐张落盘、`chatWithPet(..., images)`、image-only 消息、待确认保护。 |
| `app/src/host/assistant/channels/telegram.ts` | 图片 / 相册合并 / inline 按钮 / 进度合并 / 待确认拦截 / 卡片 TTL。 |
| `app/src/host/assistant/channels/feishu.ts` | 文本入站、事件校验、审批短码、网页机器人发送；图片（App ID / App Secret → tenant token → `messages/:message_id/resources/:image_key?type=image` 下载）。 |
| `app/src/host/assistant/channels/webhook.ts` | 通用 webhook 入站（含 base64 `images`）与审批协议。 |
| `app/src/host/assistant/channels/plan.ts`、`app/src/host/assistant/channel-config.ts` | 环境变量与 `assistant-channels.json` 装配（含飞书收图凭证）；密钥只回 `has*`。 |
| `app/src/host/assistant/channels/approval-commands.ts` | 三条文本通道共用审批命令 / 提示 / 回执文案。 |
| `app/src/host/assistant/surface.ts` | 把 `saveImage` 传给桥接。 |
| `app/src/host/routes/assistant.ts` | `image-failed` 映射；`/assistant/inbound` 支持 `images`。 |
| `app/scripts/dev/assistant-e2e.mjs` | 假飞书机器人 + 假飞书开放平台 + 通用 webhook 图片 e2e（含飞书图片整条链路）。 |

## 六、验收命令

```bash
# 从仓库根运行（Git Bash / BusyBox：D:/deepseek/pet-xiaobai 或 /cygdrive/d/deepseek/pet-xiaobai）
bash docs/audit/gate.sh quick
# 2026-12-17 复跑：secret-scan / typecheck / lint / format:check / check:cycles /
# check:runtime / check:openapi / check:i18n / bundle 全过。

cd app

# 全量单测（2026-12-17 复跑：tests 4255 / pass 4252 / fail 0 / skipped 3，约 70s）
pnpm test

# 设置页离屏交互 smoke（2026-12-17 复跑：14/14）
node scripts/dev/settings-smoke.mjs

# 设置页定向单测（含 P1/P2/P3 新增）
node --experimental-strip-types --import ./scripts/test-register.mjs --test \
  src/app/router.test.ts \
  src/host/config.test.ts \
  src/host/config/validate.test.ts \
  src/standalone/server.test.ts \
  src/standalone/settings.test.ts \
  src/standalone/scheme-script.test.ts \
  src/standalone/settings-prefs.test.ts \
  src/standalone/settings-page/app/*.test.ts

# 助理通道 e2e（假飞书机器人 + 假飞书开放平台 + 通用 webhook 图片；2026-12-17 实跑全通过）
node scripts/dev/assistant-e2e.mjs

# 离屏截图：Tab / 外观 / 配色 / 宽度均可指定
node scripts/dev/settings-shot.mjs --tab settings --scheme dark --width 390 \
  --out <临时目录>/settings-dark-390.png
```

**打包 / 部署（保留 `E:\verify\data`）**：

```bash
cd app
pnpm run bundle
node scripts/build-desktop-core.mjs
pnpm run dist

# 先退出 E:\verify\pet-xiaobai.exe，再覆盖；不加 /MIR，保留 data/
MSYS2_ARG_CONV_EXCL='*' robocopy dist-app\win-unpacked E:\verify /E

# 启动时确保 ELECTRON_RUN_AS_NODE 未设置（否则 Electron 直接退出）
env -u ELECTRON_RUN_AS_NODE E:/verify/pet-xiaobai.exe
```

部署后用 `E:\verify\data\standalone-runtime.json` 取端口与令牌（**读出来用，不要打印令牌**）。
当前构建可用下面两条命令复核；应分别得到 `/health` 200 与 `us-xs-ui http tools=44`：

```bash
node -e "const r=require('E:/verify/data/standalone-runtime.json');fetch('http://127.0.0.1:'+r.port+'/health').then(async x=>console.log(x.status, await x.text()))"

node -e "const r=require('E:/verify/data/standalone-runtime.json');fetch('http://127.0.0.1:'+r.port+'/pet-xiaobai/agent/mcp',{headers:{'x-pet-xiaobai-token':r.token}}).then(x=>x.json()).then(j=>console.log(j.servers.map(s=>s.name+' '+s.type+' tools='+s.tools).join(' | ')))"
```

## 七、注意事项

- **`ELECTRON_RUN_AS_NODE` 继承**：DSH shell 里带这个变量，启动 Electron 会以 exit 9 / bad option 退出；
  用 `env -u ELECTRON_RUN_AS_NODE`（或 PowerShell `Remove-Item Env:ELECTRON_RUN_AS_NODE`）。
  另外 DSH `run_in_background` 起的 Electron 约 10 分钟后会随 job 一起退出；要常驻应用，请用
  PowerShell `Start-Process -FilePath 'E:\verify\pet-xiaobai.exe' -WorkingDirectory 'E:\verify'`
  （先在同一个 PowerShell 里 `Remove-Item Env:ELECTRON_RUN_AS_NODE`）。
- **`E:\verify\data` 是用户数据**：robocopy 不加 `/MIR`，不删用户配置 / 记忆 / 通道文件；重启前先
  `tasklist` 确认，再启动。当前快照与不要修改的项见「现状」。
- **不要打印 token / API key**：Telegram bot token、模型 key、飞书应用密钥都在用户数据里；
  日志和交接文档里都不要出现。
- **不要往真实 Telegram 发测试消息 / 相册 / 模拟按钮点击**（会打扰用户）；需要 e2e 用
  `scripts/dev/assistant-e2e.mjs` 的假飞书机器人。
- **同会话队列是串行的**：等审批时普通消息如果被送进桥接，会排在等待审批的那一轮后面，超时后才执行——
  三条通道都加了「待确认期间拦住非命令消息」的保护，别把它去掉。
- **设置页 classic 零覆盖**：浅色 classic 必须保持 0 条 `[data-appearance=classic]` 覆盖；
  需要给 classic 加深色规则时用 `:not([data-appearance=macos/glass/ios])`。不要引入
  `localStorage` / `sessionStorage` / `document.cookie` / `innerHTML`。
- **`scheme.js` 必须在 CSS 之前同步加载**：先由首屏脚本解析 `data-scheme-pref`，再渲染，避免闪一帧浅色；
  `/standalone-ai/scheme.js` 已列入公开静态路径。`data-scheme-pref` 是用户选择，`data-scheme` 是解析结果，
  不要混用。
- **设置偏好路径不要写成 `/pet-xiaobai` 前缀**：客户端走 `/standalone-ai/prefs`，
  `selectTab` 只在实际切换时发请求，坏文件 / 读失败按无偏好回落。
- **`settings-shot` 与 `smoke`**：`settings-shot` 可用 `SETTINGS_SHOT_HEIGHT` 控制视口高度，
  支持 `--scheme`；`settings-smoke` 可用 `SETTINGS_SMOKE_WIDTH / HEIGHT`。原生文件对话框 /
  保存对话框无法在离屏自动化里点击，导入导出仍要真机点一次。
- **暗色右键菜单**：离屏设置页截图拍不到菜单浮层，需要真实桌宠窗口右键肉眼确认。
- **互斥 / 重复的 toast**：相同文案 1.2 秒内去重，最多 3 条；改 `setStatus` 时注意不要重复弹两次。
- **全量门禁偶发 flake**：负载高时 `integration.test.ts` 偶发 `bad port`（曾出现 10 条失败）；
  单跑可过、复跑全量可通过，记录为已知并发 flake，别把它当成功能回归。
- **飞书图片**：需要可选的 App ID / App Secret（与事件订阅的 Verification Token、自定义机器人 webhook
  不同）。换 tenant token 用 `app_id` + `app_secret`；下载用户消息图片只能走
  `GET /open-apis/im/v1/messages/:message_id/resources/:file_key?type=image`，**不要**用只能下载应用
  自己上传图片的 `/open-apis/im/v1/images/:image_key`。没配齐凭证时保留旧提示；
  `DSH_PET_FEISHU_API_BASE` 只用于自测假开放平台，生产保持缺省。事件去重在消息类型判断之前，
  所以同一 `event_id` 重投不会重复下载。
- **文档里旧路由 `/dsh-pet-7340`**：是历史事实，别批量改成 `/pet-xiaobai`；新前缀已生效，旧段保留为别名。

## 八、未做项

- **设置 i18n**：目前仍是中文硬编码，未接入多语言（P3 剩余项）。
- **飞书图片真机联调**：单测与假开放平台 e2e 已覆盖；真实租户仍需用用户自己的 App ID / App Secret
  + 机器人权限点一次（当前 `E:\verify\data` 未配飞书通道）。
- **真实 DSH 宿主回归**：独立模式与单测覆盖充分，但真实 DSH 宿主里的原生 `ToolSchema[]`、
  `/standalone-ai/prefs`、`/standalone-ai/scheme.js` 与设置页静态资源未专门回归。
- **Telegram 真机点验**：按钮、相册、图片下载由单测 / 假服务 e2e 覆盖；本轮没有往真实 Telegram 发消息，
  真机点一次留给用户。
- **导入导出原生对话框**：离屏截图无法自动点文件选择 / 保存对话框；纯逻辑与入口有单测，
  需要真机在「设置 → 高级」点一次导出确认。
- **暗色右键菜单肉眼确认**：菜单是桌宠浮层，离屏设置页截图拍不到；需在真实桌宠窗口右键确认。
- **无障碍细节**：`aria-expanded`、禁用原因、更细的对比度审计仍未补齐。
- **独立模式 Anthropic 原生 tools**：仍只走提示词标记协议兜底，清单已含 MCP 工具。

## 九、下一步

> 飞书图片真支持已完成（实现与验收见 §四.3 与 `HANDOFF.md` §10.32）；下面从原第 2 项开始。

1. **设置 i18n**：目前中文硬编码；属于 `SETTINGS-CLIENT-PROPOSAL.md` 的 P3 剩余项。
2. **真实 DSH 宿主回归**：重点验证原生 `ToolSchema[]`、`/standalone-ai/prefs`、`/standalone-ai/scheme.js`
   与设置页静态资源在 DSH 宿主路由下的实际行为。
3. **真机 / 人工验收**：Telegram 按钮、相册、图片下载；设置导入 / 导出的原生文件对话框；
   暗色右键菜单肉眼确认；飞书图片需要用户填 App ID / App Secret 后真机发一张图确认。
   不要把真实 Telegram 测试消息交给代理自动发。
4. **无障碍细节**：补 `aria-expanded` / 禁用原因 / 更细的对比度审计。
5. **可选**：独立模式 Anthropic 原生 tools。
6. 以上都完成后，等用户明确说「提交」再 commit / push，明确说「发 release」才发版。

## 十、用户约定 / 硬约束

- **只有用户明确说「提交」/「发 release」才 commit / push / 发版**；`v0.4.17`（`99c34c3`）已发布，
  当前工作树干净（文档收口提交后）；`git log` 最近是 `99c34c3 chore(release): 版本号升至 0.4.17`。
- 迭代用 `bash docs/audit/gate.sh quick`；full 门禁由推送前 `.githooks/pre-push` 跑；**不主动发版 / 建 tag /
  建 Release**。
- 不改用户 `E:\verify\data`（`main-config.jsonc`、`assistant-channels.json`、`memory.json` 等）；
  测试消息用 `DELETE /pet-xiaobai/chat?pet=main&ts=...` 清掉。
- 设置页改动保持 classic 主题零覆盖、不引入 `localStorage` / `sessionStorage` / `document.cookie` /
  `innerHTML`、不新开 CSS 管线。
- 页面分区固定顺序为 `dash, chat, assistant, model, mcp, plugins, pets, memory, settings`；
  `data-tab` / `panel-<tab>` 不可变；原 `#save` / `#pet-save` / `#settings-save` 保存按钮保留。
- 不要改包版本 / 不建 tag，除非用户明确要求发版；当前包版本是 `0.4.17`。
