/**
 * `POST /chat` 的 `origin` 入参契约测试。
 *
 * 这条参数决定模型把这段话当**指令**还是当**数据**（硬规则 1），所以三点必须钉死：
 * 1. 缺省按键盘输入（历史行为不变）；
 * 2. 合法来源原样透传到对话层；
 * 3. 非法来源在入口就 400，且在图片准入之前——不静默降级成信任输入，也不白写一份附件。
 *
 * 直接测导出的路由处理函数（源码形态下内置配置不可达，整机 harness 到不了这一层）。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import type { Origin } from '../agent/contracts.ts';
import type { PetImageRef, PetImageSink } from '../image-attachment.ts';
import type { PetRouteDeps, RouteInput } from './types.ts';
import { handleChatRoutes } from './chat.ts';

/** 最小 PNG 头：8 字节，足够走完准入。 */
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_BASE64 = PNG_BYTES.toString('base64');

/** 一次 chatWithPet 调用（含第 4 个参数：来源）。 */
interface ChatCall {
  petId: string;
  text: string;
  image?: PetImageRef;
  origin?: Origin;
}

/** 造最小路由依赖；附件服务按需注入，`saved` 记录是否真的写了附件。 */
function makeDeps(): { deps: PetRouteDeps; calls: ChatCall[]; saved: string[] } {
  const calls: ChatCall[] = [];
  const saved: string[] = [];
  const sink: PetImageSink = {
    imageLimits: { maxImageBytes: 1024 },
    saveImages: async (inputs) => {
      saved.push(...inputs.map((i) => i.mediaType));
      return inputs.map((input) => ({
        attachmentId: 'sha256:' + 'a'.repeat(64),
        mediaType: input.mediaType,
        bytes: input.data.length,
        width: 8,
        height: 8,
      }));
    },
  };
  const deps = {
    configPaths: {},
    log: { error: () => {}, info: () => {}, warn: () => {}, debug: () => {} },
    memoryPath: '/tmp/pet-xiaobai-memory.json',
    memoryRounds: () => 5,
    readMemory: async () => ({}),
    requirePet: () => ({ ok: true, petId: 'main', entry: 'main', conf: {} }),
    optionalService: (name: string) => (name === 'attachments' ? sink : undefined),
    chatWithPet: async (petId: string, text: string, image?: PetImageRef, origin?: Origin) => {
      calls.push({ petId, text, image, origin });
      return { ok: true as const, text: '嗯' };
    },
  } as unknown as PetRouteDeps;
  return { deps, calls, saved };
}

/** 一次 POST /chat 调用。 */
function postChat(body: unknown): RouteInput {
  return {
    url: new URL('http://127.0.0.1/pet-xiaobai/chat?pet=main&surface=web'),
    rest: 'chat',
    method: 'POST',
    body: JSON.stringify(body),
  };
}

/** 从 RouteResult 里取 JSON 体（断言用）。 */
function jsonBody(result: Awaited<ReturnType<typeof handleChatRoutes>>): Record<string, unknown> {
  assert.equal(result?.kind, 'json');
  return (result as { obj: Record<string, unknown> }).obj;
}

describe('POST /chat 的 origin', () => {
  test('缺省 → 按键盘输入（user-typed），行为与加来源前一致', async () => {
    const { deps, calls } = makeDeps();
    const body = jsonBody(await handleChatRoutes(deps, postChat({ text: '在吗' })));
    assert.equal(body.ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.origin, 'user-typed');
  });

  test('合法来源原样透传（粘贴 / 工具 / 记忆）', async () => {
    for (const origin of ['user-typed', 'user-pasted', 'tool', 'memory'] as const) {
      const { deps, calls } = makeDeps();
      const body = jsonBody(await handleChatRoutes(deps, postChat({ text: '在吗', origin })));
      assert.equal(body.ok, true, origin + ' 应当被接受');
      assert.equal(calls[0]?.origin, origin);
    }
  });

  test('非法来源 → bad-request，且不调用 chatWithPet（不静默当信任输入）', async () => {
    for (const origin of ['user', 'USER-TYPED', 42, null]) {
      const { deps, calls } = makeDeps();
      const body = jsonBody(await handleChatRoutes(deps, postChat({ text: '在吗', origin })));
      assert.equal(body.ok, false, JSON.stringify(origin) + ' 应当被拒');
      assert.equal(body.reason, 'bad-request');
      assert.equal(calls.length, 0);
    }
  });

  test('来源校验在图片准入之前：非法来源不白写附件', async () => {
    const { deps, calls, saved } = makeDeps();
    const body = jsonBody(
      await handleChatRoutes(
        deps,
        postChat({ text: '看图', origin: 'nope', attachment: { mediaType: 'image/png', data: PNG_BASE64 } }),
      ),
    );
    assert.equal(body.reason, 'bad-request');
    assert.equal(saved.length, 0, '被拒的请求不该落附件');
    assert.equal(calls.length, 0);
  });
});
