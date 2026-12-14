/**
 * `keyedJsx` 的契约：**只补缺 key 的静态数组元素**，其余一律原样。
 *
 * 为什么要钉住它：这是为了让 React 18 开发构建不再对静态 `children: [a, b]` 刷
 * 「列表缺 key」警告；补错了（例如把已有 key 覆盖掉）会真的破坏列表复用。
 *
 * 跑法：node --experimental-strip-types --test src/client/jsx-keyed.test.ts
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneElement, isValidElement } from 'react';
import { jsx } from 'react/jsx-runtime';

import { keyedJsx, type ReactForKeys } from './jsx-keyed.ts';

const h = keyedJsx(jsx as never, { isValidElement, cloneElement } as unknown as ReactForKeys);

type Node = { key?: unknown; props: { children?: unknown } };

describe('keyedJsx', () => {
  test('静态数组里缺 key 的子元素补上下标 key，顺序不变', () => {
    const out = h('div', {
      children: [h('span', { children: 'a' }), h('span', { children: 'b' })],
    }) as Node;
    const kids = out.props.children as Node[];
    assert.equal(kids.length, 2);
    assert.equal(kids[0]?.key, 'auto-0');
    assert.equal(kids[1]?.key, 'auto-1');
  });

  test('已经写了 key 的元素不动（动态列表靠它复用）', () => {
    const out = h('div', {
      children: [h('span', { key: 'first', children: 'a' }), h('span', { children: 'b' })],
    }) as Node;
    const kids = out.props.children as Node[];
    assert.equal(kids[0]?.key, 'first', '已有 key 不能被覆盖');
    assert.equal(kids[1]?.key, 'auto-1');
  });

  test('children 不是数组（单元素 / 文本 / 字符串）时原样返回，不碰 props', () => {
    const single = h('span', { children: 'x' }) as Node;
    assert.equal(single.props.children, 'x');
    const element = h('b', { children: 1 });
    const wrapped = h('span', { children: element }) as Node;
    assert.equal(wrapped.props.children, element, '单个元素不是列表，原样透传');
  });

  test('数组里混着字符串与 null：只给元素补 key，别的原样留着', () => {
    const out = h('div', { children: ['文字', null, h('b', { children: 1 })] }) as Node;
    const kids = out.props.children as unknown[];
    assert.equal(kids[0], '文字');
    assert.equal(kids[1], null);
    assert.equal((kids[2] as Node).key, 'auto-2');
  });

  test('不需要补 key 时不重建 props（同一个数组对象照旧传下去）', () => {
    const children = [h('b', { key: 'x', children: 1 })];
    const out = h('div', { children }) as Node;
    assert.equal(out.props.children, children, '没有缺 key 就没有理由换对象');
  });
});
