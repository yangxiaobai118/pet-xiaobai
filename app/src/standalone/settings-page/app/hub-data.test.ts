/**
 * `app/registry.ts` + `app/overview.ts` 的单测：注册表的登记/覆盖/清空，以及只读数据层的并发、失败隔离与重画钩子。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FakeNode, installFakeDom } from './testing/fake-dom.ts';

installFakeDom();
const registry = await import('./registry.ts');
const overviewModule = await import('./overview.ts');

/** 假 fetch：按 URL 记录调用，reply 决定返回。 */
function fakeFetch(calls: string[], reply: (url: string) => { status?: number; body?: unknown }): void {
  (globalThis as unknown as Record<string, unknown>).fetch = async (url: string) => {
    calls.push(url);
    const { status = 200, body = null } = reply(url);
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
      blob: async () => ({ size: 1 }),
    };
  };
}

test('registry：登记、覆盖、按需取用，reset 之后为空', () => {
  registry.resetPanels();
  assert.deepEqual(registry.panels(), {});
  let dash = 0;
  registry.registerPanels({ renderDash: () => (dash += 1) });
  registry.panels().renderDash?.();
  assert.equal(dash, 1);

  let other = 0;
  registry.registerPanels({ renderDash: () => (other += 1) });
  registry.panels().renderDash?.();
  assert.equal(other, 1, '重复登记以最后一次为准');
  assert.equal(registry.panels().renderMcp, undefined);

  registry.resetPanels();
  assert.deepEqual(registry.panels(), {});
});

test('loadOverview：17 个端点并发拉齐，AI 设置走独立地址', async () => {
  registry.resetPanels();
  const calls: string[] = [];
  fakeFetch(calls, (url) => ({ body: { from: url } }));
  const data = await overviewModule.loadOverview();

  assert.equal(calls.length, 17);
  assert.equal(calls.filter((url) => url === '/standalone-ai/settings').length, 1);
  assert.equal(calls.filter((url) => url === '/pet-xiaobai/agent/runs').length, 1);
  assert.equal(calls.filter((url) => url.startsWith('/pet-xiaobai/assistant/outbox')).length, 1);
  assert.deepEqual(data.runs, { from: '/pet-xiaobai/agent/runs' });
  assert.deepEqual(data.memoryOverview, { from: '/pet-xiaobai/memory/overview' });
  assert.deepEqual(data.hear, { from: '/pet-xiaobai/voice/hear-providers' });
  assert.deepEqual(data.balanceProviders, { from: '/pet-xiaobai/balance/providers' });
  assert.deepEqual(data.latency, { from: '/pet-xiaobai/llm-latency' });
  assert.deepEqual(data.ai, { from: '/standalone-ai/settings' }, 'AI 设置走独立地址');
  assert.equal(overviewModule.overview, data, '读到的数据要挂到模块状态上');
});

test('loadOverview：Data 层失败隔离——一个端点 500 只让那一段为 null', async () => {
  const calls: string[] = [];
  fakeFetch(calls, (url) =>
    url.includes('/agent/mcp') ? { status: 500, body: { message: 'MCP 不可用' } } : { body: { ok: 1 } },
  );
  const data = await overviewModule.loadOverview();
  assert.equal(data.mcp, null, '失败的端点留 null');
  assert.deepEqual(data.runs, { ok: 1 }, '其它端点照常');
});

test('loadOverview：并发调用不叠加请求——在途一轮 + 结束后补拉一轮', async () => {
  const calls: string[] = [];
  fakeFetch(calls, () => ({ body: {} }));
  registry.resetPanels();
  const first = overviewModule.loadOverview();
  const second = overviewModule.loadOverview();
  const third = overviewModule.loadOverview();
  await Promise.all([first, second, third]);
  assert.equal(calls.length, 34, '三次调用只应打两轮请求（在途的一轮 + 一次补拉），不是三轮');
});

test('loadOverview：在途那一轮是改动前发出的——后来的调用必须等到新数据（CI 冒烟抓到的丢更新）', async () => {
  registry.resetPanels();
  const gates: Array<() => void> = [];
  let started = 0;
  // 假 fetch：第一轮的 17 个请求挂住不放，直到测试手动放行；body 里标着这是第几轮的数据。
  (globalThis as unknown as Record<string, unknown>).fetch = async () => {
    const round = Math.floor(started / 17);
    started += 1;
    await new Promise<void>((resolve) => {
      gates.push(resolve);
    });
    return { ok: true, status: 200, json: async () => ({ round }) };
  };

  const stale = overviewModule.loadOverview(); // 改动前发出的那一轮
  const fresh = overviewModule.loadOverview(); // 改动后（删完一轮）又要一次数据
  assert.equal(started, 17, '在途期间不再叠加第二轮请求');

  gates.splice(0).forEach((release) => release());
  await stale;
  // 第一轮结束 → 排队的那一轮应该立刻发出
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(started, 34, '排队的刷新确实发出了第二轮');

  gates.splice(0).forEach((release) => release());
  const data = await fresh;
  assert.equal((data.memoryOverview as { round: number }).round, 1, '改动后的调用要拿到第二轮的新数据');
  assert.equal(
    (overviewModule.overview?.memoryOverview as { round: number } | undefined)?.round,
    1,
    '挂到模块状态上的也必须是新数据，不能停在第一轮的旧快照',
  );
});

test('loadOverview：数据到齐后按注册表重画五个分区（没登记就跳过）', async () => {
  const calls: string[] = [];
  fakeFetch(calls, () => ({ body: {} }));
  const seen: string[] = [];
  registry.resetPanels();
  registry.registerPanels({
    renderDash: () => seen.push('dash'),
    renderAssistant: () => seen.push('assistant'),
    renderModelStatus: () => seen.push('model'),
    renderMemory: () => seen.push('memory'),
    renderMcp: () => seen.push('mcp'),
  });
  await overviewModule.loadOverview();
  assert.deepEqual(seen, ['dash', 'assistant', 'model', 'memory', 'mcp']);

  registry.resetPanels();
  await overviewModule.loadOverview();
  assert.deepEqual(seen, ['dash', 'assistant', 'model', 'memory', 'mcp'], '没登记时不该抛错');
});

test('latestRun：取最后一轮；空账本与脏数据都回 null', async () => {
  assert.equal(overviewModule.latestRun(), null, '还没拉过数据时是 null');
  const calls: string[] = [];
  fakeFetch(calls, (url) =>
    url.endsWith('/agent/runs')
      ? {
          body: {
            runs: [
              { status: 'done', model: 'a', startedAt: 1 },
              { status: 'running', model: 'b', startedAt: 2 },
            ],
          },
        }
      : { body: {} },
  );
  registry.resetPanels();
  await overviewModule.loadOverview();
  assert.equal(overviewModule.latestRun()?.status, 'running');

  const second: string[] = [];
  fakeFetch(second, (url) => (url.endsWith('/agent/runs') ? { body: { runs: [] } } : { body: {} }));
  await overviewModule.loadOverview();
  assert.equal(overviewModule.latestRun(), null);

  const third: string[] = [];
  fakeFetch(third, (url) => (url.endsWith('/agent/runs') ? { body: { runs: 'nope' } } : { body: {} }));
  await overviewModule.loadOverview();
  assert.equal(overviewModule.latestRun(), null);
});

test('aiSettings 路径的失败会映射成能照做的文案（403）', async () => {
  const calls: string[] = [];
  fakeFetch(calls, (url) => (url === '/standalone-ai/settings' ? { status: 403, body: {} } : { body: {} }));
  registry.resetPanels();
  const data = await overviewModule.loadOverview();
  assert.equal(data.ai, null, 'AI 设置 403 → 那一段为 null，不炸整页');
  assert.equal(calls.includes('/standalone-ai/settings'), true);
  assert.deepEqual(data.runs, {}, '其它端点不受影响');
});

test('isRecord：只认普通对象', () => {
  assert.equal(overviewModule.isRecord({}), true);
  assert.equal(overviewModule.isRecord([]), false);
  assert.equal(overviewModule.isRecord(null), false);
  assert.equal(overviewModule.isRecord('x'), false);
  assert.equal(new FakeNode('div') instanceof FakeNode, true);
});
