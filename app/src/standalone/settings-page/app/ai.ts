/**
 * 「AI 服务商」面板：独立模式自己的模型接入配置（A1 迁移：`script/ai.ts`）。
 *
 * 服务商下拉决定对话走哪家；余额默认跟随它，可在「余额」卡里单独指定。
 * 选内置服务时协议、地址、模型按该家的 profile 回填，密钥与 profile 都按服务商分开保存，换服务不会覆盖别家。
 * 密钥只写不回显，请求一律带本次运行的访问令牌。
 *
 * 与旧片段的差别：协议下拉不再靠页面级全局变量，改成本模块的 `setProtocolSelect()` 注入；
 * 面板仍是「给 chrome 里静态表单接线」的形状（这块 UI 在 HTML 里）。
 * @module pet-xiaobai/src/standalone/settings-page/app/ai
 */

import { byId, hideKeyField, markDirty, mountKeyEye, setStatus, syncSaveBar, TOKEN } from './core.ts';
import { confirmDialog } from './overlay.ts';
import type { SelectHandle } from './overlay.ts';
import { forgetModelOptions, wireModelPicker } from './model-picker.ts';

const AI_SETTINGS_URL = '/standalone-ai/settings';
const AI_TEST_URL = '/standalone-ai/test';
const AI_BALANCE_URL = '/standalone-ai/balance';

/** 自定义服务商的固定 id：它没有余额接口。 */
export const CUSTOM_SERVICE_ID = 'custom';

/** 服务商目录里的一项。 */
export interface ServiceEntry {
  readonly id: string;
  readonly label: string;
  readonly keyName: string;
  readonly protocol?: string;
}

/** 某个服务商记住的接入参数。 */
export interface ServiceProfile {
  protocol: string;
  baseUrl: string;
  model: string;
}

/** `/standalone-ai/settings` 的响应实体（旧后端缺 profiles 时用平铺字段兜底）。 */
export interface AiSettings {
  services?: ServiceEntry[];
  savedKeys?: string[];
  profiles?: Record<string, ServiceProfile>;
  service?: string;
  protocol?: string;
  baseUrl?: string;
  model?: string;
  hasDeepseekKey?: boolean;
  hasAzureSpeechKey?: boolean;
  azureSpeechRegion?: string;
  brokenKeyFiles?: string[];
}

/** 服务商目录：首帧只放自定义，读到设置后整份替换成后端下发的目录。 */
let serviceCatalog: ServiceEntry[] = [
  { id: CUSTOM_SERVICE_ID, label: '自定义', keyName: 'CUSTOM_API_KEY', protocol: 'openai-compatible' },
];
/** 当前服务商，与下拉、密钥框标题、余额按钮同步。 */
let currentService = CUSTOM_SERVICE_ID;
/** 已保存密钥的键名，用于按服务显示「已保存」。 */
let savedKeys: string[] = [];
/** 每个服务商各自记住的 profile：协议、地址、模型。 */
let profilesByService: Record<string, ServiceProfile> = {};
/** 协议下拉（由 boot 在 chrome 里造好后注入）。 */
let protocolSelect: SelectHandle | null = null;
/** 服务商下拉（同上）。 */
let serviceSelect: SelectHandle | null = null;

/** 注入两个下拉句柄（boot 造好后调用；单测也可以直接塞假的）。 */
export function setAiSelects(next: { protocol?: SelectHandle | null; service?: SelectHandle | null }): void {
  if ('protocol' in next) protocolSelect = next.protocol ?? null;
  if ('service' in next) serviceSelect = next.service ?? null;
}

/** 当前服务商 id（余额卡与测试用）。 */
export function currentServiceId(): string {
  return currentService;
}

/** 取当前协议（模型下拉用）。 */
export function protocolOf(): string {
  return protocolSelect ? String(protocolSelect.getValue() || 'openai-compatible') : 'openai-compatible';
}

/** 调 AI 设置接口：403/429 换成能照做的文案，其余归到「设置未保存」。 */
export async function aiRequest(method: string, body?: unknown): Promise<AiSettings> {
  const response = await fetch(AI_SETTINGS_URL, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    headers: body
      ? { 'X-Pet-Xiaobai-Token': TOKEN, 'Content-Type': 'application/json' }
      : { 'X-Pet-Xiaobai-Token': TOKEN },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    if (response.status === 403) throw new Error('打开凭据已失效。请从桌宠菜单重新打开设置。');
    if (response.status === 429) throw new Error('保存过于频繁，请稍等一分钟再试。');
    throw new Error('设置未保存。请检查接口地址、模型名称与密钥，再重试。');
  }
  const data: unknown = await response.json().catch(() => null);
  return (data ?? {}) as AiSettings;
}

/** 按 id 取服务商条目；未知 id 回落到目录第一项。 */
export function serviceInfo(id: string): ServiceEntry {
  for (const entry of serviceCatalog) {
    if (entry.id === id) return entry;
  }
  return serviceCatalog[0] ?? { id: CUSTOM_SERVICE_ID, label: '自定义', keyName: 'CUSTOM_API_KEY' };
}

/** 取某个服务商的 profile；缺省给一份空白，避免首帧读到 undefined。 */
export function profileOf(id: string): ServiceProfile {
  const profile = profilesByService[id];
  if (profile && typeof profile === 'object') return profile;
  return { protocol: 'openai-compatible', baseUrl: '', model: '' };
}

/** 该服务商是否已保存过密钥。 */
export function hasSavedKey(id: string): boolean {
  return savedKeys.includes(serviceInfo(id).keyName);
}

/** 把该服务商的协议、地址、模型填进表单。 */
export function applyProfile(id: string): void {
  const profile = profileOf(id);
  protocolSelect?.setValue(String(profile.protocol || 'openai-compatible'));
  const baseUrl = byId('baseUrl') as HTMLInputElement | null;
  if (baseUrl) baseUrl.value = typeof profile.baseUrl === 'string' ? profile.baseUrl : '';
  const model = byId('model') as HTMLInputElement | null;
  if (model) model.value = typeof profile.model === 'string' ? profile.model : '';
}

/** 折叠时的摘要：服务商 · 模型 · 密钥状态（保存后仍然看得见当前用的是哪一家）。 */
function modelConnectHint(): string {
  const saved = hasSavedKey(currentService);
  const modelInput = byId('model') as HTMLInputElement | null;
  const model = modelInput?.value.trim() ?? '';
  return (
    serviceInfo(currentService).label + ' · ' + (model || '未选模型') + ' · ' + (saved ? '密钥已保存' : '尚未设置密钥')
  );
}

/** 刷新「模型连接」折叠卡的摘要。 */
export function updateModelConnectHint(): void {
  const hint = byId('model-connect-hint');
  if (hint) hint.textContent = modelConnectHint();
}

/** 把当前服务商的状态画进密钥框与余额按钮。 */
export function paintServiceState(): void {
  const label = byId('key-label');
  if (label) label.textContent = serviceInfo(currentService).label + ' API 密钥';
  const saved = hasSavedKey(currentService);
  const state = byId('key-state');
  if (state) state.textContent = saved ? '已保存 · 不回显' : '尚未设置';
  const actions = byId('key-actions');
  if (actions) actions.hidden = !saved;
  // 密钥框永远清空：留空表示保留该服务已保存的那把。
  const apiKey = byId('apiKey') as HTMLInputElement | null;
  if (apiKey) {
    apiKey.value = '';
    apiKey.disabled = false;
  }
  // 自定义服务商没有余额接口；内置服务用的就是它自己那把密钥。
  const balance = byId('balance-btn') as HTMLButtonElement | null;
  if (balance) balance.disabled = currentService === CUSTOM_SERVICE_ID;
  updateModelConnectHint();
}

/** 用读到的设置整份刷新面板。 */
export function populateAi(data: AiSettings): void {
  if (Array.isArray(data.services) && data.services.length) {
    serviceCatalog = data.services;
    serviceSelect?.setOptions(data.services.map((entry) => ({ value: entry.id, label: entry.label })));
  }
  savedKeys = Array.isArray(data.savedKeys) ? data.savedKeys : [];
  profilesByService = data.profiles && typeof data.profiles === 'object' ? data.profiles : {};
  currentService = typeof data.service === 'string' ? data.service : CUSTOM_SERVICE_ID;
  // 旧后端没有 profiles 时，用平铺字段补一份，面板行为不变。
  if (!profilesByService[currentService]) {
    profilesByService[currentService] = {
      protocol: data.protocol === 'anthropic' ? 'anthropic' : 'openai-compatible',
      baseUrl: typeof data.baseUrl === 'string' ? data.baseUrl : '',
      model: typeof data.model === 'string' ? data.model : '',
    };
  }
  serviceSelect?.setValue(currentService);
  applyProfile(currentService);
  paintServiceState();

  const deepseekState = byId('deepseek-key-state');
  if (deepseekState) deepseekState.textContent = data.hasDeepseekKey ? '已保存 · 不回显' : '尚未设置';
  const deepseekActions = byId('deepseek-key-actions');
  if (deepseekActions) deepseekActions.hidden = data.hasDeepseekKey !== true;
  const deepseekKey = byId('deepseekApiKey') as HTMLInputElement | null;
  if (deepseekKey) {
    deepseekKey.value = '';
    deepseekKey.disabled = false;
  }

  // Azure：区域不是秘密，直接回显；密钥只回状态。
  const azureState = byId('azure-key-state');
  if (azureState) azureState.textContent = data.hasAzureSpeechKey ? '已保存 · 不回显' : '尚未设置';
  const azureActions = byId('azure-key-actions');
  if (azureActions) azureActions.hidden = data.hasAzureSpeechKey !== true;
  const azureKey = byId('azureSpeechKey') as HTMLInputElement | null;
  if (azureKey) {
    azureKey.value = '';
    azureKey.disabled = false;
  }
  const azureRegion = byId('azureSpeechRegion') as HTMLInputElement | null;
  if (azureRegion) azureRegion.value = typeof data.azureSpeechRegion === 'string' ? data.azureSpeechRegion : '';

  // 旧密钥文件解不开时会被改名隔离（standalone-ai.json.broken-*）：在卡片顶部说清楚，
  // 否则用户只看到「还没有密钥」，会以为配置被应用清掉了。
  const broken = byId('key-broken');
  const brokenNames = Array.isArray(data.brokenKeyFiles) ? data.brokenKeyFiles.map(String) : [];
  const connectCard = byId('model-connect') as HTMLDetailsElement | null;
  if (connectCard && brokenNames.length > 0) connectCard.open = true;
  if (broken) {
    const names = brokenNames;
    broken.hidden = names.length === 0;
    broken.textContent =
      names.length === 0
        ? ''
        : '有 ' +
          String(names.length) +
          ' 个旧密钥文件解不开（' +
          names.join('、') +
          '）：多半是本机加密口令变了，内容无法恢复。请在下面重新填写密钥；这些文件已改名保留在数据目录，确认不需要可以手动删除。';
  }
}

/** 用户换了服务商：回填该家自己的协议/地址/模型，其余状态跟着走。 */
export function onServicePicked(id: string): void {
  currentService = id;
  applyProfile(id);
  // 上一家拉到过的候选不能拿去配这一家。
  forgetModelOptions();
  paintServiceState();
  const result = byId('balance-result');
  if (result) {
    result.className = 'status';
    result.textContent = '';
    result.dataset.ok = '';
    result.dataset.error = '';
  }
  markDirty(true, 'model');
}

/** 余额响应（三种 shape）。 */
export interface BalanceReply {
  ok?: boolean;
  reason?: string;
  message?: string;
  shape?: string;
  data?: {
    wallets?: { currency: string; total: string }[];
    total?: string | number;
    unit?: string;
    monthly?: string | number;
  };
}

/** 把余额结果翻成一行可读文案；失败一律说明原因，不显示伪造数字。 */
export function describeBalance(data: BalanceReply | null | undefined): string {
  if (!data || data.ok !== true) {
    if (data?.reason === 'credential-missing') return '缺少密钥：请先保存所选服务商的 API 密钥。';
    if (data?.reason === 'unsupported') return '该服务商不提供余额查询。';
    return data?.message ? '查询失败：' + data.message : '查询失败，请稍后重试。';
  }
  const payload = data.data ?? {};
  if (data.shape === 'money' && payload.wallets) {
    return payload.wallets.map((wallet) => wallet.currency + ' ' + wallet.total).join(' / ');
  }
  if (data.shape === 'points') return String(payload.total ?? '') + ' ' + String(payload.unit ?? '');
  if (data.shape === 'windows') return '月度已用 ' + String(payload.monthly ?? '') + '%';
  return '已取到余额数据。';
}

/** 余额查询按钮。 */
export function wireBalanceQuery(): void {
  const button = byId('balance-btn') as HTMLButtonElement | null;
  const result = byId('balance-result');
  if (!button || !result) return;
  button.addEventListener('click', async () => {
    button.disabled = true;
    result.className = 'status';
    result.dataset.ok = '';
    result.dataset.error = '';
    result.textContent = '正在查询余额…';
    try {
      const response = await fetch(AI_BALANCE_URL, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'X-Pet-Xiaobai-Token': TOKEN },
      });
      if (!response.ok) throw new Error('查询被拒绝（HTTP ' + String(response.status) + '）');
      const data = (await response.json()) as BalanceReply;
      const ok = data?.ok === true;
      if (ok) result.dataset.ok = 'true';
      else result.dataset.error = 'true';
      result.textContent = (ok ? '✓ ' : '✗ ') + describeBalance(data);
    } catch (error) {
      result.dataset.error = 'true';
      result.textContent = '✗ ' + (error instanceof Error ? error.message : String(error));
    } finally {
      button.disabled = currentService === CUSTOM_SERVICE_ID;
    }
  });
}

/** 删除「当前服务商」的密钥（带 service：用户可能刚切过来还没保存）。 */
export function wireKeyDelete(status: HTMLElement | null): void {
  byId('key-delete')?.addEventListener('click', async () => {
    const confirmed = await confirmDialog({
      title: '删除已保存的密钥',
      text: '只删除当前服务商的密钥；别家已保存的密钥不受影响。删除后桌宠将无法再用这家调用模型。',
      confirmLabel: '删除',
      danger: true,
    });
    if (!confirmed) return;
    setStatus(status, '正在删除密钥…');
    try {
      // 带上服务商：用户可能刚切过来还没保存，服务端要删的必须是他看到的那一家。
      populateAi(await aiRequest('POST', { service: currentService, clearKey: true }));
      setStatus(status, '已删除该服务商的密钥。', 'ok');
    } catch (error) {
      setStatus(status, error instanceof Error ? error.message : String(error), 'error');
    }
  });
}

/** 删除 DeepSeek 语音密钥。 */
export function wireDeepseekKeyDelete(status: HTMLElement | null): void {
  byId('deepseek-key-delete')?.addEventListener('click', async () => {
    const confirmed = await confirmDialog({
      title: '删除已保存的语音密钥',
      text: '删除后 DeepSeek 语音将不可用，直到重新填写密钥。',
      confirmLabel: '删除',
      danger: true,
    });
    if (!confirmed) return;
    setStatus(status, '正在删除语音密钥…');
    try {
      populateAi(await aiRequest('POST', { clearDeepseekKey: true }));
      setStatus(status, '已删除保存的语音密钥。', 'ok');
    } catch (error) {
      setStatus(status, error instanceof Error ? error.message : String(error), 'error');
    }
  });
}

/** 删除 Azure 语音密钥。 */
export function wireAzureKeyDelete(status: HTMLElement | null): void {
  byId('azure-key-delete')?.addEventListener('click', async () => {
    const confirmed = await confirmDialog({
      title: '删除已保存的 Azure 密钥',
      text: '删除后 azure/ 音色将不可用，直到重新填写密钥。区域设置不受影响。',
      confirmLabel: '删除',
      danger: true,
    });
    if (!confirmed) return;
    setStatus(status, '正在删除 Azure 密钥…');
    try {
      populateAi(await aiRequest('POST', { clearAzureSpeechKey: true }));
      setStatus(status, '已删除保存的 Azure 密钥。', 'ok');
    } catch (error) {
      setStatus(status, error instanceof Error ? error.message : String(error), 'error');
    }
  });
}

/** 「测试连接」按钮。 */
export function wireTest(testBtn: HTMLButtonElement | null, testResult: HTMLElement | null): void {
  if (!testBtn || !testResult) return;
  testBtn.addEventListener('click', async () => {
    testBtn.disabled = true;
    testResult.className = 'status';
    testResult.textContent = '正在测试连接，请稍候…';
    const input = {
      protocol: protocolOf(),
      baseUrl: (byId('baseUrl') as HTMLInputElement | null)?.value.trim() ?? '',
      model: (byId('model') as HTMLInputElement | null)?.value.trim() ?? '',
      apiKey: (byId('apiKey') as HTMLInputElement | null)?.value.trim() ?? '',
    };
    try {
      const response = await fetch(AI_TEST_URL, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'X-Pet-Xiaobai-Token': TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const data = (await response.json()) as { ok?: boolean; message?: string; reply?: string; error?: string };
      testResult.className = 'status';
      if (data.ok) {
        testResult.dataset.ok = 'true';
        testResult.textContent = '✓ ' + String(data.message ?? '');
        if (data.reply) testResult.textContent += '；回复：' + data.reply;
      } else {
        testResult.dataset.error = 'true';
        testResult.textContent = '✗ ' + String(data.message ?? data.error ?? '测试失败');
      }
    } catch (error) {
      testResult.className = 'status';
      testResult.dataset.error = 'true';
      testResult.textContent = '✗ 请求异常：' + (error instanceof Error ? error.message : String(error));
    } finally {
      testBtn.disabled = false;
    }
  });
}

/** 保存表单：只提交当前服务商这一栏。 */
export function wireSave(
  form: HTMLFormElement | null,
  save: HTMLButtonElement | null,
  status: HTMLElement | null,
): void {
  if (!form || !save) return;
  // 模型表单是独立草稿（/standalone-ai/settings）：任何输入 / 下拉变化都算 model 脏。
  form.addEventListener('input', () => {
    markDirty(true, 'model');
    updateModelConnectHint();
  });
  form.addEventListener('change', () => {
    markDirty(true, 'model');
    updateModelConnectHint();
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    save.disabled = true;
    setStatus(status, '正在保存到本机…');
    // 只提交当前服务商这一栏：别家的密钥与 profile 原样留在配置里。
    const keys: Record<string, string> = {};
    const apiKey = byId('apiKey') as HTMLInputElement | null;
    const typed = apiKey?.value ?? '';
    if (typed) keys[serviceInfo(currentService).keyName] = typed;
    const profiles: Record<string, ServiceProfile> = {};
    profiles[currentService] = {
      protocol: protocolOf(),
      baseUrl: (byId('baseUrl') as HTMLInputElement | null)?.value.trim() ?? '',
      model: (byId('model') as HTMLInputElement | null)?.value.trim() ?? '',
    };
    const input = {
      service: currentService,
      keys,
      profiles,
      deepseekApiKey: (byId('deepseekApiKey') as HTMLInputElement | null)?.value ?? '',
      // 空串表示「这次没填」，服务端保留原值；区域同理。
      azureSpeechKey: (byId('azureSpeechKey') as HTMLInputElement | null)?.value ?? '',
      azureSpeechRegion: (byId('azureSpeechRegion') as HTMLInputElement | null)?.value.trim() ?? '',
    };
    if (apiKey) apiKey.value = '';
    const deepseekKey = byId('deepseekApiKey') as HTMLInputElement | null;
    if (deepseekKey) deepseekKey.value = '';
    const azureKey = byId('azureSpeechKey') as HTMLInputElement | null;
    if (azureKey) azureKey.value = '';
    // 保存完把三个密码框收回掩码状态：明文不该留在页面上（截图 / 投屏都会带上）。
    hideKeyField('apiKey', 'apiKey-eye');
    hideKeyField('deepseekApiKey', 'deepseekApiKey-eye');
    hideKeyField('azureSpeechKey', 'azureSpeechKey-eye');
    try {
      populateAi(await aiRequest('POST', input));
      markDirty(false, 'model');
      setStatus(status, '已保存模型设置。', 'ok');
    } catch (error) {
      setStatus(status, error instanceof Error ? error.message : String(error), 'error');
    } finally {
      // 成功时已经 markDirty(false)（会一并置灰）；失败时草稿仍脏，这里把它重新点亮。
      syncSaveBar();
    }
  });
}

/** 接线整个 AI 面板（boot 调用一次）。 */
export function wireAiPanel(): void {
  wireModelPicker(protocolOf);
  const status = byId('status');
  // 三个密钥框的眼睛：只切换正在输入的那串字符的可见性，已保存的密钥仍然不回显。
  mountKeyEye('apiKey', 'apiKey-eye');
  mountKeyEye('deepseekApiKey', 'deepseekApiKey-eye');
  mountKeyEye('azureSpeechKey', 'azureSpeechKey-eye');
  wireKeyDelete(status);
  wireDeepseekKeyDelete(status);
  wireAzureKeyDelete(status);
  wireTest(byId('test-btn') as HTMLButtonElement | null, byId('test-result'));
  wireBalanceQuery();
  const form = byId('settings');
  wireSave(form as HTMLFormElement | null, byId('save') as HTMLButtonElement | null, status);
}
