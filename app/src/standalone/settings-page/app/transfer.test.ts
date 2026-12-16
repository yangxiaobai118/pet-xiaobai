/**
 * 设置导入导出的纯逻辑：只导出界面 / 全局偏好（不带密钥、宠物、MCP），导入按白名单校验。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { GlobalsDraft } from './drafts.ts';
import { buildSettingsExport, parseSettingsExport, SETTINGS_TRANSFER_FORMAT } from './transfer.ts';

/** 一份最小可序列化的 GlobalsDraft（memory/mcp 故意存在，验证不会被导出）。 */
const globals = {
  appearance: 'glass',
  scheme: 'dark',
  notificationsEnabled: false,
  notifyWhenFocused: true,
  clickSoundEnabled: false,
  nameTooltipEnabled: true,
  automationSilent: true,
  whisperImageEnabled: false,
  chatImageEnabled: true,
  chatAnimationEnabled: false,
  confineToScreen: true,
  trayEnabled: false,
  voiceEnabled: true,
  voiceName: 'azure/x',
  speechProvider: '',
  balanceProvider: '',
  environmentCity: '扬州',
  voiceVolume: 0.6,
  voiceWhisperEnabled: false,
  voiceTodoEnabled: true,
  voiceNotifyEnabled: true,
  physics: { gravity: 1 },
  font: { family: 'f' },
  animationWeights: { idle: 10, turn: 10, move: 10 },
  chatMemoryRounds: 12,
  chatImageLimit: 6,
  notePanelScale: 1,
  memory: {
    provider: 'powercontext',
    powercontext: { endpoint: 'http://x', token: 'secret-token', optimizeQuery: false },
  },
  mcp: {
    permissions: { 'a:b': { allow: true } },
    autoApproveReadOnly: false,
    approvalTimeoutSec: 30,
    allowedRunners: ['node'],
  },
} as unknown as GlobalsDraft;

test('导出：带 format/version，只含界面与全局偏好，不含密钥 / 宠物 / MCP / memory', () => {
  const text = buildSettingsExport(globals);
  const raw = JSON.parse(text) as { format?: unknown; version?: unknown; settings?: Record<string, unknown> };
  assert.equal(raw.format, SETTINGS_TRANSFER_FORMAT);
  assert.equal(raw.version, 1);
  const settings = raw.settings ?? {};
  assert.equal(settings.appearance, 'glass');
  assert.equal(settings.scheme, 'dark');
  assert.equal(settings.chatMemoryRounds, 12);
  assert.equal(settings.environmentCity, '扬州');
  assert.equal('memory' in settings, false);
  assert.equal('mcp' in settings, false);
  assert.equal(JSON.stringify(raw).includes('secret-token'), false, '不能带出记忆令牌');
  assert.equal(JSON.stringify(raw).includes('pets'), false, '不能带出宠物');
});

test('导入：原样往返；未知字段忽略；非本格式 / 类型不对 / 空设置都拒绝', () => {
  const raw = JSON.parse(buildSettingsExport(globals)) as { settings: Record<string, unknown> };
  const round = parseSettingsExport(JSON.stringify(raw));
  assert.equal(round.ok, true);
  if (round.ok) {
    assert.equal(round.values.appearance, 'glass');
    assert.equal(round.values.scheme, 'dark');
    assert.equal(round.values.chatImageLimit, 6);
  }

  const extra = parseSettingsExport(
    JSON.stringify({ format: SETTINGS_TRANSFER_FORMAT, version: 1, settings: { ...raw.settings, unknownKey: 1 } }),
  );
  assert.equal(extra.ok, true, '未知扩展字段忽略');

  assert.equal(parseSettingsExport('not json').ok, false);
  assert.equal(parseSettingsExport(JSON.stringify({ format: 'other', version: 1, settings: {} })).ok, false);
  assert.equal(
    parseSettingsExport(JSON.stringify({ format: SETTINGS_TRANSFER_FORMAT, version: 2, settings: {} })).ok,
    false,
  );
  assert.equal(
    parseSettingsExport(
      JSON.stringify({
        format: SETTINGS_TRANSFER_FORMAT,
        version: 1,
        settings: { ...raw.settings, voiceVolume: 'loud' },
      }),
    ).ok,
    false,
    '字段类型不对整份拒绝',
  );
  assert.equal(
    parseSettingsExport(JSON.stringify({ format: SETTINGS_TRANSFER_FORMAT, version: 1, settings: { unknownKey: 1 } }))
      .ok,
    false,
    '没有可用字段',
  );
});
