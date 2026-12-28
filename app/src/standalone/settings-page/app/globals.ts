/**
 * 全局字段的四组卡片（A1 迁移：`script/globals.ts`）。
 *
 * 同一份 `state.globals` 按 `PANEL-IA.md` 的归属分到四个分区：动作手感归「宠物」，
 * 通知/外观/语音/环境/高级归「设置」，模型与余额归「模型」，长期记忆归「记忆」。
 * 每张卡都是「读草稿 → 造控件 → 改草稿 + 置脏」的形状，只有点保存才写盘。
 * @module pet-xiaobai/src/standalone/settings-page/app/globals
 */

import {
  applyAppearance,
  applyScheme,
  boot,
  byId,
  callApi,
  FONT_IDS,
  make,
  markDirty,
  POWERCONTEXT_ID,
  setStatus,
  showToast,
  state,
  VOICES,
} from './core.ts';
import type { GlobalsDraft } from './drafts.ts';
import { confirmDialog } from './overlay.ts';
import { initDrafts, renderPetsPanel, renderSettingsSection } from './pets.ts';
import { foldCard } from './rows.ts';
import { buildSettingsExport, parseSettingsExport } from './transfer.ts';
import { button, clampNumber, fieldRow, numberField, selectField, textField, toggleRow } from './widgets.ts';

/** 改一个全局字段（草稿层；保存由 pets 的 savePets 统一提交）。 */
export function setGlobal<K extends keyof GlobalsDraft>(key: K, value: GlobalsDraft[K]): void {
  if (state.globals) state.globals[key] = value;
}

/** 当前草稿（各卡片用；调用方保证已经 `initDrafts` 过）。 */
function globals(): GlobalsDraft {
  const current = state.globals;
  if (!current) throw new Error('草稿还没初始化：先 initDrafts()');
  return current;
}

/** 字体草稿的已知键（其余键原样保留）。 */
interface FontDraft {
  family?: string;
  size?: number;
  followPet?: boolean;
  [key: string]: unknown;
}

/** 物理草稿的已知键（其余键原样保留）。 */
interface PhysicsDraftView {
  gravity?: number;
  restitution?: number;
  groundFriction?: number;
  throwPower?: number;
  ceilingBounce?: boolean;
  petCollision?: boolean;
  dragSpring?: boolean;
  flightTilt?: boolean;
  [key: string]: unknown;
}

/** 宠物分区：动作手感两张卡。 */
export function petAreaCards(): HTMLElement[] {
  return [motionCard(), physicsCard()];
}

/** 设置分区：外观、全局开关、公开网页、语音、字体、环境、高级。 */
export function settingsAreaCards(): HTMLElement[] {
  return [appearanceCard(), globalFlagsCard(), webCard(), voiceCard(), fontCard(), environmentCard(), advancedCard()];
}

/** 模型分区：对话上下文与余额。 */
export function modelAreaCards(): HTMLElement[] {
  return [modelCard(), balanceCard()];
}

/** 记忆分区：长期记忆配置。 */
export function memoryAreaCards(): HTMLElement[] {
  return [memoryCard()];
}

/**
 * 外观：四套主题一点即换（只改本页 `<html data-appearance>`，即时预览），
 * 「保存设置」后才写进 `main.appearance`——右键菜单与其它页面读的是同一个字段。
 */
export function appearanceCard(): HTMLElement {
  const g = globals();
  const current = g.appearance;
  const chips = boot.appearances.map((name) =>
    makeChip(boot.appearanceLabels[name] ?? name, name === current, () => {
      setGlobal('appearance', name);
      applyAppearance(name);
      markDirty(true);
      renderSettingsSection();
    }),
  );
  const currentScheme = g.scheme;
  const schemeChips = boot.schemes.map((name) =>
    makeChip(boot.schemeLabels[name] ?? name, name === currentScheme, () => {
      setGlobal('scheme', name);
      applyScheme(name);
      markDirty(true);
      renderSettingsSection();
    }),
  );
  return foldCard(
    '外观',
    '当前：' +
      (boot.appearanceLabels[current] ?? current) +
      ' · ' +
      (boot.schemeLabels[currentScheme] ?? currentScheme) +
      ' · 外观影响设置页与右键菜单；配色只影响设置页；选完点保存（或吸底保存条）持久化',
    [
      makeChipRow(chips),
      make('div', { class: 'field' }, [
        make('span', { class: 'fieldLabel', text: '配色模式' }),
        makeChipRow(schemeChips),
        makeHint(boot.schemeHints[currentScheme] ?? ''),
      ]),
      makeHint(boot.appearanceHints[current] ?? ''),
    ],
  );
}

/** 造一颗外观 chip（`aria-pressed` 决定高亮）。 */
function makeChip(text: string, pressed: boolean, onClick: () => void): HTMLButtonElement {
  const node = document.createElement('button');
  node.className = 'chip';
  node.type = 'button';
  node.textContent = text;
  node.setAttribute('aria-pressed', pressed ? 'true' : 'false');
  node.addEventListener('click', onClick);
  return node;
}

/** 一排 chip 的容器。 */
function makeChipRow(chips: HTMLButtonElement[]): HTMLElement {
  const row = document.createElement('div');
  row.className = 'chipRow';
  for (const chip of chips) row.append(chip);
  return row;
}

/** 一句说明（`fieldHint`）。 */
function makeHint(text: string): HTMLElement {
  const node = document.createElement('p');
  node.className = 'fieldHint';
  node.textContent = text;
  return node;
}

/** 全局开关：十个布尔项。 */
export function globalFlagsCard(): HTMLElement {
  const g = globals();
  return foldCard('全局开关', '10 个开关 · 对所有宠物生效；保存后立即写盘。', [
    toggleRow(
      'g-notify',
      '系统通知',
      '对话完成、生成失败、权限申请等事件弹出系统通知。',
      g.notificationsEnabled,
      (value) => setGlobal('notificationsEnabled', value),
    ),
    toggleRow(
      'g-notify-focused',
      '前台聚焦时也提醒',
      '开着本页、窗口在前台时照样弹通知、照样播报工作状态语音。默认关闭。',
      g.notifyWhenFocused,
      (value) => setGlobal('notifyWhenFocused', value),
    ),
    toggleRow('g-click', '点击音效', '点击宠物时播放内置音效。', g.clickSoundEnabled, (value) =>
      setGlobal('clickSoundEnabled', value),
    ),
    toggleRow(
      'g-name-tip',
      '悬浮显示名字',
      '鼠标移到宠物身上时弹出名字提示；关掉后只留宠物本体。',
      g.nameTooltipEnabled,
      (value) => setGlobal('nameTooltipEnabled', value),
    ),
    toggleRow(
      'g-auto-silent',
      '自动化任务静默',
      '定时任务触发的轮次完全静默：不显示工作状态、不播报、不弹通知；手动消息不受影响。',
      g.automationSilent,
      (value) => setGlobal('automationSilent', value),
    ),
    toggleRow('g-whisper-image', '碎碎念配图', '碎碎念时允许模型挑一张表情包。', g.whisperImageEnabled, (value) =>
      setGlobal('whisperImageEnabled', value),
    ),
    toggleRow('g-chat-image', '对话配图', '对话时把表情包清单交给模型按语境选图。', g.chatImageEnabled, (value) =>
      setGlobal('chatImageEnabled', value),
    ),
    toggleRow('g-chat-anim', '对话动作联动', '对话时让模型挑一个动作当场表演。', g.chatAnimationEnabled, (value) =>
      setGlobal('chatAnimationEnabled', value),
    ),
    toggleRow(
      'g-confine',
      '锁定在当前屏幕',
      '抛掷与自主漫游只在当前所在的这块屏幕里活动。',
      g.confineToScreen,
      (value) => setGlobal('confineToScreen', value),
    ),
    toggleRow('g-tray', '系统托盘图标', '桌面模式常驻托盘；关掉后只能从任务栏找回。', g.trayEnabled, (value) =>
      setGlobal('trayEnabled', value),
    ),
  ]);
}

/** 环境与定位：城市手填 + 「检测」回填。 */
export function environmentCard(): HTMLElement {
  const g = globals();
  const feedback = makeHint('');
  feedback.hidden = true;
  const show = (text: string): void => {
    feedback.textContent = text;
    feedback.hidden = false;
  };
  const input = document.createElement('input');
  input.type = 'text';
  input.id = 'g-env-city';
  input.value = g.environmentCity || '';
  input.placeholder = '留空 = 自动定位';
  input.addEventListener('input', () => {
    setGlobal('environmentCity', input.value);
    markDirty(true);
    feedback.hidden = true;
  });
  // 检测走宿主已有的环境查询（不带 pet = 纯查询，不点亮气泡），把 IP 定位结果回填。
  // 必带 fresh=1：不带就会读到 10 分钟内的缓存定位，用户点了检测却拿到旧城市。
  // 必带 ip=1：不带就会把配置里已填的城市原样回显，检测按钮等于没作用。
  // 回填后不自动保存——用户可能还要改，统一走页面底部的保存。
  const detect = button('检测', () => {
    detect.textContent = '检测中…';
    detect.disabled = true;
    callApi<{ city?: unknown }>('POST', '/environment?fresh=1&ip=1')
      .then((facts) => {
        if (!facts || typeof facts.city !== 'string' || !facts.city) {
          show('宿主没有返回城市（IP 定位失败），请手动填写。');
          return;
        }
        input.value = facts.city;
        setGlobal('environmentCity', facts.city);
        markDirty(true);
        show('已填入：' + facts.city + '（点保存生效）');
      })
      .catch((error: unknown) => show('检测失败：' + (error instanceof Error ? error.message : String(error))))
      .finally(() => {
        detect.textContent = '检测';
        detect.disabled = false;
      });
  });
  const inputRow = document.createElement('div');
  inputRow.className = 'row';
  inputRow.append(input, detect);
  return foldCard('环境与定位', '天气查哪座城市。留空 = 按出口 IP 自动定位；填了城市名就按它查。', [
    fieldRow('g-env-city', '城市', inputRow, '填城市名即可，「扬州」和「扬州市」都行。'),
    feedback,
  ]);
}

/** 语音：四类开关 + 音色 + 识别实现。 */
export function voiceCard(): HTMLElement {
  const g = globals();
  const options = Array.isArray(state.voiceOptions)
    ? (state.voiceOptions as { id: string; name?: string; tag?: string }[])
    : null;
  // 运行时目录优先：宿主要注册了 Edge / DeepSeek 就都列出来；拉不到回落构建期的内置清单
  const voices =
    options && options.length > 0
      ? options
      : VOICES.map((voice) => ({ id: voice.id, name: voice.name, tag: voice.tag, provider: voice.provider }));
  // 独立模式没有 DSH 宿主：「DSH 语音插件」在这里永远不可用，不把它列进选项里。
  // 配置里还存着它时按「未选择」显示——不悄悄改写已保存的值，也不让一个死选项装成能用。
  const providers = Array.isArray(state.speechProviders)
    ? (state.speechProviders as { id: string; name: string }[]).filter(
        (item) => !boot.hiddenSpeechIds.includes(item.id),
      )
    : [];
  const speechOptions = providers.map((item) => ({ value: item.id, label: item.name }));
  if (speechOptions.length === 0) speechOptions.push({ value: '', label: '（没有可用的识别实现）' });
  else speechOptions.unshift({ value: '', label: '未选择' });
  const speechSelected = providers.some((item) => item.id === g.speechProvider) ? g.speechProvider : '';
  return foldCard('语音', '四类语音各一个开关，互不从属；音色、识别实现与音量共用。', [
    toggleRow('g-voice', '手动播报', '右键菜单与斜杠命令触发的碎碎念、对话回复念出来。', g.voiceEnabled, (value) =>
      setGlobal('voiceEnabled', value),
    ),
    selectField(
      'g-voice-name',
      '音色',
      g.voiceName,
      voices.map((voice) => ({
        value: voice.id,
        label: voice.name + (voice.tag ? ' · ' + voice.tag : ''),
        group: 'provider' in voice ? String(voice.provider) : undefined,
      })),
      (value) => setGlobal('voiceName', value),
    ),
    numberField(
      'g-voice-volume',
      '音量（0–1）',
      g.voiceVolume,
      (value) => setGlobal('voiceVolume', clampNumber(value, 0, 1, 1)),
      {
        min: 0,
        max: 1,
        step: 0.05,
      },
    ),
    toggleRow('g-voice-whisper', '周期碎碎念也念出来', '定时生成的那句碎碎念念出来。', g.voiceWhisperEnabled, (value) =>
      setGlobal('voiceWhisperEnabled', value),
    ),
    toggleRow('g-voice-todo', '待办提醒也念出来', '到点的待办提醒念出来。', g.voiceTodoEnabled, (value) =>
      setGlobal('voiceTodoEnabled', value),
    ),
    toggleRow(
      'g-voice-notify',
      '通知播报',
      '任务完成、出错、等你确认时念一句配置的工作状态文案；页面被藏起来也照样念。',
      g.voiceNotifyEnabled,
      (value) => setGlobal('voiceNotifyEnabled', value),
    ),
    selectField(
      'g-speech-provider',
      '语音识别',
      speechSelected,
      speechOptions,
      (value) => setGlobal('speechProvider', value),
      '按住录音后交给哪个实现转写。独立模式只有内置识别（Azure / DeepSeek 语音，各需自己的密钥）；DSH 插件里的识别只在 DSH 内可用，所以不列在这里。',
    ),
  ]);
}

/** 余额：用哪家服务商查余额（空串 = 跟随当前对话服务商）。 */
export function balanceCard(): HTMLElement {
  const g = globals();
  const providers = Array.isArray(state.balanceProviders)
    ? (state.balanceProviders as { id: string; name: string }[])
    : [];
  // 「跟随」是空值选项：它就是默认，所以这张卡没有单独的「恢复默认」
  const options = [{ value: '', label: '跟随当前对话服务商' }].concat(
    providers.map((item) => ({ value: item.id, label: item.name })),
  );
  return foldCard('余额', '查余额用哪个服务商。默认跟随当前对话服务商，用同一家的密钥。', [
    selectField(
      'g-balance-provider',
      '余额服务商',
      g.balanceProvider,
      options,
      (value) => setGlobal('balanceProvider', value),
      '指定某一家时改用那一栏已保存的密钥；选项来自已注册的服务商，装了第三方余额插件才会出现更多。',
    ),
  ]);
}

/** 字体与笔记面板大小。 */
export function fontCard(): HTMLElement {
  const g = globals();
  const font = g.font as FontDraft;
  return foldCard('外观与字体', '气泡、悬浮提示与对话窗共用的字体。', [
    selectField(
      'g-font-family',
      '字体',
      String(font.family ?? ''),
      FONT_IDS.map((id) => ({ value: id, label: id })),
      (value) => {
        g.font = { ...font, family: value };
      },
    ),
    numberField(
      'g-font-size',
      '字号（px）',
      Number(font.size ?? 0),
      (value) => {
        g.font = { ...font, size: clampNumber(value, 4, 200, 21) };
      },
      { min: 4, max: 200, step: 1, hint: '只影响气泡与悬浮提示，对话窗字号不变。' },
    ),
    toggleRow(
      'g-font-follow',
      '字号随宠物大小缩放',
      '关掉后恒为上面的字号，不随窗口尺寸变化。',
      font.followPet !== false,
      (value) => {
        g.font = { ...font, followPet: value };
      },
    ),
    // 笔记面板大小：三档预设，只改面板的宽与高（一屏多读几行），不改文字大小。
    selectField(
      'g-note-scale',
      '笔记面板大小',
      String(g.notePanelScale),
      [
        { value: '0.85', label: '紧凑' },
        { value: '1', label: '标准' },
        { value: '1.25', label: '宽松' },
      ],
      (value) => setGlobal('notePanelScale', Number(value)),
      '只改面板的宽与高（一屏多读几行），文字大小仍由上面的字号决定；不影响气泡与待办面板。',
    ),
  ]);
}

/** 拖拽与抛掷手感。 */
export function physicsCard(): HTMLElement {
  const g = globals();
  const physics = g.physics as PhysicsDraftView;
  const set = (patch: PhysicsDraftView): void => {
    g.physics = { ...physics, ...patch };
  };
  return foldCard('拖拽与抛掷手感', '所有宠物共用；数值改动保存后生效。', [
    makeGrid([
      numberField(
        'g-gravity',
        '重力加速度（px/s²）',
        Number(physics.gravity ?? 0),
        (value) => set({ gravity: clampNumber(value, 0, 10000, 1400) }),
        { min: 0, max: 10000, step: 10 },
      ),
      numberField(
        'g-restitution',
        '碰壁弹性（0–1）',
        Number(physics.restitution ?? 0),
        (value) => set({ restitution: clampNumber(value, 0, 1, 0.78) }),
        { min: 0, max: 1, step: 0.01 },
      ),
    ]),
    makeGrid([
      numberField(
        'g-friction',
        '接触面摩擦（/s）',
        Number(physics.groundFriction ?? 0),
        (value) => set({ groundFriction: clampNumber(value, 0, 30, 2.5) }),
        { min: 0, max: 30, step: 0.1 },
      ),
      numberField(
        'g-power',
        '总力度',
        Number(physics.throwPower ?? 0),
        (value) => set({ throwPower: clampNumber(value, 0.1, 5, 1) }),
        { min: 0.1, max: 5, step: 0.1 },
      ),
    ]),
    toggleRow(
      'g-ceiling',
      '顶部反弹',
      '关掉后上方没有边界，抛掷可以飞出屏幕顶部。',
      physics.ceilingBounce !== false,
      (value) => set({ ceilingBounce: value }),
    ),
    toggleRow(
      'g-collide',
      '宠物互相碰撞',
      '飞行中的宠物撞到其它宠物时按动量弹开。',
      physics.petCollision !== false,
      (value) => set({ petCollision: value }),
    ),
    toggleRow(
      'g-spring',
      '弹簧跟手',
      '开（默认）= 拖拽时用弹簧追指针，有一点延迟、手感柔和；关 = 刚性实时跟随，宠物直接贴住鼠标。不影响甩出力度。',
      physics.dragSpring !== false,
      (value) => set({ dragSpring: value }),
    ),
    toggleRow(
      'g-tilt',
      '飞行倾斜',
      '开（默认）= 甩出去后身体随速度方向倾斜，落地或静止后回正；关 = 身体始终直立。只改姿态，不改飞行轨迹。',
      physics.flightTilt !== false,
      (value) => set({ flightTilt: value }),
    ),
  ]);
}

/** 两列网格。 */
function makeGrid(kids: HTMLElement[]): HTMLElement {
  const grid = document.createElement('div');
  grid.className = 'grid2';
  for (const kid of kids) grid.append(kid);
  return grid;
}

/** 动作频率：待机 / 转向 / 移动可改，「随机动作」自动 = 100 − 其余三项。 */
export function motionCard(): HTMLElement {
  const g = globals();
  const weights = g.animationWeights;
  const actionId = 'g-motion-action';
  const actionValue = (): string => String(Math.max(0, 100 - weights.idle - weights.turn - weights.move));
  const syncAction = (): void => {
    const node = byId(actionId) as HTMLInputElement | null;
    if (node) node.value = actionValue();
  };
  const weightField = (key: 'idle' | 'turn' | 'move', label: string): HTMLElement =>
    numberField(
      'g-motion-' + key,
      label,
      weights[key],
      (value) => {
        const others = weights.idle + weights.turn + weights.move - weights[key];
        const max = Math.max(0, 100 - others);
        weights[key] = Math.round(Math.min(Math.max(value, 0), max));
        syncAction();
      },
      { min: 0, max: 100, step: 1 },
    );
  return foldCard(
    '动作频率',
    '四个框：待机 / 转向 / 移动可改，随机动作自动算（= 100 − 其余三项）。所有宠物共用；pet pack 可在自己种类文件里覆盖。',
    [
      makeGrid([
        weightField('idle', '待机（%）'),
        weightField('turn', '转向（%）'),
        weightField('move', '移动（%）'),
        numberField(actionId, '随机动作（%，自动）', Number(actionValue()), () => undefined, {
          min: 0,
          max: 100,
          step: 1,
          readOnly: true,
        }),
      ]),
    ],
  );
}

/** 模型分区：对话上下文轮数与配图上限。 */
export function modelCard(): HTMLElement {
  const g = globals();
  return foldCard('对话上下文', '服务商、密钥与模型在同分区下面的「模型连接」里改；这里管对话保留多少上下文。', [
    makeGrid([
      numberField(
        'g-memory',
        '对话记忆轮数',
        g.chatMemoryRounds,
        (value) => setGlobal('chatMemoryRounds', Math.round(clampNumber(value, 0, 100, 0))),
        {
          min: 0,
          max: 100,
          step: 1,
          hint: '0 表示不带历史。',
        },
      ),
      numberField(
        'g-image-limit',
        '配图张数上限',
        g.chatImageLimit,
        (value) => setGlobal('chatImageLimit', Math.round(clampNumber(value, 0, 50, 0))),
        {
          min: 0,
          max: 50,
          step: 1,
          hint: '0 表示不限制。',
        },
      ),
    ]),
  ]);
}

/** 长期记忆：实现选择 + PowerContext 专属参数（切走时整块隐藏）。 */
export function memoryCard(): HTMLElement {
  const g = globals();
  const providers = Array.isArray(state.memoryProviders)
    ? (state.memoryProviders as { id: string; name: string }[])
    : [];
  const isPowerContext = g.memory.provider === POWERCONTEXT_ID;
  // PowerContext 的参数只属于它：选中别家时整块隐藏。用 hidden 切换而不是整卡重渲染——
  // 重渲染会把正在输入的光标位置丢掉。
  const details = makeGrid([
    textField(
      'g-pc-endpoint',
      'PowerContext 地址',
      g.memory.powercontext.endpoint,
      (value) => {
        g.memory.powercontext = { ...g.memory.powercontext, endpoint: value };
      },
      { hint: '本机 PowerContext 服务的根地址，例如 http://127.0.0.1:8000。' },
    ),
    textField(
      'g-pc-token',
      '访问令牌',
      g.memory.powercontext.token,
      (value) => {
        g.memory.powercontext = { ...g.memory.powercontext, token: value };
      },
      { secret: true, hint: '服务端没开认证时留空。令牌只存在本机配置里，不进日志。' },
    ),
  ]);
  details.hidden = !isPowerContext;
  const optimizeBox = document.createElement('div');
  optimizeBox.hidden = !isPowerContext;
  optimizeBox.append(
    toggleRow(
      'g-pc-optimize',
      '查询优化',
      '开启后用模型把这句话改写成检索查询，并带上最近两轮还原指代。默认关闭：指代通常指向刚说过的话，那些轮次本来就在对话历史里。',
      g.memory.powercontext.optimizeQuery,
      (value) => {
        g.memory.powercontext = { ...g.memory.powercontext, optimizeQuery: value };
      },
    ),
  );
  return foldCard('长期记忆', '对话时用哪个记忆实现；下面的地址、令牌与开关只属于 PowerContext。', [
    selectField(
      'g-memory-provider',
      '记忆实现',
      g.memory.provider,
      providers.map((item) => ({ value: item.id, label: item.name })),
      (value) => {
        g.memory.provider = value;
        const show = value === POWERCONTEXT_ID;
        details.hidden = !show;
        optimizeBox.hidden = !show;
      },
      '对话时用哪个记忆实现。内置的只带最近若干轮历史；装了第三方记忆插件才会出现更多选项，找不到对应实现时回落内置。',
    ),
    details,
    optimizeBox,
  ]);
}

/** 落盘位置清单（读 `/config/meta`）。 */
export function pathRows(): HTMLElement[] {
  const meta = (state.meta ?? {}) as Record<string, unknown>;
  const rows: HTMLElement[] = [];
  const pairs: [string, unknown][] = [
    ['用户配置', meta.user],
    ['内置默认', meta.default],
    ['动画配置', meta.animations],
    ['表情包', meta.memes],
    ['待办数据', meta.todos],
    ['日志', meta.logs],
  ];
  for (const [label, value] of pairs) {
    if (!value) continue;
    rows.push(makePathRow(label, String(value), String(value)));
  }
  if (Array.isArray(meta.storage)) {
    for (const item of meta.storage as { path?: unknown; exists?: boolean }[]) {
      if (!item || !item.path) continue;
      rows.push(makePathRow(item.exists === false ? '未生成' : '已存在', String(item.path), String(item.path)));
    }
  }
  return rows.length ? rows : [makeEmpty('读不到落盘位置信息。')];
}

/** 一行路径。 */
function makePathRow(key: string, text: string, title: string): HTMLElement {
  const row = document.createElement('div');
  row.className = 'pathRow';
  const keyNode = document.createElement('span');
  keyNode.className = 'pathKey';
  keyNode.textContent = key;
  const value = document.createElement('span');
  value.className = 'pathValue';
  value.textContent = text;
  value.title = title;
  row.append(keyNode, value);
  return row;
}

/** 一句空态。 */
function makeEmpty(text: string): HTMLElement {
  const node = document.createElement('p');
  node.className = 'empty';
  node.textContent = text;
  return node;
}

/** 导出界面与全局偏好（不含密钥 / 宠物 / MCP / 记忆令牌）。 */
export function exportSettingsToFile(): void {
  const g = state.globals;
  if (!g) {
    showToast('当前没有可导出的设置', 'error');
    return;
  }
  try {
    const blob = new Blob([buildSettingsExport(g)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = make('a', { href: url, download: 'pet-xiaobai-settings.json' });
    document.body.append(link);
    link.click();
    link.remove();
    globalThis.setTimeout(() => URL.revokeObjectURL(url), 1500);
    showToast('已导出界面设置（不含密钥、宠物与 MCP）', 'ok');
  } catch {
    showToast('导出失败：当前环境不支持下载文件', 'error');
  }
}

/**
 * 把导入的 JSON 应用到当前草稿（不写盘）。识别失败给出中文原因；成功后由用户核对再保存。
 *
 * @param text - 导入文件原文。
 * @returns 是否成功应用到草稿。
 */
export function importSettingsFromText(text: string): boolean {
  const parsed = parseSettingsExport(text);
  const status = byId('settings-status');
  if (!parsed.ok) {
    setStatus(status, parsed.message, 'error');
    showToast(parsed.message, 'error');
    return false;
  }
  const g = state.globals;
  if (!g) {
    const message = '配置还没读完，暂时不能导入设置';
    setStatus(status, message, 'error');
    showToast(message, 'error');
    return false;
  }
  Object.assign(g, parsed.values);
  applyAppearance(g.appearance);
  applyScheme(g.scheme);
  markDirty(true);
  renderPetsPanel();
  const message = '已导入界面设置，核对后点保存生效。';
  setStatus(status, message, 'ok');
  showToast(message, 'ok');
  return true;
}

/** 选一个 JSON 文件并导入（文件读取失败给 toast）。 */
export function pickSettingsImportFile(): void {
  const input = make('input', { type: 'file', accept: 'application/json,.json', hidden: true });
  input.addEventListener('change', () => {
    const file = (input as HTMLInputElement).files?.[0];
    if (!file) {
      input.remove();
      return;
    }
    void file
      .text()
      .then((text) => {
        importSettingsFromText(text);
        input.remove();
      })
      .catch(() => {
        showToast('读取导入文件失败', 'error');
        input.remove();
      });
  });
  document.body.append(input);
  input.click();
}

/** 高级：落盘位置 + 「用内置默认覆盖用户配置」+ 设置导入导出。 */
export function advancedCard(): HTMLElement {
  const box = document.createElement('div');
  for (const row of pathRows()) box.append(row);
  const action = document.createElement('div');
  action.className = 'testRow';
  action.append(button('用内置默认覆盖用户配置', syncFromDefault));
  const transfer = document.createElement('div');
  transfer.className = 'testRow';
  transfer.append(
    button('导出设置', exportSettingsToFile),
    button('导入设置', pickSettingsImportFile),
    make('span', { class: 'fieldHint', text: '仅界面与全局偏好；不含密钥、宠物与 MCP' }),
  );
  return foldCard(
    '高级',
    '手改配置文件时可以从这里找到位置；「同步」会用内置默认覆盖用户配置；导入导出只含界面偏好。',
    [box, action, transfer],
  );
}

/**
 * 公开网页宠物：独立 `/web/*` 网关的开关、来源白名单与限额。
 *
 * 只写配置草稿；保存走统一的「保存设置」，开关 / 端口在独立模式重启后生效。
 * 这里不提供 MCP 或写接口的开关注——公开网关根本没有这些路由。
 */
export function webCard(): HTMLElement {
  const w = globals().web;
  const splitOrigins = (value: string): string[] =>
    value
      .split(/[\s,]+/)
      .map((one) => one.trim())
      .filter((one) => one !== '')
      .map((one) => {
        try {
          return new URL(one).origin;
        } catch {
          return one;
        }
      });
  return foldCard('公开网页宠物', '把桌宠挂到自己的网站上（独立 /web/* 网关；不暴露设置页与 MCP）。', [
    toggleRow(
      'g-web-enabled',
      '开启公开网页宠物网关',
      '只监听 127.0.0.1；通过反向代理暴露到 pet.你的域名。保存后重启独立模式生效。',
      w.enabled,
      (value) => {
        w.enabled = value;
      },
    ),
    numberField(
      'g-web-port',
      '公开网关端口',
      w.port,
      (value) => {
        w.port = clampNumber(value, 1, 65535, 7341);
      },
      { min: 1, max: 65535, step: 1, hint: '默认 7341；只绑回环，外面用 Caddy / nginx 反代。' },
    ),
    textField(
      'g-web-origins',
      '允许嵌入的网站来源',
      w.allowedOrigins.join(', '),
      (value) => {
        w.allowedOrigins = splitOrigins(value);
      },
      {
        maxLength: 2000,
        placeholder: 'https://www.soulcold.com, https://soulcold.com',
        hint: '逗号或换行分隔；同源页面不用填。只认 scheme + host，不带路径或通配符。',
      },
    ),
    numberField(
      'g-web-ttl',
      '访客会话有效期（分钟）',
      w.sessionTtlMin,
      (value) => {
        w.sessionTtlMin = clampNumber(value, 5, 10080, 1440);
      },
      { min: 5, max: 10080, step: 60 },
    ),
    numberField(
      'g-web-rounds',
      '每位访客保留对话轮数',
      w.historyRounds,
      (value) => {
        w.historyRounds = clampNumber(value, 0, 50, 10);
      },
      { min: 0, max: 50, step: 1 },
    ),
    numberField(
      'g-web-input',
      '单条消息字数上限',
      w.maxInputChars,
      (value) => {
        w.maxInputChars = clampNumber(value, 1, 8000, 2000);
      },
      { min: 1, max: 8000, step: 100 },
    ),
    numberField(
      'g-web-rate',
      '每个来源每分钟聊天上限',
      w.requestsPerMinute,
      (value) => {
        w.requestsPerMinute = clampNumber(value, 1, 600, 20);
      },
      { min: 1, max: 600, step: 5 },
    ),
    numberField(
      'g-web-day',
      '每位访客每天消息上限',
      w.messagesPerDay,
      (value) => {
        w.messagesPerDay = clampNumber(value, 1, 10000, 200);
      },
      { min: 1, max: 10000, step: 10 },
    ),
    toggleRow(
      'g-web-proxy',
      '信任反向代理头',
      '仅当网关只被 Caddy / nginx / Cloudflare Tunnel 访问时打开；用于 X-Forwarded-For 限流与 Secure cookie。',
      w.trustProxy,
      (value) => {
        w.trustProxy = value;
      },
    ),
    makeHint(
      '嵌入示例：script src="https://pet.你的域名/web/pet-widget.js" data-api="https://pet.你的域名" defer；设置保存后需重启独立模式才生效。',
    ),
  ]);
}

/** 用内置默认覆盖用户配置（先确认，再 POST /config，成功后重建草稿）。 */
export async function syncFromDefault(): Promise<void> {
  const confirmed = await confirmDialog({
    title: '用内置默认覆盖用户配置',
    text: '现有的用户配置会被整份替换，这个操作不能撤销。',
    confirmLabel: '覆盖',
    danger: true,
  });
  if (!confirmed) return;
  const status = byId('pet-status');
  setStatus(status, '正在同步…');
  try {
    const merged = await callApi<Parameters<typeof initDrafts>[0]>('POST', '/config');
    initDrafts(merged);
    markDirty(false);
    renderPetsPanel();
    setStatus(status, '已用内置默认覆盖用户配置。', 'ok');
  } catch (error) {
    setStatus(status, error instanceof Error ? error.message : String(error), 'error');
  }
}
