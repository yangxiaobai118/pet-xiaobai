/**
 * 「助理」分区的视图层（A1 迁移：`script/assistant.ts` 后半段的通道配置卡）。
 *
 * 卡里能填凭证与白名单，保存即写受控文件并重新装配；每条通道平时只占一行摘要，
 * 点「编辑」才铺开表单。数据与动作都在 `./assistant`，这里只造 DOM。
 * 分区重画（`renderAssistant`）在下一步补，届时把本模块注册给 `setAssistantRenderer`。
 * @module pet-xiaobai/src/standalone/settings-page/app/assistant-cards
 */

import { byId, keyField, make } from './core.ts';
import {
  addAssistantChannel,
  adoptAssistantChannelReject,
  assistantChannelEnvName,
  assistantChannelState,
  assistantListOf,
  assistantTypeLabel,
  assistantChannelView,
  reloadAssistantChannels,
  removeAssistantChannel,
  saveAssistantChannels,
  setAssistantChannelRow,
  testAssistantChannel,
  toggleAssistantChannel,
} from './assistant.ts';
import type { AssistantChannelRow } from './assistant.ts';
import { emptyState, foldCard } from './rows.ts';

/** 字段的可选项。 */
interface FieldOptions {
  password?: boolean;
  saved?: boolean;
  placeholder?: string;
  hint?: string;
}

/** 通道来自服务端的脱敏视图（`GET /assistant/channels` 的 `config`）。 */
interface ChannelConfig {
  problem?: string;
  overridden?: Record<string, unknown>;
}

/** 一条已装配的通道（含最近一条消息与被拒记录）。 */
interface LiveChannel {
  id?: string;
  status?: {
    lastRejectKind?: string;
    lastRejectId?: string;
    lastSenderId?: string;
    lastChatId?: string;
    lastChatType?: string;
    lastText?: string;
    /** 状态里还会有别的事实字段（白名单人数、最近错误…），这里不逐一列举。 */
    [key: string]: unknown;
  };
}

/** 未生效的通道（缺配置 / 白名单为空等）。 */
interface PendingChannel {
  id?: string;
  label?: string;
  reason?: string;
}

/** 一个通道字段（标签 + 控件 + 覆盖/已保存提示）。 */
export function assistantChannelField(
  row: AssistantChannelRow,
  index: number,
  overridden: readonly string[],
  field: keyof AssistantChannelRow,
  label: string,
  options?: FieldOptions,
): HTMLElement {
  const id = 'assistant-ch-' + row.type + '-' + field;
  const flags = options ?? {};
  const isOverridden = overridden.includes(String(field));
  const input = make('input', {
    id,
    type: flags.password ? 'password' : 'text',
    value: String(row[field] === undefined || row[field] === null ? '' : row[field]),
    placeholder: flags.placeholder ? flags.placeholder : '',
    disabled: isOverridden,
    oninput: (event: Event) => setAssistantChannelRow(index, field, inputValue(event)),
  }) as HTMLInputElement;
  // 密钥类字段给一个眼睛：只切换「正在输入」的值，服务端保存的值仍然不回显。
  const control = flags.password
    ? keyField(
        input,
        make('button', { class: 'keyEye', type: 'button', 'aria-label': '显示密码', 'aria-pressed': 'false' }),
      )
    : input;
  const hints: string[] = [];
  if (isOverridden) {
    hints.push('被环境变量 ' + assistantChannelEnvName(row.type, String(field)) + ' 覆盖（这里只读）');
  } else if (flags.saved === true) {
    hints.push('已保存（留空保持）');
  } else if (flags.hint) {
    hints.push(flags.hint);
  }
  return make('div', { class: 'field' }, [
    make('label', { for: id, text: label }),
    control as unknown as Node,
    hints.length > 0 ? make('p', { class: 'fieldHint', text: hints.join(' ') }) : null,
  ]);
}

/** 从事件里取输入框的当前值。 */
function inputValue(event: Event): string {
  return String((event.target as HTMLInputElement | null)?.value ?? '');
}

/** 展开后的字段组（按类型不同）。 */
function expandedFields(row: AssistantChannelRow, index: number, overridden: readonly string[]): HTMLElement[] {
  const fields: HTMLElement[] = [];
  const enabledId = 'assistant-ch-enabled-' + row.type;
  const enabled = make('input', {
    type: 'checkbox',
    id: enabledId,
    checked: row.enabled !== false,
  }) as HTMLInputElement;
  enabled.addEventListener('change', () => {
    setAssistantChannelRow(index, 'enabled', enabled.checked);
  });
  fields.push(
    make('label', { class: 'rowCheck', for: enabledId }, [
      enabled as unknown as Node,
      make('span', { class: 'rowCheckTitle', text: '启用这条通道（停用后不注册，也不报缺配置）' }),
    ]),
  );
  if (row.type === 'telegram') {
    fields.push(
      assistantChannelField(row, index, overridden, 'botToken', 'Bot Token（@BotFather 给的那串）', {
        password: true,
        saved: row.hasBotToken,
        placeholder: row.hasBotToken ? '' : '123456789:AAE...（只填这一项就能收消息）',
      }),
    );
  } else if (row.type === 'webhook') {
    fields.push(
      assistantChannelField(row, index, overridden, 'inboundSecret', '入站共享密钥（Authorization: Bearer）', {
        password: true,
        saved: row.hasInboundSecret,
        placeholder: row.hasInboundSecret ? '' : '填一个随机串',
      }),
    );
    fields.push(
      assistantChannelField(row, index, overridden, 'outboundUrl', '出站地址（POST 一个 JSON）', {
        placeholder: 'https://example.test/assistant',
      }),
    );
  } else {
    fields.push(
      assistantChannelField(row, index, overridden, 'verificationToken', '事件订阅 Verification Token', {
        password: true,
        saved: row.hasVerificationToken,
        placeholder: row.hasVerificationToken ? '' : '飞书后台给的那串',
      }),
    );
    fields.push(
      assistantChannelField(row, index, overridden, 'botWebhook', '自定义机器人 webhook', {
        password: true,
        saved: row.hasBotWebhook,
        placeholder: row.hasBotWebhook ? '' : 'https://open.feishu.cn/open-apis/bot/v2/hook/...',
      }),
    );
    fields.push(
      assistantChannelField(row, index, overridden, 'encryptKey', 'Encrypt Key（可选）', {
        password: true,
        saved: row.hasEncryptKey,
        placeholder: '配了事件加密才填',
      }),
    );
    fields.push(
      assistantChannelField(row, index, overridden, 'signSecret', '机器人签名密钥（可选）', {
        password: true,
        saved: row.hasSignSecret,
        placeholder: '开了签名校验才填',
      }),
    );
    fields.push(
      assistantChannelField(row, index, overridden, 'appId', 'App ID（可选，收图片用）', {
        saved: row.hasAppId,
        placeholder: row.hasAppId ? '' : 'cli_...',
      }),
    );
    fields.push(
      assistantChannelField(row, index, overridden, 'appSecret', 'App Secret（可选，收图片用）', {
        password: true,
        saved: row.hasAppSecret,
        placeholder: row.hasAppSecret ? '' : '只在飞书后台看得到',
      }),
    );
    fields.push(
      make('p', {
        class: 'fieldHint',
        text: 'App ID 与 App Secret 用于下载用户发来的图片，两项要一起填；不填时文本照常，图片只回提示。',
      }),
    );
  }
  const sendersPlaceholder =
    row.type === 'feishu'
      ? 'ou_xxx, ou_yyy'
      : row.type === 'telegram'
        ? '你的数字 user id，如 123456789'
        : 'alice, bob';
  fields.push(
    assistantChannelField(row, index, overridden, 'allowedSenders', '允许的发送者（逗号分隔）', {
      placeholder: sendersPlaceholder,
      hint:
        row.type === 'telegram'
          ? '这里填你自己的 user id（一串正数，找 @userinfobot 要）——不是群 id、也不是下面的会话 id；空 = 谁都不理。'
          : '空 = 谁都不理（没配 ALLOW_ALL 时默认拒绝）。',
    }),
  );
  if (row.type === 'feishu') {
    fields.push(
      assistantChannelField(row, index, overridden, 'allowedChats', '允许的会话（逗号分隔，可选）', {
        placeholder: 'oc_xxx',
        hint: '空 = 不限制会话，仍受发送者白名单约束。',
      }),
    );
  }
  if (row.type === 'telegram') {
    fields.push(
      assistantChannelField(row, index, overridden, 'allowedChats', '允许的群（逗号分隔，可选）', {
        placeholder: '群 id，如 -1006040458135',
        hint: '这里填群（会话）的 chat id：群一般是 -100 开头的负数；留空 = 所有群都允许；【私聊不受这一条限制】，只要发送者在白名单里就能私聊。群里要 @它（点自动补全的蓝色 @）或回复它的消息；把它设成群管理员则能收到全部消息。改过 BotFather 的隐私模式后，必须把 bot 移出群再加回来才生效。',
      }),
    );
  }
  const issue = assistantChannelView.issues[index];
  if (issue) fields.push(make('p', { class: 'fieldHint', 'data-error': 'true', text: issue }));
  return fields;
}

/**
 * 「通道配置」卡：在面板里填凭证与白名单，保存即写受控文件并重新装配。
 */
export function assistantChannelConfigCard(
  config: ChannelConfig | null,
  liveChannels: LiveChannel[] | null,
  pendingChannels: PendingChannel[] | null,
): HTMLElement {
  const rows: AssistantChannelRow[] = Array.isArray(assistantChannelView.draft) ? assistantChannelView.draft : [];
  const liveList = Array.isArray(liveChannels) ? liveChannels : [];
  const liveIds = new Set(liveList.map((one) => String(one.id || '')));
  const liveById = new Map(liveList.map((one) => [String(one.id || ''), one]));
  const types = ['feishu', 'telegram', 'webhook'].filter((type) => !rows.some((row) => row.type === type));
  const overriddenOf = (type: string): string[] => {
    const block = config && config.overridden ? config.overridden[type] : null;
    return Array.isArray(block) ? (block as string[]) : [];
  };
  const head: HTMLElement[] = [];
  if (config && config.problem) {
    head.push(
      make('p', {
        class: 'fieldHint',
        'data-error': 'true',
        text:
          '现有 assistant-channels.json 未生效：' +
          String(config.problem) +
          '。保存会整份覆盖它，需要再点一次「确认覆盖并保存」。',
      }),
    );
  }
  if (config === null) {
    head.push(make('p', { class: 'empty', text: '正在读通道配置…' }));
  }

  const pendingNow = Array.isArray(pendingChannels) ? pendingChannels : [];
  const body: HTMLElement[] =
    rows.length === 0
      ? [
          emptyState(
            '还没有配置真 IM 通道。选一种类型加一条，填完保存即生效。',
            types.length > 0
              ? {
                  label: '添加第一条通道',
                  onClick: () => {
                    const add = byId('assistant-channel-add');
                    if (add) add.click();
                  },
                }
              : undefined,
          ),
        ]
      : rows.map((row, index) => {
          const overridden = overriddenOf(row.type);
          const pendingOne = pendingNow.find((one) => one && String(one.id) === row.id);
          const savedId = assistantChannelView.savedIds !== null && assistantChannelView.savedIds.has(row.id);
          const expanded = assistantChannelView.open[row.id] === true;
          const probe = assistantChannelView.probes[index];
          const liveOne = liveById.get(row.id);
          const liveStatus = liveOne && liveOne.status && typeof liveOne.status === 'object' ? liveOne.status : {};
          const rejectKind =
            liveStatus.lastRejectKind === 'sender' ? 'sender' : liveStatus.lastRejectKind === 'chat' ? 'chat' : '';
          const rejectId = rejectKind === '' ? '' : String(liveStatus.lastRejectId || '');
          const fields: HTMLElement[] = expanded ? expandedFields(row, index, overridden) : [];
          // 没生效的原因与「测试连接」的结果折叠着也要看得见：否则点完感觉什么都没发生。
          if (pendingOne && row.enabled !== false) {
            fields.push(
              make('p', {
                class: 'fieldHint',
                'data-error': 'true',
                text: '没生效：' + String(pendingOne.reason || '（原因未给出）'),
              }),
            );
          }
          if (probe) {
            fields.push(
              make('p', {
                class: 'fieldHint',
                ...(probe.state === 'ok' ? { 'data-ok': 'true' } : {}),
                ...(probe.state === 'bad' ? { 'data-error': 'true' } : {}),
                text: (probe.state === 'ok' ? '✓ ' : probe.state === 'bad' ? '✗ ' : '… ') + String(probe.text),
              }),
            );
          }
          // 最近一条消息的两个 id：用户常把 chat id 填进「发送者」，摆出来就不用猜了。
          const peerSender = String(liveStatus.lastSenderId || '');
          const peerChat = String(liveStatus.lastChatId || '');
          if (peerSender !== '' || peerChat !== '') {
            const peerType = String(liveStatus.lastChatType || '');
            const peerText = String(liveStatus.lastText || '');
            fields.push(
              make('p', {
                class: 'fieldHint',
                text:
                  '最近一条消息：发送者 ' +
                  (peerSender || '—') +
                  ' · 会话 ' +
                  (peerChat || '—') +
                  (peerType === '' ? '' : '（' + peerType + '）') +
                  (peerText === '' ? '' : '「' + peerText + '」') +
                  '。发送者那栏填发送者，会话那栏填会话。',
              }),
            );
          }
          // 真收到过被拒的消息：把那个 id 摆出来，一键填进白名单（用户反馈：填了 id 还提示不在白名单）。
          if (rejectKind !== '' && rejectId !== '') {
            const rejectField = rejectKind === 'sender' ? '允许的发送者' : '允许的会话';
            fields.push(
              make('div', { class: 'fieldHint', 'data-error': 'true' }, [
                make('span', {
                  text:
                    '刚才有条消息被拒：' +
                    (rejectKind === 'sender' ? '发送者' : '会话') +
                    ' ' +
                    rejectId +
                    ' 不在白名单（这条消息的发送者 ' +
                    (peerSender || '—') +
                    ' · 会话 ' +
                    (peerChat || '—') +
                    '；' +
                    rejectField +
                    ' 现在是 ' +
                    (assistantListOf(row[rejectKind === 'sender' ? 'allowedSenders' : 'allowedChats']).join('、') ||
                      '空') +
                    '）。',
                }),
                make('button', {
                  class: 'btn ghost',
                  type: 'button',
                  text: '把 ' + rejectId + ' 加进「' + rejectField + '」',
                  onclick: () => adoptAssistantChannelReject(index, rejectKind, rejectId),
                }),
              ]),
            );
          }
          const stateLine =
            assistantChannelState(row, savedId, liveIds.has(row.id), pendingOne !== undefined) +
            (overridden.length > 0 ? ' · 有 ' + String(overridden.length) + ' 个字段被环境变量覆盖（只读）' : '');
          return make('div', { class: 'rowItem tall' }, [
            make('span', { class: 'rowIcon', text: '⇄' }),
            make(
              'div',
              { class: 'rowMain' },
              [
                make('span', { class: 'rowTitle', text: assistantTypeLabel(row.type) + '（' + row.id + '）' }),
                make('span', { class: 'rowDesc', text: stateLine }),
              ].concat(fields),
            ),
            make('span', { class: 'rowActions' }, [
              make('button', {
                class: 'btn ghost',
                type: 'button',
                text: expanded ? '收起' : '编辑',
                onclick: () => toggleAssistantChannel(row.id),
              }),
              make('button', {
                class: 'btn ghost',
                type: 'button',
                text: assistantChannelView.probing[index] === true ? '测试中…' : '测试连接',
                disabled: assistantChannelView.probing[index] === true,
                onclick: () => void testAssistantChannel(index),
              }),
              make('button', {
                class: 'btn ghost',
                type: 'button',
                text: '删除',
                onclick: () => void removeAssistantChannel(index),
              }),
            ]),
          ]);
        });

  // 加一条：放在列表下面一行（不给列表垫高），实心按钮——灰字点起来像没反应。没得加就整行不出现。
  const addRow: HTMLElement[] = [];
  if (types.length > 0) {
    const select = make('select', { id: 'assistant-channel-new' }) as HTMLSelectElement;
    for (const type of types) {
      select.append(make('option', { value: type, text: assistantTypeLabel(type) }));
    }
    addRow.push(
      make('span', { class: 'fieldHint', text: '新增通道：' }),
      select as unknown as HTMLElement,
      make('button', {
        id: 'assistant-channel-add',
        class: 'btn',
        type: 'button',
        text: '添加通道',
        onclick: () => {
          const node = byId('assistant-channel-new') as HTMLSelectElement | null;
          addAssistantChannel((node?.value ?? 'feishu') as 'feishu' | 'telegram' | 'webhook');
        },
      }),
      make('span', { class: 'fieldHint', text: '加完填密钥，再点「保存并生效」。' }),
    );
  }

  const actions: (HTMLElement | null)[] = [
    make('button', {
      class: 'btn primary',
      type: 'button',
      text: assistantChannelView.saving ? '正在保存…' : '保存并生效',
      disabled: assistantChannelView.saving || config === null,
      onclick: () => void saveAssistantChannels(false),
    }),
    make('button', {
      class: 'btn ghost',
      type: 'button',
      text: '重读文件并重建',
      disabled: assistantChannelView.saving,
      onclick: () => void reloadAssistantChannels(),
    }),
    assistantChannelView.overwrite
      ? make('button', {
          class: 'btn',
          type: 'button',
          text: '确认覆盖并保存',
          disabled: assistantChannelView.saving,
          onclick: () => void saveAssistantChannels(true),
        })
      : null,
    assistantChannelView.dirty
      ? make('span', { class: 'fieldHint', 'data-error': 'true', text: '有未保存的改动' })
      : null,
    make('span', {
      class: 'status',
      'data-error': assistantChannelView.noteBad ? 'true' : 'false',
      text: assistantChannelView.note,
    }),
  ];

  // 保存前先给「现在生效的是什么」：用户改完表单最想知道的就是这一条。
  const liveText =
    (liveList.length === 0
      ? '当前还没有真 IM 通道生效（回环通道只在本机）'
      : '当前已生效：' + liveList.map((one) => String(one.id || '')).join('、')) +
    (pendingNow.length > 0
      ? ' · 未生效：' + pendingNow.map((one) => String(one.label || one.id)).join('、') + '（原因见上面「未启用」卡）'
      : '');
  const liveLine = make('p', { class: 'fieldHint', id: 'assistant-live', text: liveText });
  const configHint = foldCard(
    '通道配置',
    liveText + (assistantChannelView.dirty ? ' · 有未保存的改动' : ''),
    // 保存动作与通道摘要都放上面：展开后加完/保存完就能看到那条通道现在是什么状态。
    [
      make('p', {
        class: 'cardHint',
        text: '凭证与白名单存到 <数据根>/assistant-channels.json（0600 / 仅当前用户）。环境变量优先：被覆盖的字段在下面是只读的；密钥只回「有没有」，值不回显。每条通道平时只占一行摘要，点「编辑」才铺开表单。',
      }),
      ...head,
      liveLine,
      make('div', { class: 'testRow' }, actions),
      make('div', { class: 'rowList' }, body),
      ...(addRow.length > 0 ? [make('div', { class: 'testRow' }, addRow)] : []),
    ],
  );
  return configHint;
}
