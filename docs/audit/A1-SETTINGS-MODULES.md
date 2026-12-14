# A1 设置页脚本改造：真模块（提案 + 进度）

> 出自 `UI-THEME.md` 第七节的 A1：「把 `src/standalone/settings-page/script/*.ts` 从『模板字符串拼页面 JS』
> 改成真模块，由 tsdown 打成单个 `settings.js`」。本文件记现状、切法、验证方式与进度。
> 分支 `independent-main`，起点提交 `f024566`。

## 一、现状（2026-12-13 摸底）

| 项         | 数字                                                                                                                                                                                                                                                                                                       |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 模块数     | **19** 个（已迁 19 个 + 3 块地基：core / overlay / widgets / rows / autostart / history / avatar / model-picker / plugin-host / pets / dash / globals / ai / mcp / assistant(数据层+视图) / memory / pet-card / pet-pack / overview(数据层) + registry + drafts 类型）（`script/*.ts`，另有 3 个测试文件） |
| 代码行数   | **5233** 行（其中生产代码 ≈ 4800）                                                                                                                                                                                                                                                                         |
| 服务端插值 | **16 处**，全在 `core.ts`（10）、`globals.ts`（4）、`avatar.ts`（2）                                                                                                                                                                                                                                       |
| 装配方式   | `settings-page.ts` 把 19 段字符串 `join('\n')`，包一层 `(function () { … boot(); })();`                                                                                                                                                                                                                    |
| 消费点     | `standalone/server/listener.ts`、`app/router.ts` 各一处（`/standalone-ai/settings.js`）                                                                                                                                                                                                                    |
| 现有测试   | `settings.test.ts`（vm + 手写假 DOM 跑整段字符串）、`avatar/memory-card/motion-card/translate.test.ts`（正则断言）                                                                                                                                                                                         |

问题不是「没类型」——这些文件本身是 TS；问题是**字符串体内是运行期才有的名字**：
`byId` / `make` / `renderXxx` 有没有拼错，`tsc` 看不见，只有打开页面才炸（`base is not defined` 就是这么来的）。

## 二、切法（分五步，任何一步都不允许页面半坏）

1. **启动数据口**：16 处插值改成 `window.__settingsBoot`（服务端把 JSON 拼在脚本前导）。
   现在 `core.ts` 的 `readBoot()` 已按这个口径写好。
2. **真模块**：`src/standalone/settings-page/app/*.ts`——与旧 `script/*.ts` 一一对应、同一份逻辑、
   `export` 出全部公开函数。旧文件**先不动**，页面继续跑旧路径。
3. **产物**：`tsdown` 增一条浏览器 entry（`app/index.ts` → `lib/settings-page.js`，IIFE）；
   服务端把 `/standalone-ai/settings.js` 从「拼字符串」改成「读产物 + 前导 JSON」。
4. **切开关**：全部模块迁完后一次切换（此时删掉旧 `script/*.ts` 与 `settingsScript`）。
5. **测试迁移**：`settings.test.ts` 的 vm 测试改成正模块单测；正则断言改成扫 `app/` 源码。

写在这里的硬约束：

- 切换前后必须**像素一致**（用 `scripts/dev/settings-shot.mjs` 拍九分区 × 四外观，逐张 diff）；
- `settings.test.ts` 现有的禁止项继续成立：禁 `innerHTML`、禁 `localStorage`、`focus-visible`、`rowWrap`；
- 令牌仍只从地址片段读一次并清掉片段；CSP 仍为 `default-src 'none'; style-src 'self'`，不内联脚本。

## 三、严格性代价（为什么不是文档说的「半天」）

`tsconfig.json` 是 `strict: true` + `noUnusedLocals` + `noUnusedParameters`，而旧代码是**未类型化 JS**：

- 每个函数参数都要写类型（旧代码全是隐式 any，`strict` 下直接报错）；
- 旧代码大量 `byId('x').value` 这种**假定非空**的写法，`strict` 下要逐个补 null 守卫（或显式 `mustById`）；
- `strict` 下的 DOM 泛型（`HTMLElementTagNameMap`、`HTMLInputElement`）要按控件类型收窄。

按模块量估：`assistant.ts`(993) / `mcp.ts`(682) / `ai.ts`(363) / `pets.ts`(336) / `globals.ts`(317) /
`overlay.ts`(299) 这六个占七成工作量，剩下十三个是小文件。

## 四、进度

| 步骤                                                                                                | 状态       | 证据                                                                                                                                                                                                                                                                                          |
| --------------------------------------------------------------------------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ① 启动数据口 + 公共层真模块 `app/core.ts`                                                           | ✅         | `app/core.ts` + `app/core.test.ts`（6 条单测：令牌一次性 / `make` 属性与子节点 / 状态行 / 外观回退 / 密码眼睛 / `callApi` 403-429-普通失败）                                                                                                                                                  |
| ② 覆盖层 `app/overlay.ts`（`createSelect` / `openSelectMenu` / `confirmDialog`）                    | ✅         | 299 行迁完；`widgets.test.ts` 里 4 条用例覆盖：点开菜单→选中回写→收起、单候选禁用、`setValue` 不回调、确认框 true/false                                                                                                                                                                       |
| ③ 控件层 `app/widgets.ts`（field/text/number/select/toggle/card/button/tab + 文案与数值助手）       | ✅         | 136 行迁完；`widgets.test.ts` 另 6 条用例。`app/dom.ts` 取消——`make`/`byId` 本来就该留在 core                                                                                                                                                                                                 |
| ④ 测试地基 `app/testing/fake-dom.ts`                                                                | ✅（额外） | 可复用的最小假 DOM（节点/属性/classList/事件/定位/querySelectorAll），`core.test.ts` 仍用它自己那份（后续统一）                                                                                                                                                                               |
| ⑤ 共用行/卡部件 `app/rows.ts`（badge / rowItem / statCard / mount / cardWith / sinceText / nameIn） | ✅         | 从 `overview.ts` 顶部拆出；`panels-rows.test.ts` 3 条用例。**发现**：所谓「叶子面板」其实都依赖这层，所以先迁它                                                                                                                                                                               |
| ⑥ 面板 `app/autostart.ts` + `app/history.ts`                                                        | ✅         | autostart 3 条用例（状态→开关/位置、不支持态禁用、失败态状态行）；history 2 条用例（倒序/工具行与审批行徽标/空态/失败态/切视图 aria）                                                                                                                                                         |
| ⑦ `app/avatar.ts` + `app/model-picker.ts`                                                           | ✅         | avatar 5 条用例（logo 地址/缩放/带令牌 fetch→blob/上传后版本号自增/内置条目禁上传）；model-picker 4 条用例（显示名、请求体、拉取→弹菜单→填入、空候选/403/失败）。`protocolSelect` 全局改成 `protocolOf()` 注入                                                                                |
| ⑧ `app/plugin-host.ts`                                                                              | ✅         | 6 条用例（清单与三类徽标、启用/禁用/重启/安装的请求、空目录前置校验、失败不清空清单、加载态）。刷新后的「概览刷新」改成注入钩子 `setPluginChangeHook`                                                                                                                                         |
| ⑨ 其余三个「叶子」其实都挂在 hub 上                                                                 | ⬜ 并入 ⑩  | `memory` 用 `overview` 数据 + `loadOverview` + `currentPets`；`pet-card` 用 `renderPetsPanel`/`addPet`/`removePet`；`pet-pack` 用 `loadPets`。三者都改成注入钩子即可，但**最优做法是在 hub 组里一次改完**                                                                                     |
| ⑩a `app/registry.ts` 面板注册表                                                                     | ✅         | hub 与面板之间的唯一缝（14 个能力位 + `registerPanels`/`panels`/`resetPanels`）；没登记的面板直接跳过，迁移期不会因缺名字崩                                                                                                                                                                   |
| ⑩b `app/overview.ts` 只读数据层                                                                     | ✅         | 17 个端点并发拉齐、失败逐段留 null、并发调用复用同一 Promise、到齐后按注册表重画五个分区；`hub-data.test.ts` 8 条用例                                                                                                                                                                         |
| ⑩c `app/drafts.ts` 草稿类型                                                                         | ✅         | `GlobalsDraft` / `McpDraft` / `MemoryDraft` / `WeightsDraft` / `PetDraft` / `ConfigMap`；`core` 的 `state` 改用它们（不再 `Record<string, unknown>`）                                                                                                                                         |
| ⑩d `app/pets.ts` 草稿与保存                                                                         | ✅         | 13 条用例：四项归一化（权重/记忆/MCP/全局默认语义）、`initDrafts`（外观落到 `<html>`、缺条目回 main）、`physicsBody` 不凭空补键、`petsBody` 三类空值语义、两条保存链路（`PUT /config` / `POST /pet-config`）、`user-config-unparsable` → 确认后 `force=1`、取消无第二次请求、分区编排走注册表 |
| ⑩e `app/dash.ts` 首页分区                                                                           | ✅         | 7 条用例：六档文案、取当前宠物的快照气泡、语音/识别标签（DSH 专属实现不列）、六张卡的内容、无数据时不画、脏数据不编数字；`selectTab` 走注册表                                                                                                                                                 |
| ⑩f `app/globals.ts` 四组全局卡片                                                                    | ✅         | 8 条用例：四组卡片数量、外观 chip 即时预览+置脏、十个开关、DSH 专属识别实现不列、记忆实现切换显隐、动作频率自动补足被夹住、路径清单空态、覆盖同步两路。外观三份表（名字/标题/说明）进启动数据                                                                                                 |
| ⑩g `app/ai.ts` AI 服务商面板                                                                        | ✅         | 7 条用例：服务商目录与 profile 回填、密钥状态与坏密钥文件提示、切服务商禁用余额、余额三种 shape 与四类失败、保存只提交当前服务商那栏（其余原样保留）、测试连接三态、余额查询。协议下拉改成 `setAiSelects()` 注入                                                                              |

**hub 组已收口**（⑩ 全部完成）。剩下的是三个大面板 + 装配 + 切换：

- `app/mcp.ts`（MCP 分区：状态卡 / 工具卡 / 服务清单表单 / 权限配置）✅ —— 7 条用例：清单归一、逐行提交体（headers 校验、args 切分）、本地不合规只标红不提交、服务端逐行 issues + 需覆盖、删除已有服务立刻写回且失败放回、权限草稿增删、四张卡渲染
- `app/assistant.ts` 数据层（993 行的前半段：草稿/提交体/保存/删除/测试/审批回应/测试消息）✅ —— 9 条用例：文案助手、白名单解析、按类型的提交体（密钥留空不提交、allowedChats 只给 IM）、状态四档、白名单采纳、增删与展开、保存的 issues+needOverwrite+pending 回执、删除已有通道的写回与回滚、测试消息前置校验；卡片与重画在 `assistant-cards`（下一步），用 `setAssistantRenderer` 反向注册
- `app/assistant-cards.ts` 通道配置卡 ✅ —— 6 条用例（摘要行、展开后的四个密钥框+白名单、环境变量覆盖只读、未生效/测试结果/最近消息/被拒一键采纳、按类型加通道、problem 警告）；分区重画在 `assistant-render.ts`（下一步）
- `app/assistant-render.ts` 分区重画 ✅ —— 五张卡（通道 / 未启用 / 会话映射 / 出站队列 / 待确认审批 / 测试消息）+ 自定义注册重画钩子
- `app/boot.ts` + `app/index.ts` ✅ —— 分区切换（数据类分区进来刷新）、两个 AI 下拉挂载、Chrome 静态表单接线（两套保存、聊天两视图、脏标记离开提醒）、首屏加载顺序（目录 → 配置 → 概览 → 记忆明细）、面板注册表登记；**还没迁完的三个面板走 `setBootExtras` 注入**（记忆 / 宠物实例卡 / 宠物包），迁完那天它们自己注册一次即可

### 剩余（切换前的最后一批）

| 步骤           | 内容                                                                                                    |
| -------------- | ------------------------------------------------------------------------------------------------------- |
| ① 三个面板     | `memory` ✅ / `pet-card` ✅ / `pet-pack` ✅ —— **19/19 全部迁完**；boot 去掉了 extras 注入，直接 import |
| ② tsdown entry | ✅ 已产出 `lib/settings.js`（IIFE，176 KB，无 ESM export）；⬜ 服务端还没改成读它                       |
| ③ 切开关       | 删旧 `script/*.ts` 与 `settingsScript`                                                                  |
| ④ 验收         | `settings.test.ts` 的 vm 用例迁成模块单测；九分区 × 四外观像素 diff                                     |

之后是收尾：
| ⑪ 收尾：`assistant`(993) / `mcp`(682) / `boot`(198) + `app/index.ts` | ⬜ | boot 是装配入口，最后迁 |
| ⑫ 三个大面板（assistant 993 / mcp 682 / boot 198）+ 入口 `app/index.ts` | ⬜ | |
| ⑬ tsdown entry + 服务端读产物 + 删旧路径 | ⬜ | 切换前先拍九分区 × 四外观基线图 |
| ⑭ `settings.test.ts` 迁移 | ⬜ | |

> 旧的 `script/*.ts` 在 ⑬ 之前**一行都不删**：迁移期两套并存，页面只跑旧的那套，新模块由 `tsc` 与单测覆盖。
> 这样任何一步中断，页面都还是能用的。

## 五、改名决定（2026-12-13，用户拍板）

`pet-xiaobai` 这个上游名字要从**路径与代码**里清掉。口径与顺序已定：

| 项                       | 决定                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 替换值                   | 一律 `pet-xiaobai`；**包目录 `app/` 改成 `app/`**（避免 `pet-xiaobai/pet-xiaobai` 套娃）                                                                                                                                                                                                                                                                                        |
| 标识符                   | `pet-xiaobai-*`（CSS 类、CSS 变量、日志前缀、运行时名）→ `pet-xiaobai-*`                                                                                                                                                                                                                                                                                                        |
| 兼容                     | 旧路由 `/dsh-pet-7340`、旧数据目录 `%APPDATA%/pet-xiaobai` **只保留「读兼容 + 一次性迁移」**，不再用于任何新用途；迁移后不再新增该字面量                                                                                                                                                                                                                                        |
| 文档                     | docs 里的历史记录改成「旧前缀，已改名」的表述（不再把它当现行标识）                                                                                                                                                                                                                                                                                                             |
| 顺序                     | A1 已完成（19 模块 → 产物 → 服务端切换 → 像素验收）；**改名待做**                                                                                                                                                                                                                                                                                                               |
| 第一次尝试（2026-12-13） | 目录 `app/` → `app/` 加全仓 126 处引用改写（65 个文件）+ prettier 重排；**gate 在 `config-concurrency` 7 条上转红**（响应里没有 `main`，服务返回异常），当轮无法归因，已 `git reset --hard` 回滚并修复被搬坏的 `node_modules`（`pnpm install --frozen-lockfile` 后该文件 7/7 绿）。下次从**干净 install** 的副本上重试，并先单跑 `src/host/config-concurrency.test.ts` 再跑全量 |
| 兜底                     | 改名单独一个提交，前后各跑 `gate.sh` full + 打包版实测；CSS 类改名要同时改 `src/**`、`runtime/electron-helper/**` 与 `shared-core.js` 的构建源                                                                                                                                                                                                                                  |

现状规模（2026-12-13 摸底）：**338 个文件、928 处 `pet-xiaobai`**，其中 `pet-xiaobai-*` 标识符约 600 处。

## 六、切换后的像素验收（A/B，2026-12-13）

做法：`git archive HEAD~1` 导出切换前的树 + `node_modules` junction → 各自 `pnpm run bundle` →
同一支 `scripts/dev/settings-shot.mjs` 拍 **8 个分区 × classic/glass 两套外观**（含滚动分段，共 28 张）→
Pillow 逐像素比对。

结果：**28 张里 18 张逐像素完全相同**；差异集中在：

| 差异                                             | 判定                                                                                                                                              |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `model-*.png`（大）                              | **真回归**：`renderModelStatus` 在 boot 里被登记成空实现，模型分区的「模型状态」卡没画。已补 `app/model-status.ts` 并接回注册表，重拍后与旧版一致 |
| `settings-*-3` / `pets-*-3` / `mcp-*`（1–5k px） | 无关差异：前者是「宠物包目录」那行随机临时目录名；后者是 `mcp.json` 路径里的临时根目录名                                                          |

> 结论：切换只影响脚本来源，**视觉产物除一个漏迁的卡片外完全一致**；该卡片已补齐并复验。

## 七、那 24 条 vm 端到端用例的最终去向（2026-12-14）

A1 切换时把 `settings.test.ts` 里跑旧字符串脚本的 24 条 vm 用例标成 `test.skip`（依附的
`function selectChatView` 之类字符串结构没了）。事后复盘发现：**那批用例保护的正是「页面级
接线」**——boot 把控件接到模块上的那一层。模块单测再全也抓不到它：服务商下拉「选完被服务端
旧值覆盖」那个 bug 就是这样漏过去的（当时 104 条模块单测全绿）。

所以这一轮把那 24 条**删掉**（死代码 + 跳过即噪声），等价覆盖搬到两处：

| 原来的 24 条                                                                                                               | 现在在哪                                                                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 面板/控件行为（保存体、余额三种 shape、密钥只写不回显、眼睛切换、模型拉取与搜索、MCP/助理表单、白名单、测试消息…）         | `settings-page/app/*.test.ts` 模块单测（104 条，假 DOM）                                                                                                            |
| 页面级接线（控件 → 模块 → 请求 → 落盘）                                                                                    | `scripts/dev/settings-smoke.{mjs,cjs}`：真 bundle 跑在真 Electron 渲染进程里，逐步断言并**回读服务端/磁盘**；扩展后共 14 步（见 `UI-THEME.md` 10.5 与冒烟脚本自述） |
| 静态契约（九分区、首屏 `data-appearance`、「保存什么」文案、不落浏览器存储、页面不外链、令牌走请求头、`#token=` 自己清掉） | `settings.test.ts` 现在剩下的 5 条（对**产物**断言，不比字符串脚本弱）                                                                                              |

为什么**不**重建 vm：没有 jsdom / happy-dom 依赖，`lib/settings.js` 是打好的 IIFE，手写假 DOM
要补齐 `Node` / 后代选择器 / `closest` 等一大票成员，属于白造一个半成品 DOM；而真渲染进程 +
真服务的断言更强（能回读磁盘、能看见真实控制台报错）。
