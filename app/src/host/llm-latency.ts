/**
 * 模型「首字延迟」（time to first token）现场：宿主侧自己量、自己聚合，不落盘。
 *
 * 为什么在宿主量：M2 门禁的「流式首字 < 1.5s」说的就是从发出请求到**第一个正文块**到达的墙钟时间。
 * 这段链路（拼请求 → 传输 → 上游排队 → 首个 token）全在宿主半侧，渲染端看不到；把它量在
 * `generateChat` / `generateWhisper` 的流循环里，才能与「模型 / 调用性质」对上号。
 *
 * 口径：只统计**拿到第一个非空正文块**的调用；失败与空响应不计入（否则超时会把均值拉成假的慢）。
 * 每个模型留最近 {@link LATENCY_SAMPLE_WINDOW} 个样本，常驻进程不会慢慢涨。
 * @module pet-xiaobai/src/host/llm-latency
 */

/** M2 门禁阈值（ms）：首字超过它就算不达标，日志里直接按 warn 记。 */
export const FIRST_TOKEN_THRESHOLD_MS = 1_500;

/** 每个维度保留的样本数：够看趋势，又不会在常驻进程里累积。 */
export const LATENCY_SAMPLE_WINDOW = 20;

/** 一次调用性质：看得出「陪聊」和「碎碎念」谁慢。 */
export type LatencyPurpose = 'chat' | 'whisper';

/** 一次采样的输入。 */
export interface LatencySampleInput {
  /** 服务商 id。 */
  readonly provider: string;
  /** 模型 id；同一服务商下不同模型差别可以很大。 */
  readonly model: string;
  /** 调用性质。 */
  readonly purpose: LatencyPurpose;
  /** 首字耗时（ms）。 */
  readonly ms: number;
}

/** 单个「服务商/模型/性质」维度的读数。 */
export interface LatencyReading {
  /** 最近一次首字耗时（ms）。 */
  readonly last: number;
  /** 窗口内均值（保留整数毫秒）。 */
  readonly average: number;
  /** 窗口内最快的一次。 */
  readonly min: number;
  /** 窗口内最慢的一次（门禁看的是这个，不是均值）。 */
  readonly max: number;
  /** 窗口内 p95：样本少时等于最大值。 */
  readonly p95: number;
  /** 窗口内样本数。 */
  readonly samples: number;
  /** 最近一次采样时刻（epoch ms）。 */
  readonly updatedAt: number;
  /** 窗口内是否有样本超过门禁阈值。 */
  readonly aboveThreshold: boolean;
}

/** 全量读数：`GET /pet-xiaobai/llm-latency` 的响应实体。 */
export interface LatencySnapshot {
  /** 键是 `provider/model`，值是读数。 */
  readonly models: Record<string, LatencyReading>;
  /** 全部门禁阈值（ms），读出来省得调用方自己写死 1500。 */
  readonly thresholdMs: number;
  /** 全部样本数。 */
  readonly samples: number;
  /** 最近一次采样时刻；没有样本时为 0。 */
  readonly updatedAt: number;
}

/** 窗口里的一条样本。 */
interface Sample {
  readonly ms: number;
  readonly ts: number;
}

/** 把数组按升序取 p95（样本少时就是最大值）。 */
function percentile95(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return sorted[index]!;
}

/** 把一组样本折成读数；空数组返回 undefined。 */
function readSamples(samples: readonly Sample[], thresholdMs: number): LatencyReading | undefined {
  if (samples.length === 0) return undefined;
  const values = samples.map((sample) => sample.ms);
  const sum = values.reduce((total, value) => total + value, 0);
  const max = Math.max(...values);
  const last = samples[samples.length - 1]!;
  return {
    last: last.ms,
    average: Math.round(sum / samples.length),
    min: Math.min(...values),
    max,
    p95: percentile95(values),
    samples: samples.length,
    updatedAt: last.ts,
    aboveThreshold: max > thresholdMs,
  };
}

/**
 * 首字延迟聚合器：按「服务商/模型」分栏、按调用性质分桶，只留内存。
 *
 * 字段初始化器会被 es2020 目标降级成 `_defineProperty(...)`（宿主产物不许拖进
 * @oxc-project/runtime），故按本仓库 store 的惯例：声明留类型，值在构造函数里给。
 */
export class LlmLatencyStore {
  /** `provider/model` → 性质 → 样本（时间正序）。 */
  declare private readonly byModel: Map<string, Map<LatencyPurpose, Sample[]>>;

  /** 门禁阈值（ms）：构造时可调，默认取 M2 的 1.5s。 */
  declare readonly thresholdMs: number;

  /**
   * @param thresholdMs - 门禁阈值；不传用 {@link FIRST_TOKEN_THRESHOLD_MS}。
   */
  constructor(thresholdMs: number = FIRST_TOKEN_THRESHOLD_MS) {
    this.byModel = new Map();
    this.thresholdMs = thresholdMs;
  }

  /**
   * 记一次首字耗时。
   *
   * @param input - 服务商、模型、调用性质与耗时。
   * @param nowMs - 采样时刻；测试注入固定时钟。
   * @returns 该模型更新后的读数（窗口已裁剪）。
   */
  record(input: LatencySampleInput, nowMs: number = Date.now()): LatencyReading {
    const key = input.provider + '/' + input.model;
    const buckets = this.byModel.get(key) ?? new Map<LatencyPurpose, Sample[]>();
    const samples = buckets.get(input.purpose) ?? [];
    samples.push({ ms: Math.max(0, Math.round(input.ms)), ts: nowMs });
    if (samples.length > LATENCY_SAMPLE_WINDOW) samples.splice(0, samples.length - LATENCY_SAMPLE_WINDOW);
    buckets.set(input.purpose, samples);
    this.byModel.set(key, buckets);
    return this.readModel(key)!;
  }

  /** 把一个模型的全部性质样本并起来算读数。 */
  private readModel(key: string): LatencyReading | undefined {
    const buckets = this.byModel.get(key);
    if (buckets === undefined) return undefined;
    const merged = [...buckets.values()].flat();
    return readSamples(merged, this.thresholdMs);
  }

  /**
   * 读全量读数。
   *
   * @returns 按 `provider/model` 分栏的读数与整体聚合；没有样本时 `models` 为空。
   */
  snapshot(): LatencySnapshot {
    const models: Record<string, LatencyReading> = {};
    let samples = 0;
    let updatedAt = 0;
    for (const key of this.byModel.keys()) {
      const reading = this.readModel(key);
      if (reading === undefined) continue;
      models[key] = reading;
      samples += reading.samples;
      if (reading.updatedAt > updatedAt) updatedAt = reading.updatedAt;
    }
    return { models, thresholdMs: this.thresholdMs, samples, updatedAt };
  }

  /** 清空全部样本（测试与卸载用）。 */
  clear(): void {
    this.byModel.clear();
  }
}
