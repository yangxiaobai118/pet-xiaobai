# 助理 / IM / MCP 交接（ASSISTANT-HANDOFF）

> 交接时刻：2026-12-15 23:10；**当天按用户「提交」已提交并推送**：分支 `independent-main`，
> 提交 `7826342`（父 `9b9a95f`），工作树干净。提交内容是 §10.7–§10.18 的十一组改动 + 5 个新增文件
> （`ASSISTANT-HANDOFF.md`、`app/src/host/assistant/image-input.ts`、`approval-commands.test.ts`、
> `SETTINGS-CLIENT-PROPOSAL.md`、`.githooks/pre-push`），推送前跑了 `gate.sh` full（11 项）。
> **随后同一天继续做了 §10.19 设置客户端 P0 与 §10.20 MCP 分区改版**：已实现 + quick 门禁 +
> 14 步冒烟 14/14 + 四套外观 × 3 分区截图 + 部署（§10.19 时 asar md5
> `85eb42722b189dca56af0798837829b5`，§10.20 最新 `2b748a418f93d6acf9c7e5fbeb978553`）；
> **34 个已改 + 4 个新增未提交**（等用户说「提交」）；详情见 `HANDOFF.md` §10.19–§10.24
> （§10.21 把同一套折叠 / 摘要铺到全部设置分区；§10.22 修关于卡仓库链接为本项目 fork；
> §10.23 补全剩余卡片折叠、常驻保存条与 SVG 箭头；§10.24 全页响应式（电脑 / 平板 / 手机）；最新 asar md5 `25220d0c25db2ade3c22a48ed7c998d6`）。
> 读法：先读本页（现状 / 文件地图 / 验收 / 坑 / 下一步）；逐条实现细节在
> `HANDOFF.md` §10.7–§10.24，频道与审批协议在 `ASSISTANT-P1.md`。

## 一、一句话现状

- `E:\verify` 现在跑的是 §10.24 的打包版：`resources/app.asar` md5
  `25220d0c25db2ade3c22a48ed7c998d6`（§10.23 时是 `58224e1c48cca81c129ddd85e9f3cf94`）；
  MCP = 摘要 + 服务 / 工具 / 高级 页签，其余设置分区 = foldCard 折叠 + 摘要（`HANDOFF.md` §10.20–§10.24）；
  Telegram 通道启用，MCP `us-xs-ui` 连接、44 个工具（其中 19 个带 `readOnlyHint`）。`data/` 是用户数据，全程保留。
- 本轮 11 组改动全部**已实现、单测覆盖、快速门禁 + e2e 通过、已部署打包版**
  （§10.7–§10.15 九组 + §10.17 webhook / 本地入站图片 + §10.18 飞书图片提示）；
  用户当前配置没有改动：`main.mcp.autoApproveReadOnly` 仍是默认 `false`，
  `approvalTimeoutSec` 仍是默认 `30`，要生效需在设置页里手动打开 / 调整。
- Telegram 侧的真机验证（发图、点审批按钮、发相册）是**用户在真实会话里点**，本轮没有主动
  往真实 Telegram 发测试消息（避免打扰）；这几条链路由单测 + e2e 覆盖。

## 二、本轮做完的（按特性）

| #   | 特性                              | 关键行为                                                                                                                                                                                                                         | 详细记录 |
| --- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| 1   | MCP 工具在桌宠对话里真正可用      | `toolsNative` 贯通、DSH `ToolSchema` 形状、解析 OpenAI / DSH / 独立模式三种工具调用块、只有 tool_calls 的轮不再抛「无文本」、工具清单动态包含已注册 MCP 工具。真实对话与流式对话都调到了 `mcp:us-xs-ui:list_clients`。           | §10.7    |
| 2   | IM「批准 / 拒绝」裸命令生效       | 不再要求必须带短码；多条待确认时才回提示要求带码；同会话串行队列不再把批准消息排到超时后面。                                                                                                                                     | §10.8    |
| 3   | 否定词、待确认拦截、Telegram 图片 | `不行 / 不要 / 不用 / 不批 / 算了 / 不 / 否 / nope` 等算拒绝；有待确认时普通消息先拦住并提示；Telegram 照片 / 图片文件走与 `/chat` 相同的图片链路。                                                                              | §10.9    |
| 4   | Telegram 审批 inline 按钮         | 卡片带「批准 / 拒绝」按钮，回调 `approve:<码>` / `deny:<码>`；按发送者 / 会话白名单校验；任何结算（按钮、文本、本机先答、超时、取消）都会清按钮。                                                                                | §10.10   |
| 5   | IM 里只读 MCP 工具免审开关        | 只有用户显式打开 `autoApproveReadOnly` 才生效；只认 MCP 声明 `readOnlyHint=true` 且没有 `destructiveHint=true`，且仅 `inputOrigin === 'channel'`、风险 ≤ L2。默认 false。                                                        | §10.11   |
| 6   | 审批裁决回传模型                  | `ToolResult.approval` 带 `approved/denied/timeout/cancelled`，`formatOutcomes` 追加人话（拒绝 = 不要自动重试；超时 = 没执行；取消；已批准）。只有真的弹过确认才带。                                                              | §10.12   |
| 7   | Telegram 工具进度合并             | 同一会话的「正在用工具：…」用编辑同一条消息；相同文本不重复调；回复 / 错误 / 普通通知到达后重新开一条。                                                                                                                          | §10.13   |
| 8   | 审批等待超时可配置                | `main.mcp.approvalTimeoutSec`（整数 5–300，默认 30），本机与 IM 卡片通用，下一条确认立即生效；卡片上的剩余秒数取卡片 `expiresAt`。                                                                                               | §10.14   |
| 9   | Telegram 相册 / 多图              | 同一 `media_group_id` 的图片按 `conversationId:groupId` 600ms 防抖合并；整批 `images` 交给桥接逐张落盘；停止时清定时器；单张图走原路径。                                                                                         | §10.15   |
| 10  | 通用 webhook 图片 + 本地入站图片  | 入站 JSON 可带 `images`（`{mediaType,data}` base64，与 `/chat` 的 `attachments` 同形，≤20 张 / 合计 200 MiB）；只有图片也收；带图不解析审批命令；桥接逐张 `saveImage` 后整批交给执行核；`/assistant/inbound` 同样接受 `images`。 | §10.17   |
| 11  | 飞书图片消息回提示                | 飞书 `image` 类型事件不再静默：回一条「暂不支持图片消息」；同一 `event_id` 重投不重复回（去重挪到消息类型判断之前）。真支持要应用凭证，未做。                                                                                    | §10.18   |

**未做 / 已知边界**：独立模式的 Anthropic 协议分支仍不发原生 tools，只走提示词标记协议
（清单里已含 MCP 工具，可兜底）；真实 DSH 宿主里的原生 `ToolSchema[]` 未回归；
飞书仍收不了图（只回一句「暂不支持图片」，真支持要应用凭证上传 / 下载）；通用 webhook 与
`/assistant/inbound` 的图片是**入站**能力，出站仍是纯文本；桌面 `/chat` 的图片链路之前已用
`assets/logo.png` 实测过（带文字 / 不带文字两种）。

## 三、30 秒看懂实现

1. **模型 → 工具**：`generateChat` 收 `toolsNative` 并原样透传给两次 `generateWith`；
   `nativeToolDef` 用 DSH 的 `{name, description, parameters}` 形状（取 MCP 的 `inputSchema`）；
   独立模式在 `ai-transport.ts` 转成 OpenAI 的 `tools`，Anthropic 分支暂不转。
   流式解析 `native-tool-calls.ts` 认三种块：OpenAI `choices[].delta.tool_calls`、
   独立模式独立块 `{type:'tool-call-delta', toolCalls:[…]}`、DSH `argumentsDelta` 与
   `block-end` tool-call；`stream.ts` 不再因「只有工具调用没正文」抛错。
2. **工具执行 → 审批**：`tool-calls.ts` 每轮从注册表取动态 `catalog`，调 `runToolCalls`；
   `tool-executor.ts` 判断 `readOnlyAutoApprove`（开关 + MCP + readOnlyHint + 非破坏 + ≤L2 + channel），
   否则走 `approval-gate.ts` 的 `request()`；等待超时每次从 `main.mcp.approvalTimeoutSec` 现读。
3. **IM → 桥接**：`channel.ts` 的 `InboundMessage` 支持 `image` 与 `images[]`；Telegram 通道负责
   收图 / 相册合并 / 审批命令 / 按钮 / 进度消息；通用 webhook 与 `/assistant/inbound` 的 base64
   `images` 由 `assistant/image-input.ts` 解析成 `InboundImage[]`（带图不解析审批命令）；
   `bridge.ts` 把图片逐张 `saveImage` 落盘，把 `PetImageRef[]` 交给 `chatWithPet`；
   待确认期间的非命令消息通道层直接回提示，不进队列。飞书 `image` 消息只回一句「暂不支持图片」。
4. **审批文案与回执**集中在 `channels/approval-commands.ts`：`parseApprovalCommand`、
   `resolveApprovalCommand`、`approvalPromptText`、`approvalTtlSecondsOf`、`approvalWaitingText`、
   `approvalReceiptText`。三条文本通道共用，别另写一套。
5. **配置 / 设置页**：`main.mcp.autoApproveReadOnly`、`main.mcp.approvalTimeoutSec` 在
   `config/validate.ts` 校验，`assets/config.jsonc` 给默认；设置页 `app/mcp.ts` 的「权限配置（P3）」
   卡片有开关与数字框，`drafts.ts` / `pets.ts` 负责读写。

## 四、文件地图

| 文件                                                         | 作用                                                                                      |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| `app/src/host/chat.ts`                                       | `ChatGenerateInput.toolsNative` 透传；无正文但有 tool_calls 时返回空文本 + 调用           |
| `app/src/host/agent/tool-schema.ts`                          | DSH 形状的工具定义；优先用 `info.inputSchema`                                             |
| `app/src/host/agent/native-tool-calls.ts`                    | 三种工具调用块解析（OpenAI / 独立模式 / DSH），`block-end` 覆盖分片                       |
| `app/src/host/agent/tool-calls.ts`                           | 动态 `catalog`、`runToolCalls`、`formatOutcomes` 的裁决文案                               |
| `app/src/host/agent/tool-executor.ts`                        | 只读免审判定、审批结果记录（`ToolResult.approval`）                                       |
| `app/src/host/agent/approval-gate.ts`                        | `timeoutMs` 支持函数，每次请求现算，`expiresAt` / 定时器                                  |
| `app/src/host/agent/tool-registry.ts`                        | `RegisteredTool.readOnlyHint`（只作提示，不改风险 / 并发）                                |
| `app/src/host/agent/mcp-client.ts`                           | 解析 `annotations.readOnlyHint` / `destructiveHint`                                       |
| `app/src/host/agent/mcp-runtime.ts`                          | 把 `readOnlyHint` 带进注册                                                                |
| `app/src/host/agent/mcp-manager.ts`                          | `/agent/mcp` 快照里只有 true 时带 `readOnlyHint`                                          |
| `app/src/standalone/ai-provider/stream.ts`                   | 只有 tool_calls 的轮不再抛「无文本」                                                      |
| `app/src/standalone/ai-transport.ts`                         | `openAiToolDefs()`：DSH `ToolSchema` → OpenAI tools                                       |
| `app/src/host/assistant/channel.ts`                          | `InboundImage`；`image?` / `images?`；`image-failed`                                      |
| `app/src/host/assistant/bridge.ts`                           | 多图逐张落盘、`chatWithPet(..., images)`、image-only 消息、待确认保护                     |
| `app/src/host/assistant/surface.ts`                          | 把 `saveImage` 传给桥接                                                                   |
| `app/src/host/index.ts`                                      | 用 `attachments` 服务实现 `saveImage`                                                     |
| `app/src/host/assistant/channels/telegram.ts`                | 图片 / 相册合并 / inline 按钮 / 进度合并 / 待确认拦截 / TTL 取卡片                        |
| `app/src/host/assistant/channels/feishu.ts`                  | 裸审批命令、多条提示、待确认拦截、卡片 TTL；`image` 消息回「暂不支持图片」提示            |
| `app/src/host/assistant/channels/webhook.ts`                 | 同上 + 入站 `images`（base64 多图）/ 只有图片也收 / 带图不走审批命令                      |
| `app/src/host/assistant/image-input.ts`                      | 入站 JSON `images` → `InboundImage[]`（复用 `image-attachment` 的白名单 / base64 / 上限） |
| `app/src/host/assistant/channels/approval-commands.ts`       | 审批命令解析、提示 / 等待 / 回执文案共用                                                  |
| `app/src/host/plugin/setup.ts`                               | 审批网关动态超时、把 `autoApproveReadOnly` 接到工具运行时                                 |
| `app/src/host/plugin/approval-watch.ts`                      | 本机审批气泡文案                                                                          |
| `app/src/host/routes/assistant.ts`                           | `image-failed` 映射为 unsupported；`/assistant/inbound` 接受 `images`（只有图片也收）     |
| `app/assets/config.jsonc`                                    | `main.mcp.autoApproveReadOnly: false`、`approvalTimeoutSec: 30`（带注释）                 |
| `app/src/host/config/validate.ts`                            | 上述两个字段的校验（5–300 整数）                                                          |
| `app/src/standalone/settings-page/app/mcp.ts`                | MCP 卡片：免审开关、超时数字框、只读标注                                                  |
| `app/src/standalone/settings-page/app/drafts.ts` / `pets.ts` | 草稿字段与提交体                                                                          |
| `app/scripts/dev/assistant-e2e.mjs`                          | 假飞书机器人 + 通用 webhook 图片 e2e（飞书回裸「批准 / 拒绝」）                           |
| `docs/audit/HANDOFF.md`                                      | 本轮逐条记录 §10.7–§10.18（含每次 asar md5）                                              |
| `docs/audit/ASSISTANT-P1.md`                                 | 频道与审批协议说明                                                                        |
| `docs/audit/SETTINGS-CLIENT-PROPOSAL.md`                     | 设置客户端 P0–P3 提案                                                                     |
| `.githooks/pre-push`                                         | 推送前跑全量门禁的 hook（本地已设 `core.hooksPath`）                                      |
| `app/src/host/assistant/channels/approval-commands.test.ts`  | 审批命令单测                                                                              |

> 其它改动文件（配置校验测试、tool-calls / tool-executor / tool-schema 测试、bridge /
> Telegram / 飞书 / webhook 测试、设置页 mcp / pets 测试、chat-native / chat-memory /
> ai-provider 测试等）见提交 `7826342` 的 `git show --stat`，不在此逐个列。

## 五、验收命令（从仓库根 `D:/deepseek/pet-xiaobai`，cygwin bash 里是 `/cygdrive/d/deepseek/pet-xiaobai`）

```bash
# 迭代门禁（约 40s：typecheck / lint / format / cycles / runtime / openapi / i18n / bundle + secret scan）
bash docs/audit/gate.sh quick

# 助理相关的定向单测（含路由与图片解析；本轮最近一次 130 项全过）
cd app
node --experimental-strip-types --import ./scripts/test-register.mjs --test \
  src/host/assistant/channels/telegram.test.ts \
  src/host/assistant/channels/approval-commands.test.ts \
  src/host/assistant/channels/feishu.test.ts \
  src/host/assistant/channels/webhook.test.ts \
  src/host/assistant/bridge.test.ts \
  src/host/routes/assistant.test.ts \
  src/host/routes/assistant-webhook.test.ts \
  src/host/image-attachment.test.ts

# 假飞书机器人 + 通用 webhook 图片端到端
node scripts/dev/assistant-e2e.mjs

# 设置页离屏截图（临时数据根，默认 30 秒）
node scripts/dev/settings-shot.mjs --tab mcp --seed-mcp --out <临时目录>
```

**打包 / 部署（保留 `E:\verify\data`）**：

```bash
cd app
pnpm run bundle
node scripts/build-desktop-core.mjs
pnpm run dist

# 先退出 E:\verify\pet-xiaobai.exe，再覆盖（不加 /MIR）
MSYS2_ARG_CONV_EXCL='*' robocopy dist-app\win-unpacked E:\verify /E

# 启动时确保 ELECTRON_RUN_AS_NODE 未设置（否则 Electron 直接退出）
env -u ELECTRON_RUN_AS_NODE E:/verify/pet-xiaobai.exe
```

部署后用 `E:\verify\data\standalone-runtime.json` 取端口与令牌（**读出来用，不要打印令牌**）；
探针带 `x-pet-xiaobai-token`。`/health` 等基础探针的鉴权行为见 `UI-THEME-HANDOFF.md` 第六节。

## 六、坑 / 注意点

- **`ELECTRON_RUN_AS_NODE` 继承**：DSH shell 里带这个变量，启动 Electron 会以 exit 9 / bad option 退出；
  用 `env -u ELECTRON_RUN_AS_NODE`（或 PowerShell `Remove-Item Env:ELECTRON_RUN_AS_NODE`）。
- **`E:\verify\data` 是用户数据**：robocopy 不加 `/MIR`，不删用户配置 / 记忆 / 通道文件；用户可能随时关应用，
  重启前先 `tasklist` 确认，再启动。
- **不要打印 token / API key**：Telegram bot token、模型 key 在用户数据里；日志和交接文档里都不要出现。
- **不要往真实 Telegram 发测试消息 / 相册 / 模拟按钮点击**（会打扰用户）；相册、按钮、图片下载由单测覆盖，
  真机由用户自己点。需要 e2e 时用 `scripts/dev/assistant-e2e.mjs` 的假飞书机器人。
- **同会话队列是串行的**：等审批时普通消息如果被送进桥接，会排在等待审批的那一轮后面，
  超时后才执行——所以三条通道都加了「待确认期间拦住非命令消息」的保护，别把它去掉。
  Telegram 的按钮回调走 `callback_query`，同样要过 `allowedPeer` 与会话内待确认匹配。
- **短码不一定是十六进制**：Telegram 按钮回调的正则已放宽为 `/^(approve|deny):([0-9a-zA-Z]{4,32})$/`
  （测试卡片的 code 形如 `req5555e`）；别再假设 8 位 hex。
- **Telegram 相册**：同一 `media_group_id` 的 caption 去重后按行拼；600ms 防抖；通道停止要清掉
  未触发的定时器。编辑进度消息时 Telegram 对相同文本会报 `message is not modified`，代码已直接跳过。
- **通用 webhook / 本地入站的 `images`**：`{ mediaType, data }` 数组（规范 base64），与 `/chat` 的
  `attachments` 同形；最多 20 张、合计 200 MiB；`images: []` 按没带图处理；`text` 可空但
  `text` 与 `images` 不能都空；**带图消息不解析审批命令**；base64 解码放在白名单校验之后。
- **飞书图片**：只回一句「暂不支持图片消息」、不进执行核；事件去重现在在消息类型判断之前，
  所以同一 `event_id` 的图片重投只提示一次（token / 白名单仍先去重之前判）。
- **工具形状两套**：DSH 宿主收 `{name, description, parameters}`，独立 OpenAI 兼容传输层要
  `{type:'function', function:{…}}`；`toolsNative` 必须真的进到 `generateWith` 的请求体，
  否则模型看不到工具。`block-end` 的完整参数要覆盖分片拼接，否则参数拼两遍。
- **Anthropic 独立分支**：目前不发原生 tools，只靠提示词里的标记协议兜底；别误以为已全量支持。
- **只读免审边界**：不要放宽成「MCP 自称只读就放行」；必须服务器声明 `readOnlyHint=true`、
  没有 `destructiveHint=true`、`inputOrigin === 'channel'`、风险 ≤ L2、开关显式为 true。
- **设置页外观 / classic 零覆盖**：动设置页壳层时保留 `<html data-appearance>` 首屏注入、
  四套外观规则、`localStorage` 禁用与 classic 零覆盖（`SETTINGS-CLIENT-PROPOSAL.md` §8 有 P0 验收）。
- **偶尔的全量门禁 flake**：全量单测在负载高时可能偶发 1 条失败，单独重跑确认；quick 门禁更稳。

## 七、下一步（按建议顺序）

> §10.7–§10.18 已于 2026-12-15 按用户「提交」提交并推送（`7826342`）；此后工作树干净。
> 后续提交继续等用户明确说「提交」，走 `.githooks/pre-push` 的全量门禁。

> **§10.19 设置客户端 P0 / §10.20 MCP 分区改版 / §10.21 全设置分区折叠都已完成**
> （见 `HANDOFF.md` §10.19–§10.21），下一步只剩收口提交与可选后续。

1. **收口提交**：等用户说「提交」后，走 `.githooks/pre-push` 的全量门禁（11 项），再 commit / push。
   提交时别漏掉 4 个新增文件（`app/src/standalone/settings-page/app/about.ts`、
   `about.test.ts`、`savebar.test.ts`、`docs/audit/MCP-SETTINGS-UX-PROPOSAL.md`）；
   `SETTINGS-CLIENT-PROPOSAL.md` 已在 `7826342` 入库。
2. **可选后续**：独立模式 Anthropic 原生 tools；真实 DSH 宿主回归；Telegram 按钮 / 相册 / 图片
   真机点一次；飞书图片真支持（应用凭证上传 / 下载）；设置提案的 P1（搜索 / 记住分区 / 数字步进）。
3. **发版**：不要主动做；只有用户明确要求发版时才走 `publish` / Release 流程（见 `HANDOFF.md` §十）。

## 八、用户约定 / 硬约束（接手必须遵守）

- **只有用户明确说「提交」才 commit / push**；上次于 2026-12-15 按用户「提交」推了 `7826342` 与
  `78f4dfb`；§10.19–§10.24 的 34 个已改 + 4 个新增目前未提交，等用户说「提交」后再收口。
- 迭代用 `bash docs/audit/gate.sh quick`；full 门禁由推送前 hook 跑；**不主动发版 / 建 tag / 建 Release**。
- 不改用户 `E:\verify\data`（`main-config.jsonc`、`assistant-channels.json`、`memory.json` 等）；
  测试消息用 `DELETE /pet-xiaobai/chat?pet=main&ts=...` 清掉。
- 用户当前配置没有被改：`autoApproveReadOnly` 默认 false、`approvalTimeoutSec` 默认 30；
  不要在交接时顺手写进用户配置。
- 设置页改动保持 classic 主题零覆盖、不引入 `localStorage`、不新开 CSS 管线。
- 文档里旧路由 `/dsh-pet-7340` 是历史事实，别改成 `/pet-xiaobai`（新前缀已生效，旧段保留为别名）。

## 九、相关文档

- `docs/audit/HANDOFF.md` §10.7–§10.18 —— 本轮逐条记录（根因 / 改法 / 验证 / 每次部署的 asar md5）
- `docs/audit/ASSISTANT-P1.md` —— 助理频道与审批协议
- `docs/audit/ASSISTANT-P0.md` —— 助理 P0
- `docs/audit/SETTINGS-CLIENT-PROPOSAL.md` —— 设置客户端提案（P0–P3）
- `docs/audit/UI-THEME-HANDOFF.md` —— 外观主题交接（已完成，含打包与 CDP 坑）
- `docs/audit/gate.sh` —— 门禁脚本
