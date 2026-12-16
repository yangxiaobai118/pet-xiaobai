/**
 * 通道装配（环境变量 → 通道）的单元测试：缺项要说清、空白名单要拒、配齐才注册。
 *
 * 跑法：node --experimental-strip-types --test src/host/assistant/channels/plan.test.ts
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { feishuConfigFrom, planChannels, webhookConfigFrom } from './plan.ts';

describe('飞书：环境变量装配', () => {
  test('什么都没配：缺两项，通道不起（这是正常状态）', () => {
    const plan = feishuConfigFrom({});
    assert.equal(plan.ok, false);
    assert.match(plan.ok ? '' : plan.reason, /DSH_PET_FEISHU_VERIFICATION_TOKEN、DSH_PET_FEISHU_BOT_WEBHOOK/);
  });

  test('只有凭证没有白名单：不起，并说清怎么开', () => {
    const plan = feishuConfigFrom({
      DSH_PET_FEISHU_VERIFICATION_TOKEN: 't',
      DSH_PET_FEISHU_BOT_WEBHOOK: 'https://hook',
    });
    assert.equal(plan.ok, false);
    assert.match(plan.ok ? '' : plan.reason, /DSH_PET_FEISHU_ALLOWED_SENDERS/);
    assert.match(plan.ok ? '' : plan.reason, /DSH_PET_FEISHU_ALLOW_ALL=1/);
  });

  test('配齐：白名单去重去空白、可选密钥按需带上', () => {
    const plan = feishuConfigFrom({
      DSH_PET_FEISHU_VERIFICATION_TOKEN: ' t ',
      DSH_PET_FEISHU_BOT_WEBHOOK: 'https://hook',
      DSH_PET_FEISHU_ALLOWED_SENDERS: 'ou_a, ou_b ,ou_a,',
      DSH_PET_FEISHU_ALLOWED_CHATS: 'oc_1',
      DSH_PET_FEISHU_ENCRYPT_KEY: 'ek',
      DSH_PET_FEISHU_SIGN_SECRET: '',
    });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    assert.equal(plan.config.verificationToken, 't');
    assert.deepEqual(plan.config.allowedSenders, ['ou_a', 'ou_b']);
    assert.deepEqual(plan.config.allowedChats, ['oc_1']);
    assert.equal(plan.config.encryptKey, 'ek');
    assert.equal(plan.config.signSecret, undefined);
    assert.equal(plan.config.allowAll, false);
  });

  test('收图凭证：App ID / App Secret 两项都填才带上，单项忽略', () => {
    const base = {
      DSH_PET_FEISHU_VERIFICATION_TOKEN: 't',
      DSH_PET_FEISHU_BOT_WEBHOOK: 'https://hook',
      DSH_PET_FEISHU_ALLOWED_SENDERS: 'ou_a',
    };
    const both = feishuConfigFrom({
      ...base,
      DSH_PET_FEISHU_APP_ID: ' cli_x ',
      DSH_PET_FEISHU_APP_SECRET: 'as',
    });
    assert.equal(both.ok, true);
    if (both.ok) {
      assert.equal(both.config.appId, 'cli_x', '环境变量值去掉首尾空白');
      assert.equal(both.config.appSecret, 'as');
    }
    for (const partial of [{ DSH_PET_FEISHU_APP_ID: 'cli_x' }, { DSH_PET_FEISHU_APP_SECRET: 'as' }]) {
      const plan = feishuConfigFrom({ ...base, ...partial });
      assert.equal(plan.ok, true);
      if (plan.ok) {
        assert.equal(plan.config.appId, undefined, '只填 App ID 不生效');
        assert.equal(plan.config.appSecret, undefined, '只填 App Secret 不生效');
      }
    }
  });

  test('ALLOW_ALL=1 才放开；白名单可以空', () => {
    const plan = feishuConfigFrom({
      DSH_PET_FEISHU_VERIFICATION_TOKEN: 't',
      DSH_PET_FEISHU_BOT_WEBHOOK: 'https://hook',
      DSH_PET_FEISHU_ALLOW_ALL: '1',
    });
    assert.equal(plan.ok, true);
    assert.equal(plan.ok ? plan.config.allowAll : false, true);
  });
});

describe('通用 webhook：环境变量装配', () => {
  test('缺项报缺项；凭证齐但没白名单也不起', () => {
    const missing = webhookConfigFrom({});
    assert.equal(missing.ok, false);
    assert.match(missing.ok ? '' : missing.reason, /DSH_PET_WEBHOOK_INBOUND_SECRET、DSH_PET_WEBHOOK_OUTBOUND_URL/);

    const noList = webhookConfigFrom({
      DSH_PET_WEBHOOK_INBOUND_SECRET: 's',
      DSH_PET_WEBHOOK_OUTBOUND_URL: 'https://r',
    });
    assert.equal(noList.ok, false);
    assert.match(noList.ok ? '' : noList.reason, /DSH_PET_WEBHOOK_ALLOWED_SENDERS/);
  });

  test('配齐即可', () => {
    const plan = webhookConfigFrom({
      DSH_PET_WEBHOOK_INBOUND_SECRET: 's',
      DSH_PET_WEBHOOK_OUTBOUND_URL: 'https://r',
      DSH_PET_WEBHOOK_ALLOWED_SENDERS: 'alice',
    });
    assert.equal(plan.ok, true);
    assert.deepEqual(plan.ok ? plan.config.allowedSenders : [], ['alice']);
  });
});

describe('planChannels', () => {
  test('空环境：三种通道都挂「缺什么」，没有可注册通道', () => {
    const plan = planChannels({});
    assert.equal(plan.channels.length, 0);
    assert.deepEqual(
      plan.pending.map((item) => item.id),
      ['feishu', 'webhook', 'telegram'],
    );
  });

  test('配一条只起一条，另一条仍在 pending 里', () => {
    const plan = planChannels({
      DSH_PET_WEBHOOK_INBOUND_SECRET: 's',
      DSH_PET_WEBHOOK_OUTBOUND_URL: 'https://r',
      DSH_PET_WEBHOOK_ALLOWED_SENDERS: 'alice',
    });
    assert.deepEqual(
      plan.channels.map((channel) => channel.id),
      ['webhook'],
    );
    assert.deepEqual(
      plan.pending.map((item) => item.id),
      ['feishu', 'telegram'],
    );
  });

  test('两条都配齐：都能注册，且都声明支持审批', () => {
    const plan = planChannels({
      DSH_PET_FEISHU_VERIFICATION_TOKEN: 't',
      DSH_PET_FEISHU_BOT_WEBHOOK: 'https://hook',
      DSH_PET_FEISHU_ALLOWED_SENDERS: 'ou_a',
      DSH_PET_WEBHOOK_INBOUND_SECRET: 's',
      DSH_PET_WEBHOOK_OUTBOUND_URL: 'https://r',
      DSH_PET_WEBHOOK_ALLOWED_SENDERS: 'alice',
    });
    assert.deepEqual(
      plan.channels.map((channel) => channel.id),
      ['feishu', 'webhook'],
    );
    assert.deepEqual(
      plan.channels.map((channel) => channel.capabilities.approvals),
      [true, true],
    );
  });
});

describe('密钥文件 × 环境变量：环境变量优先', () => {
  /** 文件里配齐的飞书通道。 */
  const FEISHU_FILE = {
    id: 'feishu',
    type: 'feishu' as const,
    enabled: true,
    verificationToken: 'file-token',
    botWebhook: 'https://file.test/hook',
    appId: 'file-cli',
    appSecret: 'file-secret',
    allowedSenders: ['file_sender'],
    allowedChats: ['file_chat'],
  };

  test('文件值足够时装配成功；环境变量非空覆盖同名字段', () => {
    const fileOnly = feishuConfigFrom({}, FEISHU_FILE);
    assert.equal(fileOnly.ok, true);
    if (fileOnly.ok) {
      assert.equal(fileOnly.config.verificationToken, 'file-token');
      assert.equal(fileOnly.config.appId, 'file-cli', '收图凭证也可以来自文件');
      assert.equal(fileOnly.config.appSecret, 'file-secret');
      assert.deepEqual(fileOnly.config.allowedSenders, ['file_sender']);
      assert.deepEqual(fileOnly.config.allowedChats, ['file_chat']);
    }
    const overridden = feishuConfigFrom(
      {
        DSH_PET_FEISHU_VERIFICATION_TOKEN: 'env-token',
        DSH_PET_FEISHU_APP_ID: 'env-cli',
        DSH_PET_FEISHU_APP_SECRET: 'env-secret',
        DSH_PET_FEISHU_ALLOWED_SENDERS: 'env_sender, env_sender2',
      },
      FEISHU_FILE,
    );
    assert.equal(overridden.ok, true);
    if (overridden.ok) {
      assert.equal(overridden.config.verificationToken, 'env-token', '环境变量优先');
      assert.equal(overridden.config.appId, 'env-cli', 'App ID 同样环境变量优先');
      assert.equal(overridden.config.appSecret, 'env-secret');
      assert.deepEqual(overridden.config.allowedSenders, ['env_sender', 'env_sender2'], '白名单整份用环境变量');
      assert.equal(overridden.config.botWebhook, 'https://file.test/hook', '没被覆盖的仍用文件值');
    }
  });

  test('文件缺字段时 pending 说清缺什么；停用的通道不注册也不 pending', () => {
    const partial = { ...FEISHU_FILE, botWebhook: undefined };
    const plan = planChannels({}, [partial]);
    assert.deepEqual(plan.channels, []);
    assert.match(plan.pending[0]?.reason ?? '', /DSH_PET_FEISHU_BOT_WEBHOOK/);

    // 停用的通道不注册、也不进 pending；其它没配的照旧在 pending 里说清缺什么。
    const disabled = planChannels({}, [{ ...FEISHU_FILE, enabled: false }]);
    assert.deepEqual(disabled.channels, []);
    assert.deepEqual(
      disabled.pending.map((item) => item.id),
      ['webhook', 'telegram'],
    );
  });

  test('文件里没配时保持纯环境变量口径', () => {
    const plan = planChannels({}, []);
    assert.equal(plan.pending.length, 3, '三种通道都缺配置');
  });

  test('Telegram：一个 bot token + 白名单就能起；缺白名单/缺 token 各自说清', () => {
    const ok = planChannels({
      DSH_PET_TELEGRAM_BOT_TOKEN: '123:abc',
      DSH_PET_TELEGRAM_ALLOWED_SENDERS: '42',
    });
    assert.deepEqual(
      ok.channels.map((channel) => channel.id),
      ['telegram'],
    );
    assert.equal(ok.channels[0]?.capabilities.approvals, true);

    const noToken = planChannels({ DSH_PET_TELEGRAM_ALLOWED_SENDERS: '42' });
    assert.match(noToken.pending.find((item) => item.id === 'telegram')?.reason ?? '', /DSH_PET_TELEGRAM_BOT_TOKEN/);

    const noList = planChannels({ DSH_PET_TELEGRAM_BOT_TOKEN: '123:abc' });
    assert.match(noList.pending.find((item) => item.id === 'telegram')?.reason ?? '', /ALLOWED_SENDERS/);
  });

  test('Telegram：文件里只存 token，环境变量可覆盖；enabled:false 不注册也不 pending', () => {
    const file = {
      id: 'telegram',
      type: 'telegram' as const,
      enabled: true,
      botToken: 'file-token',
      allowedSenders: ['42'],
      allowedChats: [],
    };
    const fromFile = planChannels({}, [file]);
    assert.deepEqual(
      fromFile.channels.map((channel) => channel.id),
      ['telegram'],
    );
    const overridden = planChannels({ DSH_PET_TELEGRAM_BOT_TOKEN: 'env-token' }, [file]);
    assert.deepEqual(
      overridden.channels.map((channel) => channel.id),
      ['telegram'],
    );
    const disabled = planChannels({}, [{ ...file, enabled: false }]);
    assert.equal(
      disabled.pending.some((item) => item.id === 'telegram'),
      false,
      '停用的不进 pending',
    );
  });
});
