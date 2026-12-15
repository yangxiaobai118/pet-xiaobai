/**
 * 「记忆」分区（A1 迁移：`script/memory.ts`）：每只宠物有多少轮记忆、某一只的历史明细（可逐轮删）、
 * 长期记忆用的是谁。
 *
 * 概览来自 `GET /memory/overview`（只有计数与时间，不含正文）；明细与删除走既有的
 * `GET /chat?pet=&rounds=` 与 `DELETE /chat?pet=&ts=`（一轮的两条共享同一个 ts，删一条 ts 即一轮）。
 * 长期记忆的配置表单由 `./globals` 的 `memoryCard()` 渲染在下面，这里只做摘要。
 * @module pet-xiaobai/src/standalone/settings-page/app/memory
 */

import { byId, callApi, make, POWERCONTEXT_ID, state } from './core.ts';
import { confirmDialog, createSelect } from './overlay.ts';
import { loadOverview, overview } from './overview.ts';
import { currentPets } from './pets.ts';
import { badge, emptyState, foldCard, mount, rowItem, sinceText, nameIn } from './rows.ts';

/** 一条对话消息（`GET /chat` 的 messages 段）。 */
interface MemoryMessage {
  ts?: number;
  role?: string;
  content?: string;
}

/** 一轮：同一个 ts 的一问一答（孤零一条也单独成组）。 */
interface MemoryGroup {
  ts: number;
  messages: MemoryMessage[];
}

/** 记忆分区自己的小状态：当前看哪只宠物、它的历史、在途标记。 */
export const memoryView: {
  petId: string;
  messages: MemoryMessage[] | null;
  rounds: number;
  loading: boolean;
  error: string;
  /** 会话记忆一次显示多少轮（「显示更早」每次 +20，只在内存里）。 */
  limit: number;
} = { petId: '', messages: null, rounds: 0, loading: false, error: '', limit: 10 };

/** 轮次分组：一轮 = 一问一答（同一个 ts）。 */
export function groupRounds(messages: readonly MemoryMessage[]): MemoryGroup[] {
  const groups: MemoryGroup[] = [];
  for (const message of messages) {
    const ts = Number(message && message.ts) || 0;
    const last = groups[groups.length - 1];
    if (last && last.ts === ts) last.messages.push(message);
    else groups.push({ ts, messages: [message] });
  }
  return groups;
}

/** 一条消息压成一行摘要（正文不进 DOM 全量，避免长对话把页面撑爆）。 */
export function messagePreview(message: MemoryMessage): string {
  const text = typeof message.content === 'string' ? message.content : '';
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 60 ? flat.slice(0, 60) + '…' : flat || '（空）';
}

/** 载入某只宠物的历史明细。 */
export async function loadMemoryHistory(petId: string): Promise<void> {
  memoryView.petId = petId;
  memoryView.limit = 10;
  memoryView.loading = true;
  memoryView.error = '';
  renderMemory();
  try {
    const result = await callApi<{ messages?: unknown; rounds?: unknown }>(
      'GET',
      '/chat?pet=' + encodeURIComponent(petId) + '&rounds=200',
    );
    memoryView.messages = Array.isArray(result?.messages) ? (result.messages as MemoryMessage[]) : [];
    memoryView.rounds = Number(result?.rounds) || 0;
  } catch (error) {
    memoryView.messages = null;
    memoryView.error = error instanceof Error ? error.message : String(error);
  } finally {
    memoryView.loading = false;
    renderMemory();
  }
}

/** 删掉一轮（ts 是该轮两条共用的时间戳）。 */
export async function deleteMemoryRound(petId: string, ts: number): Promise<void> {
  const ok = await confirmDialog({
    title: '删掉这一轮记忆',
    text: '删除后这一问一答都不会再进上下文；其余轮次不受影响。',
    confirmLabel: '删除',
    danger: true,
  });
  if (!ok) return;
  try {
    await callApi('DELETE', '/chat?pet=' + encodeURIComponent(petId) + '&ts=' + String(ts));
  } catch (error) {
    memoryView.error = error instanceof Error ? error.message : String(error);
    renderMemory();
    return;
  }
  await loadOverview();
  await loadMemoryHistory(petId);
}

/** 记忆分区：概览 + 长期记忆摘要 + 当前宠物的历史明细。 */
export function renderMemory(): void {
  const host = byId('memory-cards');
  if (!host || !overview) return;
  const pets = currentPets();
  const overviewData = (overview.memoryOverview ?? {}) as {
    pets?: { petId?: string; rounds?: number; messages?: number; entry?: string; lastTs?: number }[];
    orphans?: { petId?: string; messages?: number }[];
    fileBytes?: number;
  };
  const rows = Array.isArray(overviewData.pets) ? overviewData.pets : [];
  const orphans = Array.isArray(overviewData.orphans) ? overviewData.orphans : [];
  const fileBytes = Number(overviewData.fileBytes) || 0;

  // 概览：每只宠物的轮数 / 条数 / 最后一次。
  const overviewRows: HTMLElement[] =
    rows.length === 0
      ? [
          emptyState('还没有任何对话记忆。聊过之后这里会按宠物统计轮数。', {
            label: '去聊天',
            onClick: () => {
              const tab = byId('tab-chat');
              if (tab) tab.click();
            },
          }),
        ]
      : rows.map((one) =>
          rowItem(
            '☰',
            String(one.petId || '—') + ' · ' + String(one.rounds || 0) + ' 轮 / ' + String(one.messages || 0) + ' 条',
            '条目 ' + String(one.entry || '—') + ' · 最后一次 ' + sinceText(one.lastTs),
            badge(Number(one.rounds) > 0 ? 'ok' : 'off', Number(one.rounds) > 0 ? '有记忆' : '空'),
          ),
        );
  if (orphans.length > 0) {
    overviewRows.push(
      rowItem(
        '⌫',
        '已删宠物的残留：' + String(orphans.length) + ' 桶',
        orphans.map((one) => String(one.petId || '—') + '(' + String(one.messages || 0) + ')').join('、'),
        badge('warn', '可清理'),
      ),
    );
  }

  // 长期记忆摘要（表单在下面）。
  const memoryId = state.globals?.memory?.provider ? String(state.globals.memory.provider) : '';
  const providersBag = (overview.memoryProviders ?? {}) as { providers?: unknown };
  const memoryName = memoryId ? nameIn(providersBag.providers, memoryId) : '内置记忆（只带最近若干轮）';
  // 外部地址只在真的用 PowerContext 时才有意义：默认配置里也填着一个地址，照实显示会误导。
  const powerconf = state.globals?.memory?.powercontext ?? null;
  const endpoint = memoryId === POWERCONTEXT_ID && powerconf ? String(powerconf.endpoint || '') : '';
  const longTermRows: HTMLElement[] = [
    rowItem('▤', '记忆实现', memoryName, badge('ok', memoryId ? '已配置' : '内置')),
    rowItem('⇢', '外部地址', endpoint || '（不需要）', badge('off', endpoint ? '已填' : '未用')),
  ];

  // 会话记忆：宠物选择 + 逐轮明细。
  const petId = memoryView.petId || (pets[0] && pets[0].id) || '';
  const selector = createSelect(
    pets.map((one) => ({ value: String(one.id), label: String(one.name || one.id) })),
    petId,
    (picked) => void loadMemoryHistory(picked),
  );
  selector.root.id = 'memory-pet';

  const roundNodes: HTMLElement[] = [];
  if (memoryView.loading) roundNodes.push(make('p', { class: 'empty', text: '正在读取历史…' }));
  else if (memoryView.error !== '')
    roundNodes.push(make('p', { class: 'note warn', text: '读取失败：' + memoryView.error }));
  else if ((memoryView.messages ?? []).length === 0)
    roundNodes.push(make('p', { class: 'empty', text: petId ? '这只还没有对话记忆。' : '先在「宠物」分区建一只。' }));
  else {
    const allGroups = groupRounds(memoryView.messages ?? []);
    const shownGroups = allGroups.slice(-Math.max(1, memoryView.limit));
    const hiddenRounds = allGroups.length - shownGroups.length;
    if (allGroups.length > 0) {
      roundNodes.push(
        make('p', {
          class: 'fieldHint',
          text: '共 ' + String(allGroups.length) + ' 轮，显示最近 ' + String(shownGroups.length) + ' 轮',
        }),
      );
    }
    for (const group of shownGroups) {
      const pieces = group.messages.map((message) =>
        make('p', { class: 'memoryLine', text: (message.role === 'user' ? '我：' : '它：') + messagePreview(message) }),
      );
      roundNodes.push(
        make('div', { class: 'rowItem' }, [
          make('span', { class: 'rowIcon', text: '◷' }),
          make('div', { class: 'rowMain' }, [
            make('span', { class: 'rowTitle', text: sinceText(group.ts) + ' · ' + String(group.ts) }),
            make('div', { class: 'memoryLines' }, pieces),
          ]),
          make('span', { class: 'rowActions' }, [
            make('button', {
              class: 'btn ghost',
              type: 'button',
              text: '删这一轮',
              onclick: () => void deleteMemoryRound(petId, group.ts),
            }),
          ]),
        ]),
      );
    }
    if (hiddenRounds > 0) {
      roundNodes.push(
        make('button', {
          class: 'btn ghost toolMore',
          type: 'button',
          text: '显示更早的 ' + String(hiddenRounds) + ' 轮',
          onclick: () => {
            memoryView.limit += 20;
            renderMemory();
          },
        }),
      );
    }
  }

  const totalRounds = rows.reduce((sum, one) => sum + (Number(one.rounds) || 0), 0);
  const totalMessages = rows.reduce((sum, one) => sum + (Number(one.messages) || 0), 0);
  const petLabel = (pets.find((one) => one.id === petId)?.name as string | undefined) || petId || '未选择宠物';
  mount(host, [
    foldCard(
      '记忆概览',
      rows.length === 0
        ? '还没有任何对话记忆'
        : '共 ' +
            String(totalRounds) +
            ' 轮 / ' +
            String(totalMessages) +
            ' 条 · 文件 ' +
            String(Math.round(fileBytes / 1024)) +
            ' KiB',
      [make('div', { class: 'rowList' }, overviewRows)],
    ),
    foldCard('长期记忆摘要', '记忆实现：' + memoryName + (endpoint ? ' · 外部地址已填' : ' · 使用内置'), [
      make('div', { class: 'rowList' }, longTermRows),
    ]),
    foldCard('会话记忆', petLabel + ' · 共 ' + String(memoryView.rounds || 0) + ' 轮 · 一轮 = 一问一答', [
      make('div', { class: 'field' }, [
        make('span', { class: 'fieldLabel', text: '看哪只宠物' }),
        selector.root as unknown as HTMLElement,
      ]),
      make('div', { class: 'rowList' }, roundNodes),
      make('div', { class: 'testRow' }, [
        make('button', {
          class: 'btn ghost',
          type: 'button',
          text: '刷新',
          onclick: () => void loadMemoryHistory(petId),
        }),
        make('span', { class: 'status', text: '按时间倒序（最新在下面），每次多显示 20 轮' }),
      ]),
    ]),
    // 长期记忆的配置表单由 pets 渲染到 chrome 里静态的 #memory-config（这里不能重建它，否则表单会被抹掉）。
  ]);
}
