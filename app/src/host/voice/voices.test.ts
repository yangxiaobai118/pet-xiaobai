/**
 * 内置音色清单与音色 id 迁移的行为测试（src/host/voice/voices.ts）。
 * 钉住三件事：默认音色真的在清单里且唯一标记；清单 id 不带前缀；旧实现的 id 能迁到现行实现。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AZURE_PROVIDER_ID, DEFAULT_VOICE, LEGACY_EDGE_PROVIDER_ID, VOICES, migrateLegacyVoiceId } from './voices.ts';

test('DEFAULT_VOICE：必须在清单里，且恰好一个 default', () => {
  assert.equal(
    VOICES.some((voice) => voice.id === DEFAULT_VOICE),
    true,
    '默认音色不能落在清单外',
  );
  const defaults = VOICES.filter((voice) => voice.default);
  assert.equal(defaults.length, 1, 'default 标记必须唯一');
  assert.equal(defaults[0]?.id, DEFAULT_VOICE);
});

test('清单里的音色 id 不含 provider 前缀：前缀由注册表统一加', () => {
  for (const voice of VOICES) {
    assert.equal(voice.id.includes('/'), false, `音色 id 不能自带前缀: ${voice.id}`);
  }
});

test('migrateLegacyVoiceId：旧实现的限定 id 换成现行实现，音色名不变', () => {
  assert.equal(
    migrateLegacyVoiceId(LEGACY_EDGE_PROVIDER_ID + '/' + DEFAULT_VOICE),
    AZURE_PROVIDER_ID + '/' + DEFAULT_VOICE,
    '旧音色必须能迁到现行实现，否则老用户升级后突然念不出声',
  );
  assert.equal(migrateLegacyVoiceId(AZURE_PROVIDER_ID + '/' + DEFAULT_VOICE), AZURE_PROVIDER_ID + '/' + DEFAULT_VOICE);
  assert.equal(migrateLegacyVoiceId('deepseek/stella'), 'deepseek/stella', '其它实现不受影响');
  assert.equal(migrateLegacyVoiceId('没有前缀'), '没有前缀', '脏值原样返回，交给注册表判不存在');
  assert.equal(migrateLegacyVoiceId(LEGACY_EDGE_PROVIDER_ID + '/'), AZURE_PROVIDER_ID + '/', '空音色段也照换前缀');
});
