/**
 * 工具权限覆盖（P3）：按工具引用覆盖风险等级、给只读工具开免审白名单。
 *
 * 配置形状（`main.mcp.permissions`）：
 * ```jsonc
 * "permissions": { "mcp:filesystem:read_file": { "risk": 0, "allow": true } }
 * ```
 * 两条硬约束，都在这里挡：
 * - **只有 L0/L1 能免审**：配了 `allow` 但 `risk` 是 L2/L3 的条目一律忽略（写操作必须人点头）；
 * - **不认识的条目忽略并告警一行**：配置写错不该让人以为「已经免审了」。
 * 读配置由调用方注入（`read`），本模块只管裁量与缓存；不做写盘。
 * @module pet-xiaobai/src/host/agent/tool-permissions
 */
import { isValidToolRef, type RiskLevel, type ToolRef } from './contracts.ts';

/** 一条覆盖。 */
export interface ToolPermissionOverride {
  /** 覆盖后的风险等级（0–3）。 */
  readonly risk?: RiskLevel;
  /** 免审白名单（**只对 L0/L1 生效**）。 */
  readonly allow?: boolean;
}

/** 按引用取覆盖；没有返回 undefined。 */
export type ToolPermissions = (ref: ToolRef) => ToolPermissionOverride | undefined;

/** 一次权限裁量的结果（给执行器用）。 */
export interface ResolvedPermission {
  /** 生效的风险等级：配置覆盖优先，否则用注册表裁定的。 */
  readonly riskLevel: RiskLevel;
  /** 是否命中免审白名单（已保证 riskLevel ≤ 1）。 */
  readonly allowed: boolean;
}

/** 构造参数。 */
export interface ToolPermissionsOptions {
  /** 读 `main.mcp.permissions` 段（每次现读，配置改完下一条工具调用就生效）。 */
  readonly read: () => unknown;
  /** 告警出口（坏条目只报一次）。 */
  readonly warn?: (message: string) => void;
}

/** 配置项的合法形状检查：ref 合法、risk 是 0–3 整数、allow 是布尔。 */
function parseEntry(ref: string, value: unknown): ToolPermissionOverride | undefined {
  if (!isValidToolRef(ref)) return undefined;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const rawRisk = record.risk;
  const risk =
    typeof rawRisk === 'number' && Number.isInteger(rawRisk) && rawRisk >= 0 && rawRisk <= 3
      ? (rawRisk as RiskLevel)
      : undefined;
  const allow = typeof record.allow === 'boolean' ? record.allow : undefined;
  if (risk === undefined && allow === undefined) return undefined;
  return { ...(risk === undefined ? {} : { risk }), ...(allow === undefined ? {} : { allow }) };
}

/**
 * 造一个权限解析器。
 *
 * @param options - 读配置与告警出口。
 * @returns 按引用取覆盖的函数（坏条目返回 undefined）。
 */
export function createToolPermissions(options: ToolPermissionsOptions): ToolPermissions {
  const warned = new Set<string>();
  return (ref: ToolRef): ToolPermissionOverride | undefined => {
    const block = options.read();
    if (block === null || typeof block !== 'object' || Array.isArray(block)) return undefined;
    const raw = (block as Record<string, unknown>)[ref];
    if (raw === undefined) return undefined;
    const parsed = parseEntry(ref, raw);
    if (parsed === undefined) {
      if (!warned.has(ref)) {
        warned.add(ref);
        options.warn?.('[pet-xiaobai] 工具权限配置被忽略（形状不对）：' + ref);
      }
      return undefined;
    }
    return parsed;
  };
}

/**
 * 把「注册表裁定的风险」与「配置覆盖」合成一次执行用的结论。
 *
 * @param override - 该引用的覆盖（可能没有）。
 * @param baseRisk - 注册表裁定的风险等级。
 * @returns 生效风险与是否免审。
 */
export function resolvePermission(
  override: ToolPermissionOverride | undefined,
  baseRisk: RiskLevel,
): ResolvedPermission {
  const riskLevel = override?.risk ?? baseRisk;
  // 免审只对 L0/L1 生效：配置写了 allow 也不能让写操作绕过人工确认。
  const allowed = override?.allow === true && riskLevel <= 1;
  return { riskLevel, allowed };
}
