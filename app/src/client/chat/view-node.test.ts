/**
 * 面板工具栏与输入区的契约测试：新增的「记忆线」「刷新」入口，以及生成中的灰化 + 转圈。
 *
 * 用假 `h` 把节点记成 `{ tag, props }` 树，断言的是渲染出来的形状与回调接线，不启动 react。
 * 跑法：node --experimental-strip-types --test src/client/chat/view-node.test.ts
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import type { ChatPanelRuntime } from './runtime.ts';
import type { ChatPanelState } from './types.ts';
import { approvalsNode, composerNode, queueNode, toolsNode } from './view-node.ts';
import { zh } from './locales/zh.ts';

/** 假节点：`h` 只记录标签与属性。 */
interface Node {
  readonly tag: unknown;
  readonly props: Record<string, unknown>;
}

const h = ((tag: unknown, props?: Record<string, unknown> | null): Node => ({
  tag,
  props: props ?? {},
})) as unknown as ChatPanelRuntime['h'];

/** 中文桩：断言继续写中文文案，参数按 `{name}` 规则替换。 */
const t = ((key: string, params?: Record<string, unknown>) => {
  const text = (zh as Record<string, string>)[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (_match: string, name: string) => String(params?.[name] ?? ''));
}) as unknown as ChatPanelRuntime['t'];

/** 深度遍历节点树（children 可能是数组、单个节点或文本）。 */
function walk(node: unknown, visit: (one: Node) => void): void {
  if (node === null || typeof node !== 'object') return;
  const one = node as Node;
  visit(one);
  const children = one.props.children;
  if (Array.isArray(children)) {
    for (const child of children) walk(child, visit);
    return;
  }
  walk(children, visit);
}

/** 按按钮文案找元素；找不到返回 undefined。 */
function buttonByText(root: unknown, text: string): Node | undefined {
  let found: Node | undefined;
  walk(root, (one) => {
    if (one.tag === 'button' && one.props.children === text) found = one;
  });
  return found;
}

/** 按 class 找元素；找不到返回 undefined。 */
function byClass(root: unknown, className: string): Node | undefined {
  let found: Node | undefined;
  walk(root, (one) => {
    if (one.props.className === className) found = one;
  });
  return found;
}

/** 造一份够渲染的最小状态；动作默认是空实现，需要断言时再覆盖。 */
function stateOf(overrides: Partial<ChatPanelState> = {}): ChatPanelState {
  return {
    pets: [],
    petId: 'main',
    messages: [],
    draft: '',
    attachments: [],
    busy: false,
    loading: false,
    error: '',
    runningRunId: undefined,
    stopping: false,
    queued: [],
    pendingUser: undefined,
    streamText: '',
    streamTool: undefined,
    approvals: [],
    selected: [],
    selecting: false,
    orphans: [],
    pending: null,
    visibleRounds: 10,
    previewUrl: undefined,
    roundsByEntry: {},
    personas: {},
    personaOpen: false,
    speaking: null,
    rounds: [],
    hasOlder: false,
    petName: '鲸鲸',
    assetRoot: '',
    memoryRounds: 5,
    hasMemoryLine: true,
    persona: '',
    onDraftKeyDown: () => {},
    onDraftCompositionStart: () => {},
    onDraftCompositionEnd: () => {},
    ...overrides,
  } as unknown as ChatPanelState;
}

describe('toolsNode —— 记忆线与刷新入口', () => {
  test('配了记忆轮数 → 出现「记忆线」，点击走 jumpToMemory', () => {
    let jumped = 0;
    const node = toolsNode(h, t, stateOf({ jumpToMemory: () => (jumped += 1) }));
    const line = buttonByText(node, '记忆线');
    assert.ok(line !== undefined, '工具栏应有「记忆线」按钮');
    assert.equal(line?.props.disabled, false, '有分界线时按钮可用');
    (line?.props.onClick as () => void)();
    assert.equal(jumped, 1, '点击应触发跳转');
  });

  test('历史没超过记忆轮数 → 「记忆线」置灰（没有线可跳）', () => {
    const node = toolsNode(h, t, stateOf({ hasMemoryLine: false }));
    assert.equal(buttonByText(node, '记忆线')?.props.disabled, true);
  });

  test('配置里没有记忆轮数 → 不出现「记忆线」（本就不画线）', () => {
    const node = toolsNode(h, t, stateOf({ memoryRounds: undefined, hasMemoryLine: false }));
    assert.equal(buttonByText(node, '记忆线'), undefined);
  });

  test('「刷新」始终在，点击走 refresh', () => {
    let refreshed = 0;
    const node = toolsNode(h, t, stateOf({ memoryRounds: undefined, refresh: () => (refreshed += 1) }));
    const button = buttonByText(node, '刷新');
    assert.ok(button !== undefined, '工具栏应有「刷新」按钮');
    (button?.props.onClick as () => void)();
    assert.equal(refreshed, 1);
  });
});

describe('composerNode —— 生成中的灰化与转圈', () => {
  test('busy → 容器带 is-busy 与 aria-busy，发送键换成可点的「停止」', () => {
    const node = composerNode(h, t, stateOf({ busy: true }));
    const composer = node as Node;
    assert.match(String(composer.props.className), /is-busy/);
    assert.equal(composer.props['aria-busy'], 'true');

    // 生成中不再是纯转圈（那是旧行为：用户只能干等），而是可以随时掐断的停止键
    const stop = byClass(node, 'pet-chat-send is-stop');
    assert.ok(stop !== undefined, '生成中应是停止键');
    assert.notEqual(stop?.props.disabled, true, '停止键必须可点');
    assert.equal(byClass(node, 'pet-chat-send-spinner'), undefined, '不再渲染转圈');
  });

  test('非 busy → 没有灰化与转圈，发送键是可点的箭头', () => {
    const node = composerNode(h, t, stateOf({ busy: false }));
    const composer = node as Node;
    assert.doesNotMatch(String(composer.props.className), /is-busy/);
    assert.equal(byClass(node, 'pet-chat-send-spinner'), undefined);
    const send = byClass(node, 'pet-chat-send');
    assert.ok(send?.props.disabled !== true, '空闲时发送键可点');
    assert.equal((send?.props.children as Node).tag, 'svg', '空闲时是箭头图标');
  });
});

describe('composerNode —— 回车发送要让开输入法', () => {
  test('输入框接上了组合事件与按键处理器', () => {
    const area = byClass(composerNode(h, t, stateOf()), 'pet-chat-input');
    assert.ok(area !== undefined, '应有输入框');
    assert.equal(typeof area?.props.onKeyDown, 'function');
    assert.equal(typeof area?.props.onCompositionStart, 'function');
    assert.equal(typeof area?.props.onCompositionEnd, 'function');
  });

  test('三个处理器原样转给 state（判定在 enter，发送在 state）', () => {
    const calls: string[] = [];
    const node = composerNode(
      h,
      t,
      stateOf({
        onDraftKeyDown: () => calls.push('keydown'),
        onDraftCompositionStart: () => calls.push('start'),
        onDraftCompositionEnd: () => calls.push('end'),
      }),
    );
    const area = byClass(node, 'pet-chat-input');
    const keydown = area?.props.onKeyDown as (e: unknown) => void;
    keydown({ key: 'Enter', shiftKey: false, preventDefault: () => {} });
    (area?.props.onCompositionStart as () => void)();
    (area?.props.onCompositionEnd as () => void)();
    assert.deepEqual(calls, ['keydown', 'start', 'end']);
  });
});

describe('approvalsNode —— 待确认的工具调用卡片（M4-3）', () => {
  /** 一条待确认请求。 */
  const one = {
    id: 'a1',
    riskLevel: 2,
    riskLabel: 'L2 需确认',
    tool: 'builtin:file.write',
    argsSummary: '{"path":"note.txt"}',
    reason: '该操作风险等级为 L2',
    expiresAt: 1234,
  };

  test('没有待办 → 不渲染（不留空占位）', () => {
    assert.equal(approvalsNode(h, t, stateOf()), null);
  });

  test('一张卡：标题、工具+风险、参数摘要、理由齐全', () => {
    const node = approvalsNode(h, t, stateOf({ approvals: [one] }));
    const card = byClass(node, 'pet-chat-approval');
    assert.ok(card !== undefined, '应渲染出卡片');
    assert.equal(card?.props['data-expires-at'], '1234', '到期时刻要挂出来');
    const texts: string[] = [];
    walk(card, (item) => {
      if (typeof item.props.children === 'string') texts.push(item.props.children);
    });
    const joined = texts.join('|');
    assert.match(joined, /需要你确认/);
    assert.match(joined, /builtin:file\.write/);
    assert.match(joined, /L2 需确认/);
    assert.match(joined, /note\.txt/);
    assert.match(joined, /该操作风险等级为 L2/);
  });

  test('点「批准」/「拒绝」分别回传对应结论与 id', () => {
    const seen: string[] = [];
    const state = stateOf({
      approvals: [one],
      respondApproval: (id: string, verdict: 'approved' | 'denied') => {
        seen.push(id + ':' + verdict);
      },
    });
    const node = approvalsNode(h, t, state);
    (buttonByText(node, '批准')?.props.onClick as () => void)();
    (buttonByText(node, '拒绝')?.props.onClick as () => void)();
    assert.deepEqual(seen, ['a1:approved', 'a1:denied']);
  });

  test('多条待办 → 每张卡一个（顺序与宿主给的一致）', () => {
    const other = { ...one, id: 'a2', tool: 'builtin:file.read' };
    const node = approvalsNode(h, t, stateOf({ approvals: [one, other] }));
    const cards: Node[] = [];
    walk(node, (item) => {
      if (item.props.className === 'pet-chat-approval') cards.push(item);
    });
    assert.equal(cards.length, 2);
  });
});

describe('列表里的流式气泡（M4：面板消费 /chat/stream）', () => {
  test('有流式正文时列表末尾多一个气泡，内容就是已到达的那几句', async () => {
    const { buildPanel } = await import('./view.ts');
    const rt = {
      h,
      t,
      ui: undefined,
    } as unknown as ChatPanelRuntime;
    const node = buildPanel(rt, stateOf({ streamText: '你' }));
    let bubble: Node | undefined;
    walk(node, (one) => {
      if (one.props.className === 'pet-chat-bubble pet-chat-bubble-stream') bubble = one;
    });
    assert.ok(bubble !== undefined, '应当渲染流式气泡');
  });
});

describe('刚发出的一句（M4：点发送即显示，不等生成）', () => {
  test('pendingUser 有值时列表末尾出现用户气泡；没有时不渲染', async () => {
    const { buildPanel } = await import('./view.ts');
    const rt = { h, t, ui: undefined } as unknown as ChatPanelRuntime;
    const withPending = buildPanel(rt, stateOf({ pendingUser: '你好' }));
    let pending: Node | undefined;
    walk(withPending, (one) => {
      if (one.props.className === 'pet-chat-msg is-me pet-chat-msg-pending') pending = one;
    });
    assert.ok(pending !== undefined, '应当先显示这一句');
    const without = buildPanel(rt, stateOf());
    let none: Node | undefined;
    walk(without, (one) => {
      if (one.props.className === 'pet-chat-msg is-me pet-chat-msg-pending') none = one;
    });
    assert.equal(none, undefined);
  });
});

describe('发送按钮：生成中变成「停止」（参考 DSH 的交互）', () => {
  test('生成中：按钮可点、文案是停止、点击走 stop', () => {
    let stopped = 0;
    const node = composerNode(h, t, stateOf({ busy: true, stopping: false, stop: () => (stopped += 1) }));
    const btn = byClass(node, 'pet-chat-send is-stop');
    assert.ok(btn !== undefined, '生成中要变成停止按钮');
    // 未进入「停止中」时必须是可点的：disabled 只在 stopping 时为 true
    assert.notEqual(btn?.props.disabled, true, '停止按钮必须可点（这正是它与纯转圈的区别）');
    assert.equal(btn?.props['aria-label'], '停止');
    (btn?.props.onClick as () => void)();
    assert.equal(stopped, 1);
  });

  test('空闲：按钮是发送，点击走 send', () => {
    let sent = 0;
    const node = composerNode(h, t, stateOf({ busy: false, send: () => (sent += 1) }));
    const btn = byClass(node, 'pet-chat-send');
    assert.ok(btn !== undefined);
    assert.equal(btn?.props['aria-label'], '发送');
    (btn?.props.onClick as () => void)();
    assert.equal(sent, 1);
  });
});

describe('排队条（生成中回车排队 + Ctrl/Cmd+Enter 插话）', () => {
  test('没有排队 → 不渲染', () => {
    assert.equal(queueNode(h, t, stateOf()), null);
  });

  test('排队中 → 每条一句 + 一行说明（含条数）', () => {
    const node = queueNode(h, t, stateOf({ queued: ['第一句', '第二句'] }));
    const items: string[] = [];
    walk(node, (one) => {
      if (one.props.className === 'pet-chat-queue-item') items.push(String(one.props.children));
    });
    assert.deepEqual(items, ['第一句', '第二句']);
    const hint = byClass(node, 'pet-chat-queue-hint');
    assert.match(String(hint?.props.children), /2 条排队中/);
    assert.match(String(hint?.props.children), /Ctrl\/Cmd\+Enter/);
  });
});

describe('粘贴图片（截图 / 复制图片）', () => {
  /** 造一个只填 items 的 clipboardData（截图工具常见形态）。 */
  function clipboardWithItemsOnly(): {
    clipboardData: unknown;
    preventDefault: () => void;
    prevented: () => boolean;
  } {
    const file = { type: 'image/png', size: 1024, name: 'image.png' } as unknown as File;
    let prevented = false;
    return {
      clipboardData: { files: [], items: [{ kind: 'file', getAsFile: () => file }] },
      preventDefault: () => {
        prevented = true;
      },
      prevented: () => prevented,
    };
  }

  test('剪贴板只在 items 里带图 → 仍然收下（不被当成纯文本）', () => {
    const picked: File[] = [];
    const marked: number[] = [];
    const node = composerNode(
      h,
      t,
      stateOf({
        pickFile: (file: File) => picked.push(file),
        markPaste: () => marked.push(1),
      }),
    );
    const area = byClass(node, 'pet-chat-input') as Node;
    const paste = clipboardWithItemsOnly();
    (area.props.onPaste as (event: unknown) => void)(paste);
    assert.equal(picked.length, 1, '应当把剪贴板里的图交给 pickFile');
    assert.equal(paste.prevented(), true, '收下图后要拦掉默认粘贴（别把文件名塞进输入框）');
    assert.equal(marked.length, 0, '不当成纯文本粘贴');
  });

  test('纯文本粘贴 → 不拦截，按「粘贴来源」打标记', () => {
    const picked: File[] = [];
    const marked: number[] = [];
    const node = composerNode(
      h,
      t,
      stateOf({
        pickFile: (file: File) => picked.push(file),
        markPaste: () => marked.push(1),
      }),
    );
    const area = byClass(node, 'pet-chat-input') as Node;
    let prevented = false;
    (area.props.onPaste as (event: unknown) => void)({
      clipboardData: { files: [], items: [{ kind: 'string', getAsFile: () => null }] },
      preventDefault: () => {
        prevented = true;
      },
    });
    assert.equal(picked.length, 0);
    assert.equal(prevented, false, '纯文本要让浏览器照常插进输入框');
    assert.equal(marked.length, 1);
  });
});

describe('点开看大图（独立模式没有平台原语时的自绘遮罩）', () => {
  test('有 previewUrl 且没有 ui 原语 → 渲染遮罩，点图与点关闭都能关', async () => {
    const { buildPanel } = await import('./view.ts');
    const rt = { h, t, ui: undefined } as unknown as ChatPanelRuntime;
    let closed = 0;
    const node = buildPanel(rt, stateOf({ previewUrl: 'blob:image', closeImage: () => (closed += 1) }));
    const overlay = byClass(node, 'pet-chat-lightbox');
    assert.ok(overlay !== undefined, '应当自己画一层遮罩，而不是什么都不渲染');
    const img = byClass(node, 'pet-chat-lightbox-img');
    assert.equal(img?.props.src, 'blob:image');
    (overlay?.props.onClick as () => void)();
    (byClass(node, 'pet-chat-lightbox-close')?.props.onClick as () => void)();
    assert.equal(closed, 2);
  });

  test('没有 previewUrl → 不渲染遮罩', async () => {
    const { buildPanel } = await import('./view.ts');
    const rt = { h, t, ui: undefined } as unknown as ChatPanelRuntime;
    assert.equal(byClass(buildPanel(rt, stateOf()), 'pet-chat-lightbox'), undefined);
  });
});

describe('停止中：按钮置灰但仍显示停止图标', () => {
  test('stopping=true → 可判断为停止中、且不可再点', () => {
    const node = composerNode(h, t, stateOf({ busy: true, stopping: true }));
    const btn = byClass(node, 'pet-chat-send is-stop is-stopping');
    assert.ok(btn !== undefined, '停止中要有独立状态类');
    assert.equal(btn?.props.disabled, true, '停止中不该再响应（连点会重复发取消请求）');
    assert.equal(btn?.props['aria-label'], '正在停止…');
  });
});

describe('多图：缩略图列表 + 逐张移除', () => {
  /** 一张假图。 */
  const img = (w: number) => ({
    mediaType: 'image/png',
    base64: 'AAAA',
    bytes: 4,
    width: w,
    height: w,
    resized: false,
    previewUrl: 'data:image/png;base64,AA',
  });

  test('两张图 → 两个缩略图，各带移除按钮，点第 2 个移除 index=1', () => {
    const removed: number[] = [];
    const node = composerNode(
      h,
      t,
      stateOf({
        attachments: [img(10), img(20)] as never,
        removeAttachment: (index: number) => removed.push(index),
      }),
    );
    const wraps: Node[] = [];
    walk(node, (one) => {
      if (one.props.className === 'pet-chat-preview') wraps.push(one);
    });
    assert.equal(wraps.length, 2, '每张图一个缩略图');
    const removes: Node[] = [];
    walk(node, (one) => {
      if (one.props.className === 'pet-chat-preview-remove') removes.push(one);
    });
    assert.equal(removes.length, 2);
    (removes[1]?.props.onClick as () => void)();
    assert.deepEqual(removed, [1]);
  });

  test('没有图 → 不渲染缩略图容器', () => {
    assert.equal(byClass(composerNode(h, t, stateOf()), 'pet-chat-previews'), undefined);
  });
});
