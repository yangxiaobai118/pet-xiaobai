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
import { approvalsNode, composerNode, toolsNode } from './view-node.ts';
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
    attachment: undefined,
    busy: false,
    loading: false,
    error: '',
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
  test('busy → 容器带 is-busy 与 aria-busy，发送键换成转圈', () => {
    const node = composerNode(h, t, stateOf({ busy: true }));
    const composer = node as Node;
    assert.match(String(composer.props.className), /is-busy/);
    assert.equal(composer.props['aria-busy'], 'true');

    const spinner = byClass(node, 'pet-chat-send-spinner');
    assert.ok(spinner !== undefined, '生成中应渲染转圈节点');
    assert.equal(spinner?.tag, 'span');
    const send = byClass(node, 'pet-chat-send is-busy');
    assert.equal(send?.props.disabled, true, '生成中发送键应禁用');
  });

  test('非 busy → 没有灰化与转圈，发送键是可点的箭头', () => {
    const node = composerNode(h, t, stateOf({ busy: false }));
    const composer = node as Node;
    assert.doesNotMatch(String(composer.props.className), /is-busy/);
    assert.equal(byClass(node, 'pet-chat-send-spinner'), undefined);
    const send = byClass(node, 'pet-chat-send');
    assert.equal(send?.props.disabled, false);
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
