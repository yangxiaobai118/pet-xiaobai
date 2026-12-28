/**
 * 网页嵌入配置（`main.web`）：公开宠物网关的开关、端口、来源白名单与限额。
 *
 * 公开网关是一个**独立的、只提供 `/web/*` 的监听器**，不把主服务的任何路由暴露出去。
 * 默认关闭；只有用户显式打开并配置 `allowedOrigins` 才会启动。
 * 本模块只做 shape 校验与取值归一，不读盘、不启动服务。
 * @module pet-xiaobai/src/host/config/web
 */
import { isValidPetId } from './constants.ts';

/** 公开网页宠物的配置。 */
export interface WebConfig {
  /** 是否启动公开网关。 */
  enabled: boolean;
  /** 公开网关的监听端口（只绑回环，外面用反向代理）。 */
  port: number;
  /** 允许跨域调用 `/web/*` 的页面来源；只有同源或这里列出的来源可带凭据请求。 */
  allowedOrigins: string[];
  /** 挂到网页上的宠物 id；空串 = 取配置里的第一只。 */
  petId: string;
  /** 访客会话（匿名 cookie）的有效期。 */
  sessionTtlMin: number;
  /** 每位访客保留多少轮对话（1 轮 = 1 问 1 答）。 */
  historyRounds: number;
  /** 单条用户消息的字符上限。 */
  maxInputChars: number;
  /** 每个来源（默认取 socket 地址）每分钟最多多少次 API 请求。 */
  requestsPerMinute: number;
  /** 每个访客会话每天最多发多少条消息。 */
  messagesPerDay: number;
  /** 是否信任反向代理传来的 X-Forwarded-For / X-Forwarded-Proto。 */
  trustProxy: boolean;
}

/** 默认配置：关闭、空来源白名单。 */
export const WEB_DEFAULTS: Readonly<WebConfig> = Object.freeze({
  enabled: false,
  port: 7341,
  allowedOrigins: [],
  petId: '',
  sessionTtlMin: 1440,
  historyRounds: 10,
  maxInputChars: 2000,
  requestsPerMinute: 20,
  messagesPerDay: 200,
  trustProxy: false,
});

/** 来源白名单的最大条数。 */
const MAX_ALLOWED_ORIGINS = 50;

/**
 * 判断一个字符串是不是规范的页面来源（scheme + host[:port]，不带路径）。
 *
 * @param value - 待判定的字符串。
 * @returns 是 http/https 来源时为 true。
 */
function originValid(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return false;
  if (value.includes('*')) return false;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username !== '' || parsed.password !== '') return false;
    if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') return false;
    return parsed.origin === value;
  } catch {
    return false;
  }
}

/**
 * `web` 段校验：子键都可缺省；给了就必须形状合法。
 *
 * 与 `mcpValid` 同口径：不认识的子键判非法，避免手误被静默忽略。
 *
 * @param value - 用户层或默认配置里的 `web` 段。
 * @returns 形状合法时为 true。
 */
export function webValid(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const block = value as Record<string, unknown>;
  for (const key of Object.keys(block)) {
    if (!(key in WEB_DEFAULTS)) return false;
  }
  if (block.enabled !== undefined && typeof block.enabled !== 'boolean') return false;
  if (block.port !== undefined) {
    if (typeof block.port !== 'number' || !Number.isInteger(block.port) || block.port < 1 || block.port > 65535) {
      return false;
    }
  }
  if (block.allowedOrigins !== undefined) {
    if (!Array.isArray(block.allowedOrigins) || block.allowedOrigins.length > MAX_ALLOWED_ORIGINS) return false;
    if (!block.allowedOrigins.every(originValid)) return false;
  }
  if (block.petId !== undefined) {
    if (typeof block.petId !== 'string') return false;
    if (block.petId !== '' && (!isValidPetId(block.petId) || block.petId.length > 64)) return false;
  }
  if (block.sessionTtlMin !== undefined) {
    const n = block.sessionTtlMin;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 5 || n > 10080) return false;
  }
  if (block.historyRounds !== undefined) {
    const n = block.historyRounds;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 50) return false;
  }
  if (block.maxInputChars !== undefined) {
    const n = block.maxInputChars;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 8000) return false;
  }
  if (block.requestsPerMinute !== undefined) {
    const n = block.requestsPerMinute;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 600) return false;
  }
  if (block.messagesPerDay !== undefined) {
    const n = block.messagesPerDay;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 10000) return false;
  }
  if (block.trustProxy !== undefined && typeof block.trustProxy !== 'boolean') return false;
  return true;
}

/**
 * 把一个（可能只写了一部分的）`web` 段归一成完整配置。
 *
 * 非法子键回默认，不抛错：读取侧对整段非法已经回默认，这里主要处理合法的部分配置。
 *
 * @param value - 原始 `web` 段。
 * @returns 填满默认值的配置。
 */
export function readWebConfig(value: unknown): WebConfig {
  const base: WebConfig = { ...WEB_DEFAULTS, allowedOrigins: [...WEB_DEFAULTS.allowedOrigins] };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return base;
  const block = value as Record<string, unknown>;
  if (typeof block.enabled === 'boolean') base.enabled = block.enabled;
  if (typeof block.port === 'number' && Number.isInteger(block.port) && block.port >= 1 && block.port <= 65535) {
    base.port = block.port;
  }
  if (Array.isArray(block.allowedOrigins)) {
    base.allowedOrigins = block.allowedOrigins.filter(originValid).map((origin) => new URL(origin).origin);
  }
  if (typeof block.petId === 'string' && (block.petId === '' || isValidPetId(block.petId))) base.petId = block.petId;
  if (
    typeof block.sessionTtlMin === 'number' &&
    Number.isInteger(block.sessionTtlMin) &&
    block.sessionTtlMin >= 5 &&
    block.sessionTtlMin <= 10080
  ) {
    base.sessionTtlMin = block.sessionTtlMin;
  }
  if (
    typeof block.historyRounds === 'number' &&
    Number.isInteger(block.historyRounds) &&
    block.historyRounds >= 0 &&
    block.historyRounds <= 50
  ) {
    base.historyRounds = block.historyRounds;
  }
  if (
    typeof block.maxInputChars === 'number' &&
    Number.isInteger(block.maxInputChars) &&
    block.maxInputChars >= 1 &&
    block.maxInputChars <= 8000
  ) {
    base.maxInputChars = block.maxInputChars;
  }
  if (
    typeof block.requestsPerMinute === 'number' &&
    Number.isInteger(block.requestsPerMinute) &&
    block.requestsPerMinute >= 1 &&
    block.requestsPerMinute <= 600
  ) {
    base.requestsPerMinute = block.requestsPerMinute;
  }
  if (
    typeof block.messagesPerDay === 'number' &&
    Number.isInteger(block.messagesPerDay) &&
    block.messagesPerDay >= 1 &&
    block.messagesPerDay <= 10000
  ) {
    base.messagesPerDay = block.messagesPerDay;
  }
  if (typeof block.trustProxy === 'boolean') base.trustProxy = block.trustProxy;
  return base;
}

/**
 * 判断请求来源是否被允许（精确来源白名单或同源）。
 *
 * @param origin - 浏览器带来的 `Origin`（没有时返回 true：非浏览器 / 同源请求）。
 * @param allowedOrigins - 配置里的来源白名单。
 * @param requestHost - 当前请求的 Host（含端口）。
 * @param requestProto - 当前请求的协议（http / https）。
 * @returns 允许时为 true。
 */
export function originAllowed(
  origin: string | undefined,
  allowedOrigins: readonly string[],
  requestHost: string | undefined,
  requestProto: string,
): boolean {
  if (origin === undefined || origin === '') return true;
  if (allowedOrigins.includes(origin)) return true;
  if (requestHost === undefined || requestHost === '') return false;
  return origin === requestProto + '://' + requestHost;
}
