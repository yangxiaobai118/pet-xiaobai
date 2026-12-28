/**
 * 网页宠物 widget 的样式（独立文件：由 `/web/pet-widget.css` 提供，脚本把它放进 Shadow DOM）。
 *
 * 不内联在页面里，避免与宿主站点的全局样式互相污染；四套外观不参与这里——
 * 公开网页是独立产品面，使用中性的浅色 / 深色配色。修改时只改这一份字符串。
 * @module pet-xiaobai/src/standalone/web/widget-css
 */

/** 网页宠物 widget 的 CSS 正文。 */
export const webWidgetCss = `
:host {
  all: initial;
  position: fixed;
  inset: 0;
  z-index: 2147483000;
  pointer-events: none;
  color-scheme: light dark;
  font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
  --pw-bg: #ffffff;
  --pw-text: #1f2328;
  --pw-sub: #64748b;
  --pw-border: #e5e7eb;
  --pw-accent: #2563eb;
  --pw-accent-soft: #eff6ff;
  --pw-assistant: #f1f5f9;
  --pw-user: #2563eb;
  --pw-shadow: 0 18px 48px rgba(15, 23, 42, 0.18);
}
@media (prefers-color-scheme: dark) {
  :host {
    --pw-bg: #161b22;
    --pw-text: #e6edf3;
    --pw-sub: #9aa4af;
    --pw-border: #30363d;
    --pw-accent: #4f8cff;
    --pw-accent-soft: #17233d;
    --pw-assistant: #21262d;
    --pw-user: #4f8cff;
    --pw-shadow: 0 18px 48px rgba(0, 0, 0, 0.4);
  }
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.pet-dock {
  position: fixed;
  right: 20px;
  bottom: 20px;
  width: min(344px, calc(100vw - 24px));
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 10px;
  pointer-events: none;
}
.pet-dock > * { pointer-events: auto; }
.pet-bubble {
  max-width: 100%;
  padding: 9px 13px;
  border: 1px solid var(--pw-border);
  border-radius: 14px 14px 4px 14px;
  background: var(--pw-bg);
  color: var(--pw-text);
  box-shadow: var(--pw-shadow);
  font-size: 13px;
  line-height: 1.55;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.pet-panel {
  position: absolute;
  right: 0;
  bottom: calc(100% + 10px);
  z-index: 1;
  width: 100%;
  max-height: min(520px, calc(100vh - 170px));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--pw-border);
  border-radius: 16px;
  background: var(--pw-bg);
  color: var(--pw-text);
  box-shadow: var(--pw-shadow);
}
.pet-panel.below {
  top: calc(100% + 10px);
  bottom: auto;
}
.pet-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--pw-border);
  font-size: 13px;
  font-weight: 600;
}
.pet-head-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pet-close {
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--pw-sub);
  font: inherit;
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}
.pet-close:hover { background: var(--pw-assistant); color: var(--pw-text); }
.pet-messages {
  flex: 1 1 auto;
  min-height: 150px;
  overflow-y: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  overscroll-behavior: contain;
}
.pet-empty {
  margin: auto 0;
  padding: 8px;
  color: var(--pw-sub);
  font-size: 13px;
  line-height: 1.6;
  text-align: center;
}
.pet-msg {
  max-width: 88%;
  padding: 8px 10px;
  border-radius: 12px;
  font-size: 13px;
  line-height: 1.55;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.pet-msg.user {
  align-self: flex-end;
  border-bottom-right-radius: 4px;
  background: var(--pw-user);
  color: #ffffff;
}
.pet-msg.assistant {
  align-self: flex-start;
  border-bottom-left-radius: 4px;
  background: var(--pw-assistant);
  color: var(--pw-text);
}
.pet-msg.typing::after { content: '…'; opacity: 0.55; }
.pet-form {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding: 10px;
  border-top: 1px solid var(--pw-border);
}
.pet-input {
  flex: 1 1 auto;
  min-width: 0;
  max-height: 96px;
  padding: 8px 10px;
  border: 1px solid var(--pw-border);
  border-radius: 10px;
  outline: none;
  background: transparent;
  color: var(--pw-text);
  font: inherit;
  font-size: 13px;
  line-height: 1.45;
  resize: none;
}
.pet-input:focus { border-color: var(--pw-accent); box-shadow: 0 0 0 2px var(--pw-accent-soft); }
.pet-input::placeholder { color: var(--pw-sub); }
.pet-send {
  flex: 0 0 auto;
  min-width: 54px;
  height: 36px;
  padding: 0 12px;
  border: 0;
  border-radius: 10px;
  background: var(--pw-accent);
  color: #ffffff;
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.pet-send:disabled { opacity: 0.45; cursor: default; }
.pet-foot {
  padding: 0 12px 10px;
  color: var(--pw-sub);
  font-size: 11px;
  line-height: 1.45;
}
.pet-stage {
  width: var(--pw-pet-width, 150px);
  max-width: 60vw;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: grab;
  user-select: none;
  -webkit-user-select: none;
  touch-action: none;
  filter: drop-shadow(0 10px 18px rgba(15, 23, 42, 0.22));
}
.pet-stage:active { cursor: grabbing; }
.pet-stage:focus-visible { outline: 2px solid var(--pw-accent); outline-offset: 4px; border-radius: 12px; }
.pet-media {
  display: block;
  width: 100%;
  height: auto;
  pointer-events: none;
}
.pet-media[hidden] { display: none; }
.pet-avatar {
  border-radius: 16px;
  animation: pet-float 3.4s ease-in-out infinite;
}
@keyframes pet-float {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-5px); }
}
.pet-dock.dragging .pet-avatar { animation: none; }
@media (prefers-reduced-motion: reduce) {
  .pet-avatar { animation: none; }
}
@media (max-width: 480px) {
  .pet-dock { right: 8px; bottom: 8px; }
  .pet-panel { max-height: min(480px, calc(100vh - 140px)); }
}
`;
