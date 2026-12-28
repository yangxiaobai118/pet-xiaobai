# 公开网页宠物（WEB-EMBED）交付说明

> 2026-12-28，分支 `independent-main`，版本 `v0.4.18`。发布包由 GitHub Actions 的
> `release-app` workflow 手动 dispatch 构建（本机不等待构建完成）。
> 目标：把独立模式的桌宠挂到自己的网站上（例如 `www.soulcold.com`），站点每个子页都显示、可点击聊天；
> 后台沿用现有设置页的模型 / MCP 配置能力；不把本机主服务的任何管理接口暴露到公网。

## 一、结论 / 一句话架构

```text
www.soulcold.com（SPA 根 layout 挂一次）
  └─ <script src="https://pet.soulcold.com/web/pet-widget.js" data-api="https://pet.soulcold.com" defer>
        │ HTTPS + 匿名访客 cookie
        ▼
Cloudflare / Caddy（TLS、WAF、限流）
  └─▶ pet.soulcold.com → 127.0.0.1:7341（公开网关，**独立的第二个监听器**）
        ├─ GET  /web/config /avatar /idle /pet-widget.js /pet-widget.css
        ├─ POST /web/session；GET /DELETE /web/history
        ├─ POST /web/chat、/web/chat/stream（SSE）
        └─▶ 独立的公开对话：不写 memory.json、不执行 MCP 工具、不写宠物状态
  管理员（本机 / SSH 隧道 / Cloudflare Access）
    └─▶ 127.0.0.1:3080（主服务）→ /standalone-ai/ 现有设置页（模型、MCP、权限等）
```

- **公开网关只提供 `/web/*`**，不转发 `/standalone-ai/`、`/pet-xiaobai/*`、`/agent/*`、`/shutdown`。
- **宠物前端**是独立的 `lib/pet-widget.js`（经典脚本，Shadow DOM，无 React / 无外部依赖）。
- **每个访客**有自己的匿名会话 cookie；对话历史只保存在网关内存，重启即清空，不进入用户 `memory.json`。
- **模型 / MCP 后台仍用现有设置页**：`模型` 分区配置服务商与密钥，`MCP` 分区配置服务与权限。
  公开网页的聊天**只使用模型配置与人设**；MCP 工具不进入公开网关（避免把管理员级能力暴露给匿名访客）。

## 二、网站怎么接（soulcold.com）

在站点**全局 layout / index.html**加一次：

```html
<script
  src="https://pet.soulcold.com/web/pet-widget.js"
  data-api="https://pet.soulcold.com"
  defer
></script>
```

- 站点是 SPA（Vue / React 等，切换子页不整页刷新）：放在根 layout / `index.html` 的 body 末尾即可；
  **不要放在每个路由页面组件里**，否则路由切换时组件卸载会把宠物一起销毁。
- 站点是传统多页站（整页跳转）：把同一段放进公共页脚 / 模板，所有子页都会出现；
  每次导航会重新挂载，聊天记录与位置由 cookie + `localStorage` 恢复，但正在输出的流会断。
  要“切页完全不断”，需改成 SPA / 局部路由刷新。
- 脚本会自己在 `document.documentElement` 下创建 `#pet-xiaobai-web-root`（Shadow DOM），
  不影响站点现有样式；位置、开关状态存 `localStorage`；聊天通过同源子域 cookie 恢复。
- 如果站点有 CSP，需要放行 `https://pet.soulcold.com`：`script-src`（脚本）、`style-src`（Shadow 里的 CSS link）、
  `connect-src`（API）、`img-src`（头像）、`media-src`（待机动画）。
- 没有 `data-api` 时会取脚本同源；脚本也可以直接从同源反代路径加载。

## 三、部署服务器（推荐 VPS / 容器）

1. 构建（或在已打包产物里直接使用）：

   ```bash
   cd app
   pnpm install --frozen-lockfile   # Node ≥ 22.12
   pnpm run bundle                  # 产出 lib/pet-widget.js、lib/standalone.js
   ```

   注意：`lib/standalone.js` 仍外部引用 `zod` / `openai` / `@anthropic-ai/sdk`，
   服务器上要保留 `app/node_modules`（或构建后 `pnpm install --prod`）；只拷一个 js 文件不够。

2. 在 `main-config.jsonc` 里打开（也可以在设置页「设置 → 公开网页宠物」保存，见第四节）：

   ```jsonc
   {
     "web": {
       "enabled": true,
       "port": 7341,
       "allowedOrigins": ["https://www.soulcold.com", "https://soulcold.com"],
       "trustProxy": true,
       "petId": "",             // 空 = 配置里的第一只宠物
       "sessionTtlMin": 1440,   // 访客会话 24h
       "historyRounds": 10,     // 每位访客保留 10 轮
       "maxInputChars": 2000,
       "requestsPerMinute": 20, // 按来源 IP
       "messagesPerDay": 200    // 每个访客会话每天
     }
   }
   ```

   说明：`web` 是 `main` 顶层段；只写部分子键也会用默认值补齐。`allowedOrigins` 只接受
   `scheme + host[:port]`（不能带路径、不能写 `*`）。同源页面不需要列入。

3. 启动独立模式（不需要 DSH）：

   ```bash
   node lib/standalone.js --port 3080
   # 或临时强制打开公开网关（仍需配置里的 allowedOrigins）
   node lib/standalone.js --port 3080 --web
   ```

   设置页/主服务仍在 `127.0.0.1:3080`；公开网关只监听 `127.0.0.1:7341`。`display` 为 `web` 的宠物
   不会启动 Electron 窗口；无图形环境的 Linux 服务器会自动跳过 Desktop Helper。

4. 反向代理（Caddy 示例，控制台域名用 Cloudflare 解析）：

   ```caddyfile
   pet.soulcold.com {
     reverse_proxy 127.0.0.1:7341 {
       header_up Host {host}
       header_up X-Forwarded-Host {host}
       header_up X-Forwarded-Proto {scheme}
       header_up X-Forwarded-For {remote_host}
     }
   }
   ```

   `trustProxy` 只有在网关确实只被可信反代访问时才打开；否则不要开，避免伪造 IP 头绕过限流。
   之后在 Cloudflare 侧配 DNS / WAF / 速率限制（可选）；`pet.soulcold.com` 与 `www.soulcold.com`
   同属 `soulcold.com`，访客 cookie 可以正常带。

5. **不要**把主服务的 `3080` 端口暴露到公网。管理员有两种安全进入方式：
   - SSH 隧道：`ssh -L 3080:127.0.0.1:3080 user@server`，本机浏览器打开
     `http://127.0.0.1:3080/standalone-ai/#token=...`（token 在服务器的 `standalone-runtime.json`）；
   - 或给主服务单独套 Cloudflare Access / 反向代理 + 强认证。设置页能改模型地址、密钥、MCP 命令，
     权限等同于服务器管理员。

   公开网关只监听回环；如果要在容器里部署，把 `7341` 通过同一台机上的反向代理暴露，不要映射到公网。

## 四、设置页新增的「公开网页宠物」卡片

位置：设置 → 公开网页宠物（折叠卡）。可改：

- 开启公开网页宠物网关（保存后**重启独立模式**生效）；
- 公开网关端口（默认 7341）；
- 允许嵌入的网站来源（逗号或换行分隔，例如 `https://www.soulcold.com, https://soulcold.com`）；
- 访客会话有效期、保留对话轮数、单条消息字数上限、每分钟请求上限、每日消息上限；
- 信任反向代理头（`trustProxy`，只在可信反代后面打开）。

模型配置在「模型」分区；人设沿用宠物的 `whisperPrompt`；对话模型优先用 `chatModel`（缺省跟随当前模型）。
保存后重启独立模式，让开关 / 端口 / 限额全部按新值生效。若模型未配置，`/web/config` 会回
`chatAvailable:false`，widget 会显示“管理员还没有配置模型”。

## 五、公开 API（仅 `/web/*`）

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/web/pet-widget.js` | 宠物 widget 脚本（可跨站用 `<script>` 加载） |
| GET | `/web/pet-widget.css` | widget 样式（Shadow DOM 通过 link 加载） |
| GET | `/web/config` | 公开宠物信息、头像 / 待机 URL、聊天可用性、限额与前端接口路径 |
| GET | `/web/avatar` | 公开宠物头像（按既有 `pet-avatar` / logo 规则，只回这一只） |
| GET | `/web/idle` | 待机 webm（有则回；支持 Range；没有则 404） |
| POST | `/web/session` | 建/复用匿名会话 cookie（HttpOnly、SameSite=Lax） |
| GET | `/web/history` | 当前访客的对话历史窗口 |
| DELETE | `/web/history` | 清空当前访客历史（不影响其他访客） |
| POST | `/web/chat` | 无工具、无持久化的文字聊天（JSON） |
| POST | `/web/chat/stream` | 同上，SSE：`start` → `delta`* → `done` / `error` |

所有 API 需要来源在同源或 `allowedOrigins` 内；写操作要求 `content-type: application/json`。
公开网关**没有** `/standalone-ai/*`、`/pet-xiaobai/*`、`/agent/*`、`/memory/*`、`/shutdown` 等路由。

## 六、安全与隐私边界（刻意收窄）

- 公开输入固定记成 `channel`（不可信来源），`generateChat` 会包成“外部数据”；**不接受网页端自报 origin**。
- 公开聊天不读写 `memory.json`、不写 `state` / `playback`、不扫描表情包 / 不执行动作、不调用 MCP 工具；
  只复用 `whisperPrompt` 人设与现有模型配置，并额外加一句“不要透露本机路径、密钥、管理员配置或其它访客内容”。
- 匿名会话只在网关进程内存里，按 cookie 隔离；有 TTL、每会话每日消息上限、按来源 IP 的滑动窗口限流；
  进程重启历史清空。不会把公开访客的对话混进用户桌面 / IM 的对话记忆。
- 头像 / 待机视频只从这只宠物的素材根解析，沿用 `resolveExisting` / `petAvatarFile` 的路径守卫，不开放任意文件。
- 错误文案不返回服务商细节（只回通用提示），日志只记错误码 / 错误类，不记访客正文。
- 公开网关不读取 / 不打印进程令牌；它不需要主服务的能力令牌。

## 七、验证记录（本轮）

- 定向单测：`web/chats/sessions/server` + `host/config/web` + `host/config/validate` + `standalone/options`
  + 设置页 `pets` / `globals` 共 53 项全过；完整 `pnpm test` **4277 条 / 4274 通过 / 0 失败 / 3 skip**。
- 浏览器冒烟（Playwright + 真 `lib/pet-widget.js`）：页面挂载 1 个 widget → 点击打开面板 → 输入发送 →
  SSE 流式回复显示 → SPA 式只改内容区页面组件不丢 → 整页刷新后同一 cookie 的聊天历史恢复；无控制台错误。
  截图：`D:/deepseek/.web-widget-smoke.png`（临时验证物，未入库）。
- 独立模式 CLI 冒烟（临时 APPDATA / DSH_HOME，不动用户数据）：`node lib/standalone.js --port <free> --web`
  → `/health` 200、`/web/config` 200 且只回公开字段、`/web/pet-widget.js` 200、公开网关端口上的
  `/standalone-ai/` 与 `/health` 均为 404。
- `bash docs/audit/gate.sh`（full，11 项）全 PASS；`pnpm run bundle` 产出 `lib/pet-widget.js`。
- 本轮验证未使用真实 Telegram / 用户的公网站点；正式接入时由站点加一行脚本、服务器反代即可。

## 八、已知边界 / 下一步

- 只在**独立模式（Node）**实现；Electron 桌面主窗口和 DSH Web 宿主没有挂载公开网关。
- 公开网关没有账号系统 / 管理员登录页：管理员通过 SSH 隧道 / Cloudflare Access / 反代认证保护主服务；
  访客是匿名的（cookie）。如需登录后个性化，需再接账号体系。
- 访客对话是内存态，重启清空；多实例横向扩展需要共享存储（Redis / SQLite / D1 等）并把会话表外置。
- 公开访客不能使用 MCP / 工具 / 图片上传 / 语音；以后要做远程只读 MCP + 审批界面，需要单独的设计与权限模型。
- `petId` 目前只在配置文件里选（设置页暂未暴露）；`requestsPerMinute` / 会话 TTL 在进程启动时取值，
  改后重启最稳。
- Web Workers / Cloudflare Workers 不能跑这个 Node 网关（依赖 `node:http`、文件与内存态）；
  纯 Workers 需要另写一个仅展示 + 聊天 + 远程 HTTP MCP 的精简后端。本交付保留以后把公开 API 换成
  Worker BFF 的接口形状（`/web/*` + 匿名会话 + SSE）。
