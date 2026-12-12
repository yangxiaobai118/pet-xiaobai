/**
 * 「插件」分区（P4）：配置式工具包的清单、安装、启用/禁用、卸载。
 *
 * 插件的实质是「声明若干 MCP server」——代码在外部进程里跑，宿主不执行包里的 JS。
 * 安装把目录复制进 `<数据根>/plugins/<id>/` 并**默认禁用**；启用后它声明的 server 才参与挂载。
 * 命令白名单（`main.mcp.allowedRunners`）在宿主侧校验，界面只如实显示 problem。
 * @module pet-xiaobai/src/standalone/settings-page/script/plugin-host
 */

/** 生成插件分区片段。 */
export function pluginHostScript(): string {
  return `
/** 插件分区的状态：清单、目录、进行态。 */
const pluginView = { plugins: [], dir: '', loading: false, error: '', busy: '', at: 0 };

/** 拉清单。 */
async function loadPlugins() {
  pluginView.loading = true;
  pluginView.error = '';
  renderPlugins();
  try {
    const result = await callApi('GET', '/plugins');
    pluginView.plugins = result && Array.isArray(result.plugins) ? result.plugins : [];
    pluginView.dir = result && typeof result.dir === 'string' ? result.dir : '';
  } catch (error) {
    pluginView.error = error && error.message ? error.message : String(error);
  } finally {
    pluginView.loading = false;
    renderPlugins();
  }
}

/** 跑一个会改插件状态的请求，成功后重拉清单（也会把 MCP 状态一起刷新）。 */
async function pluginAction(label, request) {
  if (pluginView.busy !== '') return;
  pluginView.busy = label;
  pluginView.error = '';
  renderPlugins();
  try {
    await request();
    pluginView.at = Date.now();
  } catch (error) {
    pluginView.error = error && error.message ? error.message : String(error);
  } finally {
    pluginView.busy = '';
    await loadPlugins();
    void loadOverview();
  }
}

/** 安装：把本机目录复制进插件目录（默认禁用）。 */
function installPlugin() {
  const input = byId('plugin-source');
  const sourceDir = input && typeof input.value === 'string' ? input.value.trim() : '';
  if (sourceDir === '') {
    pluginView.error = '先填一个含 plugin.json 的本机目录。';
    renderPlugins();
    return;
  }
  void pluginAction('install', () => callApi('POST', '/plugins/install', { sourceDir: sourceDir }));
}

/** 启用 / 禁用。 */
function togglePlugin(id, enabled) {
  void pluginAction(id, () => callApi('POST', '/plugins/' + encodeURIComponent(id) + (enabled ? '/enable' : '/disable')));
}

/** 卸载：确认后移到回收目录（可恢复）。 */
async function uninstallPlugin(id, name) {
  const ok = await confirmDialog({
    title: '卸载插件',
    text: '会把「' + name + '」移到回收目录（plugins-trash），需要时可以手动拷回来。',
    confirmLabel: '卸载',
    danger: true,
  });
  if (!ok) return;
  void pluginAction(id, () => callApi('POST', '/plugins/' + encodeURIComponent(id) + '/uninstall'));
}

/** 画插件分区。 */
function renderPlugins() {
  const host = byId('plugin-cards');
  if (!host) return;
  if (pluginView.loading && pluginView.plugins.length === 0) {
    mount(host, [make('p', { class: 'empty', text: '正在读取已装插件…' })]);
    return;
  }

  const rows = pluginView.plugins.length === 0
    ? [make('p', { class: 'empty', text: '还没有装任何插件包。' })]
    : pluginView.plugins.map((plugin) => {
        const id = String(plugin.id || '');
        const enabled = plugin.enabled === true;
        const actions = make('span', { class: 'rowActions' }, [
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
            onclick: () => void uninstallPlugin(id, String(plugin.name || id)),
          }),
        ]);
        return make('div', { class: 'rowItem' }, [
          make('span', { class: 'rowIcon', text: '❖' }),
          make('div', { class: 'rowMain' }, [
            make('span', { class: 'rowTitle', text: String(plugin.name || id) + ' · ' + String(plugin.version || '') }),
            make('span', {
              class: 'rowDesc',
              text: plugin.problem
                ? '不能加载：' + String(plugin.problem)
                : String(plugin.description || '') +
                  ' · ' +
                  String((plugin.servers || []).length) +
                  ' 个 MCP server' +
                  (plugin.note ? ' · ' + String(plugin.note) : ''),
            }),
          ]),
          enabled ? badge('ok', '已启用') : badge('off', '未启用'),
          actions,
        ]);
      });

  const sourceId = 'plugin-source';
  mount(host, [
    cardWith(
      '已装插件',
      pluginView.dir ? '插件目录：' + pluginView.dir : '插件是「声明若干 MCP server」的包，代码在外部进程里跑。',
      [
        make('div', { class: 'rowList' }, rows),
        make('div', { class: 'testRow' }, [
          make('button', { class: 'btn ghost', type: 'button', text: '刷新', onclick: () => void loadPlugins() }),
          make('span', {
            class: pluginView.error === '' ? 'status' : 'status error',
            text: pluginView.error === '' ? (pluginView.at ? '已更新 · ' + sinceText(pluginView.at) : '') : pluginView.error,
          }),
        ]),
      ],
    ),
    cardWith('安装插件包', '选一个含 plugin.json 的本机目录；装进来先禁用，确认无误再启用。', [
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
    ]),
  ]);
}
`;
}
