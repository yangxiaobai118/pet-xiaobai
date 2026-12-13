/**
 * 宿主 UI 原语的**类型镜像**：只声明插件真正用到的形状，不 import 宿主的包。
 *
 * 为什么要镜像而不是直接对宿主的原语包做类型导入：
 * 类型导入虽然不产生运行时代码，但会把「这个仓库必须在 DSH 的类型环境里才能 typecheck」
 * 钉进源码树——独立形态（不装 DSH）连 `tsc` 都跑不了。原语本身仍由宿主在运行时注入
 * （`require('@deepseek-ai/dsh-client-ui-primitives')`，缺失即降级），这里只描述它的形状。
 *
 * 口径：只写用到的那几个成员；宿主多给的成员不影响结构兼容。宿主的组件属性形状比这里
 * 宽，插件一律经 `h()` 传入，不直接调用，所以不需要精确签名。
 * @module pet-xiaobai/src/client/ui-primitives
 */
import type { ComponentType } from 'react';

/** 平台图标组件的入参：DSH 的图标格固定 14×14px，渲染时只传 `size`。 */
export interface IconProps {
  /** 边长（px）。 */
  size?: number;
  /** 附加类名；宿主图标组件接受它。 */
  className?: string;
}

/** 平台图标组件（`ComponentType<IconProps>`）。 */
export type IconComponent = ComponentType<IconProps>;

/** 通用原语组件：属性形状由宿主定义，插件只负责交给 `h()` 渲染。 */
export type UiComponent = ComponentType<Record<string, unknown>>;

/**
 * 插件用到的宿主 UI 原语集合（`@deepseek-ai/dsh-client-ui-primitives` 的运行时子集）。
 *
 * 缺失时各有降级：命令图标没有 → `/` 菜单行没有图标；确认弹窗没有 → 面板内部退化为
 * 内联确认条；导航图标没有 → 设置页那一行退回齿轮。
 */
export interface HostUiPrimitives {
  /** 确认弹窗。 */
  readonly Modal: UiComponent;
  /** 按钮。 */
  readonly Button: UiComponent;
  /** 图片灯箱：点开消息里的原图。 */
  readonly ImageLightbox: UiComponent;
  /** 对话气泡图标（`/chat` 命令行）。 */
  readonly IconQueueOutlineRegular: IconComponent;
  /** 双人形图标（`/pet` 命令行）。 */
  readonly IconUsersOutlineRegular: IconComponent;
  /** 仪表盘图标（`/balance` 命令行）。 */
  readonly IconGaugeOutlineRegular: IconComponent;
  /** 滑杆图标（设置页「桌宠配置」导航行）。 */
  readonly IconSlidersTwoOutlineMedium: IconComponent;
}
