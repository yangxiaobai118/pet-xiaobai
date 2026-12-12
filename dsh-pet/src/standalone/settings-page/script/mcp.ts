/**
 * 「MCP」分区（P2 + 7.4.2 A）：服务连接状态、已挂工具与风险等级、服务清单表单、重读 mcp.json 重挂。
 *
 * 状态卡的数据来自 `GET /agent/mcp`；「服务清单」表单来自 `GET /agent/mcp/servers`（脱敏：env / headers
 * 只回键名），保存走 `PUT /agent/mcp/servers`——整份替换 + 校验 + 自动重连，不合规整份拒绝并逐行标红。
 * 权限覆盖与免审白名单属 P3，本分区只显示当前风险等级。
 * @module pet-xiaobai/src/standalone/settings-page/script/mcp
 */

/** 生成 MCP 分区片段。 */
export function mcpScript(): string {
  return `
/** 重挂与保存的进行态（按钮据此禁用，避免连点起两轮）。 */
const mcpView = {
  reloading: false,
  error: '',
  at: 0,
  saving: false,
  overwrite: false,
  draft: null,
  /** 文件里现有的 server 名（删除这些条目要立刻写回并重连，而不是只改草稿）。 */
  savedNames: null,
  signature: '',
  dirty: false,
  issues: {},
  /** 「测试连接」的每行结果与进行态（按下标存，重画不丢）。 */
  probes: {},
  probing: {},
  note: '',
  noteBad: false,
  loadingConfig: false,
  configError: '',
};

/** 脱敏清单（GET /agent/mcp/servers）→ 可编辑草稿；headers 的值永远不从服务端拉。 */
function mcpDraftFrom(config) {
  const servers = config && Array.isArray(config.servers) ? config.servers : [];
  return servers.map((server) => ({
    name: String(server.name || ''),
    type: server.type === 'http' ? 'http' : 'stdio',
    command: String(server.command || ''),
    args: Array.isArray(server.args) ? server.args.join(' ') : '',
    url: String(server.url || ''),
    headers: '',
    headerKeys: Array.isArray(server.headerKeys) ? server.headerKeys : [],
    envKeys: Array.isArray(server.envKeys) ? server.envKeys : [],
  }));
}

/** headers 输入框是 JSON；空 = 沿用文件里已存的（值不回显）。 */
function mcpRowHeaders(row) {
  const text = String(row.headers || '').trim();
  if (text === '') return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { error: 'headers 必须是 JSON 对象' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { error: 'headers 必须是 JSON 对象' };
  for (const key of Object.keys(parsed)) {
    if (typeof parsed[key] !== 'string') return { error: 'headers 的值必须是字符串：' + key };
  }
  return { value: parsed };
}

/** 一行草稿 → 提交体；空字段不提交（args 按空格切，headers 留空表示沿用）。 */
function mcpRowBody(row) {
  const name = String(row.name || '');
  if (row.type === 'http') {
    const headers = mcpRowHeaders(row);
    if (headers.error) return { error: headers.error };
    return {
      value: Object.assign(
        { name: name, type: 'http', url: String(row.url || '').trim() },
        headers.value ? { headers: headers.value } : {},
      ),
    };
  }
  const argsText = String(row.args || '').trim();
  return {
    value: Object.assign(
      { name: name, type: 'stdio', command: String(row.command || '').trim() },
      argsText === '' ? {} : { args: argsText.split(/\\s+/) },
    ),
  };
}

/** 全部草稿 → 提交体。行的下标与数组下标一一对应，服务端的 issues 才能回指到行。 */
function mcpDraftBody() {
  const rows = Array.isArray(mcpView.draft) ? mcpView.draft : [];
  const servers = [];
  const issues = {};
  rows.forEach((row, index) => {
    const built = mcpRowBody(row);
    if (built.error) issues[index] = built.error;
    else servers.push(built.value);
  });
  return { servers: servers, issues: issues };
}

/** 拉脱敏清单（失败只留一条提示，不挡住状态卡）。 */
async function loadMcpConfig() {
  try {
    const config = await callApi('GET', '/agent/mcp/servers');
    if (config && Array.isArray(config.servers)) {
      overview = Object.assign({}, overview || {}, { mcpServers: config });
      mcpView.configError = '';
      return config;
    }
    mcpView.configError = '读不到服务清单。';
  } catch (error) {
    mcpView.configError = error && error.message ? error.message : String(error);
  }
  return null;
}

/** 保存清单（整份替换 + 自动重连）。服务端不合规时把 issues 按行标红；需要覆盖时多给一个按钮。 */
async function saveMcpServers(overwrite, successNote) {
  if (mcpView.saving) return;
  const collected = mcpDraftBody();
  const localIssues = Object.keys(collected.issues);
  if (localIssues.length > 0) {
    mcpView.issues = collected.issues;
    mcpView.note = '有 ' + String(localIssues.length) + ' 行填得不对，未提交。';
    mcpView.noteBad = true;
    renderMcp();
    return;
  }
  mcpView.saving = true;
  mcpView.note = '';
  mcpView.noteBad = false;
  mcpView.issues = {};
  renderMcp();
  try {
    const payload = overwrite === true
      ? { servers: collected.servers, overwrite: true }
      : { servers: collected.servers };
    const result = await callApi('PUT', '/agent/mcp/servers', payload);
    if (result && result.ok === false) {
      const issues = {};
      if (Array.isArray(result.issues)) {
        for (const issue of result.issues) {
          if (issue && typeof issue.index === 'number') issues[issue.index] = String(issue.message || '');
        }
      }
      mcpView.issues = issues;
      mcpView.overwrite = result.needOverwrite === true;
      mcpView.note = String(result.message || '保存失败。');
      mcpView.noteBad = true;
      return;
    }
    if (result && Array.isArray(result.servers)) {
      overview = Object.assign({}, overview || {}, { mcp: result });
      mcpView.overwrite = false;
      mcpView.dirty = false;
      mcpView.at = Date.now();
      mcpView.note = successNote || '已保存并重连。';
      mcpView.noteBad = false;
      // 重新拉一次脱敏清单：草稿回到「文件里是什么」，headers 输入框清空（不回显刚保存的值）。
      const saved = await loadMcpConfig();
      if (saved) {
        mcpView.draft = mcpDraftFrom(saved);
        mcpView.signature = JSON.stringify(saved);
        mcpView.probes = {};
        mcpView.probing = {};
        const savedServers = Array.isArray(saved.servers) ? saved.servers : [];
        mcpView.savedNames = new Set(savedServers.map((one) => String(one.name || '')));
      }
    }
  } catch (error) {
    mcpView.note = error && error.message ? error.message : String(error);
    mcpView.noteBad = true;
  } finally {
    mcpView.saving = false;
    renderMcp();
  }
}

/** 改一行草稿（不重画：每次按键重画会把焦点顶掉）。 */
function setMcpRow(index, key, value) {
  if (!Array.isArray(mcpView.draft)) return;
  const row = mcpView.draft[index];
  if (!row) return;
  row[key] = value;
  mcpView.dirty = true;
  delete mcpView.issues[index];
}

/** 改类型要重画（stdio / http 的字段不同）。 */
function setMcpType(index, value) {
  if (!Array.isArray(mcpView.draft)) return;
  const row = mcpView.draft[index];
  if (!row) return;
  row.type = value === 'http' ? 'http' : 'stdio';
  mcpView.dirty = true;
  renderMcp();
}

/** 加一行空草稿（加完把光标放到「名称」上：新行在列表末尾，不聚焦等于让人自己找）。 */
function addMcpRow() {
  if (!Array.isArray(mcpView.draft)) mcpView.draft = [];
  mcpView.draft.push({ name: '', type: 'stdio', command: '', args: '', url: '', headers: '', headerKeys: [], envKeys: [] });
  mcpView.dirty = true;
  mcpView.probes = {};
  mcpView.probing = {};
  mcpView.noteBad = false;
  mcpView.note = '已加一台服务：填完名字与命令后点「保存并重连」才会真的连。';
  renderMcp();
  const first = byId('mcp-name-' + String(mcpView.draft.length - 1));
  if (first) {
    if (typeof first.scrollIntoView === 'function') first.scrollIntoView({ block: 'center' });
    if (typeof first.focus === 'function') first.focus();
  }
}

/**
 * 测一行：按草稿里的这一台去握手 + 列工具（不保存、不注册、不动正在跑的服务）。
 * 成功报工具数与名字，失败报传输层/协议层的原因；结果只留在这一行的下方。
 */
async function testMcpRow(index) {
  const rows = mcpView.draft;
  if (!Array.isArray(rows) || !rows[index] || mcpView.probing[index] === true) return;
  const built = mcpRowBody(rows[index]);
  if (built.error) {
    mcpView.probes[index] = { state: 'bad', text: built.error };
    renderMcp();
    return;
  }
  mcpView.probing[index] = true;
  mcpView.probes[index] = { state: 'pending', text: '正在连接…' };
  renderMcp();
  try {
    const result = await callApi('POST', '/agent/mcp/test', { server: built.value });
    if (result && result.ok === true) {
      const names = Array.isArray(result.tools) ? result.tools.map(String) : [];
      const shown = names.slice(0, 6).join('、') + (names.length > 6 ? ' 等' : '');
      mcpView.probes[index] = {
        state: 'ok',
        text: '已连上：' + String(names.length) + ' 个工具' + (names.length === 0 ? '' : '（' + shown + '）') +
          ' · ' + String(Number(result.durationMs) || 0) + 'ms',
      };
    } else {
      mcpView.probes[index] = { state: 'bad', text: String((result && result.message) || '连不上') };
    }
  } catch (error) {
    mcpView.probes[index] = { state: 'bad', text: error && error.message ? error.message : String(error) };
  } finally {
    mcpView.probing[index] = false;
    renderMcp();
  }
}

/**
 * 删一行。
 *
 * 草稿里新加的那台直接移除；**文件里已有的那台要立刻写回并重连**——只从草稿里划掉、
 * 等用户再点保存，看起来就像「删了没删掉」。保存失败时保留「已移除」的草稿并把原因写出来。
 */
async function removeMcpRow(index) {
  const rows = mcpView.draft;
  if (!Array.isArray(rows)) return;
  const row = rows[index];
  if (!row) return;
  const name = String(row.name || '');
  const saved = name !== '' && mcpView.savedNames !== null && mcpView.savedNames.has(name);
  if (saved) {
    const ok = await confirmDialog({
      title: '删除服务「' + name + '」？',
      text: '会立即写回 mcp.json 并重连：它的工具会从注册表里摘掉，正在等审批的那一轮会按失败收尾。',
      confirmLabel: '确认删除',
      danger: true,
    });
    if (!ok) return;
  }
  rows.splice(index, 1);
  mcpView.dirty = true;
  mcpView.issues = {};
  mcpView.probes = {};
  mcpView.probing = {};
  if (saved) {
    mcpView.note = '已删除「' + name + '」，正在保存并重连…';
    renderMcp();
    await saveMcpServers(false, '已删除「' + name + '」并重连。');
    // 没写成功（网络 / 别的行不合规）：把这条放回草稿——文件里还在，界面不能显示成已删除。
    if (mcpView.noteBad) {
      rows.splice(index, 0, row);
      mcpView.dirty = true;
      renderMcp();
    }
    return;
  }
  mcpView.note = '已从草稿移除；点「保存并重连」后生效。';
  renderMcp();
}

/** 服务状态的中文说法与胶囊颜色。 */
function mcpStateBadge(state) {
  if (state === 'connected') return badge('ok', '已连接');
  if (state === 'failed') return badge('warn', '连接失败');
  // configured = 正在连（管理器先写状态再连）：显式说「连接中」，别让人以为没启用。
  if (state === 'configured') return badge('warn', '连接中…');
  return badge('off', '未启用');
}

/** 重读 mcp.json 并重挂（会关旧子进程、摘旧工具）；成功后表单也按磁盘重来。 */
async function reloadMcp() {
  if (mcpView.reloading) return;
  mcpView.reloading = true;
  mcpView.error = '';
  renderMcp();
  try {
    const result = await callApi('POST', '/agent/mcp/reload');
    if (result && result.servers) {
      overview = Object.assign({}, overview || {}, { mcp: result });
      mcpView.at = Date.now();
      const reloaded = await loadMcpConfig();
      if (reloaded) {
        mcpView.draft = mcpDraftFrom(reloaded);
        mcpView.signature = JSON.stringify(reloaded);
      }
      mcpView.dirty = false;
    }
  } catch (error) {
    mcpView.error = error && error.message ? error.message : String(error);
  } finally {
    mcpView.reloading = false;
    renderMcp();
  }
}

/** 画 MCP 分区。 */
function renderMcp() {
  const host = byId('mcp-cards');
  if (!host || !overview) return;
  const mcp = overview.mcp || null;
  const servers = mcp && Array.isArray(mcp.servers) ? mcp.servers : [];
  const tools = mcp && Array.isArray(mcp.tools) ? mcp.tools : [];

  // 表单数据源：脱敏清单。第一次进分区时拉一次；用户正在编辑（dirty）时不覆盖草稿。
  const config = overview.mcpServers || null;
  if (config === null) {
    if (!mcpView.loadingConfig && mcpView.configError === '') {
      mcpView.loadingConfig = true;
      void loadMcpConfig().then(() => {
        mcpView.loadingConfig = false;
        renderMcp();
      });
    }
  } else {
    const signature = JSON.stringify(config);
    if (!mcpView.dirty && mcpView.signature !== signature) {
      mcpView.draft = mcpDraftFrom(config);
      mcpView.signature = signature;
      mcpView.issues = {};
      mcpView.overwrite = false;
      mcpView.probes = {};
      mcpView.probing = {};
      const savedServers = Array.isArray(config.servers) ? config.servers : [];
      mcpView.savedNames = new Set(savedServers.map((one) => String(one.name || '')));
    }
  }

  const serverRows = servers.length === 0
    ? [make('p', { class: 'empty', text: 'mcp.json 里没有 server，或者文件还不存在。' })]
    : servers.map((server) =>
        rowItem(
          '⇄',
          String(server.name || '—') + ' · ' + String(server.type || '—'),
          server.error
            ? String(server.error)
            : '已挂 ' + String(Number(server.tools) || 0) + ' 个工具' + (server.at ? ' · ' + sinceText(server.at) : ''),
          mcpStateBadge(server.state),
        ),
      );

  const toolRows = tools.length === 0
    ? [make('p', { class: 'empty', text: '还没有挂上任何 MCP 工具。' })]
    : tools.map((tool) =>
        rowItem(
          '⚙',
          String(tool.ref || '—'),
          (tool.description ? String(tool.description) : '（没有描述）') + ' · 来源 ' + String(tool.server || '—'),
          badge(tool.readOnly ? 'off' : 'warn', 'L' + String(tool.riskLevel) + (tool.readOnly ? ' · 只读' : ' · 需确认')),
        ),
      );

  mount(host, [
    cardWith(
      'MCP 服务',
      mcp && mcp.file ? '配置：' + String(mcp.file) : '配置：<数据根>/mcp.json',
      [
        make('div', { class: 'rowList' }, serverRows),
        make('div', { class: 'testRow' }, [
          make('button', {
            class: 'btn',
            type: 'button',
            text: mcpView.reloading ? '正在重挂…' : '重读 mcp.json',
            disabled: mcpView.reloading,
            onclick: () => void reloadMcp(),
          }),
          make('span', {
            class: 'status',
            'data-error': mcpView.error === '' ? 'false' : 'true',
            text: mcpView.error === '' ? (mcpView.at ? '重挂完成 · ' + sinceText(mcpView.at) : '改完配置点这里，不必重启') : mcpView.error,
          }),
        ]),
      ],
    ),
    cardWith('已挂工具', '外部来源的风险由宿主裁定（MCP 最低 L2）；写操作一律走审批。', [
      make('div', { class: 'rowList' }, toolRows),
    ]),
    mcpServersCard(),
    mcpPermissionCard(tools),
  ]);
}

/** 一条 MCP 工具的权限草稿（读写 state.globals.mcp.permissions）。 */
function mcpPermissionOf(ref) {
  const block = (state.globals && state.globals.mcp && state.globals.mcp.permissions) || {};
  return block[ref] && typeof block[ref] === 'object' ? block[ref] : {};
}

/** 写回一条权限草稿（risk 为空 + allow 关闭时把整条删掉，保持配置干净）。 */
function setMcpPermission(ref, patch) {
  if (!state.globals.mcp) state.globals.mcp = { permissions: {}, allowedRunners: null };
  const block = state.globals.mcp.permissions || {};
  const next = Object.assign({}, block[ref] || {}, patch);
  if (next.risk === undefined) delete next.risk;
  if (next.allow !== true) delete next.allow;
  if (next.risk === undefined && next.allow === undefined) delete block[ref];
  else block[ref] = next;
  state.globals.mcp.permissions = block;
  markDirty(true);
}

/** 一行表单字段：标签 + 控件。 */
function mcpField(label, input) {
  return make('div', { class: 'field' }, [
    make('label', { for: input.id, text: label }),
    input,
  ]);
}

/**
 * 服务清单编辑卡：在面板里直接增删改 server，保存即写 mcp.json 并重连。
 *
 * 为什么要有它：此前只能自己去「<数据根>」里手写 mcp.json——能力有、入口没有，等于没有。
 * 校验在宿主侧（名字字符集 / 类型 / command 非空与白名单 / http 地址），保存失败整份拒绝、逐行标红；
 * env / headers 的值不回显：留空沿用文件里的，填了就替换。
 */
function mcpServersCard() {
  const config = overview && overview.mcpServers ? overview.mcpServers : null;
  const rows = Array.isArray(mcpView.draft) ? mcpView.draft : [];
  const problem = config && config.problem ? String(config.problem) : '';
  const head = [];
  if (problem !== '') {
    head.push(make('p', {
      class: 'fieldHint',
      'data-error': 'true',
      text: '现有 mcp.json 未生效：' + problem + '。保存会整份覆盖它，需要再点一次「确认覆盖并保存」。',
    }));
  }
  if (mcpView.configError !== '') {
    head.push(make('p', { class: 'fieldHint', 'data-error': 'true', text: '读服务清单失败：' + mcpView.configError }));
    head.push(make('button', {
      class: 'btn ghost',
      type: 'button',
      text: '重试',
      onclick: () => {
        mcpView.configError = '';
        void loadMcpConfig().then(() => renderMcp());
      },
    }));
  }
  if (config === null && mcpView.configError === '') {
    head.push(make('p', { class: 'empty', text: '正在读服务清单…' }));
  }

  const body = rows.length === 0
    ? [make('p', { class: 'empty', text: '清单是空的。点「增加一台服务」开始填，保存后会自动重连。' })]
    : rows.map((row, index) => {
        const id = (key) => 'mcp-' + key + '-' + String(index);
        const issue = mcpView.issues[index];
        const hints = [];
        if (Array.isArray(row.envKeys) && row.envKeys.length > 0) {
          hints.push('文件里已有 env：' + row.envKeys.join('、') + '（值不回显，保存时沿用）。');
        }
        if (Array.isArray(row.headerKeys) && row.headerKeys.length > 0) {
          hints.push('文件里已有 headers：' + row.headerKeys.join('、') + '（值不回显，保存时沿用）。');
        }
        const fields = [
          mcpField('名字（进工具引用，小写字母/数字/_/-）', make('input', {
            id: id('name'),
            type: 'text',
            value: row.name,
            maxlength: 32,
            oninput: (event) => setMcpRow(index, 'name', event.target.value),
          })),
          mcpField('类型', (function () {
            // 用面板自己的下拉（overlay 的 createSelect）：原生 datalist 的箭头点了只筛出当前值，
            // 看着像个坏掉的控件；这里只有两项，直接给可点的菜单。
            const select = createSelect(
              [
                { value: 'stdio', label: 'stdio（本地命令）' },
                { value: 'http', label: 'http（远程地址）' },
              ],
              row.type,
              (picked) => setMcpType(index, picked),
            );
            select.root.id = id('type');
            return select.root;
          })()),
        ];
        if (row.type === 'http') {
          fields.push(mcpField('地址（http/https）', make('input', {
            id: id('url'),
            type: 'url',
            value: row.url,
            placeholder: 'https://example.com/mcp',
            oninput: (event) => setMcpRow(index, 'url', event.target.value),
          })));
          fields.push(mcpField('headers（JSON，留空沿用文件里的）', make('input', {
            id: id('headers'),
            type: 'text',
            value: row.headers,
            placeholder: '{"Authorization":"Bearer ..."}（不回显已存的值）',
            oninput: (event) => setMcpRow(index, 'headers', event.target.value),
          })));
        } else {
          fields.push(mcpField('命令（须在 main.mcp.allowedRunners 里）', make('input', {
            id: id('command'),
            type: 'text',
            value: row.command,
            placeholder: 'npx',
            oninput: (event) => setMcpRow(index, 'command', event.target.value),
          })));
          fields.push(mcpField('参数（空格分隔）', make('input', {
            id: id('args'),
            type: 'text',
            value: row.args,
            placeholder: '-y @modelcontextprotocol/server-filesystem D:/work',
            oninput: (event) => setMcpRow(index, 'args', event.target.value),
          })));
        }
        if (hints.length > 0) fields.push(make('p', { class: 'fieldHint', text: hints.join(' ') }));
        if (issue) fields.push(make('p', { class: 'fieldHint', 'data-error': 'true', text: issue }));
        // 「测试连接」的结果留在这一行下面：绿字说明连上了几个工具，红字说为什么连不上。
        const probe = mcpView.probes[index];
        if (probe) {
          fields.push(make('p', {
            class: 'fieldHint',
            ...(probe.state === 'ok' ? { 'data-ok': 'true' } : {}),
            ...(probe.state === 'bad' ? { 'data-error': 'true' } : {}),
            text: (probe.state === 'ok' ? '✓ ' : probe.state === 'bad' ? '✗ ' : '… ') + String(probe.text),
          }));
        }
        return make('div', { class: 'rowItem tall' }, [
          make('span', { class: 'rowIcon', text: '✎' }),
          make('div', { class: 'rowMain' }, fields),
          make('span', { class: 'rowActions' }, [
            make('button', {
              class: 'btn ghost',
              type: 'button',
              text: mcpView.probing[index] === true ? '测试中…' : '测试连接',
              disabled: mcpView.probing[index] === true,
              onclick: () => void testMcpRow(index),
            }),
            make('button', { class: 'btn ghost', type: 'button', text: '删除', onclick: () => void removeMcpRow(index) }),
          ]),
        ]);
      });

  const actions = [
    make('button', {
      class: 'btn primary',
      type: 'button',
      text: mcpView.saving ? '正在保存…' : '保存并重连',
      disabled: mcpView.saving || config === null,
      onclick: () => void saveMcpServers(false),
    }),
    mcpView.overwrite
      ? make('button', {
          class: 'btn',
          type: 'button',
          text: '确认覆盖并保存',
          disabled: mcpView.saving,
          onclick: () => void saveMcpServers(true),
        })
      : null,
    mcpView.dirty ? make('span', { class: 'fieldHint', 'data-error': 'true', text: '有未保存的改动' }) : null,
    make('span', {
      class: 'status',
      'data-error': mcpView.noteBad ? 'true' : 'false',
      text: mcpView.note,
    }),
  ];
  // 当前已连上的服务数：保存完不用再去上面翻状态卡。状态来自 GET /agent/mcp 的快照。
  const statusServers = overview && overview.mcp && Array.isArray(overview.mcp.servers) ? overview.mcp.servers : [];
  const connected = statusServers.filter((one) => one && one.state === 'connected').length;
  const liveLine = make('p', {
    class: 'fieldHint',
    id: 'mcp-live',
    text: '当前已连接 ' + String(connected) + ' 台 / 清单 ' + String(rows.length) + ' 台（保存后这里会刷新）',
  });

  return cardWith(
    '服务清单（可编辑）',
    '保存会整份替换 mcp.json（其它顶层键保留）并立刻重连；命令须在 main.mcp.allowedRunners 里；env / headers 的值不回显——留空沿用文件里的，填了就替换。',
    // 保存动作放最上面：填完直接看得到，不用滚到卡片底部找。
    [
      make('div', {}, head),
      liveLine,
      make('div', { class: 'testRow' }, actions),
      // 「加一台」紧跟保存那一排：清单长了也不用滚到底，按钮也不是一行灰字（用户反馈同款问题）。
      make('div', { class: 'testRow' }, [
        make('button', { class: 'btn', type: 'button', text: '增加一台服务', onclick: () => addMcpRow() }),
        make('span', { class: 'fieldHint', text: '加完填名字与命令，再点「保存并重连」。' }),
      ]),
      make('div', { class: 'rowList' }, body),
    ],
  );
}

/** 权限配置卡：每个已挂的 MCP 工具一行，选风险等级、勾免审。 */
function mcpPermissionCard(tools) {
  const rows = tools.length === 0
    ? [make('p', { class: 'empty', text: '还没有挂上 MCP 工具，等「MCP 服务」连上再来配。' })]
    : tools.map((tool) => {
        const ref = String(tool.ref || '');
        const draft = mcpPermissionOf(ref);
        const select = createSelect(
          [
            { value: '', label: '默认（L' + String(tool.riskLevel) + '）' },
            { value: '0', label: 'L0 只读' },
            { value: '1', label: 'L1 低风险' },
            { value: '2', label: 'L2 需确认' },
            { value: '3', label: 'L3 高风险' },
          ],
          draft.risk === undefined ? '' : String(draft.risk),
          (picked) => {
            setMcpPermission(ref, picked === '' ? { risk: undefined } : { risk: Number(picked) });
            renderMcp();
          },
        );
        select.root.id = 'mcp-risk-' + ref.replace(/[^a-z0-9]+/gi, '-');
        const allow = make('input', { type: 'checkbox', id: 'mcp-allow-' + ref.replace(/[^a-z0-9]+/gi, '-'), checked: draft.allow === true });
        allow.addEventListener('change', () => {
          setMcpPermission(ref, { allow: allow.checked });
          renderMcp();
        });
        return make('div', { class: 'rowItem' }, [
          make('span', { class: 'rowIcon', text: '⚙' }),
          make('div', { class: 'rowMain' }, [
            make('span', { class: 'rowTitle', text: ref }),
            make('span', {
              class: 'rowDesc',
              text: draft.allow === true && Number(draft.risk === undefined ? tool.riskLevel : draft.risk) <= 1
                ? '已免审（只对 L0/L1 生效）'
                : '改完点下面的「保存权限」',
            }),
          ]),
          make('span', { class: 'rowActions' }, [
            select.root,
            make('label', { class: 'rowCheck', for: 'mcp-allow-' + ref.replace(/[^a-z0-9]+/gi, '-') }, [
              allow,
              make('span', { class: 'rowCheckTitle', text: '免审' }),
            ]),
          ]),
        ]);
      });

  return cardWith('权限配置（P3）', '按工具覆盖风险等级、给只读工具开免审；免审只对 L0/L1 生效，写操作仍要人工确认。', [
    make('div', { class: 'rowList' }, rows),
    make('div', { class: 'footer' }, [
      make('p', { class: 'status', id: 'mcp-status', role: 'status', 'aria-live': 'polite' }),
      make('button', { class: 'btn primary', type: 'button', id: 'mcp-save', text: '保存权限', onclick: () => savePets('mcp-status') }),
    ]),
  ]);
}
`;
}
