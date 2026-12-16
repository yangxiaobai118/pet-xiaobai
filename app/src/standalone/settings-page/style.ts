/**
 * 设置页样式：照 DSH 设置对话框的令牌与排版写成一份普通 CSS。
 *
 * 令牌值取自 dsh-client-ui-theme 与 dsh-client-ui-settings-general 的浅色主题，
 * 名字保持 `--dsw-*` 原样，改版时能对着上游逐项核对。
 * 不内联样式、不引 CDN：页面 CSP 是 default-src 'none'。
 * @module pet-xiaobai/src/standalone/settings-page/style
 */
import { PANEL_CSS } from '../../client/chat/panel-css.ts';

/** 设置页样式表。 */
export const settingsStyle = `:root{
  color-scheme:light;
  --dsw-static-neutral-bluish-00:#fff;--dsw-static-neutral-bluish-50:#f9fafb;--dsw-static-neutral-bluish-75:#f1f3f5;
  --dsw-static-neutral-bluish-100:#ebeef2;--dsw-static-neutral-bluish-200:#e1e5ee;--dsw-static-neutral-bluish-300:#cfd3d6;
  --dsw-static-neutral-bluish-600:#6b7280;--dsw-static-neutral-bluish-700:#61666b;--dsw-static-neutral-bluish-1000:#0f1115;
  --dsw-static-blue-500:#3b82f6;--dsw-static-red-500:#ef4444;--dsw-static-green-600:#15803d;
  --dsw-alias-bg-base:var(--dsw-static-neutral-bluish-50);--dsw-alias-bg-layer-2:var(--dsw-static-neutral-bluish-00);
  --dsw-alias-label-primary:var(--dsw-static-neutral-bluish-1000);--dsw-alias-label-secondary:var(--dsw-static-neutral-bluish-700);
  --dsw-alias-label-tertiary:var(--dsw-static-neutral-bluish-600);
  --dsw-alias-border-l1:#0000000a;--dsw-alias-border-l2:#0000001a;--dsw-alias-border-l3:#0000001f;--dsw-alias-border-l4:#00000029;
  --dsw-alias-interactive-bg-hover:#2631480f;--dsw-alias-interactive-bg-active:#2631481a;
  --dsw-alias-settings-card-fill:var(--dsw-alias-bg-layer-2);--dsw-alias-settings-card-stroke:var(--dsw-alias-border-l4);
  --dsw-specific-sidebar-nav-item-active:var(--dsw-static-neutral-bluish-100);
  --dsw-elevation-prominent:0 0 0 .5px var(--dsw-alias-border-l4),0 3px 8px 0 #0000000a,0 0 20px 0 #0000000d;
  --dsw-alias-bg-mask-1:#0000003d;
  --dsw-radius-xs:4px;--dsw-radius-sm:8px;--dsw-radius-md:12px;--dsw-radius-lg:16px;--dsw-radius-panel:28px;
  --dsw-font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei UI",sans-serif;
  --dsh-scrollbar-thumb:var(--dsw-alias-border-l4);--dsh-scrollbar-thumb-hover:var(--dsw-alias-border-l3);
  --dsh-sidebar-width:208px;--dsh-content-width:880px;
  --dsw-static-neutral-00:#fff;--dsw-alias-bg-layer-1:var(--dsw-static-neutral-bluish-00);
  --dsw-font-s-14:14px/1.55 var(--dsw-font-family);--dsw-font-xxs-12:12px/1.55 var(--dsw-font-family);
  --dsw-font-xxxs-11:11px/1.45 var(--dsw-font-family);
  --dsw-radius-xl:20px;
  --dsw-specific-bubble:#e8f0fe;--dsw-specific-input-major:var(--dsw-alias-bg-layer-2);
  --dsw-alias-bg-module-platform:var(--dsw-static-neutral-bluish-75);--dsw-alias-bg-multi-select:#3b82f61a;
  --dsw-alias-button-info-fill:var(--dsw-static-blue-500);--dsw-alias-button-info-hover:#2f6fe0;
  --dsw-alias-interactive-bg-hover-danger:#ef44441a;
  --dsw-alias-label-caption:var(--dsw-static-neutral-bluish-600);
  --dsw-alias-label-primary-foreground:var(--dsw-static-neutral-bluish-00);
  --dsw-alias-state-business-primary:var(--dsw-static-blue-500);
  --dsw-alias-state-error-primary:var(--dsw-static-red-500);--dsw-alias-state-error-secondary:var(--dsw-static-red-500);
  --dsw-alias-tooltip-bg:#1f2329;
  --ds-ease-in-out:cubic-bezier(.4,0,.2,1);--ds-transition-duration-fast:.12s;
}
*{box-sizing:border-box}
[hidden]{display:none!important}
html,body{height:100%}
body{margin:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:14px/1.55 var(--dsw-font-family);-webkit-font-smoothing:antialiased}
a{color:var(--dsw-static-blue-500)}
::-webkit-scrollbar{width:10px;height:10px}::-webkit-scrollbar-thumb{background:var(--dsh-scrollbar-thumb);border-radius:99px;border:3px solid transparent;background-clip:content-box}::-webkit-scrollbar-thumb:hover{background:var(--dsh-scrollbar-thumb-hover);background-clip:content-box}
.shell{display:grid;grid-template-columns:var(--dsh-sidebar-width) minmax(0,1fr);width:100vw;height:100vh;overflow:hidden;background:var(--dsw-alias-bg-base)}
.side{display:flex;flex-direction:column;min-width:0;min-height:0;padding:14px 10px 10px;background:var(--dsw-alias-bg-layer-2);border-right:1px solid var(--dsw-alias-border-l2)}
.brand{display:flex;align-items:center;gap:9px;padding:2px 8px 14px;font-size:14px;font-weight:600;line-height:22px;color:var(--dsw-alias-label-primary)}
.brandLogo{flex:none;width:24px;height:24px;border-radius:var(--dsw-radius-sm);object-fit:cover;background:var(--dsw-alias-bg-layer-1)}
.nav{display:flex;flex:1;flex-direction:column;min-width:0;min-height:0}
.navList{display:flex;flex-direction:column;gap:2px;min-height:0;overflow-y:auto}
.navCell{display:flex;align-items:center;gap:9px;height:36px;padding:0 10px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer}
.navCell:hover{background:var(--dsw-alias-interactive-bg-hover)}
.navCell[aria-selected=true]{background:var(--dsw-specific-sidebar-nav-item-active);color:var(--dsw-alias-label-primary);font-weight:500}
.navGlyph{flex:none;width:16px;height:16px;display:block}
.navLabel{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.navGroup{display:flex;flex-direction:column;gap:2px}
.navGroup+.navGroup{margin-top:8px}
.navGroupTitle{padding:0 10px 3px;font-size:11px;line-height:16px;font-weight:600;color:var(--dsw-alias-label-tertiary)}
.sideFoot{flex:none;margin-top:10px;padding:9px 10px 2px;border-top:1px solid var(--dsw-alias-border-l1);font-size:11px;line-height:1.5;color:var(--dsw-alias-label-tertiary)}
.main{display:flex;flex-direction:column;min-width:0;min-height:0}
.topbar{flex:none;display:flex;align-items:center;justify-content:space-between;gap:16px;height:56px;padding:0 30px;background:var(--dsw-alias-bg-layer-2);border-bottom:1px solid var(--dsw-alias-border-l1)}
.pageTitle{margin:0;font-size:15px;font-weight:600;line-height:24px;color:var(--dsw-alias-label-primary)}
.dirty{display:inline-flex;align-items:center;height:22px;padding:0 10px;border:1px solid var(--dsw-alias-border-l3);border-radius:999px;background:var(--dsw-alias-bg-layer-1);font-size:11px;line-height:1;color:var(--dsw-alias-label-secondary);white-space:nowrap}
/* P2：右下角 toast（状态反馈统一；与行内 status 并存）。 */
.toastHost{position:fixed;right:20px;bottom:64px;z-index:95;display:flex;flex-direction:column-reverse;align-items:flex-end;gap:8px;max-width:min(360px,calc(100vw - 24px));pointer-events:none}
.toast{pointer-events:auto;max-width:100%;padding:10px 12px;border:1px solid var(--dsw-alias-border-l3);border-left:3px solid var(--dsw-static-blue-500);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-elevation-prominent);font-size:12.5px;line-height:1.5;word-break:break-word;cursor:pointer;transition:opacity .18s ease,transform .18s ease}
.toast[data-kind=ok]{border-left-color:var(--dsw-static-green-600)}
.toast[data-kind=error]{border-left-color:var(--dsw-static-red-500)}
.toast[data-kind=info]{border-left-color:var(--dsw-static-blue-500)}
.toast.out{opacity:0;transform:translateY(4px)}
/* P1：顶栏搜索（Ctrl/⌘+K）。结果是一层下拉，不改变九个分区的 DOM。 */
.searchBox{position:relative;flex:0 1 240px;min-width:0;margin-left:auto}
.searchInput{display:block;width:100%;height:32px;padding:0 10px;border:1px solid var(--dsw-alias-border-l4);border-radius:999px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:12.5px/1.2 var(--dsw-font-family);-webkit-appearance:none;appearance:none}
.searchInput::placeholder{color:var(--dsw-alias-label-tertiary)}
.searchInput:focus{outline:none;border-color:var(--dsw-static-blue-500);box-shadow:0 0 0 3px #3b82f61f}
.searchResults{position:absolute;top:calc(100% + 6px);left:0;z-index:70;width:min(360px,calc(100vw - 24px));max-height:min(420px,70vh);overflow-y:auto;padding:6px;border:1px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2);box-shadow:var(--dsw-elevation-prominent)}
.searchItem{display:flex;flex-direction:column;align-items:flex-start;gap:2px;width:100%;padding:8px 10px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer}
.searchItem:hover,.searchItem.active{background:var(--dsw-alias-interactive-bg-hover)}
.searchItemHead{display:flex;align-items:baseline;gap:8px;max-width:100%}
.searchItemTab{flex:none;font-size:10px;line-height:1.6;color:var(--dsw-alias-label-tertiary)}
.searchItemTitle{font-size:12.5px;font-weight:500;line-height:1.5;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.searchItemHint{max-width:100%;font-size:11px;line-height:1.5;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.searchItem mark{background:var(--dsw-alias-bg-multi-select);color:inherit;border-radius:2px}
.searchEmpty{padding:10px;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.searchFlash{outline:2px solid var(--dsw-static-blue-500);outline-offset:2px;border-radius:var(--dsw-radius-sm)}
.options{display:flex;flex:1;flex-direction:column;min-width:0;min-height:0}
.panel{display:flex;flex:1;flex-direction:column;min-height:0;overflow:hidden}
.scroll{flex:1;min-height:0;overflow-y:auto;padding:22px 30px 4px}
.scroll>*{width:100%;max-width:var(--dsh-content-width);margin-left:auto;margin-right:auto}
/* 对话面板自己管内边距与滚动，这里只负责给它一个确定高度的容器；宽度与配置页对齐。 */
.pet-chat-host{display:flex;flex:1;flex-direction:column;min-height:0;overflow:hidden;width:100%;max-width:var(--dsh-content-width);margin-left:auto;margin-right:auto}
.card{background:var(--dsw-alias-settings-card-fill);border:1px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-lg);padding:18px 20px;margin-bottom:14px}
.card:first-child{margin-top:2px}
.cardHead{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin:0 0 4px}
.cardTitle{margin:0;font-size:15px;font-weight:600;line-height:22px}
.cardHint{margin:0 0 12px;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-tertiary)}
.field{margin:12px 0 0}
.field>label,.fieldLabel{display:block;margin:0 0 6px;font-size:13px;font-weight:500;color:var(--dsw-alias-label-secondary)}
.fieldHint{margin:6px 0 0;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-tertiary)}
.fieldHint[data-error=true]{color:var(--dsw-static-red-500)}
.fieldHint[data-ok=true]{color:#15803d}
.row{display:flex;gap:8px;align-items:center}
.row>input{flex:1;min-width:0}
input[type=text],input[type=url],input[type=password],input[type=number],select,textarea{display:block;width:100%;min-height:36px;padding:7px 10px;border:1px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:14px}
textarea{min-height:72px;resize:vertical;line-height:1.6}
/* P0：输入列限宽（卡片可以更宽，控件不拉满整行）；选择器 / 眼睛按钮跟着自己的容器一起收窄。 */
.scroll input[type=text],.scroll input[type=url],.scroll input[type=password],.scroll textarea{max-width:640px}
.scroll input[type=number]{max-width:160px}
.scroll select{max-width:420px}
.scroll .select{max-width:420px}
.scroll .combo,.scroll .keyField,.scroll .row{max-width:640px}
/* P1：数字框步进按钮（- / +）；输入框保留原 max-width，包装器只包住这一组控件。 */
.scroll .numberStepper{display:flex;align-items:center;gap:6px;max-width:240px}
.scroll .numberStepper input[type=number]{flex:1;width:100%;min-width:0;max-width:160px}
.scroll .numberStepper .stepBtn{display:inline-flex;align-items:center;justify-content:center;flex:none;width:32px;height:36px;padding:0;font-size:16px;line-height:1}
input:hover,select:hover,textarea:hover{border-color:var(--dsw-static-neutral-bluish-300)}
/* :where() 把元素选择器权重降到 0：对话面板用「外层容器 focus-within 变色」代替逐控件焦点环，
   保持 input:focus-visible 的 (0,1,1) 会压过面板里的 .pet-chat-input{outline:none}，把焦点环画进输入框。 */
:where(input,select,textarea,button):focus-visible,.navCell:focus-visible{outline:2px solid var(--dsw-static-blue-500);outline-offset:1px}
input:disabled,select:disabled,textarea:disabled{background:var(--dsw-static-neutral-bluish-50);color:var(--dsw-alias-label-tertiary);cursor:not-allowed}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.grid3{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}
.rowCheck{display:flex;align-items:flex-start;gap:10px;padding:9px 0;border-top:1px solid var(--dsw-alias-border-l1);cursor:pointer}
.rowCheck:first-of-type{border-top:0}
.rowCheck input{width:16px;height:16px;margin:3px 0 0;accent-color:var(--dsw-static-blue-500);flex:none}
.rowCheckText{min-width:0}
.rowCheckTitle{display:block;font-size:13px;font-weight:500;color:var(--dsw-alias-label-primary);line-height:1.5}
.rowCheckHint{display:block;font-size:12px;line-height:1.55;color:var(--dsw-alias-label-tertiary)}
.btn{height:32px;padding:0 14px;border:1px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:500 13px/1 var(--dsw-font-family);cursor:pointer;white-space:nowrap}
.btn:hover{background:var(--dsw-alias-interactive-bg-hover)}
.btn:active{background:var(--dsw-alias-interactive-bg-active)}
.btn.primary{background:var(--dsw-alias-label-primary);border-color:transparent;color:#fff}
.btn.primary:hover{opacity:.88}
.btn.ghost{border-color:transparent;color:var(--dsw-alias-label-secondary)}
.btn:disabled{opacity:.5;cursor:not-allowed}
.tabs{display:flex;gap:4px;flex-wrap:wrap;margin:0 0 12px}
.tab{height:30px;padding:0 12px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:500 13px/1 var(--dsw-font-family);cursor:pointer}
.tab:hover{background:var(--dsw-alias-interactive-bg-hover)}
.tab[aria-selected=true]{background:var(--dsw-specific-sidebar-nav-item-active);color:var(--dsw-alias-label-primary)}
.footer{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px 0;border-top:1px solid var(--dsw-alias-border-l1)}
.saveBar{position:sticky;bottom:0;z-index:30;flex:none;display:flex;align-items:center;justify-content:space-between;gap:16px;padding:10px 30px;background:var(--dsw-alias-bg-layer-2);border-top:1px solid var(--dsw-alias-border-l2);box-shadow:0 -4px 14px #0000000a}
.saveBarHint{margin:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}
.saveBarActions{display:flex;align-items:center;gap:8px;margin-left:auto}
.aboutRow{display:flex;gap:10px;align-items:flex-start;padding:6px 0;border-top:1px solid var(--dsw-alias-border-l1);font-size:12px;line-height:1.6}
.aboutRow:first-child{border-top:0}
.aboutKey{flex:none;width:72px;color:var(--dsw-alias-label-tertiary)}
.aboutValue,.aboutLink{flex:1;min-width:0;color:var(--dsw-alias-label-secondary);word-break:break-all;user-select:text}
.aboutLink{color:var(--dsw-static-blue-500);text-decoration:none}
.aboutLink:hover{text-decoration:underline}
.status{margin:0;min-height:20px;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-tertiary)}
.status[data-error=true]{color:var(--dsw-static-red-500)}
.status[data-ok=true]{color:var(--dsw-static-green-600)}
.pathRow{display:flex;align-items:center;gap:8px;padding:6px 0;font-size:12px;color:var(--dsw-alias-label-secondary);border-top:1px solid var(--dsw-alias-border-l1)}
.pathRow:first-child{border-top:0}
.pathKey{flex:none;width:80px;color:var(--dsw-alias-label-tertiary)}
.pathValue{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,"SF Mono",Consolas,monospace;font-size:11.5px}
.hintInline{font-weight:400;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.testRow{display:flex;align-items:center;gap:12px;margin-top:14px;flex-wrap:wrap}
/* 「新增通道」那一排：下拉按内容宽，别把整行占满、把按钮挤到下一行。 */
.testRow select{flex:none;width:auto;min-width:200px;max-width:260px}
/* ---- 全设置页共用：可折叠卡片（foldCard） ---- */
.foldCard{padding:0}
.foldSummary{display:flex;align-items:center;gap:12px;padding:14px 20px;list-style:none;cursor:pointer;border-radius:calc(var(--dsw-radius-lg) - 1px);transition:background .12s ease}
.foldSummary::-webkit-details-marker{display:none}
.foldSummary:hover{background:var(--dsw-alias-interactive-bg-hover)}
.foldSummary:active{background:var(--dsw-alias-interactive-bg-active)}
.foldSummary:focus-visible{outline:2px solid var(--dsw-static-blue-500);outline-offset:-2px}
.foldCard[open]>.foldSummary{border-bottom-left-radius:0;border-bottom-right-radius:0}
.foldText{min-width:0;display:flex;flex-direction:column;gap:3px}
.foldTitle{font-size:15px;font-weight:600;line-height:22px;color:var(--dsw-alias-label-primary)}
.foldDesc{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.foldChevron{margin-left:auto;flex:none;width:20px;height:20px;color:var(--dsw-alias-label-secondary);opacity:.7;transition:transform .18s var(--ds-ease-in-out),opacity .15s ease}
.foldSummary:hover .foldChevron{opacity:1}
.foldCard[open]>.foldSummary .foldChevron{transform:rotate(90deg);opacity:.9}
.foldBody{padding:2px 20px 18px}
.foldBlock{margin:14px 0 0;border-top:1px solid var(--dsw-alias-border-l1);padding-top:12px}
.foldBlock>summary{list-style:none;cursor:pointer;font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary);display:flex;align-items:center;gap:8px;padding:3px 0}
.foldBlock>summary::-webkit-details-marker{display:none}
.foldBlock>summary:hover{color:var(--dsw-alias-label-primary)}
.foldBlock>summary::before{content:'';flex:none;width:6px;height:6px;margin-left:2px;border-right:1.5px solid var(--dsw-alias-label-tertiary);border-bottom:1.5px solid var(--dsw-alias-label-tertiary);transform:rotate(-45deg);transform-origin:center;transition:transform .16s var(--ds-ease-in-out)}
.foldBlock[open]>summary::before{transform:rotate(45deg)}
.foldBlockBody{padding-top:8px}
/* ---- MCP 分区：摘要条 / 页签 / 折叠的服务行 / 工具筛选 ---- */
.summaryCard{padding:14px 18px;display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap}
.summaryMain{min-width:0;display:flex;flex-direction:column;gap:2px}
.summaryLine{margin:0;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary)}
.summaryFile{margin:0;font-size:11px;line-height:1.5;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:640px}
.summaryActions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-left:auto}
.sectionTabs{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 12px}
.expanderChevron{flex:none;width:18px;height:18px;color:var(--dsw-alias-label-tertiary);opacity:.75;transition:transform .16s var(--ds-ease-in-out),opacity .15s ease}
.expanderChevron.isOpen{transform:rotate(90deg);opacity:.95}
.toolGroupHead:hover .expanderChevron,.toolHead:hover .expanderChevron,.serverHead:hover ~ .rowIcon .expanderChevron{opacity:1}
.rowMain.serverHead{border:0;background:transparent;padding:0;text-align:left;font:inherit;color:inherit;cursor:pointer;align-items:flex-start}
.rowMain.serverHead:hover .rowTitle{text-decoration:underline;text-decoration-color:var(--dsw-alias-border-l3);text-underline-offset:3px}
.rowItem.serverRow{flex-wrap:wrap;align-items:flex-start}
.rowItem.serverRow .rowIcon{margin-top:2px}
.rowItem.serverRow .rowActions{flex-wrap:wrap;justify-content:flex-end}
.serverFields{flex:0 0 100%;min-width:0;padding:2px 0 0 44px}
.toolFilters{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 8px}
.scroll input.toolSearch{flex:1;min-width:200px;max-width:420px}
.toolGroup{border-top:1px solid var(--dsw-alias-border-l1);padding:2px 0}
.toolGroup:first-child{border-top:0}
.toolGroupHead{display:flex;align-items:center;gap:8px;width:100%;padding:9px 0;border:0;background:transparent;color:var(--dsw-alias-label-primary);font:500 13px/1.4 var(--dsw-font-family);text-align:left;cursor:pointer}
.toolGroupHead:hover{background:var(--dsw-alias-interactive-bg-hover)}
.toolGroupName{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.toolGroupCount{flex:none;font-size:11px;color:var(--dsw-alias-label-tertiary)}
.toolRow{padding:0 0 0 4px}
.toolHead{display:flex;align-items:center;gap:8px;width:100%;padding:8px 0;border:0;background:transparent;color:var(--dsw-alias-label-primary);font:500 12.5px/1.5 var(--dsw-font-family);text-align:left;cursor:pointer}
.toolHead:hover{background:var(--dsw-alias-interactive-bg-hover)}
.toolName{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,"SF Mono",Consolas,monospace;font-size:12px;font-weight:400}
.toolDetail{margin:0 0 8px 22px;padding:8px 10px;border-radius:var(--dsw-radius-sm);background:var(--dsw-static-neutral-bluish-50)}
.toolDesc{margin:0 0 8px;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary);word-break:break-word}
.toolPerm{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.toolPerm .select{width:200px;flex:none}
.toolPerm .rowCheck{border-top:0;padding:0}
.toolMore{height:26px;margin:2px 0 8px;padding:0 10px;font-size:12px}
.mcpToolCount{margin:2px 0 6px}
.combo{position:relative;display:flex;align-items:center}
.combo input{padding-right:40px}
.comboToggle{position:absolute;right:4px;display:flex;align-items:center;justify-content:center;width:28px;height:28px;border:0;border-radius:var(--dsw-radius-xs);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer}
.comboToggle:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.comboToggle:disabled{opacity:.45;cursor:not-allowed}
.keyActions{display:flex;justify-content:flex-end;margin-top:8px}
.keyActions .btn{height:26px;padding:0 10px;font-size:12px}
/* 密码框 + 眼睛：只做「显示/隐藏正在输入的值」，已保存的密钥仍不回显。 */
.keyField{position:relative;display:block}
.keyField input{padding-right:44px}
.keyEye{position:absolute;right:6px;top:50%;transform:translateY(-50%);display:grid;place-items:center;width:32px;height:32px;padding:0;border:0;border-radius:var(--dsw-radius-xs);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer}
.keyEye:hover{background:var(--dsw-alias-interactive-bg-hover)}
.keyEye svg{width:18px;height:18px}
.keyEye .eyeSlash{display:none}
.keyEye[data-visible=true] .eyeIcon{display:none}
.keyEye[data-visible=true] .eyeSlash{display:block}
.avatarRow{display:flex;align-items:center;gap:12px;margin:0 0 14px}
.avatarImg{flex:none;width:56px;height:56px;border-radius:var(--dsw-radius-md);border:1px solid var(--dsw-alias-border-l2);object-fit:cover;background:var(--dsw-alias-bg-layer-1)}
.avatarBox{display:flex;flex-direction:column;gap:6px;min-width:0;align-items:flex-start}
.avatarBox .fieldHint{margin:0}
.avatarBox .status{margin:0;min-height:0}
.gridTight{margin-top:14px}
.fieldTight{margin:0}
.fineprint{margin:8px 0 0;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.petBar{display:flex;align-items:center;gap:8px;margin:0 0 10px}
.select{position:relative}
.selectTrigger{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;min-height:36px;padding:7px 10px;border:1px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;text-align:left;cursor:pointer}
.selectTrigger:hover:not(:disabled){border-color:var(--dsw-static-neutral-bluish-300)}
.selectTrigger:disabled{background:var(--dsw-static-neutral-bluish-50);color:var(--dsw-alias-label-tertiary);cursor:not-allowed}
.selectValue{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.selectChevron{flex:none;width:16px;height:16px;color:var(--dsw-alias-label-tertiary);transition:transform .1s ease}
.selectTrigger[aria-expanded=true] .selectChevron{transform:rotate(180deg)}
.selectMenu{position:fixed;z-index:60;margin:0;padding:4px;list-style:none;overflow-y:auto;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);box-shadow:var(--dsw-elevation-prominent)}
.selectGroup{padding:6px 10px 2px;font-size:12px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.selectItem{padding:7px 10px;border-radius:var(--dsw-radius-sm);font-size:14px;line-height:20px;color:var(--dsw-alias-label-primary);cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.selectItem:hover,.selectItem.active{background:var(--dsw-alias-interactive-bg-hover)}
.selectItem[aria-selected=true]{background:var(--dsw-specific-sidebar-nav-item-active);font-weight:500}
.selectSearchRow{position:sticky;top:0;z-index:1;margin:-4px -4px 4px;padding:6px;background:var(--dsw-alias-bg-layer-2);border-bottom:1px solid var(--dsw-alias-border-l3)}
.selectSearch{width:100%;box-sizing:border-box;padding:6px 8px;font-size:14px;line-height:20px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);outline:none}
.selectEmpty{padding:8px 10px;font-size:13px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dialogMask{position:fixed;inset:0;z-index:80;display:flex;align-items:center;justify-content:center;padding:24px;background:var(--dsw-alias-bg-mask-1)}
.dialog{width:min(420px,100%);padding:20px 22px 16px;border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-2);box-shadow:var(--dsw-elevation-prominent)}
.dialogTitle{margin:0 0 8px;font-size:15px;font-weight:600;line-height:22px}
.dialogText{margin:0;font-size:13px;line-height:1.65;color:var(--dsw-alias-label-secondary);white-space:pre-line;word-break:break-word}
.dialogActions{display:flex;justify-content:flex-end;gap:8px;margin-top:18px}
.personaWrap{position:relative}
.personaCount{position:absolute;right:10px;bottom:8px;padding:2px 5px;border-radius:var(--dsw-radius-xs);background:var(--dsw-alias-bg-layer-2);font-size:11px;line-height:1.2;color:var(--dsw-alias-label-tertiary);pointer-events:none}
.btn.danger{background:var(--dsw-static-red-500);border-color:transparent;color:#fff}
.btn.danger:hover{opacity:.9}
.petBar .select{flex:1;min-width:0}
.empty{padding:16px 0;font-size:13px;color:var(--dsw-alias-label-tertiary)}
.panelIntro{margin:0 0 12px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.heroCard{background:linear-gradient(135deg,#1d4ed8,#3b82f6);border-color:transparent;color:#fff;padding:20px}
.heroMain{display:flex;align-items:center;gap:14px}
.heroAvatar{width:52px;height:52px;border-radius:14px;background:#ffffff2e;object-fit:cover;flex:none}
.heroText{min-width:0}
.heroTitle{margin:0;font-size:18px;font-weight:600;color:#fff}
.heroSub{margin:4px 0 0;font-size:12px;color:#ffffffcc;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.heroActions{margin-left:auto;flex:none}
.heroCard .btn{background:#fff;border-color:transparent;color:#1d4ed8}
.heroCard .btn:hover{background:#eef2ff}
.heroSay{margin:14px 0 0;padding-top:12px;border-top:1px solid #ffffff33;font-size:13px;color:#ffffffd9;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.statGrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px}
.statCard{margin-bottom:0;padding:16px 18px}
.statLabel{margin:0;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.statValue{margin:6px 0 0;font-size:17px;font-weight:600;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.statHint{margin:6px 0 0;font-size:12px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.badge{display:inline-flex;align-items:center;gap:6px;flex:none;height:22px;padding:0 10px;border-radius:999px;font-size:12px;font-weight:500;white-space:nowrap}
.badge.ok{background:#dcfce7;color:#15803d}
.badge.warn{background:#fef3c7;color:#b45309}
.badge.off{background:var(--dsw-static-neutral-bluish-100);color:var(--dsw-alias-label-secondary)}
.badgeDot{width:6px;height:6px;border-radius:50%;background:currentColor}
.rowList{display:flex;flex-direction:column;margin-top:4px}
.rowItem{display:flex;align-items:center;gap:12px;padding:12px 0;border-top:1px solid var(--dsw-alias-border-l1)}
.rowItem:first-child{border-top:0}
/* 一条配置里字段很多（MCP 服务 / 助理通道）时，图标与删除按钮贴顶，别飘在半中间。 */
.rowItem.tall{align-items:flex-start}
.rowItem.tall .rowIcon{margin-top:2px}
.rowIcon{display:grid;place-items:center;flex:none;width:32px;height:32px;border-radius:10px;background:var(--dsw-static-neutral-bluish-75);color:var(--dsw-alias-label-secondary);font-size:14px}
.rowMain{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.rowTitle{font-size:13px;font-weight:500;color:var(--dsw-alias-label-primary)}
.rowDesc{font-size:12px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 「缺什么配置」这类说明必须整段看得完：单行省略号会把关键的变量名吃掉（用户反馈看不全）。 */
.rowItem.wrapRow .rowDesc{white-space:normal;overflow:visible;text-overflow:clip;line-height:1.5}
.chatTabs{display:flex;gap:8px;padding:10px 30px 0;max-width:var(--dsh-content-width);width:100%;margin:0 auto}
.chip{height:28px;padding:0 12px;border:1px solid var(--dsw-alias-border-l4);border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer}
.chip[aria-pressed=true]{background:var(--dsw-static-neutral-bluish-1000);border-color:transparent;color:#fff}
.chip:hover{opacity:.9}
/* 外观卡：四个主题胶囊一行，窄屏自动换行 */
.chipRow{display:flex;flex-wrap:wrap;gap:8px;margin:2px 0 0}
.rowMeta{font-size:11px;color:var(--dsw-alias-label-tertiary);margin-top:2px}
.card .empty{margin:8px 0 0;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.emptyState{display:flex;flex-direction:column;align-items:flex-start;gap:10px;padding:14px 0}
.emptyState .empty{padding:0;margin:0}
.note{margin:10px 0 0;padding:10px 12px;border-radius:var(--dsw-radius-sm);font-size:12px;line-height:1.6;background:var(--dsw-static-neutral-bluish-75);color:var(--dsw-alias-label-secondary)}
.note.warn{background:#fffbeb;color:#92400e}
.note b{font-weight:600}
.rowActions{display:flex;gap:8px;flex:none}
.memoryLines{display:flex;flex-direction:column;gap:2px;margin-top:2px}
.memoryLine{margin:0;font-size:12px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@media(prefers-reduced-motion:no-preference){.navCell,.btn,.tab{transition:background-color .1s ease}}
/* ============ 外观主题（见 docs/audit/UI-THEME.md） ============
   属性挂在 <html data-appearance="…">；**classic 一条覆盖都不写**，所以「经典」= 上面那套原样式，
   「升级后不会突然变样」是结构性保证，不靠对流像素。
   三套主题做两件事：① 覆盖同名 --dsw-* 令牌（颜色/圆角/阴影）；② 按各自系统的排版重写尺寸、层级与
   控件形态——只改样式，不动 DOM 与字段 id，所以行为与测试口径完全不变：
   macos = 系统设置（内嵌侧栏、选中项强调色填充、白卡片 10px 圆角、26px 小控件、右侧滑动开关）；
   ios   = 设置列表（大标题、分组白卡、44px 行高、内缩分隔线、系统蓝 + 绿色开关）；
   glass = 液态玻璃（彩色光晕底 + 真背景模糊 + 内高光；不支持 backdrop-filter 时退成高不透明度纯色）。 */
/* ---- macOS 系统设置 ---- */
[data-appearance=macos]{
  --dsw-alias-bg-base:#f2f2f7;--dsw-alias-bg-layer-2:#fff;
  --dsw-static-neutral-bluish-50:#f2f2f7;--dsw-static-neutral-bluish-75:#ececee;--dsw-static-neutral-bluish-100:#e3e3e6;
  --dsw-alias-border-l1:#00000008;--dsw-alias-border-l2:#00000012;--dsw-alias-border-l3:#00000018;--dsw-alias-border-l4:#0000001f;
  --dsw-alias-settings-card-fill:#fff;--dsw-alias-settings-card-stroke:#0000000f;
  --dsw-alias-label-primary:#1d1d1f;--dsw-alias-label-secondary:#3c3c43;--dsw-alias-label-tertiary:#636366;
  --dsw-alias-interactive-bg-hover:#0000000a;--dsw-alias-interactive-bg-active:#00000014;
  --dsw-specific-sidebar-nav-item-active:#0a84ff;
  --dsw-specific-bubble:#0071e31a;--dsw-alias-bg-module-platform:#f2f2f7;--dsw-alias-bg-multi-select:#0071e31a;
  --dsw-static-blue-500:#0071e3;--dsw-alias-state-business-primary:#0071e3;
  --dsw-alias-button-info-fill:#0071e3;--dsw-alias-button-info-hover:#0068cf;
  --dsw-elevation-prominent:0 0 0 .5px #00000014,0 1px 2px #0000000f,0 10px 30px #0000000f;
  --dsw-radius-sm:6px;--dsw-radius-md:9px;--dsw-radius-lg:10px;--dsw-radius-xl:14px;
  --dsh-content-width:720px;
}
[data-appearance=macos] .shell{background:var(--dsw-alias-bg-base)}
[data-appearance=macos] .side{background:linear-gradient(180deg,#f0f0f4,#e7e7ec);border-right:1px solid #00000010;padding:12px 8px 8px}
[data-appearance=macos] .brand{padding:2px 6px 12px;font-size:13px;font-weight:600}
[data-appearance=macos] .navList{gap:1px}
[data-appearance=macos] .navCell{height:28px;padding:0 8px;gap:8px;border-radius:6px;font-size:13px;color:#3c3c43}
[data-appearance=macos] .navCell:hover:not([aria-selected=true]){background:#00000008}
/* 选中项 = 强调色填充 + 白字；图标是 currentColor 的内联 svg，跟着一起变白 */
[data-appearance=macos] .navCell[aria-selected=true]{background:#0a84ff;color:#fff;font-weight:500;box-shadow:0 1px 2px #0a84ff40}
[data-appearance=macos] .navGroup{gap:1px}
[data-appearance=macos] .navGroup+.navGroup{margin-top:10px}
[data-appearance=macos] .navGroupTitle{padding:0 8px 3px;font-size:10px;font-weight:600;letter-spacing:.03em}
[data-appearance=macos] .saveBar{background:#f2f2f7;border-top:1px solid #00000010;padding:8px 20px;box-shadow:none}
[data-appearance=macos] .sideFoot{border-top-color:#00000010;color:#636366}
[data-appearance=macos] .topbar{position:relative;justify-content:center;height:52px;background:#f2f2f7;border-bottom:1px solid #00000010}
[data-appearance=macos] .pageTitle{font-size:13px;font-weight:600;color:#1d1d1f}
[data-appearance=macos] .dirty{position:absolute;right:22px;top:50%;transform:translateY(-50%);font-size:11px}
[data-appearance=macos] .scroll{padding:20px 28px 4px}
[data-appearance=macos] .card{padding:16px 18px;margin-bottom:20px;border-radius:10px;background:#fff;border:1px solid #0000000f;box-shadow:0 1px 2px #0000000a}
[data-appearance=macos] .foldCard{padding:0}
[data-appearance=macos] .cardTitle{font-size:13px;font-weight:600;color:#1d1d1f}
[data-appearance=macos] .cardHint{margin-bottom:10px;font-size:11px;color:#636366}
[data-appearance=macos] .field{margin-top:10px}
[data-appearance=macos] .field>label,[data-appearance=macos] .fieldLabel{margin-bottom:4px;font-size:12px;font-weight:500;color:#48484a}
[data-appearance=macos] .fieldHint{font-size:11px;color:#636366}
[data-appearance=macos] input[type=text],[data-appearance=macos] input[type=url],[data-appearance=macos] input[type=password],[data-appearance=macos] input[type=number],[data-appearance=macos] select,[data-appearance=macos] textarea{min-height:26px;padding:3px 8px;font-size:13px;border-radius:6px;border:1px solid #0000001f;background:#fff;box-shadow:inset 0 1px 1px #00000008}
[data-appearance=macos] .selectTrigger{min-height:26px;padding:3px 8px;font-size:13px;border-radius:6px;border:1px solid #0000001f;background:#fff;box-shadow:inset 0 1px 1px #00000008}
[data-appearance=macos] .selectMenu{padding:4px;border-radius:8px;border-color:#0000001a;background:#ffffffdd;backdrop-filter:blur(24px) saturate(180%);-webkit-backdrop-filter:blur(24px) saturate(180%)}
[data-appearance=macos] .selectItem{padding:5px 8px;border-radius:5px;font-size:13px}
[data-appearance=macos] .selectItem[aria-selected=true]{background:#0a84ff;color:#fff}
[data-appearance=macos] .btn{height:26px;padding:0 12px;border-radius:6px;font-size:12px;background:linear-gradient(#fff,#f5f5f8);border:1px solid #0000001f;box-shadow:0 1px 1px #0000000f}
[data-appearance=macos] .btn.primary{background:linear-gradient(#2f96ff,#0a7dff);border-color:#0a7dff;color:#fff}
[data-appearance=macos] .btn.danger{background:linear-gradient(#ff6a6a,#f4332a);border-color:#f4332a}
[data-appearance=macos] .tab{height:26px;border-radius:6px;font-size:12px}
[data-appearance=macos] .chip{height:26px;border-radius:6px;font-size:12px;background:#fff}
[data-appearance=macos] .chip[aria-pressed=true]{background:#0a84ff;border-color:transparent;color:#fff}
[data-appearance=macos] .badge{height:20px;border-radius:6px;font-size:11px}
[data-appearance=macos] .rowItem{padding:10px 0}
[data-appearance=macos] .rowIcon{width:28px;height:28px;border-radius:7px;background:#f0f0f4}
[data-appearance=macos] .rowTitle{font-size:12.5px}
[data-appearance=macos] .rowDesc{font-size:11.5px;color:#636366}
[data-appearance=macos] .note{border-radius:6px;font-size:11.5px}
[data-appearance=macos] .statCard{padding:14px 16px}
[data-appearance=macos] .statValue{font-size:16px}
[data-appearance=macos] .heroCard{border-radius:12px;background:linear-gradient(135deg,#0a84ff,#0060df)}
[data-appearance=macos] .heroCard .btn{color:#0a7dff}
[data-appearance=macos] .avatarImg{border-radius:10px}
[data-appearance=macos] .dialog{border-radius:12px}
[data-appearance=macos] .foldTitle{font-size:13px}
[data-appearance=macos] .foldSummary{padding:11px 16px}
[data-appearance=macos] .foldBody{padding:2px 16px 14px}
[data-appearance=macos] .summaryCard{padding:12px 16px}
[data-appearance=macos] .toolGroupHead,[data-appearance=macos] .toolHead{font-size:12px}
[data-appearance=macos] .toolDetail{border-radius:6px;background:#f2f2f7}
/* 开/关行：文字在左、开关在右（macOS 的滑动开关 38×22，开启为强调色） */
[data-appearance=macos] .rowCheck{align-items:center;padding:9px 0;border-top-color:#0000000f}
[data-appearance=macos] .rowCheckText{flex:1;min-width:0}
[data-appearance=macos] .rowCheck input{appearance:none;-webkit-appearance:none;order:2;flex:none;position:relative;width:38px;height:22px;margin:0 0 0 12px;border-radius:999px;background:#d8d8de;box-shadow:inset 0 0 0 1px #0000000f;cursor:pointer;transition:background .18s var(--ds-ease-in-out)}
[data-appearance=macos] .rowCheck input::after{content:'';position:absolute;top:2px;left:2px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 2px #00000033,0 0 0 .5px #00000012;transition:transform .18s var(--ds-ease-in-out)}
[data-appearance=macos] .rowCheck input:checked{background:#0a84ff}
[data-appearance=macos] .rowCheck input:checked::after{transform:translateX(16px)}
[data-appearance=macos] .rowCheck input:focus-visible{outline:2px solid #0a84ff;outline-offset:2px}
[data-appearance=macos] .rowCheck input:disabled{opacity:.45;cursor:not-allowed}
[data-appearance=macos] .rowCheckTitle{font-size:12.5px}
[data-appearance=macos] .rowCheckHint{font-size:11.5px;color:#636366}
/* ---- iOS 设置列表 ---- */
[data-appearance=ios]{
  --dsw-alias-bg-base:#f2f2f7;--dsw-alias-bg-layer-2:#fff;
  --dsw-static-neutral-bluish-50:#f2f2f7;--dsw-static-neutral-bluish-75:#f2f2f7;--dsw-static-neutral-bluish-100:#e5e5ea;
  --dsw-alias-border-l1:#0000000f;--dsw-alias-border-l2:#00000012;--dsw-alias-border-l4:#0000001a;
  --dsw-alias-settings-card-fill:#fff;--dsw-alias-settings-card-stroke:#0000000f;
  --dsw-alias-label-primary:#000;--dsw-alias-label-secondary:#3c3c43;--dsw-alias-label-tertiary:#6e6e73;
  --dsw-alias-interactive-bg-hover:#00000008;--dsw-alias-interactive-bg-active:#00000010;
  --dsw-specific-sidebar-nav-item-active:#007aff14;
  --dsw-specific-bubble:#007aff1f;--dsw-alias-bg-module-platform:#f2f2f7;--dsw-alias-bg-multi-select:#007aff1f;
  --dsw-static-blue-500:#007aff;--dsw-alias-state-business-primary:#007aff;
  --dsw-alias-button-info-fill:#007aff;--dsw-alias-button-info-hover:#006ae0;
  --dsw-radius-sm:8px;--dsw-radius-md:10px;--dsw-radius-lg:10px;--dsw-radius-xl:14px;
  --dsh-content-width:680px;
}
[data-appearance=ios] .side{background:#f2f2f7;border-right-color:#0000000f;padding:14px 10px 10px}
[data-appearance=ios] .brand{font-size:15px;font-weight:700}
[data-appearance=ios] .navCell{height:38px;border-radius:9px;font-size:14px;color:#007aff}
[data-appearance=ios] .navCell[aria-selected=true]{background:#007aff14;color:#007aff;font-weight:600}
[data-appearance=ios] .navGroup+.navGroup{margin-top:12px}
[data-appearance=ios] .navGroupTitle{padding:0 10px 4px;font-size:12px;font-weight:600;color:#6e6e73}
[data-appearance=ios] .saveBar{background:#f2f2f7;border-top:0;padding:10px 20px;box-shadow:none}
[data-appearance=ios] .sideFoot{border-top-color:#0000000f;color:#6e6e73}
/* 大标题：iOS 的设置页标题是 34pt 粗体、和内容一起滚动；这里放在顶栏里保证不挡操作 */
[data-appearance=ios] .topbar{height:64px;padding:0 20px;background:transparent;border-bottom:0}
[data-appearance=ios] .pageTitle{font-size:26px;font-weight:700;letter-spacing:-.02em;color:#000}
[data-appearance=ios] .scroll{padding:6px 20px 4px}
[data-appearance=ios] .card{padding:14px 16px;margin-bottom:24px;border:0;border-radius:10px;background:#fff;box-shadow:none}
[data-appearance=ios] .foldCard{padding:0}
[data-appearance=ios] .cardTitle{font-size:13px;font-weight:600;color:#000}
[data-appearance=ios] .cardHint{margin-bottom:10px;font-size:12px;color:#6e6e73}
[data-appearance=ios] .field{margin-top:12px}
[data-appearance=ios] .field>label,[data-appearance=ios] .fieldLabel{margin-bottom:5px;font-size:13px;color:#3c3c43}
[data-appearance=ios] .fieldHint{font-size:12px;color:#6e6e73}
[data-appearance=ios] input[type=text],[data-appearance=ios] input[type=url],[data-appearance=ios] input[type=password],[data-appearance=ios] input[type=number],[data-appearance=ios] select,[data-appearance=ios] textarea{min-height:40px;padding:9px 12px;font-size:15px;border:0;border-radius:10px;background:#f2f2f7}
[data-appearance=ios] .selectTrigger{min-height:40px;padding:9px 12px;font-size:15px;border:0;border-radius:10px;background:#f2f2f7}
[data-appearance=ios] .selectMenu{padding:4px;border:0;border-radius:12px;background:#fff}
[data-appearance=ios] .selectItem{padding:10px 10px;border-radius:8px;font-size:15px}
[data-appearance=ios] .selectItem[aria-selected=true]{background:#007aff14;color:#007aff;font-weight:600}
[data-appearance=ios] .btn{height:36px;padding:0 16px;border:0;border-radius:10px;font-size:14px;background:#f2f2f7;color:#007aff}
[data-appearance=ios] .btn.primary{background:#007aff;color:#fff}
[data-appearance=ios] .btn.danger{background:#ff3b30;color:#fff}
[data-appearance=ios] .btn.ghost{background:transparent;color:#6e6e73}
[data-appearance=ios] .tab{height:32px;border-radius:8px;font-size:13px}
[data-appearance=ios] .tab[aria-selected=true]{background:#007aff14;color:#007aff}
[data-appearance=ios] .chip{height:30px;border:0;border-radius:999px;background:#f2f2f7;font-size:12.5px;color:#007aff}
[data-appearance=ios] .chip[aria-pressed=true]{background:#007aff;border-color:transparent;color:#fff}
[data-appearance=ios] .rowItem{position:relative;padding:13px 0;border-top:0;min-height:44px}
[data-appearance=ios] .rowItem::before{content:'';position:absolute;left:36px;right:0;top:0;border-top:1px solid #0000000f;pointer-events:none}
[data-appearance=ios] .rowItem:first-child::before{display:none}
[data-appearance=ios] .rowIcon{width:28px;height:28px;border-radius:7px;background:#f2f2f7}
[data-appearance=ios] .rowTitle{font-size:15px}
[data-appearance=ios] .rowDesc{font-size:12.5px;color:#6e6e73}
[data-appearance=ios] .note{border-radius:10px;background:#f2f2f7;font-size:12.5px}
[data-appearance=ios] .badge{height:22px;border-radius:999px;font-size:12px}
[data-appearance=ios] .statCard{padding:14px 16px}
[data-appearance=ios] .heroCard{border-radius:12px;background:linear-gradient(135deg,#0a84ff,#007aff)}
[data-appearance=ios] .heroCard .btn{color:#007aff}
[data-appearance=ios] .dialog{border-radius:14px}
[data-appearance=ios] .foldSummary{padding:13px 16px}
[data-appearance=ios] .foldBody{padding:2px 16px 16px}
[data-appearance=ios] .summaryCard{padding:14px 16px}
[data-appearance=ios] .toolGroupHead{padding:12px 0;font-size:14px}
[data-appearance=ios] .toolHead{padding:10px 0;font-size:13px}
[data-appearance=ios] .toolDetail{border-radius:10px;background:#f2f2f7}
[data-appearance=ios] .dialogActions .btn{flex:1}
/* 开/关行：文字在左、绿色滑动开关在右（51×31） */
[data-appearance=ios] .rowCheck{align-items:center;padding:13px 0;border-top:0}
[data-appearance=ios] .rowCheckText{flex:1;min-width:0}
[data-appearance=ios] .rowCheck input{appearance:none;-webkit-appearance:none;order:2;flex:none;position:relative;width:51px;height:31px;margin:0 0 0 12px;border-radius:999px;background:#e5e5ea;cursor:pointer;transition:background .2s var(--ds-ease-in-out)}
[data-appearance=ios] .rowCheck input::after{content:'';position:absolute;top:2px;left:2px;width:27px;height:27px;border-radius:50%;background:#fff;box-shadow:0 2px 5px #00000030;transition:transform .2s var(--ds-ease-in-out)}
[data-appearance=ios] .rowCheck input:checked{background:#34c759}
[data-appearance=ios] .rowCheck input:checked::after{transform:translateX(20px)}
[data-appearance=ios] .rowCheck input:focus-visible{outline:2px solid #007aff;outline-offset:2px}
[data-appearance=ios] .rowCheck input:disabled{opacity:.45;cursor:not-allowed}
[data-appearance=ios] .rowCheckTitle{font-size:15px;font-weight:400}
[data-appearance=ios] .rowCheckHint{font-size:12.5px;color:#6e6e73}
/* ---- 液态玻璃 ---- */
[data-appearance=glass]{
  --dsw-alias-bg-base:#eef1f7;--dsw-alias-bg-layer-2:#ffffff8c;
  --dsw-static-neutral-bluish-50:#eef1f7;--dsw-static-neutral-bluish-75:#ffffffb3;
  --dsw-alias-border-l1:#ffffff8c;--dsw-alias-border-l2:#ffffffb3;--dsw-alias-border-l3:#ffffffcc;--dsw-alias-border-l4:#ffffffd9;
  --dsw-alias-settings-card-fill:#ffffff5e;--dsw-alias-settings-card-stroke:#ffffff9e;
  --dsw-alias-label-primary:#14161b;--dsw-alias-label-secondary:#3b4250;--dsw-alias-label-tertiary:#5b6371;
  --dsw-alias-interactive-bg-hover:#ffffff8c;--dsw-alias-interactive-bg-active:#ffffffb3;
  --dsw-specific-sidebar-nav-item-active:#ffffffcc;
  --dsw-specific-bubble:#0a84ff1f;--dsw-alias-bg-module-platform:#ffffffb3;--dsw-alias-bg-multi-select:#0a84ff1f;
  --dsw-static-blue-500:#0a84ff;--dsw-alias-state-business-primary:#0a84ff;
  --dsw-alias-button-info-fill:#0a84ff;--dsw-alias-button-info-hover:#0b78e0;
  --dsw-elevation-prominent:0 10px 32px #1b2a4a1f,inset 0 1px 0 #ffffffcc;
  --dsw-radius-sm:10px;--dsw-radius-md:14px;--dsw-radius-lg:18px;--dsw-radius-xl:24px;
  --dsh-content-width:860px;
}
/* 关键：.shell 默认用 base 铺满窗口，会把 body 上的光晕整块盖住，玻璃看起来就和纯白一样——
   这里让 shell 透明，光晕才透得出来（正是「液态」的底色） */
[data-appearance=glass] .shell{background:transparent}
[data-appearance=glass] body{background:radial-gradient(1200px 620px at 8% -12%,#cfe0ff,transparent 62%),radial-gradient(900px 520px at 100% 0%,#ffd9e6,transparent 58%),radial-gradient(820px 620px at 50% 120%,#d9fff2,transparent 62%),#eef1f7;background-attachment:fixed}
[data-appearance=glass] .side,[data-appearance=glass] .topbar{background:#ffffff47;backdrop-filter:blur(26px) saturate(180%);-webkit-backdrop-filter:blur(26px) saturate(180%);border-color:#ffffff8c}
[data-appearance=glass] .saveBar{background:#ffffff47;border-top:1px solid #ffffff8c;backdrop-filter:blur(26px) saturate(180%);-webkit-backdrop-filter:blur(26px) saturate(180%);box-shadow:none}
[data-appearance=glass] .card{background:linear-gradient(180deg,#ffffff9e,#ffffff6e);border:1px solid #ffffffb5;backdrop-filter:blur(22px) saturate(170%);-webkit-backdrop-filter:blur(22px) saturate(170%);box-shadow:0 10px 30px #1b2a4a14,inset 0 1px 0 #ffffffd9}
[data-appearance=glass] .foldCard{padding:0}
[data-appearance=glass] .cardTitle{font-weight:600;letter-spacing:.01em}
[data-appearance=glass] input[type=text],[data-appearance=glass] input[type=url],[data-appearance=glass] input[type=password],[data-appearance=glass] input[type=number],[data-appearance=glass] select,[data-appearance=glass] textarea,[data-appearance=glass] .selectTrigger{background:#ffffffa6;border-color:#ffffffcc;backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);box-shadow:inset 0 1px 0 #ffffffd9}
[data-appearance=glass] input:focus,[data-appearance=glass] textarea:focus,[data-appearance=glass] .selectTrigger:focus-visible{border-color:#0a84ff;box-shadow:0 0 0 3px #0a84ff2e}
[data-appearance=glass] .btn{background:#ffffffa6;border-color:#ffffffcc;backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px)}
[data-appearance=glass] .btn.primary{background:linear-gradient(180deg,#3d9bff,#0a7cff);border-color:#ffffff5e;color:#fff;box-shadow:0 4px 14px #0a84ff3d,inset 0 1px 0 #ffffff47}
[data-appearance=glass] .selectMenu{background:#ffffffd9;border-color:#ffffffd9;backdrop-filter:blur(26px) saturate(180%);-webkit-backdrop-filter:blur(26px) saturate(180%)}
[data-appearance=glass] .selectItem[aria-selected=true]{background:#0a84ff1f;color:#0a5fd6;font-weight:500}
[data-appearance=glass] .navCell[aria-selected=true]{background:#ffffffcc;box-shadow:0 1px 2px #1b2a4a1f,inset 0 1px 0 #fff}
[data-appearance=glass] .chip[aria-pressed=true]{background:#0a84ff;border-color:transparent;color:#fff}
[data-appearance=glass] .rowIcon{background:#ffffffb3;box-shadow:inset 0 1px 0 #fff}
[data-appearance=glass] .badge{backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px)}
[data-appearance=glass] .note{background:#ffffff8c;border:1px solid #ffffffb5}
[data-appearance=glass] .dialog{background:#ffffffd9;backdrop-filter:blur(30px) saturate(180%);-webkit-backdrop-filter:blur(30px) saturate(180%)}
[data-appearance=glass] .toolDetail{background:#ffffff8c;border:1px solid #ffffffb5}
[data-appearance=glass] .heroCard{background:linear-gradient(135deg,#3f93ff,#0a6ce0);border:1px solid #ffffff8c;box-shadow:0 12px 34px #0a84ff33,inset 0 1px 0 #ffffff59}
[data-appearance=glass] .heroCard .btn{color:#0a84ff}
@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){
  [data-appearance=glass] .side,[data-appearance=glass] .topbar{background:#ffffffd9}
  [data-appearance=glass] .card{background:#ffffffee}
  [data-appearance=glass] .selectMenu{background:#fff}
}
${PANEL_CSS}

/* ============ 响应式：桌面侧栏 / 平板顶部页签 / 手机紧凑布局 ============
   1024px 以上保持左侧栏（1024–1279 收窄到 184）；更窄时侧栏变顶部一行：
   品牌 + 可横滑的分区页签。应用在主题之后，用两段选择器压过主题里的同名覆盖。 */
@media (max-width:1023px){
  .shell.shell{grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr);height:100vh;height:100dvh}
  .shell .side{flex-direction:row;align-items:center;gap:8px;padding:8px 12px;border-right:0;border-bottom:1px solid var(--dsw-alias-border-l2);min-height:0}
  .side .brand{flex:none;padding:0 8px 0 2px;gap:7px;font-size:13px;line-height:20px}
  .side .brandLogo{width:22px;height:22px}
  .side .nav{flex:1;min-width:0}
  .side .navList{flex-direction:row;align-items:center;gap:4px;padding:2px;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;-webkit-overflow-scrolling:touch}
  .side .navList::-webkit-scrollbar{display:none}
  .side .navGroup{display:contents}
  .side .navGroupTitle{display:none}
  .navList .navCell{flex:0 0 auto;height:38px;padding:0 11px;gap:6px;font-size:13px}
  .navCell .navGlyph{width:15px;height:15px}
  .navCell .navLabel{flex:none;overflow:visible}
  .side .sideFoot{display:none}
  .main .topbar{height:48px;padding:0 20px;gap:12px}
  .topbar .pageTitle{font-size:14.5px;line-height:22px}
  .topbar .dirty{height:20px;padding:0 8px;font-size:10px}
  .panel .scroll{padding:18px 20px 4px}
  .panel .chatTabs{padding:10px 20px 0}
  .scroll .grid3{grid-template-columns:repeat(2,minmax(0,1fr))}
  .scroll .summaryActions{margin-left:0}
  .scroll .serverFields{padding-left:0}
  .scroll .toolDetail{margin-left:0}
  .main .saveBar{padding:10px 20px}
  .foldCard .foldSummary{padding:13px 18px}
  .foldCard .foldBody{padding:2px 18px 16px}
}
@media (max-width:767px){
  .shell.shell{padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}
  .shell .side{padding:6px 8px;gap:6px}
  .side .brand{padding:0 2px 0 0;gap:6px;font-size:12px}
  .side .brandLogo{width:20px;height:20px}
  .side .navList{gap:2px;padding:1px}
  .navList .navCell{height:36px;padding:0 9px;gap:5px;font-size:12px}
  .navCell .navGlyph{width:14px;height:14px}
  .main .topbar{height:42px;padding:0 12px;gap:8px}
  .topbar .pageTitle{font-size:14px;line-height:20px}
  .panel .scroll{padding:12px 12px 4px}
  .panel .chatTabs{padding:8px 12px 0}
  .scroll .card{margin-bottom:12px}
  .scroll .grid2,.scroll .grid3{grid-template-columns:minmax(0,1fr)}
  .scroll input[type=text],.scroll input[type=url],.scroll input[type=password],.scroll input[type=number],.scroll select,.scroll .select,.scroll .combo,.scroll .keyField,.scroll .row{max-width:none}
  .scroll input[type=text],.scroll input[type=url],.scroll input[type=password],.scroll input[type=number],.scroll select,.scroll .selectTrigger{min-height:40px}
  .scroll .selectTrigger{padding:8px 10px;font-size:14px}
  .scroll .row{flex-wrap:wrap}
  .scroll .row>input{flex:1 1 180px}
  .scroll .testRow{gap:8px 10px}
  .scroll .testRow select{min-width:0;max-width:100%;flex:1 1 160px}
  .scroll .numberStepper{max-width:none}
  .topbar .searchBox{flex:1 1 auto;width:auto;max-width:none;margin-left:12px}
  .topbar .searchInput{height:30px;padding:0 8px;font-size:12px}
  .searchResults{width:min(320px,calc(100vw - 24px))}
  .toastHost{left:12px;right:12px;bottom:64px;max-width:none;align-items:stretch}
  .toast{max-width:none}
  .scroll .toolFilters{gap:6px}
  .scroll input.toolSearch{min-width:0;max-width:none;flex:1 1 160px}
  .scroll .toolPerm .select{width:100%;max-width:240px}
  .scroll .toolHead{flex-wrap:wrap;gap:6px}
  .scroll .toolHead .toolName{flex:1 1 140px}
  .scroll .rowItem{gap:10px}
  .scroll .rowActions{flex-wrap:wrap;justify-content:flex-end}
  .scroll .tabs,.scroll .sectionTabs{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;padding-bottom:2px}
  .scroll .tabs::-webkit-scrollbar,.scroll .sectionTabs::-webkit-scrollbar{display:none}
  .scroll .tabs .tab,.scroll .sectionTabs .chip{flex:none}
  .scroll .summaryCard{padding:12px 14px;gap:10px}
  .scroll .summaryActions{margin-left:0}
  .scroll .summaryFile{max-width:100%}
  .scroll .btn,.scroll .chip{height:36px}
  .scroll .toolMore{height:32px}
  .scroll .toolGroupHead{padding:11px 0}
  .main .saveBar{flex-wrap:wrap;padding:8px 12px;gap:6px 10px}
  .saveBar .saveBarActions{flex-wrap:wrap;justify-content:flex-end;gap:6px}
  .saveBar .btn{height:36px;padding:0 12px;font-size:12.5px}
  .foldCard .foldSummary{padding:12px 14px;gap:10px}
  .foldCard .foldBody{padding:2px 14px 14px}
  .foldSummary .foldTitle{font-size:14px;line-height:20px}
  .foldSummary .foldDesc{font-size:11.5px}
  .foldSummary .foldChevron{width:18px;height:18px}
}
@media (min-width:1024px) and (max-width:1279px){
  .shell.shell{grid-template-columns:184px minmax(0,1fr)}
}

/* ============ 配色模式（data-scheme）：与 appearance 正交 ============
   scheme.js 在 CSS 之前把 data-scheme-pref 解析成 data-scheme=light|dark；这里只写 dark 覆盖。 */
html[data-scheme=dark]{
  color-scheme:dark;
  --dsw-static-neutral-bluish-00:#16181d;--dsw-static-neutral-bluish-50:#0f1115;--dsw-static-neutral-bluish-75:#1b1e25;
  --dsw-static-neutral-bluish-100:#232831;--dsw-static-neutral-bluish-200:#2d333d;--dsw-static-neutral-bluish-300:#3a414b;
  --dsw-static-neutral-bluish-600:#9aa1ad;--dsw-static-neutral-bluish-700:#c3c7d1;--dsw-static-neutral-bluish-1000:#f2f4f7;
  --dsw-static-blue-500:#60a5fa;--dsw-static-red-500:#f87171;--dsw-static-green-600:#4ade80;
  --dsw-alias-border-l1:#ffffff0a;--dsw-alias-border-l2:#ffffff14;--dsw-alias-border-l3:#ffffff1c;--dsw-alias-border-l4:#ffffff26;
  --dsw-alias-interactive-bg-hover:#ffffff0f;--dsw-alias-interactive-bg-active:#ffffff1c;
  --dsw-specific-sidebar-nav-item-active:#232831;
  --dsw-elevation-prominent:0 0 0 .5px #ffffff26,0 3px 8px 0 #00000066,0 0 20px 0 #00000080;
  --dsw-alias-bg-mask-1:#000000a6;
  --dsw-specific-bubble:#1e293b;--dsw-alias-bg-module-platform:#1b1e25;--dsw-alias-bg-multi-select:#60a5fa2e;
  --dsw-alias-button-info-fill:#60a5fa;--dsw-alias-button-info-hover:#3b82f6;
  --dsw-alias-interactive-bg-hover-danger:#f871712e;
  --dsw-alias-label-caption:#9aa1ad;
  --dsw-alias-label-primary-foreground:#fff;
  --dsw-alias-tooltip-bg:#2a2f3a;
}
html[data-scheme=dark] input::placeholder,html[data-scheme=dark] textarea::placeholder{color:var(--dsw-alias-label-tertiary)}
html[data-scheme=dark] .badge.ok{background:#16351f;color:#86efac}
html[data-scheme=dark] .badge.warn{background:#3a2e12;color:#fbbf24}
html[data-scheme=dark] .fieldHint[data-ok=true]{color:#4ade80}
html[data-scheme=dark] .note.warn{background:#3a2e12;color:#fbbf24}
html[data-scheme=dark]:not([data-appearance=macos]):not([data-appearance=glass]):not([data-appearance=ios]) .btn.primary{background:var(--dsw-static-blue-500);border-color:transparent;color:#fff}
html[data-scheme=dark]:not([data-appearance=macos]):not([data-appearance=glass]):not([data-appearance=ios]) .chip[aria-pressed=true]{background:var(--dsw-static-blue-500);border-color:transparent;color:#fff}
/* macOS：深色系统设置 */
html[data-scheme=dark][data-appearance=macos]{
  --dsw-alias-bg-base:#1c1c1e;--dsw-alias-bg-layer-2:#2c2c2e;
  --dsw-static-neutral-bluish-50:#1c1c1e;--dsw-static-neutral-bluish-75:#242426;--dsw-static-neutral-bluish-100:#3a3a3c;
  --dsw-alias-border-l1:#ffffff0a;--dsw-alias-border-l2:#ffffff14;--dsw-alias-border-l3:#ffffff1c;--dsw-alias-border-l4:#ffffff26;
  --dsw-alias-settings-card-fill:#2c2c2e;--dsw-alias-settings-card-stroke:#ffffff14;
  --dsw-alias-label-primary:#f5f5f7;--dsw-alias-label-secondary:#c7c7cc;--dsw-alias-label-tertiary:#98989d;
  --dsw-alias-interactive-bg-hover:#ffffff0f;--dsw-alias-interactive-bg-active:#ffffff1c;
  --dsw-specific-sidebar-nav-item-active:#0a84ff;
  --dsw-specific-bubble:#0a84ff33;--dsw-alias-bg-module-platform:#2c2c2e;--dsw-alias-bg-multi-select:#0a84ff33;
  --dsw-static-blue-500:#0a84ff;--dsw-alias-state-business-primary:#0a84ff;
  --dsw-alias-button-info-fill:#0a84ff;--dsw-alias-button-info-hover:#0077e6;
  --dsw-elevation-prominent:0 0 0 .5px #ffffff26,0 1px 2px #00000080,0 10px 30px #00000080;
}
html[data-scheme=dark][data-appearance=macos] .side{background:linear-gradient(180deg,#2a2a2c,#1f1f21);border-right-color:#ffffff14}
html[data-scheme=dark][data-appearance=macos] .topbar{background:#1c1c1e;border-bottom-color:#ffffff14}
html[data-scheme=dark][data-appearance=macos] .saveBar{background:#1c1c1e;border-top-color:#ffffff14}
html[data-scheme=dark][data-appearance=macos] .sideFoot{border-top-color:#ffffff14;color:#98989d}
html[data-scheme=dark][data-appearance=macos] .card{background:#2c2c2e;border-color:#ffffff14;box-shadow:0 1px 2px #00000080}
html[data-scheme=dark][data-appearance=macos] .pageTitle,html[data-scheme=dark][data-appearance=macos] .cardTitle{color:#f5f5f7}
html[data-scheme=dark][data-appearance=macos] .cardHint,html[data-scheme=dark][data-appearance=macos] .fieldHint,html[data-scheme=dark][data-appearance=macos] .rowDesc,html[data-scheme=dark][data-appearance=macos] .rowCheckHint{color:#98989d}
html[data-scheme=dark][data-appearance=macos] .field>label,html[data-scheme=dark][data-appearance=macos] .fieldLabel{color:#c7c7cc}
html[data-scheme=dark][data-appearance=macos] .navCell:not([aria-selected=true]){color:#c7c7cc}
html[data-scheme=dark][data-appearance=macos] .navCell:hover:not([aria-selected=true]){background:#ffffff0f}
html[data-scheme=dark][data-appearance=macos] :is(input[type=text],input[type=url],input[type=password],input[type=number],select,textarea),html[data-scheme=dark][data-appearance=macos] .selectTrigger{background:#2c2c2e;border-color:#ffffff1f;box-shadow:inset 0 1px 1px #00000066}
html[data-scheme=dark][data-appearance=macos] .selectMenu{background:#2c2c2ef2;border-color:#ffffff1f}
html[data-scheme=dark][data-appearance=macos] .btn:not(.primary):not(.danger){background:linear-gradient(#3a3a3c,#2c2c2e);border-color:#ffffff1f;box-shadow:0 1px 1px #00000066}
html[data-scheme=dark][data-appearance=macos] .chip:not([aria-pressed=true]){background:#3a3a3c}
html[data-scheme=dark][data-appearance=macos] .rowIcon{background:#3a3a3c}
html[data-scheme=dark][data-appearance=macos] .toolDetail{background:#3a3a3c}
html[data-scheme=dark][data-appearance=macos] .rowCheck{border-top-color:#ffffff14}
html[data-scheme=dark][data-appearance=macos] .rowCheck input:not(:checked){background:#48484a;box-shadow:inset 0 0 0 1px #ffffff14}
/* iOS：深色设置列表 */
html[data-scheme=dark][data-appearance=ios]{
  --dsw-alias-bg-base:#000;--dsw-alias-bg-layer-2:#1c1c1e;
  --dsw-static-neutral-bluish-50:#000;--dsw-static-neutral-bluish-75:#1c1c1e;--dsw-static-neutral-bluish-100:#2c2c2e;
  --dsw-alias-border-l1:#ffffff0a;--dsw-alias-border-l2:#ffffff14;--dsw-alias-border-l4:#ffffff1f;
  --dsw-alias-settings-card-fill:#1c1c1e;--dsw-alias-settings-card-stroke:#ffffff10;
  --dsw-alias-label-primary:#fff;--dsw-alias-label-secondary:#ebebf5cc;--dsw-alias-label-tertiary:#8e8e93;
  --dsw-alias-interactive-bg-hover:#ffffff0f;--dsw-alias-interactive-bg-active:#ffffff1c;
  --dsw-specific-sidebar-nav-item-active:#0a84ff2e;
  --dsw-specific-bubble:#0a84ff33;--dsw-alias-bg-module-platform:#1c1c1e;--dsw-alias-bg-multi-select:#0a84ff33;
  --dsw-static-blue-500:#0a84ff;--dsw-alias-state-business-primary:#0a84ff;
  --dsw-alias-button-info-fill:#0a84ff;--dsw-alias-button-info-hover:#0077e6;
}
html[data-scheme=dark][data-appearance=ios] .side{background:#1c1c1e;border-right-color:#ffffff14}
html[data-scheme=dark][data-appearance=ios] .saveBar{background:#1c1c1e}
html[data-scheme=dark][data-appearance=ios] .pageTitle,html[data-scheme=dark][data-appearance=ios] .cardTitle{color:#fff}
html[data-scheme=dark][data-appearance=ios] .card{background:#1c1c1e}
html[data-scheme=dark][data-appearance=ios] .field>label,html[data-scheme=dark][data-appearance=ios] .fieldLabel{color:#c7c7cc}
html[data-scheme=dark][data-appearance=ios] .navCell:not([aria-selected=true]){color:#0a84ff}
html[data-scheme=dark][data-appearance=ios] .navCell[aria-selected=true]{background:#0a84ff2e;color:#0a84ff}
html[data-scheme=dark][data-appearance=ios] :is(input[type=text],input[type=url],input[type=password],input[type=number],select,textarea),html[data-scheme=dark][data-appearance=ios] .selectTrigger{background:#2c2c2e}
html[data-scheme=dark][data-appearance=ios] .selectMenu{background:#2c2c2e}
html[data-scheme=dark][data-appearance=ios] .btn:not(.primary):not(.danger):not(.ghost){background:#2c2c2e;color:#0a84ff}
html[data-scheme=dark][data-appearance=ios] .chip:not([aria-pressed=true]){background:#2c2c2e;color:#0a84ff}
html[data-scheme=dark][data-appearance=ios] .tab[aria-selected=true]{background:#0a84ff2e;color:#0a84ff}
html[data-scheme=dark][data-appearance=ios] .rowItem::before{border-top-color:#ffffff14}
html[data-scheme=dark][data-appearance=ios] .rowIcon{background:#2c2c2e}
html[data-scheme=dark][data-appearance=ios] .note{background:#2c2c2e}
html[data-scheme=dark][data-appearance=ios] .toolDetail{background:#2c2c2e}
html[data-scheme=dark][data-appearance=ios] .rowCheck input:not(:checked){background:#3a3a3c}
html[data-scheme=dark][data-appearance=ios] .cardHint,html[data-scheme=dark][data-appearance=ios] .fieldHint,html[data-scheme=dark][data-appearance=ios] .rowDesc,html[data-scheme=dark][data-appearance=ios] .rowCheckHint{color:#98989d}
html[data-scheme=dark][data-appearance=ios] .navGroupTitle,html[data-scheme=dark][data-appearance=ios] .sideFoot{color:#98989d}
html[data-scheme=dark][data-appearance=ios] .btn.ghost{color:#98989d}
/* 液态玻璃：深色玻璃 */
html[data-scheme=dark][data-appearance=glass]{
  --dsw-alias-bg-base:#0f1117;--dsw-alias-bg-layer-2:#ffffff12;
  --dsw-static-neutral-bluish-00:#1a1d24;--dsw-static-neutral-bluish-50:#0f1117;--dsw-static-neutral-bluish-75:#1a1d24;--dsw-static-neutral-bluish-100:#252a35;
  --dsw-alias-border-l1:#ffffff10;--dsw-alias-border-l2:#ffffff1c;--dsw-alias-border-l3:#ffffff2a;--dsw-alias-border-l4:#ffffff38;
  --dsw-alias-settings-card-fill:#ffffff10;--dsw-alias-settings-card-stroke:#ffffff26;
  --dsw-alias-label-primary:#f2f4f7;--dsw-alias-label-secondary:#c9ced8;--dsw-alias-label-tertiary:#8f96a3;
  --dsw-alias-interactive-bg-hover:#ffffff16;--dsw-alias-interactive-bg-active:#ffffff24;
  --dsw-specific-sidebar-nav-item-active:#ffffff1c;
  --dsw-specific-bubble:#60a5fa2e;--dsw-alias-bg-module-platform:#ffffff14;--dsw-alias-bg-multi-select:#60a5fa2e;
  --dsw-static-blue-500:#60a5fa;--dsw-alias-state-business-primary:#60a5fa;
  --dsw-alias-button-info-fill:#60a5fa;--dsw-alias-button-info-hover:#3b82f6;
  --dsw-elevation-prominent:0 10px 32px #00000066,inset 0 1px 0 #ffffff14;
}
html[data-scheme=dark][data-appearance=glass] body{background:radial-gradient(1200px 620px at 8% -12%,#1d2a4a,transparent 62%),radial-gradient(900px 520px at 100% 0%,#32203a,transparent 58%),radial-gradient(820px 620px at 50% 120%,#12332b,transparent 62%),#0b0d12;background-attachment:fixed}
html[data-scheme=dark][data-appearance=glass] .side,html[data-scheme=dark][data-appearance=glass] .topbar{background:#ffffff0c;border-color:#ffffff24}
html[data-scheme=dark][data-appearance=glass] .saveBar{background:#ffffff0c;border-top-color:#ffffff24}
html[data-scheme=dark][data-appearance=glass] .card{background:linear-gradient(180deg,#ffffff14,#ffffff08);border-color:#ffffff24;box-shadow:0 10px 30px #0000004d,inset 0 1px 0 #ffffff14}
html[data-scheme=dark][data-appearance=glass] :is(input[type=text],input[type=url],input[type=password],input[type=number],select,textarea),html[data-scheme=dark][data-appearance=glass] .selectTrigger{background:#ffffff10;border-color:#ffffff26;box-shadow:inset 0 1px 0 #ffffff14}
html[data-scheme=dark][data-appearance=glass] .btn:not(.primary):not(.danger){background:#ffffff14;border-color:#ffffff2e}
html[data-scheme=dark][data-appearance=glass] .selectMenu{background:#1c1f27e6;border-color:#ffffff26}
html[data-scheme=dark][data-appearance=glass] .selectItem[aria-selected=true]{background:#60a5fa2e;color:#9dcbff}
html[data-scheme=dark][data-appearance=glass] .navCell[aria-selected=true]{background:#ffffff1c;box-shadow:0 1px 2px #0000004d,inset 0 1px 0 #ffffff14}
html[data-scheme=dark][data-appearance=glass] .rowIcon{background:#ffffff14;box-shadow:inset 0 1px 0 #ffffff1f}
html[data-scheme=dark][data-appearance=glass] .note{background:#ffffff0d;border-color:#ffffff24}
html[data-scheme=dark][data-appearance=glass] .dialog{background:#1c1f27e6}
html[data-scheme=dark][data-appearance=glass] .toolDetail{background:#ffffff0f;border-color:#ffffff24}
@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){
  html[data-scheme=dark][data-appearance=glass] .side,html[data-scheme=dark][data-appearance=glass] .topbar{background:#1c1f27}
  html[data-scheme=dark][data-appearance=glass] .card{background:#1c1f27f2}
  html[data-scheme=dark][data-appearance=glass] .selectMenu{background:#1c1f27}
}
`;
