/**
 * 对话面板的动作：记忆删除、发送、附图、确认分发与「加载更早」。
 *
 * 由 ./state 用当前状态装配；这里不持有状态，只把一次用户动作翻译成「调接口 → 补丁」。
 * 每个动作自己兜住异常并交给 fail 端口，调用方拿到的永远是同步的空返回。
 * @module pet-xiaobai/src/client/chat/actions
 */
import { encodeImageFile } from '../../shared/chat/encode.ts';
import type { ChatOrigin } from '../../shared/chat/send.ts';
import { cancelRun } from '../../shared/chat/cancel.ts';
import { createTypewriter } from './typewriter.ts';
import type { EncodedImage } from '../../shared/chat/encode.ts';
import { MAX_ATTACHMENTS } from '../../shared/chat/image-pick.ts';
import { streamChat } from '../../shared/chat/stream.ts';
import { ROUTE_PATH } from '../../shared/constants.ts';
import {
  clearHistory,
  clearOrphans as clearOrphansApi,
  deleteRounds,
  fetchChatConfig,
  fetchOrphans,
  sendMessage,
  type DeleteResult,
} from './api.ts';
import type { ConfirmKind, PanelData } from './types.ts';

/** 动作需要的最小端口。 */
export interface ActionPorts {
  /** 读写当前状态快照（每次渲染重建，取到的就是最新值）。 */
  readonly read: () => PanelData;
  /** 合并一次状态补丁。 */
  readonly patch: (next: Partial<PanelData>) => void;
  /** 把任何异常归一成可展示文案。 */
  readonly fail: (error: unknown) => void;
  /** 重新拉取某只宠物的历史。 */
  readonly reload: (petId: string) => Promise<void>;
  /** 取走本轮来源（粘贴 / 键盘），发送时如实上报给宿主。 */
  readonly takeOrigin: () => ChatOrigin;
  /**
   * 发送代次（跨渲染存活）：每次发送自增。
   *
   * 插话时旧的那次 send 还在 await 里，它回来时会看到代次已经变了——那时**不许**动状态
   * （不能把新草稿清掉、不能把新消息撤掉），否则一次插话会把用户刚发的那句吞掉。
   */
  readonly generation: { current: number };
  /**
   * 当前这一轮的客户端中止句柄。
   *
   * 停止键**不能只靠** `POST /agent/run/:id/cancel`：runId 要等 `start` 帧才到，带图那条路
   * 根本没有流，两种情况下服务端取消都无从谈起。所以同时 abort 本地 fetch——
   * 界面立刻停，服务端那条继续尽力而为。
   */
  readonly activeAbort: { current: AbortController | undefined };
  /** 已请求停止（runId 还没到时先记下，`start` 一到立即取消）。 */
  readonly stopFlag: { current: boolean };
}

/** 记忆动作：按轮删除与清空整只。 */
export function createHistoryActions(ports: ActionPorts): {
  deleteSelected: () => void;
  clearAll: () => void;
} {
  /** 跑一次删除：失败只报错；成功后清勾选并以服务端为准重读。 */
  const apply = async (run: () => Promise<DeleteResult>): Promise<void> => {
    try {
      const result = await run();
      if (!result.ok) {
        ports.fail(result.message);
        return;
      }
      ports.patch({ selected: [], error: '' });
      await ports.reload(ports.read().petId);
    } catch (error) {
      ports.fail(error);
    }
  };

  return {
    deleteSelected: (): void => {
      const { petId, selected } = ports.read();
      if (petId === '' || selected.length === 0) return;
      void apply(() => deleteRounds(petId, selected));
    },
    clearAll: (): void => {
      const { petId } = ports.read();
      if (petId === '') return;
      void apply(() => clearHistory(petId));
    },
  };
}

/** 发送动作：附图压缩、发送、成功后重读。 */
export function createSendActions(ports: ActionPorts): {
  send: () => void;
  stop: () => void;
  queue: () => void;
  inject: () => void;
  pickFile: (file: File) => void;
} {
  /**
   * 真正发出去（send 与 inject 共用的内核）。
   *
   * @param text - 已 trim 的正文。
   * @param attachments - 随这句一起发的图（插话不带图）。
   * @param interject - 是否插话：是的话先掐掉当前这一轮。
   */
  const startSend = (text: string, attachments: readonly EncodedImage[], interject: boolean): void => {
    const data = ports.read();
    // 只发附件、不写字是合法的（截图提问）；两者都没有才算空消息
    if ((text === '' && attachments.length === 0) || data.petId === '') return;
    if (interject) {
      const running = data.runningRunId;
      if (running !== undefined) void cancelRun(running).catch(() => undefined);
    }
    const myGen = (ports.generation.current += 1);
    const origin = ports.takeOrigin();
    // 本轮的中止句柄：停止键要能**立刻**让界面停下，不能等服务端那一拍
    const controller = new AbortController();
    ports.activeAbort.current = controller;
    // 点发送就先清空输入框、把这一句显示出去，再等模型——不让用户盯着一个没变化的输入框
    // 猜「到底发出去没有」。失败时会把草稿放回去（见下面的 catch 分支）。
    ports.patch({
      busy: true,
      error: '',
      draft: '',
      attachments: [],
      pendingUser: text,
      streamText: '',
      streamTool: undefined,
    });
    void (async () => {
      try {
        // 带图仍走整段的 POST /chat：流式端点不支持附件（图片要先落盘再进上下文）
        if (attachments.length > 0) {
          const result = await sendMessage(
            data.petId,
            text,
            undefined,
            origin,
            attachments.map((one) => ({ mediaType: one.mediaType, data: one.base64 })),
          );
          if (ports.generation.current !== myGen) return;
          if (!result.ok) {
            // 失败：文字与图都放回输入框（重试就是再点一次发送）
            ports.patch({ draft: text, attachments, pendingUser: undefined });
            ports.fail(result.message);
            return;
          }
          // 成功：这一句马上会从历史读回来，待发气泡必须撤掉——留着就会与历史里的那条重复显示
          ports.patch({
            pendingUser: undefined,
            streamText: '',
            streamTool: undefined,
            runningRunId: undefined,
          });
          await ports.reload(data.petId);
          return;
        }
        // 纯文本走事件流：边到边显示，工具调用实时可见
        const url = ROUTE_PATH + '/chat/stream?pet=' + encodeURIComponent(data.petId) + '&surface=any';
        // 上游把若干字打成一个增量，直接整块刷会「一段一段蹦」；这里铺成逐字出现
        const typer = createTypewriter((shown) => ports.patch({ streamText: shown }));
        const state = await streamChat(url, text, origin, {
          onEvent: (event) => {
            if (event.type === 'text-delta') {
              typer.push(event.delta);
              return;
            }
            // run 身份一到就记下来；如果用户已经点过停止（那时 runId 还没到），这里立刻补上取消
            if (event.type === 'start') {
              ports.patch({ runningRunId: event.runId });
              if (ports.stopFlag.current) void cancelRun(event.runId).catch(() => undefined);
              return;
            }
            if (event.type === 'tool-call') ports.patch({ streamTool: event.tool });
            else if (event.type === 'tool-result') ports.patch({ streamTool: undefined });
          },
        });
        // 无论成败：先把还没显示完的尾巴放出来（否则最后一句会卡在打字机里）
        typer.flush();
        if (!state.ok) {
          // 已经被后来的插话顶掉：这一轮的状态不归我管了，别把新一轮的草稿/气泡清掉
          if (ports.generation.current !== myGen) return;
          // 被用户停止 / 失败：把这句话放回输入框（重试就是再点一次）。
          // 取消还要**安静**收场——用户自己按的停止，不该再弹一条红字报错。
          ports.patch({ draft: text, pendingUser: undefined, streamText: '', runningRunId: undefined });
          if (state.reason !== 'aborted') ports.fail(state.message ?? state.reason);
          return;
        }
        if (ports.generation.current !== myGen) return;
        ports.patch({
          streamText: '',
          streamTool: undefined,
          pendingUser: undefined,
          runningRunId: undefined,
        });
        await ports.reload(data.petId);
      } catch (error) {
        ports.fail(error);
      } finally {
        // 只有「最后一次发送」才关 busy：插话时旧的那次收尾不该把新的一轮放成空闲
        if (ports.generation.current === myGen) ports.patch({ busy: false, runningRunId: undefined });
      }
    })();
  };

  return {
    send: (): void => {
      const data = ports.read();
      startSend(data.draft.trim(), data.attachments, data.busy);
    },
    stop: (): void => {
      const data = ports.read();
      // 已经在停：连点不该再发一次请求
      if (data.stopping) return;
      // 先让服务端停 —— 这一步才是真正的「停止」，它会中止模型请求
      ports.stopFlag.current = true;
      ports.patch({ stopping: true });
      const runId = data.runningRunId;
      if (runId !== undefined) void cancelRun(runId).catch(() => undefined);
      // 兜底：3 秒内没等到收尾（取消请求丢了 / 服务端没回），就本地掐断，界面不能永远转圈
      setTimeout(() => {
        if (ports.read().stopping) ports.activeAbort.current?.abort();
      }, 3000);
    },
    queue: (): void => {
      const data = ports.read();
      const text = data.draft.trim();
      if (text === '') return;
      // 生成中回车 = 排队：正文搬进队列，输入框腾空，用户可以继续补充下一条
      ports.patch({ queued: [...data.queued, text], draft: '' });
    },
    inject: (): void => {
      const data = ports.read();
      const queued = [...data.queued];
      const draft = data.draft.trim();
      // 输入框里还有字就一起带上（DSH 的 Cmd/Ctrl+Enter 也是「发送全部排队消息」）
      const text = [...(draft === '' ? [] : [draft]), ...queued].join('\n');
      if (text === '') return;
      ports.patch({ queued: [] });
      startSend(text, [], true);
    },
    pickFile: (file: File): void => {
      void (async () => {
        try {
          const encoded = await encodeImageFile(file);
          const current = ports.read().attachments;
          // 满 20 张就忽略多余的：不打断用户手里的活，但要说清楚为什么没进去
          if (current.length >= MAX_ATTACHMENTS) {
            ports.fail('一条消息最多带 ' + String(MAX_ATTACHMENTS) + ' 张图');
            return;
          }
          ports.patch({ attachments: [...current, encoded], error: '' });
        } catch (error) {
          ports.fail(error);
        }
      })();
    },
  };
}

/** 外壳动作需要的额外句柄。 */
export interface ShellDeps {
  readonly ports: ActionPorts;
  /** 记忆删除动作（确认后要分发到它们）。 */
  readonly history: { deleteSelected: () => void; clearAll: () => void };
  /** 消息列表容器：展开更早的轮时要按高度差补偿滚动。 */
  readonly listRef: { current: HTMLDivElement | null };
  /** 每次「加载更早」放出的轮数。 */
  readonly pageRounds: number;
}

/** 外壳动作：孤儿清理、确认条分发、刷新与「加载更早」。 */
export function createShellActions(deps: ShellDeps): {
  clearOrphans: () => void;
  ask: (kind: ConfirmKind) => void;
  cancelAsk: () => void;
  confirmAsk: () => void;
  refresh: () => void;
  showOlder: () => void;
} {
  const { ports, history, listRef, pageRounds } = deps;

  /** 清掉已删宠物残留的历史。 */
  const clearOrphans = (): void => {
    void (async () => {
      try {
        const result = await clearOrphansApi();
        if (!result.ok) {
          ports.fail(result.message);
          return;
        }
        ports.patch({ orphans: [], error: '' });
      } catch (error) {
        ports.fail(error);
      }
    })();
  };

  /** 确认条点「确定」后按待办类型分发；先清 pending，避免重复触发。 */
  const confirmAsk = (): void => {
    const kind = ports.read().pending;
    ports.patch({ pending: null });
    if (kind === 'delete-selected') history.deleteSelected();
    else if (kind === 'clear-all') history.clearAll();
    else if (kind === 'clear-orphans') clearOrphans();
  };

  /** 多放一批更早的轮；按高度差补偿滚动位置，视线不跳。 */
  const showOlder = (): void => {
    const el = listRef.current;
    const before = el?.scrollHeight ?? 0;
    ports.patch({ visibleRounds: ports.read().visibleRounds + pageRounds });
    if (el === null) return;
    requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight - before;
    });
  };

  /** 重读配置、孤儿提示与当前宠物的历史：改完对话配置不必刷新整个页面。
   *  当前宠物可能已被删（配置是重新拉的）→ 回落到第一只，否则面板会停在一只不存在的宠物上。 */
  const refresh = (): void => {
    void (async () => {
      try {
        const [config, orphans] = await Promise.all([fetchChatConfig(), fetchOrphans().catch(() => [])]);
        const { petId } = ports.read();
        const nextPetId = config.pets.some((one) => one.id === petId) ? petId : (config.pets[0]?.id ?? '');
        ports.patch({
          pets: config.pets,
          roundsByEntry: config.roundsByEntry,
          personas: config.personaByPet,
          orphans,
          petId: nextPetId,
          // 刷新是「以磁盘为准重读」：头像也换一版，否则刚上传的图还挂在浏览器缓存里。
          avatarVersion: Date.now(),
          error: '',
        });
        await ports.reload(nextPetId);
      } catch (error) {
        ports.fail(error);
      }
    })();
  };

  return {
    clearOrphans,
    ask: (kind: ConfirmKind) => ports.patch({ pending: kind }),
    cancelAsk: () => ports.patch({ pending: null }),
    confirmAsk,
    refresh,
    showOlder,
  };
}
