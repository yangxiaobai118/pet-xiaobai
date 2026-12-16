/**
 * 设置页界面偏好（记住上次分区）的浏览器侧客户端。
 *
 * 地址不走 core 的 API 前缀：`/standalone-ai/prefs` 是设置页壳自己的路由，不在插件前缀下。
 * 失败一律静默：偏好只是便利，不能拦住页面加载或切页签。
 * @module pet-xiaobai/src/standalone/settings-page/app/prefs
 */
import { TOKEN } from './core.ts';

const PREFS_URL = '/standalone-ai/prefs';

function headers(json: boolean): Record<string, string> {
  return json ? { 'X-Pet-Xiaobai-Token': TOKEN, 'Content-Type': 'application/json' } : { 'X-Pet-Xiaobai-Token': TOKEN };
}

/** 读上次记住的分区；读不到（首次打开、网络失败、旧后端没有此路由）一律回空串。 */
export async function fetchSettingsTab(): Promise<string> {
  if (typeof fetch !== 'function') return '';
  try {
    const response = await fetch(PREFS_URL, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: headers(false),
    });
    if (!response.ok) return '';
    const data = (await response.json().catch(() => null)) as { tab?: unknown } | null;
    return typeof data?.tab === 'string' ? data.tab : '';
  } catch {
    return '';
  }
}

/** 记下当前分区（fire-and-forget）。 */
export function rememberSettingsTab(tab: string): void {
  if (typeof fetch !== 'function' || tab === '') return;
  void fetch(PREFS_URL, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: headers(true),
    body: JSON.stringify({ tab }),
  }).catch(() => {
    /* 记不住也不影响当前页面 */
  });
}
