# 迁移映射（M0）

| 项 | 值 |
| --- | --- |
| 审计对象 | `yangxiaobai118/pet-xiaobai`，commit `7446334cdb0293a8c3889bde5f57e6da02169c69` |
| 审计日期 | 2026-12-11 |
| 切分判据 | **是否 import `@deepseek-ai/*`、是否直接取用宿主 `ctx.<service>`**——不是「在哪个目录」 |

## 一、阶段一目标结构

沿用单包（`dsh-pet/package.json` 与 `pnpm-lock.yaml` 不动），只在 `src/` 下做领域分层。

```
dsh-pet/
  src/
    app/          Electron 主进程、窗口、托盘、单实例          现 5 文件
    client/       React UI、桌宠渲染、设置中心、聊天面板        现 237 文件
    core/         agent / llm / memory / task / security      新层，由 host 拆分而来
    shared/       纯函数、类型、常量                          现 161 文件
    standalone/   独立模式入口、AI 接入、伪 ctx、设置页        现 66 文件
    runtime/      随包 helper：DPI、命中、置顶、看门狗          现 37 文件
    adapters/
      dsh/        DSH 兼容层（插件入口 + 9 个 peer shim + DSH 独有服务）
    mcp/          MCP 客户端                                  新增（M4）
  assets/          webm 115 / fonts / pic / memes / sound / config.jsonc  58 MB
  runtime/         bootstrap.mjs + electron-helper 36          现 37 文件
  scripts/         构建、打包、发布                             现 17 文件
  docs/audit/      本目录
  tests/           e2e / fixture
```

要点　与 v1.3 3.2 的差异：v1.3 把 `src/host` 整包「按依赖边界拆」，方向正确但没给出落位规则，落地时容易变成「一半 core 一半 adapter 的悬空 import」。本文件给出可执行的落位判据与逐文件清单。

## 二、顶层映射总表

| 原位置 | 目标 | 文件数 | 处置 | 依据 |
| --- | --- | --- | --- | --- |
| `dsh-pet/src/app` | `src/app` | 5 | 直接迁移，补 IPC 注册 | 桌面入口与单实例逻辑在此 |
| `dsh-pet/src/client` | `src/client` | 237 | 迁移，只改 IPC 调用层与 `ui-primitives` 引用 | UI 与 8 语言已完整，重写无收益 |
| `dsh-pet/src/host` | `src/core` + `src/adapters/dsh` | 272 | 按第三节判据拆分 | 整包搬进适配层会把核心逻辑埋进兼容层 |
| `dsh-pet/src/shared` | `src/shared` | 161 | 直接迁移 | 纯函数与类型，无宿主依赖 |
| `dsh-pet/src/standalone` | `src/standalone` → 部分提升进 `src/core` | 66 | 迁移；伪 ctx 与模型门面提升为内核 | 独立运行能力已存在且已实测可跑 |
| `dsh-pet/runtime` + 根 `runtime/` | `src/runtime` | 37 | 直接迁移，**保持 bootstrap 先分叉探测** | 顺序改了会抢单实例锁 |
| `dsh-pet/scripts` | `scripts` | 17 | 直接迁移 | 构建链不变 |
| `dsh-pet/assets` | `assets` | 115 webm | 直接迁移，补 Pet Pack 元数据 | 路径不变，asar 内读取 |
| `dsh-pet/cordis.patch.yml` | `src/adapters/dsh/` | 1 | 移动 | DSH 插件形态降为可选 |
| `platform/`（IM 接入） | —— | **0** | **不存在，删除该项** | 本 commit 全仓库无 `platform/` 目录，`telegram/discord/feishu/wechat/onebot/qqbot/dingtalk` 在 `src/**/*.ts` 零命中 |

## 三、`src/host` 272 文件的拆分判据

判据按优先级：

1. 文件 import 了 `@deepseek-ai/*` → 计划进 `adapters/dsh`，**但如果只是缺一个服务，则改造成 core 并让 adapter 提供该服务**（见第四节）。
2. 文件直接取用 `ctx.<service>`（webServer / credentials / llm / agentDefaultModel / commands / connection / effect / on / logger / emit）→ 保留在 core，但必须改为从 `core/host-api` 注入，禁止裸 `ctx: any`。
3. 其余 → core。

### 3.1 必须进 `adapters/dsh` 的（DSH 独有语义，无法在无 DSH 环境等价实现）

| 文件 | 理由 |
| --- | --- |
| `host/index.ts`（299 行） | Cordis 插件入口：`name` / `inject`（6 个服务）/ `apply(ctx)`。这是唯一必须由 DSH 调用的文件 |
| `host/plugin/session-watch.ts` | 依赖 `ctx.on('session/event')`，DSH 会话生命周期的独有事件（3 处订阅） |
| `client/app.ts` 中的 `ctx.locale` 段（第 77-81 行） | 依赖宿主 locale 服务的 `register/bind`；独立应用需本地字典容器 |
| `cordis.patch.yml` | DSH bundle patch 清单 |

### 3.2 先改造再进 core 的（当前靠 shim 或裸 ctx，改造后不再依赖 DSH）

| 文件 | 现状耦合 | 改造后 |
| --- | --- | --- |
| `host/chat.ts` | 值导入 `@deepseek-ai/dsh-llm` 4 个符号 | 用 core 的消息工厂（`standalone/shims/dsh-llm.ts` 已是等价实现） |
| `host/whisper.ts` | 同上 3 个符号 | 同上 |
| `host/plugin/setup.ts` | `resolveDshHome()` | 用 core 路径服务；默认根改 `%APPDATA%/independent-ai-pet` |
| `host/plugin/balance-poll.ts` | `credentialRef()` + `ctx.credentials.resolve` | core 凭据服务 |
| `host/index.ts:149` | `ctx.credentials.resolve` | 同上（该行随入口一起进 adapter，但逻辑下沉 core） |
| `client/app.ts:40`、`command-faces.ts:9`、`chat/runtime.ts:8` | `@deepseek-ai/dsh-client-ui-primitives` 的 `require` 与 3 个类型导入 | 本地组件层 + 本地类型；独立应用不能指望宿主注入 |

### 3.3 直接进 core 的（按子域，实测文件数）

| 子域 | 现状路径 | 文件数 | 目标 |
| --- | --- | --- | --- |
| HTTP 路由（23 个域） | `host/routes/` | 49 | `core/http`（含 `routes/config/` 7 文件） |
| 插件装配 | `host/plugin/` | 41 | 拆为 `core/lifecycle`（loops、lifecycle、todo-reminders）+ `adapters/dsh`（session-watch） |
| 余额 | `host/balance/` | 9 | `core/balance`（注意：这依赖 GPL 风险，见 RISK-REGISTER R-01） |
| 语音 | `host/voice/` | 25 | `core/voice` |
| 待办 | `host/todo/` | 5 | `core/task` |
| 笔记 | `host/note/` | 4 | `core/note` |
| 记忆 | `host/memory/` | 2 | `core/memory`（powercontext 接入） |
| 其余 host 顶层 | `host/*.ts` | 剩余 | `core/*`：chat、whisper、config、log-file、model-selection、paths、http、helper 等 |
| 桌宠渲染 | `client/pet/` | 76 | `client/pet`（不动） |
| 设置中心 | `client/settings/` | 87 | `client/settings`（不动） |
| 聊天面板 | `client/chat/` | 34 | `client/chat`（不动） |

## 四、`src/standalone` 的提升清单（M1 的动作）

这一层是 M1 的核心资产，**不是要新建的东西**：

| 现有文件 | 提升为 | 动作 |
| --- | --- | --- |
| `standalone/context.ts`（伪 ctx，196 行） | `core/host-api/context.ts` | 提为唯一实现；host 与 client 也走它 |
| `standalone/llm-facade.ts` | `core/llm/facade.ts` | 提为 `llm` 服务默认实现 |
| `standalone/services.ts`（4 家服务商） | `core/llm/services.ts` | 与 `host/balance/providers/*` 合并去重 |
| `standalone/ai-transport.ts` + `ai-provider/`（10 文件） | `core/llm/transport/` | 保持协议分支（openai-compatible / anthropic） |
| `standalone/shims/{dsh-llm,dsh-credentials,dsh-home-paths}.ts` | `src/adapters/dsh/shims/` | 移入适配层；core 不再需要它们 |
| `standalone/server/*`（5 文件） | `core/http/server/` | 独立 HTTP 边界 |
| `standalone/logger.ts` + `host/log-file.ts` | `core/log/` | 两者合并为唯一 logger |
| `standalone/settings-page*`（含 `script/` 13 文件） | `client/settings-app/` | 独立设置页与聊天挂载 |

## 五、迁移顺序（与 M1–M3 对齐）

| 阶段 | 动作 | 完成判据 |
| --- | --- | --- |
| M1-a | `standalone/context.ts` → `core/host-api`，host 侧 `ctx: any` 换成接口类型 | `tsc --noEmit` 通过，`grep "ctx: any"` 归零 |
| M1-b | 3 个 shim 移入 `adapters/dsh`，core 内不存在 `@deepseek-ai/*` 值导入 | DSH-COUPLING 的 C1 断言通过 |
| M1-c | 目录拆分：`host/routes` → `core/http`，`host/voice` → `core/voice` 等 | `git status` 只显示重命名（R100），`pnpm run bundle` 仍 5 入口 |
| M1-d | `client/app.ts` 的 `ui-primitives` 换成本地层 | 独立应用渲染出桌宠与设置页 |
| M2 | 模型与 Provider：合并 `host/balance/providers` 与 `standalone/services`，密钥入 safeStorage | 可配置模型并完成对话；8 语言不退化 |
| M3 | Agent Runtime：会话/工具循环/取消/审批/注入防护 | 六条硬规则可演示 |

## 六、禁止动作清单

1. 不整体搬运 `src/host` 进 `adapters/dsh`（会把 272 个文件的核心逻辑埋进兼容层）。
2. 不在同一提交里同时改目录结构与构建链（`tsdown.config.mjs` 的 entry 与 `electron-builder.yml` 的 files 白名单必须分开改）。
3. 不删除任何现有能力文件；DSH 相关先隔离后评估。
4. 不动 `runtime/bootstrap.mjs` 的先分叉探测顺序。
5. 不引入 pnpm workspace 多包结构（M6 前不讨论）。

## 七、验收口径

| 编号 | 断言 | 方式 |
| --- | --- | --- |
| M1 | `src/core`、`src/client`、`src/app`、`src/runtime` 中无 `@deepseek-ai/*` 值导入 | `grep -rn "from '@deepseek-ai" dsh-pet/src --include=*.ts \| grep -v adapters/dsh` 为空 |
| M2 | `adapters/dsh` 之外无 `ctx.<service>` 裸取用 | 接口类型化 + `tsc` |
| M3 | 迁移前后 `pnpm test` 用例数不减少（3246 条为基线） | 单测计数比对 |
| M4 | 目录拆分提交为纯 rename | `git diff --stat -M` 显示 100% 相似度 |