/**
 * 外观主题：四套可切换的皮肤，一处定义、三处消费（设置页 / 右键菜单 / 悬浮提示）。
 *
 * 为什么放在 shared：宿主半侧（校验 `main.appearance`）、独立应用设置页（拼 `data-appearance`）、
 * 浏览器与桌面的菜单渲染（写根节点属性）都要用同一份枚举，各写一份迟早对不上。
 * 必须始终成立：默认值永远是 `classic`——升级后外观不能自己变样；未知值一律回退到默认值。
 * @module pet-xiaobai/src/shared/appearance
 */

/** 全部外观（顺序即设置页与菜单里的展示顺序）。 */
export const APPEARANCES = ['classic', 'macos', 'glass', 'ios'] as const;

/** 外观名。 */
export type Appearance = (typeof APPEARANCES)[number];

/** 默认外观：保持既有观感，升级不改变任何像素。 */
export const DEFAULT_APPEARANCE: Appearance = 'classic';

/** 外观的中文名（设置页的「外观」卡与右键「外观 ▸」子菜单共用）。 */
export const APPEARANCE_LABELS: Record<Appearance, string> = {
  classic: '经典',
  macos: 'macOS 设置',
  glass: '液态玻璃',
  ios: 'iOS 列表',
};

/** 外观的一句话说明（设置页用；菜单太窄不放）。 */
export const APPEARANCE_HINTS: Record<Appearance, string> = {
  classic: '现在这套：白卡片 + 蓝色英雄卡，克制、信息密度高。',
  macos: '系统设置风：内嵌圆角侧栏、选中项白底浮起、卡片细边浅阴影。',
  glass: '液态玻璃：半透明 + 背景模糊 + 内高光；不支持 backdrop-filter 时自动退成纯色。',
  ios: 'iOS 列表风：大圆角分组、行高更松、强调色为系统蓝。',
};

/**
 * 是否是合法外观名。
 *
 * @param value - 待判定的值（配置里的原始值）。
 * @returns 是 `Appearance` 之一时为 true。
 */
export function isAppearance(value: unknown): value is Appearance {
  return typeof value === 'string' && (APPEARANCES as readonly string[]).includes(value);
}

/**
 * 把配置里的值规范化成合法外观。
 *
 * @param value - 配置里的原始值（可能是脏数据）。
 * @returns 合法外观名；未知/缺省时返回 {@link DEFAULT_APPEARANCE}。
 */
export function normalizeAppearance(value: unknown): Appearance {
  return isAppearance(value) ? value : DEFAULT_APPEARANCE;
}
