/**
 * 审批转发：把「需要用户点头」的请求从本机网关送到发起它的那条 IM 会话，裁决再回写网关。
 * 网关是唯一裁决处（一次性回执 / 30 秒超时 / 取消传播都在它那里）——这里只做认领与搬运，
 * 认领键是执行器写进请求的 `runId`，本机界面那条路并存、先到者生效。只转发被跟踪过的 run。
 * 决策与不变量见 docs/audit/ASSISTANT-P0.md。
 * @module pet-xiaobai/src/host/assistant/approvals
 */
import type { ApprovalCard, AssistantChannel, ChannelId, ChannelRegistry } from './channel.ts';
import type { ApprovalListener, ApprovalRequest } from '../agent/approval-gate.ts';

/** 被跟踪的一轮：runId 是认领键，其余是「发到哪」。 */
export interface TrackedRun {
  /** 执行核给的 run 身份。 */
  readonly runId: string;
  /** 内部会话 id（审计/展示用）。 */
  readonly sessionId: string;
  /** 发回哪个通道。 */
  readonly channelId: ChannelId;
  /** 发回哪条会话。 */
  readonly conversationId: string;
}

/** 转发层的依赖。 */
export interface ApprovalForwarderDeps {
  /** 人工确认网关（只用到订阅与回应两个口子）。 */
  readonly approvals: {
    subscribe(listener: ApprovalListener): () => void;
    respond(id: string, verdict: 'approved' | 'denied'): boolean;
  };
  /** 通道注册表。 */
  readonly channels: ChannelRegistry;
  /** 日志出口（通道实现抛错只记一行，不能毁掉这一轮）。 */
  readonly log?: { warn(message: string): void };
}

/** 审批转发层。 */
export interface ApprovalForwarder {
  /**
   * 开始跟踪一轮。
   *
   * @param run - run 身份与去向。
   * @returns 停止跟踪的函数（这一轮结束时调；漏调最多是「这条 run 的请求没人认领」）。
   */
  track(run: TrackedRun): () => void;
  /** 当前在跟踪的 run（排障用）。 */
  tracked(): TrackedRun[];
  /**
   * 通道侧回应一张卡片（回环通道的 HTTP 面用它模拟「用户点了按钮」）。
   *
   * @param cardId - 卡片/请求 id。
   * @param verdict - 只接受 approved / denied。
   * @returns 是否命中了一张发出去、还在等的卡片。
   */
  respond(cardId: string, verdict: 'approved' | 'denied'): boolean;
  /** 取消订阅并中止全部等待（卸载与测试用）。 */
  dispose(): void;
}

/** 一条已转发的卡片：记住它去了哪儿，好把裁决与终态送回去。 */
interface Forwarded {
  readonly channel: AssistantChannel;
  readonly conversationId: string;
  /** 网关侧先出结果时用它叫停通道侧的等待。 */
  readonly abort: AbortController;
}

/**
 * 造一个审批转发层。
 *
 * 订阅在构造时就挂上：通道可能在中途才注册（P1 的凭证晚到），所以认领逻辑每次现查注册表。
 *
 * @param deps - 网关、通道注册表与日志。
 * @returns 转发层。
 */
export function createApprovalForwarder(deps: ApprovalForwarderDeps): ApprovalForwarder {
  /** runId → 去向。 */
  const trackedRuns = new Map<string, TrackedRun>();
  /** 卡片 id → 已发到哪儿。 */
  const forwarded = new Map<string, Forwarded>();

  /** 网关请求 → 通道卡片（卡片不复制 runId：那是内部身份，不该送到 IM 上）。 */
  const cardOf = (request: ApprovalRequest): ApprovalCard => ({
    id: request.id,
    riskLevel: request.riskLevel,
    riskLabel: request.riskLabel,
    tool: request.tool,
    argsSummary: request.argsSummary,
    reason: request.reason,
    expiresAt: request.expiresAt,
    verdict: 'pending',
  });

  /** 投递一张卡片并等通道裁决；裁决回写网关。 */
  const forward = async (request: ApprovalRequest): Promise<void> => {
    const run = request.runId === undefined ? undefined : trackedRuns.get(request.runId);
    if (run === undefined) return;
    const channel = deps.channels.get(run.channelId);
    if (channel === undefined || !channel.capabilities.approvals) return;
    const abort = new AbortController();
    forwarded.set(request.id, { channel, conversationId: run.conversationId, abort });
    try {
      const verdict = await channel.awaitApproval({
        card: cardOf(request),
        conversationId: run.conversationId,
        signal: abort.signal,
      });
      // 只在通道真的给了裁决时回写：`aborted` 说明网关已有结论（本机界面抢先答/超时/取消），
      // 这时再 respond 一次没有意义（网关本来就只认第一个）。
      if (verdict === 'approved' || verdict === 'denied') deps.approvals.respond(request.id, verdict);
    } catch (error) {
      deps.log?.warn(
        '[pet-xiaobai] 审批卡片投递失败 id=' +
          request.id +
          '：' +
          (error instanceof Error ? error.message : String(error)),
      );
    } finally {
      forwarded.delete(request.id);
    }
  };

  const unsubscribe = deps.approvals.subscribe({
    onRequest(request: ApprovalRequest): void {
      void forward(request);
    },
    onSettle(id: string, verdict): void {
      const item = forwarded.get(id);
      if (item === undefined) return;
      forwarded.delete(id);
      item.abort.abort();
      // 卡片改成终态：用户不该对着一张已经作废的卡继续点。
      item.channel.settleApproval?.(id, verdict);
    },
  });

  return {
    track(run: TrackedRun): () => void {
      trackedRuns.set(run.runId, run);
      return () => {
        trackedRuns.delete(run.runId);
      };
    },
    tracked(): TrackedRun[] {
      return [...trackedRuns.values()];
    },
    respond(cardId: string, verdict: 'approved' | 'denied'): boolean {
      const item = forwarded.get(cardId);
      if (item === undefined) return false;
      return item.channel.respondApproval?.(cardId, verdict) ?? false;
    },
    dispose(): void {
      unsubscribe();
      for (const item of forwarded.values()) item.abort.abort();
      forwarded.clear();
      trackedRuns.clear();
    },
  };
}
