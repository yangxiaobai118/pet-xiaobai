/**
 * 「MCP」分区（P2）：服务连接状态、已挂工具与风险等级、重读 mcp.json 重挂。
 *
 * 数据来自 `GET /agent/mcp`；动作是 `POST /agent/mcp/reload`（先关旧传输、摘旧工具，再按当前配置重连，
 * 所以改完 `mcp.json` 不必重启桌宠）。权限覆盖与免审白名单属 P3，本分区只显示当前风险等级。
 * @module pet-xiaobai/src/standalone/settings-page/script/mcp
 */

/** 生成 MCP 分区片段。 */
export function mcpScript(): string {
  return `
/** 重挂的进行态（按钮据此禁用，避免连点起两轮）。 */
const mcpView = { reloading: false, error: '', at: 0 };

/** 服务状态的中文说法与胶囊颜色。 */
function mcpStateBadge(state) {
  if (state === 'connected') return badge('ok', '已连接');
  if (state === 'failed') return badge('warn', '连接失败');
  // configured = 正在连（管理器先写状态再连）：显式说「连接中」，别让人以为没启用。
  if (state === 'configured') return badge('warn', '连接中…');
  return badge('off', '未启用');
}

/** 重读 mcp.json 并重挂（会关旧子进程、摘旧工具）。 */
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
            class: mcpView.error === '' ? 'status' : 'status error',
            text: mcpView.error === '' ? (mcpView.at ? '重挂完成 · ' + sinceText(mcpView.at) : '改完配置点这里，不必重启') : mcpView.error,
          }),
        ]),
      ],
    ),
    cardWith('已挂工具', '外部来源的风险由宿主裁定（MCP 最低 L2）；写操作一律走审批。', [
      make('div', { class: 'rowList' }, toolRows),
    ]),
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
