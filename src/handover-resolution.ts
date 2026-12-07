import type { OrderParty } from "./handover-lifecycle";
import type { HandoverPresenceRecord } from "./handover-presence";
import type { HandoverWindowRecord } from "./handover-schedule";

export const HANDOVER_NO_SHOW_GRACE_MS = 15 * 60 * 1000;
export const MAX_HANDOVER_MEETINGS = 2;

export type HandoverConfirmationEvidenceItem = {
  meetingNumber: number;
  party: OrderParty;
  confirmedAtMs: number;
  buyerPresence: HandoverPresenceRecord | null;
  sellerPresence: HandoverPresenceRecord | null;
};

export type HandoverRepeatProposal = {
  windows: HandoverWindowRecord[];
  proposedAtMs: number;
  proposedBy: string;
  status: "pending" | "accepted" | "declined";
  acceptedAtMs: number | null;
  acceptedWindowId: string | null;
};

export type AdminDisputeCaseSummary = {
  caseId: string;
  orderId: string;
  listingId: string;
  listingTitle: string;
  priceIdr: number;
  buyerId: string;
  sellerId: string;
  buyerName: string;
  sellerName: string;
  caseType: "incomplete_handover";
  status: "open";
  escrowStatus: string;
  openedByRole: OrderParty;
  note: string;
  meetingNumber: number;
  evidenceCount: number;
  openedAtMs: number;
};

export type NoShowEvaluation =
  | {
      ok: true;
      reason: "buyer_no_show" | "seller_no_show";
      absentParty: OrderParty;
      strikeParty: OrderParty;
      strikeReason: string;
      forcePauseListing: boolean;
    }
  | {
      ok: false;
      message: string;
    };

export function isPastNoShowGracePeriod(
  windowStartMs: number,
  nowMs: number,
): boolean {
  return (
    Number.isFinite(windowStartMs) &&
    Number.isFinite(nowMs) &&
    nowMs > windowStartMs + HANDOVER_NO_SHOW_GRACE_MS
  );
}

export function evaluateNoShowReport(params: {
  status: string;
  escrowStatus: string;
  safetyHoldActive: boolean;
  actorRole: OrderParty;
  windowStartMs: number | null;
  buyerPresent: boolean;
  sellerPresent: boolean;
  nowMs: number;
}): NoShowEvaluation {
  const {
    status,
    escrowStatus,
    safetyHoldActive,
    actorRole,
    windowStartMs,
    buyerPresent,
    sellerPresent,
    nowMs,
  } = params;

  if (status === "completed" || escrowStatus === "released") {
    return { ok: false, message: "Completed orders cannot be reported as a no-show." };
  }
  if (status === "disputed" || status === "under_review") {
    return {
      ok: false,
      message: "Orders with an active dispute cannot be reported as a no-show while under review.",
    };
  }
  if (safetyHoldActive) {
    return {
      ok: false,
      message: "Orders under a Safety Hold cannot be reported as a no-show while safety review is active.",
    };
  }
  if (status !== "handover_scheduled" || escrowStatus !== "held") {
    return {
      ok: false,
      message: "No-show can only be reported for an active scheduled handover.",
    };
  }
  if (windowStartMs === null) {
    return {
      ok: false,
      message: "An agreed handover window is required before reporting a no-show.",
    };
  }
  if (!isPastNoShowGracePeriod(windowStartMs, nowMs)) {
    return {
      ok: false,
      message:
        "No-show can only be reported after the full 15-minute grace period from the agreed handover start.",
    };
  }

  const reporterPresent = actorRole === "buyer" ? buyerPresent : sellerPresent;
  const counterpartPresent = actorRole === "buyer" ? sellerPresent : buyerPresent;
  const absentParty: OrderParty = actorRole === "buyer" ? "seller" : "buyer";

  if (!reporterPresent) {
    return {
      ok: false,
      message:
        "Only a party who passed the 10 m presence check during the agreed window can report a counterpart no-show.",
    };
  }

  if (counterpartPresent) {
    return {
      ok: false,
      message:
        "Both parties checked in at the Handover Point. A missing handover declaration alone is insufficient for a no-show — use the incomplete meeting options instead.",
    };
  }

  if (absentParty === "buyer") {
    return {
      ok: true,
      reason: "buyer_no_show",
      absentParty: "buyer",
      strikeParty: "buyer",
      strikeReason: "Buyer no-show after the 15-minute handover grace period.",
      forcePauseListing: false,
    };
  }

  return {
    ok: true,
    reason: "seller_no_show",
    absentParty: "seller",
    strikeParty: "seller",
    strikeReason: "Seller no-show after the 15-minute handover grace period.",
    forcePauseListing: true,
  };
}

export function hasSingleUnmatchedDeclaration(
  buyerConfirmedAtMs: number | null | undefined,
  sellerConfirmedAtMs: number | null | undefined,
): boolean {
  const buyerConfirmed =
    typeof buyerConfirmedAtMs === "number" && Number.isFinite(buyerConfirmedAtMs);
  const sellerConfirmed =
    typeof sellerConfirmedAtMs === "number" && Number.isFinite(sellerConfirmedAtMs);
  return buyerConfirmed !== sellerConfirmed;
}

export function isMeetingClosedOrEnded(
  meetingClosedAtMs: number | null | undefined,
  windowEndMs: number | null | undefined,
  nowMs: number,
): boolean {
  if (typeof meetingClosedAtMs === "number" && Number.isFinite(meetingClosedAtMs)) {
    return true;
  }
  if (typeof windowEndMs === "number" && Number.isFinite(windowEndMs)) {
    return nowMs > windowEndMs;
  }
  return false;
}

export function canProposeRepeatMeeting(params: {
  status: string;
  escrowStatus: string;
  safetyHoldActive: boolean;
  meetingNumber: number;
  meetingClosedAtMs: number | null | undefined;
  windowEndMs: number | null | undefined;
  buyerConfirmedAtMs: number | null | undefined;
  sellerConfirmedAtMs: number | null | undefined;
  repeatProposalStatus: "pending" | "accepted" | "declined" | null | undefined;
  nowMs: number;
}): boolean {
  if (
    params.status !== "handover_scheduled" ||
    params.escrowStatus !== "held" ||
    params.safetyHoldActive
  ) {
    return false;
  }
  if (params.meetingNumber >= MAX_HANDOVER_MEETINGS) {
    return false;
  }
  if (params.repeatProposalStatus === "pending") {
    return false;
  }
  return (
    hasSingleUnmatchedDeclaration(
      params.buyerConfirmedAtMs,
      params.sellerConfirmedAtMs,
    ) && isMeetingClosedOrEnded(params.meetingClosedAtMs, params.windowEndMs, params.nowMs)
  );
}

export function canOpenIncompleteMeetingDispute(params: {
  status: string;
  escrowStatus: string;
  safetyHoldActive: boolean;
  evidenceCount: number;
  buyerConfirmedAtMs: number | null | undefined;
  sellerConfirmedAtMs: number | null | undefined;
}): boolean {
  if (
    params.status !== "handover_scheduled" ||
    params.escrowStatus !== "held" ||
    params.safetyHoldActive
  ) {
    return false;
  }
  return (
    params.evidenceCount > 0 ||
    hasSingleUnmatchedDeclaration(
      params.buyerConfirmedAtMs,
      params.sellerConfirmedAtMs,
    )
  );
}
