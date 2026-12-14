/**
 * 给 `jsx` 包一层：**静态 children 数组自动补下标 key**。
 *
 * 为什么需要：面板里大量写法是 `h('div', { className: 'x', children: [a, b, c] })`——
 * 结构写死的静态列表，顺序永远不变，本来不需要 key。但 React 18 的开发构建对**任何**数组
 * children 都会校验 key（`validateChildKeys`），于是控制台一直刷
 * `Each child in a list should have a unique "key" prop`，把真正的报错淹掉。
 *
 * 为什么在中心做而不是改 30 处调用：那些列表确实是静态的，逐处加 `key` 只是把噪声换成
 * 30 个没意义的字符串常量；动态列表（`.map`）在源码里都已经显式写了 key，不受这里影响
 * （本函数只补**缺 key** 的元素，已有的原样保留）。
 *
 * 只在开发构建里有意义（生产构建不校验），但代价只是一次数组 map，且仅当数组里真的缺 key
 * 时才重建 props，所以开销可以忽略。
 * @module pet-xiaobai/src/client/jsx-keyed
 */

/** `jsx(type, props)` 的最小形状（react/jsx-runtime 的 jsx 与 createElement 都满足）。 */
export type JsxLike = (type: unknown, props?: Record<string, unknown> | null) => unknown;

/** 用到的 react 能力：判元素与克隆（元素的 key 不可变，只能 cloneElement）。 */
export interface ReactForKeys {
  isValidElement(value: unknown): boolean;
  cloneElement(element: never, props: { key: string }): unknown;
}

/**
 * 包一层 jsx：数组 children 里缺 key 的元素补一个稳定的下标 key。
 *
 * @param jsx - 原始 jsx 函数（`react/jsx-runtime` 的 jsx）。
 * @param react - 提供 `isValidElement` / `cloneElement`。
 * @returns 行为相同、但不会再触发「列表缺 key」警告的 jsx 函数。
 */
export function keyedJsx(jsx: JsxLike, react: ReactForKeys): JsxLike {
  const fill = (children: unknown[]): { next: unknown[]; touched: boolean } => {
    let touched = false;
    const next = children.map((child, index) => {
      if (!react.isValidElement(child)) return child;
      const key = (child as { key?: unknown }).key;
      if (key !== null && key !== undefined) return child;
      touched = true;
      return react.cloneElement(child as never, { key: 'auto-' + String(index) });
    });
    return { next, touched };
  };
  return (type, props) => {
    const children = props?.children;
    if (Array.isArray(children)) {
      const { next, touched } = fill(children);
      // 没有需要补的就不重建 props：绝大多数渲染路径保持原样对象，React 可以直接走 bailout。
      if (touched) return jsx(type, { ...props, children: next });
    }
    return jsx(type, props);
  };
}
