/**
 * 设置页真模块的单测用最小假 DOM（不在生产 bundle 里，只有 `*.test.ts` 会 import）。
 *
 * 为什么自写而不是 jsdom：本仓库没有 DOM 测试依赖，且这里要断言的只是「节点怎么拼出来的」。
 * 只实现被模块真正用到的那批成员；缺了就报错（而不是静默返回 undefined），免得测试假绿。
 * @module pet-xiaobai/src/standalone/settings-page/app/testing/fake-dom
 */

/** 假节点：结构 + 属性 + 事件监听的最小集合。 */
export class FakeNode {
  readonly nodeType = 1;
  readonly children: FakeNode[] = [];
  readonly attributes: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  readonly listeners: Record<string, Array<(event?: unknown) => void>> = {};
  readonly style: Record<string, string> = {};
  parent: FakeNode | null = null;

  tag: string;
  className = '';
  /** 自身文本（没有子节点时就是 textContent；有子节点时按真实 DOM 语义拼起来）。 */
  private ownText = '';
  hidden = false;
  open = false;
  disabled = false;
  checked = false;
  readOnly = false;
  value = '';
  type = '';
  autocomplete = '';
  placeholder = '';
  maxLength = 0;
  tabIndex = 0;
  min = '';
  max = '';
  step = '';
  id = '';
  rect = { left: 10, top: 20, bottom: 60, width: 120, height: 40 };
  focused = false;
  scrolled = 0;

  constructor(tag: string) {
    this.tag = tag;
  }

  /** 真实 DOM 语义：赋值会清空子节点；读取返回整棵子树的文本拼接。 */
  get textContent(): string {
    if (this.children.length === 0) return this.ownText;
    return this.children.map((child) => child.textContent).join('');
  }

  set textContent(value: string) {
    this.ownText = String(value);
    this.children.length = 0;
  }

  get firstElementChild(): FakeNode | null {
    return this.children.find((child) => child.nodeType === 1) ?? null;
  }

  get classList(): {
    toggle: (name: string, on?: boolean) => void;
    add: (name: string) => void;
    remove: (name: string) => void;
    contains: (name: string) => boolean;
  } {
    const read = (): string[] => this.className.split(/\s+/).filter(Boolean);
    const write = (names: string[]): void => {
      this.className = names.join(' ');
    };
    return {
      toggle: (name: string, on?: boolean) => {
        const has = read().includes(name);
        const want = on === undefined ? !has : on;
        if (want && !has) write([...read(), name]);
        if (!want && has) write(read().filter((entry) => entry !== name));
      },
      add: (name: string) => {
        if (!read().includes(name)) write([...read(), name]);
      },
      remove: (name: string) => write(read().filter((entry) => entry !== name)),
      contains: (name: string) => read().includes(name),
    };
  }

  /** 顺着父指针走到最顶上的节点（`isConnected` 与「被移除」判定都用它）。 */
  private topNode(): FakeNode {
    return this.parent ? this.parent.topNode() : this;
  }

  get isConnected(): boolean {
    const top = this.topNode();
    return top.tag === '#document' || top.tag === 'body' || top.tag === 'html';
  }

  append(...nodes: FakeNode[]): void {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }

  remove(): void {
    const parent = this.parent;
    if (!parent) return;
    const at = parent.children.indexOf(this);
    if (at >= 0) parent.children.splice(at, 1);
    this.parent = null;
  }

  contains(other: FakeNode | null): boolean {
    let node: FakeNode | null = other;
    while (node) {
      if (node === this) return true;
      node = node.parent;
    }
    return false;
  }

  querySelectorAll<T>(selector: string): T[] {
    const wanted = selector.replace(/^\./, '');
    const hits: FakeNode[] = [];
    const walk = (node: FakeNode): void => {
      for (const child of node.children) {
        if (child.classList.contains(wanted)) hits.push(child);
        walk(child);
      }
    };
    walk(this);
    return hits as unknown as T[];
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = String(value);
  }

  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }

  addEventListener(type: string, listener: (event?: unknown) => void): void {
    (this.listeners[type] ??= []).push(listener);
  }

  removeEventListener(type: string, listener: (event?: unknown) => void): void {
    this.listeners[type] = (this.listeners[type] ?? []).filter((entry) => entry !== listener);
  }

  /** 触发自己身上的监听（没有就什么都不做）。 */
  fire(type: string, event: unknown = {}): void {
    for (const listener of this.listeners[type] ?? []) listener(event);
  }

  scrollIntoView(): void {
    this.scrolled += 1;
  }

  focus(): void {
    this.focused = true;
  }

  getBoundingClientRect(): { left: number; top: number; bottom: number; width: number; height: number } {
    return this.rect;
  }
}

/** 装好假 DOM 之后的句柄。 */
export interface FakeDom {
  readonly root: FakeNode;
  readonly body: FakeNode;
  readonly byId: Map<string, FakeNode>;
  /** `history.replaceState` 收到的地址（用来断言令牌片段被清掉）。 */
  readonly replaced: string[];
}

/** 启动数据：默认与真实 settings-page 注入的形状一致。 */
export const DEFAULT_BOOT = {
  routePath: '/pet-xiaobai',
  logoUrl: '/pet-xiaobai/logo',
  avatarMaxSide: 512,
  hiddenSpeechIds: ['dsh'],
  appearances: ['classic', 'macos', 'glass', 'ios'],
  appearanceLabels: { classic: '经典', macos: 'macOS 设置', glass: '液态玻璃', ios: 'iOS 列表' },
  appearanceHints: { classic: '现在这套', macos: '系统设置风', glass: '液态玻璃风', ios: 'iOS 列表风' },
  schemes: ['light', 'dark', 'system'],
  schemeLabels: { light: '浅色', dark: '深色', system: '跟随系统' },
  schemeHints: { light: '浅色界面', dark: '深色界面', system: '跟随系统' },
  version: '0.0.0-test',
  repoUrl: 'https://example.test/pet-xiaobai',
  releasesUrl: 'https://example.test/pet-xiaobai/releases/latest',
  voices: [{ id: 'azure/x', name: '音色', tag: '', provider: 'Azure' }],
  defaultVoice: 'azure/x',
  fonts: ['f1'],
  displays: ['web'],
  corners: ['top-left'],
  physics: {},
  font: {},
  weights: {},
  powerContextProviderId: 'powercontext',
};

/**
 * 安装假 DOM 到全局（`window` / `document` / `location` / `history` / `Node`）。
 *
 * 模块顶层会读这些全局，所以必须在 `import('./core.ts')` **之前**调用。
 *
 * @param options - 覆盖启动数据与地址片段。
 * @returns 文档根、body、id 索引与 history 记录。
 */
export function installFakeDom(options: { boot?: unknown; hash?: string; pathname?: string } = {}): FakeDom {
  const root = new FakeNode('html');
  const body = new FakeNode('body');
  root.append(body);
  const byId = new Map<string, FakeNode>();
  const replaced: string[] = [];
  const globals = globalThis as unknown as Record<string, unknown>;

  globals.Node = FakeNode;
  globals.document = {
    documentElement: root,
    body,
    activeElement: null,
    createElement: (tag: string) => new FakeNode(tag),
    createElementNS: (_ns: string, tag: string) => new FakeNode(tag),
    createTextNode: (text: string) => {
      const node = new FakeNode('#text');
      node.textContent = text;
      return node;
    },
    getElementById: (id: string) => byId.get(id) ?? null,
    addEventListener: (type: string, listener: (event?: unknown) => void) => {
      (root.listeners[type] ??= []).push(listener);
    },
    removeEventListener: (type: string, listener: (event?: unknown) => void) => {
      root.listeners[type] = (root.listeners[type] ?? []).filter((entry) => entry !== listener);
    },
  };
  globals.window = {
    innerHeight: 900,
    __settingsBoot: 'boot' in options ? options.boot : DEFAULT_BOOT,
    addEventListener: (type: string, listener: (event?: unknown) => void) => {
      (root.listeners['window:' + type] ??= []).push(listener);
    },
    removeEventListener: (type: string, listener: (event?: unknown) => void) => {
      root.listeners['window:' + type] = (root.listeners['window:' + type] ?? []).filter((entry) => entry !== listener);
    },
  };
  globals.location = { hash: options.hash ?? '', pathname: options.pathname ?? '/standalone-ai/' };
  globals.history = {
    replaceState: (_state: unknown, _title: string, url: string) => {
      replaced.push(url);
    },
  };
  return { root, body, byId, replaced };
}
