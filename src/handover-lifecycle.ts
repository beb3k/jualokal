import {
  HANDOVER_AGREEMENT_DEADLINE_MS,
  HANDOVER_COMPLETION_ALLOWANCE_MS,
  HANDOVER_PROPOSAL_DEADLINE_MS,
} from "./handover-schedule";

export const HANDOVER_LATE_CANCELLATION_CUTOFF_MS = 4 * 60 * 60 * 1000;

export type OrderParty = "buyer" | "seller";

export type CompletionPauseKind = "active_dispute" | "safety_hold";

export type CompletionPauseInterval = {
  kind: CompletionPauseKind;
  startedAtMs: number;
  endedAtMs: number | null;
};

export type OrderTerminationReason =
  | "buyer_cancellation"
  | "seller_cancellation"
  | "scheduling_expiry_proposal"
  | "scheduling_expiry_agreement"
  | "scheduling_expiry_completion"
  | "buyer_contact_block"
  | "buyer_no_show"
  | "seller_no_show";

export type LifecycleOrderSnapshot = {
  status: string;
  escrowStatus: string;
  checkoutMs: number;
  hasProposal: boolean;
  pendingAdjustmentStatus: "pending" | "accepted" | "declined" | null;
  agreedStartMs: number | null;
  rescheduleStatus: "pending" | "accepted" | "declined" | null;
  safetyHoldActive: boolean;
  pauseIntervals: CompletionPauseInterval[];
};

export type CompletionClockState = {
  baseDeadlineMs: number;
  pausedDurationMs: number;
  effectiveDeadlineMs: number;
  paused: boolean;
  remainingMs: number;
};

export type OrderExpiryOutcome = {
  reason:
    | "scheduling_expiry_proposal"
    | "scheduling_expiry_agreement"
    | "scheduling_expiry_completion";
  strikeParty: OrderParty | null;
  strikeReason: string | null;
  deadlineMs: number;
};

export type OrderCancellationEvaluation =
  | {
      ok: true;
      reason: "buyer_cancellation" | "seller_cancellation";
      isLate: boolean;
      strikeParty: OrderParty | null;
      strikeReason: string | null;
    }
  | {
      ok: false;
      message: string;
    };

export function isLateCancellation(agreedStartMs: number, nowMs: number): boolean {
  return nowMs >= agreedStartMs - HANDOVER_LATE_CANCELLATION_CUTOFF_MS;
}

export function computeMergedPauseDurationMs(
  intervals: readonly CompletionPauseInterval[],
  windowStartMs: number,
  nowMs: number,
): number {
  const clamped: Array<{ start: number; end: number }> = [];

  for (const interval of intervals) {
    const start = Math.max(windowStartMs, interval.startedAtMs);
    const rawEnd = interval.endedAtMs === null ? nowMs : interval.endedAtMs;
    const end = Math.min(nowMs, rawEnd);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      continue;
    }
    clamped.push({ start, end });
  }

  if (clamped.length === 0) {
    return 0;
  }

  clamped.sort((a, b) => (a.start !== b.start ? a.start - b.start : a.end - b.end));

  let totalMs = 0;
  let currentStart = clamped[0].start;
  let currentEnd = clamped[0].end;

  for (let index = 1; index < clamped.length; index += 1) {
    const next = clamped[index];
    if (next.start <= currentEnd) {
      currentEnd = Math.max(currentEnd, next.end);
    } else {
      totalMs += currentEnd - currentStart;
      currentStart = next.start;
      currentEnd = next.end;
    }
  }

  totalMs += currentEnd - currentStart;
  return totalMs;
}

export function computeCompletionClock(
  order: Pick<
    LifecycleOrderSnapshot,
    "checkoutMs" | "status" | "safetyHoldActive" | "pauseIntervals"
  >,
  nowMs: number,
): CompletionClockState {
  const baseDeadlineMs = order.checkoutMs + HANDOVER_COMPLETION_ALLOWANCE_MS;
  const hasOpenInterval = order.pauseIntervals.some(
    (interval) => interval.endedAtMs === null && interval.startedAtMs <= nowMs,
  );
  const paused =
    order.safetyHoldActive ||
    order.status === "disputed" ||
    order.status === "under_review" ||
    hasOpenInterval;
  const pausedDurationMs = computeMergedPauseDurationMs(
    order.pauseIntervals,
    order.checkoutMs,
    nowMs,
  );
  const effectiveDeadlineMs = baseDeadlineMs + pausedDurationMs;
  const remainingMs = Math.max(0, effectiveDeadlineMs - nowMs);

  return {
    baseDeadlineMs,
    pausedDurationMs,
    effectiveDeadlineMs,
    paused,
    remainingMs,
  };
}

export function evaluateOrderExpiry(
  order: LifecycleOrderSnapshot,
  nowMs: number,
): OrderExpiryOutcome | null {
  if (order.escrowStatus !== "held" || order.safetyHoldActive) {
    return null;
  }

  if (
    order.status === "completed" ||
    order.status === "cancelled" ||
    order.status === "refunded" ||
    order.status === "disputed" ||
    order.status === "under_review"
  ) {
    return null;
  }

  if (order.status === "awaiting_seller") {
    const deadlineMs = order.checkoutMs + HANDOVER_PROPOSAL_DEADLINE_MS;
    if (nowMs > deadlineMs) {
      return {
        reason: "scheduling_expiry_proposal",
        strikeParty: "seller",
        strikeReason: "Missed the 4-hour handover proposal deadline.",
        deadlineMs,
      };
    }
    return null;
  }

  if (order.status === "schedule_proposed") {
    const deadlineMs = order.checkoutMs + HANDOVER_AGREEMENT_DEADLINE_MS;
    if (nowMs > deadlineMs) {
      if (order.pendingAdjustmentStatus === "pending") {
        return {
          reason: "scheduling_expiry_agreement",
          strikeParty: "seller",
          strikeReason:
            "Missed the 24-hour scheduling agreement deadline by leaving the buyer's adjustment request unreviewed.",
          deadlineMs,
        };
      }
      if (order.pendingAdjustmentStatus === "declined") {
        return {
          reason: "scheduling_expiry_agreement",
          strikeParty: null,
          strikeReason: null,
          deadlineMs,
        };
      }
      return {
        reason: "scheduling_expiry_agreement",
        strikeParty: "buyer",
        strikeReason:
          "Missed the 24-hour scheduling agreement deadline without accepting or responding to the seller's proposal.",
        deadlineMs,
      };
    }
    return null;
  }

  if (order.status === "handover_scheduled") {
    const clock = computeCompletionClock(order, nowMs);
    if (clock.paused) {
      return null;
    }
    if (nowMs > clock.effectiveDeadlineMs) {
      if (order.rescheduleStatus === "pending") {
        return {
          reason: "scheduling_expiry_completion",
          strikeParty: "seller",
          strikeReason:
            "Missed the 7-day handover completion deadline with an unreviewed reschedule request.",
          deadlineMs: clock.effectiveDeadlineMs,
        };
      }
      return {
        reason: "scheduling_expiry_completion",
        strikeParty: null,
        strikeReason: null,
        deadlineMs: clock.effectiveDeadlineMs,
      };
    }
    return null;
  }

  return null;
}

export function evaluateOrderCancellation(
  order: LifecycleOrderSnapshot,
  actorRole: OrderParty,
  nowMs: number,
): OrderCancellationEvaluation {
  if (order.status === "completed" || order.escrowStatus === "released") {
    return {
      ok: false,
      message: "Completed orders cannot be cancelled.",
    };
  }

  if (order.status === "disputed" || order.status === "under_review") {
    return {
      ok: false,
      message: "Orders with an active dispute cannot be cancelled while under review.",
    };
  }

  if (order.safetyHoldActive) {
    return {
      ok: false,
      message: "Orders under a Safety Hold cannot be cancelled while safety review is active.",
    };
  }

  if (
    order.status === "cancelled" ||
    order.status === "refunded" ||
    order.escrowStatus !== "held"
  ) {
    return {
      ok: false,
      message: "This order has already been settled.",
    };
  }

  if (
    order.status !== "awaiting_seller" &&
    order.status !== "schedule_proposed" &&
    order.status !== "handover_scheduled"
  ) {
    return {
      ok: false,
      message: "This order cannot be cancelled in its current status.",
    };
  }

  const reason = actorRole === "buyer" ? "buyer_cancellation" : "seller_cancellation";
  const isLate =
    order.status === "handover_scheduled" &&
    order.agreedStartMs !== null &&
    isLateCancellation(order.agreedStartMs, nowMs);

  return {
    ok: true,
    reason,
    isLate,
    strikeParty: isLate ? actorRole : null,
    strikeReason: isLate
      ? "Cancelled the scheduled handover at or within 4 hours of the agreed start time."
      : null,
  };
}
