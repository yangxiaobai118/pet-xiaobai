/**
 * 模型字段的可手填下拉：输入框持有值，右侧箭头拉取候选并弹出菜单（A1 迁移：`script/model-picker.ts`）。
 *
 * 拉到的列表只留在内存，地址或协议一改就作废，避免拿 A 家的模型去配 B 家。
 * 与旧片段的差别只有一处：协议选择器不再靠页面级全局 `protocolSelect`，改成调用方注入
 * `protocolOf()`——去掉一个隐式全局，也让这个模块能单独测。
 * @module pet-xiaobai/src/standalone/settings-page/app/model-picker
 */

import { byId, markDirty, setStatus, TOKEN } from './core.ts';
import { chevron, openSelectMenu } from './overlay.ts';
import type { SelectOption } from './overlay.ts';

/** 模型列表端点（相对插件前缀）。 */
const AI_MODELS_URL = '/standalone-ai/models';

/** 上一次拉到的候选；null 表示还没拉过，需要先请求。 */
let modelOptions: SelectOption[] | null = null;

/** 候选的显示名：名字与 id 不同才带括号。 */
export function modelLabel(model: { id: string; name?: string }): string {
  return model.name && model.name !== model.id ? model.name + '（' + model.id + '）' : model.id;
}

/** 用已有候选弹菜单；把选中的 id 填进输入框。 */
export function openModelMenu(trigger: HTMLButtonElement): void {
  if (!modelOptions) return;
  const model = byId('model') as HTMLInputElement | null;
  if (!model) return;
  openSelectMenu(
    trigger,
    modelOptions,
    model.value.trim(),
    (picked) => {
      model.value = picked;
      markDirty(true, 'model');
      setStatus(byId('model-result'), '已填入模型名称，记得保存。', 'ok');
    },
    byId('model-combo'),
    // 上百个模型时手翻不现实：顶部给一个过滤框，输入即筛。
    '搜索模型 ID 或名称',
  );
}

/** 地址或协议变了：作废旧候选。 */
export function forgetModelOptions(): void {
  modelOptions = null;
  setStatus(byId('model-result'), '');
}

/**
 * 向端点请求模型列表，拿到就弹菜单。
 *
 * @param trigger - 触发按钮（请求期间禁用）。
 * @param protocolOf - 取当前协议（由 boot 注入；缺省 openai-compatible）。
 */
export async function fetchModelOptions(trigger: HTMLButtonElement, protocolOf: () => string): Promise<void> {
  const result = byId('model-result');
  trigger.disabled = true;
  setStatus(result, '正在向端点请求模型列表…');
  try {
    const baseUrl = byId('baseUrl') as HTMLInputElement | null;
    const apiKey = byId('apiKey') as HTMLInputElement | null;
    const response = await fetch(AI_MODELS_URL, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'X-Pet-Xiaobai-Token': TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        protocol: protocolOf() || 'openai-compatible',
        baseUrl: baseUrl ? baseUrl.value.trim() : '',
        apiKey: apiKey ? apiKey.value : '',
      }),
    });
    if (response.status === 403) throw new Error('打开凭据已失效。请从桌宠菜单重新打开设置。');
    const data: unknown = await response.json().catch(() => null);
    const record = (data ?? {}) as { ok?: unknown; message?: unknown; models?: unknown };
    if (!data) throw new Error('本机接口没有返回结果，请重试。');
    if (record.ok !== true) throw new Error(typeof record.message === 'string' ? record.message : '拉取失败');
    const models = Array.isArray(record.models) ? (record.models as { id: string; name?: string }[]) : [];
    if (models.length === 0) {
      setStatus(result, '端点没有返回任何模型，请手动填写。', 'error');
      return;
    }
    modelOptions = models.map((model) => ({ value: model.id, label: modelLabel(model) }));
    setStatus(result, '已拉取 ' + String(models.length) + ' 个模型，选中即可填入。', 'ok');
    openModelMenu(trigger);
  } catch (error) {
    setStatus(result, error instanceof Error ? error.message : String(error), 'error');
  } finally {
    trigger.disabled = false;
  }
}

/**
 * 接线：给触发按钮补箭头与点击行为，地址一改就作废候选。
 *
 * @param protocolOf - 取当前协议（由 boot 注入）。
 */
export function wireModelPicker(protocolOf: () => string): void {
  const toggle = byId('model-toggle') as HTMLButtonElement | null;
  if (!toggle) return;
  toggle.append(chevron());
  toggle.addEventListener('click', () => {
    if (modelOptions) openModelMenu(toggle);
    else void fetchModelOptions(toggle, protocolOf);
  });
  const baseUrl = byId('baseUrl') as HTMLInputElement | null;
  if (baseUrl) baseUrl.addEventListener('input', forgetModelOptions);
}
