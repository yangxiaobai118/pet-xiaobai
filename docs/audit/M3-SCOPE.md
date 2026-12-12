# M3 Agent Runtime 差距分析与落位（M3-SCOPE）

| 项 | 值 |
| --- | --- |
| 方案依据 | `独立AI桌面宠物Agent平台_实施方案_v1.3` 第六章（6.2–6.7）、8.3–8.5、10.1 的 M3 验收 |
| 代码基线 | `independent-main` @ M2 收口（`d7717d9`） |
| 结论 | 方案要的 Agent Runtime **在仓库里完全不存在**：现状是「一次性生成」，没有 run/tool/approval/audit。M3 是新写内核，不是改造 |
| 本文件作用 | 把方案条款逐条对到现状，给出 M3-1…M3-4 的落位与验收入口，避免一口气写完再对账 |

## 一、现状（实测，`src/` 下 157 个 host 文件）

| 方案能力 | 现状 | 证据 |
| --- | --- | --- |
| 会话（6.5） | **无本地会话模型**。DSH 的 `session/event` 只是被动订阅，用来推气泡与工作状态 | `host/plugin/session-watch.ts:181`、`host/work-status.ts` |
| 任务 / 工具循环（6.5） | **无**。生成是「拼 prompt → 一次 `llm.stream` → 收文本」的一次性路径 | `host/chat.ts`、`host/whisper.ts` |
| 取消（6.5） | 有超时（`AbortSignal.timeout`），**没有 runId 级取消**、没有状态机 | `chat.ts:210`、`whisper.ts:110` |
| 流式契约（6.2） | **无 ChatEvent**。宿主半侧用拼装器收文本块，前端只拿到最终一句 | `core/host-api/llm-messages.ts` |
| 工具契约（6.4） | **无 ToolExecutor**。只有「DSH 工具事件的展示层」——把已有事件折成一句气泡文案 | `host/tool-detail.ts` |
| 来源与信任（6.3） | **无 origin/trust 概念**。外部内容（表情包清单、记忆、图片）与用户输入同权 | — |
| 审批（6.4 ApprovalGate） | **无** | — |
| 密钥（规则 5） | **已达标**：桌面应用用 safeStorage 加密密钥文件 | M2 `a5f630c` |
| 审计（规则 6） | **无结构化审计**。只有自由文本日志（`logs.txt`），无法按「谁/做了什么/依据什么」回溯 | `host/log-file.ts` |
| 路径防护（规则 3） | **部分**：素材路径做了 `resolveAsset` 归一，但没有 workspace 白名单概念（因为还没有文件工具） | `host/http.ts`、`host/plugin/setup.ts` |
| IPC（6.7） | 拓扑不同：本产品是 **HTTP 路由 + Electron helper 的 `pet:*` IPC**，不是方案假设的 renderer↔main 全套 | `host/plugin/http-route.ts`、`runtime/electron-helper/preload.js` |

计数口径：6.2 的 7 类事件 **0/7**；6.3 的来源 6 档 / 信任 **0/2**；6.4 的 5 个契约 **0/5**；
6.5 的 4 个方法 **0/4**；6.6 的 6 项预算只有「超时」1 项；8.5 的六条硬规则只有规则 5 达标。

## 二、M3 分阶段落位

### M3-1 契约层 + 单轮 run（**已完成**）

新目录 `src/host/agent/`，只放内核，不碰 UI 与 HTTP：

| 文件 | 内容 | 验收 |
| --- | --- | --- |
| `contracts.ts` **已落地** | `ChatEvent`（7 类）/ `AgentErrorCode`（9 个）/ `Origin`·`Trust`·`trustOf` / `ToolRef` 规则与 `toolOriginOf` / `RiskLevel`·`approvalPolicyFor`·`mayRunWithoutApproval` / 6.6 预算表与 `retryDelayMs` / `truncateToolResult` / `ModelFailureCode → AgentErrorCode` 映射 | 18 条单测：来源信任、包裹、引用合法性、权限分级、预算表、退避抖动、截断、错误码映射 |
| `run-store.ts` **已落地** | runId → `{ status, sessionId, model, startedAt/endedAt, usage, finishReason, errorCode, abortReason }`；`start/get/list/cancel/timeout/clear`；每轮自带 `AbortSignal`；终态不可改；账本上限 200 | 取消幂等且 signal 立刻 abort；终态写入被忽略；超时与取消原因分开 |
| `run.ts` **已落地** | 把一次性生成包成 6.2 事件流：`start → text-delta* → usage → done/error`；单轮预算到点由 `timeout` 中止；`onAudit` 终止回调给出「谁/结果/耗时/用量」 | 取消与超时都在 1s 内收尾；超时发 `error{TIMEOUT}`、用户取消发 `done{aborted}`；取消发生在首次取块前也不会进生产者（防挂死） |

M3-1 不做工具、不做审批——但契约先冻结（方案 6.1 第 5 条：语义在 M3 前冻结）。

### M3-2 工具与审批（**已完成**）

- `tool-registry.ts` **已落地**：ref 命名与合法性、**重名直接拒绝加载**（不覆盖）、
  `riskLevel` 由宿主裁定（`RISK_FLOOR`：MCP / 插件至少 L2，可整体覆盖策略）、注册项被冻结。
- `tool-executor.ts` **已落地**：单次超时 60s（MCP 首启 20s）、结果截断 8KB / 200 行并标记、
  只读 4 路并发 / 写串行、**永不重试**、取消传播（含「排队等车道时被取消」）、
  L2/L3 + 不可信来源强制审批（无人可确认 = 拒绝，fail closed）。
- `approval-gate.ts` **已落地**：待确认队列 + 一次性回执（回应与超时竞争只生效一次）、
  30s 超时、参数摘要**脱敏**（敏感键值 → `***`，两层以上结构降级，200 字上限）。
- 未做（按计划留给后面）：HTTP 侧 `POST /approval` / `GET /approval/:id` 与审批 UI → M3-4；
  审计落盘 → M3-3。

### M3-3 注入防护与审计（**已完成**）

六条硬规则各有一条脚本化用例（`src/host/agent/injection.test.ts`，12 条）：规则 1 的包裹、
规则 2 的审批闸门、规则 3 的文件闸门、规则 4 的 Shell 闸门、规则 5 的脱敏口径、规则 6 的审计。

- **规则 1**：`wrapUntrusted` 对粘贴/附件/工具/记忆/插件一律加边界说明与来源标注，`user-typed` 原样。
- **规则 2**：执行器对 L2/L3 + 非 trusted 来源强制过 `ApprovalGate`；**无人可确认即拒绝**（fail closed）。
- **规则 3**：`fs-guard.ts` 拒绝绝对路径 / 盘符 / UNC / 任何形式的 `..`，包含判断在 `realpath` **之后**
  （符号链接逃逸因此无处可逃），读取超上限按字节截断。
- **规则 4**：`shell-guard.ts` **默认关闭**；开启后只认白名单里的裸命令名（带路径即拒）、固定 cwd、
  60s 超时、8KB 输出上限；`spawn(..., shell: false)` 让 `;`、`|`、`$()` 只是普通参数。
- **规则 5**：审批摘要与审计条目都过 `summarizeArgs`（key/token/secret/password/authorization/cookie → `***`）；
  密钥文件仍是 M2 的信封形态（`needs-cipher` 时明确失败）。
- **规则 6**：`audit.ts` 落 JSONL（按天分文件、8MB 滚动、90 天清理），执行器每次调用写一条
  「会话 / run / 工具 / 参数摘要 / 来源 / 审批结果 / 结果 / 耗时」；写失败只回调告警，绝不搞挂业务。

**尚未接线（M3-4）**：`origin` 目前贯通在「工具执行层」，还没有从聊天面板入口一路带到模型上下文
（那要把 chat 的输入采集与记忆召回接上 origin 标注）；审批的 HTTP 端点与卡片同样留给 M3-4。

### M3-4 IPC / UI 接入（**已完成**；下半段是本轮回填的状态）

- **已完成（HTTP 面）**：`routes/agent.ts` 暴露 6.5 的 `getRunStatus` / `cancelRun` 与 6.4 的审批队列：
  `GET /agent/runs`、`GET|POST /agent/run/:id[/cancel]`、`GET /agent/approvals`、`POST /agent/approvals/:id`；
  openapi 与 API.md 同步（新增 `unknown-run` 失败原因）。
- **已完成（让端点不空转）**：一次对话生成现在就是一轮真 run——`chat-memory` 为每次生成开 run、
  `generateChat` 接受调用方 `AbortSignal`（与超时预算合成），所以 `POST /agent/run/:id/cancel`
  能真的把模型请求停掉。**端到端实测**：发起对话 → 1.5s 后取消 → `cancelled:true`、run 状态
  `aborted`（`abortReason: user`）、对话应答 `code: aborted`（不是 timeout）。
- **已完成（M4 补齐，本轮回填）**——原先记在这里的三条「未完成」其实都已落地，只是没回来改文档：
  - **`/chat` 的事件流**：`routes/chat-stream.ts` + `ChatStreamHooks`，帧为 `start → text-delta* →
    tool-call / tool-result* → usage → done|error`；生成侧接受调用方 `AbortSignal`（取消能停掉模型请求）。
  - **面板接流与审批卡片 UI**：`client/chat/` 走 `/chat/stream`；审批卡片由 `shared/chat/approvals.ts`
    轮询 `GET /agent/approvals` 渲染、`POST /agent/approvals/:id` 回应（`client/chat/view-node.ts` 的批准/拒绝按钮）。
  - **`origin` 贯通到模型上下文**：`routes/chat.ts`、`routes/chat-stream.ts` 解析 → `chatWithPet` →
    `chat.ts` 的 `wrapUntrusted`（硬规则 1 全线）；工具层用同一个来源判要不要审批（8.5 硬规则 2）。
  - **产生审批的调用方**：`chat-memory.runWithTools` 把网关交给执行器，L2/L3 + 不可信输入时真的会挂卡片。
- **等待审批的可见性（6.5，本轮补）**：`plugin/approval-watch.ts` 把网关包一层——等确认期间 run 进
  `waiting-approval`（`GET /agent/runs` 读得到），同时桌宠弹一条「需要你确认：<工具> <参数摘要>」的气泡
  （`duration` 与 30 秒审批超时对齐、不抢动画）；裁决（批准 / 拒绝 / 超时 / 取消）之后回到 `running`，
  这一轮的回复接手同一个气泡。端到端自测断言：等确认时 `statuses=["waiting-approval"]`、批准后 `["done"]`。

## 三、M3 验收映射（10.1）

| 验收项 | 落点 | 何时可演示 |
| --- | --- | --- |
| 取消 1s 内生效且无残留 | `run-store` 的 `cancel` + 生成循环的 signal 检查 | **M3-1 已演示**（单测：取消后事件流 <1s 收到 `done{aborted}`；账本无残留 run） |
| 超时 / 重试按 6.6 | `contracts.ts` 常量 + M3-2 执行器 | **M3-2 已演示**（单测：20ms 预算掐掉 5s 实现；写操作串行、只读 ≤4 路；工具永不重试） |
| 注入用例逐条可演示 | `src/host/agent/injection.test.ts` | **M3-3 已演示**（六条硬规则各一条，共 12 条用例） |
| 单轮 run 的 token 与耗时可从审计回溯 | `run-store` 的 usage + `onAudit` 回调 | **M3-1 已具备**（内存 + 回调；M3-3 换 JSONL 落盘时签名不变） |

## 四、与方案拓扑的差异（必须提前定案）

方案 6.7 假设「Renderer 无系统能力 + IPC 全套 Zod 校验」。本产品的实际拓扑是：

1. **浏览器侧**（DSH 或独立模式的设置页/聊天面板）只能走 HTTP；本机服务已有能力令牌 + 来源校验（`standalone/request-security.ts`）。
2. **桌面 Helper** 的 `pet:*` IPC 是「渲染端 → Electron 主进程」，已经只暴露具名方法（`preload.js` 的 `contextBridge`），与方案「不暴露 ipcRenderer」一致。
3. 因此 6.7 的**语义**（校验 + 权限 + 审计）要按这两条通道各落一次，而不是照抄 channel 名单。

## 五、这一轮不做的事（避免范围失控）

- 不引入数据库（方案 8.3 的 SQLite 属于 M3 之后的重构；M3-1/2 的审计先落 JSONL 文件，M6 再迁库）。
- 不改桌宠渲染与动画链路（M1 已定稿）。
- 不实现 MCP / 插件安装（M4/M5 的范围）。
