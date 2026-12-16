/**
 * 设置导入导出（P3）：只带走界面与全局偏好，不带密钥、宠物实例、MCP 权限与记忆令牌。
 *
 * 导出/导入都不直接写盘：导入只把字段写回当前草稿并置脏，用户核对后再点「保存设置 / 保存宠物配置」。
 * 格式带 `format` 与 `version`，以后加字段时向下兼容；这里不读文件、不发请求，纯函数便于单测。
 * @module pet-xiaobai/src/standalone/settings-page/app/transfer
 */
import type { GlobalsDraft } from './drafts.ts';

/** 导出文件的格式标识与版本。 */
export const SETTINGS_TRANSFER_FORMAT = 'pet-xiaobai-settings';
export const SETTINGS_TRANSFER_VERSION = 1;

/** 可导出的布尔偏好。 */
const BOOLEAN_KEYS = [
  'notificationsEnabled',
  'notifyWhenFocused',
  'clickSoundEnabled',
  'nameTooltipEnabled',
  'automationSilent',
  'whisperImageEnabled',
  'chatImageEnabled',
  'chatAnimationEnabled',
  'confineToScreen',
  'trayEnabled',
  'voiceEnabled',
  'voiceWhisperEnabled',
  'voiceTodoEnabled',
  'voiceNotifyEnabled',
] as const;

/** 可导出的字符串偏好（外观 / 配色 / 语音 / 服务商 / 城市）。 */
const STRING_KEYS = [
  'appearance',
  'scheme',
  'voiceName',
  'speechProvider',
  'balanceProvider',
  'environmentCity',
] as const;

/** 可导出的数字偏好。 */
const NUMBER_KEYS = ['voiceVolume', 'chatMemoryRounds', 'chatImageLimit', 'notePanelScale'] as const;

/** 可导出的对象偏好（整段物理 / 字体 / 动作权重）。 */
const OBJECT_KEYS = ['physics', 'font', 'animationWeights'] as const;

/** 导入可覆盖的键（与上面的白名单一一对应）。 */
type TransferKey =
  | (typeof BOOLEAN_KEYS)[number]
  | (typeof STRING_KEYS)[number]
  | (typeof NUMBER_KEYS)[number]
  | (typeof OBJECT_KEYS)[number];

/** 一份导入文件里能带来的字段（都不是秘密）。 */
export type SettingsTransferValues = Partial<Pick<GlobalsDraft, TransferKey>>;

/** 解析导入文本的结果。 */
export type ParseSettingsResult =
  { readonly ok: true; readonly values: SettingsTransferValues } | { readonly ok: false; readonly message: string };

/** 导出内容：只放白名单字段。 */
export function buildSettingsExport(globals: GlobalsDraft): string {
  const settings: Record<string, unknown> = {};
  for (const key of BOOLEAN_KEYS) settings[key] = globals[key];
  for (const key of STRING_KEYS) settings[key] = globals[key];
  for (const key of NUMBER_KEYS) settings[key] = globals[key];
  for (const key of OBJECT_KEYS) settings[key] = globals[key];
  return JSON.stringify(
    {
      format: SETTINGS_TRANSFER_FORMAT,
      version: SETTINGS_TRANSFER_VERSION,
      exportedAt: new Date().toISOString(),
      scope: '界面与全局偏好；不含 API 密钥、宠物、MCP 权限或记忆令牌',
      settings,
    },
    null,
    2,
  );
}

/** 外观与配色的合法取值（与设置页 boot / 服务端校验同一套）。 */
const APPEARANCE_SET = new Set(['classic', 'macos', 'glass', 'ios']);
const SCHEME_SET = new Set(['light', 'dark', 'system']);

/** 把一条字段判成合法类型；不合法时返回原因，合法返回空串。 */
function invalidReason(key: TransferKey, value: unknown): string {
  if ((BOOLEAN_KEYS as readonly string[]).includes(key)) {
    return typeof value === 'boolean' ? '' : '应为布尔值';
  }
  if ((STRING_KEYS as readonly string[]).includes(key)) {
    if (typeof value !== 'string') return '应为字符串';
    if (key === 'appearance' && !APPEARANCE_SET.has(value)) return '不是合法外观';
    if (key === 'scheme' && !SCHEME_SET.has(value)) return '不是合法配色模式';
    return '';
  }
  if ((NUMBER_KEYS as readonly string[]).includes(key)) {
    return typeof value === 'number' && Number.isFinite(value) ? '' : '应为数字';
  }
  if ((OBJECT_KEYS as readonly string[]).includes(key)) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? '' : '应为对象';
  }
  return '不是可导入字段';
}

/**
 * 解析导入文本：校验 format / version / 字段白名单与类型。
 *
 * 未知字段（例如旧版本自己加的扩展）忽略；recognized 字段有类型错误时整份拒绝，
 * 不做半截导入。字段缺失没关系（只覆盖文件里出现的键）。
 *
 * @param text - 用户选中的 JSON 文件内容。
 * @returns 可应用到草稿的字段；或中文失败原因。
 */
export function parseSettingsExport(text: string): ParseSettingsResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, message: '不是合法的 JSON 文件' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, message: '文件内容不是设置对象' };
  }
  const record = raw as Record<string, unknown>;
  if (record.format !== SETTINGS_TRANSFER_FORMAT || record.version !== SETTINGS_TRANSFER_VERSION) {
    return { ok: false, message: '不是本设置页导出的文件（format / version 不匹配）' };
  }
  const settings = record.settings;
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    return { ok: false, message: '文件里没有 settings 对象' };
  }
  const source = settings as Record<string, unknown>;
  const values: Record<string, unknown> = {};
  const bad: string[] = [];
  const keys: readonly TransferKey[] = [...BOOLEAN_KEYS, ...STRING_KEYS, ...NUMBER_KEYS, ...OBJECT_KEYS];
  for (const key of keys) {
    if (!(key in source)) continue;
    const reason = invalidReason(key, source[key]);
    if (reason !== '') bad.push(key + '（' + reason + '）');
    else values[key] = source[key];
  }
  if (bad.length > 0) {
    return { ok: false, message: '导入文件里有字段不合适：' + bad.join('、') };
  }
  if (Object.keys(values).length === 0) {
    return { ok: false, message: '导入文件里没有可用的设置字段' };
  }
  return { ok: true, values: values as SettingsTransferValues };
}
