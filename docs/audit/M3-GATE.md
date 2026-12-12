# M3 验收（M3-GATE）

| 项 | 值 |
| --- | --- |
| 量测对象 | `yangxiaobai118/pet-xiaobai` @ `independent-main`（M3 四个阶段提交：`1fc25e6` / `33d7d13` / `dbd652b` / `9d05efc` / `a60f63c`） |
| 量测日期 | 2026-12-12 |
| 量测机器 | Windows 10.0.26200 / 16 逻辑核 / 面板 2560×1440（主屏缩放 118%） |
| 依据 | v1.3 10.1 的 M3 验收四条 + 8.5 的六条硬规则 + 6.6 的预算条款 |
| 口径 | 全部可离线复现：单测用 `node --test`，端到端用独立模式 + 本地假模型服务（不联网、不花钱） |

## 一、结论速览

| 验收项（10.1） | 门槛 | 实测 | 判定 |
| --- | --- | --- | --- |
| 取消 1s 内生效且无残留 | < 1 s | 单测：取消后事件流立即收到 `done{aborted}`；**端到端：对话生成中取消 → `cancelled:true`、run 状态 `aborted`、应答 `code:"aborted"`，总耗时 1604 ms（含 1.5 s 等待），取消当拍即停** | **通过** |
| 超时 / 重试按 6.6 | 60s / 20s / 10min / 8KB / 200 行 / 4 路 / 3 次退避 | 单测：20 ms 预算掐掉 5 s 实现；只读并发峰值 ≤ 4、写操作峰值为 1；工具**永不重试**（重试口径只对 429/5xx，见错误码映射） | **通过** |
| 注入用例逐条可演示 | 六条硬规则各一条 | `injection.test.ts` 12 条用例，逐条对应第 8.5 节规则 1–6 | **通过** |
| 单轮 run 的 token 与耗时可从审计回溯 | 可回溯 | run 账本记录 `startedAt/endedAt/usage{known}` + `onAudit` 回调；工具调用写 JSONL 审计（会话/run/工具/参数摘要/来源/审批/结果/耗时） | **通过**（token 依赖上游是否上报，未上报时 `known:false`，不伪造） |

六条硬规则（8.5）：

| 规则 | 实现 | 用例 |
| --- | --- | --- |
| 1 untrusted 包裹 | `contracts.ts` 的 `wrapUntrusted` + `trustOf` | `injection.test.ts` 规则 1（2 条） |
| 2 L2/L3 需 trusted 或审批 | `mayRunWithoutApproval` + `tool-executor` 的 fail-closed 审批 | 规则 2（3 条） |
| 3 文件白名单 + realpath | `fs-guard.ts` | 规则 3 + `fs-guard.test.ts`（8 条） |
| 4 Shell 默认关闭 | `shell-guard.ts`（白名单裸命令、固定 cwd、不经 shell） | 规则 4 + `shell-guard.test.ts`（10 条） |
| 5 密钥仅主进程 + 脱敏 | `approval-gate.summarizeArgs` + M2 的 safeStorage 信封 | 规则 5（2 条） |
| 6 审计留痕 | `audit.ts`（JSONL / 按天 / 8MB 滚动 / 90 天） | 规则 6（2 条）+ `audit.test.ts`（5 条） |

## 二、取消链路（端到端）

独立模式 + 本地假模型服务（首字延迟 9 s），一次真实对话生成：

```
POST /pet-xiaobai/chat?pet=run-probe&surface=web   {"text":"第三次"}
  → GET /pet-xiaobai/agent/runs        {"runId":"e0f02959-…","status":"running"}
  → POST /pet-xiaobai/agent/run/<id>/cancel   {"ok":true,"cancelled":true}
  → 对话应答        {"ok":false,"reason":"generate-error","message":"Standalone AI request cancelled or timed out.","code":"aborted"}
  → GET /pet-xiaobai/agent/run/<id>
      {"status":"aborted","abortReason":"user","startedAt":…,"endedAt":+1604ms}
```

要点：
- **取消真的停掉了模型请求**（`generateChat` 收调用方 `AbortSignal`，与本轮超时预算合成）；
- **取消不算超时**：两条中止路径分开判——自己的预算到点 = `timeout`，调用方取消 = `aborted`
  （即便上游把中止包成「cancelled or timed out」的固定文案）。

## 三、预算与并发（6.6）

| 条款 | 实测方式 | 结果 |
| --- | --- | --- |
| 单次工具超时 60s / MCP 首启 20s | `tool-executor.test.ts`：20 ms 预算 + 5 s 实现 | 20 ms 内返回 `TOOL_FAILED`，调用方不挂住 |
| 结果截断 8KB / 200 行 | 300 行文本 → 截到 200 行；5000 汉字 → ≤ 8KB 且不切半个字符 | 通过 |
| 只读 4 路 / 写串行 | 6 路并读、4 路并写（各 20 ms 持锁） | 读峰值 ≤ 4（实测 4）、写峰值 = 1 |
| 失败重试 429/5xx、4xx 不重试 | `contracts.test.ts` 的 `isRetryableCode` + `retryDelayMs`；**已接线**（`generateChat` 每个候选先重试，`chat-retry.test.ts` 7 条 + 端到端 429×2 → 成功） | 只有 `RATE_LIMIT`/`PROVIDER_ERROR` 可重试；退避 1s/2s/4s ±20% 抖动 |
| 单轮 10 分钟 | `run.test.ts`：预算调 20 ms | 发 `error{TIMEOUT}` 且账本 `abortReason:"timeout"` |

## 四、未接线 / 未测（**不计入通过**）

| 项 | 现状 | 归属 |
| --- | --- | --- |
| `/chat` 的 ChatEvent 事件流 | ~~生成侧只回整段文本~~ → **已补**（M4 第二片）：`POST /chat/stream` 以 SSE 发 `start → text-delta* → done｜error`，取消即 `error{ABORTED}`、模型请求真的停（`sendStream` + `deps.onDelta` + `chatStreamResult`） | 已完成 |
| 聊天面板接流、审批卡片 UI | **两项都已做**：审批卡片（M4 第四片）+ 面板接流（M4 第五片：纯文本走 `/chat/stream`，逐字显示与工具状态；带图仍走整段 `POST /chat`），均用面板同一份实现打过真实宿主 | 已完成（视觉未验） |
| 审批队列在真机上为空 | ~~端点已就绪，但产生审批的调用方尚未接入~~ → **已补**（M4 第三片）：模型用 `[工具:…]` 标记请求工具，L2 + 不可信输入时真的挂起审批；批准/拒绝两条路径与审计落盘均已端到端实测 | 已完成 |
| `origin` 从聊天入口贯通到模型上下文 | ~~目前只贯通在工具执行层~~ → **已补**（M4 首片）：`POST /chat` 收 `origin` 并一路传到 `generateChat`，非信任来源经 `wrapUntrusted` 包成数据块（`src/host/chat-origin.test.ts` 6 条 + `src/host/routes/chat-origin.test.ts` 4 条 + `chat-memory.test.ts` 贯通 1 条） | 已完成 |
| 审计落盘接线 | ~~执行器已接、宿主未创建 sink~~ → **已补**：`setup.ts` 用 `createFileAuditSink` 建 sink，工具执行落 `<数据根>/audit-<日期>.jsonl` | 已完成 |

## 五、复现方式

```bash
cd dsh-pet
# 1) 全量门禁（含单测）
bash ../docs/audit/gate.sh

# 2) 只跑 M3 的用例（契约 + run + 工具 + 审批 + 注入 + HTTP 面）
node --experimental-strip-types --import ./scripts/test-register.mjs \
  --test "src/host/agent/*.test.ts" "src/host/routes/agent.test.ts"

# 3) 取消链路（需要两个终端）
node /path/to/fake-llm.mjs                       # 本地假模型（首字延迟可控）
cd dsh-pet && node lib/standalone.js --local --port 3092
# 另一终端：按第二节的命令依次执行 /chat → /agent/runs → /agent/run/:id/cancel
```

## 六、本轮的判定

M3 的**内核与安全验收已完成**：取消 1s 内生效（含端到端实测）、6.6 预算与并发逐项可验、
六条硬规则逐条可演示、run 的耗时与用量可回溯。**M3-4 的「接线」只完成了一半**——
HTTP 面（run 状态/取消 + 审批队列）已就绪，但事件流、UI 与 origin 入口贯通属 M4。

因此：**M3 判定为「内核通过、接线未完成」**，不宣称整个 M3 里程碑完成。

> 后续（M4 首片）：`origin` 入口贯通已补齐（见第四节表格），硬规则 1 现在是**端到端**可验的——
> 从 `POST /chat` 的请求体到模型上下文的真实文本。其余四项（事件流 / UI / 审批调用方 / 审计落盘）
> 仍未接线，判定不变。
