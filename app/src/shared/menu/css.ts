/**
 * 右键菜单样式：只列选择器与规则，注入由挂载侧统一负责。
 *
 * 不含交互逻辑。菜单是覆盖在网页与桌面内容之上的浮层，需要固定对比度，所以自带一套
 * 浅色调色盘、不读宿主 `--dsw-*` 变量：跟随主题会在深色背景上糊成一片，桌面渲染进程
 * 也不注入那组 token，两端看起来会不一样。
 * 必须始终成立：菜单配色只出现在本文件，调用方不得另行覆盖。
 * @module pet-xiaobai/src/shared/menu/css
 */

/** 菜单样式 —— 两端注入同一份。每级面板是独立的绝对定位盒子，位置由 JS 内联写入，互不嵌套。 */
export const MENU_CSS = [
  // 浮层固定浅色：对比度与两端口径一致，优先于跟随宿主主题。
  '.pet-xiaobai-menu{position:fixed;left:0;top:0;z-index:2147483000;color:#2b2b2b;font-size:13px;line-height:1.5;',
  "font-family:'Microsoft YaHei UI','Segoe UI','PingFang SC',sans-serif;user-select:none;pointer-events:auto}",
  '.pet-xiaobai-menu,.pet-xiaobai-menu *{box-sizing:border-box}',
  '.pet-xiaobai-menu-column{position:absolute;min-width:150px;max-width:300px;padding:4px;',
  'background:rgba(255,255,255,.98);border:1px solid rgba(0,0,0,.12);border-radius:8px;',
  'box-shadow:0 8px 28px rgba(0,0,0,.2);max-height:min(62vh,460px);overflow-y:auto;',
  // 自定义滚动条：Chromium 系走 ::-webkit-scrollbar，Firefox 走 scrollbar-width/scrollbar-color；
  // thumb 用 border + background-clip 内缩留白，与圆角白底协调。
  'scrollbar-width:thin;scrollbar-color:rgba(0,0,0,.22) transparent}',
  '.pet-xiaobai-menu-column::-webkit-scrollbar{width:8px;height:8px}',
  '.pet-xiaobai-menu-column::-webkit-scrollbar-track{background:transparent}',
  '.pet-xiaobai-menu-column::-webkit-scrollbar-thumb{background:rgba(0,0,0,.16);border-radius:4px;',
  'border:2px solid transparent;background-clip:content-box}',
  '.pet-xiaobai-menu-column::-webkit-scrollbar-thumb:hover{background:rgba(43,99,255,.4);',
  'border:2px solid transparent;background-clip:content-box}',
  '.pet-xiaobai-menu-column::-webkit-scrollbar-corner{background:transparent}',
  '.pet-xiaobai-menu-item{position:relative;display:flex;align-items:center;justify-content:space-between;',
  'gap:14px;padding:5px 12px;border-radius:6px;white-space:nowrap;cursor:default}',
  '.pet-xiaobai-menu-item:hover{background:rgba(43,99,255,.14)}',
  // 文字占满剩余宽度：菜单项是 space-between 的 flex 行，label 吃掉弹性空间后，箭头与 hint 才会贴右。
  // 按类名选而不是 `>span:first-child`——带缩略图的项里第一个子节点是 img。
  '.pet-xiaobai-menu-label{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}',
  // 配图缩略图：裁成方形小图，不参与拉伸；行高由它撑到 28+padding。
  '.pet-xiaobai-menu-thumb{width:28px;height:28px;border-radius:4px;object-fit:cover;flex:none;',
  'background:rgba(0,0,0,.06)}',
  // 带图的项：图与文字之间收窄（默认 14px 是给「文字 ↔ 箭头」的间距）
  '.pet-xiaobai-menu-item-pic{gap:8px}',
  // 右侧快捷键提示（菜单项 hint）：与 label 同一 flex 行，space-between 自动贴右
  '.pet-xiaobai-menu-hint{color:#9aa0a6;font-size:12px;flex:none;white-space:nowrap}',
  '.pet-xiaobai-menu-arrow{color:#9aa0a6;font-size:12px;flex:none}',
  // ---- 外观主题（见 docs/audit/UI-THEME.md）：属性挂在菜单根节点 .pet-xiaobai-menu 上 ----
  // 只覆盖自家类名，不碰宿主页面；四套主题都是浅色，守住本文件"固定浅色调色板"的约定。
  '[data-appearance=macos] .pet-xiaobai-menu-column{background:#f6f6f6f2;border:1px solid #0000001a;border-radius:10px;padding:5px;',
  'backdrop-filter:blur(24px) saturate(180%);-webkit-backdrop-filter:blur(24px) saturate(180%);box-shadow:0 10px 34px #0000002b}',
  '[data-appearance=macos] .pet-xiaobai-menu-item{border-radius:6px;padding:5px 10px;color:#1d1d1f}',
  '[data-appearance=macos] .pet-xiaobai-menu-item:hover{background:#0071e3;color:#fff}',
  '[data-appearance=macos] .pet-xiaobai-menu-item:hover .pet-xiaobai-menu-hint,[data-appearance=macos] .pet-xiaobai-menu-item:hover .pet-xiaobai-menu-arrow{color:#ffffffcc}',
  '[data-appearance=ios] .pet-xiaobai-menu-column{background:#fffffff7;border:1px solid #00000014;border-radius:14px;padding:6px;box-shadow:0 12px 40px #00000026}',
  '[data-appearance=ios] .pet-xiaobai-menu-item{border-radius:10px;padding:9px 12px;font-size:15px;color:#111}',
  '[data-appearance=ios] .pet-xiaobai-menu-item:hover{background:#007aff1f}',
  '[data-appearance=ios] .pet-xiaobai-menu-hint,[data-appearance=ios] .pet-xiaobai-menu-arrow{color:#8e8e93;font-size:13px}',
  '[data-appearance=glass] .pet-xiaobai-menu-column{background:#ffffff70;border:1px solid #ffffffb3;border-radius:16px;padding:6px;',
  'backdrop-filter:blur(22px) saturate(180%);-webkit-backdrop-filter:blur(22px) saturate(180%);box-shadow:0 14px 40px #1b2a4a26,inset 0 1px 0 #ffffffd9}',
  '[data-appearance=glass] .pet-xiaobai-menu-item{border-radius:9px;color:#14161b}',
  '[data-appearance=glass] .pet-xiaobai-menu-item:hover{background:#ffffffb3}',
  '[data-appearance=glass] .pet-xiaobai-menu-hint,[data-appearance=glass] .pet-xiaobai-menu-arrow{color:#5b6371}',
  // 不支持毛玻璃时退成高不透明度纯色：半透明但没有模糊会露出底下的宠物与页面，脏且难读。
  '@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){',
  '[data-appearance=glass] .pet-xiaobai-menu-column{background:#ffffffd9}',
  '}',
  // 配色模式（data-scheme=dark）：菜单与设置页共用同一份明暗偏好；system 由挂载侧解析成 dark/light。
  '.pet-xiaobai-menu[data-scheme=dark]{color:#e6e8ee}',
  '[data-scheme=dark] .pet-xiaobai-menu-column{background:rgba(30,33,40,.98);border:1px solid rgba(255,255,255,.12);box-shadow:0 10px 32px rgba(0,0,0,.55);scrollbar-color:rgba(255,255,255,.24) transparent}',
  '[data-scheme=dark] .pet-xiaobai-menu-column::-webkit-scrollbar-thumb{background:rgba(255,255,255,.18);border-radius:4px;border:2px solid transparent;background-clip:content-box}',
  '[data-scheme=dark] .pet-xiaobai-menu-column::-webkit-scrollbar-thumb:hover{background:rgba(96,165,250,.5);border:2px solid transparent;background-clip:content-box}',
  '[data-scheme=dark] .pet-xiaobai-menu-item:hover{background:rgba(96,165,250,.22)}',
  '[data-scheme=dark] .pet-xiaobai-menu-hint,[data-scheme=dark] .pet-xiaobai-menu-arrow{color:#9aa1ad}',
  '[data-scheme=dark] .pet-xiaobai-menu-thumb{background:rgba(255,255,255,.08)}',
  '[data-appearance=macos][data-scheme=dark] .pet-xiaobai-menu-column{background:#2c2c2ef2;border-color:#ffffff1f;box-shadow:0 10px 34px #00000080}',
  '[data-appearance=macos][data-scheme=dark] .pet-xiaobai-menu-item{color:#f5f5f7}',
  '[data-appearance=macos][data-scheme=dark] .pet-xiaobai-menu-item:hover{background:#0a84ff;color:#fff}',
  '[data-appearance=macos][data-scheme=dark] .pet-xiaobai-menu-item:hover .pet-xiaobai-menu-hint,[data-appearance=macos][data-scheme=dark] .pet-xiaobai-menu-item:hover .pet-xiaobai-menu-arrow{color:#ffffffcc}',
  '[data-appearance=macos][data-scheme=dark] .pet-xiaobai-menu-hint,[data-appearance=macos][data-scheme=dark] .pet-xiaobai-menu-arrow{color:#98989d}',
  '[data-appearance=ios][data-scheme=dark] .pet-xiaobai-menu-column{background:#1c1c1ef7;border-color:#ffffff14;box-shadow:0 12px 40px #00000080}',
  '[data-appearance=ios][data-scheme=dark] .pet-xiaobai-menu-item{color:#fff}',
  '[data-appearance=ios][data-scheme=dark] .pet-xiaobai-menu-item:hover{background:#0a84ff2e}',
  '[data-appearance=ios][data-scheme=dark] .pet-xiaobai-menu-hint,[data-appearance=ios][data-scheme=dark] .pet-xiaobai-menu-arrow{color:#98989d}',
  '[data-appearance=glass][data-scheme=dark] .pet-xiaobai-menu-column{background:#1c1f27d9;border-color:#ffffff26;box-shadow:0 14px 40px #00000080,inset 0 1px 0 #ffffff14}',
  '[data-appearance=glass][data-scheme=dark] .pet-xiaobai-menu-item{color:#f2f4f7}',
  '[data-appearance=glass][data-scheme=dark] .pet-xiaobai-menu-item:hover{background:#ffffff1c}',
  '[data-appearance=glass][data-scheme=dark] .pet-xiaobai-menu-hint,[data-appearance=glass][data-scheme=dark] .pet-xiaobai-menu-arrow{color:#98989d}',
  '@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){',
  '[data-appearance=glass][data-scheme=dark] .pet-xiaobai-menu-column{background:#1c1f27}',
  '}',
].join('');
