/**
 * 粘贴跟踪的契约：标记只影响紧接着的一次发送，缺省是键盘输入，图片粘贴不打标记。
 *
 * 这条判断是硬规则 1 的入口判据——判错一次就等于把不可信的网页内容放进指令位，
 * 所以它值得有独立的失败用例，而不是只靠面板的整机测试。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { createPasteTracker, isTextPaste } from './paste.ts';

describe('createPasteTracker', () => {
  test('没标记 → 键盘输入', () => {
    assert.equal(createPasteTracker().takeOrigin(), 'user-typed');
  });

  test('标记后 → user-pasted，且只生效一次', () => {
    const tracker = createPasteTracker();
    tracker.markPaste();
    assert.equal(tracker.takeOrigin(), 'user-pasted');
    assert.equal(tracker.takeOrigin(), 'user-typed', '取走后必须清零，不能一直当粘贴');
  });

  test('连续标记两次也只算一次（不会漏掉，也不会累计）', () => {
    const tracker = createPasteTracker();
    tracker.markPaste();
    tracker.markPaste();
    assert.equal(tracker.takeOrigin(), 'user-pasted');
    assert.equal(tracker.takeOrigin(), 'user-typed');
  });

  test('两个跟踪器互不影响：状态属于这一次输入框', () => {
    const a = createPasteTracker();
    const b = createPasteTracker();
    a.markPaste();
    assert.equal(b.takeOrigin(), 'user-typed');
  });
});

describe('isTextPaste', () => {
  test('剪贴板带纯文本 → true', () => {
    assert.equal(isTextPaste({ clipboardData: { types: ['text/plain'] } }), true);
  });

  test('带字符集的文本类型也算（各端给的写法不同）', () => {
    assert.equal(isTextPaste({ clipboardData: { types: ['text/plain;charset=utf-8'] } }), true);
  });

  test('只粘图片 → false（那种轮次没有外部正文）', () => {
    assert.equal(isTextPaste({ clipboardData: { types: ['Files', 'image/png'] } }), false);
  });

  test('没有 clipboardData / 空 types → false，不抛', () => {
    assert.equal(isTextPaste({}), false);
    assert.equal(isTextPaste({ clipboardData: null }), false);
    assert.equal(isTextPaste({ clipboardData: { types: [] } }), false);
  });
});
