# 外观主题交接（UI-THEME HANDOFF）

> 交接时刻：2026-12-13 21:03 → **21:25 收尾**。分支 `independent-main`，源码 HEAD `a4936e8`
> （收尾这轮只改 `docs/audit/` 两份文档，`app/src` 零改动、工作树干净）。
> 读法：**先读这一页**（现状 / 改动 / 验收 / 坑 / 下一步）；设计规格回 `UI-THEME.md`；
> 环境类坑（打包要换盘符、`ELECTRON_RUN_AS_NODE`、只能用 pnpm）见 `HANDOFF.md` 第二节。
>
> **收尾这轮做完了什么**：重新打包并覆盖 `E:\verify`（保留 `data/`）→ 打包版复测（首屏注入 / 四套外观 /
> 四套菜单，各留一张图）→ 液态玻璃下的 fps 读数（**163.8**，空闲 164.6，基线 164.4）→ 经典主题叠图基线
> （与 `f59dc90^` 构建逐像素对比，**0 差异**；唯一变的是截图工具随机临时目录名那一行）。第八节 2–6 全勾。

## 一、一句话现状

| 里程碑 | 状态 | 证据 |
| --- | --- | --- |
| **M1** 四套外观 + 设置页「外观」卡 + 右键「外观 ▸」+ 首屏注入 | ✅ 完成、已提交、已实测 | 5 个提交（见第二节）；`bash docs/audit/gate.sh` full 全绿；`E:\verify` 打包版实点四套外观 + 四套菜单（`shots/theme-menu-*.png`）；经典与 M1 之前逐像素一致（第六节 6.2） |
| **M2** iOS / macOS 细节 + 对话面板跟主题 | ✅ 完成、已提交、**已打包实测** | `style.ts` 改动（`4308b72`，见第五节）；打包版四套设置页截图 `shots/pkg-settings-*.png`；每套都验过「点 chip 即时预览 → 保存 → `main-config.jsonc` 落盘 → 首屏 HTML 已注入」 |
| **M3** 玻璃（含 `@supports` 降级）+ 菜单三套 + 打包实测 + 掉帧 | ✅ 完成 | 玻璃降级（`4bcf271`，含单测）、菜单主题（`f59dc90`）；打包版四套菜单截图 `shots/theme-menu-*.png`；玻璃下 fps **163.8**（空闲 164.6 / 基线 164.4，165 Hz 屏） |

现在没有待办的实测项：M1/M2/M3 的验收全部有图或读数（第六节）。新需求来时按第九节硬约束改。

## 二、这条线上已有的提交（按时间）

| 提交 | 内容 |
| --- | --- |
| `f59dc90` | 方案文档 + 三套主题 CSS 脚手架（未接线，经典不受影响） |
| `6c8f88d` | `main.appearance` 全链路（校验 / 保存 / `/config` 透传）+ 设置页「外观」卡 + 四套主题 CSS |
| `0d00baa` | 右键「外观 ▸」子菜单 + 持久化（方案 A：`GET /config` → `PUT { pets, appearance }`） |
| `ca11cd2` | 设置页首屏服务端注入 `data-appearance`，消除「先经典后变色」的闪屏 |
| `4bcf271` | 菜单液态玻璃在无 `backdrop-filter` 时退成纯色（含 `css.test.ts`） |
| `4308b72` | M2 视觉打磨：iOS 分组与分隔线缩进、macOS 侧栏分组、三个面板令牌跟主题（见第五节） |

收尾这轮**没有代码提交**（只重建了产物、跑了实测、改了本文件与 `UI-THEME.md`）。
打包链是 `pnpm run bundle && node scripts/build-desktop-core.mjs && pnpm run dist`，最终产物
`app.asar` md5 `7d6b119422db5fc3ce3452c468b85368`（`E:\verify\resources\app.asar` 与
`dist-app\win-unpacked` 两侧一致）。

## 三、30 秒看懂实现

1. **一个枚举**：`src/shared/appearance.ts` —— `APPEARANCES = classic | macos | glass | ios`，默认 `classic`，
   脏值由 `normalizeAppearance` 回退。设置页、菜单、配置校验都只从这里取，别再写第二份。
2. **两处挂载点**：设置页 `<html data-appearance="…">`（服务端拼进 HTML，首屏就有，不闪）；
   菜单根节点 `.pet-xiaobai-menu[data-appearance]`（`shared/menu/mount.ts` 写 `dataset`）。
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

## 五、M2 这轮改了什么（提交 `4308b72`）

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
- 收尾这轮的打包版证据：`pkg-settings-{classic,macos,glass,ios}.png`、
  `theme-menu-{classic,macos,glass,ios}.png`、经典基线 `preM1-*.png` / `classic-*.png`、
  差异放大图 `diffcrop-*.png`

## 六、验收怎么跑

```bash
cd D:/deepseek/pet-xiaobai
bash docs/audit/gate.sh          # 11 项：secret-scan / typecheck / lint / format:check / check:cycles
                                 #       / check:runtime / check:openapi / check:i18n / unit / scripts / bundle
```

单测口径：**4061 条 / 4058 通过 / 3 skip / 0 失败**。收尾这轮在干净包产出前后又跑了一次 `gate.sh`（mode=full），
11 项全 PASS：secret-scan / typecheck / lint / format:check / check:cycles / check:runtime / check:openapi /
check:i18n / unit-tests（4061 条）/ script-tests（76 条）/ bundle。

```bash
cd D:/deepseek/pet-xiaobai/pet-xiaobai
# 设置页截图（离屏 Electron + 临时数据根，不用起真应用）
node scripts/dev/settings-shot.mjs --tab settings --appearance ios --out shots/m2-settings-ios.png
# --tab 可用：dash / chat / assistant / model / mcp / plugins / pets / memory / settings
# --appearance 可用：classic / macos / glass / ios
```

打包并覆盖 `E:\verify`：

```bash
cd D:/deepseek/pet-xiaobai/pet-xiaobai
pnpm run bundle && node scripts/build-desktop-core.mjs && pnpm run dist
# dist 只是 electron-builder 的薄封装，不会替你重建 lib/ 与 shared-core.js

# 先退出正在跑的 pet-xiaobai.exe，否则 exe 被占用
MSYS2_ARG_CONV_EXCL='*' robocopy dist-app\\win-unpacked E:\\verify /E
# robocopy 退出码 0–7 都算成功（1 = 有文件复制，3 = 有复制 + 目标有额外文件）
# 不要加 /MIR 或 /PURGE：E:\verify\data 是用户数据（当前 main-config.jsonc 里 appearance: "glass"）
```

实机验收（打包版）：

1. 设置页首屏 `<html data-appearance="…">` 必须**已经是**配置值——看服务端直出的原文最硬：
   `curl -s http://127.0.0.1:<port>/standalone-ai/ | head -c 120`（`<port>` 在 `<数据根>/standalone-runtime.json`）；
2. 「设置 → 外观」点四套 → 立即变色 → 「保存设置」→ `main-config.jsonc` 落盘 → 重启应用仍是那套；
3. 右键宠物 →「外观 ▸」四选一 → 1–2 秒后窗口重建；子菜单里当前项带「当前」；
4. 菜单四套截图：`shots/theme-menus.mjs`（走 CDP 9222）；单套探针：`shots/theme-probe.mjs`。

> CDP 的前置（**打包版不用改源码**）：打包应用里桌面 Helper 是 `src/app/main.ts` 用
> `createRequire(import.meta.url)(helperMain)` 在**同进程**跑的，`src/host/helper/electron.ts` 的
> `DESKTOP_DEBUG_PORT` 只对「spawn 出去的 Helper」（独立模式 / 宿主模式）生效。所以：开发态要 9222
> 才临时把常量改成 9222 → `pnpm run bundle`（用完改回 **0**）；**打包版直接带开关启动**：
> `pet-xiaobai.exe --remote-debugging-port=9222`——release 包天生不带它，关着就是关着。

### 6.1 本轮实测读数（2026-12-13 21:19，打包版）

| 项 | 读数 | 说明 |
| --- | --- | --- |
| 首屏注入 | `data-appearance="glass"` | 四套逐套验过：保存后服务端直出的 HTML 属性 == `main-config.jsonc` 的 `appearance` |
| 设置页四套 | `shots/pkg-settings-{classic,macos,glass,ios}.png` | 每套：点 chip（属性立刻变）→ 截屏 → 「保存设置」→ 回执「已保存设置。」→ 落盘 |
| 菜单四套 | `shots/theme-menu-{classic,macos,glass,ios}.png` | 每张都打印了菜单根节点的 `data-appearance` |
| 玻璃掉帧（空闲） | 均值 **164.6** fps（min 163 / max 165 / 30 样本） | 165 Hz 屏；基线 164.4 |
| 玻璃掉帧（菜单展开） | 均值 **163.8** fps（min 159 / max 165 / 30 样本） | 菜单柱 `background-color: rgba(255,255,255,0.44)`、`backdrop-filter: blur(22px) saturate(1.8)` |
| 判定 | 无掉帧 | 比基线低 **0.6 fps（-0.4%）**，仍是 60 fps 门槛的 2.7 倍 |

最终干净包（**不带**调试开关、`9222` 确认回 `000`）落地后再读一次空闲：**164.3** fps（29 样本，
min 159 / max 165）——与上表同档，说明读数不是调试端口带来的。

读数口径（与 `M1-GATE.md` 第八节同一套，只换成打包版与外观）：`GET /pet-xiaobai/fps`
（打包版要带 `x-pet-xiaobai-token`，值在 `<数据根>/standalone-runtime.json`；实测不带令牌回 403），
每栏保留 30 个样本 ≈ 1 分钟滑动窗口，**换状态后等满 60 s 再读**才不会被旧样本稀释。

### 6.2 经典主题零覆盖的像素证据（原第八节第 6 项）

做法：`git archive f59dc90^`（M1 之前的 `34588d7`）导出 `app/` → `node_modules` 用 junction 复用 →
`pnpm run bundle` → 用同一支 `scripts/dev/settings-shot.mjs` 拍 `--tab dash|pets`；当前构建再拍
`--appearance classic` 的同两个分区，Pillow 逐像素比对：

| 图 | 差异像素 |
| --- | --- |
| `dash` | **0**（1683×1103 全等） |
| `pets` 第 1、2 屏 | **0** |
| `pets` 第 3 屏 | 1618（0.0872%），**全部落在「宠物包目录」那行文字上**——截图工具每次随机生成的临时目录名不同（放大图见 `shots/diffcrop-*.png`） |

结构侧同样是 0：`style.ts` 里 `[data-appearance=classic]` **0 条**（只有 glass 13 / ios 19 / macos 14），
`shared/menu/css.ts` 里 `classic` **0 次**（glass 6 / ios 5 / macos 5）。经典零覆盖是结构保证，像素只是补证据。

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
| 打包版连不上 9222 | 截图脚本一律 `connectOverCDP` 失败 | 打包版桌面 Helper 在**应用进程内**（见第六节 CDP 说明），改 `DESKTOP_DEBUG_PORT` 再打包对它无效；**带启动参数** `pet-xiaobai.exe --remote-debugging-port=9222` 即可，不用改源码 |
| 打包版 `GET /pet-xiaobai/fps`（或 `/config`）回 403 | 读 fps / 读配置的探针一片空 | 实测打包版不带令牌会 403（`/health`、`/standalone-ai/*` 不带也行；dev 独立模式里 `/fps` 不带也能读，见 `M1-GATE.md` 第八节）。探针统一带 `x-pet-xiaobai-token`（值在 `<数据根>/standalone-runtime.json`）就不会踩；**为什么打包版更严没查**（不在外观范围），只记现象 |
| 离屏截图工具的临时目录名会进画面 | 两张「同一页面」的图有上千像素差异 | 那是「宠物包目录」那行文字里的随机临时目录（`settings-shot-XXXX`），不是样式差异；比对时看 `getbbox` 落在哪一行 |

## 八、下一步（按顺序，做完打勾）

- [x] 1. ~~提交 M2~~ **已完成**（`4308b72`）
- [x] 2. `pnpm run bundle && node scripts/build-desktop-core.mjs && pnpm run dist`（收尾这轮跑了两遍：一遍带
      `DESKTOP_DEBUG_PORT=9222` 排障、一遍干净包；最终 `E:\verify` 里是干净包，md5 见第二节）
- [x] 3. 退出 `E:\verify\pet-xiaobai.exe` → robocopy（保留 `data/`）→ 重启应用（`data/` 里 `appearance: "glass"` 全程保留）
- [x] 4. 打包版复测：首屏注入 / 四套外观 / 四套菜单（各留一张截图：`pkg-settings-*.png`、`theme-menu-*.png`）
- [x] 5. M3 掉帧：玻璃下读数 **163.8**（空闲 164.6），基线 164.4（165 Hz 屏）→ 无掉帧（判据与样本见第六节 6.1）
- [x] 6. （M1 遗留的严格项）经典主题叠图基线：与 `f59dc90^` 构建逐像素对比 **0 差异**（第六节 6.2）
- [x] 7. 回填 `UI-THEME.md` 第九节（本轮已把它更新到实测状态）

> 剩下能做的只有「等新需求」：外观这条线 M1/M2/M3 都已收口，没有已知遗留项。
> 真要再动，先读第九节的硬约束，再跑 `bash docs/audit/gate.sh`。
>
> **发布**：`v0.4.13-ui-theme` 已发到 GitHub Release
> （<https://github.com/yangxiaobai118/pet-xiaobai/releases/tag/v0.4.13-ui-theme>，仓库私有 → 下载要登录本账号）。
> 资产：`pet-xiaobai-0.4.13-ui-theme-win-x64.zip`（216.1 MiB / 226551705 B，
> sha256 `043a6c4cdf6419c47ce1b64f580115e9010dbd308d768b40fe4ee8e511e64764`）与 `SHA256SUMS.txt`。
> 包就是 `dist-app/win-unpacked` 整目录压的 zip（顶层目录同名，解压后双击 `pet-xiaobai.exe`）；
> 已核：zip 内 `resources/app.asar` 的 sha256 与 `dist-app` 里那份逐字节一致，tag 指向 `a4936e8`。
>
> **发布文案的坑**：正文里任何 `@xxx` 写法都会被 GitHub 当成 @某人，release 页会凭空多出一块
> 「Contributors」头像区（第一版写的「基线 164.4 @165 Hz」就中招了，多出一个叫 `165` 的“贡献者”）。
> 写频率、版本号这类文本时用「（165 Hz 屏）」而不是 `@165`；已发出的 release 改正文即可消掉。

## 九、硬约束（改之前先看）

- **经典主题零覆盖**：`[data-appearance=classic]` 一条规则都不许加 ——「和现在一模一样」靠这个保证，不是靠对像素；
- 不用 `localStorage`（`settings.test.ts` 断言禁止），主题只走配置文件；
- 不新开 CSS 管线、不内联样式（CSP `style-src 'self'`），CSS 只加在 `settings-page/style.ts` 与 `shared/menu/css.ts`；
- 菜单固定浅色调色板、不读宿主变量；`data-appearance` 只挂设置页 `<html>` 与菜单根节点，**别挂到宿主页面根**；
- 不改模型页的 DOM / 表单字段 / 保存逻辑（M2 只动视觉）；
- `docs/audit/*` 里的旧路由前缀 `/dsh-pet-7340` 是历史事实，别改成 `/pet-xiaobai`（新前缀已生效，旧段保留为别名）。
