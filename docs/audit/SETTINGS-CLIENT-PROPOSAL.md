# 桌宠设置客户端方案（调研 + 设计提案）

> 2026-12-15。目标：把 `pet-xiaobai` 的设置页从「能用的控制面板」做成**像大厂客户端设置窗口**的东西。
> 本文先给可查证的参考（Apple / Microsoft / Google / IBM 与 GitHub 上的开源模板），再把它们提炼成
> 可执行规则，最后落到我们的九个分区与现有代码上，给出分期。
> 现状代码：`app/src/standalone/settings-page/{chrome,style}.ts` + `app/*.ts`（真模块）；四套外观
> `classic / macos / glass / ios` 走 `<html data-appearance>`，classic 零覆盖是硬约束。

---

## 0. 结论先行

1. **大厂设置页的共识就五条：少设置、分组、左文右控、立即生效、说清为什么。**
   我们缺的不是「更像 macOS / Windows」，而是这几条里的**保存模型混乱**、**没有关于/搜索**、**高级项全展开**。
2. **壳层不用大改**：侧栏 + 顶栏 + 单列卡片已经和 WinUI（`NavigationView` + `SettingsCard`）同构；
   要改的是**分组标题**、**卡片行结构**、**底栏保存条**、**关于折叠卡**。
3. **最值得抄的两个模板**：
   - Microsoft [`WinUI-Gallery/.../SettingsPage.xaml`](https://github.com/microsoft/WinUI-Gallery/blob/main/WinUIGallery/Pages/SettingsPage.xaml)
     （`SettingsCard` / `SettingsExpander` 的真实写法：`MaxWidth=1064`、卡片间距 4px、分组标题 `BodyStrong`）；
   - Apple 生态的 [`sindresorhus/Settings`](https://github.com/sindresorhus/Settings)（`SettingsWindowController`
     多 pane + `Settings.Container(contentWidth: 450)`，窗口标题跟当前 pane）。
4. **先做 4 件低风险的**（P0）：统一保存条（解决三个「保存」按钮分散在三个分区）、分组标题与段落间距、
   「关于」折叠卡（版本/数据目录/日志/仓库）、空状态补 CTA。预计 1–2 天，只动 `chrome.ts` / `style.ts` /
   `boot.ts` 与对应单测、冒烟断言。
5. **明令不抄**：GitHub 上一大堆「admin dashboard」模板（侧栏+表格+数据总览）不是设置页的体裁；
   设置页要的是 Apple/WinUI 那种「分组行 + 控件」，不是仪表盘。

---

## 1. 参考清单（可查证）

### 1.1 官方规范

| 来源                                           | 链接                                                                                                                                                   | 给了什么                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Apple HIG · Settings                           | <https://developer.apple.com/design/human-interface-guidelines/settings>                                                                               | 八条原则：给最好的默认值、**尽量减少设置数量**、在用户预期的地方提供、别拿设置问「本来能自动拿到」的信息、尊重系统级设置别重复、通用设置放自家设置页、任务内选项别进设置、系统设置 App 里只放极少改的项。macOS 专条：App 菜单里要有「设置…」；**禁用最小化/最大化按钮**；工具栏**不可自定义**且始终显示当前 pane；**窗口标题跟随当前 pane**；**恢复上次打开的 pane**                                                                               |
| Apple HIG 社区补充（sindresorhus）             | <https://github.com/sindresorhus/human-interface-guidelines-extras>                                                                                    | 设置窗用 `Form` + `.formStyle(.grouped)`，用 `Section` 分组；窗口不要半透明；设置窗**不要有 About/许可/更新 tab**；`gearshape` 而非 `gear`；**Esc 不关设置窗**；设置窗要出现在 Window 菜单；数字框配步进 / ↑↓ 每次 1、Option 每次 10                                                                                                                                                                                                               |
| Microsoft · Guidelines for app settings        | <https://learn.microsoft.com/en-us/windows/apps/design/app-settings/guidelines-for-app-settings>                                                       | 设置页内容**单列可滚动、max width ≈ 1000–1100 px**；分组标题用 `BodyStrong`；用 `SettingsCard` / `SettingsExpander`；**开关管二值、单选管 ≤5 互斥、下拉管多选**；**改完立即生效，不要确认按钮**；禁用控件要在 Description 里**说清为什么**；`NavigationView` 的「设置」固定在导航最底；**About 放页面最底部的 `SettingsExpander`**；主题用下拉 Light / Dark / Use system setting，并可链接 `ms-settings:colors`                                    |
| Microsoft · WinUI Gallery 的 SettingsPage.xaml | <https://github.com/microsoft/WinUI-Gallery/blob/main/WinUIGallery/Pages/SettingsPage.xaml>（[仓库](https://github.com/microsoft/WinUI-Gallery)，MIT） | 具体到数字：页头 `MaxWidth=1064`、`Margin="36,24,36,0"`；滚动区 `Padding="36,0,36,0"`；卡片栈 `MaxWidth=1064`、`Spacing=4`；分组标题 `Margin="1,30,0,6"` + `BodyStrong`；`SettingsCard` = Header + Description + HeaderIcon + 右侧动作控件（`ComboBox` / `ToggleSwitch` / 按钮组）；`SettingsExpander` = 头行动作 + 嵌套 `SettingsCard`；**About = 底部 Expander**（版本号文本可选中复制 + 可点击卡片：克隆仓库、报 bug、依赖链接、许可/隐私链接） |
| Microsoft · Windows Community Toolkit          | <https://github.com/CommunityToolkit/Windows>                                                                                                          | `SettingsCard` / `SettingsExpander` 控件本体（Header / Description / HeaderIcon / ActionIcon / IsClickEnabled / Items）                                                                                                                                                                                                                                                                                                                            |
| Microsoft · Fluent 2 / Fluent UI               | <https://fluent2.microsoft.design>、<https://github.com/microsoft/fluentui>、图标 <https://github.com/microsoft/fluentui-system-icons>（MIT）          | 命名式 token（`colorNeutralBackground1`、`colorNeutralForeground2`、`colorBrandBackground`…，按 `{类别}{属性}{变体}{状态}` 组合）；`packages/tokens` 是 token 唯一真相；图标库可直取（MIT）                                                                                                                                                                                                                                                        |
| Google Material 3（list-detail）               | <https://m3.material.io>；第三方落地分析：<https://github.com/hajisensai/Fushi/blob/main/docs/specs/2026-06-02-desktop-settings-md3-design.md>         | 桌面**两栏 list-detail**：≥720 宽走固定 **280px 导航 + 1px 分隔线 + 详情**；详情内容**限宽 760 居中**、外边距 24；**设置即时生效、没有底部确认栏**；导航面 `surfaceContainer`、详情面 `surface`                                                                                                                                                                                                                                                    |
| IBM Carbon · UI Shell                          | <https://github.com/carbon-design-system/carbon>（Apache-2.0）                                                                                         | 左侧导航面板每个状态的 token 表（`$background` / `$text-secondary` / `$background-hover` / `$background-selected` / `$border-interactive` 焦点描边）                                                                                                                                                                                                                                                                                               |

### 1.2 GitHub 上的客户端模板（可直接对照代码）

| 模板                                    | 链接                                                                                                                                                                                                                                                                                                                                                                    | 可抄的点                                                                                                                                                                                                                                                                         |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS 设置窗 Swift 包                   | <https://github.com/sindresorhus/Settings>（MIT）                                                                                                                                                                                                                                                                                                                       | `SettingsWindowController(panes:)`：每个 pane 一个「标识 + 标题 + 工具栏图标」；两种样式（工具栏 item / 分段控件）；**窗口标题 = 当前 pane 标题**（单 pane 时是「AppName Settings」）；SwiftUI 用 `Settings.Container(contentWidth: 450)` + `Settings.Section`，左边列标签右对齐 |
| macOS 应用模板（液态玻璃 + 主题）       | <https://github.com/SohrabZ/swiftui-macos-app>（MIT）                                                                                                                                                                                                                                                                                                                   | 原生 `glassEffect`（macOS 26）与旧版降级；**6 套自适应主题 + Light/Dark/System**；设置窗模态；偏好持久化                                                                                                                                                                         |
| WinUI 3 画廊                            | <https://github.com/microsoft/WinUI-Gallery>（MIT）                                                                                                                                                                                                                                                                                                                     | 见上表「SettingsPage.xaml」；另有 NavigationView 的「设置」固定底部                                                                                                                                                                                                              |
| Electron 管理模板（Vue3+Naive UI）      | <https://github.com/fengjun2022/electron-admin-template>                                                                                                                                                                                                                                                                                                                | 窗口/主题/侧栏折叠的状态持久化写法；**但它是管理台，不是设置页**，布局层面别照搬                                                                                                                                                                                                 |
| 其他设计系统（取 token 结构，不取整页） | [Primer](https://github.com/primer/react)（MIT）、[Polaris](https://github.com/Shopify/polaris)、[Spectrum](https://github.com/adobe/spectrum-css)（Apache-2.0）、[Ant Design](https://github.com/ant-design/ant-design)（MIT）、[shadcn/ui](https://github.com/shadcn-ui/ui)（MIT）、[Material Web](https://github.com/material-components/material-web)（Apache-2.0） | 都是「语义 token → 组件变量」两层；表单控件尺寸/焦点环/禁用态四件套（rest / hover / focus-visible / disabled）                                                                                                                                                                   |

> 只借模式与 token 结构，不拷代码；真要引图标用 MIT 的 `fluentui-system-icons`（比我们现在的内联 SVG 更统一，但先别换，换了 `navGlyph` 那套零覆盖会破）。

---

## 2. 从参考里提炼的十二条硬规则

1. **设置越少越好。** 每加一个开关先问：能不能给个聪明默认？（Apple）
2. **导航固定在左、单一列内容可滚动。** 桌面设置是 list-detail，不是多列仪表盘。（WinUI / MD3）
3. **内容限宽。** WinUI 给 1000–1100，MD3 给 760，Apple 给 450（内容列）。我们当前 880（classic）/720（macos）/680（ios）/860（glass）——**分区的正文宽已经够，但单行输入框占满 880 太宽，建议控件列收窄到 560–640**。
4. **分组用标题 + 间距，不靠边框。** WinUI 是 `BodyStrong` 标题 + 卡片间距 4；我们用 `.cardTitle`+`.cardHint`，缺「组」这一层。
5. **一行 = 图标 + 标题 + 说明 + 右侧控件。** 能整行点的（跳转类）整卡可点；纯文本编辑才用「标签在上、输入在下」。
6. **控件选择固定**：开关=二值；≤5 互斥=单选/分段；更多=下拉；数值=带步进/上下键；密钥=只写不回显 + 眼睛。
7. **改完立即生效**（WinUI / MD3）。我们的「草稿 + 保存」是因为密钥只写不回显、且有校验与多端点——保留草稿，但**保存入口必须唯一且显眼**（见 §5）。
8. **禁用要说明原因**，错误要就地显示（我们用 `[data-error]` 已经是这个路子）。
9. **关于放最底部、可折叠**：应用名/图标/版本（可选中复制）+ 仓库/报 bug/数据目录/日志链接（WinUI About Expander）。
10. **主题要跟系统**：Light / Dark / Use system setting（WinUI 下拉；Apple 尊重系统设置）。
11. **窗口行为**：标题跟当前分区、记住上次分区（Apple）；桌面端禁止最小化/最大化（Apple HIG 的 macOS 建议，Electron 下对应 `minimizable/maximizable`）；Esc 不关设置窗（关闭对话框才可以）。
12. **无障碍**：`role=tablist/tab/tabpanel` + `aria-selected`、方向键切页、`aria-live=polite` 的状态行、`focus-visible` 环、44px 触控目标（iOS）；这些我们已有大半。

---

## 3. 我们现在的样子（实测数字）

| 项     | 现状                                                                                                                                                   | 出处                                      |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| 壳     | 208px 侧栏 + 56px 顶栏（左标题、右「有未保存的改动」）+ 滚动区 + 九个分区                                                                              | `style.ts` `.shell/.side/.topbar/.scroll` |
| 分区   | 首页 / 聊天 / 助理 / 模型 / MCP / 插件 / 宠物 / 记忆 / 设置（顺序固定）                                                                                | `chrome.ts` `data-tab`                    |
| 内容宽 | 880（classic）/ 720（macos）/ 680（ios）/ 860（glass）                                                                                                 | `--dsh-content-width` 各主题覆盖          |
| 卡片   | 内边距 18×20、`margin-bottom:14`、圆角 16（macos/ios 10、glass 18）                                                                                    | `.card`                                   |
| 控件   | 按钮 32px 高、输入框 36px、下拉 36px；`.rowCheck` 在 macos/ios 下画成 38×22 / 51×31 滑动开关                                                           | `style.ts`                                |
| 保存   | **三个按钮**：`#save`「保存模型设置」（模型区）、`#pet-save`「保存宠物配置」（宠物区）、`#settings-save`「保存设置」（设置区）；脏标记只有顶栏一行灰字 | `chrome.ts` + `boot.ts`                   |
| 主题   | `<html data-appearance>` 四套；classic **零覆盖**（逐像素冻结）                                                                                        | `UI-THEME.md`                             |
| 测试   | `settings.test.ts` 5 条静态契约（九分区/首屏注入/不落浏览器存储/不外链…）                                                                              | `src/standalone/settings.test.ts`         |
| 冒烟   | 14 步（含保存模型设置、删除密钥、保存 MCP/助理、拉取模型）                                                                                             | `scripts/dev/settings-smoke.mjs`          |

**问题清单（按影响排）**

1. **保存入口分散**：改了个开关，不知道去哪个分区点保存；三套「保存」文案对的（上一轮改过），但**位置**仍分散，顶栏的提示又太弱。
2. **高级项全展开**：MCP 一台 http 服务有 名字/类型/地址/headers 五六个输入框，助理通道更多；列表一长就像裸表单。
3. **输入框占满 880**（长行难读，也浪费横向空间）。
4. **九个分区平铺**，没有分组语义（「概览/配置/角色/应用」看不出来），也没有搜索。
5. **没有「关于」**：版本、数据目录、日志在哪要翻文档；WinUI 把 About 放底部 expander 是标配。
6. **空状态只有一句话**（「清单是空的…」），没有 CTA 按钮。
7. **数值输入没有步进**（间隔秒数、上限等）。
8. **无暗色**：四套外观全是浅色；WinUI 的主题下拉是 Light/Dark/Use system。
9. **响应式只有 767px 一档**：800–1000 宽时 208 侧栏挤内容。
10. MCP `headers` 原先是纯 JSON、报错不带例子（**刚修**：可贴裸 token + 报错带例子，见本轮 `mcp.ts` 改动）。

---

## 4. 方案 A：壳层与信息架构

**保留**：208px 侧栏 + 顶栏 + 单列卡片（与 WinUI `NavigationView` + 设置页一致，不推倒）。

**改四处**：

1. **侧栏分组**（视觉分组，不动 `data-tab` 与顺序，九分区仍在）：
   - 概览：`首页` `聊天`
   - 配置：`助理` `模型` `MCP` `插件`
   - 桌宠：`宠物` `记忆`
   - 应用：`设置`
     每组上方一行 11px 灰色小标题（`概览` / `配置` / `桌宠` / `应用`），组间 8px 留白。
   > 当前 macos/ios 里对 `nth-child(2)/(6)` 的 margin 分隔就是「隐约分组」——升级成显式分组标题。
2. **顶栏**：标题 + 未保存指示（做成小胶囊，不再是灰字）+（P1）右侧搜索框，`Ctrl/⌘ + K` 聚焦，
   输入过滤九个分区的行标题并高亮。
3. **内容列限宽**：卡片宽保留（可到 760），**卡片内的输入列收窄到 560–640**（WinUI 的 1000 是整页上限，
   我们整页 880 已达标；但行宽过长，按 Apple 的 450 内容列与 MD3 的 760 折中取 560–640）。
4. **记忆上次分区**（Apple HIG 明写）：现状是每次打开都跳到 `#tab-dash`；建议把上次 pane 记进
   `main.json`（不要用 `localStorage`——静态契约禁止），打开时按它定位；也支持 `#tab=model` 片段。

**不动**：九个分区 id、`panel-<tab>`、`data-title`（静态契约与冒烟都依赖它们）。

---

## 5. 方案 B：行与控件（我们的 `SettingsCard`）

**一行一个「设置项」**（`.rowItem` 已有骨架，升级成 WinUI 的 SettingsCard）：

```
[图标]  标题（13/500）                       [开关 / 下拉 / 按钮]
        说明（12/灰，可多行）—— 禁用时说清为什么
```

- 现在 `.rowItem` 是「图标 + 标题 + 说明 + 徽标」，`.rowCheck` 是复选框行。**建议把三处统一**：
  - `.rowItem` 支持右侧任意控件（开关/下拉/按钮），整行可点（`IsClickEnabled` 等价）；
  - macos/ios 的 `.rowCheck` 滑动开关**保留**（这是两套主题的辨识点），新增的控件行直接复用；
  - 文本/密钥/JSON 类仍用「标签在上、输入在下」（长文本输入不适合塞进行右）。
- **宽控件的对齐**：输入框 `max-width: 640px`（不用 `width:100%`），下拉 `max-width: 420px`，数字框 160px。
- **SettingsExpander 等价物**：`.card` 里加一个 `details/summary` 风格的「高级」折叠（或在 `.rowItem` 上加
  「展开」按钮）。**MCP 服务行**最适合：头行留「名字 + 类型 + 地址/命令 + 测试/删除」，`headers/args/env/白名单`
  折叠进「高级」。只做一层（WinUI 明确说别嵌套超过一层）。
- **数值输入**：给 `.field` 的 number 输入加 `−` `+` 步进按钮 + ↑↓ 键（每步 1、按 Shift/Option 步 10），
  参考 Apple HIG-extras 的数字框约定；触及上下限时输入框轻微抖动（可选）。
- **空状态**：每个列表空态给一行说明 + 一个主按钮（如「清单是空的…」+「增加一台服务」），
  现在这两件事分成了两处（说明在上面、按钮在下面）。

---

## 6. 方案 C：保存模型与状态反馈（最影响体感的）

WinUI / MD3 都是「改完立即生效、没有确认按钮」。我们不是不能做，而是**不能这轮做**：
密钥只写不回显、`/config` 与 `/standalone-ai/settings` 是两个端点、有校验与冲突覆盖，草稿模型更安全。

**分两步走**：

- **P0（保留草稿，统一入口）**：把三个保存按钮**收进一条吸底的保存条**（`position: sticky` 的 footer，
  只在该区有脏数据时出现）：
  - 文案分别是「保存宠物配置」「保存模型设置」「保存设置」（**一字不改**，冒烟与静态契约按文案断言）；
  - 同一时刻最多出现两个（宠物与设置共读一份 `/config` 草稿 → 合并成一个按钮；模型是独立端点 → 另一个）；
  - 旁边加「放弃改动」。
  - 顶栏的「有未保存的改动」改成胶囊样式（同一份 dirty 状态）。
  - 现状里三个按钮分居三处，**改成吸底并不是消灭它们**：分区里的按钮保留原位（用户已习惯），
    吸底条只是**同一动作的第二入口**——两处 `click` 指向同一个 save 函数，测试无需改。
- **P1（评估）**：开关类改为「即时保存 + 底部 3 秒撤销条」（WinUI/MD3 的正统），文本/密钥/JSON 仍走草稿。
  这轮**不做**，因为 14 步冒烟与模块单测断言的是「点保存才写」；要先写 ADR 再动。

**状态反馈**：`#status` 行已有成功/失败（`data-ok/data-error`）；建议统一成「右下角 toast + 行内错误保留」。
失败逐行标红已有（MCP 的 `issues`）——保持。

---

## 7. 方案 D：主题、暗色、无障碍、响应式

**主题（现四套外观）**：保持 `data-appearance = classic | macos | glass | ios`（用户已选偏好）。

- 每套外观现在是"换皮"的完整实现（macos 的 38×22 开关、ios 的 51×31 开关、glass 的模糊光晕）；
  补**分组标题与保存条**时，四套都要给对应规则（classic 零覆盖**不变**）。
- **暗色**（P2）：新增 `data-scheme = light | dark`（独立于 appearance），每套外观给一组暗色 token；
  设置项加「外观 → 跟随系统」（`prefers-color-scheme`）。WinUI 的 Light/Dark/Use system setting 就是这一套。
  在 `main-config.jsonc` 加 `main.scheme`，首屏注入（同 `data-appearance` 的做法，服务端拼到 `<html>`）。

**无障碍（已做一半，补齐）**：

- 已有：`role=tablist/tab/tabpanel`、`aria-selected`、`aria-controls`、方向键切页、`aria-live=polite`、`focus-visible`。
- 补：每个分区标题用 `<h2>`（现在混用）；图标按钮都带 `aria-label`（`combo-toggle`/`key-eye` 已有）；
  折叠按钮 `aria-expanded`；禁用控件 `aria-describedby` 指向原因文本；对比度（glass 主题灰字 `#5b6371` 在
  `#ffffff6e` 上偏低，需 ≥4.5:1）。

**响应式**：现在只有 `<768px` 一档。

- ≥1200：侧栏 220 + 内容 760。
- 900–1199：侧栏 200 + 内容自适应（≤760）。
- 700–899：侧栏收成 56px 图标列（`aria-label` 保留），内容自适应。
- <700：顶栏下方横向 tab（现在 `<768` 已经是横向导航，把阈值与图标列都补上）。

---

## 8. 分期与验收

| 期     | 内容                                                                                                                                                         | 预计   | 改动文件                                                               | 验收                                                                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **P0** | ① 吸底保存条（第二入口，同函数）；② 侧栏四组 + 组标题；③ 内容列限宽（输入 ≤640）；④ About 折叠卡（版本/数据目录/日志/仓库）；⑤ 空状态 CTA；⑥ 顶栏 dirty 胶囊 | 1–2 天 | `chrome.ts` `style.ts` `boot.ts` `rows.ts` + `settings.test.ts` + 冒烟 | `gate.sh quick` 过；14 步冒烟 14/14；四套外观 × 3 分区截图；classic 零覆盖仍成立（叠图或「0 条 `[data-appearance=classic]` 规则」） |
| **P1** | 设置搜索（Ctrl/⌘+K）；记住上次分区；数字步进；MCP/助理的「高级」展开器；输入列对齐                                                                           | 2–3 天 | `boot.ts` `overview.ts` `mcp.ts` `assistant*.ts`                       | 冒烟加 2 步（搜索命中、折叠展开）；单测补                                                                                           |
| **P2** | 暗色/跟随系统（`data-scheme` + 首屏注入 + 外观卡）；响应式三档；toast 统一；对比度修正                                                                       | 2–3 天 | `style.ts` `globals.ts` `settings.ts` 服务端注入                       | 四套外观 × 明暗各一张截图；`check:i18n` 不受影响                                                                                    |
| **P3** | 设置页 i18n（目前 zh）；导入导出设置；检查更新链接                                                                                                           | 按需   | —                                                                      | —                                                                                                                                   |

**不做**：换 React/Vue 重写设置页（真模块 + 14 步冒烟是资产，别动）；改用 admin dashboard 版式；
把 About 做成独立 tab（HIG 明确不要）；暗色与外观合并成一个枚举（两个正交维度更好）。

---

## 9. 参考链接（汇总）

- Apple HIG Settings: <https://developer.apple.com/design/human-interface-guidelines/settings>
- Apple HIG Extras（社区）: <https://github.com/sindresorhus/human-interface-guidelines-extras>
- sindresorhus/Settings（macOS 设置窗 Swift 包）: <https://github.com/sindresorhus/Settings>
- SohrabZ/swiftui-macos-app（SwiftUI 模板，含设置/主题/液态玻璃）: <https://github.com/SohrabZ/swiftui-macos-app>
- Microsoft 应用设置指南: <https://learn.microsoft.com/en-us/windows/apps/design/app-settings/guidelines-for-app-settings>
- WinUI 3 Gallery SettingsPage.xaml: <https://github.com/microsoft/WinUI-Gallery/blob/main/WinUIGallery/Pages/SettingsPage.xaml>
- Windows Community Toolkit（SettingsCard / SettingsExpander）: <https://github.com/CommunityToolkit/Windows>
- Fluent 2: <https://fluent2.microsoft.design> ；Fluent UI: <https://github.com/microsoft/fluentui> ；图标: <https://github.com/microsoft/fluentui-system-icons>
- Material 3: <https://m3.material.io> ；Material Web: <https://github.com/material-components/material-web>
- Carbon: <https://github.com/carbon-design-system/carbon>
- Primer / Polaris / Spectrum / Ant Design / shadcn: 见 §1.2 表
- Electron 模板（仅状态持久化参考）: <https://github.com/fengjun2022/electron-admin-template>
