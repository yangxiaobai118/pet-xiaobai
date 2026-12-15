/**
 * 助理桥接（M5-P0）的集成测试 —— 用真网关、真会话映射、真回环通道，只把执行核换成假的。
 *
 * 钉住五件事：
 *   ① 入站 → 会话映射 → 执行核 → 回帖，全链路通；来源恒为 `channel`（远程输入按不可信处理）；
 *   ② 校验与降级：空消息 / 超长 / 未知通道各有明确结论，超长还要让通道看见原因；
 *   ③ 失败有话说：执行核的失败码翻成能照做的一句话，而且计进轮数；
 *   ④ 审批真的往返：执行核在工具里等网关 → 卡片出现在**同一条会话** → 通道批准后这一轮继续；
 *   ⑤ 同一条会话串行：第二轮排在后面跑，队列满了明确拒绝（不悄悄丢消息）。
 *
 * 跑法：node --experimental-strip-types --test src/host/assistant/bridge.test.ts
 */
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { createApprovalGate } from '../agent/approval-gate.ts';
import type { ChatStreamHooks } from '../chat.ts';
import type { AssistantChatOutcome } from './bridge.ts';
import { createAssistantSurface, type AssistantSurface } from './surface.ts';
import type { InboundImage } from './channel.ts';
import type { PetImageRef } from '../image-attachment.ts';

/** 一次执行核调用的记录。 */
interface Call {
  readonly petId: string;
  readonly text: string;
  readonly image: PetImageRef | undefined;
  readonly images: readonly PetImageRef[] | undefined;
  readonly origin: string | undefined;
  readonly hooks: ChatStreamHooks | undefined;
}

/** 假执行核：由每个用例决定它回什么、要不要中途等审批。 */
type FakeCore = (
  call: Call,
  deps: { gate: ReturnType<typeof createApprovalGate>; runId: string; sessionId?: string },
) => Promise<AssistantChatOutcome>;

/** 等一个条件成立（测试里用它避开固定 sleep 的脆弱）。 */
async function until(check: () => boolean, label: string, ms = 2_000): Promise<void> {
  const startedAt = Date.now();
  while (!check()) {
    if (Date.now() - startedAt > ms) throw new Error('等待超时：' + label);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

let dir = '';
let surface: AssistantSurface | undefined;
let gate: ReturnType<typeof createApprovalGate>;
const calls: Call[] = [];
const warnings: string[] = [];

beforeEach(() => {
  calls.length = 0;
  warnings.length = 0;
  dir = mkdtempSync(join(tmpdir(), 'assistant-bridge-'));
  let n = 0;
  gate = createApprovalGate({ timeoutMs: 5_000, newId: () => 'req-' + ++n });
});

afterEach(async () => {
  await surface?.sessions.flush();
  surface?.dispose();
  surface = undefined;
  rmSync(dir, { recursive: true, force: true });
});

/**
 * 造一套助理。
 *
 * @param core - 假执行核。
 * @param limits - 覆盖排队/长度上限。
 * @param petId - 「当前活跃宠物」的解析结果。
 */
function build(
  core: FakeCore = async (call, deps) => {
    call.hooks?.onRun?.({ runId: deps.runId, model: 'fake-model' });
    return { ok: true, text: '收到：' + call.text };
  },
  limits: { maxQueue?: number; maxTextLength?: number } = {},
  petId = (): string => 'main',
  saveImage?: (image: InboundImage) => Promise<PetImageRef>,
): AssistantSurface {
  let seq = 0;
  surface = createAssistantSurface({
    userRoot: dir,
    approvals: gate,
    chatWithPet: async (petIdArg, text, image, origin, hooks, images) => {
      const call: Call = { petId: petIdArg, text, image, images, origin, hooks };
      calls.push(call);
      const runId = 'run-' + String(++seq);
      return core(call, { gate, runId });
    },
    resolvePetId: petId,
    log: { info: () => undefined, warn: (message: string) => warnings.push(message) },
    limits,
    ...(saveImage === undefined ? {} : { saveImage }),
  });
  return surface;
}

/** 投一条回环通道的入站消息。 */
async function inbound(text: string, conversationId = 'c1', channelId = 'loopback', senderId = 'u1') {
  const current = surface as AssistantSurface;
  return current.inject({ channelId, conversationId, senderId, text });
}

describe('桥接 —— 入站到回帖', () => {
  test('一条消息走完：会话映射 → 执行核 → 回帖，来源是 channel', async () => {
    build();
    const accepted = await inbound('  你好  ');
    assert.equal(accepted.ok, true);
    assert.equal(accepted.ok === true && accepted.state, 'queued');
    await until(() => (surface as AssistantSurface).loopback.outbox().messages.length === 1, '回帖');
    const [message] = (surface as AssistantSurface).loopback.outbox().messages;
    assert.equal(message?.kind, 'reply');
    assert.equal(message?.text, '收到：你好', '要去掉首尾空白');
    assert.equal(message?.conversationId, 'c1');
    assert.equal(calls[0]?.origin, 'channel', '远程输入必须按 channel 标注，不能冒充键盘输入');
    assert.equal(calls[0]?.petId, 'main');

    const sessionId = accepted.ok === true ? accepted.sessionId : '';
    assert.equal(sessionId, 'assistant:loopback:c1');
    const session = (surface as AssistantSurface).sessions.get(sessionId);
    assert.equal(session?.turns, 1);
    assert.equal(session?.lastTurn, 'done');
    assert.match(session?.lastRunId ?? '', /^run-/);
  });

  test('宠物定一次：之后换活跃宠物也不改回答人', async () => {
    let active = 'main';
    build(undefined, {}, () => active);
    await inbound('第一句');
    await until(() => (surface as AssistantSurface).loopback.outbox().messages.length === 1, '第一轮回帖');
    active = 'other';
    await inbound('第二句');
    await until(() => (surface as AssistantSurface).loopback.outbox().messages.length === 2, '第二轮回帖');
    assert.deepEqual(
      calls.map((call) => call.petId),
      ['main', 'main'],
    );
  });

  test('工具往返：只报工具名，不把参数与结果送进通道', async () => {
    build(async (call, deps) => {
      call.hooks?.onRun?.({ runId: deps.runId, model: 'fake' });
      call.hooks?.onTool?.({
        type: 'tool-call',
        callId: 'call-1',
        tool: 'builtin:file.read',
        args: { path: '机密.txt' },
      });
      call.hooks?.onTool?.({
        type: 'tool-result',
        callId: 'call-1',
        ok: true,
        preview: '这里是文件正文，不该出现在 IM 里',
        origin: 'builtin',
      });
      return { ok: true, text: '读到了' };
    });
    await inbound('帮我读个文件');
    await until(() => (surface as AssistantSurface).loopback.outbox().messages.length === 2, '工具提示与回帖');
    const messages = (surface as AssistantSurface).loopback.outbox().messages;
    assert.equal(messages[0]?.kind, 'notice');
    assert.match(messages[0]?.text ?? '', /builtin:file\.read/);
    assert.equal(
      messages.some((one) => one.text.includes('机密.txt') || one.text.includes('文件正文')),
      false,
      '参数与工具返回都不是 IM 的出口',
    );
  });
});

describe('桥接 —— 入站校验', () => {
  test('空消息：明确拒绝，不调用执行核', async () => {
    build();
    const result = await inbound('   ');
    assert.deepEqual(result, { ok: false, reason: 'empty-text', message: '消息是空的' });
    assert.deepEqual(calls, []);
  });

  test('未知通道：明确拒绝（不猜默认通道）', async () => {
    build();
    const result = await inbound('你好', 'c1', 'feishu');
    assert.equal(result.ok, false);
    assert.equal(result.ok === false && result.reason, 'unknown-channel');
    assert.deepEqual(calls, []);
  });

  test('超长消息：拒绝并在通道里说明原因（用户要能看到为什么没发出去）', async () => {
    build(undefined, { maxTextLength: 10 });
    const result = await inbound('x'.repeat(11));
    assert.equal(result.ok, false);
    assert.equal(result.ok === false && result.reason, 'text-too-long');
    await until(() => (surface as AssistantSurface).loopback.outbox().messages.length === 1, '超长提示');
    assert.equal((surface as AssistantSurface).loopback.outbox().messages[0]?.kind, 'error');
    assert.match((surface as AssistantSurface).loopback.outbox().messages[0]?.text ?? '', /限 10 字/);
    assert.deepEqual(calls, []);
  });
});

describe('桥接 —— 失败与排队', () => {
  test('执行核失败：按失败码给能照做的一句话，并计一轮', async () => {
    build(async (call, deps) => {
      call.hooks?.onRun?.({ runId: deps.runId, model: 'fake' });
      return { ok: false, reason: 'generate-error', code: 'not-configured', message: '没有密钥' };
    });
    const accepted = await inbound('你好');
    await until(() => (surface as AssistantSurface).loopback.outbox().messages.length === 1, '失败提示');
    const message = (surface as AssistantSurface).loopback.outbox().messages[0];
    assert.equal(message?.kind, 'error');
    assert.match(message?.text ?? '', /还没有配置模型服务商/);
    const sessionId = accepted.ok === true ? accepted.sessionId : '';
    assert.equal((surface as AssistantSurface).sessions.get(sessionId)?.lastTurn, 'failed');
    assert.equal((surface as AssistantSurface).sessions.get(sessionId)?.turns, 1);
  });

  test('执行核抛异常：接住、回一条错误、不卡住会话', async () => {
    build(async () => {
      throw new Error('写盘炸了');
    });
    await inbound('你好');
    await until(() => (surface as AssistantSurface).loopback.outbox().messages.length === 1, '异常提示');
    assert.match((surface as AssistantSurface).loopback.outbox().messages[0]?.text ?? '', /写盘炸了/);
    assert.equal(warnings.length >= 1, true);
  });

  test('同一条会话串行：第二轮等第一轮跑完才开始', async () => {
    /** 第一轮卡在这个 gate 上，直到用例放行。 */
    let release = (): void => undefined;
    let first = true;
    build(async (call, deps) => {
      call.hooks?.onRun?.({ runId: deps.runId, model: 'fake' });
      if (first) {
        first = false;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return { ok: true, text: '答：' + call.text };
    });
    const firstAccepted = await inbound('甲');
    assert.equal(firstAccepted.ok, true);
    const secondAccepted = await inbound('乙');
    assert.equal(secondAccepted.ok, true);
    assert.equal(secondAccepted.ok === true && secondAccepted.state, 'busy', '排在后面的那条要知道自己在等');
    assert.equal(calls.length, 1, '第二轮还没开始');
    release();
    await until(() => (surface as AssistantSurface).loopback.outbox().messages.length === 2, '两轮都回帖');
    const replies = (surface as AssistantSurface).loopback.outbox().messages.map((one) => one.text);
    assert.deepEqual(replies, ['答：甲', '答：乙'], '顺序不能乱');
  });

  test('队列满：明确拒绝（不悄悄丢消息），并让通道提示', async () => {
    let release = (): void => undefined;
    build(
      async (call, deps) => {
        call.hooks?.onRun?.({ runId: deps.runId, model: 'fake' });
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return { ok: true, text: '答：' + call.text };
      },
      { maxQueue: 1 },
    );
    assert.equal((await inbound('甲')).ok, true);
    const rejected = await inbound('乙');
    assert.equal(rejected.ok, false);
    assert.equal(rejected.ok === false && rejected.reason, 'busy');
    await until(() => (surface as AssistantSurface).loopback.outbox().messages.length === 1, '排队提示');
    assert.match((surface as AssistantSurface).loopback.outbox().messages[0]?.text ?? '', /还在处理/);
    release();
    await until(() => (surface as AssistantSurface).loopback.outbox().messages.length === 2, '第一轮回帖');
  });
});

describe('桥接 —— 审批真的往返', () => {
  /** 假执行核：像工具执行器那样在 L2 操作前等一次人工确认。 */
  const needApproval = (core: FakeCore = async () => ({ ok: true, text: '已经写好了' })): FakeCore => {
    return async (call, deps) => {
      call.hooks?.onRun?.({ runId: deps.runId, model: 'fake' });
      call.hooks?.onTool?.({
        type: 'tool-call',
        callId: 'call-1',
        tool: 'builtin:file.write',
        args: { path: 'note.txt', content: '正文' },
      });
      const verdict = await deps.gate.gate.request({
        riskLevel: 2,
        tool: 'builtin:file.write',
        args: { path: 'note.txt', content: '正文' },
        reason: '该操作风险等级为 L2，且不是用户直接输入发起的',
        runId: deps.runId,
        sessionId: 'assistant:loopback:c1',
      });
      if (verdict !== 'approved') return { ok: false, reason: 'generate-error', code: 'unknown', message: verdict };
      return core(call, deps);
    };
  };

  test('卡片发到同一条会话；通道批准后这一轮继续并回帖', async () => {
    build(needApproval());
    await inbound('帮我写个文件');
    await until(() => (surface as AssistantSurface).loopback.outbox().approvals.length === 1, '审批卡片');
    const [card] = (surface as AssistantSurface).loopback.outbox().approvals;
    assert.equal(card?.tool, 'builtin:file.write');
    assert.equal(card?.verdict, 'pending');
    assert.equal(card?.argsSummary.includes('正文'), true, '用户要能看清自己批准了什么');
    const cardMessage = (surface as AssistantSurface).loopback.outbox().messages.find((one) => one.kind === 'approval');
    assert.equal(cardMessage?.conversationId, 'c1', '卡片要落在发起这一轮的那条会话');

    // 「用户点了批准」——走通道侧的回应口（不是本机 UI 的那个 /agent/approvals）
    assert.equal((surface as AssistantSurface).bridge.respondApproval(card?.id ?? '', 'approved'), true);
    await until(
      () => (surface as AssistantSurface).loopback.outbox().messages.some((one) => one.kind === 'reply'),
      '批准后的回帖',
    );
    assert.equal(
      (surface as AssistantSurface).loopback.outbox().messages.some((one) => one.text === '已经写好了'),
      true,
    );
    assert.equal((surface as AssistantSurface).loopback.outbox().approvals[0]?.verdict, 'approved');
  });

  test('通道拒绝：这一轮按失败收尾，卡片变终态', async () => {
    build(needApproval());
    await inbound('帮我写个文件');
    await until(() => (surface as AssistantSurface).loopback.outbox().approvals.length === 1, '审批卡片');
    const cardId = (surface as AssistantSurface).loopback.outbox().approvals[0]?.id ?? '';
    assert.equal((surface as AssistantSurface).bridge.respondApproval(cardId, 'denied'), true);
    await until(
      () => (surface as AssistantSurface).loopback.outbox().messages.some((one) => one.kind === 'error'),
      '拒绝后的失败提示',
    );
    assert.equal((surface as AssistantSurface).loopback.outbox().approvals[0]?.verdict, 'denied');
  });

  test('本机界面抢先批准：卡片变终态，这一轮照常继续', async () => {
    build(needApproval());
    await inbound('帮我写个文件');
    await until(() => gate.list().length === 1, '网关里挂着一条');
    const id = gate.list()[0]?.id ?? '';
    assert.equal(gate.respond(id, 'approved'), true, '本机 UI 走的是 /agent/approvals 那条路');
    await until(
      () => (surface as AssistantSurface).loopback.outbox().messages.some((one) => one.kind === 'reply'),
      '本机批准后的回帖',
    );
    assert.equal((surface as AssistantSurface).loopback.outbox().approvals[0]?.verdict, 'approved');
  });

  test('没有 runId 的审批（手工调用）不会被转发，但本机界面照旧能答', async () => {
    build(async (call, deps) => {
      call.hooks?.onRun?.({ runId: deps.runId, model: 'fake' });
      const verdict = await deps.gate.gate.request({
        riskLevel: 2,
        tool: 'builtin:file.write',
        args: {},
        reason: '没有 runId',
      });
      return { ok: true, text: '这个确认是本机答的：' + verdict };
    });
    await inbound('你好');
    await until(() => gate.list().length === 1, '网关里挂着一条没人认领的');
    assert.deepEqual((surface as AssistantSurface).loopback.outbox().approvals, [], '认不出归属就不转发');
    assert.equal(gate.respond(gate.list()[0]?.id ?? '', 'approved'), true, '本机界面仍然收得到');
    await until(
      () => (surface as AssistantSurface).loopback.outbox().messages.some((one) => one.kind === 'reply'),
      '本机批准后的回帖',
    );
    assert.match(
      (surface as AssistantSurface).loopback.outbox().messages.slice(-1)[0]?.text ?? '',
      /本机答的：approved/,
    );
  });
});

describe('桥接 —— 图片消息', () => {
  test('先把图片落盘成附件引用，再把 image 交给执行核（无文字也能发）', async () => {
    const ref: PetImageRef = {
      attachmentId: 'sha256:' + 'a'.repeat(64),
      mediaType: 'image/jpeg',
      bytes: 4,
      width: 800,
      height: 800,
    };
    let saved: InboundImage | undefined;
    build(
      undefined,
      {},
      () => 'main',
      async (image) => {
        saved = image;
        return ref;
      },
    );
    const current = surface as AssistantSurface;
    const accepted = await current.inject({
      channelId: 'loopback',
      conversationId: 'c1',
      senderId: 'u1',
      text: '',
      image: { mediaType: 'image/jpeg', data: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]) },
    });
    assert.equal(accepted.ok, true, '带图消息不应被当成空消息拒绝');
    await until(() => calls.length === 1, '执行核收到图片消息');
    assert.deepEqual(saved?.data, new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));
    assert.equal(saved?.mediaType, 'image/jpeg');
    assert.deepEqual(calls[0]?.image, ref);
    assert.equal(calls[0]?.text, '');
  });

  test('相册多图：逐张落盘后把 images 整批交给执行核', async () => {
    const refs: PetImageRef[] = [
      { attachmentId: 'sha256:' + 'a'.repeat(64), mediaType: 'image/png', bytes: 1, width: 10, height: 10 },
      { attachmentId: 'sha256:' + 'b'.repeat(64), mediaType: 'image/jpeg', bytes: 2, width: 20, height: 20 },
    ];
    const saved: InboundImage[] = [];
    build(
      undefined,
      {},
      () => 'main',
      async (image) => {
        saved.push(image);
        return refs[saved.length - 1]!;
      },
    );
    const current = surface as AssistantSurface;
    const accepted = await current.inject({
      channelId: 'loopback',
      conversationId: 'c1',
      senderId: 'u1',
      text: '两张图',
      images: [
        { mediaType: 'image/png', data: new Uint8Array([1]) },
        { mediaType: 'image/jpeg', data: new Uint8Array([2]) },
      ],
    });
    assert.equal(accepted.ok, true);
    await until(() => calls.length === 1, '执行核收到相册');
    assert.equal(saved.length, 2, '每张图都过一遍 saveImage');
    assert.deepEqual(calls[0]?.image, refs[0]);
    assert.deepEqual(calls[0]?.images, refs);
  });

  test('没有图片落盘口 → 明确失败（不是静默当文字处理）', async () => {
    build();
    const current = surface as AssistantSurface;
    const rejected = await current.inject({
      channelId: 'loopback',
      conversationId: 'c1',
      senderId: 'u1',
      text: '',
      image: { mediaType: 'image/png', data: new Uint8Array([1, 2, 3]) },
    });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.ok === false && rejected.reason, 'image-failed');
    assert.equal(calls.length, 0);
  });
});
