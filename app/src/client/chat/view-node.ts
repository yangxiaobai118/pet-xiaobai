/**
 * 面板的工具栏与输入区节点：孤儿提示、多选开关、待发送预览、输入框与发送键。
 *
 * 消息与轮在 ./view-message；这里只放「面板外壳」的交互，`confirm` 留在此处描述点击语义。
 * @module pet-xiaobai/src/client/chat/view-node
 */
import { claimFileDragOver, claimFileDrop, markDropTarget, unmarkDropTarget } from '../file-drop.ts';
import type { DragLike, DropTargetLike } from '../file-drop.ts';
import { firstImageFromClipboard } from '../../shared/chat/image-pick.ts';
import type { Key } from './locales/index.ts';
import type { ChatPanelRuntime } from './runtime.ts';
import type { ChatPanelState, ConfirmKind, DraftKeyEvent } from './types.ts';

/**
 * 已删宠物残留历史的提示条：显示数量并给一个「清理」。
 *
 * 这类宠物已不在配置里，面板列表里根本看不到它——不在这里提示，用户就没有任何入口清掉。
 */
export function orphansNode(h: ChatPanelRuntime['h'], t: ChatPanelRuntime['t'], state: ChatPanelState): unknown {
  if (state.orphans.length === 0) return null;
  const messages = state.orphans.reduce((sum, one) => sum + one.messages, 0);
  return h('div', {
    className: 'pet-chat-orphans',
    children: [
      h('span', { children: t('orphansSummary', { pets: state.orphans.length, messages }) }),
      h('span', { className: 'pet-chat-composer-spacer' }),
      h('button', {
        type: 'button',
        className: 'pet-chat-tool',
        onClick: () => state.ask('clear-orphans'),
        children: t('orphansClear'),
      }),
    ],
  });
}

/** 卷帘块与按钮共用的 id：`aria-controls` 要指向它。 */
const PERSONA_PANEL_ID = 'pet-chat-persona';

/** 「人设」按钮：点一下展开 / 收起工具栏下方那块卷帘。 */
function personaButton(h: ChatPanelRuntime['h'], t: ChatPanelRuntime['t'], state: ChatPanelState): unknown {
  return h('button', {
    type: 'button',
    className: 'pet-chat-tool',
    'aria-expanded': String(state.personaOpen),
    'aria-controls': PERSONA_PANEL_ID,
    onClick: () => state.togglePersona(),
    children: t('toolsPersona'),
  });
}

/**
 * 人设卷帘：当前这只宠物实际在用的那段正文。
 *
 * 在正常流里展开，把消息列表顶下去——人设可以很长，浮在对话上会挡住内容。
 * 收起时保留 DOM 只把高度归零，否则没有展开过渡可播。
 */
export function personaNode(h: ChatPanelRuntime['h'], state: ChatPanelState): unknown {
  return h('div', {
    id: PERSONA_PANEL_ID,
    className: 'pet-chat-persona' + (state.personaOpen ? ' is-open' : ''),
    'aria-hidden': String(!state.personaOpen),
    children: [
      h('div', {
        className: 'pet-chat-persona-clip',
        children: [h('div', { className: 'pet-chat-persona-body', children: state.persona })],
      }),
    ],
  });
}

/** 工具栏：多选开关、删除选中（带数量）、记忆线定位、刷新与清空历史；删除都先走面板内确认条。 */
export function toolsNode(h: ChatPanelRuntime['h'], t: ChatPanelRuntime['t'], state: ChatPanelState): unknown {
  return h('div', {
    className: 'pet-chat-tools',
    children: [
      personaButton(h, t, state),
      h('button', {
        type: 'button',
        className: 'pet-chat-tool',
        'aria-pressed': String(state.selecting),
        onClick: () => state.toggleSelecting(),
        children: state.selecting ? t('toolsCancelSelect') : t('toolsSelect'),
      }),
      state.selecting
        ? h('button', {
            type: 'button',
            className: 'pet-chat-tool',
            disabled: state.selected.length === 0,
            onClick: () => state.ask('delete-selected'),
            children:
              state.selected.length === 0
                ? t('toolsDeleteSelected')
                : t('toolsDeleteSelectedN', { n: state.selected.length }),
          })
        : null,
      // 配置里没有 chatMemoryRounds 时不画线，这个入口也就不该出现
      state.memoryRounds === undefined
        ? null
        : h('button', {
            type: 'button',
            className: 'pet-chat-tool',
            disabled: !state.hasMemoryLine,
            // 置灰时的原因只给读屏：可见文案与其它工具栏按钮一样保持干净
            ...(state.hasMemoryLine ? {} : { 'aria-label': t('toolsMemoryLineHint') }),
            onClick: () => state.jumpToMemory(),
            children: t('toolsMemoryLine'),
          }),
      h('button', {
        type: 'button',
        className: 'pet-chat-tool',
        onClick: () => state.refresh(),
        children: t('toolsRefresh'),
      }),
      h('button', {
        type: 'button',
        className: 'pet-chat-tool',
        onClick: () => state.ask('clear-all'),
        children: t('toolsClearAll'),
      }),
    ],
  });
}

/** 待确认操作的文案键：每条都说清「删什么、不可恢复」。 */
const CONFIRM_TEXT: Record<ConfirmKind, Key> = {
  'delete-selected': 'confirmDeleteSelected',
  'clear-all': 'confirmClearAll',
  'clear-orphans': 'confirmClearOrphans',
};

/**
 * 面板内的确认条：代替浏览器原生 `confirm`，样子跟面板一致。
 *
 * @returns 没有待确认操作时是 null。
 */
export function confirmNode(rt: ChatPanelRuntime, state: ChatPanelState): unknown {
  if (state.pending === null) return null;
  const { h, ui, t } = rt;
  const count =
    state.pending === 'delete-selected'
      ? t('confirmCountRounds', { n: state.selected.length })
      : state.pending === 'clear-orphans'
        ? t('confirmCountOrphans', { n: state.orphans.length })
        : '';
  const description = t(CONFIRM_TEXT[state.pending]) + count + t('confirmIrreversible');
  // 平台原语缺失（旧宿主）时退化为内联确认条，功能不丢、样式差一点
  if (ui === undefined) {
    return h('div', {
      className: 'pet-chat-confirm',
      role: 'alertdialog',
      children: [
        h('span', { children: description }),
        h('span', { className: 'pet-chat-composer-spacer' }),
        h('button', {
          type: 'button',
          className: 'pet-chat-danger',
          onClick: () => state.confirmAsk(),
          children: t('confirmDelete'),
        }),
        h('button', {
          type: 'button',
          className: 'pet-chat-tool',
          onClick: () => state.cancelAsk(),
          children: t('confirmCancel'),
        }),
      ],
    });
  }
  const { Button, Modal } = ui;
  return h(Modal, {
    open: true,
    title: t('confirmTitle'),
    closeLabel: t('close'),
    description,
    onClose: () => state.cancelAsk(),
    footer: h('div', {
      className: 'pet-chat-confirm-actions',
      children: [
        h(Button, { variant: 'ghost', type: 'button', onClick: () => state.cancelAsk(), children: t('confirmCancel') }),
        h(Button, {
          variant: 'primary',
          type: 'button',
          onClick: () => state.confirmAsk(),
          children: t('confirmDelete'),
        }),
      ],
    }),
  });
}

/** 待发送图片的预览条。 */
function previewNode(h: ChatPanelRuntime['h'], t: ChatPanelRuntime['t'], state: ChatPanelState): unknown {
  if (state.attachments.length === 0) return null;
  return h('div', {
    className: 'pet-chat-previews',
    children: state.attachments.map((one, index) =>
      h('div', {
        key: 'a' + String(index),
        className: 'pet-chat-preview',
        children: [
          h('img', { className: 'pet-chat-preview-img', src: one.previewUrl, alt: t('composerImageAlt') }),
          h('span', {
            className: 'pet-chat-preview-meta',
            children: one.width + '×' + one.height,
          }),
          h('button', {
            type: 'button',
            className: 'pet-chat-preview-remove',
            'aria-label': t('removeImage'),
            title: t('removeImage'),
            onClick: () => state.removeAttachment(index),
            children: '×',
          }),
        ],
      }),
    ),
  });
}

/** 发送键里的箭头：与 DSH 输入框一致的圆形按钮造型。 */
/** 停止图标：一个实心方块（与「发送」的箭头形成明确对照）。 */
function stopIcon(h: ChatPanelRuntime['h']): unknown {
  return h('svg', {
    viewBox: '0 0 24 24',
    width: 16,
    height: 16,
    'aria-hidden': 'true',
    children: [h('rect', { x: 6, y: 6, width: 12, height: 12, rx: 2, fill: 'currentColor', stroke: 'none' })],
  });
}

function sendIcon(h: ChatPanelRuntime['h']): unknown {
  return h('svg', {
    viewBox: '0 0 24 24',
    width: 16,
    height: 16,
    'aria-hidden': 'true',
    children: [
      h('path', {
        d: 'M12 19V6M6 12l6-6 6 6',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 2,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }),
    ],
  });
}

/**
 * 输入区：一体化圆角容器 —— 上面输入框，下面工具行（附图 / 发送）。
 *
 * 造型对齐 DSH 自己的输入框；`focus-within` 让整个容器而不是内层框变色，
 * 因为内层 textarea 已经没有边框了。
 */
/**
 * 待确认的工具调用卡片（M4-3）。
 *
 * 一张卡 = 一次挂起中的工具调用：工具名 + 风险等级 + 参数摘要 + 理由 + 两个按钮。
 * 参数与理由都由宿主给出（摘要已脱敏），界面**不自己拼**——拼了就等于多出一份判定逻辑。
 *
 * 没有待办时返回 null（不进 DOM，也不留空占位）。
 *
 * @param h - 建节点函数。
 * @param t - 取文案函数。
 * @param state - 面板状态（读 `approvals` 与回调）。
 * @returns 卡片节点或 null。
 */
export function approvalsNode(h: ChatPanelRuntime['h'], t: ChatPanelRuntime['t'], state: ChatPanelState): unknown {
  if (state.approvals.length === 0) return null;
  return h('div', {
    className: 'pet-chat-approvals',
    role: 'group',
    'aria-label': t('approvalsTitle'),
    children: state.approvals.map((one) =>
      h('div', {
        // React 列表必须有稳定 key：审批卡片是并发出现的，缺 key 会在控制台刷警告并让节点复用错位
        key: one.id,
        className: 'pet-chat-approval',
        // 到期时刻挂在属性上：样式之外的调试与将来的倒计时都能读，不必再存一份状态
        'data-expires-at': String(one.expiresAt),
        children: [
          h('div', { className: 'pet-chat-approval-head', children: t('approvalsTitle') }),
          h('div', {
            className: 'pet-chat-approval-hint',
            children: t('approvalsHint', { tool: one.tool, risk: one.riskLabel }),
          }),
          h('div', { className: 'pet-chat-approval-args', children: one.argsSummary }),
          h('div', { className: 'pet-chat-approval-reason', children: one.reason }),
          h('div', {
            className: 'pet-chat-approval-actions',
            children: [
              h('button', {
                type: 'button',
                className: 'pet-chat-approval-allow',
                onClick: () => state.respondApproval(one.id, 'approved'),
                children: t('approvalsApprove'),
              }),
              h('button', {
                type: 'button',
                className: 'pet-chat-approval-deny',
                onClick: () => state.respondApproval(one.id, 'denied'),
                children: t('approvalsDeny'),
              }),
            ],
          }),
        ],
      }),
    ),
  });
}

/**
 * 生成中的排队条（M4：DSH 式「插话」的前半截）。
 *
 * 生成中回车不打断模型，而是把这一句放进队列（`queued`）；想立刻插话就按 Ctrl/Cmd+Enter，
 * 把队列里的全部一起发出去。这里只负责把「排队中」显示出来。
 *
 * @param h - 建节点函数。
 * @param t - 取文案函数。
 * @param state - 面板状态（读 `queued`）。
 * @returns 排队条节点；没有排队消息时为 null。
 */
export function queueNode(h: ChatPanelRuntime['h'], t: ChatPanelRuntime['t'], state: ChatPanelState): unknown {
  if (state.queued.length === 0) return null;
  return h('div', {
    className: 'pet-chat-queue',
    role: 'group',
    'aria-label': t('queueHint', { n: state.queued.length }),
    children: [
      ...state.queued.map((text, index) =>
        h('div', { key: 'q' + String(index), className: 'pet-chat-queue-item', children: text }),
      ),
      h('div', { className: 'pet-chat-queue-hint', children: t('queueHint', { n: state.queued.length }) }),
    ],
  });
}

export function composerNode(h: ChatPanelRuntime['h'], t: ChatPanelRuntime['t'], state: ChatPanelState): unknown {
  return h('div', {
    className: 'pet-chat-composer' + (state.busy ? ' is-busy' : ''),
    // 生成中整块压灰：读屏与视觉都据此说明「这条已经发出去了」
    'aria-busy': state.busy ? 'true' : undefined,
    onDragEnter: markDropTarget,
    onDragLeave: unmarkDropTarget,
    onDragOver: (event: DragLike) => {
      claimFileDragOver(event);
    },
    onDrop: (event: DropTargetLike) => {
      const file = claimFileDrop(event);
      if (file !== undefined) state.pickFile(file);
      // 放下之后不会再收到 dragleave，这里主动撤高亮，否则边框一直亮着。
      unmarkDropTarget(event);
    },
    children: [
      previewNode(h, t, state),
      h('textarea', {
        className: 'pet-chat-input',
        ref: state.draftRef,
        value: state.draft,
        rows: 2,
        placeholder: t('composerPlaceholder'),
        onChange: (event: { target: { value: string } }) => state.setDraft(event.target.value),
        onPaste: (event: { clipboardData: DataTransfer | null; preventDefault: () => void }) => {
          // 截图工具与「复制图片」有的只填 items（kind=file），只看 files 会表现为「粘了没反应」
          const file = firstImageFromClipboard(event.clipboardData);
          if (file === undefined) {
            // 纯文本粘贴照旧进输入框，但要记下来：这一段会被宿主当数据处理（硬规则 1）
            state.markPaste();
            return;
          }
          event.preventDefault();
          state.pickFile(file);
        },
        onKeyDown: (event: DraftKeyEvent) => state.onDraftKeyDown(event),
        onCompositionStart: () => state.onDraftCompositionStart(),
        onCompositionEnd: () => state.onDraftCompositionEnd(),
      }),
      h('div', {
        className: 'pet-chat-composer-bar',
        children: [
          h('label', {
            className: 'pet-chat-attach',
            title: t('composerAttachTip'),
            children: [
              t('composerAttach'),
              h('input', {
                className: 'pet-chat-file',
                type: 'file',
                accept: 'image/png,image/jpeg,image/webp,image/gif',
                onChange: (event: { target: { files: FileList | null; value: string } }) => {
                  const file = event.target.files?.[0];
                  if (file !== undefined) state.pickFile(file);
                  event.target.value = '';
                },
              }),
            ],
          }),
          h('span', { className: 'pet-chat-composer-spacer' }),
          // 生成中这个按钮变成「停止」：用户可以随时掐断这一轮，而不是干等它说完。
          // 与「发送」共用一个位置，但**永远可点**——这正是它与纯转圈的全部差别。
          h('button', {
            type: 'button',
            className: 'pet-chat-send' + (state.busy ? ' is-stop' : '') + (state.stopping ? ' is-stopping' : ''),
            'aria-label': state.stopping ? t('composerStopping') : state.busy ? t('composerStop') : t('composerSend'),
            title: state.stopping ? t('composerStopping') : state.busy ? t('composerStop') : undefined,
            // 停止中不再响应：连点会重复发取消请求，用户也看不出区别
            disabled: state.stopping,
            onClick: () => (state.busy ? state.stop() : state.send()),
            children: state.busy ? stopIcon(h) : sendIcon(h),
          }),
        ],
      }),
    ],
  });
}
