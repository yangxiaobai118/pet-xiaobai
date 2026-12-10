# DSH 耦合面审计（M0）

| 项 | 值 |
| --- | --- |
| 审计对象 | `yangxiaobai118/pet-xiaobai`（`PC2005-cloud/dsh-pet` 的 clone），commit `7446334cdb0293a8c3889bde5f57e6da02169c69`（2026-12-10） |
| 包根 | `dsh-pet/`（package.json 在子目录，不在仓库根） |
| 审计日期 | 2026-12-11 |
| 审计方法 | 只读源码 + 引用关系检索；不含修改、不含构建 |

## 一、结论摘要

v1.3 用「16 个文件 / 19 处 import」描述耦合面。实测该口径**低估**了真实耦合量，原因有三：

1. **import 数不等于耦合数。** 真正决定能不能脱离 DSH 的不是 9 处 import，而是 `apply(ctx)` 从宿主拿到的 **10 个服务**（`ctx.webServer` / `ctx.credentials` / `ctx.llm` / `ctx.agentDefaultModel` / `ctx.commands` / `ctx.connection` / `ctx.effect` / `ctx.on` / `ctx.logger` / `ctx.emit`）。这些服务在源码里以 `ctx.xxx` 形式散落在 host 与 client 共 30 余个文件中，不需要任何 import 就会静默失败。
2. **cordis 已基本退场，但不是「没有」。** 全仓库 `cordis` 仅剩 1 处代码级引用（`src/host/index.ts:47` 的一行注释）与 1 份 25 行的 `cordis.patch.yml`（只有 1 条 `insert`）。真正的 cordis 语义残留是 `apply` / `inject` / `effect` 三个约定，而不是包依赖本身。
3. **解耦的骨架已经存在。** `src/standalone/` 里已有一整套伪 ctx（`context.ts`）与模型门面（`llm-facade.ts`），独立模式能在不装 DSH 的机器上跑起来（M0 已实测，见 RUNTIME-BASELINE）。M1 的工作量因此不是「新写一个内核」，而是「把已经能用的伪 ctx 提升为唯一实现」。

### 实测计数

| 口径 | v1.3 说法 | 实测（7446334） | 差异原因 |
| --- | --- | --- | --- |
| `@deepseek-ai/*` 值导入（运行时） | —— | **7 处 / 6 文件** | 见第二节 |
| `@deepseek-ai/*` 类型导入（编译期） | —— | **3 处 / 3 文件** | 可被本地类型替代 |
| 合计真实 import 引用 | 19 处 / 16 文件 | **10 处 / 8 文件** | v1.3 把注释提及也算进去了 |
| 注释级提及（非耦合） | —— | 5 处 / 5 文件 | `chat.test.ts`、`image-attachment.ts`、`model-selection.ts`、`model-selection.test.ts`、`host/index.ts` |
| 被引用的 `@deepseek-ai` 包 | 8 个 peer | **9 个 peer，其中 4 个被 import** | 漏了 `dsh-llm` |
| `cordis` 代码引用 | 14 文件 / 38 处 | **0 处代码引用**（1 处注释） | 上游已移除 cordis 依赖与用法 |
| 宿主服务依赖 | 未量化 | **10 个 ctx 成员 / 30 余文件** | 本节新增口径 |

## 二、`@deepseek-ai/*` 引用全表

强度分级：**强** = 缺了就跑不起来；**中** = 有替身可降级；**弱** = 类型/注释，编译期或无语义影响。

| # | 文件:行 | 形式 | 目标包 | 强度 | 迁移动作 |
| --- | --- | --- | --- | --- | --- |
| 1 | `dsh-pet/src/host/index.ts:38` | 值导入 `credentialRef` | `dsh-credentials` | 中 | 走 `shims/dsh-credentials`（已存在），M1 提为内核 `CredentialRef` |
| 2 | `dsh-pet/src/host/index.ts:149` | `ctx.credentials.resolve(credentialRef('DEEPSEEK_API_KEY'))` | 宿主服务 | 强 | 内核凭据服务，M2 |
| 3 | `dsh-pet/src/host/plugin/balance-poll.ts:13` | 值导入 `credentialRef` | `dsh-credentials` | 中 | 同 #1 |
| 4 | `dsh-pet/src/host/plugin/balance-poll.ts:112` | `ctx.credentials.resolve(...)` | 宿主服务 | 强 | 同 #2 |
| 5 | `dsh-pet/src/host/plugin/setup.ts:11` | 值导入 `resolveDshHome` | `dsh-home-paths` | 中 | shim 已存在，M1 提为内核路径服务 |
| 6 | `dsh-pet/src/host/plugin/setup.ts:99` | `resolveDshHome()` | —— | 中 | 同上；默认值应改为 `%APPDATA%/independent-ai-pet` |
| 7 | `dsh-pet/src/host/chat.ts:13` | 值导入 `BlockAssembler` / `createAssistantMessage` / `createUserMessage` / `ReasoningEffortId` | `dsh-llm` | 中 | shim 已有等价实现，M2 收编为内核消息工厂 |
| 8 | `dsh-pet/src/host/whisper.ts:13` | 值导入 `BlockAssembler` / `createUserMessage` / `ReasoningEffortId` | `dsh-llm` | 中 | 同 #7 |
| 9 | `dsh-pet/src/client/app.ts:40` | `require('@deepseek-ai/dsh-client-ui-primitives')` | `dsh-client-ui-primitives` | 中 | 浏览器侧由宿主注入；独立应用需本地产出等价组件 |
| 10 | `dsh-pet/src/client/app.ts:25` | `import type * as PrimitivesNS` | 同上 | 弱 | 类型别名替换 |
| 11 | `dsh-pet/src/client/command-faces.ts:9` | `import type { IconProps }` | 同上 | 弱 | 同上 |
| 12 | `dsh-pet/src/client/chat/runtime.ts:8` | `import type { Button, ImageLightbox, Modal }` | 同上 | 弱 | 同上 |

要点　#1–#8 全部落在 6 个 host 文件里，且其中 4 个（`dsh-credentials` / `dsh-home-paths` / `dsh-llm`）**已经有可用替身**。也就是说「值导入」这一层，M1 只需把 shim 从 `src/standalone/shims/` 提为全局唯一入口，不需要重写调用方。真正需要新写的只有 #9 的浏览器侧组件与第二节的宿主服务。

## 三、宿主服务（ctx）耦合全表

这一节是本审计最重要的产出：**它才是「不装 DSH 能不能跑」的真实判据。**

| 服务 | 使用形态 | 引用点（节选，均为 `dsh-pet/src/` 下） | 缺省后果 |
| --- | --- | --- | --- |
| `ctx.webServer` | `register(spec)` / `port` / `getOrigin()` | `host/plugin/http-route.ts:75`；`host/plugin/desktop/spawn.ts:79,108` | 全部 HTTP 路由（23 个域）注册失败，设置页与聊天面板打不开 |
| `ctx.credentials` | `resolve(ref)` | `host/index.ts:149`；`host/plugin/balance-poll.ts:112` | 余额与对话取不到密钥，显式失败 |
| `ctx.llm` | `stream()` / `resolveModelInfo()` | `host/chat.ts`；`host/whisper.ts`；`host/llm-reasoning.ts:25`；`host/routes/state.ts:25` | 对话、碎碎念、推理档位全不可用 |
| `ctx.agentDefaultModel` | `currentSelection()` | `host/model-selection.ts:36`；`host/plugin/balance-poll.ts:101` | 无法知道当前服务商，模型请求无从发起 |
| `ctx.commands` | `register({name,handler})` | `host/plugin/command-balance.ts:26`；`command-chat.ts:31`；`command-pet.ts:26` | 斜杠命令 `/balance` `/chat` `/pet` 消失 |
| `ctx.connection` | `authenticatedUrl(origin)` | `host/plugin/desktop/site-url.ts:22-23` | 桌面 Helper「打开 AI 设置」拿到未鉴权 URL |
| `ctx.effect` | 生命周期注册，返回释放函数 | `host/plugin/loops.ts:79,121,268`；`session-watch.ts:180,316`；`lifecycle.ts:32`；`todo-reminders.ts:142`；`client/app.ts:77,80,102,121,125,156,179,207,225` | 定时器与监听器无法回收 → 卸载泄漏 |
| `ctx.on('session/event')` | 会话事件订阅 | `host/plugin/session-watch.ts:181,317,350` | 工作状态灯与「活动中的会话」不可用 |
| `ctx.logger` | `info/warn/error/debug` | `host/plugin/setup.ts:107,113`；`http-route.ts:105`；`routes/config/save.ts:73` | 日志丢失（已有 `host/log-file.ts` 文件日志兜底） |
| `ctx.emit` | 事件广播 | `host/plugin/desktop/site-url.ts:26` | 入口 URL 无法广播给桌面 Helper |
| `ctx.locale`（client 侧） | `register()` / `bind()` | `client/app.ts:77-81` | 8 语言字典注册不上，界面回落宿主默认语言 |

要点　这 11 项里，`webServer` / `credentials` / `llm` / `agentDefaultModel` / `commands` / `connection` / `effect` / `logger` **在 `src/standalone/context.ts` 里都已有替身实现**（伪 ctx），并且已在真实机器上跑通（`standalone` 模式实测监听 3080、桌面小窗拉起、DPI 探针返回 2560×1392 / 1.18 缩放）。剩下的 `on('session/event')` 与 `locale` 是 DSH 独有语义，需要内核补两个等价服务。

## 四、清单级（manifest）耦合

| 位置 | 内容 | 处置 |
| --- | --- | --- |
| `dsh-pet/package.json` `dsh.bundle.patch` | `./cordis.patch.yml` | 保留为可选适配清单，M5 前不动 |
| `dsh-pet/package.json` `dsh.client.inject` | `["@deepseek-ai/dsh-client-connection"]` | 仅浏览器插件形态需要；独立应用不走此字段 |
| `dsh-pet/package.json` `dsh.compatibility.dshReleases` | 3 个版本声明 | 跟随上游更新，不构成耦合 |
| `dsh-pet/package.json` `peerDependencies` | 9 个 `@deepseek-ai/*` + react/react-dom | 按 v1.3 3.4 全部降为可选；缺失时走内置实现 |
| `dsh-pet/cordis.patch.yml` | 25 行，1 条 `insert`（id/name 均为 `dsh-pet`） | M5 移入 `src/adapters/dsh/` |
| `dsh-pet/tsdown.config.mjs:42,58,76,106` | `/^@deepseek-ai\//` 外部化；3 个 shim 的 `alias` 与 `noExternal` | M1 反转默认：内核实现内部化，DSH 适配层才外部化 |

## 五、已有解耦成果（M1 的起点，不要重写）

| 资产 | 路径 | 作用 |
| --- | --- | --- |
| 伪 ctx | `dsh-pet/src/standalone/context.ts`（196 行） | 实现 `webServer` / `effect` / `logger` / `on` / `commands` / `credentials` / `llm` / `agentDefaultModel` / `connection`，单项 effect 失败不拖垮插件 |
| 模型门面 | `dsh-pet/src/standalone/llm-facade.ts` | `ctx.llm` 替身：有独立 AI 服务时转调，没有时显式不可用 |
| 服务商名录 | `dsh-pet/src/standalone/services.ts`（152 行） | `deepseek-official` / `opencode-go` / `commandcode` / `custom` 四家的协议与地址唯一来源 |
| 传输层 | `dsh-pet/src/standalone/ai-transport.ts`、`ai-provider/*`（10 文件） | openai-compatible 与 anthropic 两条协议分支、模型清单、连接测试、限额 |
| 3 个 shim | `dsh-pet/src/standalone/shims/{dsh-llm,dsh-credentials,dsh-home-paths}.ts` | 各 13–40 行，只做转调或显式降级 |
| 文件日志 | `dsh-pet/src/host/log-file.ts` | 无 `ctx.logger` 时的落盘出口，已支持复用 |
| 独立 HTTP 边界 | `dsh-pet/src/standalone/server/*`（5 文件） | 按 `RegisteredRoute` 匹配，不硬编码前缀 |

结论　M1 的正确动作是「提升 + 反转」而不是「重写」：把 `standalone/context.ts` 提升为 `src/core/host-api`，让 host 与 client 也走同一套；把 `tsdown` 的默认从「外部化 @deepseek-ai」反转成「外部化 adapters/dsh」。这与 v1.3 1.4 的判断一致，但**工作量比 v1.3 估计的更小**，因为替身不是要新建的，而是已经跑通的。

## 六、与 v1.3 的差异与修订建议

| v1.3 表述 | 实测 | 建议 |
| --- | --- | --- |
| 16 文件 / 19 处 | 10 处 / 8 文件（+5 处注释） | 改为「8 文件 10 处 import + 11 个宿主服务」双口径 |
| cordis 14 文件 / 38 处 | 0 处代码引用，1 处注释，patch 只剩 1 条 insert | 删除「cordis 大面积耦合」的判断；改为「cordis 语义残留（apply/inject/effect）」 |
| peerDependencies 8 个 | 9 个（漏 `@deepseek-ai/dsh-llm`） | 更正为 9 |
| 3 个 shim 待提升 | 已可用且已实测跑通独立模式 | M1 工期可按「提升」而非「新建」估算 |
| 3.4 节「迁移唯一不能省略的清单」只列文件 | 缺服务级清单 | 把本文件第三节并入 3.4 |

## 七、验收口径（可直接用于 M1 门禁）

| 编号 | 断言 | 验证命令 |
| --- | --- | --- |
| C1 | `src/` 除 `adapters/dsh/` 外无 `@deepseek-ai/*` 值导入 | `grep -rn "from '@deepseek-ai" dsh-pet/src --include=*.ts \| grep -v adapters/dsh` 输出为空 |
| C2 | 除 `adapters/dsh/` 外无 `ctx.` 直接取用宿主服务 | 以 `core/host-api` 的接口类型替代 `ctx`，靠 `tsc --noEmit` 编译失败来兜底 |
| C3 | 干净机器不装 DSH 可启动 | 新 Windows 用户下 `pnpm run standalone` 与 `pnpm run start:desktop` 均可跑 |
| C4 | `pnpm ls @deepseek-ai --depth 0` 为空或全为 optional | 依赖 manifest 检查 |