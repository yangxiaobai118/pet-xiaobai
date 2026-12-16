/**
 * 配色模式：light / dark / system（跟随系统），与四套外观 `appearance` 正交。
 *
 * 设置页首屏用 `scheme.js` 把 `data-scheme-pref` 解析成 `data-scheme="light|dark"`；CSS 只认后者，
 * 这样 `system` 能跟着操作系统的 prefers-color-scheme 实时变化，不需要服务端猜 OS 主题。
 * @module pet-xiaobai/src/shared/scheme
 */

/** 全部配色模式（顺序即设置页展示顺序）。 */
export const SCHEMES = ['light', 'dark', 'system'] as const;

/** 配色模式名。 */
export type Scheme = (typeof SCHEMES)[number];

/** 默认配色：保持既有浅色观感，升级不突然变暗。 */
export const DEFAULT_SCHEME: Scheme = 'light';

/** 中文名（设置页「外观」卡的配色模式 chip）。 */
export const SCHEME_LABELS: Record<Scheme, string> = {
  light: '浅色',
  dark: '深色',
  system: '跟随系统',
};

/** 一句话说明（设置页用）。 */
export const SCHEME_HINTS: Record<Scheme, string> = {
  light: '始终使用浅色界面。',
  dark: '始终使用深色界面。',
  system: '跟随操作系统的浅色 / 深色设置（prefers-color-scheme）。',
};

/**
 * 是否是合法配色模式。
 *
 * @param value - 待判定值（配置里的原始值）。
 * @returns 是 light / dark / system 之一时为真。
 */
export function isScheme(value: unknown): value is Scheme {
  return typeof value === 'string' && (SCHEMES as readonly string[]).includes(value);
}

/**
 * 把配置里的值规范化成合法配色模式。
 *
 * @param value - 配置里的原始值（可能是脏数据）。
 * @returns 合法配色模式；未知/缺省回退 {@link DEFAULT_SCHEME}。
 */
export function normalizeScheme(value: unknown): Scheme {
  return isScheme(value) ? value : DEFAULT_SCHEME;
}
