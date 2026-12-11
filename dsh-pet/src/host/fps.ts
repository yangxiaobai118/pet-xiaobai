/**
 * 渲染端帧率（fps）现场：桌面 Helper 的渲染进程按窗口上报，宿主只做聚合，不落盘。
 *
 * 为什么要在渲染端采样：webm 解码、视频合成与 requestAnimationFrame 都在渲染进程里，主进程
 * 采不到（M1-GATE 第四节）。唯一写入方是 `POST /dsh-pet-7340/fps`（渲染端 → `pet:fps` IPC →
 * Helper 主进程 → 宿主），读取方是 `GET /dsh-pet-7340/fps` 与排障。
 *
 * 必须始终成立：样本只进内存、按宠物分栏、每栏只留最近 {@link FPS_SAMPLE_WINDOW} 个——
 * 桌宠是常驻进程，留着全部历史等于慢慢泄漏。异常值不在这里判（协议层判），
 * 这里只保证「拿到什么数字都不会让聚合崩」。
 * @module pet-xiaobai/src/host/fps
 */

/** 每只宠物保留的样本数：渲染端约 2s 一拍，30 个约 1 分钟的滑动窗口。 */
export const FPS_SAMPLE_WINDOW = 30;

/** 一次上报的原始样本。 */
export interface FpsSample {
  /** 该窗口最近一个采样窗口内的平均帧率。 */
  readonly fps: number;
  /** 采样时刻（ms）。 */
  readonly ts: number;
}

/** 单只宠物的读数。 */
export interface FpsPetReading {
  /** 最近一次上报值。 */
  readonly fps: number;
  /** 窗口内均值（保留 1 位小数）。 */
  readonly average: number;
  /** 窗口内最低值；窗口只说明抖动下限，不代表异常已发生。 */
  readonly min: number;
  /** 窗口内最高值。 */
  readonly max: number;
  /** 窗口内的样本数。 */
  readonly samples: number;
  /** 最近一次上报时刻（ms）。 */
  readonly updatedAt: number;
}

/** 全量读数：`GET /dsh-pet-7340/fps` 的响应实体。 */
export interface FpsSnapshot {
  /** 按宠物 id 分栏的读数；键为空串表示未标注宠物的上报。 */
  readonly pets: Record<string, FpsPetReading>;
  /** 全部分栏的均值（保留 1 位小数）；没有样本时为 0。 */
  readonly average: number;
  /** 全部分栏的样本总数。 */
  readonly samples: number;
  /** 最新一次上报时刻（ms）；没有样本时为 0。 */
  readonly updatedAt: number;
}

/** 保留一位小数：帧率读数不需要更高精度，减少响应体积与抖动噪音。 */
function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** 把一组样本折成读数；空数组返回 undefined。 */
function readSamples(samples: readonly FpsSample[]): FpsPetReading | undefined {
  if (samples.length === 0) return undefined;
  let sum = 0;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const sample of samples) {
    sum += sample.fps;
    if (sample.fps < min) min = sample.fps;
    if (sample.fps > max) max = sample.fps;
  }
  const last = samples[samples.length - 1]!;
  return {
    fps: last.fps,
    average: round1(sum / samples.length),
    min,
    max,
    samples: samples.length,
    updatedAt: last.ts,
  };
}

/**
 * 进程内帧率聚合器：按宠物分栏、滑动窗口、只留内存。
 *
 * 字段初始化器会被 es2020 目标降级成 `_defineProperty(...)`（宿主产物不许拖进
 * @oxc-project/runtime），故按本仓库 store 的惯例：声明留类型，值在构造函数里给。
 */
export class FpsStore {
  /** 宠物 id → 最近的样本（时间正序）。 */
  declare private readonly byPet: Map<string, FpsSample[]>;

  constructor() {
    this.byPet = new Map();
  }

  /**
   * 记录一次上报。
   *
   * @param petId - 上报的宠物 id；空串表示未标注。
   * @param fps - 采样窗口内的平均帧率。
   * @param nowMs - 采样时刻；测试注入固定时钟。
   * @returns 该宠物更新后的读数（窗口已裁剪）。
   */
  report(petId: string, fps: number, nowMs: number = Date.now()): FpsPetReading {
    const samples = this.byPet.get(petId) ?? [];
    samples.push({ fps, ts: nowMs });
    // 超窗口的从头部裁掉：常驻进程里这是唯一会挡住内存增长的地方
    if (samples.length > FPS_SAMPLE_WINDOW) samples.splice(0, samples.length - FPS_SAMPLE_WINDOW);
    this.byPet.set(petId, samples);
    return readSamples(samples)!;
  }

  /**
   * 读全量读数。
   *
   * @returns 按宠物分栏的读数与整体聚合；没有样本时各字段为 0 / 空对象。
   */
  snapshot(): FpsSnapshot {
    const pets: Record<string, FpsPetReading> = {};
    let total = 0;
    let count = 0;
    let updatedAt = 0;
    for (const [petId, samples] of this.byPet) {
      const reading = readSamples(samples);
      if (!reading) continue;
      pets[petId] = reading;
      total += samples.reduce((sum, sample) => sum + sample.fps, 0);
      count += samples.length;
      if (reading.updatedAt > updatedAt) updatedAt = reading.updatedAt;
    }
    return { pets, average: count === 0 ? 0 : round1(total / count), samples: count, updatedAt };
  }

  /** 清空全部样本（测试与卸载用）。 */
  clear(): void {
    this.byPet.clear();
  }
}
