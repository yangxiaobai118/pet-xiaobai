/**
 * 宠物包 HTTP 面契约测试：列包 / 导出 / 导入三种结论，以及覆盖确认的往返。
 *
 * 用真的 store（临时数据根），只伪造「路由依赖表」这一层——断言的是**协议**：
 * 方法错 405、坏 JSON 400、业务失败 200 + bad-request、需要覆盖时回 `needOverwrite`。
 *
 * 跑法：node --experimental-strip-types --test src/host/routes/pet-packs.test.ts
 */
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { createPetPackStore } from '../pet-pack.ts';
import { handlePetPackRoutes } from './pet-packs.ts';
import type { PetRouteDeps, RouteInput } from './types.ts';

/** 取应答实体。 */
function objOf(result: unknown): Record<string, unknown> {
  return (result as { obj: Record<string, unknown> }).obj;
}

/** 一轮路由调用。 */
async function call(deps: Record<string, unknown>, rest: string, method = 'GET', body?: string): Promise<unknown> {
  return handlePetPackRoutes(
    deps as unknown as PetRouteDeps,
    {
      url: new URL('http://127.0.0.1/pet-xiaobai/' + rest),
      rest,
      method,
      ...(body === undefined ? {} : { body }),
    } as RouteInput,
  );
}

let root = '';
let petDir = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pet-pack-routes-'));
  petDir = join(root, 'pet');
  mkdirSync(petDir, { recursive: true });
  writeFileSync(join(petDir, 'weather-config.json'), '{"pets":[]}', 'utf8');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** 依赖表：只给 petPacks，其余字段路由用不到。 */
function deps(): Record<string, unknown> {
  return { petPacks: createPetPackStore({ root, petDir, now: () => Date.UTC(2024, 0, 2, 3, 4, 5) }) };
}

describe('宠物包路由', () => {
  test('别的路径不归它管', async () => {
    assert.equal(await call(deps(), 'pets'), undefined);
  });

  test('GET 列包：带目录与空清单', async () => {
    const result = await call(deps(), 'pet-packs');
    const body = objOf(result);
    assert.equal(body.ok, true);
    assert.equal(body.dir, join(root, 'pet-packs'));
    assert.deepEqual(body.packs, []);
  });

  test('列包 / 导出 / 导入都只认各自的方法', async () => {
    assert.equal(((await call(deps(), 'pet-packs', 'POST')) as { status: number }).status, 405);
    assert.equal(((await call(deps(), 'pet-packs/export', 'GET')) as { status: number }).status, 405);
    assert.equal(((await call(deps(), 'pet-packs/import', 'GET')) as { status: number }).status, 405);
  });

  test('坏 JSON 与缺字段：400 与 200+bad-request 分清', async () => {
    const bad = await call(deps(), 'pet-packs/export', 'POST', '{oops');
    assert.equal((bad as { status: number }).status, 400);
    assert.equal(objOf(bad).reason, 'invalid-json');

    const missing = objOf(await call(deps(), 'pet-packs/export', 'POST', '{}'));
    assert.equal(missing.ok, false);
    assert.equal(missing.reason, 'bad-request');
    assert.match(String(missing.message), /entry 必填/);

    const importMissing = objOf(await call(deps(), 'pet-packs/import', 'POST', '{}'));
    assert.match(String(importMissing.message), /name 必填/);
  });

  test('导出：未知宠物是业务失败，成功时回包摘要', async () => {
    const unknown = objOf(await call(deps(), 'pet-packs/export', 'POST', JSON.stringify({ entry: 'main' })));
    assert.equal(unknown.ok, false);
    assert.match(String(unknown.message), /没有这个文件宠物/);

    const exported = objOf(await call(deps(), 'pet-packs/export', 'POST', JSON.stringify({ entry: 'weather' })));
    assert.equal(exported.ok, true);
    assert.equal((exported.pack as Record<string, unknown>).name, 'weather-20240102-030405');
  });

  test('导入：冲突回 needOverwrite，带 overwrite 重发就成功', async () => {
    const exported = objOf(await call(deps(), 'pet-packs/export', 'POST', JSON.stringify({ entry: 'weather' })));
    const name = String((exported.pack as Record<string, unknown>).name);

    const conflict = objOf(await call(deps(), 'pet-packs/import', 'POST', JSON.stringify({ name })));
    assert.equal(conflict.ok, false);
    assert.equal(conflict.reason, 'bad-request');
    assert.equal(conflict.needOverwrite, true);

    const forced = objOf(await call(deps(), 'pet-packs/import', 'POST', JSON.stringify({ name, overwrite: true })));
    assert.equal(forced.ok, true);
    assert.match(String((forced.pack as Record<string, unknown>).trashed), /pet-trash/);

    const listed = objOf(await call(deps(), 'pet-packs', 'GET'));
    assert.equal((listed.packs as unknown[]).length, 1);
  });

  test('导入：不存在的包名是业务失败（不是 500）', async () => {
    const result = objOf(await call(deps(), 'pet-packs/import', 'POST', JSON.stringify({ name: 'nope' })));
    assert.equal(result.ok, false);
    assert.match(String(result.message), /没有这个宠物包/);
  });
});
