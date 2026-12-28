/**
 * 公开网页宠物的浏览器产物：运行时读同包内的 `lib/pet-widget.js`。
 *
 * 与 chat-panel-asset 同口径：按进程缓存、读不到回 undefined，由网关回 404；
 * 缺产物时宁可显式报错，也不静默回一个空脚本让页面只剩空白。
 * @module pet-xiaobai/src/standalone/pet-widget-asset
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PACKAGE_ROOT } from '../host/paths.ts';

let cached: string | undefined;

/**
 * 读取网页宠物 widget 脚本。
 *
 * @returns 打包后的脚本源码；未构建或文件不可读时为 undefined。
 */
export function readPetWidgetScript(): string | undefined {
  if (cached !== undefined) return cached;
  try {
    cached = readFileSync(join(PACKAGE_ROOT, 'lib', 'pet-widget.js'), 'utf8');
    return cached;
  } catch {
    return undefined;
  }
}
