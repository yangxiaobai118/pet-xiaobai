/**
 * 记忆领域的路由契约：`/memory/providers` 只转发注册表结论，`/memory/overview` 只回计数与时间；
 * 方法错一律 405，其余路径不认领。
 *
 * 概览的用例刻意带一条「正文绝不能出现在应答里」的断言：这是该端点唯一的安全边界。
 */
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { handleMemoryRoutes } from './memory.ts';
import type { PetRouteDeps, RouteInput } from './types.ts';
import {
  listChatMemoryProviders,
  NATIVE_MEMORY_ID,
  registerChatMemoryProvider,
  resetChatMemoryProviders,
} from '../chat-memory-provider.ts';

/** 概览要读一个真文件才量得出字节数。 */
let dir = '';

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'pet-xiaobai-memory-'));
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** 只填这条路由用到的依赖；概览的读盘口默认给空记忆 + 一个不存在的文件路径。 */
function deps(overrides: Record<string, unknown> = {}): PetRouteDeps {
  return {
    memory: { list: listChatMemoryProviders },
    readMemory: async () => ({}),
    memoryPath: join(dir, 'no-such-memory.json'),
    orphanHistory: async () => [],
    ...overrides,
  } as unknown as PetRouteDeps;
}

/** 一条路由输入；rest 已去掉前缀。 */
function input(rest: string, method = 'GET'): RouteInput {
  return { url: new URL('http://localhost/' + rest), rest, method };
}

/** 概览应答里我们关心的那几个字段。 */
interface OverviewBody {
  ok: boolean;
  fileBytes: number;
  pets: Array<{ petId: string; entry: string; rounds: number; messages: number; lastTs: number }>;
  orphans: Array<{ petId: string; entry: string; messages: number; lastTs: number }>;
}

describe('handleMemoryRoutes', () => {
  beforeEach(() => resetChatMemoryProviders());

  test('GET /memory/providers：返回目录，内置实现恒在首位', async () => {
    const res = await handleMemoryRoutes(deps(), input('memory/providers'));
    assert.equal(res?.kind, 'json');
    const body = (res as { obj: { ok: boolean; providers: Array<{ id: string; name: string }> } }).obj;
    assert.equal(body.ok, true);
    assert.deepEqual(body.providers, [{ id: NATIVE_MEMORY_ID, name: '内置记忆' }]);
  });

  test('注册第三方后出现在目录里，注销后消失', async () => {
    const dispose = registerChatMemoryProvider({ id: 'my-memory', name: '我的记忆', recall: () => undefined });
    try {
      const res = await handleMemoryRoutes(deps(), input('memory/providers'));
      const body = (res as { obj: { providers: Array<{ id: string }> } }).obj;
      assert.deepEqual(
        body.providers.map((item) => item.id),
        [NATIVE_MEMORY_ID, 'my-memory'],
      );
    } finally {
      dispose();
    }
    const after = await handleMemoryRoutes(deps(), input('memory/providers'));
    const body = (after as { obj: { providers: Array<{ id: string }> } }).obj;
    assert.deepEqual(
      body.providers.map((item) => item.id),
      [NATIVE_MEMORY_ID],
    );
  });

  test('方法不是 GET → 405', async () => {
    const res = await handleMemoryRoutes(deps(), input('memory/providers', 'POST'));
    assert.equal((res as { status: number }).status, 405);
  });

  test('其它路径不认领', async () => {
    assert.equal(await handleMemoryRoutes(deps(), input('memory')), undefined);
    assert.equal(await handleMemoryRoutes(deps(), input('memory/other')), undefined);
  });
});

describe('handleMemoryRoutes —— /memory/overview', () => {
  /** 造一条消息：正文故意带可搜索的标记，用来断言概览不漏正文。 */
  const message = (ts: number, content = 'SECRET-CONTENT') => ({ role: 'user' as const, content, ts });

  test('轮数 = 条数折半向上取整，lastTs 取桶内最后一条，按 petId 升序', async () => {
    const mem = {
      main: {
        zoo: { messages: [message(1), message(2), message(3)] },
        alpha: { messages: [message(10), message(20)] },
      },
      side: { beta: { messages: [message(30)] } },
    };
    const res = await handleMemoryRoutes(deps({ readMemory: async () => mem }), input('memory/overview'));
    const body = (res as { obj: OverviewBody }).obj;
    assert.equal(body.ok, true);
    assert.deepEqual(
      body.pets.map((one) => one.petId),
      ['alpha', 'beta', 'zoo'],
      '必须按 petId 升序，而不是按文件里的条目顺序',
    );
    assert.deepEqual(body.pets, [
      { petId: 'alpha', entry: 'main', rounds: 1, messages: 2, lastTs: 20 },
      { petId: 'beta', entry: 'side', rounds: 1, messages: 1, lastTs: 30 },
      { petId: 'zoo', entry: 'main', rounds: 2, messages: 3, lastTs: 3 },
    ]);
    assert.deepEqual(body.orphans, []);
    assert.equal(body.fileBytes, 0, '文件不存在 → 0');
    assert.equal(JSON.stringify(body).includes('SECRET-CONTENT'), false, '概览绝不回消息正文');
  });

  test('残留桶只进 orphans、不进 pets；同样只带计数与时间', async () => {
    const orphan = { entry: 'main', petId: 'gone', messages: 2, lastTs: 1_720_000_000_000 };
    const mem = {
      main: {
        gone: { messages: [message(1_700_000_000_000), message(1_720_000_000_000)] },
        main: { messages: [message(5, '还活着的宠物')] },
      },
    };
    const res = await handleMemoryRoutes(
      deps({ readMemory: async () => mem, orphanHistory: async () => [orphan] }),
      input('memory/overview'),
    );
    const body = (res as { obj: OverviewBody }).obj;
    assert.deepEqual(
      body.pets.map((one) => one.petId),
      ['main'],
      '已删宠物的分桶不能同时算进 pets（否则两处重复计数）',
    );
    assert.deepEqual(body.orphans, [orphan]);
    assert.deepEqual(Object.keys(body.orphans[0]!).sort(), ['entry', 'lastTs', 'messages', 'petId']);
  });

  test('空桶 / 坏结构照常给计数：messages 不是数组按 0 条算', async () => {
    const mem = {
      main: {
        empty: { messages: [] },
        broken: { messages: '不是数组' },
        missing: {},
      },
      badEntry: null,
    };
    const res = await handleMemoryRoutes(deps({ readMemory: async () => mem }), input('memory/overview'));
    const body = (res as { obj: OverviewBody }).obj;
    assert.equal(body.ok, true, '坏结构不能让端点失败');
    assert.deepEqual(body.pets, [
      { petId: 'broken', entry: 'main', rounds: 0, messages: 0, lastTs: 0 },
      { petId: 'empty', entry: 'main', rounds: 0, messages: 0, lastTs: 0 },
      { petId: 'missing', entry: 'main', rounds: 0, messages: 0, lastTs: 0 },
    ]);
  });

  test('fileBytes 取记忆文件真实大小；读盘抛错回 200 + generate-error（不抛）', async () => {
    const file = join(dir, 'memory.json');
    writeFileSync(file, '{"main":{"main":{"messages":[]}}}', 'utf8');
    const withFile = await handleMemoryRoutes(
      deps({ memoryPath: file, readMemory: async () => ({ main: { main: { messages: [] } } }) }),
      input('memory/overview'),
    );
    const body = (withFile as { obj: OverviewBody }).obj;
    assert.equal(body.fileBytes, statSync(file).size);

    const broken = await handleMemoryRoutes(
      deps({
        readMemory: async () => {
          throw new Error('EACCES: permission denied');
        },
      }),
      input('memory/overview'),
    );
    assert.equal((broken as { status: number }).status, 200);
    assert.equal((broken as { obj: { reason?: string } }).obj.reason, 'generate-error');
  });

  test('方法不是 GET → 405', async () => {
    const res = await handleMemoryRoutes(deps(), input('memory/overview', 'POST'));
    assert.equal((res as { status: number }).status, 405);
  });
});
