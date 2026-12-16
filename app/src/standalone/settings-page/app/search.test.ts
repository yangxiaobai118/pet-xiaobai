/**
 * 设置搜索的纯排序逻辑：标题命中优先，其次分区名 / 说明 / 卡片标题；空查询不出结果。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { installFakeDom } from './testing/fake-dom.ts';
import type { SettingsSearchHit } from './search.ts';

installFakeDom();
const search = await import('./search.ts');

const hits: SettingsSearchHit[] = [
  {
    tab: 'model',
    tabTitle: '模型',
    title: '模型连接',
    hint: 'DeepSeek 官方 · deepseek-flash · 密钥已保存',
    card: '模型连接',
    kind: 'card',
  },
  {
    tab: 'model',
    tabTitle: '模型',
    title: '接口地址（Base URL）',
    hint: '接口地址说明',
    card: '模型连接',
    kind: 'item',
  },
  { tab: 'settings', tabTitle: '设置', title: '外观', hint: '当前：经典', card: '外观', kind: 'card' },
  { tab: 'mcp', tabTitle: 'MCP', title: 'mcp:server:list', hint: '列出服务', card: '工具与权限', kind: 'item' },
];

test('搜索排序：完全匹配 → 前缀 → 包含 → 分区 / 说明 / 卡片；空查询返回空', () => {
  assert.deepEqual(search.filterSettingsHits(hits, ''), []);
  assert.deepEqual(
    search.filterSettingsHits(hits, '模型').map((one) => one.title),
    ['模型连接', '接口地址（Base URL）'],
    '先命中标题，再命中说明里的模型',
  );
  assert.equal(search.filterSettingsHits(hits, '接口地址')[0]?.title, '接口地址（Base URL）');
  assert.equal(search.filterSettingsHits(hits, 'Base URL')[0]?.title, '接口地址（Base URL）', '说明可搜');
  assert.equal(search.filterSettingsHits(hits, 'mcp:server:list')[0]?.title, 'mcp:server:list');
  assert.equal(search.filterSettingsHits(hits, 'MCP')[0]?.tab, 'mcp', '分区名可搜');
  assert.equal(search.filterSettingsHits(hits, '经典')[0]?.title, '外观', '说明文字可搜');
  assert.equal(search.filterSettingsHits(hits, 'zzz').length, 0);
  assert.equal(search.filterSettingsHits(hits, '模型', 1).length, 1, 'limit 生效');
});
