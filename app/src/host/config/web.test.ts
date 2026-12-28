/**
 * `main.web` 配置段的校验与归一测试。
 *
 * 公开网关是安全边界，配置写错不能悄悄变成「任何来源都能调用」或「监听所有网卡」；
 * 这里的用例钉住默认值、白名单来源的形状与越界值。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readWebConfig, webValid, originAllowed, WEB_DEFAULTS } from './web.ts';

test('默认关闭、空来源白名单、只监听回环使用的端口的默认配置是合法且安全的', () => {
  assert.equal(WEB_DEFAULTS.enabled, false);
  assert.deepEqual(WEB_DEFAULTS.allowedOrigins, []);
  assert.equal(WEB_DEFAULTS.trustProxy, false);
  assert.equal(webValid(WEB_DEFAULTS), true);
});

test('webValid 接受合法的部分配置与完整配置', () => {
  assert.equal(webValid({}), true);
  assert.equal(webValid({ enabled: true, allowedOrigins: ['https://www.soulcold.com'] }), true);
  assert.equal(webValid({ port: 7341, sessionTtlMin: 5, historyRounds: 0 }), true);
  assert.equal(webValid({ maxInputChars: 8000, requestsPerMinute: 600, messagesPerDay: 10000 }), true);
  assert.equal(webValid({ petId: 'main' }), true);
  assert.equal(webValid({ trustProxy: true }), true);
});

test('webValid 拒绝通配符、带路径的来源与畸形来源', () => {
  for (const bad of [
    { allowedOrigins: ['*'] },
    { allowedOrigins: ['https://www.soulcold.com/'] },
    { allowedOrigins: ['https://www.soulcold.com/pet'] },
    { allowedOrigins: ['javascript:alert(1)'] },
    { allowedOrigins: ['https://user:pass@www.soulcold.com'] },
    { allowedOrigins: 'https://www.soulcold.com' },
  ]) {
    assert.equal(webValid(bad), false, JSON.stringify(bad));
  }
});

test('webValid 拒绝越界数值、错误布尔与未知键', () => {
  for (const bad of [
    { enabled: 'yes' },
    { port: 0 },
    { port: 65536 },
    { port: 1.5 },
    { sessionTtlMin: 4 },
    { sessionTtlMin: 10081 },
    { historyRounds: -1 },
    { historyRounds: 51 },
    { maxInputChars: 0 },
    { maxInputChars: 8001 },
    { requestsPerMinute: 601 },
    { messagesPerDay: 0 },
    { trustProxy: 1 },
    { unknown: true },
  ]) {
    assert.equal(webValid(bad), false, JSON.stringify(bad));
  }
});

test('readWebConfig 只填缺省、不接收非法值', () => {
  const partial = readWebConfig({ enabled: true, allowedOrigins: ['https://www.soulcold.com'] });
  assert.equal(partial.enabled, true);
  assert.deepEqual(partial.allowedOrigins, ['https://www.soulcold.com']);
  assert.equal(partial.port, WEB_DEFAULTS.port);
  assert.equal(partial.maxInputChars, WEB_DEFAULTS.maxInputChars);
  assert.equal(partial.trustProxy, false);
  const dirty = readWebConfig({ enabled: true, allowedOrigins: ['*'], port: 0, historyRounds: -4 });
  assert.equal(dirty.enabled, true);
  assert.deepEqual(dirty.allowedOrigins, []);
  assert.equal(dirty.port, WEB_DEFAULTS.port);
  assert.equal(dirty.historyRounds, WEB_DEFAULTS.historyRounds);
});

test('originAllowed 精确匹配白名单，也允许同源；无 Origin 的 curl 请求放行', () => {
  const allow = ['https://www.soulcold.com', 'https://soulcold.com'];
  assert.equal(originAllowed('https://www.soulcold.com', allow, 'pet.soulcold.com', 'https'), true);
  assert.equal(originAllowed('https://evil.example', allow, 'pet.soulcold.com', 'https'), false);
  assert.equal(originAllowed('https://pet.soulcold.com', allow, 'pet.soulcold.com', 'https'), true);
  assert.equal(originAllowed('http://pet.soulcold.com', allow, 'pet.soulcold.com', 'https'), false);
  assert.equal(originAllowed(undefined, allow, 'pet.soulcold.com', 'https'), true);
});
