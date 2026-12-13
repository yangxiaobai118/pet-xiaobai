import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createStandaloneContext } from '../core/host-api/context.ts';

const logger = { info() {}, warn() {}, error() {}, debug() {} };

function modelService() {
  const calls: string[] = [];
  return {
    calls,
    currentSelection: () => ({ provider: 'standalone', model: 'configured-model' }),
    listProviders: () => [{ id: 'standalone', name: '本机 API' }],
    listModels: async (provider?: string) => {
      void provider;
      return [{ id: 'configured-model', name: 'configured-model' }];
    },
    resolveModelInfo: async () => undefined,
    stream: (options?: unknown): AsyncIterable<{ type: 'text'; text: string }> => {
      void options;
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: 'text', text: '你好' };
        },
      };
    },
    isReady: () => true,
    balanceAuth: () => ({ provider: 'deepseek-official', apiKey: 'fake-key' }),
    deepseekKey: () => '',
    dispose: () => calls.push('dispose'),
  };
}

test('configured standalone context delegates model contracts without changing stream shape', async () => {
  const ai = modelService();
  const context = createStandaloneContext({ port: 31380, logger, ai });
  const selection = context.ctx.agentDefaultModel as { currentSelection(): unknown };
  const llm = context.ctx.llm as typeof ai;
  assert.deepEqual(selection.currentSelection(), { provider: 'standalone', model: 'configured-model' });
  assert.deepEqual(llm.listProviders(), ai.listProviders());
  assert.deepEqual(await llm.listModels('standalone'), await ai.listModels());
  assert.equal(await llm.resolveModelInfo(), undefined);
  const chunks = [];
  for await (const chunk of llm.stream({})) chunks.push(chunk);
  assert.deepEqual(chunks, [{ type: 'text', text: '你好' }]);
  await context.dispose();
  await context.dispose();
  assert.deepEqual(ai.calls, ['dispose']);
});

test('设置页保存的 Azure 语音配置经伪 ctx 交给宿主；老实现缺这个方法时按未设置处理', () => {
  const configured = {
    ...modelService(),
    azureSpeech: () => ({ key: 'azure-secret', region: 'eastasia' }),
  };
  const withAzure = createStandaloneContext({ port: 31380, logger, ai: configured });
  const service = withAzure.ctx.standaloneAi as { azureSpeech(): { key: string; region: string } };
  assert.deepEqual(service.azureSpeech(), { key: 'azure-secret', region: 'eastasia' });

  // 老实现只声明了 deepseekKey 一类能力：宿主拿到的必须是「未设置」，而不是抛错。
  const legacy = createStandaloneContext({ port: 31380, logger, ai: modelService() });
  const legacyService = legacy.ctx.standaloneAi as { azureSpeech(): { key: string; region: string } };
  assert.deepEqual(legacyService.azureSpeech(), { key: '', region: '' });
});

test('trusted settings URL and automatic-whisper policy remain private context capabilities', () => {
  const ai = modelService();
  const context = createStandaloneContext({
    port: 31380,
    logger,
    ai,
    authenticatedUrl: (baseUrl) => `${baseUrl}/standalone-ai/#token=test-only`,
  });
  const connection = context.ctx.connection as { authenticatedUrl(baseUrl: string): string };
  assert.equal(
    connection.authenticatedUrl('http://127.0.0.1:31380'),
    'http://127.0.0.1:31380/standalone-ai/#token=test-only',
  );
  const policy = context.ctx.standaloneAi as { isReady(): boolean };
  assert.equal(policy.isReady(), true);
});
