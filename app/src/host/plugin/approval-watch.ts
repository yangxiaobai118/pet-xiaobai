/**
 * 审批等待的「看得见」：一轮工具调用卡在人工确认上时，把 run 标成 waiting-approval，并让桌宠说一声。
 *
 * 方案 6.5 的硬要求是「等待审批时桌宠进入 waiting-approval 并弹气泡，不许只亮一个角标」——
 * 账本状态（`/agent/runs` 读得到）与气泡是同一件事的两面，所以放在一处，免得两处各写一遍时序。
 * 只做这两件事：裁决、超时、取消仍然全归 {@link ApprovalGate}；气泡也不负责「审批结束了」的通知。
 *
 * 不清理自己写的气泡：确认完之后这一轮会继续生成，回复会接手同一个 `say` 叶子；
 * 取消/超时那种没有回复的情况靠气泡自带的 `duration` 自动收起，比「再写一条清空」少一次误清
 * （等待期间别处的碎碎念气泡不该被这里抹掉）。
 * @module pet-xiaobai/src/host/plugin/approval-watch
 */
import { summarizeArgs } from '../agent/approval-gate.ts';
import type { ApprovalGate } from '../agent/contracts.ts';
import type { PollStateStore } from '../state.ts';

/** 气泡停留时长（ms）：与审批网关的超时（30s）对齐——等多久就提示多久。 */
export const APPROVAL_BUBBLE_MS = 30_000;

/** 气泡里参数摘要最多留多少个字符（摘要本身已脱敏、已截断到 200，气泡还要更短）。 */
export const APPROVAL_SUMMARY_MAX = 60;

/** 一次审批等待的事件。 */
export type ApprovalWaitEvent =
  | {
      /** 开始等人工确认。 */
      readonly phase: 'wait';
      /** 工具引用（如 `builtin:file.write`）。 */
      readonly tool: string;
      /** 已脱敏的参数摘要。 */
      readonly argsSummary: string;
    }
  | { /** 等待结束（批准、拒绝、超时、取消都算）。 */ readonly phase: 'resume' };

/** 审批等待的观察口：由生成循环调用，展示与账本都在实现里。 */
export type ApprovalWatch = (event: ApprovalWaitEvent) => void;

/**
 * 气泡正文：说清「要批准什么」以及「去哪儿批」。
 *
 * @param event - `wait` 事件。
 * @returns 一句能直接进气泡的话。
 */
export function approvalBubbleText(event: Extract<ApprovalWaitEvent, { phase: 'wait' }>): string {
  const summary = event.argsSummary.trim();
  const short = summary.length > APPROVAL_SUMMARY_MAX ? summary.slice(0, APPROVAL_SUMMARY_MAX) + '…' : summary;
  return (
    '需要你确认：' +
    event.tool +
    (short === '' ? '' : ' ' + short) +
    '（在聊天面板里点批准 / 拒绝，或直接回 IM 批准 / 拒绝）'
  );
}

/**
 * 造一个审批观察口：等审批时弹一条气泡，结束时不写任何东西（见模块头）。
 *
 * @param deps - 轮询快照（只用到 writePet）与这一轮由哪只宠物回答。
 * @returns 观察口。
 */
export function createApprovalWatch(deps: {
  readonly state: Pick<PollStateStore, 'writePet'>;
  readonly petId: string;
}): ApprovalWatch {
  return (event) => {
    if (event.phase !== 'wait') return;
    deps.state.writePet(deps.petId, 'say', {
      text: approvalBubbleText(event),
      duration: APPROVAL_BUBBLE_MS,
      // 不联动碎碎念动画：等确认不该把桌宠正在演的动作顶掉（与对话回复同一个口径）。
      anim: false,
    });
  };
}

/** 能让 run 进/出等待态的最小结构（`RunHandle` 的一部分，测试可以给替身）。 */
export interface RunWaitingPort {
  /** 进入 waiting-approval。 */
  waitApproval(): void;
  /** 回到 running。 */
  resume(): void;
}

/**
 * 把人工确认网关包一层：等确认期间 run 处于 waiting-approval，结束后回到 running。
 *
 * 原网关的语义一个字不动（一次性回执 / 超时 / 取消都在它手里），这里只补两个「看得见」的时机。
 * 取消与超时也会走到 `resume`：它对已经收尾的 run 是空操作，不会把终态打回 running。
 *
 * @param gate - 原网关。
 * @param run - 本轮 run 的等待口。
 * @param watch - 展示口（可选：没有就只维护账本状态）。
 * @returns 交给工具执行器的网关。
 */
export function watchApprovalGate(gate: ApprovalGate, run: RunWaitingPort, watch?: ApprovalWatch): ApprovalGate {
  return {
    async request(request) {
      // 先翻状态再弹卡：读 `/agent/runs` 的人不该看到「卡片已经挂着、run 还在 running」。
      run.waitApproval();
      watch?.({ phase: 'wait', tool: request.tool, argsSummary: summarizeArgs(request.args) });
      try {
        return await gate.request(request);
      } finally {
        run.resume();
        watch?.({ phase: 'resume' });
      }
    },
  };
}
