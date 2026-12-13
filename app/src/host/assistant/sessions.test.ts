/**
 * 会话映射（M5-P0）的单元测试 —— 钉住四件事：
 *   ① 身份稳定：同一组 (通道, 会话) 永远同一个 sessionId，重启也不变（落盘可恢复）；
 *   ② 隔离：不同通道 / 不同会话各是一个会话，群里的第二个人不新建会话，只更新发送者；
 *   ③ 宠物定一次：会话建好之后不会因为「活跃宠物换了」而改回答人；
 *   ④ 坏文件不炸：读不懂就按空开始并留一条告警，超保留条数淘汰最久没说话的。
 *
 * 跑法：node --experimental-strip-types --test src/host/assistant/sessions.test.ts
 */
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { createAssistantSessions, sessionIdOf, type AssistantSessionStore } from './sessions.ts';

/** 告警出口：收集起来断言「坏文件有留痕」，不真的写日志。 */
const warnings: string[] = [];
const log = { warn: (message: string) => warnings.push(message) };

let dir = '';
/** 固定时钟：测试自己推进，避免依赖真实时间。 */
let clock = 1_000_000;
let file = '';

/** 本用例的存储（每个用例一个独立文件）。 */
function store(): AssistantSessionStore {
  return createAssistantSessions({ file, log, now: () => clock });
}

beforeEach(() => {
  warnings.length = 0;
  clock = 1_000_000;
  dir = mkdtempSync(join(tmpdir(), 'assistant-sessions-'));
  file = join(dir, 'assistant-sessions.json');
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('sessionIdOf —— 稳定且可读的内部会话 id', () => {
  test('同一组 (通道, 会话) 得到的 id 恒等', () => {
    assert.equal(sessionIdOf('loopback', 'c1'), sessionIdOf('loopback', 'c1'));
    assert.equal(sessionIdOf('loopback', 'c1'), 'assistant:loopback:c1');
  });

  test('通道或会话不同 → id 不同（隔离的前提）', () => {
    assert.notEqual(sessionIdOf('loopback', 'c1'), sessionIdOf('loopback', 'c2'));
    assert.notEqual(sessionIdOf('loopback', 'c1'), sessionIdOf('feishu', 'c1'));
  });

  test('带不安全字符时会替换但加指纹：不给两个不同会话撞成同一个 id 的机会', () => {
    const spaced = sessionIdOf('loopback', 'a b');
    const underscored = sessionIdOf('loopback', 'a_b');
    assert.match(spaced, /^[A-Za-z0-9_.:@~-]+$/, '进日志与审计的 id 只能有安全字符：' + spaced);
    assert.notEqual(spaced, underscored, '只做字符替换会让这两种撞在一起');
  });

  test('超长外部 id 会被截断并留指纹，长度有上限', () => {
    const id = sessionIdOf('loopback', 'x'.repeat(500));
    assert.ok(id.length <= 160, 'id 长度要有上限：' + id.length);
    assert.match(id, /~[0-9a-f]{8}$/);
  });
});

describe('resolve —— 取或建，并把活跃时刻推上去', () => {
  test('首次出现新建；再出现拿到同一个会话', () => {
    const sessions = store();
    const first = sessions.resolve({
      channelId: 'loopback',
      conversationId: 'c1',
      senderId: 'u1',
      petId: 'main',
    });
    assert.equal(first.sessionId, 'assistant:loopback:c1');
    assert.equal(first.petId, 'main');
    assert.equal(first.turns, 0);
    clock += 1_000;
    const again = sessions.resolve({
      channelId: 'loopback',
      conversationId: 'c1',
      senderId: 'u1',
      petId: 'other',
    });
    assert.equal(again.sessionId, first.sessionId);
    assert.equal(again.createdAt, first.createdAt);
    assert.equal(again.lastActiveAt, clock, '活跃时刻要推进');
    assert.equal(again.petId, 'main', '宠物定一次：换了活跃宠物也不改回答人');
    assert.equal(sessions.list().length, 1);
  });

  test('群里的第二个人不新建会话，只换发送者', () => {
    const sessions = store();
    const first = sessions.resolve({
      channelId: 'loopback',
      conversationId: 'group-1',
      senderId: 'alice',
      petId: 'main',
    });
    const second = sessions.resolve({
      channelId: 'loopback',
      conversationId: 'group-1',
      senderId: 'bob',
      petId: 'main',
    });
    assert.equal(second.sessionId, first.sessionId);
    assert.equal(second.senderId, 'bob');
    assert.equal(sessions.list().length, 1);
  });

  test('不同通道的同名会话是两个会话', () => {
    const sessions = store();
    sessions.resolve({ channelId: 'loopback', conversationId: 'c1', senderId: 'u1', petId: 'main' });
    sessions.resolve({ channelId: 'feishu', conversationId: 'c1', senderId: 'u1', petId: 'main' });
    assert.equal(sessions.list().length, 2);
  });
});

describe('落盘 —— 重启后接着用同一份映射', () => {
  test('轮数与最近结局都写进文件，新实例读得回来', async () => {
    const sessions = store();
    const session = sessions.resolve({
      channelId: 'loopback',
      conversationId: 'c1',
      senderId: 'u1',
      petId: 'main',
    });
    sessions.recordTurn(session.sessionId, 'done');
    sessions.recordTurn(session.sessionId, 'failed');
    await sessions.flush();

    const raw = JSON.parse(readFileSync(file, 'utf8')) as { version: number; sessions: unknown[] };
    assert.equal(raw.version, 1);
    assert.equal(raw.sessions.length, 1);

    const reopened = store();
    const restored = reopened.get(session.sessionId);
    assert.equal(restored?.turns, 2);
    assert.equal(restored?.lastTurn, undefined, '最近结局只在内存里，重开后不该出现');
  });

  test('文件不存在时从空开始，不报错也不创建空文件', () => {
    const sessions = store();
    assert.deepEqual(sessions.list(), []);
    assert.deepEqual(warnings, [], '第一次跑不该有告警');
  });

  test('坏文件按空开始并留一条告警（不猜内容）', () => {
    writeFileSync(file, '{ 这不是 JSON', 'utf8');
    const sessions = store();
    assert.deepEqual(sessions.list(), []);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? '', /无法解析/);
  });

  test('形状不对的条目被跳过，其余照读', () => {
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        sessions: [
          {
            sessionId: 'assistant:loopback:c1',
            channelId: 'loopback',
            conversationId: 'c1',
            senderId: 'u',
            petId: 'main',
            createdAt: 1,
            lastActiveAt: 2,
            turns: 3,
          },
          { sessionId: 'broken' },
        ],
      }),
      'utf8',
    );
    const sessions = store();
    assert.equal(sessions.list().length, 1);
    assert.match(warnings[0] ?? '', /1 条形状不对/);
  });

  test('超保留条数：淘汰最久没说话的（映射而已，宠物记忆不动）', () => {
    const sessions = createAssistantSessions({ file, log, now: () => clock, keep: 2 });
    for (const conversationId of ['c1', 'c2', 'c3']) {
      clock += 1_000;
      sessions.resolve({ channelId: 'loopback', conversationId, senderId: 'u', petId: 'main' });
    }
    const kept = sessions.list().map((one) => one.conversationId);
    assert.deepEqual(kept.sort(), ['c2', 'c3'], '最久没说话的 c1 被淘汰');
    assert.equal(sessions.get('assistant:loopback:c1'), undefined);
  });
});

describe('markRun / recordTurn —— 运行期状态', () => {
  test('markRun 记下 runId 与 running，recordTurn 推进轮数', () => {
    const sessions = store();
    const session = sessions.resolve({
      channelId: 'loopback',
      conversationId: 'c1',
      senderId: 'u1',
      petId: 'main',
    });
    sessions.markRun(session.sessionId, 'run-42');
    assert.equal(sessions.get(session.sessionId)?.lastRunId, 'run-42');
    assert.equal(sessions.get(session.sessionId)?.lastTurn, 'running');
    sessions.recordTurn(session.sessionId, 'done');
    assert.equal(sessions.get(session.sessionId)?.lastTurn, 'done');
    assert.equal(sessions.get(session.sessionId)?.turns, 1);
  });

  test('对未知会话 markRun / recordTurn 是空操作（不抛）', () => {
    const sessions = store();
    assert.doesNotThrow(() => sessions.markRun('nope', 'run'));
    assert.doesNotThrow(() => sessions.recordTurn('nope', 'done'));
  });
});
