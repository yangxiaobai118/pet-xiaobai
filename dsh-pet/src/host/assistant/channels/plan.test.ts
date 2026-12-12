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
  test('空环境：两条通道都挂「缺什么」，没有可注册通道', () => {
    const plan = planChannels({});
    assert.equal(plan.channels.length, 0);
    assert.deepEqual(
      plan.pending.map((item) => item.id),
      ['feishu', 'webhook'],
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
      ['feishu'],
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
