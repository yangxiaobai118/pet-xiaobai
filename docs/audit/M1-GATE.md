# M1 验收指标量测（M1-GATE）

| 项 | 值 |
| --- | --- |
| 量测对象 | `yangxiaobai118/pet-xiaobai` @ `independent-main`（commit 见文末），上游基线 `7446334` |
| 量测日期 | 2026-12-11 |
| 量测机器 | Windows 10.0.26200 / 16 逻辑核 / 面板 2560×1440（工作区 2560×1392，主屏缩放 118%） |
| 量测工具 | `docs/audit/sample-tree.ps1`（进程树 CPU/内存采样）；冷启动用 `date +%s%N` 夹标 |
| 依据 | v1.3 10.2 的 M1 质量门禁 |

## 一、结论速览

| 指标 | 门槛 | 实测 | 判定 |
| --- | --- | --- | --- |
| 不装 DSH 可启动 | 必须 | 独立模式与桌面模式均启动成功 | **通过** |
| 冷启动 | < 3 s | 独立模式 830 / 868 / 870 ms（中位 868 ms） | **通过** |
| 空闲 CPU | < 2% | 独立模式 0.01%；桌面模式 0.1%（单核口径） | **通过** |
| 常驻内存 | < 250 MB | 独立模式 95.1 MB；**桌面模式 420.5 MB** | **桌面模式不通过** |
| 动画 60 fps | 60 fps | 未测（需渲染端埋点，见第四节） | **未测** |
| 125% / 150% 缩放不错位 | 不错位 | 仅实测到 118%（本机主屏）；125%/150% 未覆盖 | **部分** |
| 点击穿透回归 | 通过 | 单测 14 条全绿；无人工点测 | **部分** |

## 二、冷启动

三次冷启动，从进程创建到就绪标记出现（独立模式的就绪标记是 `独立模式服务已监听`）：

```
run1 = 830 ms
run2 = 868 ms
run3 = 870 ms
```

判定线是 3 s，实测中位数 868 ms，余量约 3.4 倍。桌面模式（Electron 主进程 + Helper 拉窗）没有可用的墙钟就绪标记（GUI 无 stdout），未给出数字——这是量测缺口，不是「通过」。

## 三、空闲资源

采样方式：就绪后静置 10–14 s，再按 1 s 粒度采样进程树 45 s；CPU 用 `TotalProcessorTime` 实际增量 ÷ 墙钟 ÷ 核数（= 占单核百分比），内存取采样窗口内 `WorkingSet64` 之和的峰值。

| 形态 | 窗口 | 进程数 | 空闲 CPU | 常驻内存峰值 |
| --- | --- | --- | --- | --- |
| 独立模式（node 服务 + 桌面小窗） | 50 s | 2 | **0.01%** | **95.1 MB** |
| 桌面模式（Electron 主进程 + GPU + 渲染 + 网络 + helper） | 50.7 s | 6 | **0.1%** | **420.5 MB** |

- CPU 两项都远低于 2% 的门槛，**通过**。
- 内存：独立模式 95.1 MB 通过；**桌面模式 420.5 MB 超标 68%**。v1.3 的 250 MB 是按「单进程桌宠」估的，而这台机器上桌面模式是 node 宿主 + 5 个 Electron 进程的树，量级对不上。
- 口径提示：这是**开发态**桌面模式（`pnpm run start:desktop`，Electron 从 `~/.dsh/electron` 解包目录加载）。打包形态的数字未取到（见第五节）。

## 四、未测项与原因

| 项 | 为什么没测 | 要补什么 |
| --- | --- | --- |
| 动画 60 fps | 渲染端没有 fps 埋点；webm 解码与合成在渲染进程，主进程采样看不到 | 在 `runtime/electron-helper/renderer.js` 加 requestAnimationFrame 帧计数，经 `pet:*` 通道上报 |
| 125% / 150% 缩放 | 本机主屏是 118%，且改系统缩放属于改系统设置（本轮不做） | 用 `DSH_PET_SCALE=1.25 / 1.5` 强制缩放后量窗口几何，或换一台 125% 的机器 |
| 点击穿透的视觉/交互回归 | 需要人工点测；自动化要模拟鼠标并判定窗口命中区 | 单测已覆盖命中判定（`pointer-target.test.ts`），剩窗口级行为 |
| 多屏 | 本机单屏 | 多显示器环境复测 |

## 五、量测中发现的新问题（已登记风险）

### 打包产物启动即崩（P1）

```
dist-app/win-unpacked/dsh-pet.exe → 进程立即退出
  直接启动：STATUS_BREAKPOINT (0x80000003)，无 stdout/stderr
  Start-Process：HasExited=True，ExitCode=-2147483645 (0x80000003)
  crashpad：crashpad_client_win.cc:887 not connected
```

已排除的可能与证据：

- **不是缺文件**：解析 `app.asar` 头部确认 `runtime/bootstrap.mjs`（1239 B）、`runtime/electron-helper/**`（36 个文件）、`lib/{app,index,client,standalone,chat-panel}.js`、`package.json` 全部在包内。
- **不是环境变量**：本 shell 继承了 `ELECTRON_RUN_AS_NODE=1`（DSH 环境带入），会让 exe 当普通 Node 跑（表现为「秒退 exit 0」）；已用 `Remove-Item Env:` 清掉后重试，仍是 0x80000003，故排除。
- **不是应用代码**：同一份 `lib/app.js` 在开发态桌面模式下正常运行 50 s（本次内存/CPU 正是在那次采样里取的）。

未排除：asar 内 ESM 主入口（`main` 指向 `runtime/bootstrap.mjs`）在 Electron 45.5.0 下的加载路径。**M0 只验证了「能构建出绿色包」，从未运行过打包产物**，所以这项缺口从 M0 起就存在，不能断定是 M1 引入的回归。

### tsdown `clean: false`（已登记 R-18）

移除依赖后旧 chunk 会留在 `lib/` 里，实测会导致「源码删了、产物还在」。本轮已通过每次 `rm -rf lib dist-app` 规避。

## 六、复现方式

```powershell
# 冷启动（独立模式，跑 3 次取中位）
$sw = [Diagnostics.Stopwatch]::StartNew()
$p = Start-Process node -ArgumentList 'lib/standalone.js' -WorkingDirectory 'dsh-pet' -PassThru -RedirectStandardOutput out.txt
while (-not (Select-String -Path out.txt -Pattern '已监听' -Quiet)) { Start-Sleep -Milliseconds 25 }
$sw.ElapsedMilliseconds
taskkill /PID $p.Id /T /F

# 空闲 CPU / 内存
powershell -NoProfile -ExecutionPolicy Bypass -File docs/audit/sample-tree.ps1 -RootPid <pid> -Seconds 45
```

## 七、本轮的判定

M1 的两项硬门槛——**不装 DSH 可启动**、**冷启动 < 3 s**——已达标；CPU 远优于门槛；**内存（桌面模式 420.5 MB）未达标**，需要一轮针对性优化（Electron 内存参数、渲染进程与 helper 的合并/裁剪）才有望进 250 MB。

另外三项（fps、125%/150%、点击穿透人工回归）尚未取得数据，**不得计为通过**。