# 助理 P0（回环通道 + 会话映射 + 审批转发）

> 落位：`dsh-pet/src/host/assistant/`、`dsh-pet/src/host/routes/assistant.ts`。
> 对应 `HANDOFF.md` 7.4 第 1 项；四层结构的**决策与不变量**记在这份文件里，代码里只留摘要。

## 一、四层结构

| 层 | 文件 | 回答的问题 | 不做什么 |
| --- | --- | --- | --- |
| 通道适配器 | `channel.ts`（契约）、`loopback.ts`（P0 实现） | 入站怎么进来、出站怎么发、审批卡片怎么问 | 不碰网络、不读配置、不判信任 |
| 会话映射 | `sessions.ts` | 哪条外部会话 = 哪个内部会话、由哪只宠物回答 | 不存正文、不排队 |
| 执行核复用 | `bridge.ts` → `chatWithPet` | 一轮对话到底怎么跑 | 不新写生成/工具/审批/审计 |
| 审批转发 | `approvals.ts` | 待确认的卡片怎么送到人手上、裁决怎么回写 | 不裁决、不超时、不重试 |

装配在 `surface.ts`（一次造齐并挂入站），HTTP 面在 `routes/assistant.ts`。

## 二、不变量（改代码前先读）

1. **远程来话的来源固定是 `channel`**，属不可信档（`trustOf('channel') === 'untrusted'`）。
   L2/L3 工具因此一定走人工确认；不会因为「是主人发的」放行。新增来源档要同步
   `contracts.ts` 的 `ORIGINS`、openapi 的枚举与 `contracts.test.ts`。
2. **审批的认领键是 `runId`**（执行器写进 `ApprovalGate.request` 的那个字段），不是时间窗口、
   不是会话 id：本机对话与助理对话可能同时在等确认，按时间猜会把卡片发给错的人。
3. **转发是增量的，不是搬家**：网关仍是唯一裁决处（一次性回执、30 秒超时、取消传播都在它那里）。
   本机界面（`GET/POST /agent/approvals`）与通道（`POST /assistant/approvals/{id}`）并存，先到者生效；
   另一侧收到 `onSettle` 后把卡片改成终态。
4. **工具返回不进 IM**：出站只有正文回复、过程提示（工具**名字**）、错误与审批卡片。
   工具参数与结果可能是用户内容（文件正文），IM 不是它们的出口。
5. **同一条会话串行**：并排跑两轮会让两轮读到同一段历史各自写回，回复互相打架。
   队列上限 3（`DEFAULT_MAX_QUEUE`），满了明确回 `busy`，不悄悄丢弃。
6. **会话身份稳定**：`sessionId = assistant:<通道>:<会话>`（不安全字符替换 + 内容指纹后缀），
   落盘在 `<数据根>/assistant-sessions.json`，重启不变；宠物在建会话时定下，之后不随「活跃宠物」变化。
7. **出站游标不倒退**：`next` 是发过的最大序号（不是队列里最后一条），队列挤掉旧消息后读者不会重读；
   审批卡片另给一份当前状态，否则读者会永远停在「等待中」。

## 三、P0 的边界

- 只有回环通道：入站从本机 HTTP 进、出站留在队列里被读走。**不需要任何 IM 凭证**。
- 不做白名单/鉴权：谁能调 `/assistant/inbound` 就能让桌宠干活——独立模式下这三个读端点与
  `/chat`、`/whisper` 同档要能力令牌；DSH 模式下与其它路由同一层（只监听 127.0.0.1）。
- 不做流式：IM 侧不做逐字流，正文以执行核的最终结果为准（P1 用卡片更新再说）。
- 不做群聊路由：群里的第二个人只更新发送者，不分人隔离上下文（P1 再定）。

## 四、已知遗留

1. **run 账本的 `sessionId` 仍是模型名**（`chat-memory` 的历史行为），不是助理会话 id。
   助理身份在 bridge 侧另存（`sessions.lastRunId`）；审批认领只看 `runId`，不受影响。
2. **P1 适配器要做的**：在 `channel.ts` 契约里实现 `start`（长连接/webhook）、`awaitApproval`
   （交互卡片）、`settleApproval`（更新卡片终态），然后注册进 `surface.ts`——上层一行不改。
3. **审批白名单**（`HANDOFF` 7.4 第 3 项）与助理无关，但可以共用同一套 `subscribe` 接缝。

## 五、自测

```bash
cd dsh-pet
pnpm run bundle
node scripts/dev/assistant-e2e.mjs
```

脚本会起一个本机假模型（OpenAI 兼容，按脚本回工具标记）+ 独立模式（临时 `APPDATA` / `DSH_HOME`，
宠物 `display: web` 不弹窗），然后断言 21 项：入站 → 会话映射 → 审批卡片（L2 写操作）→
批准后文件真的落盘、回帖回到同一条会话 → 拒绝那条不落盘 → run 账本与审计（`inputOrigin: channel`、
`approval: approved`）。全程不读也不写用户真实数据。
