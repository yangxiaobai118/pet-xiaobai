/**
 * 设置页 HTML 外壳：左侧九分区导航 + 右侧内容区（信息架构见 docs/audit/PANEL-IA.md）。
 *
 * 九个分区：首页 / 聊天 / 助理 / 模型 / MCP / 插件 / 宠物 / 记忆 / 设置。只读页由
 * `./script/overview|dash|assistant|memory` 拼，宠物与设置共读一份 `PUT /config` 草稿
 * （两个「保存」按钮提交同一份体），模型区走 `/standalone-ai/settings`——两套保存各在自己的分区里。
 * 页面只在本机回环上由 ./server 提供；CSP 是 `style-src 'self'`，不许内联样式与脚本。
 * 图标走设置页自己的公开资源路径（/standalone-ai/icon.png）——不能用插件路由 /logo：
 * 浏览器取 favicon 不带 Origin 也不带令牌，会被判成文件来源而 403。
 * 导航项以 `data-tab` 声明，脚本按约定找 `panel-<tab>`，新增分区只需照此加一对按钮与面板。
 * @module pet-xiaobai/src/standalone/settings-page/chrome
 */

/** 设置页 HTML。 */
export const settingsPage = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><base href="/"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content">
<title>桌宠设置</title><link rel="icon" type="image/png" href="/standalone-ai/icon.png"><script src="/standalone-ai/scheme.js"></script><link rel="stylesheet" href="/standalone-ai/settings.css">
<script src="/standalone-ai/settings.js" defer></script><script src="/standalone-ai/chat-panel.js" defer></script></head><body>
<main class="shell">
<aside class="side">
<div class="brand"><img class="brandLogo" src="/standalone-ai/icon.png" alt=""><span>桌宠</span></div>
<nav class="nav" aria-label="设置分区"><div class="navList" role="tablist">
<div class="navGroup" role="presentation"><div class="navGroupTitle" role="presentation">概览</div>
<button type="button" class="navCell" role="tab" id="tab-dash" data-tab="dash" data-title="首页" aria-controls="panel-dash" aria-selected="true"><svg class="navGlyph" viewBox="0 0 16 16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"><rect x="2.4" y="2.4" width="4.6" height="4.6" rx="1.2"/><rect x="9" y="2.4" width="4.6" height="4.6" rx="1.2"/><rect x="2.4" y="9" width="4.6" height="4.6" rx="1.2"/><rect x="9" y="9" width="4.6" height="4.6" rx="1.2"/></g></svg><span class="navLabel">首页</span></button>
<button type="button" class="navCell" role="tab" id="tab-chat" data-tab="chat" data-title="聊天" aria-controls="panel-chat" aria-selected="false"><svg class="navGlyph" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3.4h10a1.1 1.1 0 0 1 1.1 1.1v5.6A1.1 1.1 0 0 1 13 11.2H8.2L5 13.6v-2.4H3a1.1 1.1 0 0 1-1.1-1.1V4.5A1.1 1.1 0 0 1 3 3.4Z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg><span class="navLabel">聊天</span></button>
</div>
<div class="navGroup" role="presentation"><div class="navGroupTitle" role="presentation">配置</div>
<button type="button" class="navCell" role="tab" id="tab-assistant" data-tab="assistant" data-title="助理" aria-controls="panel-assistant" aria-selected="false"><svg class="navGlyph" viewBox="0 0 16 16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"><path d="M6.6 9.4 9.4 6.6"/><path d="M7.4 4.6l1.2-1.2a2.6 2.6 0 0 1 3.7 3.7l-1.2 1.2"/><path d="M8.6 11.4l-1.2 1.2a2.6 2.6 0 0 1-3.7-3.7l1.2-1.2"/></g></svg><span class="navLabel">助理</span></button>
<button type="button" class="navCell" role="tab" id="tab-model" data-tab="model" data-title="模型" aria-controls="panel-model" aria-selected="false"><svg class="navGlyph" viewBox="0 0 16 16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.2 13.4 5v6L8 13.8 2.6 11V5z"/><path d="M8 8v5.8M8 8l5.4-3M8 8 2.6 5"/></g></svg><span class="navLabel">模型</span></button>
<button type="button" class="navCell" role="tab" id="tab-mcp" data-tab="mcp" data-title="MCP" aria-controls="panel-mcp" aria-selected="false"><svg class="navGlyph" viewBox="0 0 16 16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"><path d="M5.2 3.4v4.2a2.8 2.8 0 0 0 5.6 0V3.4"/><path d="M4 3.4h2.4M9.6 3.4H12"/><path d="M8 10.4V13"/></g></svg><span class="navLabel">MCP</span></button>
<button type="button" class="navCell" role="tab" id="tab-plugins" data-tab="plugins" data-title="插件" aria-controls="panel-plugins" aria-selected="false"><svg class="navGlyph" viewBox="0 0 16 16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"><path d="M3 6.2h2.2V4a1.4 1.4 0 1 1 2.8 0v2.2h2.2a1.4 1.4 0 1 1 0 2.8H8v2.2a1.4 1.4 0 1 1-2.8 0V9H3a1.4 1.4 0 1 1 0-2.8z"/></g></svg><span class="navLabel">插件</span></button>
</div>
<div class="navGroup" role="presentation"><div class="navGroupTitle" role="presentation">桌宠</div>
<button type="button" class="navCell" role="tab" id="tab-pets" data-tab="pets" data-title="宠物" aria-controls="panel-pets" aria-selected="false"><svg class="navGlyph" viewBox="0 0 16 16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"><path d="M3.4 10.6c0-2.4 1.9-4.6 4.6-4.6s4.6 2.2 4.6 4.6c0 1.5-1.2 2.4-2.4 2.4H5.8c-1.2 0-2.4-.9-2.4-2.4z"/><circle cx="5.4" cy="4.6" r="1.2"/><circle cx="10.6" cy="4.6" r="1.2"/></g></svg><span class="navLabel">宠物</span></button>
<button type="button" class="navCell" role="tab" id="tab-memory" data-tab="memory" data-title="记忆" aria-controls="panel-memory" aria-selected="false"><svg class="navGlyph" viewBox="0 0 16 16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"><path d="M4 2.8h8v10.4l-4-2.2-4 2.2z"/><path d="M6.2 6h3.6M6.2 8.4h3.6"/></g></svg><span class="navLabel">记忆</span></button>
</div>
<div class="navGroup" role="presentation"><div class="navGroupTitle" role="presentation">应用</div>
<button type="button" class="navCell" role="tab" id="tab-settings" data-tab="settings" data-title="设置" aria-controls="panel-settings" aria-selected="false"><svg class="navGlyph" viewBox="0 0 16 16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"><path d="M2.6 4.6h10.8M2.6 11.4h10.8"/><circle cx="6.2" cy="4.6" r="1.6" fill="currentColor" stroke="none"/><circle cx="9.8" cy="11.4" r="1.6" fill="currentColor" stroke="none"/></g></svg><span class="navLabel">设置</span></button>
</div>
</div></nav>
<div class="sideFoot">独立模式</div>
</aside>
<div class="main">
<div class="topbar"><h1 class="pageTitle" id="page-title">首页</h1><div class="searchBox" id="settings-search-box"><input class="searchInput" id="settings-search" type="search" placeholder="搜索设置…" aria-label="搜索设置" aria-keyshortcuts="Control+K Meta+K" aria-controls="settings-search-results" aria-expanded="false" role="combobox" aria-autocomplete="list" autocomplete="off" spellcheck="false"><div class="searchResults" id="settings-search-results" role="listbox" hidden></div></div><span class="dirty" id="dirty" hidden>有未保存的改动</span></div>
<div class="options">
<section class="panel" id="panel-dash" role="tabpanel" aria-labelledby="tab-dash">
<div class="scroll">
<div id="dash-cards"><p class="empty">正在读取本机状态…</p></div>
</div>
</section>
<section class="panel" id="panel-chat" role="tabpanel" aria-labelledby="tab-chat" hidden>
<div class="chatTabs" role="group" aria-label="聊天视图">
<button type="button" class="chip" id="chat-view-dialog" aria-pressed="true">对话</button>
<button type="button" class="chip" id="chat-view-history" aria-pressed="false">执行记录</button>
</div>
<div class="pet-chat-host" id="pet-chat-root"></div>
<div class="scroll" id="chat-history" hidden><div id="history-cards"><p class="empty">正在读取执行记录…</p></div></div>
</section>
<section class="panel" id="panel-assistant" role="tabpanel" aria-labelledby="tab-assistant" hidden>
<div class="scroll">
<div id="assistant-cards"><p class="empty">正在读取助理状态…</p></div>
</div>
</section>
<section class="panel" id="panel-model" role="tabpanel" aria-labelledby="tab-model" hidden>
<div class="scroll">
<div id="model-status"><p class="empty">正在读取模型状态…</p></div>
<div id="model-cards"></div>
<form id="settings" aria-describedby="privacy">
<details class="card foldCard" id="model-connect">
<summary class="foldSummary"><span class="foldText"><span class="foldTitle">模型连接</span><span class="foldDesc" id="model-connect-hint">独立模式自己连服务商，不经过 DSH；所有配置只保存在当前机器。</span></span><svg class="foldChevron" viewBox="0 0 20 20" aria-hidden="true"><path d="M6.5 3.5 14 10l-7.5 6.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></summary>
<div class="foldBody">
<p id="key-broken" class="note warn" hidden></p>
<div class="field"><span class="fieldLabel" id="service-label">服务商</span><div id="service-host"></div><p class="fieldHint" id="service-note">选定后自动填好协议与地址，密钥和模型按服务分开保存，换服务不会互相覆盖。自定义服务商没有余额接口。</p></div>
<div class="field"><span class="fieldLabel" id="protocol-label">接口协议</span><div id="protocol-host"></div></div>
<div class="field"><label for="baseUrl">接口地址（Base URL）</label><input id="baseUrl" name="baseUrl" type="url" placeholder="https://example.com/v1" maxlength="2048" spellcheck="false" aria-describedby="endpoint-note"><p class="fieldHint" id="endpoint-note">服务商提供的基础接口地址，支持 HTTP 与 HTTPS，通常以 /v1 结尾。不要把密钥放进地址。</p></div>
<div class="field"><label for="model">模型名称</label><div class="combo" id="model-combo"><input id="model" name="model" type="text" maxlength="200" placeholder="填写或拉取服务商的模型 ID，例如 deepseek-chat" spellcheck="false" aria-describedby="model-note"><button id="model-toggle" class="comboToggle" type="button" aria-label="拉取并选择模型" aria-haspopup="listbox" aria-expanded="false"></button></div><p class="fieldHint" id="model-note">可以直接手填；点右侧箭头向端点拉取可用列表后选择。拉取只用本次填写的地址与密钥，不会保存。</p><p class="status" id="model-result" role="status" aria-live="polite"></p></div>
<div class="field"><label for="apiKey"><span id="key-label">API 密钥</span> <span class="hintInline" id="key-state">尚未读取</span></label><span class="keyField"><input id="apiKey" name="apiKey" type="password" autocomplete="new-password" maxlength="8192" placeholder="留空保留已保存的密钥" aria-describedby="key-note"><button id="apiKey-eye" class="keyEye" type="button" aria-label="显示密码" aria-pressed="false"></button></span><div class="keyActions" id="key-actions" hidden><button id="key-delete" class="btn ghost" type="button">删除已保存的密钥</button></div><p id="key-note" class="fieldHint">密钥只写入本机配置，不会回显。留空会保留这个服务商已保存的那把；要彻底删除请点上面的按钮。</p></div>
<details class="foldBlock"><summary>语音密钥（DeepSeek / Azure）</summary><div class="foldBlockBody">
<div class="field"><label for="deepseekApiKey">DeepSeek 语音密钥 <span class="hintInline" id="deepseek-key-state">尚未读取</span></label><span class="keyField"><input id="deepseekApiKey" name="deepseekApiKey" type="password" autocomplete="new-password" maxlength="4096" placeholder="留空保留已保存的密钥" aria-describedby="deepseek-key-note"><button id="deepseekApiKey-eye" class="keyEye" type="button" aria-label="显示密码" aria-pressed="false"></button></span><div class="keyActions" id="deepseek-key-actions" hidden><button id="deepseek-key-delete" class="btn ghost" type="button">删除已保存的语音密钥</button></div><p id="deepseek-key-note" class="fieldHint">只给 DeepSeek 语音合成与识别用，和上面的对话密钥分开存——对话走别家服务商时也能单独用 DeepSeek 语音。留空则依次沿用「服务商选 DeepSeek 官方时的那把密钥」，最后才回落 DSH 凭据。</p></div>
<div class="field"><label for="azureSpeechKey">Azure 语音密钥 <span class="hintInline" id="azure-key-state">尚未读取</span></label><span class="keyField"><input id="azureSpeechKey" name="azureSpeechKey" type="password" autocomplete="new-password" maxlength="4096" placeholder="留空保留已保存的密钥" aria-describedby="azure-key-note"><button id="azureSpeechKey-eye" class="keyEye" type="button" aria-label="显示密码" aria-pressed="false"></button></span><div class="keyActions" id="azure-key-actions" hidden><button id="azure-key-delete" class="btn ghost" type="button">删除已保存的 Azure 密钥</button></div><p id="azure-key-note" class="fieldHint">只给 Azure AI Speech（<code>azure/</code> 音色）用。密钥不回显；留空保留已保存的那把，要彻底删除请点按钮。</p></div>
<div class="field"><label for="azureSpeechRegion">Azure 资源区域</label><input id="azureSpeechRegion" name="azureSpeechRegion" type="text" maxlength="64" placeholder="例如 eastasia" spellcheck="false" aria-describedby="azure-region-note"><p id="azure-region-note" class="fieldHint">订阅所在区域，决定合成端点的主机名。区域不是秘密，会随设置回显。密钥与区域都留空时，依次回落到 DSH 凭据与环境变量。</p></div>
</div></details>
<div class="field"><p class="fieldHint" id="balance-note">余额查询默认跟随上方服务商，用的就是这家已保存的那把密钥；想单独指定别家，在「余额」卡里选（即配置 <code>main.balanceProvider</code>）。自定义服务商没有余额接口。</p><div class="testRow"><button id="balance-btn" class="btn ghost" type="button" disabled>查询余额</button><span id="balance-result" class="status" role="status" aria-live="polite"></span></div></div>
<div class="testRow"><button id="test-btn" class="btn" type="button">测试连接</button><span id="test-result" class="status" role="status" aria-live="polite"></span></div>
</div>
</details>
<p id="privacy" class="fineprint">所有配置与密钥仅保存在当前机器。</p>
<div class="footer"><p class="status" id="status" role="status" aria-live="polite">正在读取本机设置…</p><button id="save" class="btn primary" type="submit" disabled>保存模型设置</button></div>
</form>
</div>
</section>
<section class="panel" id="panel-mcp" role="tabpanel" aria-labelledby="tab-mcp" hidden>
<div class="scroll">
<div id="mcp-cards"><p class="empty">正在读取 MCP 状态…</p></div>
</div>
</section>
<section class="panel" id="panel-plugins" role="tabpanel" aria-labelledby="tab-plugins" hidden>
<div class="scroll">
<div id="plugin-cards"><p class="empty">正在读取已装插件…</p></div>
<details class="card foldCard"><summary class="foldSummary"><span class="foldText"><span class="foldTitle">插件是什么</span><span class="foldDesc">插件 = 一份 plugin.json 声明 + 一个外部进程；先看这里了解规则。</span></span><svg class="foldChevron" viewBox="0 0 20 20" aria-hidden="true"><path d="M6.5 3.5 14 10l-7.5 6.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></summary>
<div class="foldBody">
<p class="cardHint">插件 = 一份 <code>plugin.json</code> 声明 + 一个外部进程（MCP stdio / http）。宿主不执行包里的 JS，代码在它自己的进程里跑。</p>
<p class="note">装进来先禁用；启用后它声明的 MCP server 才会挂进工具清单。命令必须在 <code>main.mcp.allowedRunners</code> 里，或指向包目录内的可执行文件。</p>
</div>
</details>
</div>
</section>
<section class="panel" id="panel-pets" role="tabpanel" aria-labelledby="tab-pets" hidden>
<div class="scroll">
<div id="pet-cards"><p class="empty">正在读取本机配置…</p></div>
<div class="footer"><p class="status" id="pet-status" role="status" aria-live="polite"></p><button class="btn primary" id="pet-save" type="button" disabled>保存宠物配置</button></div>
</div>
</section>
<section class="panel" id="panel-memory" role="tabpanel" aria-labelledby="tab-memory" hidden>
<div class="scroll">
<div id="memory-cards"><p class="empty">正在读取记忆概览…</p></div>
<div id="memory-config"></div>
</div>
</section>
<section class="panel" id="panel-settings" role="tabpanel" aria-labelledby="tab-settings" hidden>
<div class="scroll">
<div id="settings-cards"><p class="empty">正在读取本机配置…</p></div>
<div id="autostart-card"></div>
<details class="card foldCard"><summary class="foldSummary"><span class="foldText"><span class="foldTitle">安全</span><span class="foldDesc">密钥存放、本机令牌、审批策略。</span></span><svg class="foldChevron" viewBox="0 0 20 20" aria-hidden="true"><path d="M6.5 3.5 14 10l-7.5 6.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></summary>
<div class="foldBody"><div class="rowList">
<div class="rowItem"><span class="rowIcon">⚿</span><div class="rowMain"><span class="rowTitle">密钥存放</span><span class="rowDesc">全部配置与密钥只保存在当前机器；桌面版由 Electron safeStorage 加密，独立 CLI 是 0600 文件权限。</span></div><span class="badge ok"><span class="badgeDot"></span><span>仅本机</span></span></div>
<div class="rowItem"><span class="rowIcon">⛨</span><div class="rowMain"><span class="rowTitle">本机访问令牌</span><span class="rowDesc">页面与接口都靠这次运行的能力令牌（清掉地址里的片段后靠 HttpOnly cookie 续期）；重启会换新令牌。</span></div><span class="badge ok"><span class="badgeDot"></span><span>已启用</span></span></div>
<div class="rowItem"><span class="rowIcon">!</span><div class="rowMain"><span class="rowTitle">审批策略</span><span class="rowDesc">L2/L3 工具一律人工确认（30 秒超时即拒绝）；免审白名单在「MCP → 权限配置」里按工具开，只对 L0/L1 生效。</span></div><span class="badge off"><span class="badgeDot"></span><span>默认</span></span></div>
</div></div>
</details>
<div id="about-card"></div>
<div class="footer"><p class="status" id="settings-status" role="status" aria-live="polite"></p><button class="btn primary" id="settings-save" type="button" disabled>保存设置</button></div>
</div>
</section>
</div>
<div class="saveBar" id="save-bar" role="region" aria-label="待保存改动" hidden><p class="saveBarHint" id="save-bar-hint">有未保存的改动</p><div class="saveBarActions"><button type="button" class="btn ghost" id="discard-changes">放弃改动</button><button type="button" class="btn primary" id="save-bar-config" hidden>保存设置</button><button type="button" class="btn primary" id="save-bar-model" hidden>保存模型设置</button></div></div>
</div>
</main>
<div class="toastHost" id="toast-host" role="region" aria-label="状态提示" aria-live="polite"></div>
<noscript>需要启用 JavaScript 才能保存设置。请从桌宠右键菜单打开本页。</noscript>
</body></html>`;
