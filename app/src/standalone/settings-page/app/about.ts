/**
 * 「关于」折叠卡（P0）：版本 / 数据目录 / 日志 / 仓库。
 *
 * 数据来源：版本与仓库地址来自启动数据（服务端读 package.json）；数据目录取 `/config/meta` 的
 * storage（`userData` 那条，缺了回落到用户配置路径），日志取 `meta.logs`。
 * 整卡用 `<details>` 折叠，放在「设置」分区最底部；文案与路径都允许选中复制。
 * @module pet-xiaobai/src/standalone/settings-page/app/about
 */
import { boot, byId, make, state } from './core.ts';
import { foldCard, mount } from './rows.ts';

/** 一条「键 — 值」行。 */
function aboutRow(key: string, value: string): HTMLElement {
  return make('div', { class: 'aboutRow' }, [
    make('span', { class: 'aboutKey', text: key }),
    make('span', { class: 'aboutValue', text: value }),
  ]);
}

/** 仓库行：有地址就是可点的外链，没有就只写「未提供」。 */
function repoRow(): HTMLElement {
  const url = (boot.repoUrl ?? '').trim();
  const value =
    url === ''
      ? make('span', { class: 'aboutValue', text: '未提供' })
      : make('a', { class: 'aboutLink', href: url, target: '_blank', rel: 'noopener noreferrer', text: url });
  return make('div', { class: 'aboutRow' }, [make('span', { class: 'aboutKey', text: '仓库' }), value]);
}

/** 数据目录：优先 meta.storage 的 userData，其次用户配置路径。 */
function dataDirOf(meta: Record<string, unknown>): string {
  const storage = Array.isArray(meta.storage) ? (meta.storage as { key?: unknown; path?: unknown }[]) : [];
  const userData = storage.find((one) => one && one.key === 'userData');
  if (userData && typeof userData.path === 'string' && userData.path !== '') return userData.path;
  return typeof meta.user === 'string' ? meta.user : '';
}

/** 发布页行：点击打开最新 Release（「检查更新」）。 */
function releasesRow(): HTMLElement {
  const url = (boot.releasesUrl ?? '').trim();
  const value =
    url === ''
      ? make('span', { class: 'aboutValue', text: '未提供' })
      : make('a', {
          class: 'aboutLink',
          href: url,
          target: '_blank',
          rel: 'noopener noreferrer',
          text: '检查更新（GitHub Releases）',
        });
  return make('div', { class: 'aboutRow' }, [make('span', { class: 'aboutKey', text: '检查更新' }), value]);
}

/** 关于折叠卡本体（默认收起；和其他分区共用同一个 foldCard 外观）。 */
export function aboutCard(): HTMLElement {
  const meta = (state.meta ?? {}) as Record<string, unknown>;
  const version = (boot.version ?? '').trim() || '未知';
  const dataDir = dataDirOf(meta);
  const logs = typeof meta.logs === 'string' ? meta.logs : '';
  return foldCard('关于', '版本、数据目录、日志、仓库与更新', [
    aboutRow('版本', version),
    aboutRow('数据目录', dataDir === '' ? '读不到' : dataDir),
    aboutRow('日志', logs === '' ? '读不到' : logs),
    repoRow(),
    releasesRow(),
  ]);
}

/** 把关于卡挂到 `#about-card`（启动读配置后由 boot 调用）。 */
export function renderAboutCard(): void {
  const host = byId('about-card');
  if (!host) return;
  mount(host, [aboutCard()]);
}
