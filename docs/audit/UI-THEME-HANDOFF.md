# 外观主题交接（UI-THEME HANDOFF）

> 交接时刻：2026-12-13 21:03。分支 `independent-main`，HEAD `4bcf271`；
> 工作树 **1 个未提交文件**（M2 的 CSS 打磨：`dsh-pet/src/standalone/settings-page/style.ts`，+11 / −1）。
> 读法：**先读这一页**（现状 / 改动 / 验收 / 坑 / 下一步）；设计规格回 `UI-THEME.md`；
> 环境类坑（打包要换盘符、`ELECTRON_RUN_AS_NODE`、只能用 pnpm）见 `HANDOFF.md` 第二节。

## 一、一句话现状

| 里程碑 | 状态 | 证据 |
| --- | --- | --- |
| **M1** 四套外观 + 设置页「外观」卡 + 右键「外观 ▸」+ 首屏注入 | ✅ 完成、已提交、已实测 | 5 个提交（见第二节）；`bash docs/audit/gate.sh` full 全绿；`E:\verify` 打包版实点四套外观 + 四套菜单（`shots/theme-menu-*.png`） |
| **M2** iOS / macOS 细节 + 对话面板跟主题 | 🟡 代码完成，**未提交、未打包** | 未提交的 `style.ts` diff（见第五节）；截图 `shots/m2-*.png`；单测与门禁已绿 |
| **M3** 玻璃（含 `@supports` 降级）+ 菜单三套 + 打包实测 + 掉帧 | 🟡 部分 | 玻璃降级已提交（`4bcf271`，含单测）、菜单主题已提交（`f59dc90`）；**M2 之后的打包版复测与玻璃掉帧读数未做** |

接手第一件事：**提交 M2 的 CSS → 重新打包覆盖 `E:\verify` → 复测一遍**；M3 只剩「玻璃下的掉帧读数」。

## 二、这条线上已有的提交（按时间）

| 提交 | 内容 |
| --- | --- |
| `f59dc90` | 方案文档 + 三套主题 CSS 脚手架（未接线，经典不受影响） |
| `6c8f88d` | `main.appearance` 全链路（校验 / 保存 / `/config` 透传）+ 设置页「外观」卡 + 四套主题 CSS |
| `0d00baa` | 右键「外观 ▸」子菜单 + 持久化（方案 A：`GET /config` → `PUT { pets, appearance }`） |
| `ca11cd2` | 设置页首屏服务端注入 `data-appearance`，消除「先经典后变色」的闪屏 |
| `4bcf271` | 菜单液态玻璃在无 `backdrop-filter` 时退成纯色（含 `css.test.ts`） |

## 三、30 秒看懂实现

1. **一个枚举**：`src/shared/appearance.ts` —— `APPEARANCES = classic | macos | glass | ios`，默认 `classic`，
   脏值由 `normalizeAppearance` 回退。设置页、菜单、配置校验都只从这里取，别再写第二份。
2. **两处挂载点**：设置页 `<html data-appearance="…">`（服务端拼进 HTML，首屏就有，不闪）；
   菜单根节点 `.dsh-pet-menu[data-appearance]`（`shared/menu/mount.ts` 写 `dataset`）。
3. **三处消费**：设置页 `settings-page/style.ts` 覆盖同名 `--dsw-*` 令牌；右键菜单 `shared/menu/css.ts`；
   设置页里的对话面板复用同一组令牌（`client/chat/panel-css.ts`、`view-message.ts`）。
4. **两个切换入口**：设置页「设置 → 外观」卡（点一下只改 `documentElement.dataset`，即时预览；
   点「保存设置」才 `PUT /config`）；右键「外观 ▸」（`GET /config` 拿原始 `main.pets` →
   `PUT /config { pets, appearance }`，成功后 `applyMerged`）。
5. **桌面端是两份实现**：桌面 Helper 的菜单在 `runtime/electron-helper/sprite/menu.js`（`setPetAppearance`），
   它读全局 `window.PetShared` —— 由 `src/shared/index.ts` 打成的 `runtime/electron-helper/shared-core.js`
   （**gitignore 的构建产物**）。**改完 `src/shared/**` 必须 `node scripts/build-desktop-core.mjs`**，
   否则桌面右键菜单里没有「外观 ▸」。

## 四、文件地图

| 文件 | 作用 |
| --- | --- |
| `src/shared/appearance.ts` | 枚举、中文名、一句话说明、`isAppearance` / `normalizeAppearance`（唯一来源） |
| `src/shared/types.ts`、`src/shared/config.ts` | `Pet.appearance?`；`flattenConfigPets()` 把 `conf.appearance` 拍平到条目 |
| `src/host/config/validate.ts`、`save.ts` | `topFieldValid('appearance', …)` 逐字段校验（非法回退 `classic`）；保存写回 `main.appearance` |
| `src/shared/menu/{types,catalog,tree,mount,css}.ts` | `'set-appearance'` 动作、`appearance` 分支与四个叶子、「外观」标签、根节点 `data-appearance`、四套菜单主题 |
| `src/client/pet/card/entry.ts` | 浏览器端菜单：在「显示 ▸」前插 `appearanceMenuBranch(cfgRef.current.appearance)` |
| `src/client/pet/menu-actions.ts` | `switchAppearance()`：`GET /config` → `PUT` → `applyMerged`；失败只 `warn` |
| `runtime/electron-helper/sprite/menu.js` | 桌面端同口径实现（`S.appearanceMenuBranch` / `setPetAppearance`） |
| `src/standalone/settings-page/style.ts` | 四套设置页主题（令牌覆盖 + 少量结构规则；经典零覆盖） |
| `src/standalone/settings-page/script/{globals,core,pets}.ts` | 「外观」卡、即时预览 `applyAppearance`、保存时带上 `appearance` |
| `src/standalone/settings-page.ts`、`server/listener.ts`、`src/app/router.ts` | 首屏注入 `data-appearance`（**两个入口各一处，别只改一处**） |
| `scripts/dev/settings-shot.mjs` | `--appearance <name>` 离屏截图（临时数据根，不碰真实配置） |

## 五、M2 这轮改了什么（就是那个未提交 diff）

只动 `settings-page/style.ts`：三个主题各补三个令牌 + 少量结构规则；**经典主题零改动**。

| 主题 | 改了什么 | 为什么 |
| --- | --- | --- |
| macOS | 新增 `--dsw-specific-bubble:#0071e31a`、`--dsw-alias-bg-module-platform:#f2f2f7`、`--dsw-alias-bg-multi-select:#0071e31a`；`.navCell:nth-child(2)/(6)` 加 8px 下间距；`.chip[aria-pressed=true]` 改 `#0071e3` 实心 | 对话气泡与输入框原来还是经典的蓝，跟 macOS 主题对不上；侧栏按「首页·聊天 / 助理·模型·MCP·插件 / 宠物·记忆·设置」分三组；外观卡里选中的那颗要跟主题色 |
| iOS | 同三个令牌（`#007aff1f` / `#f2f2f7` / `#007aff1f`）；`.navCell` 同样分组；chip `#007aff`；`.rowItem` 改 `position:relative` + `::before` 1px 分隔线（`left:44px;right:0`），`:first-child` 不画 | iOS 列表的分隔线从**文字起点**开始、不顶到卡片左边；组内首行上方那条要去掉 |
| 液态玻璃 | 同三个令牌（`#0a84ff1f` / `#ffffffb3` / `#0a84ff1f`）；chip `#0a84ff` | 半透明卡片里的气泡与选中底也要是透明蓝，不能是实心 |

消费方是 `client/chat/panel-css.ts`（气泡 / 模块底 / 多选底）与 `view-message.ts`（头像圆点），
所以这三个令牌一改，**对话面板整体跟主题走**，M2 的「对话面板跟主题」就是靠它落地的。

截图（`shots/` 被 gitignore，只在本机）：

- 设置页：`m2-settings-ios.png`、`m2-settings-macos.png`（各带 `-2` / `-3` 滚动分段）
- 对话面板：`m2-chat-ios.png`、`m2-chat-glass.png`
- 助理 / 模型页：`m2-assistant-ios.png`（+`-2`）、`m2-model-ios.png`（+`-2`）
- M1 的四套设置页与四套菜单：`theme-settings-*.png`、`theme-menu-*.png`

## 六、验收怎么跑

```bash
cd D:/deepseek/pet-xiaobai
bash docs/audit/gate.sh          # 11 项：secret-scan / typecheck / lint / format:check / check:cycles
                                 #       / check:runtime / check:openapi / check:i18n / unit / scripts / bundle
```

单测口径：**4061 条 / 4058 通过 / 3 skip / 0 失败**（M2 CSS 之后跑过；gate full 于 21:03 再跑一次也全绿）。

```bash
cd D:/deepseek/pet-xiaobai/dsh-pet
# 设置页截图（离屏 Electron + 临时数据根，不用起真应用）
node scripts/dev/settings-shot.mjs --tab settings --appearance ios --out shots/m2-settings-ios.png
# --tab 可用：dash / chat / assistant / model / mcp / plugins / pets / memory / settings
# --appearance 可用：classic / macos / glass / ios
```

打包并覆盖 `E:\verify`：

```bash
cd D:/deepseek/pet-xiaobai/dsh-pet
pnpm run bundle && node scripts/build-desktop-core.mjs && pnpm run dist
# dist 只是 electron-builder 的薄封装，不会替你重建 lib/ 与 shared-core.js

# 先退出正在跑的 pet-xiaobai.exe，否则 exe 被占用
MSYS2_ARG_CONV_EXCL='*' robocopy dist-app\\win-unpacked E:\\verify /E
# robocopy 退出码 0–7 都算成功（1 = 有文件复制，3 = 有复制 + 目标有额外文件）
# 不要加 /MIR 或 /PURGE：E:\verify\data 是用户数据（当前 main-config.jsonc 里 appearance: "glass"）
```

实机验收（打包版）：

1. 打开设置页（地址在启动横幅里，带 `#token=`），首屏 `<html data-appearance="…">` 必须**已经是**配置值；
2. 「设置 → 外观」点四套 → 立即变色 → 「保存设置」→ 重启应用仍是那套；
3. 右键宠物 →「外观 ▸」四选一 → 1–2 秒后窗口重建；关掉再开就是新样式（当前项带「当前」）；
4. 菜单四套截图与探针脚本：`shots/theme-menus.mjs`、`shots/theme-probe.mjs`（走 CDP 9222）。

> CDP 的前置：`src/host/helper/electron.ts` 的 `DESKTOP_DEBUG_PORT` 默认是 **0**（不开调试端口）。
> 要连 9222 就临时改成 9222 → `pnpm run bundle` → 重启应用；**用完改回 0 再提交**（现在工作树里是 0）。

## 七、已知坑（都真踩过）

| 坑 | 现象 | 对策 |
| --- | --- | --- |
| 设置页换完主题，重启又变回去 | 只预览了、没保存 | 「外观」卡只改 DOM；必须点「保存设置」才 `PUT /config` |
| 右键切完「好像没生效」 | 菜单关了、窗口在重建 | 切换会重建桌宠窗口（1–2s）。CDP 探针已确认 `data-appearance` 与计算样式（`rgba(246,246,246,0.95)`、10px 圆角）都生效，属观感差异不是故障 |
| 首屏闪一下经典再变色 | M1 早期 | `ca11cd2` 已修（服务端注入）。**两个入口**（`standalone/server/listener.ts` 与 `app/router.ts`）各一处，漏一处就闪 |
| 桌面右键菜单没有「外观 ▸」 | `shared-core.js` 没重建 | `node scripts/build-desktop-core.mjs`；它是 gitignore 构建产物，干净工作区里根本不存在 |
| 设置页 403 / 一片空白 | 令牌每次重启都换 | 用启动横幅打印的 `#token=` 设置页地址重开（`HANDOFF.md` 6.3） |
| 打包出来还是旧界面 | 只跑了 `dist` | 先 `pnpm run bundle` + `build:desktop-core`，再 `dist` |
| 覆盖 `E:\verify` 时 exe 被占用 | 应用在跑 | 先退出应用；别赌 robocopy 的重试 |
| `robocopy /E` 被当成路径 | MSYS 参数转换 | `MSYS2_ARG_CONV_EXCL='*'`；退出码 3 也算成功 |
| 全量门禁偶发 1 条失败 | 已知负载 / 文件系统 flake | 隔离重跑一次（`HANDOFF.md` 6.3、7.3） |
| 往 `shots/` 放 `.mjs` 中间脚本 | `format:check` 会扫到 | 截图与日志可以放，工具脚本放 `scripts/dev/` |

## 八、下一步（按顺序，做完打勾）

- [ ] 1. 提交 M2：`git add dsh-pet/src/standalone/settings-page/style.ts`，提交信息建议
      `style(theme): M2 打磨——iOS 分组与分隔线缩进、macOS 侧栏分组、气泡跟主题`
- [ ] 2. `pnpm run bundle && node scripts/build-desktop-core.mjs && pnpm run dist`
- [ ] 3. 退出 `E:\verify\pet-xiaobai.exe` → robocopy（保留 `data/`）→ 重启应用
- [ ] 4. 打包版复测：首屏注入 / 四套外观 / 四套菜单（各留一张截图）
- [ ] 5. M3 掉帧：按 `M1-GATE.md` 第八节跑 fps 探针，**在液态玻璃下**读数；基线是
      **均值 164.4 fps（165 Hz 屏，min 159 / max 165）**，判定口径「不掉到基线以下太多」
- [ ] 6. （M1 遗留的严格项）经典主题叠图基线：`--appearance classic` 拍一张，与 M1 之前的包做像素对比。
      结构上经典是零覆盖，风险低，只是缺一张证据图
- [ ] 7. 有新进展时回填 `UI-THEME.md` 第九节（本次交接已把它更新到实际状态）

## 九、硬约束（改之前先看）

- **经典主题零覆盖**：`[data-appearance=classic]` 一条规则都不许加 ——「和现在一模一样」靠这个保证，不是靠对像素；
- 不用 `localStorage`（`settings.test.ts` 断言禁止），主题只走配置文件；
- 不新开 CSS 管线、不内联样式（CSP `style-src 'self'`），CSS 只加在 `settings-page/style.ts` 与 `shared/menu/css.ts`；
- 菜单固定浅色调色板、不读宿主变量；`data-appearance` 只挂设置页 `<html>` 与菜单根节点，**别挂到宿主页面根**；
- 不改模型页的 DOM / 表单字段 / 保存逻辑（M2 只动视觉）；
- `docs/audit/*` 里的旧路由前缀 `/dsh-pet-7340` 是历史事实，别改成 `/pet-xiaobai`（新前缀已生效，旧段保留为别名）。
