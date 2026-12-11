/**
 * `/fps` 的契约测试：方法白名单、坏 JSON 与越界值的分层、写入是否落到 store，
 * 以及「首拍 info / 之后 debug」的日志分层。
 *
 * 与 `/page-visible` 同一套分层口径：请求没进业务 → 4xx；进了业务但不合法 → 200 + reason。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { FpsStore } from '../fps.ts';
import { handleFpsRoutes } from './fps.ts';
import type { PetRouteDeps, RouteInput } from './types.ts';

/** 造一份只满足本分支的依赖：真 store + 记日志。 */
function harness() {
  const store = new FpsStore();
  const logs: string[] = [];
  const deps = {
    fps: store,
    log: {
      info: (message: string) => logs.push('info ' + message),
      debug: (message: string) => logs.push('debug ' + message),
      warn: () => undefined,
      error: () => undefined,
    },
  } as unknown as PetRouteDeps;
  const call = (method: string, body?: string, rest = 'fps') =>
    handleFpsRoutes(deps, {
      url: new URL('http://127.0.0.1/dsh-pet-7340/' + rest),
      rest,
      method,
      body,
    } as RouteInput);
  return { store, logs, call };
}

/** 取应答的实体（只有 json 结论才有）。 */
function objOf(result: unknown): { ok?: boolean; reason?: string; [key: string]: unknown } {
  return (result as { obj: Record<string, unknown> }).obj as { ok?: boolean; reason?: string };
}

describe('handleFpsRoutes —— 协议层', () => {
  test('不是本端点 → 交给后面的处理器', async () => {
    const { call } = harness();
    assert.equal(await call('POST', '{"fps":60}', 'state'), undefined);
  });

  test('PUT 之类的方法 → 405', async () => {
    const { call } = harness();
    const result = (await call('PUT', '{"fps":60}')) as { status: number };
    assert.equal(result.status, 405);
  });

  test('请求体不是合法 JSON → 400，且不写 store', async () => {
    const { call, store } = harness();
    const result = (await call('POST', '{ 不是 json')) as { status: number };
    assert.equal(result.status, 400);
    assert.equal(store.snapshot().samples, 0, '坏请求不能留下副作用');
  });

  test('非对象体 → 400', async () => {
    const { call, store } = harness();
    for (const body of ['null', '[60]', '"60"']) {
      const result = (await call('POST', body)) as { status: number };
      assert.equal(result.status, 400, `body=${body} 应该按坏 JSON 实体处理`);
    }
    assert.equal(store.snapshot().samples, 0);
  });
});

describe('handleFpsRoutes —— 字段与写入', () => {
  test('fps 缺失 / 非数字 / 越界 → 200 + bad-request，且不写 store', async () => {
    const { call, store } = harness();
    for (const body of ['{}', '{"fps":"abc"}', '{"fps":-1}', '{"fps":241}', '{"fps":null}']) {
      const result = await call('POST', body);
      assert.equal((result as { status: number }).status, 200, '请求已进处理器，业务失败用 200');
      assert.equal(objOf(result).ok, false);
      assert.equal(objOf(result).reason, 'bad-request');
    }
    assert.equal(store.snapshot().samples, 0, '越界样本不能进窗口');
  });

  test('合法上报 → 写进对应宠物那一栏，响应带读数', async () => {
    const { call, store } = harness();
    const result = await call('POST', '{"fps":60,"petId":"alpha"}');
    const obj = objOf(result);
    assert.equal(obj.ok, true);
    assert.equal(obj.petId, 'alpha');
    assert.equal(obj.fps, 60);
    assert.equal(obj.samples, 1);
    assert.equal(store.snapshot().pets.alpha?.fps, 60);
  });

  test('字符串数字也收（渲染端把值 JSON 化成字符串时不该丢样本）', async () => {
    const { call, store } = harness();
    const result = await call('POST', '{"fps":"59.5"}');
    assert.equal(objOf(result).ok, true);
    assert.equal(store.snapshot().pets['']?.fps, 59.5, '缺省 petId 落空串那一栏');
  });

  test('petId 非字符串 → 按未标注处理，不拒绝整条上报', async () => {
    const { call, store } = harness();
    await call('POST', '{"fps":60,"petId":42}');
    assert.deepEqual(Object.keys(store.snapshot().pets), ['']);
  });

  test('GET → 返回聚合读数（没有样本时也是 200）', async () => {
    const { call } = harness();
    const empty = objOf(await call('GET'));
    assert.equal(empty.ok, true);
    assert.deepEqual(empty.pets, {});
    assert.equal(empty.samples, 0);
  });
});

describe('handleFpsRoutes —— 日志分层', () => {
  test('首拍进 info，之后只进 debug（常驻进程不该每拍落一行盘）', async () => {
    const { call, logs } = harness();
    await call('POST', '{"fps":60,"petId":"alpha"}');
    await call('POST', '{"fps":59,"petId":"alpha"}');
    assert.equal(logs.filter((l) => l.startsWith('info ')).length, 1, '只有首拍进 info');
    assert.equal(logs.filter((l) => l.startsWith('debug ')).length, 1, '第二拍只进 debug');
    assert.match(logs[0] ?? '', /fps=60/);
  });
});
