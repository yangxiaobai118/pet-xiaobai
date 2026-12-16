/**
 * 助理通道密钥文件的契约测试：脱敏、环境变量优先、整份拒绝、同名留空保持、坏文件要显式覆盖。
 *
 * 用临时目录真落盘（权限收紧这条路只有真文件才能验）；装配细节见 channels/plan.test.ts。
 *
 * 跑法：node --experimental-strip-types --test src/host/assistant/channel-config.test.ts
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { ASSISTANT_CHANNELS_FILE, createChannelConfig } from './channel-config.ts';

/** 造一份临时目录里的通道配置服务。 */
function harness(env: NodeJS.ProcessEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'assistant-channels-'));
  const file = join(dir, ASSISTANT_CHANNELS_FILE);
  const service = createChannelConfig({ file, env });
  return {
    dir,
    file,
    service,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** 一条配齐的飞书通道（密钥是假的，只用于断言不回显）。 */
const FEISHU = {
  id: 'feishu',
  type: 'feishu',
  enabled: true,
  verificationToken: 'vt-secret',
  botWebhook: 'https://open.feishu.cn/open-apis/bot/v2/hook/secret',
  encryptKey: 'ek-secret',
  signSecret: 'ss-secret',
  appId: 'cli_app_1',
  appSecret: 'as-secret-1',
  allowedSenders: ['ou_a'],
  allowedChats: ['oc_1'],
};

/** 一条配齐的通用 webhook 通道。 */
const WEBHOOK = {
  id: 'webhook',
  type: 'webhook',
  enabled: true,
  inboundSecret: 'in-secret',
  outboundUrl: 'https://example.test/assistant',
  allowedSenders: ['alice'],
};

/** 把文件读成对象。 */
function readJson(file: string): { channels: Array<Record<string, unknown>> } {
  return JSON.parse(readFileSync(file, 'utf8')) as { channels: Array<Record<string, unknown>> };
}

describe('通道密钥文件：整份写入与脱敏', () => {
  test('写进去 → 视图只回 has*，密钥值不进响应；装配拿到两条通道', () => {
    const h = harness();
    try {
      const saved = h.service.save({ channels: [FEISHU, WEBHOOK] });
      assert.equal(saved.ok, true);
      const raw = readJson(h.file);
      assert.deepEqual(
        raw.channels.map((one) => one.id),
        ['feishu', 'webhook'],
      );
      assert.equal(raw.channels[0]?.verificationToken, 'vt-secret');
      // 权限只在 POSIX 上能直接断言；Windows 走 icacls（同一套 restrictFile，无法用 mode 读）。
      if (process.platform !== 'win32') {
        assert.equal(statSync(h.file).mode & 0o777, 0o600, '密钥文件只给当前用户读写');
      }

      const view = h.service.view();
      assert.equal(view.problem, undefined);
      assert.deepEqual(
        view.channels.map((one) => one.id),
        ['feishu', 'webhook'],
      );
      const feishu = view.channels[0]!;
      assert.equal(feishu.hasVerificationToken, true);
      assert.equal(feishu.hasBotWebhook, true);
      assert.equal(feishu.hasEncryptKey, true);
      assert.equal(feishu.hasSignSecret, true);
      assert.equal(feishu.hasAppId, true);
      assert.equal(feishu.hasAppSecret, true);
      assert.deepEqual(feishu.allowedSenders, ['ou_a']);
      assert.deepEqual(feishu.allowedChats, ['oc_1']);
      const webhook = view.channels[1]!;
      assert.equal(webhook.hasInboundSecret, true);
      assert.equal(webhook.outboundUrl, 'https://example.test/assistant');

      const text = JSON.stringify(view);
      for (const secret of ['vt-secret', 'ek-secret', 'ss-secret', 'as-secret-1', 'in-secret', 'hook/secret']) {
        assert.equal(text.includes(secret), false, '密钥值不回显：' + secret);
      }

      const plan = h.service.plan();
      assert.deepEqual(
        plan.channels.map((channel) => channel.id),
        ['feishu', 'webhook'],
      );
      assert.deepEqual(
        plan.pending.map((item) => item.id),
        ['telegram'],
        'Telegram 没配，仍在 pending 里（与纯环境变量口径一致）',
      );
    } finally {
      h.cleanup();
    }
  });

  test('同名条目留空 = 保持：再存一次没填密钥，文件里的旧值还在', () => {
    const h = harness();
    try {
      assert.equal(h.service.save({ channels: [FEISHU] }).ok, true);
      const again = h.service.save({
        channels: [
          {
            id: 'feishu',
            type: 'feishu',
            enabled: true,
            botWebhook: 'https://open.feishu.cn/open-apis/bot/v2/hook/new',
            allowedSenders: ['ou_b'],
          },
        ],
      });
      assert.equal(again.ok, true);
      const raw = readJson(h.file);
      const one = raw.channels[0]!;
      assert.equal(one.verificationToken, 'vt-secret', '没重填的密钥沿用旧值');
      assert.equal(one.encryptKey, 'ek-secret');
      assert.equal(one.appId, 'cli_app_1', '收图用的 App ID 同样留空保持');
      assert.equal(one.appSecret, 'as-secret-1', '收图用的 App Secret 同样留空保持');
      assert.equal(one.botWebhook, 'https://open.feishu.cn/open-apis/bot/v2/hook/new', '填了就替换');
      assert.deepEqual(one.allowedSenders, ['ou_b']);
    } finally {
      h.cleanup();
    }
  });

  test('不合规整份拒绝：逐条原因、不写文件', () => {
    const h = harness();
    try {
      const badId = h.service.save({ channels: [{ id: 'Bad Id', type: 'feishu', allowedSenders: ['a'] }] });
      assert.equal(badId.ok, false);
      if (!badId.ok) assert.match(badId.issues[0]!.message, /id/);

      const badUrl = h.service.save({
        channels: [{ id: 'webhook', type: 'webhook', outboundUrl: 'not a url', allowedSenders: ['a'] }],
      });
      assert.equal(badUrl.ok, false);
      if (!badUrl.ok) assert.match(badUrl.issues[0]!.message, /http\(s\)/);

      const dupId = h.service.save({
        channels: [
          { id: 'dup', type: 'webhook', outboundUrl: 'https://example.test/out', allowedSenders: ['a'] },
          { id: 'dup', type: 'feishu', allowedSenders: ['a'] },
        ],
      });
      assert.equal(dupId.ok, false);
      if (!dupId.ok) {
        assert.deepEqual(
          dupId.issues.map((issue) => issue.index),
          [1],
        );
        assert.match(dupId.issues[0]!.message, /id 重复/);
      }

      const dupType = h.service.save({
        channels: [
          { id: 'one', type: 'feishu', allowedSenders: ['a'] },
          { id: 'two', type: 'feishu', allowedSenders: ['a'] },
        ],
      });
      assert.equal(dupType.ok, false);
      if (!dupType.ok) {
        assert.deepEqual(
          dupType.issues.map((issue) => issue.index),
          [1],
        );
        assert.match(dupType.issues[0]!.message, /type 重复/);
      }
      assert.equal(existsSync(h.file), false, '校验不过不许写盘');
    } finally {
      h.cleanup();
    }
  });

  test('现有文件坏了：默认拒绝覆盖，显式 overwrite 才写', () => {
    const h = harness();
    try {
      writeFileSync(h.file, '{oops', 'utf8');
      const refused = h.service.save({ channels: [WEBHOOK] });
      assert.equal(refused.ok, false);
      if (!refused.ok) {
        assert.equal(refused.needOverwrite, true);
        assert.match(refused.message, /overwrite: true/);
      }
      assert.equal(readFileSync(h.file, 'utf8'), '{oops', '拒绝时原样不动');
      assert.match(String(h.service.view().problem), /不是合法 JSON/);

      const saved = h.service.save({ channels: [WEBHOOK] }, { overwrite: true });
      assert.equal(saved.ok, true);
      assert.deepEqual(
        readJson(h.file).channels.map((one) => one.id),
        ['webhook'],
      );
    } finally {
      h.cleanup();
    }
  });

  test('其它顶层键保留', () => {
    const h = harness();
    try {
      writeFileSync(h.file, JSON.stringify({ note: '手写字段', channels: [] }), 'utf8');
      assert.equal(h.service.save({ channels: [WEBHOOK] }).ok, true);
      const raw = JSON.parse(readFileSync(h.file, 'utf8')) as Record<string, unknown>;
      assert.equal(raw.note, '手写字段');
    } finally {
      h.cleanup();
    }
  });
});

describe('通道密钥文件：环境变量优先与装配', () => {
  test('同名字段环境变量非空就覆盖文件值，视图把字段标成被覆盖', () => {
    const h = harness({
      DSH_PET_FEISHU_VERIFICATION_TOKEN: 'env-token',
      DSH_PET_FEISHU_ALLOWED_SENDERS: 'env_sender',
    });
    try {
      assert.equal(h.service.save({ channels: [FEISHU, WEBHOOK] }).ok, true);
      const view = h.service.view();
      assert.deepEqual(view.overridden.feishu, ['verificationToken', 'allowedSenders']);
      assert.deepEqual(view.overridden.webhook, []);
      // 文件里的值还在（面板只标只读，不抹掉）
      assert.equal(view.channels[0]!.hasVerificationToken, true);
    } finally {
      h.cleanup();
    }
  });

  test('文件值足以装配；缺白名单时 pending 说清怎么开；停用则不注册也不 pending', () => {
    const h = harness();
    try {
      assert.equal(h.service.save({ channels: [{ ...WEBHOOK, allowedSenders: [] }] }).ok, true);
      const blocked = h.service.plan();
      assert.deepEqual(blocked.channels, []);
      assert.deepEqual(
        blocked.pending.map((one) => one.id),
        ['feishu', 'webhook', 'telegram'],
        '飞书没配 + webhook 缺白名单 + Telegram 没配，三条都进 pending',
      );
      assert.match(blocked.pending[1]!.reason, /ALLOWED_SENDERS/);

      assert.equal(h.service.save({ channels: [{ ...WEBHOOK, enabled: false }] }).ok, true);
      const disabled = h.service.plan();
      assert.deepEqual(disabled.channels, []);
      assert.deepEqual(
        disabled.pending.map((one) => one.id),
        ['feishu', 'telegram'],
        '停用的 webhook 不注册也不进 pending（其它没配的照旧说明缺什么）',
      );
    } finally {
      h.cleanup();
    }
  });

  test('环境变量单独也能起通道（不写文件）', () => {
    const h = harness({
      DSH_PET_WEBHOOK_INBOUND_SECRET: 's',
      DSH_PET_WEBHOOK_OUTBOUND_URL: 'https://example.test/out',
      DSH_PET_WEBHOOK_ALLOWED_SENDERS: 'alice',
    });
    try {
      const plan = h.service.plan();
      assert.deepEqual(
        plan.channels.map((channel) => channel.id),
        ['webhook'],
      );
      assert.deepEqual(
        plan.pending.map((item) => item.id),
        ['feishu', 'telegram'],
        '没配的其它通道仍在 pending 里（与纯环境变量口径一致）',
      );
    } finally {
      h.cleanup();
    }
  });
});

describe('Telegram 通道：token 落盘但只回 hasBotToken', () => {
  const TELEGRAM = {
    id: 'telegram',
    type: 'telegram' as const,
    enabled: true,
    botToken: '123456:AA-secret',
    allowedSenders: ['42'],
    allowedChats: ['-100'],
  };

  test('保存 → 视图只有 hasBotToken；装配拿到 telegram 通道', () => {
    const h = harness();
    try {
      assert.equal(h.service.save({ channels: [TELEGRAM] }).ok, true);
      const view = h.service.view();
      const one = view.channels[0]!;
      assert.equal(one.type, 'telegram');
      assert.equal(one.hasBotToken, true);
      assert.deepEqual(one.allowedSenders, ['42']);
      assert.deepEqual(one.allowedChats, ['-100']);
      assert.equal(JSON.stringify(view).includes('AA-secret'), false, 'token 不回显');
      const plan = h.service.plan();
      assert.deepEqual(
        plan.channels.map((channel) => channel.id),
        ['telegram'],
      );
    } finally {
      h.cleanup();
    }
  });

  test('环境变量非空时覆盖 token，视图把 token 标为被覆盖', () => {
    const h = harness({ DSH_PET_TELEGRAM_BOT_TOKEN: '777:env-token' });
    try {
      assert.equal(h.service.save({ channels: [TELEGRAM] }).ok, true);
      const view = h.service.view();
      assert.deepEqual(view.overridden.telegram, ['botToken']);
      assert.equal(view.channels[0]!.hasBotToken, true, '文件里的旧值还在，只是不生效');
    } finally {
      h.cleanup();
    }
  });

  test('同名条目留空 = 保持：再存一次没填 token，文件里的旧值还在', () => {
    const h = harness();
    try {
      assert.equal(h.service.save({ channels: [TELEGRAM] }).ok, true);
      assert.equal(
        h.service.save({ channels: [{ ...TELEGRAM, botToken: undefined, allowedChats: ['-200'] }] }).ok,
        true,
      );
      const raw = JSON.parse(readFileSync(h.file, 'utf8')) as { channels: Array<Record<string, unknown>> };
      assert.equal(raw.channels[0]?.botToken, '123456:AA-secret');
      assert.deepEqual(raw.channels[0]?.allowedChats, ['-200']);
    } finally {
      h.cleanup();
    }
  });
});
