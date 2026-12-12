/**
 * 独立模式宠物页（`/pet/`）的静态资源测试：CSP 口径、轮询端点、以及「只读路径免令牌」这条边界。
 *
 * 断言的是**页面约定**而不是渲染细节：不写内联脚本/样式、脚本真的去轮询 `/pet-xiaobai/state`、
 * 三条路径在 `request-security` 里是只读放行（写动作仍要令牌）。
 *
 * 跑法：node --experimental-strip-types --test src/standalone/pet-page.test.ts
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { petPage, petPageCss, petPageJs, PET_PAGE_POLL_MS } from './pet-page.ts';
import { createRequestSecurity } from './request-security.ts';

/** 一次伪请求。 */
function request(path: string, method = 'GET'): IncomingMessage {
  return { headers: { host: '127.0.0.1:3080' }, socket: { localPort: 3080 }, method, url: path } as IncomingMessage;
}

/** 一次伪应答（只关心状态码）。 */
function response() {
  return {
    status: 0,
    writeHead(status: number) {
      this.status = status;
    },
    setHeader() {},
    end() {},
  };
}

describe('宠物页静态资源', () => {
  test('HTML 只引外部 CSS/JS，不写内联脚本与样式（CSP default-src none）', () => {
    assert.match(petPage, /<link rel="stylesheet" href="\/pet\/pet\.css">/);
    assert.match(petPage, /<script src="\/pet\/pet\.js" defer><\/script>/);
    assert.doesNotMatch(petPage, /<script>[\s\S]*?\S[\s\S]*?<\/script>/);
    assert.doesNotMatch(petPage, /<style[\s>]/);
    assert.doesNotMatch(petPage, /\sstyle="/);
    assert.doesNotMatch(petPage, /\sonclick="/);
    assert.match(petPage, /id="pet"/, '要有宠物容器');
    assert.match(petPage, /id="bubble"/, '要有气泡容器');
  });

  test('脚本轮询 /pet-xiaobai/state，并按间隔重复', () => {
    assert.match(petPageJs, /\/pet-xiaobai\/state/);
    assert.match(petPageJs, new RegExp('POLL_MS = ' + String(PET_PAGE_POLL_MS)));
    assert.match(petPageJs, /setInterval\(poll, POLL_MS\)/);
    // 交互走 POST 且必须带令牌：没令牌时给「从菜单重新打开」的提示，不静默失败。
    assert.match(petPageJs, /\/pet-xiaobai\/interaction\?pet=/);
    assert.match(petPageJs, /X-Pet-Xiaobai-Token/);
    assert.match(petPageJs, /从桌宠右键菜单重新打开本页/);
  });

  test('CSS 与脚本都不含内联注入点', () => {
    assert.doesNotMatch(petPageCss, /@import/);
    assert.doesNotMatch(petPageJs, /innerHTML/, '不用 innerHTML 拼内容，避免把服务端文本当标记执行');
  });
});

describe('只读路径免令牌（写动作仍要令牌）', () => {
  test('/pet/ 与它的两个资源是公开只读', () => {
    const security = createRequestSecurity();
    for (const path of ['/pet/', '/pet/pet.js', '/pet/pet.css']) {
      const res = response();
      assert.equal(security.authorize(request(path, 'GET'), res as unknown as ServerResponse), true, path + ' 应放行');
      assert.equal(res.status, 0);
    }
  });

  test('宠物页路径的写方法仍要令牌', () => {
    const security = createRequestSecurity();
    const res = response();
    assert.equal(
      security.authorize(request('/pet/', 'POST'), res as unknown as ServerResponse),
      false,
      '宠物页不接写方法',
    );
    assert.equal(res.status, 403);
  });

  test('长得像前缀的路径不会被顺带放行', () => {
    const security = createRequestSecurity();
    for (const path of ['/pet/pet.js.map', '/pets/', '/pet']) {
      const res = response();
      assert.equal(
        security.authorize(request(path, 'GET'), res as unknown as ServerResponse),
        false,
        path + ' 不该被放行',
      );
      assert.equal(res.status, 403);
    }
  });
});
