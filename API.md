# pet-xiaobai 对外 HTTP 接口一览

pet-xiaobai 的宿主半侧向 DSH 自己的 Web 服务注册了**一条前缀路由** `/pet-xiaobai`，浏览器端、
桌面端、设置页与第三方插件全都访问同一份实现。本文只做**功能预览**（接口名 + 一句话），
完整契约——参数、响应体、字段含义、错误码与示例——见根目录的 [`openapi.yaml`](openapi.yaml)。

- **基址**：`http://127.0.0.1:<port>/pet-xiaobai`，`<port>` 是 DSH Web 服务实际监听的端口
- **旧前缀仍可用**：`/dsh-pet-7340` 是改名前的路由段，宿主同时注册两段、共用同一份实现。
  新代码请写 `/pet-xiaobai`；旧段只为老文档、老书签与已缓存的桌面 Helper 配置保留
- **只监听 127.0.0.1，且没有鉴权**：任何能访问本机该端口的进程都能调用，请勿转发到公网

---

## 一、读状态

| 接口                               | 功能                                               |
| ---------------------------------- | -------------------------------------------------- |
| `GET /pet-xiaobai/state`           | **轮询唯一数据源**：所有状态位都在这里，支持长轮询 |
| `GET /pet-xiaobai/config`          | 读合并后的成品配置（内置默认 + 用户层）            |
| `GET /pet-xiaobai/config/defaults` | 读**内置默认**配置（不合并用户层）                 |
| `GET /pet-xiaobai/config/meta`     | 配置、日志与各类数据的落盘位置                     |
| `GET /pet-xiaobai/models`          | 可用服务商与模型清单（与 DSH 模型选择器同源）      |
| `GET /pet-xiaobai/chat?pet=`       | 读某只桌宠最近的对话记忆窗口                       |
| `GET /pet-xiaobai/pose?pet=`       | 读**桌面端**宠物的实况（位置 + 朝向）              |

## 二、占用锁

| 接口                                  | 功能                                 |
| ------------------------------------- | ------------------------------------ |
| `POST /pet-xiaobai/lock?pet=`         | **占用锁**：联动演出期间独占这只宠物 |
| `POST /pet-xiaobai/lock/release?pet=` | **释放占用**（用户接管时由渲染端调） |

**锁占用期间，桌宠完全静止**：它自己不动、也不弹气泡——余额、碎碎念、工作状态这些全都让路。

标了「（需锁）」的接口，第三方调用时**必须带上 `?lock=<lockId>`**。锁就是给第三方用的：带上它，
才能保证这段时间归你控制，不被别的插件、也不被桌宠自己的事件打断。没带 → `lock-required`；
编号不对 → `lock-lost`（附 `cause`：过期 / 已释放 / 被用户抢走）。

两条边界：

- **没有锁时**：不传 `?lock=` 一切照旧；传了 `?lock=` 说明你以为自己还持有 → 回 `lock-lost`，
  `cause` 告诉你锁是怎么没的（过期 / 已释放 / 被用户抢走）；
- **用户优先**：用户拖一下宠物、或把它隐藏 / 关闭，锁会立刻被撤掉。`/whisper`、`/balance`、`/chat`
  是用户自己点的入口（右键菜单 / 斜杠命令），占用期间照常可用。

## 三、让它说话（气泡）

| 接口                                  | 功能                                                                           |
| ------------------------------------- | ------------------------------------------------------------------------------ |
| `POST /pet-xiaobai/whisper?pet=`      | 让桌宠**生成**一句碎碎念并写进气泡                                             |
| `POST /pet-xiaobai/broadcast?pet=`    | **第三方投喂**（需锁）：把给定文本写进气泡                                     |
| `POST /pet-xiaobai/bubble/clear?pet=` | **清空气泡**（需锁）                                                           |
| `POST /pet-xiaobai/chat?pet=`         | 对桌宠说一句话并生成回复，同时写入对话记忆                                     |
| `DELETE /pet-xiaobai/chat?pet=`       | **删除对话记忆**                                                               |
| `GET /pet-xiaobai/chat/memory`        | 列出**已删宠物**残留的对话历史                                                 |
| `DELETE /pet-xiaobai/chat/memory`     | 清空这些残留历史                                                               |
| `GET /pet-xiaobai/memory/providers`   | 记忆实现目录（配置项 `main.memoryProvider` 的取值来源）                        |
| `GET /pet-xiaobai/memory/overview`    | 记忆用量概览（每只宠物与残留分桶的轮数 / 条数 / 最后时间；只回计数，不回正文） |
| `GET /pet-xiaobai/balance/providers`  | 余额服务商目录（配置项 `main.balanceProvider` 的取值来源）                     |
| `POST /pet-xiaobai/balance`           | 立即刷新一次余额并弹气泡（可带 `?provider=` 临时改用某一家服务商）             |
| `POST /pet-xiaobai/environment`       | **查环境**：城市 + 天气                                                        |
| `POST /pet-xiaobai/page-visible`      | 渲染端上报页面是否可见（**内部通道**）                                         |

## 四、让它做动作

| 接口                                              | 功能                                                                                                                                                                                                                                       |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /pet-xiaobai/anim?pet=`                     | **点播动画**（需锁）                                                                                                                                                                                                                       |
| `GET /pet-xiaobai/playback/{id}`                  | **播放回执**：查那次点播的真实状态                                                                                                                                                                                                         |
| `POST /pet-xiaobai/playback/{id}/report`          | 渲染端上报播放状态（**内部通道**）                                                                                                                                                                                                         |
| `POST /pet-xiaobai/pose/report?pet=`              | 桌面渲染端上报实况（**内部通道**）                                                                                                                                                                                                         |
| `POST /pet-xiaobai/position?pet=`                 | **位置控制**（需锁，不碰动画）                                                                                                                                                                                                             |
| `POST /pet-xiaobai/throw?pet=`                    | **原生抛掷**（需锁）                                                                                                                                                                                                                       |
| `POST /pet-xiaobai/sleep?pet=`                    | **让它睡下**（睡着期间拒绝打扰）                                                                                                                                                                                                           |
| `POST /pet-xiaobai/wake?pet=`                     | **叫醒**（幂等）                                                                                                                                                                                                                           |
| `POST /pet-xiaobai/focus-session`                 | **跳会话**：让页面切到指定会话                                                                                                                                                                                                             |
| `POST /pet-xiaobai/reveal`                        | **把 DSH 窗口叫回前台**（**内部通道**）                                                                                                                                                                                                    |
| `POST /pet-xiaobai/fps`                           | 桌面渲染端上报帧率（**内部通道**，约 2s 一拍）                                                                                                                                                                                             |
| `GET /pet-xiaobai/fps`                            | 读帧率聚合（按宠物分栏，最近 30 个样本；M1「动画 60 fps」的取数口）                                                                                                                                                                        |
| `GET /pet-xiaobai/llm-latency`                    | 读模型首字延迟聚合（按 provider/model 分栏；M2「流式首字 < 1.5s」的取数口）                                                                                                                                                                |
| `GET /pet-xiaobai/agent/runs`                     | 列出 Agent run 快照（M3 run 账本，只含状态与用量；等人工确认时状态为 `waiting-approval`）                                                                                                                                                  |
| `GET /pet-xiaobai/agent/run/{id}`                 | 查一轮 run 的状态（未知 id 回 `unknown-run`）                                                                                                                                                                                              |
| `POST /pet-xiaobai/agent/run/{id}/cancel`         | 取消一轮 run（幂等；已结束回 `cancelled:false`）                                                                                                                                                                                           |
| `GET /pet-xiaobai/agent/approvals`                | 列出待人工确认的操作（参数摘要已脱敏；30s 无响应自动 timeout）                                                                                                                                                                             |
| `POST /pet-xiaobai/agent/approvals/{id}`          | 回应一条确认（只收 `approved`/`denied`；一次性回执）                                                                                                                                                                                       |
| `GET /pet-xiaobai/agent/stats`                    | 进程内计数：说了几句 / 播了几次动画 / 各档工作状态各几次（纯内存，重启清零；`since` 是起点）                                                                                                                                               |
| `GET /pet-xiaobai/agent/history?after=&limit=`    | 工具执行与审批记录（只回摘要；进程内最近 200 条，`after` 用上次的 `next`）                                                                                                                                                                 |
| `GET /pet-xiaobai/agent/mcp`                      | MCP 状态：每台 server 的连通状态 + 已挂工具与风险等级                                                                                                                                                                                      |
| `POST /pet-xiaobai/agent/mcp/reload`              | 重读 `mcp.json` 重挂（先关旧子进程、摘旧工具，再按当前配置重连；回同一份快照）                                                                                                                                                             |
| `GET /pet-xiaobai/agent/mcp/servers`              | 读 `mcp.json` 的服务清单（`env`/`headers` 只回键名，值不回显；文件坏了带 `problem`）                                                                                                                                                       |
| `PUT /pet-xiaobai/agent/mcp/servers`              | 整份替换服务清单并重连（校验同加载口径 + 命令白名单；不合规整份拒绝、逐行回 `issues`；同名条目没带的 `env`/`headers`/`cwd` 沿用文件里的；现有文件解析失败要显式 `overwrite`）                                                              |
| `POST /pet-xiaobai/agent/mcp/test`                | 按面板草稿测试一台 MCP server：握手 + 列工具（**不写文件、不注册**）；连不上回 `200` + `ok:false`，配置不合规才 `bad-request`                                                                                                              |
| `GET /pet-xiaobai/assistant/channels`             | 列出助理通道与服务能力（`loopback` / `feishu` / `telegram` / `webhook`），`pending` 里是配了一半的真 IM 通道（缺凭证/缺白名单，附缺什么）；`config` 是通道密钥文件的**脱敏视图**（密钥只回 `has*`，被环境变量覆盖的字段列在 `overridden`） |
| `PUT /pet-xiaobai/assistant/channels`             | 整份替换 `<数据根>/assistant-channels.json` 并重新装配通道（`feishu` / `telegram` / `webhook`；环境变量优先；密钥不回显；不合规整份拒绝、逐条回 `issues`；同名条目没填的密钥沿用旧值；现有文件解析失败要显式 `overwrite`）                 |
| `POST /pet-xiaobai/assistant/channels/reload`     | 重读密钥文件并按「环境变量 + 文件」重新装配（手改文件后不用重启；回同一份快照）                                                                                                                                                            |
| `POST /pet-xiaobai/assistant/channels/test`       | 按面板草稿发一条测试消息（**只验出站**：飞书机器人 webhook / 通用 webhook 出站地址；不写文件、不改装配）                                                                                                                                   |
| `POST /pet-xiaobai/assistant/webhook/{channelId}` | **IM 的 webhook 入站**：飞书事件订阅（挑战/事件体，可选加密）或通用 webhook（Bearer 密钥，可带 `images` 多图）；凭证在通道手里，不认进程令牌                                                                                               |
| `GET /pet-xiaobai/assistant/sessions`             | 列出「外部会话 → 内部会话 / 宠物」的映射（`sessionId` 重启不变，`turns` 是已完成轮数）                                                                                                                                                     |
| `POST /pet-xiaobai/assistant/inbound`             | **投一条 IM 入站消息**（可带 `images` 多图，只有图片也行）：解析会话 → 排队 → 走 `/chat` 那条执行核（不等生成结果）                                                                                                                        |
| `GET /pet-xiaobai/assistant/outbox?after=`        | 增量读回环通道的出站：回复 / 过程提示 / 错误 / **审批卡片**（`after` 用上次的 `next`）                                                                                                                                                     |
| `POST /pet-xiaobai/assistant/approvals/{id}`      | 通道侧回应一张审批卡片（与 `/agent/approvals/{id}` 的区别：裁决经通道送回，两条路先到者生效）                                                                                                                                              |
| `GET /pet-xiaobai/memory/overview`                | 每宠物记忆概览（轮数/条数/最后时间 + 残留桶 + 文件字节；不含正文）                                                                                                                                                                         |
| `GET /pet-xiaobai/app/autostart`                  | 读独立模式开机自启状态（会先把要执行的命令原文亮出来）                                                                                                                                                                                     |
| `POST /pet-xiaobai/app/autostart`                 | 打开/关闭开机自启（写本用户启动项，幂等）                                                                                                                                                                                                  |
| `GET /pet-xiaobai/plugins`                        | 列出已装插件包（工具包 + 代码插件）：清单、启用状态、建议权限与运行时状态（`runtime`：子进程状态 / 已注册能力）                                                                                                                            |
| `POST /pet-xiaobai/plugins/install`               | 安装插件包（复制目录、默认禁用、装完重挂 MCP）                                                                                                                                                                                             |
| `POST /pet-xiaobai/plugins/{id}/{action}`         | 启用 / 禁用 / 卸载 / 重启插件（`enable` / `disable` / `uninstall` 进回收目录 / `restart` 重启代码插件子进程）                                                                                                                              |

## 五、改配置与重载

| 接口                                 | 功能                                                                               |
| ------------------------------------ | ---------------------------------------------------------------------------------- |
| `PUT /pet-xiaobai/config`            | 保存用户层配置（白名单重建，手写的精调字段保留）                                   |
| `POST /pet-xiaobai/config`           | 用内置默认整份覆盖，即「恢复默认」                                                 |
| `POST /pet-xiaobai/pet-display`      | **改单只宠物的显示位置**                                                           |
| `POST /pet-xiaobai/pet-config`       | **按种类写回全部实例**（白名单重建）                                               |
| `GET /pet-xiaobai/pet-packs`         | 列出已导出的宠物包（`<数据根>/pet-packs/`；坏包带 `problem`，不静默消失）          |
| `POST /pet-xiaobai/pet-packs/export` | 导出一套文件宠物为宠物包（配置 + 表情包 + 动画 + 角色图；200 个文件 / 64 MB 上限） |
| `POST /pet-xiaobai/pet-packs/import` | 导入宠物包（默认不覆盖；带 `overwrite` 时旧那套进 `pet-trash/`）                   |
| `POST /pet-xiaobai/reload`           | 重载桌面端（按最新配置重建窗口）                                                   |

## 六、第三方菜单项

| 接口                                        | 功能                                      |
| ------------------------------------------- | ----------------------------------------- |
| `POST /pet-xiaobai/menu/item`               | **注册菜单项**（该 `owner` 的项整体覆盖） |
| `DELETE /pet-xiaobai/menu/item?owner=`      | **清除菜单项**（幂等）                    |
| `GET /pet-xiaobai/menu/events?owner=&wait=` | **查询触发**（读取即清空，可长轮询）      |
| `POST /pet-xiaobai/menu/click`              | 渲染端上报点击（**内部通道**）            |

第三方菜单项统一收在右键菜单的**「更多」**下。`label` 在全部第三方项里唯一时直接平铺
（`更多 / 弹弓`）；`label` 重名时，每个 `owner` 在「更多」下各占一个子菜单（`更多 / owner / label`），
靠它区分同名项。宿主自己的菜单项固定，不参与重名判定。

## 七、素材

| 接口                                    | 功能                                     |
| --------------------------------------- | ---------------------------------------- |
| `GET /pet-xiaobai/thumb/{petId}/{file}` | 动画素材（按宠物归属）                   |
| `GET /pet-xiaobai/font/{file}`          | 字体文件                                 |
| `GET /pet-xiaobai/pic/{file}`           | 通知图标与表情包                         |
| `GET /pet-xiaobai/attachment?id=`       | **取图**：把对话记忆里的附件换回图片     |
| `GET /pet-xiaobai/logo?root=`           | 宠物头像（缺省回插件 logo）              |
| `GET /pet-xiaobai/character?root=`      | **角色参考图**：按素材根回一张官方设定图 |
| `POST /pet-xiaobai/pet-avatar?root=`    | **上传头像**（内置 `main` 被拒）         |

## 八、工作状态（外部写入）

| 接口                              | 功能                                   |
| --------------------------------- | -------------------------------------- |
| `POST /pet-xiaobai/work-status`   | **外部写入工作状态**（最后写入者生效） |
| `DELETE /pet-xiaobai/work-status` | **清空外部槽**回空闲（幂等）           |

## 九、语音

| 接口                                    | 功能                               |
| --------------------------------------- | ---------------------------------- |
| `POST /pet-xiaobai/voice/speak`         | 合成并返回音频（命中缓存不再合成） |
| `POST /pet-xiaobai/voice/hear`          | 识别音频回文字                     |
| `GET /pet-xiaobai/voice/voices`         | 音色目录（按 provider 分组）       |
| `GET /pet-xiaobai/voice/hear-providers` | 识别实现目录                       |

## 十、待办事项

| 接口                             | 功能                       |
| -------------------------------- | -------------------------- |
| `GET /pet-xiaobai/todos`         | 读取待办清单（未完成在前） |
| `POST /pet-xiaobai/todos`        | 新建一条                   |
| `PATCH /pet-xiaobai/todos/{id}`  | 修改一条（至少给一个字段） |
| `DELETE /pet-xiaobai/todos/{id}` | 删除一条（幂等）           |

- `GET /todos` 的每条待办会带一个 `noteCount`（关联的笔记篇数）。它由宿主与笔记清单 join 得出，不落盘；`POST` / `PATCH` 的响应里没有它。删除待办时会自动把关联的笔记解绑（笔记本身保留）。
- 数据落在 `$DSH_HOME/app/todos.json`，一份用户级清单、不分宠物。

## 十一、笔记

| 接口                             | 功能                                                 |
| -------------------------------- | ---------------------------------------------------- |
| `GET /pet-xiaobai/notes`         | 读取笔记清单（含正文；置顶在前，其余按最近修改倒序） |
| `POST /pet-xiaobai/notes`        | 新建一篇（所有字段可选）                             |
| `PATCH /pet-xiaobai/notes/{id}`  | 修改一篇（至少给一个字段）                           |
| `DELETE /pet-xiaobai/notes/{id}` | 删除一篇（幂等，物理删除无回收站）                   |

- 字段：`title`（trim 后 1–160 个码点，空输入回落「未命名笔记」）、`body`（Markdown 源码，不 trim，≤ 100 000 个码点）、`category`（单层自由文本，≤ 40 个码点，`null` = 未分类）、`isPinned`、`isArchived`、`todoId`（关联的待办，`null` = 未关联）。
- `PATCH` 里 `category` / `todoId` 显式传 `null`（或空串）表示清空，与「没传」区分开。
- `todoId` 必须指向存在的待办，否则回 `bad-request`；指向不存在时**不会**静默改成 `null`。
- 一次待办可以挂多篇笔记，一篇笔记最多挂一条待办。没有 `GET /notes/{id}`：正文随清单一次性返回。
- 请求体上限 1 MiB（待办是 16 KiB），因为正文可以很长。
- 数据落在 `$DSH_HOME/app/notes.json`，与待办并列但各自一个文件。

---

## 十二、助理（远程通道）

P0 只有**回环通道**：入站从本机 HTTP 进来，出站与审批卡片留在出站队列里被读走——不填任何 IM
凭证就能把「消息 → 会话映射 → 执行核 → 审批转发 → 回帖」整条链路跑一遍：

```bash
BASE=http://127.0.0.1:3080/pet-xiaobai
# 1. 投一句话（回环通道）
curl -s -X POST $BASE/assistant/inbound -H 'content-type: application/json' -d '{"text":"帮我把 note.txt 写一下","conversationId":"c1"}'
# 2. 读回帖与新出现的审批卡片
curl -s "$BASE/assistant/outbox?after=0"
# 3. 「用户点了批准」
curl -s -X POST $BASE/assistant/approvals/<卡片 id> -H 'content-type: application/json' -d '{"verdict":"approved"}'
# 4. 再读一次出站：卡片变 approved，助理的回帖也来了
curl -s "$BASE/assistant/outbox?after=1"
```

几件事值得知道：远程来话的来源恒为 `channel`（不可信，L2/L3 工具一定要人工确认，确认就转发回
那条会话）；同一条会话串行（上一轮没跑完回 `state:"busy"`，队列满才报 `busy`）；`outbox` 只留
最近 200 条、进程重启即清空（它是传输，不是归档）。独立模式下这三个 `GET` 要带能力令牌
（出站里是**回给别人的话**，与 `/chat`、`/whisper` 同一档）。

---

## state 详解

`GET /state` 是所有状态位的唯一出口，结构固定：

```jsonc
{
  "counter": 1755000000007,   // 整份 S 的版本号 = 最后一次写入的编号（顶层，不是叶子）
  "sections": {               // 全局段：所有端共享一份
    "balance": {…}, "workStatus": {…}, "notify": {…}, "config": {…}, "menu": {…}, "focusSession": {…}, "env": {…}
  },
  "pets": {                   // 每只宠物各自一份；键是宠物 id（可含点号，勿切分）
    "main": { "say": {…}, "anim": {…}, "position": {…}, "throw": {…}, "lock": {…}, "sleep": {…} }
  }
}
```

每个 `{…}` 是一个叶子 `{ counter, data }`：**`counter` 变了就表示它更新了**（唯一判据）。

**长轮询**：`?since=<上次的顶层 counter>&timeout=<ms>`（成对必填，上限 10s）。有字段改变就
**立刻返回**，否则一直挂到 `timeout` 到点；返回体与不带参数时一样。

**前端在每个需要的地方各存一份 `counter`**：首拉只记基线不渲染，之后一样就不渲染、不一样就
渲染并更新——据此判断变了没有、要不要触发。

## 独立模式（不打开 DSH）

不启动 DSH 时，同一份 `/pet-xiaobai` 契约由本机服务提供，另外多出三个**挂在服务根上**的端点
（**不在 `/pet-xiaobai` 前缀下**）：

| 接口                   | 功能           |
| ---------------------- | -------------- |
| `GET /`、`GET /health` | 服务与插件信息 |
| `POST /shutdown`       | 优雅停机       |

`/pet-xiaobai` 下的端点形状不变，依赖 DSH 会话与账号的接口**明确降级**（结构化失败，不假装成功）：
`POST /whisper`、`POST /chat` 回 `reason: 'provider-missing'`；`POST /balance` 按配置
`main.balanceProvider` 查（空则跟随对话服务商），不可用时说明原因。

### 公开网页宠物网关（`/web/*`，默认关闭）

独立模式还可以启动一个**只提供 `/web/*`** 的第二监听器（`main.web` 配置 / `--web`），供公开网站嵌入
`pet-widget.js`；它不转发 `/pet-xiaobai` 或 `/standalone-ai` 的任何路由：
`GET /web/config`、`GET /web/avatar`、`GET /web/idle`、`GET /web/pet-widget.js`、`GET /web/pet-widget.css`，
`POST /web/session`、`GET|DELETE /web/history`、`POST /web/chat`、`POST /web/chat/stream`（SSE）。
完整部署、嵌入片段与安全边界见 [`docs/audit/WEB-EMBED.md`](docs/audit/WEB-EMBED.md)。

### 模型失败的分类码

模型调用失败时，失败实体除了 `reason`（粗分类：`provider-missing` / `generate-error`）还会带一个
`code`——**机器可读的失败分类**，调用方据此给用户可操作的提示，不必解析文案：

| `code`           | 含义                                       | 用户该做什么        |
| ---------------- | ------------------------------------------ | ------------------- |
| `not-configured` | 没有可用的模型或密钥                       | 去设置页配模型      |
| `auth`           | 鉴权失败（401/403、密钥无效）              | 换密钥              |
| `quota`          | 额度或余额不足                             | 充值 / 换服务商     |
| `rate-limit`     | 触发上游限流（429）                        | 稍后重试            |
| `busy`           | 上一次生成还没结束                         | 等它说完            |
| `timeout`        | 请求超时                                   | 重试或换更快的模型  |
| `aborted`        | 调用方主动取消                             | —                   |
| `network`        | 网络不可达（DNS / 连接被拒）               | 查网络或地址        |
| `upstream`       | 上游 5xx / 服务异常                        | 稍后重试            |
| `bad-request`    | 请求被上游拒绝（模型不存在、上下文超长等） | 换模型 / 缩短上下文 |
| `empty-response` | 有响应但没有正文                           | 重试                |
| `max-tokens`     | 输出被上限截断                             | 调大输出上限        |
| `unknown`        | 认不出来（不猜）                           | 看日志              |

失败来自参数校验、未知宠物这类**非模型**原因时没有 `code`（不造假码）。`message` 始终是上游原文，
不因分类被改写。

## 相关

- [`CORDIS.md`](CORDIS.md) —— 对外 Cordis 服务（客户端半侧，页面内 `ctx.get()`，不走网络）
- [`openapi.yaml`](openapi.yaml) —— 完整契约（OpenAPI 3.1，可直接导入 Swagger UI / Postman）
- [`tools/api-tester.html`](tools/api-tester.html) —— 桌宠控制台：扮演第三方消费方的示例页面，
  可直观试用上述接口（用 `node tools/api-tester.cjs` 启动，它会带上本地代理解决跨域）
