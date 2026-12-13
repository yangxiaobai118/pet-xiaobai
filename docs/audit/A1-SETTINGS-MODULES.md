# A1 设置页脚本改造：真模块（提案 + 进度）

> 出自 `UI-THEME.md` 第七节的 A1：「把 `src/standalone/settings-page/script/*.ts` 从『模板字符串拼页面 JS』
> 改成真模块，由 tsdown 打成单个 `settings.js`」。本文件记现状、切法、验证方式与进度。
> 分支 `independent-main`，起点提交 `f024566`。

## 一、现状（2026-12-13 摸底）

| 项 | 数字 |
| --- | --- |
| 模块数 | **19** 个（`script/*.ts`，另有 3 个测试文件） |
| 代码行数 | **5233** 行（其中生产代码 ≈ 4800） |
| 服务端插值 | **16 处**，全在 `core.ts`（10）、`globals.ts`（4）、`avatar.ts`（2） |
| 装配方式 | `settings-page.ts` 把 19 段字符串 `join('\n')`，包一层 `(function () { … boot(); })();` |
| 消费点 | `standalone/server/listener.ts`、`app/router.ts` 各一处（`/standalone-ai/settings.js`） |
| 现有测试 | `settings.test.ts`（vm + 手写假 DOM 跑整段字符串）、`avatar/memory-card/motion-card/translate.test.ts`（正则断言） |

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

| 步骤 | 状态 | 证据 |
| --- | --- | --- |
| ① 启动数据口 + 公共层真模块 `app/core.ts` | ✅ | `app/core.ts` + `app/core.test.ts`（6 条单测：令牌一次性 / `make` 属性与子节点 / 状态行 / 外观回退 / 密码眼睛 / `callApi` 403-429-普通失败） |
| ② 覆盖层 `app/overlay.ts`（`createSelect` / `openSelectMenu` / `confirmDialog`） | ✅ | 299 行迁完；`widgets.test.ts` 里 4 条用例覆盖：点开菜单→选中回写→收起、单候选禁用、`setValue` 不回调、确认框 true/false |
| ③ 控件层 `app/widgets.ts`（field/text/number/select/toggle/card/button/tab + 文案与数值助手） | ✅ | 136 行迁完；`widgets.test.ts` 另 6 条用例。`app/dom.ts` 取消——`make`/`byId` 本来就该留在 core |
| ④ 测试地基 `app/testing/fake-dom.ts` | ✅（额外） | 可复用的最小假 DOM（节点/属性/classList/事件/定位/querySelectorAll），`core.test.ts` 仍用它自己那份（后续统一） |
| ⑤ 十三个叶子面板（avatar / autostart / model-picker / history / memory / dash / overview / pet-card / pet-pack / pets / globals / ai / plugin-host） | ⬜ | 逐个迁，每个配一条真单测 |
| ⑥ 三个大面板（assistant 993 / mcp 682 / boot 198）+ 入口 `app/index.ts` | ⬜ | |
| ⑦ tsdown entry + 服务端读产物 + 删旧路径 | ⬜ | 切换前先拍九分区 × 四外观基线图 |
| ⑧ `settings.test.ts` 迁移 | ⬜ | |

> 旧的 `script/*.ts` 在 ⑦ 之前**一行都不删**：迁移期两套并存，页面只跑旧的那套，新模块由 `tsc` 与单测覆盖。
> 这样任何一步中断，页面都还是能用的。
