/**
 * 模型分区的「模型状态」卡（A1 迁移补漏：`script/overview.ts` 里的 `renderModelStatus`）。
 *
 * 只反映此刻的可用性：对话模型 / 首字延迟 / 余额查询各一行；要改去下面的「模型连接」表单。
 * @module pet-xiaobai/src/standalone/settings-page/app/model-status
 */

import { byId, make, state } from './core.ts';
import { overview } from './overview.ts';
import { badge, foldCard, mount, nameIn, rowItem } from './rows.ts';

/** 画模型状态卡（数据没到齐就什么都不做）。 */
export function renderModelStatus(): void {
  const host = byId('model-status');
  if (!host || !overview) return;
  const ai = (overview.ai ?? {}) as { services?: unknown; service?: unknown; model?: unknown; hasKey?: unknown };
  const services = Array.isArray(ai.services) ? ai.services : [];
  const rows: HTMLElement[] = [];

  rows.push(
    rowItem(
      '◈',
      '对话模型',
      (nameIn(services, ai.service) || '未选服务商') + ' · ' + (ai.model ? String(ai.model) : '未选模型'),
      ai.hasKey && ai.model ? badge('ok', '已配置') : badge('warn', '待配置'),
    ),
  );

  const latency = (overview.latency ?? {}) as {
    models?: Record<string, { average?: number }>;
    thresholdMs?: number;
  };
  const models = latency.models && typeof latency.models === 'object' ? latency.models : {};
  let slowest: { key: string; average?: number } | null = null;
  for (const key of Object.keys(models)) {
    const reading = models[key] ?? {};
    if (Number(reading.average) > Number(slowest?.average ?? 0)) slowest = { key, average: reading.average };
  }
  rows.push(
    rowItem(
      '⏱',
      '首字延迟',
      slowest
        ? slowest.key +
            ' · 窗口均值 ' +
            String(Math.round(Number(slowest.average) || 0)) +
            'ms（门禁 ' +
            String(latency.thresholdMs || 0) +
            'ms）'
        : '还没有样本（发一条对话或碎碎念就会记一笔）',
      slowest
        ? Number(slowest.average) > Number(latency.thresholdMs || 0)
          ? badge('warn', '偏慢')
          : badge('ok', '正常')
        : badge('off', '无样本'),
    ),
  );

  // 余额：选了哪家就显示哪家，空串 = 跟随当前对话服务商（与配置语义一致）。
  const balanceId = state.globals?.balanceProvider ? String(state.globals.balanceProvider) : '';
  const balanceBag = (overview.balanceProviders ?? {}) as { providers?: unknown };
  rows.push(
    rowItem(
      '¥',
      '余额查询',
      balanceId ? nameIn(balanceBag.providers, balanceId) : '跟随当前对话服务商',
      badge('ok', '可用'),
    ),
  );

  const hint =
    (nameIn(services, ai.service) || '未选服务商') +
    ' · ' +
    (ai.model ? String(ai.model) : '未选模型') +
    ' · ' +
    (ai.hasKey && ai.model ? '已配置' : '待配置');
  mount(host, [foldCard('模型状态', hint, [make('div', { class: 'rowList' }, rows)])]);
}
