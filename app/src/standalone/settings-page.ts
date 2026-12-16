/**
 * 本机设置页的三份静态资源：HTML、CSS 与脚本。
 *
 * 只在本机回环上由 ./server 提供；不包含构建步骤，也不依赖外部 CDN。
 * 必须始终成立：脚本从地址片段读一次令牌后立刻清掉片段；页面不内联脚本与样式，
 * 以便 CSP 保持 default-src 'none'。
 * @module pet-xiaobai/src/standalone/settings-page
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readUserConfig } from '../host/config.ts';
import { CORNER_SET } from '../host/config/constants.ts';
import { dshHomeDir } from '../host/helper-process.ts';
import { DSH_SPEECH_PROVIDER_ID } from '../host/voice/builtin-dsh.ts';
import { currentPetDataDir } from '../host/pet-data-location.ts';
import { PACKAGE_ROOT } from '../host/paths.ts';
import { AZURE_PROVIDER_NAME } from '../host/voice/builtin-azure.ts';
import { limitedVoiceId } from '../host/voice/types.ts';
import { AZURE_PROVIDER_ID, VOICES, DEFAULT_VOICE } from '../host/voice/voices.ts';
import {
  APPEARANCE_HINTS,
  APPEARANCE_LABELS,
  APPEARANCES,
  normalizeAppearance,
  type Appearance,
} from '../shared/appearance.ts';
import { SCHEME_HINTS, SCHEME_LABELS, SCHEMES, normalizeScheme, type Scheme } from '../shared/scheme.ts';
import { LOGO_URL } from '../shared/avatar.ts';
import { PET_DISPLAYS } from '../shared/config.ts';
import { ROUTE_SEGMENT } from '../shared/constants.ts';
import { DEFAULT_FONT, FONT_PRESETS } from '../shared/fonts.ts';
import { POWERCONTEXT_MEMORY_ID } from '../shared/memory.ts';
import { DEFAULT_PHYSICS } from '../shared/physics.ts';
import { DEFAULT_WEIGHTS } from '../shared/weights.ts';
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
export function settingsPageWithAppearance(value: unknown, schemeValue?: unknown): string {
  return settingsPage.replace(
    '<html lang="zh-CN">',
    `<html lang="zh-CN" data-appearance="${normalizeAppearance(value)}" data-scheme-pref="${normalizeScheme(schemeValue)}">`,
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

/**
 * 读当前用户配置里的配色模式（只读用户层，缺省 light）。
 *
 * 与 appearance 一样，读盘失败回退默认；真正的配置错误留给页面自己的 /config 流程报告。
 *
 * @returns 当前配色模式（light / dark / system）。
 */
export function currentScheme(): Scheme {
  try {
    const home = dshHomeDir();
    const paths = configPathsFor(PACKAGE_ROOT, home, currentPetDataDir(home));
    return normalizeScheme(readUserConfig(paths)?.scheme);
  } catch {
    return 'light';
  }
}

/**
 * 首屏配色脚本：同步加载在 CSS 之前，把 `data-scheme-pref` 的 system 解析成实际的
 * `data-scheme=light|dark`，并监听系统 prefers-color-scheme 变化——避免先闪一帧浅色。
 * 纯静态脚本，不读配置、不联网、不依赖页面 DOM。
 */
export const schemeScript = `(function () {
  var root = document.documentElement;
  if (!root) return;
  function apply() {
    var pref = root.getAttribute('data-scheme-pref') || 'light';
    var dark = pref === 'dark';
    if (pref === 'system' && window.matchMedia) {
      dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    root.setAttribute('data-scheme', dark ? 'dark' : 'light');
  }
  apply();
  if (window.matchMedia) {
    var query = window.matchMedia('(prefers-color-scheme: dark)');
    if (query.addEventListener) query.addEventListener('change', apply);
    else if (query.addListener) query.addListener(apply);
  }
})();`;

/** 头像长边上限：与 client/settings/avatar-upload.ts 的 AVATAR_MAX_SIDE 对齐；页面脚本 import 不到，由测试钉住。 */
export const AVATAR_MAX_SIDE_PX = 512;

/**
 * 产物文件：`pnpm run bundle` 打的 `lib/settings.js`（A1 之后脚本不再是运行时拼字符串）。
 *
 * 候选两个：`PACKAGE_ROOT` 在源码态（`--experimental-strip-types` 跑单测）指到 `src/`，
 * 在产物态指到包根——两个都试一遍，别让「单测里读不到产物」变成一个假失败。
 */
function settingsBundlePath(): string {
  const candidates = [join(PACKAGE_ROOT, 'lib', 'settings.js'), join(PACKAGE_ROOT, '..', 'lib', 'settings.js')];
  return candidates.find((path) => existsSync(path)) ?? candidates[0]!;
}

/** 读一次产物并缓存：一个进程里构建产物不会变，不用每次请求都读盘。 */
let cachedScript: string | null = null;

/** 读 `lib/settings.js`；缺失时给出能照做的提示（测试与开发态先跑 `pnpm run bundle`）。 */
function readSettingsBundle(): string {
  if (cachedScript !== null) return cachedScript;
  try {
    cachedScript = readFileSync(settingsBundlePath(), 'utf8');
  } catch {
    throw new Error('缺少 lib/settings.js：先在 app/ 下跑 `pnpm run bundle`');
  }
  return cachedScript;
}

/**
 * 设置页「关于」的仓库地址：本项目 fork 的仓库。
 *
 * 不读 `package.json` 的 `repository`——那里是上游基线（PC2005-cloud/pet-xiaobai）的署名地址，
 * 不是这个分支自己的仓库；两者都不该混用。
 */
export const PROJECT_REPO_URL = 'https://github.com/yangxiaobai118/pet-xiaobai';

/** 发布页：关于卡的「检查更新」直接跳到最新 Release。 */
export const PROJECT_RELEASES_URL = PROJECT_REPO_URL + '/releases/latest';

/** package.json 里的版本（关于卡用；读不到就空串，页面自己回落）。 */
function packageVersion(): string {
  const candidates = [join(PACKAGE_ROOT, 'package.json'), join(PACKAGE_ROOT, '..', 'package.json')];
  for (const file of candidates) {
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown };
      if (typeof raw.version === 'string' && raw.version !== '') return raw.version;
    } catch {
      /* 换下一个候选路径 */
    }
  }
  return '';
}

/**
 * 启动数据前导：把服务端算好的常量交给页面脚本。
 *
 * A1 之前这些值是模板字符串插值；现在统一走 `window.__settingsBoot`，
 * 模块从那里读（见 `settings-page/app/core.ts` 的 `readBoot`）。
 */
export function settingsBootData(): string {
  const boot = {
    version: packageVersion(),
    repoUrl: PROJECT_REPO_URL,
    releasesUrl: PROJECT_RELEASES_URL,
    routePath: ROUTE_SEGMENT,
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
    logoUrl: LOGO_URL,
    avatarMaxSide: AVATAR_MAX_SIDE_PX,
    hiddenSpeechIds: [DSH_SPEECH_PROVIDER_ID],
    appearances: [...APPEARANCES],
    appearanceLabels: APPEARANCE_LABELS,
    appearanceHints: APPEARANCE_HINTS,
    schemes: [...SCHEMES],
    schemeLabels: SCHEME_LABELS,
    schemeHints: SCHEME_HINTS,
  };
  return 'window.__settingsBoot = ' + JSON.stringify(boot) + ';' + String.fromCharCode(10);
}

/** 整页脚本：启动数据前导 + 浏览器产物（`lib/settings.js`）。 */
export const settingsScript = settingsBootData() + readSettingsBundle();
