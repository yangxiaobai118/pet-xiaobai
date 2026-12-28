/**
 * 公开网关要展示的那只宠物：从合并配置里解析、拍平成网页需要的形状。
 *
 * 只读：不写配置、不改状态。宠物由 `main.web.petId` 指定，空串取配置里的第一只；
 * 人设与对话模型沿用现有配置，避免公开网页另起一套人格 / 模型来源。
 * @module pet-xiaobai/src/standalone/web/pet
 */
import { findPetInstance, flattenPetList } from '../../host/config.ts';
import type { WebConfig } from '../../host/config/web.ts';
import { configuredModel, type ModelRef } from '../../host/model-selection.ts';
import { petPersona } from '../../host/persona.ts';

/** 规范后的公开宠物（server 与 chat 共用的上下文）。 */
export interface WebPetTarget {
  readonly petId: string;
  /** 素材根（条目 key，主配置通常为 main）。 */
  readonly entry: string;
  readonly name: string;
  /** 配置里的基准宽度（px）；网页按它等比缩放。 */
  readonly size: number;
  /** 生效的人设正文（实例级优先，回落到条目级）。 */
  readonly persona: string;
  /** 条目指定的对话模型；缺省 = 跟随当前对话模型。 */
  readonly preferred?: ModelRef;
  /** 原始条目配置 / 实例配置（给头像、动画等只读派生用）。 */
  readonly conf: Record<string, unknown>;
  readonly pet: Record<string, unknown>;
}

/**
 * 解析公开网关使用的宠物。
 *
 * @param merged - readAllConfig 的成品聚合。
 * @param web - 已归一的 web 配置（含 petId）。
 * @returns 找不到时 undefined（调用方显式报 not-configured，不悄悄回落别的宠物）。
 */
export function resolveWebPet(
  merged: Record<string, Record<string, unknown>>,
  web: Pick<WebConfig, 'petId'>,
): WebPetTarget | undefined {
  const pets = flattenPetList(merged);
  const petId = web.petId.trim() !== '' ? web.petId.trim() : String(pets[0]?.id ?? '').trim();
  if (petId === '') return undefined;
  const found = findPetInstance(merged, petId);
  if (!found) return undefined;
  const sizeNumber = Number(found.pet.size);
  const preferred = configuredModel(found.conf, 'chatModel');
  return {
    petId,
    entry: found.entry,
    name: String(found.pet.name ?? '').trim() || petId,
    size: Number.isFinite(sizeNumber) && sizeNumber > 0 ? sizeNumber : 462,
    persona: petPersona(found.conf, found.pet),
    ...(preferred === undefined ? {} : { preferred }),
    conf: found.conf,
    pet: found.pet,
  };
}
