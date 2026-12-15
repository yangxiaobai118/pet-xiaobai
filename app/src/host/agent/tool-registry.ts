/**
 * 工具注册表（M3-2）：谁认得哪些工具、它们什么风险等级、由谁裁定。
 *
 * 方案 6.4 的两条硬约束在这里落地：
 * 1. **引用全局唯一**（带来源前缀）：重名直接拒绝加载，不给「后来的覆盖前面的」留口子；
 * 2. **风险等级由宿主裁定**：MCP / 插件只能"建议"，宿主按来源给下限（外部代码不可能自称 L0），
 *    必要时还能整体覆盖（`riskPolicy`）。
 *
 * 不执行任何工具（归 ./tool-executor），不落盘、不发请求：注册表只认清单。
 * @module pet-xiaobai/src/host/agent/tool-registry
 */
import {
  isValidToolRef,
  toolOriginOf,
  type RiskLevel,
  type ToolInfo,
  type ToolOrigin,
  type ToolRef,
} from './contracts.ts';

/** 一个工具的实现侧声明（宿主据此裁定出 {@link ToolInfo}）。 */
export interface ToolRegistration {
  /** 全局唯一的引用（含来源前缀）。 */
  readonly ref: ToolRef;
  /** 上游自有名字（仅展示与日志）。 */
  readonly name: string;
  /** 描述——**视为不可信文本**，不参与任何判定。 */
  readonly description?: string;
  /** 入参的 JSON Schema（执行前校验用）。 */
  readonly inputSchema?: unknown;
  /** 实现方"建议"的风险等级；宿主可能抬高（外部来源）或整体覆盖。 */
  readonly suggestedRisk?: RiskLevel;
  /** 是否只读（6.6 的并发规则用）；缺省按「写」处理——保守。 */
  readonly readOnly?: boolean;
  /**
   * 服务器声明的只读提示（MCP `readOnlyHint=true` 且未声明 `destructiveHint=true`）。
   * 只是提示：不改风险等级、不改并发；只有用户显式打开「IM 只读工具免审」才参与审批裁定。
   */
  readonly readOnlyHint?: boolean;
}

/** 注册后的完整信息：风险等级已由宿主裁定。 */
export interface RegisteredTool extends ToolInfo {
  /** 只读工具可以并发跑（6.6：只读 4 路，写操作串行）。 */
  readonly readOnly: boolean;
  /** 服务器声明的只读提示（仅作为用户显式开启的免审策略依据）。 */
  readonly readOnlyHint?: boolean;
}

/**
 * 各来源的风险下限：外部来源（MCP / 插件）自带 L0/L1 声明一律抬到 L2。
 *
 * 理由：L0/L1 是「不需要人工确认」的操作，只有内置工具才有资格被这样信任；
 * 外部代码的风险等级必须由宿主重新裁定，否则「工具自己说我很安全」就成了绕过审批的路径。
 */
export const RISK_FLOOR: Readonly<Record<ToolOrigin, RiskLevel>> = Object.freeze({
  builtin: 0,
  mcp: 2,
  plugin: 2,
});

/** 注册表的失败：只给原因，不吞。 */
export class ToolRegistryError extends Error {
  /** 失败原因分类。 */
  readonly reason: 'invalid-ref' | 'duplicate' | 'unknown-tool';

  /**
   * @param reason - 失败分类。
   * @param message - 给人看的说明。
   */
  constructor(reason: 'invalid-ref' | 'duplicate' | 'unknown-tool', message: string) {
    super(message);
    this.name = 'ToolRegistryError';
    this.reason = reason;
  }
}

/** 宿主裁定风险等级的策略：可整体覆盖（例如「这个插件的工具一律 L3」）。 */
export type RiskPolicy = (input: {
  readonly ref: ToolRef;
  readonly origin: ToolOrigin;
  readonly suggested: RiskLevel;
  readonly floor: RiskLevel;
}) => RiskLevel;

/** 默认策略：不同来源取「建议」与「下限」的较大者。 */
const defaultRiskPolicy: RiskPolicy = ({ suggested, floor }) => (suggested > floor ? suggested : floor);

/**
 * 工具注册表。
 *
 * 字段初始化器会被 es2020 目标降级成 `_defineProperty(...)`（宿主产物不许拖进
 * @oxc-project/runtime），故按本仓库 store 的惯例：声明留类型，值在构造函数里给。
 */
export class ToolRegistry {
  /** ref → 已注册工具。 */
  declare private readonly tools: Map<ToolRef, RegisteredTool>;
  /** 风险裁定策略。 */
  declare private readonly riskPolicy: RiskPolicy;

  /**
   * @param options - `riskPolicy` 覆盖默认裁定（外部来源下限仍然生效，除非策略显式返回更低值）。
   */
  constructor(options: { riskPolicy?: RiskPolicy } = {}) {
    this.tools = new Map();
    this.riskPolicy = options.riskPolicy ?? defaultRiskPolicy;
  }

  /**
   * 注册一个工具。
   *
   * @param registration - 实现侧声明。
   * @returns 注销函数（与 `ctx.effect` 的约定一致）。
   * @throws {ToolRegistryError} 引用非法或重名时——重名**直接拒绝**，不覆盖已有工具。
   */
  register(registration: ToolRegistration): () => void {
    if (!isValidToolRef(registration.ref)) {
      throw new ToolRegistryError(
        'invalid-ref',
        `工具引用不合法：${String(registration.ref)}（应为 builtin:<domain>.<action> / mcp:<server>:<tool> / plugin:<plugin>.<tool>）`,
      );
    }
    const origin = toolOriginOf(registration.ref)!;
    if (this.tools.has(registration.ref)) {
      throw new ToolRegistryError('duplicate', `工具引用重复：${registration.ref}（重名直接拒绝加载）`);
    }
    const floor = RISK_FLOOR[origin];
    const suggested = registration.suggestedRisk ?? floor;
    const riskLevel = this.riskPolicy({ ref: registration.ref, origin, suggested, floor });
    const tool: RegisteredTool = Object.freeze({
      ref: registration.ref,
      origin,
      name: registration.name,
      description: registration.description ?? '',
      inputSchema: registration.inputSchema,
      riskLevel,
      readOnly: registration.readOnly === true,
      ...(registration.readOnlyHint === true ? { readOnlyHint: true } : {}),
    });
    this.tools.set(registration.ref, tool);
    return () => {
      // 只注销自己注册的那一份：后来者若同名（在旧实现里已被拒绝），不会误删别人的。
      if (this.tools.get(registration.ref) === tool) this.tools.delete(registration.ref);
    };
  }

  /**
   * 取一个工具的清单信息。
   *
   * @param ref - 工具引用。
   * @returns 已注册信息；未注册返回 undefined（调用方按 unknown-tool 处理）。
   */
  resolve(ref: ToolRef): RegisteredTool | undefined {
    return this.tools.get(ref);
  }

  /** 列出全部已注册工具（顺序即注册顺序）。 */
  list(): RegisteredTool[] {
    return [...this.tools.values()];
  }

  /**
   * 摘掉一个工具（MCP 重挂前清场用）。
   *
   * @param ref - 工具引用。
   * @returns 真的摘掉了时为 true；不认识该引用返回 false（调用方不必先判存在）。
   */
  remove(ref: ToolRef): boolean {
    return this.tools.delete(ref);
  }

  /** 清空注册表（测试与卸载用）。 */
  clear(): void {
    this.tools.clear();
  }
}
