/**
 * 模型失败分类的契约测试：每条规则、优先级与「不猜」的兜底。
 *
 * 这些码会出现在 `/chat` `/whisper` 的失败实体里，也会进日志，所以分类错了比不分类更糟
 * （用户会照着错提示去改密钥 / 去充值）。用例覆盖：状态码矩阵、上游字符串码、文案特征、
 * cause 链、AbortError 的两种含义，以及 hint 的最高优先级。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { classifyFinish, classifyModelFailure, failureCodeLabel, type ModelFailureCode } from './llm-failure.ts';

/** 造一个带任意字段的错误对象。 */
function errorWith(fields: Record<string, unknown>): Error {
  return Object.assign(new Error(String(fields.message ?? 'boom')), fields);
}

describe('classifyModelFailure —— 状态码', () => {
  const cases: Array<[number, ModelFailureCode]> = [
    [400, 'bad-request'],
    [401, 'auth'],
    [402, 'quota'],
    [403, 'auth'],
    [404, 'bad-request'],
    [408, 'timeout'],
    [422, 'bad-request'],
    [429, 'rate-limit'],
    [500, 'upstream'],
    [502, 'upstream'],
    [503, 'upstream'],
  ];
  for (const [status, expected] of cases) {
    test(`HTTP ${status} → ${expected}`, () => {
      assert.equal(classifyModelFailure(errorWith({ status, message: 'provider said no' })), expected);
    });
  }

  test('statusCode / 数字型 code 都认', () => {
    assert.equal(classifyModelFailure(errorWith({ statusCode: 401 })), 'auth');
    assert.equal(classifyModelFailure(errorWith({ code: 429 })), 'rate-limit');
  });
});

describe('classifyModelFailure —— 上游字符串码与文案', () => {
  test('dsh-llm 那套大写下划线码', () => {
    assert.equal(classifyModelFailure(errorWith({ code: 'INVALID_CREDENTIAL' })), 'auth');
    assert.equal(classifyModelFailure(errorWith({ code: 'QUOTA_EXCEEDED' })), 'quota');
    assert.equal(classifyModelFailure(errorWith({ code: 'RATE_LIMITED' })), 'rate-limit');
    assert.equal(classifyModelFailure(errorWith({ code: 'CONTEXT_WINDOW_EXCEEDED' })), 'bad-request');
    assert.equal(classifyModelFailure(errorWith({ code: 'EMPTY_RESPONSE' })), 'empty-response');
  });

  test('独立模式传输层的固定文案', () => {
    assert.equal(
      classifyModelFailure(
        new Error('Standalone AI authentication failed. Check credentials and save settings again.'),
      ),
      'auth',
    );
    assert.equal(
      classifyModelFailure(new Error('Standalone AI provider rate limit reached. Please wait.')),
      'rate-limit',
    );
    assert.equal(
      classifyModelFailure(new Error('Standalone AI is not ready. Configure and enable the model first.')),
      'not-configured',
    );
    assert.equal(classifyModelFailure(new Error('Standalone AI is busy. Please wait.')), 'busy');
    assert.equal(classifyModelFailure(new Error('Standalone AI returned no text.')), 'empty-response');
  });

  test('网络与超时：看网络错误码或文案', () => {
    assert.equal(classifyModelFailure(errorWith({ code: 'ECONNREFUSED' })), 'network');
    assert.equal(classifyModelFailure(new Error('TypeError: fetch failed')), 'network');
    assert.equal(classifyModelFailure(new Error('Socket hang up')), 'network');
    assert.equal(classifyModelFailure(new Error('请求超时')), 'timeout');
  });

  test('中文提示同样能认（界面上给用户看的那种）', () => {
    assert.equal(classifyModelFailure(new Error('密钥无效')), 'auth');
    assert.equal(classifyModelFailure(new Error('额度不足')), 'quota');
  });

  test('cause 链里的真因也算：传输层只留固定文案，真因在 cause', () => {
    const wrapped = new Error('Standalone AI request failed. Check the endpoint and model settings.', {
      cause: Object.assign(new Error('429 Too Many Requests'), { status: 429 }),
    });
    assert.equal(classifyModelFailure(wrapped), 'rate-limit');
  });
});

describe('classifyModelFailure —— 优先级与兜底', () => {
  test('hint 最高优先：超时 / 用户取消都能盖过错误本身', () => {
    assert.equal(classifyModelFailure(errorWith({ status: 401 }), { timedOut: true }), 'timeout');
    assert.equal(classifyModelFailure(errorWith({ status: 401 }), { abortedByCaller: true }), 'aborted');
  });

  test('AbortError 按消息区分「超时」与「取消」', () => {
    const abort = Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
    assert.equal(classifyModelFailure(abort), 'aborted');
    const timed = Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' });
    assert.equal(classifyModelFailure(timed), 'timeout');
  });

  test('认不出来就归 unknown，不猜', () => {
    assert.equal(classifyModelFailure(new Error('something odd happened')), 'unknown');
    assert.equal(classifyModelFailure(undefined), 'unknown');
    assert.equal(classifyModelFailure(42), 'unknown');
  });
});

describe('classifyFinish —— 流的终止块', () => {
  test('kind 决定非错误终止', () => {
    assert.equal(classifyFinish({ kind: 'aborted' }), 'aborted');
    assert.equal(classifyFinish({ kind: 'max-tokens' }), 'max-tokens');
    assert.equal(classifyFinish({ kind: 'stop' }), 'empty-response');
    assert.equal(classifyFinish(undefined), 'empty-response');
  });

  test('kind=error 时按 failure 分类；认不出归上游异常（而不是 unknown）', () => {
    assert.equal(classifyFinish({ kind: 'error', failure: { code: 'QUOTA_EXCEEDED' } }), 'quota');
    assert.equal(classifyFinish({ kind: 'error', failure: { message: 'weird' } }), 'upstream');
  });
});

describe('failureCodeLabel', () => {
  test('每个码都有中文短标签，且不是空的', () => {
    const codes: ModelFailureCode[] = [
      'not-configured',
      'auth',
      'quota',
      'rate-limit',
      'busy',
      'timeout',
      'aborted',
      'network',
      'upstream',
      'bad-request',
      'empty-response',
      'max-tokens',
      'unknown',
    ];
    for (const code of codes) {
      assert.ok(failureCodeLabel(code).length > 0, code);
    }
  });
});
