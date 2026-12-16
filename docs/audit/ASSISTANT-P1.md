# 助理 P1（真 IM 通道：飞书 + 通用 webhook）

> 落位：`app/src/host/assistant/channels/`（`feishu.ts` / `webhook.ts` / `approval-commands.ts` /
> `plan.ts`）、`app/src/host/assistant/{channel,surface}.ts`、`app/src/host/routes/assistant.ts`。
> 对应 `HANDOFF.md` 7.2 第 1 项与 7.4 第 2 项；P0 的四层结构（见 `ASSISTANT-P0.md`）一行没改。

## 一、这次加了什么

| 层       | 新增                             | 回答的问题                                                                             |
| -------- | -------------------------------- | -------------------------------------------------------------------------------------- |
| 通道实现 | `feishu.ts`                      | 飞书事件订阅怎么收、自定义机器人怎么发、事件怎么验                                     |
| 通道实现 | `webhook.ts`                     | 「没被点名支持」的 IM / 自建中转怎么接（同一份 JSON 协议）                             |
| 审批呈现 | `approval-commands.ts`           | 交互卡片拿不到时，审批怎么用文本完成（默认回「批准 / 拒绝」，多条才带短码）            |
| 装配     | `plan.ts`                        | 环境变量 + 通道密钥文件（环境变量优先）→ 这次起哪些通道；缺什么                        |
| 契约扩展 | `channel.ts`                     | `WebhookChannel` + `WebhookOutcome`（IM 推给我们，不是我们去拉）                       |
| 装配     | `surface.ts`                     | 注册额外通道、`webhook()` 入口、`pending()` 清单                                       |
| HTTP     | `routes/assistant.ts`            | `POST /assistant/webhook/{channelId}`；`GET /assistant/channels` 带 `status`/`pending` |
| 安全边界 | `standalone/request-security.ts` | 只对 webhook 入站放行（见不变量 2）                                                    |

## 二、不变量（改代码前先读）

1. **凭证来自「环境变量 + `<数据根>/assistant-channels.json`」，环境变量优先；密钥永不回显。**
   P1 最初只认环境变量（不落盘）；7.4.2 B 加了面板表单之后，密钥可以落在受控文件里
   （`host/private-file`：0600 / 仅当前 SID、先收紧权限再原子替换，与 AI 密钥文件同一套实现），
   同名字段环境变量非空仍覆盖文件值（面板把被覆盖的字段标成只读）。`GET /assistant/channels` 只回
   **不含密钥**的字段（`has*` 布尔值、白名单、出站地址、最近事件时刻、最近错误）。
   两条来源都缺时按原有口径处置：不注册，只在 `pending` 里说明缺什么。
2. **`/assistant/webhook/*` 的凭证在通道手里，进程令牌对它豁免——只对它。**
   IM 不可能带着我们的能力令牌来敲门。`request-security` 的放行条件写死成
   `POST` + `assistant/webhook/<id>`（`CHANNEL_WEBHOOK_PATH`），同一路径的其它方法与其它入站路径
   （`/assistant/inbound`）照旧要令牌；Host 校验也只对这条放行（隧道会保留公开 Host）。
3. **默认拒绝。** 白名单为空且没有显式 `ALLOW_ALL` 时，通道**不注册**，只在 `pending` 里说明缺什么。
   这是能让桌宠动文件、调模型的远程入口——宁可开箱不说话，也不要开箱谁都能指挥。
   空白名单 ≠ 全放，这条与「配置了但没人能说话」是同一件事，面板会如实写出来。
4. **先鉴权再解析。** 飞书：解密（配了 Encrypt Key 才解）→ 验 Verification Token（常量时间）→
   判 `sender_type`（机器人自己发的不收，防止自激）→ 白名单 → 只处理文本 → 去重（`event_id`）。
   去重放在鉴权**之后**：被拒的事件不该占用 `event_id`，否则同一 id 的合法事件会被吞掉。
5. **审批是文本，不是交互卡片。** 自定义机器人只能发文本；交互卡片要 `app_id`/`app_secret`
   调消息 API 再订卡片回调，属 P2。**默认直接回「批准」/「拒绝」**即可（通道在把消息交给模型之前
   先认命令）；只有**当前会话同时有多条待确认**时才需要短码（渠道回一条列短码的提示，用户再回
   「批准 <码>」/「拒绝 <码>」）。短码 = 请求 id 的前 8 位十六进制，只在**当前待确认**里配对；
   卡片默认不展示短码，参数为空时写「参数：无」。通道自己解开等待、转发层照旧回写网关。
   网关先出结果（本机界面抢先答 / 超时 / 取消）时，通道把等待解成 `aborted` 并回一句「已由本机界面处理」。
   **有待确认时普通消息不再排队**：通道先回一句「先回复批准/拒绝，这条等确认完再发」，
   避免它排在等待审批的那一轮后面、超时后又被模型当成新指令而重新调用工具。
   Telegram 通道另外在卡片上带 Bot API inline keyboard 的「批准 / 拒绝」按钮（见 HANDOFF §10.10）；
   飞书 / 通用 webhook 仍按上面的文本命令协议。
6. **卡片发不出去就立刻收尾。** 出站失败时 `awaitApproval` 回 `aborted`，不让这一轮干等 30 秒。
7. **入站与 `/assistant/inbound` 走同一个入口。** `surface.webhook()` 解析出消息后调 `inject`——
   会话映射、排队、串行、审批转发都在上层，不为 IM 另写一套。
8. **自定义机器人绑定一个群。** `conversationId` 只用于会话映射（出站回不到任意群）；想按群隔离就配
   `DSH_PET_FEISHU_ALLOWED_CHATS`，把别的群挡在外面。

## 三、边界（没做的）

- **交互卡片 / 卡片回调**（要应用凭证 + `card.action.trigger` 订阅）：P2。
- **流式回复**：IM 侧仍是「一轮一句」；正文以执行核的最终结果为准。
- **真租户联调**：本机没有飞书租户与公网入口，验证靠「按飞书报文口径写的假服务」（见第五节）。
  真实环境要验的是四件事：订阅地址校验能过、事件能收、机器人能发、隧道把请求转进来。
- **群聊按人隔离上下文**：与 P0 一致，群里的第二个人只更新发送者；历史仍是**按宠物**存的，
  所以助理的多条会话会看到彼此的历史（执行核的历史键是宠物，不是会话）。要按会话隔离得动
  `chat-memory`，属独立改动。

## 四、怎么配（用户视角）

```bash
# 飞书：事件订阅的 Verification Token + 自定义机器人 webhook（必填）
export DSH_PET_FEISHU_VERIFICATION_TOKEN=xxxx
export DSH_PET_FEISHU_BOT_WEBHOOK=https://open.feishu.cn/open-apis/bot/v2/hook/xxxx
# 白名单（必填其一）：open_id 列表，或用 ALLOW_ALL=1 显式放开（危险）
export DSH_PET_FEISHU_ALLOWED_SENDERS=ou_xxxxxxxx
# 可选：事件加密、机器人签名、只允许某些群
export DSH_PET_FEISHU_ENCRYPT_KEY=xxxx
export DSH_PET_FEISHU_SIGN_SECRET=xxxx
export DSH_PET_FEISHU_ALLOWED_CHATS=oc_xxxxxxxx
# 可选：收用户发来的图片（两项都填才生效；设置页「助理 → 飞书」可填）
export DSH_PET_FEISHU_APP_ID=cli_xxxx
export DSH_PET_FEISHU_APP_SECRET=xxxx
```

收图需要应用开启机器人能力，并具备 `im:message` / `im:message:readonly` /
`im:message.history:readonly` 任一权限，且机器人与消息在同一会话。配齐后机器人会用 tenant token 调
`GET https://open.feishu.cn/open-apis/im/v1/messages/:message_id/resources/:file_key?type=image`
下载用户发来的图片，交桥接层逐张落盘；没配或只配一半时，图片消息仍只回「暂不支持图片消息」提示。
`DSH_PET_FEISHU_API_BASE` 只用于自测（指向假飞书开放平台），生产不要设。

飞书后台把**请求地址**填成 `http://<你的公网地址>/pet-xiaobai/assistant/webhook/feishu`
（本机回环服务需要隧道；隧道要保留 Host，或者直接转发到 `127.0.0.1:<端口>`）。
面板「助理 → 通道」里能看到这条地址原文与最近一次事件时刻/错误。

通用 webhook（自建中转、企业微信/钉钉/Telegram 自己接一层）：

```bash
export DSH_PET_WEBHOOK_INBOUND_SECRET=shared-secret
export DSH_PET_WEBHOOK_OUTBOUND_URL=https://relay.example.com/pet
export DSH_PET_WEBHOOK_ALLOWED_SENDERS=alice
```

入站 `POST /pet-xiaobai/assistant/webhook/webhook`，头 `Authorization: Bearer <secret>`，
体 `{ "conversationId": "...", "senderId": "alice", "text": "..." }`；出站同一个形状 POST 到
`OUTBOUND_URL`。

带图（与 Telegram 对齐）：入站 JSON 可加 `images`（与 `/chat` 的 `attachments` 同形）
`[{ "mediaType": "image/png", "data": "<规范 base64>" }]`，最多 20 张、合计 200 MiB；
`text` 可省略 / 空串（只有图片也是一条消息）。图片在**白名单校验之后**才做 base64 解码，
带图消息不解析审批命令（caption 里写「批准」不会解开待确认），有待确认时与其他消息一样先被拦住。
落盘仍走桥接的 `saveImage` → `chatWithPet(..., images)`，与 Telegram 多图同一条链路。

## 五、自测

```bash
cd app
pnpm run bundle
node scripts/dev/assistant-e2e.mjs        # 回环 + 飞书文本/图片 + 通用 webhook 图片，含批准/拒绝
```

脚本起一个**本机假飞书机器人**（收出站文本）、**假飞书开放平台**（换 tenant token + 下载消息资源）
与**假模型**，用临时数据根与随机端口，断言：

- 通道清单里有 `feishu`（`webhook: true`、`approvals: true`）；
- 订阅地址校验原样回 `challenge`（**不带**进程令牌）；
- Verification Token 不对 → 403；不在白名单的发送者 → 403，且没有触发任何出站；
- 事件进来 → 机器人收到审批文本 → 回「批准」/「批准 <码>」→ 文件真的落盘、最终答复回到会话；
- 回「拒绝 <码>」→ 文件没落盘、模型看到的是「没写成」；
- 飞书图片：`App ID` / `App Secret` 换 tenant token → 按 `message_id + image_key` 调
  `messages/:id/resources/:key?type=image` 下载 → 图片 data URL 进模型请求 → 回复回到飞书会话；
- 会话映射里出现 `assistant:feishu:oc_e2e`。

单测（`src/host/assistant/channels/*.test.ts` + `src/host/routes/assistant-webhook.test.ts`）覆盖：
挑战、加密/解密、token 与白名单、去重、非文本、机器人消息、出站签名与拒收、裸批准与短码命令、settle/abort、
缺项装配、路由状态码，以及 webhook 的 `images` 多图 / 只有图片 / 坏图 400 / 带图不解析审批命令；
飞书图片另有换 token / 缓存 / MIME 归一化 / 20 MiB 上限 / 下载失败 / 只配一半凭证 / 待确认期间不下载等用例。
