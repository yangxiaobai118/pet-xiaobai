/**
 * 宠物包卡片（A1 迁移：`script/pet-pack.ts`）：导出当前条目的配置与素材、导入别人给的包。
 *
 * 包就是数据根下 `pet-packs/<名字>/` 的一个目录；导入会重读配置，所以先拦住未保存的改动。
 * @module pet-xiaobai/src/standalone/settings-page/app/pet-pack
 */

import { byId, callApi, make, state } from './core.ts';
import { confirmDialog } from './overlay.ts';
import { panels } from './registry.ts';
import { badge, cardWith as card, mount, rowItem, sinceText } from './rows.ts';

/** 清单里的一只宠物包。 */
interface PetPack {
  name?: string;
  entry?: string;
  files?: number;
  bytes?: number;
  createdAt?: string;
  problem?: string;
}

/** 宠物包视图：packs = null 表示还没读到；busy 时按钮全禁。 */
export const petPackView: {
  packs: PetPack[] | null;
  dir: string;
  busy: boolean;
  message: string;
  failed: boolean;
} = { packs: null, dir: '', busy: false, message: '', failed: false };

/** 字节数显示：宠物包里大头是图片，只留一位小数。 */
export function packBytes(bytes: unknown): string {
  const value = Number(bytes) || 0;
  if (value < 1024) return String(value) + ' B';
  if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
  return (value / 1024 / 1024).toFixed(1) + ' MB';
}

/** 包的时刻：清单里是 ISO 串，读不出来就当没有。 */
export function packTime(createdAt: unknown): string {
  const ts = Date.parse(String(createdAt || ''));
  return Number.isFinite(ts) ? sinceText(ts) : '—';
}

/** 拉一次包清单并重画。 */
export async function loadPetPacks(): Promise<void> {
  try {
    const body = await callApi<{ packs?: unknown; dir?: unknown }>('GET', '/pet-packs');
    petPackView.packs = Array.isArray(body?.packs) ? (body.packs as PetPack[]) : [];
    petPackView.dir = typeof body?.dir === 'string' ? body.dir : '';
  } catch (error) {
    petPackView.packs = null;
    petPackView.failed = true;
    petPackView.message = error instanceof Error ? error.message : String(error);
  }
  renderPetPackCards();
}

/** 导出当前条目（只有文件宠物有素材根，main 条目导不出来）。 */
export async function exportPetPack(): Promise<void> {
  if (petPackView.busy || state.entry === 'main') return;
  petPackView.busy = true;
  petPackView.failed = false;
  petPackView.message = '正在导出…';
  renderPetPackCards();
  try {
    const body = await callApi<{ ok?: boolean; pack?: { dir?: string }; message?: string; reason?: string }>(
      'POST',
      '/pet-packs/export',
      { entry: state.entry },
    );
    if (!body || body.ok === false) {
      petPackView.failed = true;
      petPackView.message = String(body?.message || body?.reason || '宿主拒绝了这次导出。');
      return;
    }
    petPackView.message = '已导出：' + String(body.pack?.dir || '');
  } catch (error) {
    petPackView.failed = true;
    petPackView.message = error instanceof Error ? error.message : String(error);
  } finally {
    petPackView.busy = false;
  }
  await loadPetPacks();
}

/** 导入一个包；目标已存在时先问一次覆盖。 */
export async function restorePetPack(name: string): Promise<void> {
  if (petPackView.busy) return;
  if (state.dirty) {
    petPackView.failed = true;
    petPackView.message = '有未保存的改动，先保存再导入（导入会重读配置）。';
    renderPetPackCards();
    return;
  }
  petPackView.busy = true;
  petPackView.failed = false;
  petPackView.message = '正在导入…';
  renderPetPackCards();
  let ok = false;
  try {
    let body = await callApi<{
      ok?: boolean;
      needOverwrite?: boolean;
      message?: string;
      reason?: string;
      pack?: { entry?: string; files?: number; trashed?: boolean };
    }>('POST', '/pet-packs/import', { name });
    if (body && body.ok === false && body.needOverwrite === true) {
      const confirmed = await confirmDialog({
        title: '覆盖导入宠物包',
        text: String(body.message || '') + '\n继续会把这套现有文件移到 pet-trash/ 再导入。',
        confirmLabel: '覆盖导入',
        danger: true,
      });
      if (!confirmed) {
        petPackView.message = '已取消导入。';
        petPackView.failed = false;
        return;
      }
      petPackView.message = '正在覆盖导入…';
      renderPetPackCards();
      body = await callApi<typeof body>('POST', '/pet-packs/import', { name, overwrite: true });
    }
    if (!body || body.ok === false) {
      petPackView.failed = true;
      petPackView.message = String(body?.message || body?.reason || '宿主拒绝了这次导入。');
      return;
    }
    petPackView.message =
      '已导入「' +
      String(body.pack?.entry || '') +
      '」（' +
      String(body.pack?.files || 0) +
      ' 个文件）' +
      (body.pack?.trashed ? '，旧的已移到 pet-trash/' : '');
    ok = true;
  } catch (error) {
    petPackView.failed = true;
    petPackView.message = error instanceof Error ? error.message : String(error);
  } finally {
    petPackView.busy = false;
    renderPetPackCards();
  }
  // 只有成功才重读配置：失败时保留用户手上的草稿，别把编辑冲掉。
  if (ok) await panels().loadPets?.();
  await loadPetPacks();
}

/** 重画宠物包卡：只换这一张，不动条目卡与草稿。 */
export function renderPetPackCards(): void {
  mount(byId('pet-pack-card'), [petPackCard()]);
}

/** 宠物包卡片（宠物分区里，条目切换上方那张实例卡之后）。 */
export function petPackCard(): HTMLElement {
  const packs = petPackView.packs;
  const rows: HTMLElement[] = [];
  if (packs === null) {
    rows.push(make('p', { class: 'empty', text: petPackView.failed ? '读不到宠物包清单。' : '正在读取宠物包…' }));
  } else if (packs.length === 0) {
    rows.push(make('p', { class: 'empty', text: '还没有导出过宠物包。点下面的按钮把当前条目打成一只宠物包。' }));
  } else {
    for (const pack of packs) {
      const usable = !pack.problem;
      rows.push(
        rowItem(
          '▣',
          // 标题给素材根（导入后条目页签就叫这个），目录名放说明里——两者不同，混在一起读不出差别。
          usable ? String(pack.entry || '') : String(pack.name || ''),
          usable
            ? String(pack.name || '') +
                ' · ' +
                String(pack.files || 0) +
                ' 个文件 · ' +
                packBytes(pack.bytes) +
                ' · ' +
                packTime(pack.createdAt)
            : String(pack.problem || '包不可用'),
          usable
            ? make('button', {
                class: 'btn',
                type: 'button',
                text: petPackView.busy ? '导入中…' : '导入',
                disabled: petPackView.busy,
                onclick: () => void restorePetPack(String(pack.name || '')),
              })
            : badge('warn', '不可用'),
        ),
      );
    }
  }
  // 包目录也亮出来：搬移就是靠文件管理器往这个目录里放/取，路径不给等于让人自己猜。
  if (petPackView.dir) rows.push(rowItem('▤', '包目录', petPackView.dir, badge('off', '本机')));
  const exportable = state.entry !== 'main';
  return card(
    '宠物包',
    '导出 = 把当前条目的配置与素材（表情包、动画、角色图）打成目录，存在数据根的 pet-packs/ 下；' +
      '拷到别的机器放进同一个目录就能导入。导出的是已保存到磁盘的那一份。',
    [
      make('div', { class: 'rowList' }, rows),
      make('div', { class: 'testRow' }, [
        make('button', {
          class: 'btn',
          type: 'button',
          text: petPackView.busy ? '处理中…' : '导出当前宠物',
          disabled: petPackView.busy || !exportable,
          onclick: () => void exportPetPack(),
        }),
        make('span', {
          class: petPackView.failed ? 'status error' : 'status',
          text:
            petPackView.message ||
            (exportable
              ? '覆盖导入会把旧那套移到 pet-trash/，可恢复'
              : '「默认条目」不是文件宠物，先切到某个条目再导出'),
        }),
      ]),
    ],
  );
}
