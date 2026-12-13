/**
 * 面板注册表：hub（`pets` / `overview` / `dash`）与各面板之间的**唯一缝**。
 *
 * 旧片段是一个大 IIFE，hub 直接调 `renderDash()` / `petCard()` 这些名字——谁都能调谁，
 * 于是「先迁一个面板」不可能（hub 会因为找不到名字而崩）。A1 把方向反过来：面板在装配时
 * 把实现登记进来，hub 只按接口取用；没登记的就不画（迁移期正好用得上）。
 *
 * 必须始终成立：注册表只存函数引用，不持有状态；重复登记同一个键以最后一次为准。
 * @module pet-xiaobai/src/standalone/settings-page/app/registry
 */

/** 面板可以提供给 hub 的能力。字段全是「谁登记谁实现」，hub 只做存在性判断。 */
export interface AppPanels {
  /** 读 `/config` 并重建草稿（导入宠物包、保存成功后都靠它）。 */
  loadPets(): Promise<void>;
  /** 切分区（首页卡片里的「去调整」用）。 */
  selectTab(tab: string): void;
  /** 重画四个配置类分区（宠物 / 设置 / 模型 / 记忆）。 */
  renderPetsPanel(): void;
  /** 当前这只宠物的实例卡（pet-card 面板提供）。 */
  petInstanceCard(): HTMLElement;
  /** 宠物分区的卡片（动作手感等，仅 main 条目）。 */
  petAreaCards(): HTMLElement[];
  /** 设置分区的卡片（通知 / 语音 / 外观 / 环境 / 高级）。 */
  settingsSectionCards(): HTMLElement[];
  /** 模型分区的卡片（对话上下文与余额）。 */
  modelSectionCards(): HTMLElement[];
  /** 记忆分区的卡片（长期记忆配置）。 */
  memorySectionCards(): HTMLElement[];
  /** 重画宠物包卡（只换那一张）。 */
  renderPetPackCards(): void;
  /** 首页分区。 */
  renderDash(): void;
  /** 助理分区。 */
  renderAssistant(): void;
  /** 模型状态卡（服务商 / 模型 / 密钥 / 延迟）。 */
  renderModelStatus(): void;
  /** 记忆分区（概览 + 会话明细）。 */
  renderMemory(): void;
  /** MCP 分区。 */
  renderMcp(): void;
  /** 读 `/standalone-ai/settings`（AI 设置，跟 `/config` 分开的一套）。 */
  aiSettings(): Promise<unknown>;
}

/** 部分实现：迁移期允许只登记一部分。 */
export type PanelHooks = Partial<AppPanels>;

const hooks: PanelHooks = {};

/** 登记一批面板实现（装配时调用；重复登记以最后一次为准）。 */
export function registerPanels(next: PanelHooks): void {
  Object.assign(hooks, next);
}

/** 取当前注册表（hub 用；返回的是活对象，不要在别处缓存字段）。 */
export function panels(): PanelHooks {
  return hooks;
}

/** 清空注册表（单测用：保证用例之间不串味）。 */
export function resetPanels(): void {
  for (const key of Object.keys(hooks) as (keyof PanelHooks)[]) delete hooks[key];
}
