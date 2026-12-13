/**
 * 打字机的契约：顺序不重排、待显示多时加速、flush 把尾巴一次放完。
 *
 * 用注入的调度器手动推进时间，不依赖真实定时器（否则用例会又慢又不稳）。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { createTypewriter, type TypewriterScheduler } from './typewriter.ts';

/** 手动推进的调度器：`runTicks(n)` 走 n 拍。 */
function manualScheduler(): { scheduler: TypewriterScheduler; runTicks: (n: number) => void } {
  const queue: (() => void)[] = [];
  return {
    scheduler: {
      schedule: (fn) => {
        queue.push(fn);
        return queue.length - 1;
      },
      cancel: (handle) => {
        queue[handle as number] = () => undefined;
      },
    },
    runTicks: (n) => {
      for (let i = 0; i < n; i += 1) {
        const next = queue.shift();
        if (next !== undefined) next();
        else break;
      }
    },
  };
}

describe('createTypewriter —— 逐字显示', () => {
  test('一次到 3 个字：一拍只放 1 个字，顺序不变', () => {
    const { scheduler, runTicks } = manualScheduler();
    const seen: string[] = [];
    const typer = createTypewriter((text) => seen.push(text), scheduler);
    typer.push('你好呀');
    runTicks(1);
    assert.deepEqual(seen, ['你']);
    runTicks(2);
    assert.deepEqual(seen, ['你', '你好', '你好呀']);
  });

  test('待显示很多时加速追平（不会越落越远）', () => {
    const { scheduler, runTicks } = manualScheduler();
    const seen: string[] = [];
    const typer = createTypewriter((text) => seen.push(text), scheduler);
    typer.push('x'.repeat(80));
    runTicks(1);
    // 第一拍就搬 10 个（80/8），而不是 1 个
    assert.equal(seen[0]?.length, 10);
  });

  test('分多次 push：已显示的内容是拼起来的完整文本', () => {
    const { scheduler, runTicks } = manualScheduler();
    let latest = '';
    const typer = createTypewriter((text) => {
      latest = text;
    }, scheduler);
    typer.push('abc');
    runTicks(3);
    typer.push('def');
    runTicks(3);
    assert.equal(latest, 'abcdef');
  });

  test('flush 把剩下的一次放完并停下', () => {
    const { scheduler, runTicks } = manualScheduler();
    let latest = '';
    const typer = createTypewriter((text) => {
      latest = text;
    }, scheduler);
    typer.push('一二三四五');
    runTicks(1);
    typer.flush();
    assert.equal(latest, '一二三四五');
    // 停下之后不再有新的推进
    runTicks(3);
    assert.equal(latest, '一二三四五');
  });

  test('reset 清空且不残留旧文本', () => {
    const { scheduler, runTicks } = manualScheduler();
    let latest = '';
    const typer = createTypewriter((text) => {
      latest = text;
    }, scheduler);
    typer.push('旧的');
    runTicks(1);
    typer.reset();
    assert.equal(typer.text(), '');
    typer.push('新的');
    // reset 取消掉的那一拍还占着队列位置（手工调度器不回收），因此多推两拍
    runTicks(4);
    assert.equal(latest, '新的');
  });

  test('空串 push 不启动计时器', () => {
    const { scheduler, runTicks } = manualScheduler();
    let calls = 0;
    const typer = createTypewriter(() => (calls += 1), scheduler);
    typer.push('');
    runTicks(2);
    assert.equal(calls, 0);
  });
});
