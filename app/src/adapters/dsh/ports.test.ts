/**
 * DSH 适配层的端口契约测试 —— 钉住「三件事确实转发到宿主实现，而不是被替身顶掉」。
 *
 * 这是 T1（凭据端口化）唯一的自动防线：host 代码已经看不到 `@deepseek-ai/*`，
 * 一旦适配层哪天偷偷改成本地等价实现，Dsh 侧的消息身份 / 引用语法校验 / 主目录口径
 * 都会静默变化，且不会有任何编译期报错。
 *
 * 跑法：node --experimental-strip-types --test src/adapters/dsh/ports.test.ts
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { resolve } from 'node:path';

import { createDshCredentialPort, createDshHostPorts, createDshLlmMessages } from './ports.ts';

describe('凭据端口 —— 引用名 → 宿主引用 → 解析值', () => {
  test('把引用名翻成宿主引用后解析出值，并原样透传宿主返回的 value', async () => {
    const seen: unknown[] = [];
    const port = createDshCredentialPort({
      credentials: {
        async resolve(ref: unknown) {
          seen.push(ref);
          return { value: 'sk-from-host' };
        },
      },
    });
    assert.equal(await port.resolveByName('DEEPSEEK_API_KEY'), 'sk-from-host');
    assert.equal(seen.length, 1);
    // 宿主收到的是它自己的引用对象：品牌化字符串，运行时就是引用名本身。
    assert.equal(seen[0], 'DEEPSEEK_API_KEY');
  });

  test('宿主解析不到（返回 undefined）→ undefined，不抛', async () => {
    const port = createDshCredentialPort({ credentials: { resolve: async () => undefined } });
    assert.equal(await port.resolveByName('AZURE_SPEECH_KEY'), undefined);
  });

  test('没有凭据服务（降级装配 / 单测假 ctx）→ undefined，不抛', async () => {
    assert.equal(await createDshCredentialPort({}).resolveByName('DEEPSEEK_API_KEY'), undefined);
    const broken = { resolve: 'not-a-function' } as unknown as {
      resolve(ref: unknown): Promise<undefined>;
    };
    assert.equal(await createDshCredentialPort({ credentials: broken }).resolveByName('X'), undefined);
  });

  test('非法引用名仍由宿主的 credentialRef 抛错（与端口化之前同口径）', async () => {
    const port = createDshCredentialPort({ credentials: { resolve: async () => ({ value: 'v' }) } });
    await assert.rejects(port.resolveByName('not a ref'), TypeError);
  });
});

describe('路径端口 —— 主目录口径', () => {
  test('读 $DSH_HOME，且每次现取（进程内改环境变量立刻生效）', () => {
    const previous = process.env.DSH_HOME;
    try {
      // 宿主的 resolveDshHome 会按平台规则规范路径，故期望值也过一遍 resolve。
      process.env.DSH_HOME = 'C:/tmp/dsh-home-one';
      const paths = createDshHostPorts({}).paths;
      assert.equal(paths.dshHome(), resolve('C:/tmp/dsh-home-one'));
      process.env.DSH_HOME = 'C:/tmp/dsh-home-two';
      assert.equal(paths.dshHome(), resolve('C:/tmp/dsh-home-two'), '不得缓存第一次的结果');
    } finally {
      if (previous === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = previous;
    }
  });
});

describe('消息端口 —— 转发到宿主的 dsh-llm，而不是替身', () => {
  test('createUserMessage 带宿主消息身份（id）且冻结：替身没有这套语义', () => {
    const message = createDshLlmMessages().createUserMessage({
      content: [{ type: 'text', text: '你好' }],
      source: { kind: 'user' },
    }) as { role?: unknown; id?: unknown } & object;
    assert.equal(message.role, 'user');
    assert.equal(typeof message.id, 'string');
    assert.equal(Object.isFrozen(message), true);
  });

  test('createAssistantMessage 的来源带 kind: model（宿主语义）', () => {
    const message = createDshLlmMessages().createAssistantMessage({
      content: [],
      source: { provider: 'deepseek', model: 'chat' },
    }) as { source?: { kind?: unknown; provider?: unknown } };
    assert.deepEqual(message.source, { kind: 'model', provider: 'deepseek', model: 'chat' });
  });

  test('拼装器认 delta 协议（只有 text-delta、没有 block-end 的适配器）', () => {
    const assembler = createDshLlmMessages().createAssembler();
    assembler.push({ type: 'text-delta', index: 0, text: '前半' });
    assembler.push({ type: 'text-delta', index: 0, text: '后半' });
    const texts = assembler
      .blocks()
      .filter((block) => block.type === 'text')
      .map((block) => block.text);
    assert.deepEqual(texts, ['前半后半']);
    assert.deepEqual(assembler.finish, { kind: 'stop' });
  });

  test('reasoningEffort 转发宿主的品牌化标识（运行时就是原字符串）', () => {
    assert.equal(createDshLlmMessages().reasoningEffort('off'), 'off');
  });

  test('整套端口三件齐备（缺一件说明装配层没接好）', () => {
    const ports = createDshHostPorts({});
    assert.deepEqual(Object.keys(ports).sort(), ['credentials', 'messages', 'paths']);
  });
});
