/**
 * 「设置 → 启动」卡（A1 迁移：`script/autostart.ts` 的真模块版）。
 *
 * 这是**会写系统启动项**的操作（Windows 注册表 Run / Linux XDG desktop / macOS LaunchAgent），
 * 所以卡片先把「启用后会执行什么命令」原文亮出来，再让人点开；读状态走 `GET /app/autostart`。
 * 桌面 helper 那份自启不归这里管（在 Electron 侧）。
 * @module pet-xiaobai/src/standalone/settings-page/app/autostart
 */

import { byId, callApi, make } from './core.ts';
import { badge, foldCard, mount, rowItem } from './rows.ts';

/** `GET /app/autostart` 的响应实体（宿主不支持时 `supported: false`）。 */
export interface AutostartState {
  readonly supported?: boolean;
  readonly enabled?: boolean;
  readonly command?: string;
  readonly target?: string;
  readonly message?: string;
}

/** 自启状态：来自 `GET /app/autostart`；busy 时按钮禁用。 */
export const autostartView: { state: AutostartState | null; busy: boolean; error: string } = {
  state: null,
  busy: false,
  error: '',
};

/** 拉一次自启状态并重画。 */
export async function loadAutostart(): Promise<void> {
  try {
    autostartView.state = await callApi<AutostartState>('GET', '/app/autostart');
    autostartView.error = '';
  } catch (error) {
    autostartView.error = error instanceof Error ? error.message : String(error);
  }
  renderAutostart();
}

/** 打开 / 关掉自启。 */
export async function toggleAutostart(enabled: boolean): Promise<void> {
  if (autostartView.busy) return;
  autostartView.busy = true;
  autostartView.error = '';
  renderAutostart();
  try {
    autostartView.state = await callApi<AutostartState>('POST', '/app/autostart', { enabled });
  } catch (error) {
    autostartView.error = error instanceof Error ? error.message : String(error);
  } finally {
    autostartView.busy = false;
    renderAutostart();
  }
}

/** 画启动卡（宿主不支持时如实说不支持）。 */
export function renderAutostart(): void {
  const host = byId('autostart-card');
  if (!host) return;
  const state = autostartView.state ?? {};
  const supported = state.supported !== false;
  const enabled = state.enabled === true;
  const command = String(state.command ?? '');
  const hint = supported ? '开机自启 · ' + (enabled ? '已开启' : '关闭（默认）') : '开机自启 · 本平台暂不支持';
  mount(host, [
    foldCard('启动', hint, [
      make('div', { class: 'rowList' }, [
        rowItem(
          '⏻',
          '开机自启',
          supported
            ? enabled
              ? '已开启 · ' + command
              : '关闭（默认）' + (command ? ' · 开启后会执行 ' + command : '')
            : String(state.message ?? '本平台暂不支持'),
          supported ? (enabled ? badge('ok', '已开启') : badge('off', '关闭')) : badge('warn', '不支持'),
        ),
        rowItem('⌘', '启动项位置', String(state.target ?? '（还没写任何启动项）'), badge('off', '本机')),
      ]),
      make('div', { class: 'testRow' }, [
        make('button', {
          class: supported ? (enabled ? 'btn ghost' : 'btn') : 'btn ghost',
          type: 'button',
          text: autostartView.busy ? '正在写入…' : enabled ? '关掉自启' : '开启自启',
          disabled: !supported || autostartView.busy,
          onclick: () => void toggleAutostart(!enabled),
        }),
        make('span', {
          class: autostartView.error === '' ? 'status' : 'status error',
          text: autostartView.error === '' ? '只写本用户（HKCU / 用户目录），不需要管理员权限' : autostartView.error,
        }),
      ]),
    ]),
  ]);
}
