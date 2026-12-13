/**
 * 本机设置页的三份静态资源：HTML、CSS 与脚本。
 *
 * 只在本机回环上由 ./server 提供；不包含构建步骤，也不依赖外部 CDN。
 * 必须始终成立：脚本从地址片段读一次令牌后立刻清掉片段；页面不内联脚本与样式，
 * 以便 CSP 保持 default-src 'none'。
 * @module pet-xiaobai/src/standalone/settings-page
 */
import { readUserConfig } from '../host/config.ts';
import { CORNER_SET } from '../host/config/constants.ts';
import { dshHomeDir } from '../host/helper-process.ts';
import { currentPetDataDir } from '../host/pet-data-location.ts';
import { PACKAGE_ROOT } from '../host/paths.ts';
import { AZURE_PROVIDER_NAME } from '../host/voice/builtin-azure.ts';
import { limitedVoiceId } from '../host/voice/types.ts';
import { AZURE_PROVIDER_ID, VOICES, DEFAULT_VOICE } from '../host/voice/voices.ts';
import { normalizeAppearance, type Appearance } from '../shared/appearance.ts';
import { LOGO_URL } from '../shared/avatar.ts';
import { PET_DISPLAYS } from '../shared/config.ts';
import { ROUTE_SEGMENT } from '../shared/constants.ts';
import { DEFAULT_FONT, FONT_PRESETS } from '../shared/fonts.ts';
import { POWERCONTEXT_MEMORY_ID } from '../shared/memory.ts';
import { DEFAULT_PHYSICS } from '../shared/physics.ts';
import { DEFAULT_WEIGHTS } from '../shared/weights.ts';
import { aiScript } from './settings-page/script/ai.ts';
import { avatarScript } from './settings-page/script/avatar.ts';
import { bootScript } from './settings-page/script/boot.ts';
import { coreScript } from './settings-page/script/core.ts';
import { globalsScript } from './settings-page/script/globals.ts';
import { modelPickerScript } from './settings-page/script/model-picker.ts';
import { overlayScript } from './settings-page/script/overlay.ts';
import { petCardScript } from './settings-page/script/pet-card.ts';
import { petPackScript } from './settings-page/script/pet-pack.ts';
import { petsScript } from './settings-page/script/pets.ts';
import { overviewScript } from './settings-page/script/overview.ts';
import { dashScript } from './settings-page/script/dash.ts';
import { assistantScript } from './settings-page/script/assistant.ts';
import { memoryScript } from './settings-page/script/memory.ts';
import { historyScript } from './settings-page/script/history.ts';
import { mcpScript } from './settings-page/script/mcp.ts';
import { pluginHostScript } from './settings-page/script/plugin-host.ts';
import { autostartScript } from './settings-page/script/autostart.ts';
import { widgetsScript } from './settings-page/script/widgets.ts';
import { settingsPage } from './settings-page/chrome.ts';
import { settingsStyle } from './settings-page/style.ts';
import { configPathsFor } from './options.ts';

export { settingsPage, settingsStyle };

/**
 * 把持久化外观拼进设置页首屏：服务端直接输出 `<html data-appearance="…">`，
 * 避免脚本读到 /config 之前先按 classic 画一帧。
 *
 * 只接受 shared/appearance 的四个名字；缺省或脏值回退 classic（与设置页脚本同一口径）。
 *
 * @param value - 持久化配置里的原始值。
 * @returns 带首屏外观属性的 HTML。
 */
export function settingsPageWithAppearance(value: unknown): string {
  return settingsPage.replace(
    '<html lang="zh-CN">',
    `<html lang="zh-CN" data-appearance="${normalizeAppearance(value)}">`,
  );
}

/**
 * 读当前用户配置里的外观（只读用户层，缺省 classic）。
 *
 * 设置页由本机服务提供，读盘失败不能把页面变成 500：外观是纯展示字段，回退 classic 即可；
 * 真正的配置错误仍由设置页自己的 /config 读取与保存流程报告。
 *
 * @returns 当前生效的外观名。
 */
export function currentAppearance(): Appearance {
  try {
    const home = dshHomeDir();
    const paths = configPathsFor(PACKAGE_ROOT, home, currentPetDataDir(home));
    return normalizeAppearance(readUserConfig(paths)?.appearance);
  } catch {
    return 'classic';
  }
}

/** 头像长边上限：与 client/settings/avatar-upload.ts 的 AVATAR_MAX_SIDE 对齐；页面脚本 import 不到，由测试钉住。 */
export const AVATAR_MAX_SIDE_PX = 512;

/** 整页脚本：公共层 + 控件 + 头像 + 宠物/全局/AI 三个面板 + 仪表盘/集成 + 模型选择 + 启动。 */
export const settingsScript = [
  '(function () {',
  coreScript(ROUTE_SEGMENT, {
    voices: VOICES.map((voice) => ({
      id: limitedVoiceId(AZURE_PROVIDER_ID, voice.id),
      name: voice.name,
      tag: voice.tag,
      provider: AZURE_PROVIDER_NAME,
    })),
    defaultVoice: limitedVoiceId(AZURE_PROVIDER_ID, DEFAULT_VOICE),
    fonts: FONT_PRESETS.map((preset) => preset.id),
    displays: PET_DISPLAYS,
    corners: [...CORNER_SET],
    physics: DEFAULT_PHYSICS,
    font: DEFAULT_FONT,
    weights: DEFAULT_WEIGHTS,
    powerContextProviderId: POWERCONTEXT_MEMORY_ID,
  }),
  widgetsScript(),
  overlayScript(),
  avatarScript({ logoUrl: LOGO_URL, maxSide: AVATAR_MAX_SIDE_PX }),
  petCardScript(),
  petsScript(),
  petPackScript(),
  globalsScript(),
  modelPickerScript(),
  overviewScript(),
  dashScript(),
  assistantScript(),
  memoryScript(),
  historyScript(),
  mcpScript(),
  pluginHostScript(),
  autostartScript(),
  aiScript(),
  bootScript(),
  'boot();',
  '})();',
].join('\n');
