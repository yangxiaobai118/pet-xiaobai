/**
 * 面板的副作用：首次装配、贴底滚动、输入框自动长高、跟着桌宠的说话刷新。
 *
 * 四件事都绑 DOM / 外部数据源与生命周期，与状态归约分开放；数据由 ./state 传入，这里不持状态。
 * @module pet-xiaobai/src/client/chat/effects
 */
import { getStateSnapshot, subscribeStateSnapshot } from '../state-service.ts';
import { fetchApprovals } from '../../shared/chat/approvals.ts';
import { fetchChatConfig, fetchOrphans } from './api.ts';
import { INPUT_MAX_HEIGHT } from './metrics.ts';
import type { ChatPanelRuntime } from './runtime.ts';
import type { PanelData } from './types.ts';

/** 副作用需要的状态与句柄。 */
export interface ChatEffectsInput {
  readonly data: PanelData;
  readonly patch: (next: Partial<PanelData>) => void;
  readonly fail: (error: unknown) => void;
  readonly reload: (petId: string) => Promise<void>;
  readonly listRef: { current: HTMLDivElement | null };
  readonly draftRef: { current: HTMLTextAreaElement | null };
  /** 已贴到底的那条消息 `ts`：只有它变化时才自动滚底。 */
  readonly newestTs: { current: number };
}

/**
 * 造副作用 hook。
 *
 * @param rt - 注入的 react 能力。
 * @returns 接收状态与句柄的 hook；没有返回值。
 */
export function createChatEffects(rt: ChatPanelRuntime): (input: ChatEffectsInput) => void {
  const { useEffect } = rt;

  return function useChatEffects(input: ChatEffectsInput): void {
    const { data, fail, listRef, draftRef, newestTs, patch, reload } = input;

    // 首次装配：宠物列表 + 孤儿提示 + 第一只宠物的历史。只跑一次，所以依赖留空。
    useEffect(() => {
      void (async () => {
        try {
          // 孤儿历史与配置一起拉：配置里还带着每个条目的记忆轮数（记忆边界线要用）
          const [config, orphans] = await Promise.all([fetchChatConfig(), fetchOrphans().catch(() => [])]);
          const first = config.pets[0]?.id ?? '';
          patch({
            pets: config.pets,
            roundsByEntry: config.roundsByEntry,
            personas: config.personaByPet,
            petId: first,
            orphans,
          });
          await reload(first);
        } catch (error) {
          fail(error);
        } finally {
          patch({ loading: false });
        }
      })();
      // reload/fail/patch 每次渲染都会重建，放进依赖会让这个效应反复重跑。
      // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在挂载时执行一次，见上
    }, []);

    // 只有「有更新的一条」时才贴底：向前加载更早的轮不该把视线拽走
    useEffect(() => {
      const el = listRef.current;
      if (el === null) return;
      const newest = data.messages[data.messages.length - 1]?.ts ?? 0;
      if (newest === newestTs.current) return;
      newestTs.current = newest;
      el.scrollTop = el.scrollHeight;
      // 只看消息列表本身，其余句柄是稳定引用
      // eslint-disable-next-line react-hooks/exhaustive-deps -- 依赖见上一行
    }, [data.messages]);

    // 刚发出的一句、以及流式到达的正文，都要贴着底走：它们不在 messages 里，
    // 只按 messages 滚动的话，新气泡会落在输入框下面——用户看到的像是「发出去没显示」。
    useEffect(() => {
      const el = listRef.current;
      if (el === null) return;
      el.scrollTop = el.scrollHeight;
      // 只在「有新内容进来」时滚：其余状态变化（按钮、错误行）不该把视线拽走
      // eslint-disable-next-line react-hooks/exhaustive-deps -- 见上一行
    }, [data.pendingUser, data.streamText]);

    // 输入框随内容长高：先归零再加回 scrollHeight，否则删字时高度不会缩回去
    useEffect(() => {
      const el = draftRef.current;
      if (el === null) return;
      el.style.height = 'auto';
      el.style.height = Math.min(el.scrollHeight, INPUT_MAX_HEIGHT) + 'px';
      // eslint-disable-next-line react-hooks/exhaustive-deps -- 句柄是稳定引用
    }, [data.draft]);

    // 待确认的工具调用（M4-3）：面板开着时每秒看一眼。工具在等审批时那一轮对话是挂起的，
    // 用户看不到卡片就永远不会有人点——所以这里的「漏拉」等于卡死，宁可多问一次。
    useEffect(() => {
      let stopped = false;
      /** 有工具在跑时 1 秒一拍（那一轮挂在审批上，晚一秒就是晚一秒），空闲时 5 秒一拍。 */
      const intervalMs = (): number => (data.busy ? 1000 : 5000);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const tick = (): void => {
        // 面板没在前台就不问了：审批卡片没人看的时候拉回来也只是白占一条请求
        if (typeof document !== 'undefined' && document.hidden !== true) {
          void fetchApprovals()
            .then((list) => {
              if (!stopped) patch({ approvals: list });
            })
            .catch(() => {
              // 拉不到就保持上一份：网络抖一下不该让卡片整批消失
            });
        }
        if (!stopped) timer = setTimeout(tick, intervalMs());
      };
      timer = setTimeout(tick, 0);
      return () => {
        stopped = true;
        if (timer !== undefined) clearTimeout(timer);
      };
      // 只在挂载 / 换宠物时重订阅；patch 每次渲染重建
      // eslint-disable-next-line react-hooks/exhaustive-deps -- 依赖见上一行
    }, [data.petId]);

    // 别处发起的对话（桌面小窗 / 命令行 / 另一台面板）也要能看见：
    // 面板原来只跟着宿主 `/state` 的 say.counter 刷新，而**独立模式设置页没有人在轮询 /state**，
    // 于是那边聊完这里纹丝不动，直到自己在浏览器里发一条才同步。这里直接盯着历史文件拍一拍。
    useEffect(() => {
      const petId = data.petId;
      if (petId === '') return;
      let stopped = false;
      const timer = setInterval(() => {
        // 自己在生成中就别拍：这一轮结束时本来就会 reload
        if (document.hidden === true) return;
        if (data.busy) return;
        if (stopped) return;
        void reload(petId);
      }, 2000);
      return () => {
        stopped = true;
        clearInterval(timer);
      };
      // 只在换宠物时重订阅；reload 每次渲染重建，不该进依赖
      // eslint-disable-next-line react-hooks/exhaustive-deps -- 依赖见上一行
    }, [data.petId]);

    // 桌宠在自己那边说完话也会写 pets.<id>.say：跟着这一拍刷新历史，
    // 否则面板开着时看不到新对话。只认 counter 变化，避免每拍都重读文件。
    useEffect(() => {
      const petId = data.petId;
      if (petId === '') return;
      let last = getStateSnapshot()?.pets[petId]?.say?.counter ?? 0;
      return subscribeStateSnapshot((snapshot) => {
        const counter = snapshot.pets[petId]?.say?.counter ?? 0;
        if (counter === last) return;
        last = counter;
        void reload(petId);
      });
      // 只在切换宠物时重订阅；reload 每次渲染重建，不该进依赖
      // eslint-disable-next-line react-hooks/exhaustive-deps -- 依赖见上一行
    }, [data.petId]);
  };
}
