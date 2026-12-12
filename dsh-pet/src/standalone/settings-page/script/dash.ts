/**
 * 「首页」分区：谁在值班、Agent 现在在干什么、最近说了多少话。
 *
 * 数据来自 `overview`（`./overview` 那一次并发加载）：run 账本 / 审批队列 / 计数 / 模型设置 / 快照。
 * 只读；能改的都在各自分区（宠物、模型、助理）。没有样本的地方直接写「还没有」，不编数字。
 * @module pet-xiaobai/src/standalone/settings-page/script/dash
 */

/** 生成首页分区片段。 */
export function dashScript(): string {
  return `
/** workStatus 六档的中文说法（键与 config 的 events.workStatus 顺序一致）。 */
const WORK_STATE_LABELS = {
  thinking: '思考中', working: '干活中', result: '整理结果',
  waiting: '等你确认', success: '刚完成', error: '出错了',
};

/** run 状态的中文说法。 */
function runStatusLabel(status) {
  if (status === 'running') return '运行中';
  if (status === 'waiting-approval') return '等你确认';
  if (status === 'done') return '已完成';
  if (status === 'failed') return '失败';
  if (status === 'aborted') return '已取消';
  return String(status || '—');
}

/** 本机快照里的工作状态与最近一句气泡。 */
function dashSnapshotBits() {
  const snapshot = (overview && overview.snapshot) || {};
  const sections = snapshot.sections || {};
  const work = sections.workStatus && sections.workStatus.data ? sections.workStatus.data : null;
  const pet = dashPet();
  const leaf = pet && snapshot.pets && snapshot.pets[pet.id] ? snapshot.pets[pet.id].say : null;
  const said = leaf && leaf.data && typeof leaf.data.text === 'string' ? leaf.data.text : '';
  return { work, said };
}

/** 首页：主卡 + Agent 状态 + 记账卡 + 节奏卡。 */
function renderDash() {
  const host = byId('dash-cards');
  if (!host || !overview) return;
  const pet = dashPet();
  const globals = state.globals || {};
  const ai = overview.ai || {};
  const services = Array.isArray(ai.services) ? ai.services : [];
  const { work, said } = dashSnapshotBits();
  const assetRoot = (pet && (pet.assetRoot || state.entry)) || 'main';

  // 主卡：谁在值班、在哪儿、最近说了什么。
  const avatar = make('img', { class: 'heroAvatar', alt: '' });
  void loadAvatar(avatar, assetRoot === 'main' ? '' : assetRoot);
  const hero = make('div', { class: 'card heroCard' }, [
    make('div', { class: 'heroMain' }, [
      avatar,
      make('div', { class: 'heroText' }, [
        make('p', { class: 'heroTitle', text: pet ? String(pet.name || pet.id) : '还没有宠物' }),
        make('p', {
          class: 'heroSub',
          text: pet
            ? '显示位置：' + (pet.display ? displayLabel(pet.display) : '—') + ' · 画框 ' + String(pet.size || '—') + 'px'
            : '先去「宠物」分区建一只',
        }),
      ]),
      make('div', { class: 'heroActions' }, [
        make('button', { class: 'btn', type: 'button', text: '去调整', onclick: () => selectTab('pets') }),
      ]),
    ]),
    make('p', { class: 'heroSay', text: said ? '最近说：' + said : '最近还没有说过话' }),
  ]);

  // Agent 状态：最近一轮 run + 待确认数量。
  const run = latestRun();
  const approvals = overview.approvals && Array.isArray(overview.approvals.approvals) ? overview.approvals.approvals : [];
  const runHint = run
    ? runStatusLabel(run.status) + ' · ' + String(run.model || '—') + ' · 已跑 ' + sinceText(run.startedAt).replace('前', '')
    : '还没有跑过任何一轮（发一条对话就有了）';
  const agentCard = statCard(
    'Agent 状态',
    run ? runStatusLabel(run.status) : '空闲',
    runHint + ' · 待确认 ' + String(approvals.length),
  );

  // 当前任务：workStatus 档位 + 任务详情。
  const workState = work && work.state && WORK_STATE_LABELS[work.state] ? WORK_STATE_LABELS[work.state] : '空闲';
  const workCard = statCard('当前任务', workState, work && work.task ? String(work.task) : '没有在跟的任务（DSH 会话与桌宠对话都会写这里）');

  // 模型：服务商 + 模型 + 密钥。
  const modelCard = statCard(
    '对话模型',
    ai.model ? String(ai.model) : '未选模型',
    (nameIn(services, ai.service) || '未选服务商') + (ai.hasKey ? ' · 密钥已保存' : ' · 还没有密钥'),
  );

  // 记账：说过的话 / 播过的动画 / 状态分布（P1 新增的计数，重启清零）。
  const stats = overview.stats || {};
  const distribution = stats.workStatus && typeof stats.workStatus === 'object' ? stats.workStatus : {};
  const parts = [];
  for (const key of Object.keys(WORK_STATE_LABELS)) {
    const count = Number(distribution[key]) || 0;
    if (count > 0) parts.push(WORK_STATE_LABELS[key] + ' ' + String(count));
  }
  const statsCard = statCard(
    '说话与反应',
    String(Number(stats.says) || 0) + ' 句话 · ' + String(Number(stats.anims) || 0) + ' 次动作',
    parts.length > 0 ? '状态分布：' + parts.join(' / ') : '还没有状态样本（本轮运行内累计，重启清零）',
  );

  // 节奏与待办：只读，改在「宠物 → 动作」「设置」里。
  const refresh = (state.config && state.config.main && state.config.main.eventsRefreshSec) || {};
  const whisperSec = Number(refresh.whisper) || 0;
  const balanceSec = Number(refresh.balance) || 0;
  const todoList = overview.todos && Array.isArray(overview.todos.todos) ? overview.todos.todos : [];
  const noteList = overview.notes && Array.isArray(overview.notes.notes) ? overview.notes.notes : [];
  const openTodos = todoList.filter((todo) => todo && todo.done !== true).length;
  const rhythmCard = statCard(
    '节奏与待办',
    (whisperSec ? '碎碎念 ' + String(Math.round(whisperSec / 60)) + ' 分钟' : '碎碎念未开启'),
    (balanceSec ? '余额每 ' + String(Math.round(balanceSec / 60)) + ' 分钟刷新' : '余额不自动刷新') +
      ' · 待办 ' + String(openTodos) + ' 条未完成 · 笔记 ' + String(noteList.length) + ' 篇',
  );

  // 语音与识别：一行摘要（改在「宠物 → 语音」）。
  const speechName = speechLabelNow();
  const voiceCard = statCard(
    '语音',
    voiceLabelNow() || '（未选音色）',
    (globals.voiceEnabled ? '手动播报已开' : '播报已关') + ' · 识别：' + (speechName || '未启用'),
  );

  mount(host, [
    hero,
    make('div', { class: 'statGrid' }, [agentCard, workCard, modelCard, statsCard, rhythmCard, voiceCard]),
  ]);
}
`;
}
