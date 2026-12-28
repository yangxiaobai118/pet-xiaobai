/**
 * 公开网关的匿名会话、历史窗口与滑动窗口限流测试。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  dayKeyOf,
  historyWindow,
  readCookie,
  SlidingWindowLimiter,
  WebSessionStore,
  WEB_SESSION_COOKIE,
} from './sessions.ts';

test('Cookie 解析：只取命名的值，缺失或畸形返回空串', () => {
  assert.equal(readCookie('a=1; pet_web_session=abc; b=2', WEB_SESSION_COOKIE), 'abc');
  assert.equal(readCookie('pet_web_session=abc; pet_web_session=def', WEB_SESSION_COOKIE), 'abc');
  assert.equal(readCookie(undefined, WEB_SESSION_COOKIE), '');
  assert.equal(readCookie('a=1', WEB_SESSION_COOKIE), '');
  assert.equal(readCookie('a=1; pet_web_session=; b=2', WEB_SESSION_COOKIE), '');
});

test('历史窗口按轮截尾：0 轮为空、1 轮两条、超过总长保持原样', () => {
  const messages = [1, 2, 3, 4, 5];
  assert.deepEqual(historyWindow(messages, 0), []);
  assert.deepEqual(historyWindow(messages, 1), [4, 5]);
  assert.deepEqual(historyWindow(messages, 3), [1, 2, 3, 4, 5]);
});

test('会话创建 / 过期 / 上限淘汰与历史裁剪', () => {
  let now = 1_000_000;
  let seq = 0;
  const store = new WebSessionStore({
    ttlMs: 10_000,
    maxSessions: 2,
    maxHistoryRounds: 2,
    now: () => now,
    randomToken: () => 'token-' + String(++seq),
  });
  const first = store.create();
  assert.equal(first.token, 'token-1');
  now += 5_000;
  assert.equal(store.get('token-1')?.token, 'token-1');
  now += 11_000;
  assert.equal(store.get('token-1'), undefined);
  const second = store.create();
  const third = store.create();
  assert.equal(store.size(), 2);
  const fourth = store.create();
  assert.equal(store.size(), 2);
  assert.ok(second.token !== fourth.token && third.token !== fourth.token);
  fourth.messages = [1, 2, 3, 4, 5, 6].map((index) => ({
    role: index % 2 === 0 ? ('assistant' as const) : ('user' as const),
    content: String(index),
    ts: index,
  }));
  store.trim(fourth);
  assert.deepEqual(
    fourth.messages.map((message) => message.content),
    ['3', '4', '5', '6'],
  );
  store.clearHistory(fourth);
  assert.equal(fourth.messages.length, 0);
});

test('每日计数跨天重置，且日期键按 UTC', () => {
  let now = Date.UTC(2026, 11, 15, 12, 0, 0);
  const store = new WebSessionStore({ ttlMs: 60_000, maxHistoryRounds: 2, now: () => now });
  const session = store.create();
  session.messagesToday = 3;
  now += 24 * 60 * 60 * 1000;
  store.rollDay(session);
  assert.equal(session.messagesToday, 0);
  assert.equal(session.dayKey, dayKeyOf(now));
});

test('滑动窗口限流：窗口内超限，窗口后恢复；不同 key 互不影响', () => {
  let now = 0;
  const limiter = new SlidingWindowLimiter(2, 1_000, () => now);
  assert.equal(limiter.take('a'), true);
  assert.equal(limiter.take('a'), true);
  assert.equal(limiter.take('a'), false);
  assert.equal(limiter.take('b'), true);
  now += 1_000;
  assert.equal(limiter.take('a'), true);
  assert.equal(limiter.take('a'), true);
  assert.equal(limiter.take('a'), false);
});
