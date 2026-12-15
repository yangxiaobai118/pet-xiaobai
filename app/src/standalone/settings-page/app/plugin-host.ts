/**
 * 插件分区：已装插件的清单、启用/禁用/卸载/重启运行时、安装入口（A1 迁移：`script/plugin-host.ts`）。
 *
 * 插件是「声明若干 MCP server / 可选 runtime 段」的包；代码在外部子进程里跑，崩了不影响桌宠。
 * 与旧片段的差别：刷新完不再直接调 `loadOverview()`，改成调用方注入的 `onChanged`（hub 的钩子）。
 * @module pet-xiaobai/src/standalone/settings-page/app/plugin-host
 */

import { byId, callApi, make } from './core.ts';
import { confirmDialog } from './overlay.ts';
import { badge, emptyState, foldCard, mount, sinceText } from './rows.ts';

/** 清单里的一条插件。 */
export interface PluginEntry {
  readonly id?: string;
  readonly name?: string;
  readonly version?: string;
  readonly enabled?: boolean;
  readonly description?: string;
  readonly problem?: string;
  readonly note?: string;
  readonly servers?: readonly unknown[];
  readonly runtime?: {
    readonly state?: string;
    readonly capabilities?: readonly string[];
    readonly error?: string;
  } | null;
}

/** 插件分区的状态：清单、目录、进行态。 */
export const pluginView: {
  plugins: PluginEntry[];
  dir: string;
  loading: boolean;
  error: string;
  busy: string;
  at: number;
} = { plugins: [], dir: '', loading: false, error: '', busy: '', at: 0 };

/** 插件改动之后通知外部（hub 用它刷新概览）；默认什么都不做。 */
let onChanged: () => void = () => undefined;

/** 设置「插件改动后」的钩子（由 boot 注入）。 */
export function setPluginChangeHook(hook: () => void): void {
  onChanged = hook;
}

/** 拉清单。 */
export async function loadPlugins(): Promise<void> {
  pluginView.loading = true;
  pluginView.error = '';
  renderPlugins();
  try {
    const result = await callApi<{ plugins?: unknown; dir?: unknown }>('GET', '/plugins');
    pluginView.plugins = Array.isArray(result?.plugins) ? (result.plugins as PluginEntry[]) : [];
    pluginView.dir = typeof result?.dir === 'string' ? result.dir : '';
  } catch (error) {
    pluginView.error = error instanceof Error ? error.message : String(error);
  } finally {
    pluginView.loading = false;
    renderPlugins();
  }
}

/** 跑一个会改插件状态的请求，成功后重拉清单（也会通知外部刷新概览）。 */
export async function pluginAction(label: string, request: () => Promise<unknown>): Promise<void> {
  if (pluginView.busy !== '') return;
  pluginView.busy = label;
  pluginView.error = '';
  renderPlugins();
  try {
    await request();
    pluginView.at = Date.now();
  } catch (error) {
    pluginView.error = error instanceof Error ? error.message : String(error);
  } finally {
    pluginView.busy = '';
    await loadPlugins();
    onChanged();
  }
}

/** 安装：把本机目录复制进插件目录（默认禁用）。 */
export function installPlugin(): void {
  const input = byId('plugin-source') as HTMLInputElement | null;
  const sourceDir = input && typeof input.value === 'string' ? input.value.trim() : '';
  if (sourceDir === '') {
    pluginView.error = '先填一个含 plugin.json 的本机目录。';
    renderPlugins();
    return;
  }
  void pluginAction('install', () => callApi('POST', '/plugins/install', { sourceDir }));
}

/** 启用 / 禁用。 */
export function togglePlugin(id: string, enabled: boolean): void {
  void pluginAction(id, () =>
    callApi('POST', '/plugins/' + encodeURIComponent(id) + (enabled ? '/enable' : '/disable')),
  );
}

/** 卸载：确认后移到回收目录（可恢复）。 */
export async function uninstallPlugin(id: string, name: string): Promise<void> {
  const ok = await confirmDialog({
    title: '卸载插件',
    text: '会把「' + name + '」移到回收目录（plugins-trash），需要时可以手动拷回来。',
    confirmLabel: '卸载',
    danger: true,
  });
  if (!ok) return;
  void pluginAction(id, () => callApi('POST', '/plugins/' + encodeURIComponent(id) + '/uninstall'));
}

/** 运行时状态的文案（P5 代码插件）。 */
export function runtimeStateLabel(state: string | undefined): string {
  if (state === 'ready') return '子进程运行中';
  if (state === 'starting') return '正在启动';
  if (state === 'failed') return '启动失败';
  if (state === 'stopped') return '未运行';
  return '无运行时';
}

/** 重启运行时（崩溃/改过代码之后由人点一次）。 */
export function restartPlugin(id: string): void {
  void pluginAction(id, () => callApi('POST', '/plugins/' + encodeURIComponent(id) + '/restart'));
}

/** 画插件分区。 */
export function renderPlugins(): void {
  const host = byId('plugin-cards');
  if (!host) return;
  if (pluginView.loading && pluginView.plugins.length === 0) {
    mount(host, [make('p', { class: 'empty', text: '正在读取已装插件…' })]);
    return;
  }

  const rows: HTMLElement[] =
    pluginView.plugins.length === 0
      ? [
          emptyState('还没有装任何插件包。点下面的「安装插件包」填一个本机目录，装进来先禁用。', {
            label: '安装插件包',
            onClick: () => {
              const input = byId('plugin-source') as HTMLInputElement | null;
              if (input) input.focus();
            },
          }),
        ]
      : pluginView.plugins.map((plugin) => {
          const id = String(plugin.id ?? '');
          const enabled = plugin.enabled === true;
          const runtime = plugin.runtime && typeof plugin.runtime === 'object' ? plugin.runtime : null;
          const hasRuntime = runtime !== null && runtime.state !== 'none';
          const actions = make('span', { class: 'rowActions' }, [
            ...(hasRuntime
              ? [
                  make('button', {
                    class: 'btn ghost',
                    type: 'button',
                    text: '重启',
                    disabled: pluginView.busy !== '',
                    onclick: () => restartPlugin(id),
                  }),
                ]
              : []),
            make('button', {
              class: enabled ? 'btn ghost' : 'btn',
              type: 'button',
              text: enabled ? '禁用' : '启用',
              disabled: pluginView.busy !== '',
              onclick: () => togglePlugin(id, !enabled),
            }),
            make('button', {
              class: 'btn ghost',
              type: 'button',
              text: '卸载',
              disabled: pluginView.busy !== '',
              onclick: () => void uninstallPlugin(id, String(plugin.name ?? id)),
            }),
          ]);
          const capabilities =
            hasRuntime && Array.isArray(runtime?.capabilities) && runtime.capabilities.length > 0
              ? ' · 能力 ' + runtime.capabilities.join('/')
              : '';
          const runtimeError =
            hasRuntime && typeof runtime?.error === 'string' && runtime.error !== '' ? ' · ' + runtime.error : '';
          return make('div', { class: 'rowItem' }, [
            make('span', { class: 'rowIcon', text: '❖' }),
            make('div', { class: 'rowMain' }, [
              make('span', {
                class: 'rowTitle',
                text: String(plugin.name ?? id) + ' · ' + String(plugin.version ?? ''),
              }),
              make('span', {
                class: 'rowDesc',
                text: plugin.problem
                  ? '不能加载：' + String(plugin.problem)
                  : String(plugin.description ?? '') +
                    ' · ' +
                    String((plugin.servers ?? []).length) +
                    ' 个 MCP server' +
                    (hasRuntime ? ' · ' + runtimeStateLabel(runtime.state) + capabilities + runtimeError : '') +
                    (plugin.note ? ' · ' + String(plugin.note) : ''),
              }),
            ]),
            hasRuntime && runtime.state === 'failed'
              ? badge('warn', '运行时失败')
              : enabled
                ? badge('ok', '已启用')
                : badge('off', '未启用'),
            actions,
          ]);
        });

  const sourceId = 'plugin-source';
  const enabledCount = pluginView.plugins.filter((plugin) => plugin && plugin.enabled === true).length;
  const summaryHint =
    (pluginView.dir ? '插件目录：' + pluginView.dir : '插件是「声明若干 MCP server」的包，代码在外部进程里跑。') +
    ' · 已装 ' +
    String(pluginView.plugins.length) +
    ' 个 · 启用 ' +
    String(enabledCount) +
    ' 个';
  mount(host, [
    foldCard('已装插件', summaryHint, [
      make('div', { class: 'rowList' }, rows),
      make('div', { class: 'testRow' }, [
        make('button', { class: 'btn ghost', type: 'button', text: '刷新', onclick: () => void loadPlugins() }),
        make('span', {
          class: pluginView.error === '' ? 'status' : 'status error',
          text:
            pluginView.error === '' ? (pluginView.at ? '已更新 · ' + sinceText(pluginView.at) : '') : pluginView.error,
        }),
      ]),
    ]),
    foldCard(
      '代码插件（只在子进程里跑）',
      '清单带 runtime 段的插件只占能力（语音 / 记忆 / 余额），不贡献工具；它跑在独立子进程里，崩了不影响桌宠。',
      [
        make('p', {
          class: 'cardHint',
          text: '清单写法：runtime: { entry: "index.js", capabilities: ["voice"] }；插件用 process.on("message") 接 init/call，回 ready/result。',
        }),
      ],
    ),
    foldCard(
      '安装插件包',
      '选一个含 plugin.json 的本机目录；装进来先禁用，确认无误再启用。',
      [
        make('div', { class: 'field' }, [
          make('label', { for: sourceId, text: '插件包目录' }),
          make('input', { id: sourceId, type: 'text', placeholder: '例如 C:/packs/weather-pack', maxlength: 500 }),
          make('p', {
            class: 'fieldHint',
            text: '清单会声明它要拉起的命令；命令必须在 main.mcp.allowedRunners 里，或指向包目录内的可执行文件，否则不会加载。',
          }),
        ]),
        make('div', { class: 'testRow' }, [
          make('button', {
            class: 'btn',
            type: 'button',
            text: pluginView.busy === 'install' ? '正在安装…' : '安装',
            disabled: pluginView.busy !== '',
            onclick: () => installPlugin(),
          }),
        ]),
      ],
      { open: pluginView.plugins.length === 0 },
    ),
  ]);
}
