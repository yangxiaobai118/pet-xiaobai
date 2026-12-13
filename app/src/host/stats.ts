/**
 * 进程内计数埋点：控制面板首页的「说了多少句 / 动了几次 / 各档工作状态各几次」。
 *
 * 数据来自轮询状态写入的旁路观察（见 ./state 的 StateWriteObserver）：只数次数、不留正文——
 * 面板要看的是她有多活跃，具体说了什么另有 /chat 与记忆文件。
 * 纯内存、重启清零；`since` 是计数器创建时刻，调用方据此知道自己拿到的数字从什么时候开始算。
 * @module pet-xiaobai/src/host/stats
 */
import type { PetLeafName, SectionName } from './state.ts';

/** 工作状态档位：与 ./work-status 的 HOST_WORK_STATUS_STATES 同序同值，六档之外一律不记。 */
export const STATS_WORK_STATES = ['thinking', 'working', 'result', 'waiting', 'success', 'error'] as const;

/** 工作状态档位。 */
export type StatsWorkState = (typeof STATS_WORK_STATES)[number];

/** perPet 保留的宠物上限：超了丢最早建立的那条（全局计数照常累加，不受上限影响）。 */
export const MAX_STATS_PETS = 200;

/** 一只宠物的计数。 */
export interface PetStats {
  says: number;
  anims: number;
}

/** 一次快照（`GET /agent/stats` 的响应体去掉 `ok`）。 */
export interface HostStatsSnapshot {
  /** 计数器创建时刻（毫秒）；重启后从这里重新算。 */
  since: number;
  says: number;
  anims: number;
  workStatus: Record<StatsWorkState, number>;
  perPet: Record<string, PetStats>;
}

/** 计数器：两个观察入口 + 只读快照。 */
export interface HostStats {
  /** 观察一次宠物叶子写入（由 PollStateStore 调用）。 */
  observePetWrite(petId: string, leaf: PetLeafName, data: unknown): void;
  /** 观察一次全局段写入（由 PollStateStore 调用）。 */
  observeSectionWrite(name: SectionName, data: unknown): void;
  /** 当前计数；返回值是副本，调用方改不坏内部状态。 */
  snapshot(): HostStatsSnapshot;
}

/** 非空文本气泡才算「说了一句」；`{ clear: true }` 这类清空不算。 */
function isSaysText(data: unknown): boolean {
  const text = (data as { text?: unknown } | null | undefined)?.text;
  return typeof text === 'string' && text !== '';
}

/** 六档之一才记：`null`（回空闲）、缺字段与未知档都不算一次工作状态。 */
function isWorkState(value: unknown): value is StatsWorkState {
  return typeof value === 'string' && (STATS_WORK_STATES as readonly string[]).includes(value);
}

/**
 * 造一套进程内计数器。
 * @returns 两个观察入口（接给 PollStateStore 的构造参数）与只读快照。
 */
export function createHostStats(): HostStats {
  const since = Date.now();
  let says = 0;
  let anims = 0;
  const workStatus: Record<StatsWorkState, number> = {
    thinking: 0,
    working: 0,
    result: 0,
    waiting: 0,
    success: 0,
    error: 0,
  };
  // Map 保插入序：perPet 超上限时删第一个 key 就是「丢最早」。
  const perPet = new Map<string, PetStats>();

  /** 给某只宠物记一笔；新建条目后若超上限，丢最早的那条。 */
  const bump = (petId: string, key: keyof PetStats): void => {
    let entry = perPet.get(petId);
    if (!entry) {
      entry = { says: 0, anims: 0 };
      perPet.set(petId, entry);
      if (perPet.size > MAX_STATS_PETS) {
        const oldest = perPet.keys().next();
        if (!oldest.done) perPet.delete(oldest.value);
      }
    }
    entry[key] += 1;
  };

  return {
    observePetWrite(petId: string, leaf: PetLeafName, data: unknown): void {
      if (leaf === 'say') {
        if (!isSaysText(data)) return;
        says += 1;
        bump(petId, 'says');
      } else if (leaf === 'anim') {
        // anim 不管载荷形状都记一次：动画名写错是另一层的事，这里只数「点了几次」。
        anims += 1;
        bump(petId, 'anims');
      }
      // 其余叶子（position / throw / lock / sleep）是状态不是「做过什么」，不记。
    },

    observeSectionWrite(name: SectionName, data: unknown): void {
      if (name !== 'workStatus') return;
      const state = (data as { state?: unknown } | null | undefined)?.state;
      // 照实累加，不做去抖：前端切档本来就会重写同一档，去抖反而少算了真实次数。
      if (!isWorkState(state)) return;
      workStatus[state] += 1;
    },

    snapshot(): HostStatsSnapshot {
      return {
        since,
        says,
        anims,
        workStatus: { ...workStatus },
        perPet: Object.fromEntries([...perPet].map(([petId, count]) => [petId, { ...count }])),
      };
    },
  };
}
