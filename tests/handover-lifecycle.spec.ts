import { expect, test } from "@playwright/test";
import {
  HANDOVER_AGREEMENT_DEADLINE_MS,
  HANDOVER_COMPLETION_ALLOWANCE_MS,
  HANDOVER_PROPOSAL_DEADLINE_MS,
} from "../src/handover-schedule";
import {
  computeCompletionClock,
  computeMergedPauseDurationMs,
  evaluateOrderCancellation,
  evaluateOrderExpiry,
  HANDOVER_LATE_CANCELLATION_CUTOFF_MS,
  isLateCancellation,
  type CompletionPauseInterval,
  type LifecycleOrderSnapshot,
} from "../src/handover-lifecycle";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const CHECKOUT_MS = Date.parse("2026-12-06T08:00:00+07:00");

function makeOrder(overrides: Partial<LifecycleOrderSnapshot> = {}): LifecycleOrderSnapshot {
  return {
    status: "awaiting_seller",
    escrowStatus: "held",
    checkoutMs: CHECKOUT_MS,
    hasProposal: false,
    pendingAdjustmentStatus: null,
    agreedStartMs: null,
    rescheduleStatus: null,
    safetyHoldActive: false,
    pauseIntervals: [],
    ...overrides,
  };
}

test("deadline constants and exact millisecond boundaries for 4h proposal, 24h agreement, and 7d completion", () => {
  expect(HANDOVER_PROPOSAL_DEADLINE_MS).toBe(4 * HOUR);
  expect(HANDOVER_AGREEMENT_DEADLINE_MS).toBe(24 * HOUR);
  expect(HANDOVER_COMPLETION_ALLOWANCE_MS).toBe(7 * DAY);
  expect(HANDOVER_LATE_CANCELLATION_CUTOFF_MS).toBe(4 * HOUR);

  // 4h proposal: exact deadline is NOT overdue; +1 ms IS overdue -> strikes seller.
  const awaiting = makeOrder({ status: "awaiting_seller" });
  expect(evaluateOrderExpiry(awaiting, CHECKOUT_MS + 4 * HOUR)).toBeNull();
  const proposalExpired = evaluateOrderExpiry(awaiting, CHECKOUT_MS + 4 * HOUR + 1);
  expect(proposalExpired).toMatchObject({
    reason: "scheduling_expiry_proposal",
    strikeParty: "seller",
  });

  // 24h agreement (buyer never responded): exact 24h NOT overdue; +1 ms -> strikes buyer.
  const waitingBuyer = makeOrder({
    status: "schedule_proposed",
    hasProposal: true,
    pendingAdjustmentStatus: null,
  });
  expect(evaluateOrderExpiry(waitingBuyer, CHECKOUT_MS + 24 * HOUR)).toBeNull();
  expect(evaluateOrderExpiry(waitingBuyer, CHECKOUT_MS + 24 * HOUR + 1)).toMatchObject({
    reason: "scheduling_expiry_agreement",
    strikeParty: "buyer",
  });

  // 24h agreement (buyer requested adjustment, seller never reviewed): +1 ms -> strikes seller.
  const waitingSellerAdj = makeOrder({
    status: "schedule_proposed",
    hasProposal: true,
    pendingAdjustmentStatus: "pending",
  });
  expect(evaluateOrderExpiry(waitingSellerAdj, CHECKOUT_MS + 24 * HOUR)).toBeNull();
  expect(evaluateOrderExpiry(waitingSellerAdj, CHECKOUT_MS + 24 * HOUR + 1)).toMatchObject({
    reason: "scheduling_expiry_agreement",
    strikeParty: "seller",
  });

  // 24h agreement (both responded in time: seller proposed, buyer requested adjustment, seller declined):
  // incompatible availability -> NO strike for either party.
  const incompatible = makeOrder({
    status: "schedule_proposed",
    hasProposal: true,
    pendingAdjustmentStatus: "declined",
  });
  expect(evaluateOrderExpiry(incompatible, CHECKOUT_MS + 24 * HOUR)).toBeNull();
  expect(evaluateOrderExpiry(incompatible, CHECKOUT_MS + 24 * HOUR + 1)).toMatchObject({
    reason: "scheduling_expiry_agreement",
    strikeParty: null,
  });

  // 7d completion: exact 7d NOT overdue; +1 ms IS overdue.
  const scheduled = makeOrder({
    status: "handover_scheduled",
    hasProposal: true,
    agreedStartMs: CHECKOUT_MS + 2 * DAY,
  });
  expect(evaluateOrderExpiry(scheduled, CHECKOUT_MS + 7 * DAY)).toBeNull();
  expect(evaluateOrderExpiry(scheduled, CHECKOUT_MS + 7 * DAY + 1)).toMatchObject({
    reason: "scheduling_expiry_completion",
    strikeParty: null,
  });

  // 7d completion when seller left a reschedule request pending -> strikes seller.
  const scheduledPendingReschedule = makeOrder({
    status: "handover_scheduled",
    hasProposal: true,
    agreedStartMs: CHECKOUT_MS + 2 * DAY,
    rescheduleStatus: "pending",
  });
  expect(evaluateOrderExpiry(scheduledPendingReschedule, CHECKOUT_MS + 7 * DAY + 1)).toMatchObject({
    reason: "scheduling_expiry_completion",
    strikeParty: "seller",
  });
});

test("only the completion clock pauses for Active Dispute or Safety Hold, overlapping pauses count once, and resume preserves remaining time", () => {
  const intervals: CompletionPauseInterval[] = [
    // Active Dispute: +10h to +20h (10h)
    { kind: "active_dispute", startedAtMs: CHECKOUT_MS + 10 * HOUR, endedAtMs: CHECKOUT_MS + 20 * HOUR },
    // Safety Hold overlapping dispute: +14h to +24h (10h, overlaps 6h -> merged 14h total!)
    { kind: "safety_hold", startedAtMs: CHECKOUT_MS + 14 * HOUR, endedAtMs: CHECKOUT_MS + 24 * HOUR },
    // Separate later Safety Hold: +48h to +52h (4h)
    { kind: "safety_hold", startedAtMs: CHECKOUT_MS + 48 * HOUR, endedAtMs: CHECKOUT_MS + 52 * HOUR },
  ];

  // Merged pause = (24 - 10) + (52 - 48) = 14h + 4h = 18h (NOT 24h!).
  expect(computeMergedPauseDurationMs(intervals, CHECKOUT_MS, CHECKOUT_MS + 6 * DAY)).toBe(18 * HOUR);

  const resumedOrder = makeOrder({
    status: "handover_scheduled",
    hasProposal: true,
    agreedStartMs: CHECKOUT_MS + 3 * DAY,
    pauseIntervals: intervals,
  });

  const clock = computeCompletionClock(resumedOrder, CHECKOUT_MS + 7 * DAY);
  expect(clock.paused).toBe(false);
  expect(clock.pausedDurationMs).toBe(18 * HOUR);
  expect(clock.effectiveDeadlineMs).toBe(CHECKOUT_MS + 7 * DAY + 18 * HOUR);

  // At original 7d + 1ms it is NOT expired because 18h remain from the pause!
  expect(evaluateOrderExpiry(resumedOrder, CHECKOUT_MS + 7 * DAY + 1)).toBeNull();
  // Exact adjusted deadline (7d + 18h) is NOT expired; +1 ms IS expired!
  expect(evaluateOrderExpiry(resumedOrder, CHECKOUT_MS + 7 * DAY + 18 * HOUR)).toBeNull();
  expect(evaluateOrderExpiry(resumedOrder, CHECKOUT_MS + 7 * DAY + 18 * HOUR + 1)).toMatchObject({
    reason: "scheduling_expiry_completion",
  });

  // While a pause is still open (Active Dispute or active Safety Hold), completion never expires.
  const openPauseOrder = makeOrder({
    status: "handover_scheduled",
    hasProposal: true,
    agreedStartMs: CHECKOUT_MS + 2 * DAY,
    safetyHoldActive: true,
    pauseIntervals: [{ kind: "safety_hold", startedAtMs: CHECKOUT_MS + 2 * DAY, endedAtMs: null }],
  });
  expect(computeCompletionClock(openPauseOrder, CHECKOUT_MS + 20 * DAY).paused).toBe(true);
  expect(evaluateOrderExpiry(openPauseOrder, CHECKOUT_MS + 20 * DAY)).toBeNull();

  // Proposal (4h) and agreement (24h) clocks do NOT pause even if a pause interval exists.
  const awaitingWithPause = makeOrder({
    status: "awaiting_seller",
    pauseIntervals: [{ kind: "safety_hold", startedAtMs: CHECKOUT_MS + 1 * HOUR, endedAtMs: CHECKOUT_MS + 3 * HOUR }],
  });
  expect(evaluateOrderExpiry(awaitingWithPause, CHECKOUT_MS + 4 * HOUR + 1)).toMatchObject({
    reason: "scheduling_expiry_proposal",
    strikeParty: "seller",
  });

  const proposedWithPause = makeOrder({
    status: "schedule_proposed",
    hasProposal: true,
    pauseIntervals: [{ kind: "safety_hold", startedAtMs: CHECKOUT_MS + 5 * HOUR, endedAtMs: CHECKOUT_MS + 10 * HOUR }],
  });
  expect(evaluateOrderExpiry(proposedWithPause, CHECKOUT_MS + 24 * HOUR + 1)).toMatchObject({
    reason: "scheduling_expiry_agreement",
    strikeParty: "buyer",
  });
});

test("cancellation at or within 4 hours of agreed start strikes canceling party; earlier cancels refund without strike; held/disputed/completed are protected", () => {
  const agreedStartMs = CHECKOUT_MS + 48 * HOUR;

  expect(isLateCancellation(agreedStartMs, agreedStartMs - 4 * HOUR - 1)).toBe(false);
  expect(isLateCancellation(agreedStartMs, agreedStartMs - 4 * HOUR)).toBe(true);
  expect(isLateCancellation(agreedStartMs, agreedStartMs - 1 * HOUR)).toBe(true);

  const scheduled = makeOrder({
    status: "handover_scheduled",
    hasProposal: true,
    agreedStartMs,
  });

  // Earlier cancellation (> 4h before agreed start): full refund, NO strike.
  expect(evaluateOrderCancellation(scheduled, "buyer", agreedStartMs - 4 * HOUR - 1)).toEqual({
    ok: true,
    reason: "buyer_cancellation",
    isLate: false,
    strikeParty: null,
    strikeReason: null,
  });
  expect(evaluateOrderCancellation(scheduled, "seller", agreedStartMs - 4 * HOUR - 1)).toEqual({
    ok: true,
    reason: "seller_cancellation",
    isLate: false,
    strikeParty: null,
    strikeReason: null,
  });

  // Exact 4h before agreed start: LATE cancellation -> strikes ONLY the canceling party.
  expect(evaluateOrderCancellation(scheduled, "buyer", agreedStartMs - 4 * HOUR)).toMatchObject({
    ok: true,
    reason: "buyer_cancellation",
    isLate: true,
    strikeParty: "buyer",
  });
  expect(evaluateOrderCancellation(scheduled, "seller", agreedStartMs - 4 * HOUR)).toMatchObject({
    ok: true,
    reason: "seller_cancellation",
    isLate: true,
    strikeParty: "seller",
  });

  // Before agreed schedule (awaiting_seller or schedule_proposed): no strike.
  expect(evaluateOrderCancellation(makeOrder({ status: "awaiting_seller" }), "buyer", CHECKOUT_MS + HOUR)).toMatchObject({
    ok: true,
    reason: "buyer_cancellation",
    isLate: false,
    strikeParty: null,
  });
  expect(evaluateOrderCancellation(makeOrder({ status: "schedule_proposed", hasProposal: true }), "seller", CHECKOUT_MS + 5 * HOUR)).toMatchObject({
    ok: true,
    reason: "seller_cancellation",
    isLate: false,
    strikeParty: null,
  });

  // Protected states: completed, disputed, under_review, safetyHoldActive, refunded.
  for (const blocked of [
    makeOrder({ status: "completed", escrowStatus: "released" }),
    makeOrder({ status: "disputed", escrowStatus: "held" }),
    makeOrder({ status: "under_review", escrowStatus: "held" }),
    makeOrder({ status: "handover_scheduled", safetyHoldActive: true }),
    makeOrder({ status: "refunded", escrowStatus: "refunded" }),
  ]) {
    expect(evaluateOrderCancellation(blocked, "buyer", CHECKOUT_MS + HOUR).ok).toBe(false);
    expect(evaluateOrderExpiry(blocked, CHECKOUT_MS + 30 * DAY)).toBeNull();
  }
});
