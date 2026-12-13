/**
 * 设置页脚本的入口（A1 装配的最终形态）。
 *
 * 由 tsdown 打成单个 IIFE（`lib/settings-page.js`），服务端把这个产物连同 `window.__settingsBoot`
 * 前导一起发出去。**A1 切换之前**它还不参与线上：页面仍跑旧的字符串拼装（见
 * `docs/audit/A1-SETTINGS-MODULES.md` 的切换步骤）。
 * @module pet-xiaobai/src/standalone/settings-page/app/index
 */

// 先注册视图层（assistant-render 在模块顶层登记重画钩子），再启动。
import './assistant-render.ts';
import { boot } from './boot.ts';

/** DOM 就绪后启动；脚本本身是 defer 加载的，这里再兜一次底。 */
function start(): void {
  if (typeof document === 'undefined') return;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => boot(), { once: true });
    return;
  }
  boot();
}

start();

export { boot };
