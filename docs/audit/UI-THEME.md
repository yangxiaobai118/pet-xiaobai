# 外观主题（四套可切换）—— 方案与进度

> 状态：**M1 已收口并实测；M2 已提交、未打包；M3 剩「打包版复测 + 玻璃掉帧读数」**。
> 决策来自 2026-12-13 的对话，实施前先读这一页；**干活的现状、验收命令与坑看 `UI-THEME-HANDOFF.md`**。
> 关联：`docs/audit/PANEL-IA.md`（信息架构）、`src/standalone/settings-page/style.ts`（设置页样式）、
> `src/shared/menu/css.ts`（右键菜单样式）。

## 一、目标（已与用户确认）

1. **四套外观**：经典（默认，= 现状）/ macOS 系统设置 / 液态玻璃 / iOS 列表。
2. **两处生效**：独立应用的设置页（`/standalone-ai/`）+ 桌宠右键菜单（含悬浮提示）。
3. **一处切换**：设置页「设置 → 外观」卡；**右键菜单也加「外观 ▸」子菜单**（四选一，随手换）。
4. 设置页里的**对话面板跟主题走**（它复用同一组 `--dsw-*` 令牌）。
5. **只动外观**：模型页的 DOM、表单字段、保存逻辑与测试断言一律不碰（视觉会随主题变）。
6. 升级后默认仍是「经典」——不会突然变样。

## 二、做法：一个属性 + 令牌覆盖（不重写布局）

设置页的 `:root` 里其实已经写死了整套 `--dsw-*` 令牌的值（[style.ts](../src/standalone/settings-page/style.ts)），
所以换肤不需要重构那 235 行布局：

- 主题 = `[data-appearance="macos|glass|ios"]` 下**覆盖同名令牌**（颜色/圆角/阴影/字体），
  再加少量结构性覆盖（侧栏分组、行高、卡片阴影、主按钮配色）。
- 属性挂在 `<html>`（设置页）与右键菜单根节点 `.pet-xiaobai-menu`（浮层）上：
  - 设置页：`<html data-appearance="…">`，由服务端拼进 HTML（**首屏不闪**）；
  - 菜单：渲染菜单时把配置值写成根节点的 `data-appearance`，只影响自家节点、不污染宿主页面。
- 经典主题 = **零覆盖**（一条规则都不加），因此"经典和现在一模一样"是结构性保证，不是靠对齐像素。

## 三、四套主题的规格

| | 经典（默认） | macOS 系统设置 | 液态玻璃 | iOS 列表 |
| --- | --- | --- | --- | --- |
| 页面底 | `#f9fafb` | `#f5f5f7` | 三色径向渐变 + 半透明层 | `#f2f2f7` |
| 卡片 | 白 / 1px `#00000029` / r16 | 白 / 0.5px / r12 / 阴影 `0 1px 2px` | `#ffffff5e` + `blur(18px) saturate(170%)` + 内高光 / r20 | 白 / 无边框 / r10，组间 22px |
| 侧栏 | 白 + 右边框 | `#ececee`，选中项白底 + 微阴影 | 半透明 + `blur(20px)` | `#f2f2f7`，选中项浅蓝底 |
| 顶栏 | 白 | `#f5f5f7`（与页面同色） | 半透明 + 模糊 | `#f2f2f7` |
| 主按钮 | 近黑 `#0f1115` | `#0071e3` | `#0a84ff` | `#007aff` |
| 强调色 | `#3b82f6` | `#0071e3` | `#0a84ff` | `#007aff` |
| 圆角 | 4/8/12/16 | 7/10/12/16 | 10/14/20/24 | 8/10/10/14 |
| 菜单面板 | 白 98% / r8 / 阴影 `0 8px 28px` | `#f6f6f6f2` + `blur(24px)` / r10 | `#ffffff70` + `blur(22px)` / r16 + 内高光 | 白 97% / r14 / 大阴影 |
| 菜单行 | hover `rgba(43,99,255,.14)` | hover 纯 `#0071e3` + 白字 | hover `#ffffffb3` | 行高 15px 字号、r10、hover 浅蓝 |

玻璃主题的降级：`@supports not (backdrop-filter:…)` 时整体退成高不透明度纯色（`#ffffffd9` / `#ffffffee`），
不会出现"半透明但没模糊"的脏效果。

## 四、配置与持久化

- 新增 `main.appearance: 'classic' | 'macos' | 'glass' | 'ios'`，默认 `classic`，写进 `main-config.jsonc`。
- 校验：沿用 `src/host/config/validate.ts` 的逐字段校验口径（非法值回退 `classic` 并告警）。
- 切换：设置页「外观」卡即时预览（只改 `documentElement.dataset.appearance`）+「保存」走现有 `PUT /config`；
  右键「外观 ▸」四选一 → 走同一个写接口（与其它菜单动作同一条链路）。
- **不用 localStorage**：`settings.test.ts` 明令禁止（`assert.doesNotMatch(settingsScript, /localStorage|.../)`），
  主题只走配置文件——这同时满足"重启后仍然生效"。

## 五、里程碑与验收

| 里程碑 | 内容 | 验收 |
| --- | --- | --- |
| **M1** | `shared/appearance.ts` + 三套主题 CSS 块（设置页 + 菜单）+ `main.appearance` 配置 + 服务端注入 + 「外观」卡 + 右键「外观 ▸」 | 四套可切换、可保存；**经典与现在逐像素一致**（叠图对比：0 差异）；`gate.sh` 11 项绿 |
| **M2** | iOS / macOS 主题细节打磨（行高、分隔线缩进、侧栏分组）+ 对话面板跟主题 | 同上 + 助理/模型/聊天三页截图 |
| **M3** | 液态玻璃（含 `@supports` 降级）+ 菜单三套主题 + 打包版实测 | `E:\verify` 里实点四套 + 菜单变形；掉帧 ≤ 当前基线 —— 实测玻璃下 163.8 fps（基线 164.4），达标 |

截图工具：`node scripts/dev/settings-shot.mjs --tab dash --appearance macos --out shots/theme-macos.png`
（`--appearance` 参数在 M1 里加）。

## 六、门禁与硬约束（改这个之前先读）

- CSP：`default-src 'none'; style-src 'self'`，**不许内联样式/脚本**，样式只能来自同源 `.css`（`settingsStyle` 字符串由宿主 serve）；
- `settings.test.ts` 现有断言必须继续绿：禁 `innerHTML`、禁 `localStorage`、`focus-visible` 焦点环、`.rowItem.wrapRow`；
- 主题不得改任何 DOM 结构以外的行为；菜单的"固定浅色调色板、不读宿主变量"约定继续遵守（四套主题都是浅色）；
- 新增 CSS 只能放在 `style.ts` / `menu/css.ts` 里，不新开第三方 CSS 管线（本项目没有 Tailwind/postcss）。

## 七、架构改造（后置，另开里程碑）

现状痛点与三步方案见对话记录，摘要：

- **A1（半天，0 视觉变化）**：把 `src/standalone/settings-page/script/*.ts` 从"模板字符串拼页面 JS"改成**真模块**，
  由 tsdown 打成单个 `settings.js`——立刻获得类型检查、import 复用、真实单测（不再手写假 DOM 跑 vm），
  `base is not defined` 那类只有运行时才炸的 bug 在 `tsc` 阶段就死。
- **A2（2–3 天）**：抽 `src/shared/ui/`（令牌层 + `Card/RowItem/Field/Button/Select/Switch/Banner`）+ 面板注册表，
  去掉手写 `renderXxx()` 串联与全局脏标记；四套主题的令牌层随之整体搬家（不会白做）。
- **A3（3–5 天，可选）**：独立应用设置页整体迁到 React，复用 `src/client/settings/**`（60+ 组件、8 语言），
  与 `chat-panel` 合一个 bundle（只打一份 React）——之后「网页侧设置」与「独立应用设置」是同一套组件、两套外壳。

## 八、M1 收尾施工清单（下一个会话照着做，改动点已全部定位）

已完成并提交（`f59dc90` 方案 + 三套 CSS、`6c8f88d` 配置与设置页接线）：`main.appearance` 全链路、
设置页「外观」卡、四套主题 CSS（设置页 + 菜单）。**剩右键「外观 ▸」子菜单**，按下面 7 步（选方案 A：复用 `PUT /config`，不新增端点、不动 openapi）：

| # | 文件 | 改什么 |
| --- | --- | --- |
| 1 | `src/shared/types.ts` | `Pet` 接口加 `appearance?: Appearance`（类型从 `shared/appearance.ts` 导入） |
| 2 | `src/shared/config.ts` | `flattenConfigPets()` 返回值加 `appearance: conf.appearance as Appearance \| undefined`（条目级字段，与 `physics/font` 同类，必须拍平出来） |
| 3 | `src/shared/menu/types.ts` | action 联合加 `'set-appearance'`；`MenuLeaf` 加 `appearance?: Appearance`；`MenuBranchId` 加 `'appearance'` |
| 4 | `src/shared/menu/catalog.ts` | `MENU_ORDER` 在 `'display'` 前插 `'appearance'`；`MENU_LABELS` 加 `appearance: '外观'` |
| 5 | `src/client/pet/card/entry.ts`（`openMenu` 的 `tail` 数组，约 L410） | 在 `displayMenuBranch()` 前插 `appearanceMenuBranch(cfgRef.current.appearance)`；新函数出四个叶子：`{ label: APPEARANCE_LABELS[x], action: 'set-appearance', appearance: x, hint: x === 当前 ? '当前' : undefined }` |
| 6 | `src/client/pet/menu-actions.ts`（与 `set-display` 分支并列，约 L194） | 新分支：先 `GET /config` 拿 `main.pets`（**不能直接拿拍平后的 pets**，否则会把文件宠物当 main 写回），再 `PUT /config { pets, appearance }`；失败只 `deps.warn` 不抛 |
| 7 | 菜单挂载处（`shared/menu.ts` 只做 re-export，实现在 `shared/menu/*`） | 给菜单根节点写 `el.dataset.appearance = 当前外观`——`f59dc90` 里的 `[data-appearance=…] .pet-xiaobai-menu-*` 规则就等这个属性 |
| 8 | 测试 | `host/config/validate.test.ts` 加三例（`macos` 合法 / `nope` 非法 / `1` 非法）；`client/pet/menu-actions.test.ts` 加一条（点 `set-appearance` 后 `PUT /config` 体里带新值）；`src/standalone/settings.test.ts` 若断言 `PUT /config` 体则补 `appearance: 'classic'` |
| 9 | 开发工具 | `scripts/dev/settings-shot.mjs` 加 `--appearance <name>`（写进临时数据根的 `main-config.jsonc`），拍四套 × 首页/助理/模型 |

验收：`pnpm run format && node scripts/check-secrets.mjs --all` 后跑
`typecheck / lint / format:check / check:cycles / check:runtime / check:openapi / check:i18n / test / test:scripts / bundle`
全绿（PowerShell 5.1 不支持 `&&`，用 `foreach` + `$LASTEXITCODE`），再 `pnpm run dist` 覆盖 `E:\verify`（保留 `data/`）实点四套 + 菜单四套。

## 九、当前进度

- [x] `src/shared/appearance.ts`：`APPEARANCES` / `DEFAULT_APPEARANCE` / `APPEARANCE_LABELS` / `isAppearance` / `normalizeAppearance`（`f59dc90`）
- [x] `style.ts`：`[data-appearance=macos|glass|ios]` 令牌与结构覆盖（经典零覆盖）
- [x] `menu/css.ts`：三套菜单主题 + 玻璃无 `backdrop-filter` 时的纯色降级（`4bcf271`，含单测）
- [x] 配置字段 `main.appearance` + 校验 + `/config` 透传（`6c8f88d`）
- [x] 服务端注入 `<html data-appearance>`（`ca11cd2`；standalone 与 app router 两个入口）
- [x] 设置页「外观」卡（即时预览 + 保存）（`6c8f88d`）
- [x] 右键「外观 ▸」子菜单（catalog + action + 桌面 Helper parity）（`0d00baa`）
- [x] `settings-shot.mjs --appearance`（四套 × 首页/聊天/助理/模型）
- [x] 四套主题截图对比 + `gate.sh` 11 项全绿
- [x] M2 的 CSS 打磨（`4308b72`：iOS 分组与分隔线缩进、macOS 侧栏分组、三个面板令牌跟主题）
- [x] M2 之后的打包版实测（`pnpm run dist` → 覆盖 `E:\verify`，保留 `data/` → 四套外观 + 四套菜单）：
      每套都验过「点 chip 即时预览 → 保存 → `main-config.jsonc` 落盘 → 服务端直出的 `<html data-appearance>`
      已是新值」；截图 `shots/pkg-settings-*.png`、`shots/theme-menu-*.png`
- [x] M3 掉帧读数（液态玻璃）：空闲 **164.6** fps、菜单展开 **163.8** fps（各 30 样本，min 159 / max 165），
      基线 164.4（165 Hz 屏）→ 比基线低 0.4%，**无掉帧**；门槛 60 fps 仍有 2.7 倍余量
- [x] M1 遗留严格项：经典主题叠图基线——与 `f59dc90^`（`34588d7`）构建逐像素对比：`dash` 0 差异、
      `pets` 第 1/2 屏 0 差异、第 3 屏仅「宠物包目录」那行随机临时目录名不同（1618 px，0.087%）。
      结构侧 `[data-appearance=classic]` 仍为 **0 条**

> 外观这条线（M1/M2/M3）已全部收口。详细证据、命令与踩过的坑见 `UI-THEME-HANDOFF.md` 第六节。
