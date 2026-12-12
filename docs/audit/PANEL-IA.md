# 控制面板信息架构（PANEL-IA）

> **实施状态：P1 / P2 / P3 / P4 / P5 已完成，P3 的 Pet Pack 与助理 P1 补做**（P1 `d35d507`，
> P2–P4 `afac661`，宠物包 `8199317`、助理 P1 `7ef934c`、P5 `adba6c5`）。助理 P1（飞书 + 通用 webhook 通道、入站鉴权白名单、短码审批）见
> `docs/audit/ASSISTANT-P1.md`。九个分区全部有真数据，没有占位页了。新增后端：`GET /agent/stats`、
> `GET /memory/overview`（P1）；`GET /agent/history`、`GET /agent/mcp`、`POST /agent/mcp/reload`（P2）；
> `GET|POST /app/autostart`（P3）；`/plugins`、`/plugins/install`、`/plugins/{id}/{enable|disable|uninstall}`（P4）；
> `GET /pet-packs`、`POST /pet-packs/export`、`POST /pet-packs/import`（宠物包）。
> 配置新增 `main.mcp.permissions`（风险覆盖 + 免审白名单，只对 L0/L1 生效）与 `main.mcp.allowedRunners`。
>
> **与计划的偏差 / 未做**：
> ① `fileBytes` 是记忆文件的**总大小**（不是每宠物字节数）；`workStatus` 计的是**写入次数**（不去抖）。
> ② **Pet Pack 已补做，但形态比原计划收窄**：只搬 `pet/` 里这只宠物自己的东西（配置 + `-memes/` +
>   `-animation/` + `-character.<扩展名>`），且**导入只认 `<数据根>/pet-packs/` 下的包**（不做上传压缩包、
>   不写任意路径）。理由与三条硬约定见 `src/host/pet-pack.ts` 模块头；覆盖前旧那套进 `pet-trash/`。
> ③ **P5（代码插件）已按本文件的触发条件落地**（用户要求「把没做的都做了」，推翻原先「等第三方需求」
>   的排期）：清单加 `runtime` 段、插件跑在**独立子进程**里，能力白名单 `voice` / `memory` / `balance`
>   注册进宿主既有注册表。**界面分区能力没做**（要前端扩展点，单列）；`utilityProcess` 换成了
>   `child_process.fork`（Electron 主进程与独立 CLI 同一套代码）。细节见下面 P4 末段。
>
> 截图：`node scripts/dev/settings-shot.mjs --tab <dash|chat|assistant|model|mcp|plugins|pets|memory|settings> --seed`。
>
> 目标：把独立模式设置页扩成一张**控制面板**——九个分区，每个分区只放**有出处的真数据**；
> 现在没有的能力要么补后端，要么在界面上明确写「未实现」，不放假数字。
> 这份文件是做法与顺序的定案；UI 细节看 `src/standalone/settings-page/`，接口契约看 `openapi.yaml`。

## 一、九个分区

用户给的八行表 + **助理**（不在表里但必须有：它是本产品的一等能力，且有独立的运行期状态）。

| # | 分区 | 放什么 | 数据来源（现在就有） | 缺口 |
| --- | --- | --- | --- | --- |
| 1 | **首页** | 宠物主卡、Agent 状态、当前任务、模型状态 | `GET /config`、`/pet-avatar`、`GET /agent/runs`、`GET /agent/approvals`、`GET /state`（workStatus）、`/standalone-ai/settings`、`GET /llm-latency` | 累计计数（说过的话 / 播过的动画 / 状态分布）→ 需埋点 |
| 2 | **聊天** | 对话与历史、工具调用记录、任务执行记录、审批历史 | `GET/POST /chat`、`GET /chat/stream`、`DELETE /chat?ts=`、`GET /agent/runs`、`GET /agent/approvals` | **工具执行 / 审批历史没有出口**（审计只在磁盘）→ `GET /agent/history` |
| 3 | **助理** | 通道与能力（含真 IM 通道与未启用原因）、会话映射、出站队列、审批卡片、发一条测试消息 | `GET /assistant/channels`（含 `status`/`pending`）、`/assistant/sessions`、`/assistant/outbox`、`POST /assistant/inbound`、`POST /assistant/approvals/:id`、`POST /assistant/webhook/{channelId}` | 无（真 IM 通道已接：飞书 + 通用 webhook，见 `ASSISTANT-P1.md`；交互卡片留 P2） |
| 4 | **模型** | Provider 切换、API Key、模型（拉取/手填）、测试连接、余额 | `/standalone-ai/settings|test|models|balance`、`GET /voice/voices` | 无后端；从「集成」拆出来单独成区 |
| 5 | **MCP** | 服务连接状态、工具清单与风险等级、权限（风险覆盖 / 免审白名单）、重载 | `mcp.json`（stdio/http）+ 挂载 + `ToolRegistry`（ref / risk / readOnly） | **完全没有 HTTP 出口**→ `GET /agent/mcp`、`POST /agent/mcp/reload`、权限写配置 |
| 6 | **插件** | 已装清单、安装、启用、禁用、卸载 | 无（本仓库自身是 DSH 插件，没有第三方插件宿主） | 全缺。建议先做「配置式工具包」，代码插件另立（见第四节） |
| 7 | **宠物** | 角色、人设、显示、动作权重、外观字体、Pet Pack | 桌宠区现有全部 + `/thumb`、`/pic/memes`、`/pet-avatar` + `/pet-packs*` | 无（Pet Pack 已在 P3 补做） |
| 8 | **记忆** | 会话记忆（按宠物、逐轮删除）、长期记忆（provider 与配置） | `GET /chat?pet=&rounds=`、`DELETE /chat?pet=&ts=`、`GET /chat/memory`、`GET /memory/providers` | 每宠物记忆概览（轮数 / 字节 / 最后时间）→ `GET /memory/overview` |
| 9 | **设置** | 外观、启动、通知、安全（凭据 / 审批策略 / 免审白名单） | 全局字段走 `PUT /config`；桌面 helper 自启在 `runtime/electron-helper/main/autostart.js` | 独立模式**开机自启没有实现**；安全项要落成配置（与 MCP 权限同一份） |

## 二、要补的后端（按端点列）

| 方法 + 路径 | 返回 | 落点 | 备注 |
| --- | --- | --- | --- |
| `GET /agent/history?after=&limit=` | 最近 N 条工具执行 + 审批记录（时间 / 会话 / 工具 / 风险 / 来源 / 审批 / 结果 / 耗时） | 新增 `host/agent/history.ts`（内存 ring，默认 200 条）+ `routes/agent.ts` | 参数摘要用 `summarizeArgs(args,'audit')`，正文与密钥永不入；**不读审计文件**，审计仍是磁盘归档 |
| `GET /agent/mcp` | `servers[]`（name / type / 状态 / 工具数 / 最后错误）+ `tools[]`（ref / risk / readOnly / 来源 server） | `agent/mcp-runtime.ts` 增 server 状态表 + 新路由 | 状态：`connected` / `failed` / `idle`；错误只留一行摘要 |
| `POST /agent/mcp/reload` | 重新读 `mcp.json` 并重挂 | 同上 | 幂等；重挂时先摘旧引用再注册（`ToolRegistry` 重名会拒绝） |
| `GET /memory/overview` | 每宠物：轮数、记忆字节、最后一条时间；长期记忆 provider 与是否已配 | `routes/memory.ts` + `chat-memory.ts` 只读统计 | 只回计数与时间，不回正文 |
| `GET /app/autostart` / `POST /app/autostart` | 独立模式开机自启的当前状态与开关 | 新增 `host/autostart.ts`（Windows Run 键 / macOS LaunchAgent / Linux XDG） | **平台副作用**，需要拍板（见第五节） |
| `POST /assistant/outbox/reset`（可选） | 清空回环通道出站队列 | `assistant/loopback.ts` + 路由 | 只清传输队列，不动会话映射 |

埋点（非端点，进程内计数 + 写进 `sections.workStatus` 的旁侧字段或新 `GET /stats`）：
说过的话数、播过的动画数、workStatus 六档计数、按宠物活跃度。**失败不重试、不落盘**（重启清零，与 run 账本同一口径）。

## 三、分期与验收

### P1 骨架 + 能马上用真数据填的六个区

- 导航九格：首页 / 聊天 / 助理 / 模型 / MCP / 插件 / 宠物 / 记忆 / 设置。
- **首页**：宠物主卡 + Agent 状态（最近 run 的状态/模型/用量 + 待确认数）+ 当前任务（workStatus）+ 模型状态（服务商/模型/密钥/首字延迟）。
- **模型**：现「集成」的连接状态与表单原样搬过来。
- **助理**：通道、会话映射、出站队列（可刷新）、审批卡片（批准/拒绝）、一条「发测试消息」。
- **宠物**：现「桌宠」区改名的原样。
- **记忆**：宠物选择 + 历史轮次（`GET /chat?rounds=200`）+ 逐轮删除 + 长期记忆配置摘要。
- **设置**：先把现有全局开关（通知 / 音效 / 托盘 / 字体外观）搬过来；安全项展示凭据与令牌口径。
- **插件 / MCP**：本期待「只读占位」——写明缺什么，不假装可用。
- 验收：门禁全绿、`settings-shot` 九个分区截图、新增 `GET /memory/overview` 与计数的单测。

### P2 只读观测

- **聊天**：工具执行与审批历史（`GET /agent/history`）+ 任务执行记录（run 账本）+ 历史对话（已有接口）。
- **MCP**：服务与工具清单、状态、风险等级、重载按钮（`GET /agent/mcp`、`POST /agent/mcp/reload`）。
- 验收：真机截图 + 端点单测（含「MCP 起不来时状态是 failed 而不是空」）。

### P3 可写与安全

- **MCP / 设置（安全）**：风险覆盖与免审白名单落成配置（`main.mcp.permissions` / `main.security.approvalAllow`），走与 `PUT /config` 同一套白名单重建；与 HANDOFF 7.4 第 3 项「审批自动批准白名单」是同一件事，一次做完。
- **设置（启动）**：独立模式开机自启（平台副作用，先拍板）。
- **宠物**：Pet Pack 导入/导出（`pet/` 目录已有文件宠物层）。**已完成**（`8199317`）：
  `<数据根>/pet-packs/<根>-<时间>/` ↔ `pet/`，覆盖前旧那套进 `pet-trash/`；设置页「宠物 → 宠物包」卡。
- 验收：配置读写往返、免审白名单的审批语义单测（L0 免审、L2 必审）、自启开关幂等。

### P4 插件（新子系统，形态已定：**配置式工具包**）

**定案**：插件 = 一份声明 + 一个外部进程，**不由宿主执行第三方 JS**。理由：MCP 已经是「代码插件 + 独立进程」
——`mcp.json` 的 `stdio` server 本来就是宿主拉起的一个子进程（`node` / `npx` / `python` / `uvx` / 绝对路径 exe 都行），
崩了不影响桌宠、能超时能杀、只经 JSON-RPC 交换工具调用。另造一套进程内插件的安全边界，等于把 MCP 重写一遍还更差。

**插件包形状**（`<数据根>/plugins/<id>/`）：

| 文件 | 内容 |
| --- | --- |
| `plugin.json` | `id` / `name` / `version` / `description` / `publisher` / `requires`（宿主最低版本）；`servers[]`：每项一个 MCP server 定义（`type` / `command` / `args` / `env` 或 `url` / `headers`）；`tools[]`：引用 → 默认风险等级与「只读」标记；`permissions.note`：一句「这个包会碰到什么」给人看 |
| 其余文件 | 包自带的脚本 / 二进制（`command` 用包内相对路径时由宿主解析成绝对路径） |

**安装 / 启停 / 卸载**：

1. 安装 = 选目录或 `zip` → 校验 `plugin.json`（id 形状、`command` 在**允许的 runner 白名单**内或指向包内文件）→
   把会执行的命令行**原文展示给人确认** → 复制到 `<数据根>/plugins/<id>/` → 记 `sha256`。
2. 启用 = 把该包的 `servers[]` 合并进**插件自己的** `mcp.json` 片段（`<数据根>/plugins/<id>/mcp.json`，加载时与手写
   `<数据根>/mcp.json` 合并，tool 引用前缀加包 id 防撞名）→ 重挂。
3. 禁用 = 只摘片段（不碰用户手写的 `mcp.json`）；卸载 = 禁用 + 目录移到回收站 + 待办里留一条可恢复提示。
4. 升级 = 比 `version` 与 `sha256`，变化就重新确认命令行。

**安全边界（Windows 上没有"沙箱"，只有"边界"）**：

- 子进程以**当前用户**身份跑，能碰用户能碰的一切——所以不靠沙箱，靠三件事：① 安装时把命令行给人看并留记录；
  ② 工具调用仍走 L0–L3 风险分级与审批门（L2/L3 必人工确认，30 秒超时即拒）；③ 全量写审计 JSONL（参数脱敏、90 天）。
- 允许的 runner 白名单落地在配置里（`main.mcp.allowedRunners`），默认：`node` / `npx` / `python` / `py` / `uvx` /
  `dotnet` / `java`，外加「指向插件包目录内的 exe」。**不默认放开** `cmd` / `powershell` / 任意绝对路径。
- 进程侧只做**故障隔离**：启动超时（6.6 的 `mcpFirstStartMs`）、崩溃计数、重启上限、日志留一行摘要。
  这挡住的是坏掉的服务，不是恶意代码——文档里不承诺后者。

### P5 代码插件（已落地）

**形态**：`plugin.json` 加 `runtime` 段（`entry` + `capabilities[]` + 可选 `timeoutMs`），`servers` 可以为空——
这类插件不贡献工具，只占**工具以外**的能力。落位：

| 文件 | 干什么 |
| --- | --- |
| `plugin-host/runtime-protocol.ts` | 唯一的协议约定（`init` / `ready` / `call` / `result`）、能力表、握手校验 |
| `plugin-host/runtime.ts` | 起子进程（`child_process.fork`，`execPath` 固定为宿主自己的 Node）、握手、调用超时、崩溃兜底、能力白名单 |
| `plugin-host/capabilities.ts` | 把子进程包装成 `VoiceProvider` / `ChatMemoryProvider` / `BalanceProvider` 并注册 |
| `plugin-host/supervisor.ts` | 按「谁启用」对齐子进程与注册表；`stop` 会等进程真的退出（Windows 上才挪得动包目录） |
| `routes/plugins.ts` | `GET /plugins` 带 `runtime` 状态；`plugins/<id>/restart` 重启子进程 |

**四条硬约定**（改之前先读）：① 宿主**只**按清单声明的能力放方法，`call()` 再校验一次；② 握手先于注册，
超时不注册；③ 起不来/崩了停在 `failed`，**不自动重启**（避免崩溃循环），由人点「重启」；
④ 密钥与命令都不进插件协议——插件拿到的只有它自己能力的入参。

**没做的**：界面分区能力（要前端扩展点）、`memory.recall` 之外的高级钩子覆盖面、安全沙箱（与 P4 同口径：
只承诺故障隔离，不承诺挡住恶意代码）。

## 四、不变量

1. 界面上每个数字都要有端点出处；没有就写「未实现 / 未配置」，不编值。
2. 任何写操作都走「读当前 → 白名单重建 → 写盘」的既有配置链路，不在页面里拼完整配置。
3. 密钥只写不回显；审计与历史里的参数一律脱敏（`summarizeArgs(...,'audit')`）。
4. 每个新端点必须同步 `openapi.yaml` + `API.md`（`check:openapi` 是门禁），并配契约测试。
5. 平台副作用（自启、注册表、快捷方式）单独列出、单独确认，不夹在 UI 改造里顺手做。

## 五、需要拍板

1. ~~插件形态~~ **已定（见 P4 / P5）**：工具用「配置式工具包」（MCP server，独立进程）；
   工具以外的能力用「代码插件」（`runtime` 段，同样独立进程 + 能力白名单）。Windows 上的隔离只做故障隔离，
   不做安全沙箱承诺。
2. **独立模式开机自启**：是否允许写系统启动项（Windows Run 键 / macOS LaunchAgent / Linux XDG）？桌面 helper 那份已有，独立模式这份是新的。
3. **计数埋点**是否在 P1 就做（仪表盘才不空）？建议做：两个自增 + 一处档位累加。

## 六、与现有文档的关系

- 助理的通道契约与「不依赖 IM 凭证自测」口径见 `ASSISTANT-P0.md`；
- 交接状态、门禁与轮次 HEAD 见 `HANDOFF.md` 第七节；
- MCP 客户端形态与挂载点见 `HANDOFF.md` 7.1 与 `src/host/agent/mcp-*.ts`。
