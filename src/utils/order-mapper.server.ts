import { wibDate } from "@/chat";
import { isPhotoId, MAX_PHOTOS, photoUrl } from "@/photo-domain";
import {
  isValidPaymentMethod,
  normalizeOrderStatus,
  type EscrowStatus,
  type MarketplaceOrderItem,
  type OrderStatus,
} from "@/buyer-domain";
import {
  computeCompletionClock,
  type CompletionPauseInterval,
  type OrderTerminationReason,
} from "@/handover-lifecycle";
import type {
  HandoverPresenceRecord,
  PresenceResultCode,
  PresenceSource,
} from "@/handover-presence";
import type {
  HandoverConfirmationEvidenceItem,
  HandoverRepeatProposal,
} from "@/handover-resolution";
import {
  getOrderHandoverDeadlines,
  type HandoverAdjustmentRequest,
  type HandoverAgreedSchedule,
  type HandoverPointKind,
  type HandoverRescheduleRequest,
  type HandoverScheduleProposal,
  type HandoverWindowRecord,
} from "@/handover-schedule";
import {
  isValidListingPhotoDataUrl,
  isValidMapPoint,
  listingPhotos,
} from "@/seller-domain";
import {
  isPresenceDemoHelperAllowedOnServer,
  resolveMemberTier,
  type MarketplaceOrderDocument,
  type MemberProfile,
} from "./firebase.server";

function formatPublicIdentity(profile: MemberProfile | undefined): string {
  if (!profile || !profile.public_first_name) return "Member";
  return [profile.public_first_name, profile.public_last_initial]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(" ");
}

function parseStoredWindow(raw: unknown): HandoverWindowRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const data = raw as Record<string, unknown>;
  if (
    typeof data.id !== "string" ||
    typeof data.date !== "string" ||
    typeof data.start_time !== "string" ||
    typeof data.end_time !== "string" ||
    typeof data.start_ms !== "number" ||
    !Number.isFinite(data.start_ms) ||
    typeof data.end_ms !== "number" ||
    !Number.isFinite(data.end_ms)
  ) {
    return null;
  }
  return {
    id: data.id,
    date: data.date,
    startTime: data.start_time,
    endTime: data.end_time,
    startMs: data.start_ms,
    endMs: data.end_ms,
  };
}

export function serializeWindowForDoc(window: HandoverWindowRecord) {
  return {
    id: window.id,
    date: window.date,
    start_time: window.startTime,
    end_time: window.endTime,
    start_ms: window.startMs,
    end_ms: window.endMs,
  };
}

export function parseStoredScheduleProposal(raw: unknown): HandoverScheduleProposal | null {
  if (typeof raw !== "object" || raw === null) return null;
  const data = raw as Record<string, unknown>;
  if (!Array.isArray(data.windows)) return null;
  const windows = data.windows
    .map(parseStoredWindow)
    .filter((item): item is HandoverWindowRecord => item !== null);
  if (windows.length === 0) return null;
  const pointKind: HandoverPointKind =
    data.point_kind === "front_gate" ? "front_gate" : "public";
  return {
    pointKind,
    publicAndWellLit: Boolean(data.public_and_well_lit),
    frontGateOptIn: Boolean(data.front_gate_opt_in),
    windows,
    proposedAtMs:
      typeof data.proposed_at_ms === "number" && Number.isFinite(data.proposed_at_ms)
        ? data.proposed_at_ms
        : 0,
    proposedBy: typeof data.proposed_by === "string" ? data.proposed_by : "",
  };
}

export function parseStoredPendingAdjustment(raw: unknown): HandoverAdjustmentRequest | null {
  if (typeof raw !== "object" || raw === null) return null;
  const data = raw as Record<string, unknown>;
  const window = parseStoredWindow(data.window);
  if (!window) return null;
  const status =
    data.status === "approved" || data.status === "declined" ? data.status : "pending";
  return {
    window,
    requestedAtMs:
      typeof data.requested_at_ms === "number" && Number.isFinite(data.requested_at_ms)
        ? data.requested_at_ms
        : 0,
    requestedBy: typeof data.requested_by === "string" ? data.requested_by : "",
    status,
    reviewedAtMs:
      typeof data.reviewed_at_ms === "number" && Number.isFinite(data.reviewed_at_ms)
        ? data.reviewed_at_ms
        : null,
    reviewedBy: typeof data.reviewed_by === "string" ? data.reviewed_by : null,
  };
}

export function parseStoredAgreedSchedule(raw: unknown): HandoverAgreedSchedule | null {
  if (typeof raw !== "object" || raw === null) return null;
  const data = raw as Record<string, unknown>;
  const window = parseStoredWindow(data.window);
  if (!window) return null;
  const agreedBy =
    data.agreed_by === "buyer_accepted_repeat"
      ? "buyer_accepted_repeat"
      : data.agreed_by === "seller_approved_reschedule"
        ? "seller_approved_reschedule"
        : data.agreed_by === "seller_approved_adjustment"
          ? "seller_approved_adjustment"
          : "buyer";
  return {
    window,
    agreedAtMs:
      typeof data.agreed_at_ms === "number" && Number.isFinite(data.agreed_at_ms)
        ? data.agreed_at_ms
        : 0,
    agreedBy,
    buyerAgreedAtMs:
      typeof data.buyer_agreed_at_ms === "number" && Number.isFinite(data.buyer_agreed_at_ms)
        ? data.buyer_agreed_at_ms
        : 0,
    sellerApprovedAtMs:
      typeof data.seller_approved_at_ms === "number" &&
      Number.isFinite(data.seller_approved_at_ms)
        ? data.seller_approved_at_ms
        : null,
  };
}

export function parseStoredRescheduleRequest(raw: unknown): HandoverRescheduleRequest | null {
  if (typeof raw !== "object" || raw === null) return null;
  const data = raw as Record<string, unknown>;
  const window = parseStoredWindow(data.window);
  const previousWindow = parseStoredWindow(data.previous_window);
  if (!window || !previousWindow) return null;
  const status =
    data.status === "approved" || data.status === "declined" ? data.status : "pending";
  return {
    window,
    previousWindow,
    requestedAtMs:
      typeof data.requested_at_ms === "number" && Number.isFinite(data.requested_at_ms)
        ? data.requested_at_ms
        : 0,
    requestedBy: typeof data.requested_by === "string" ? data.requested_by : "",
    status,
    reviewedAtMs:
      typeof data.reviewed_at_ms === "number" && Number.isFinite(data.reviewed_at_ms)
        ? data.reviewed_at_ms
        : null,
    reviewedBy: typeof data.reviewed_by === "string" ? data.reviewed_by : null,
  };
}

export function parseStoredPresence(raw: unknown): HandoverPresenceRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const data = raw as Record<string, unknown>;
  const validResults: readonly PresenceResultCode[] = [
    "eligible",
    "outside_radius",
    "poor_accuracy",
    "permission_denied",
    "unavailable",
    "outside_window",
  ];
  const result = validResults.includes(data.result as PresenceResultCode)
    ? (data.result as PresenceResultCode)
    : data.eligible === true
      ? "eligible"
      : "unavailable";
  if (typeof data.timestamp_ms !== "number" || !Number.isFinite(data.timestamp_ms)) {
    return null;
  }
  const accuracyM =
    typeof data.accuracy_m === "number" && Number.isFinite(data.accuracy_m)
      ? data.accuracy_m
      : null;
  const source: PresenceSource =
    data.source === "demo_helper" ? "demo_helper" : "device";
  return {
    eligible: Boolean(data.eligible),
    result,
    timestampMs: data.timestamp_ms,
    accuracyM,
    source,
  };
}

export function serializePresenceForDoc(record: HandoverPresenceRecord) {
  return {
    eligible: record.eligible,
    result: record.result,
    timestamp_ms: record.timestampMs,
    accuracy_m: record.accuracyM,
    source: record.source,
  };
}

export function parseStoredConfirmationEvidence(
  raw: unknown,
): HandoverConfirmationEvidenceItem[] {
  if (!Array.isArray(raw)) return [];
  const items: HandoverConfirmationEvidenceItem[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const data = entry as Record<string, unknown>;
    const party =
      data.party === "buyer" || data.party === "seller" ? data.party : null;
    if (
      !party ||
      typeof data.confirmed_at_ms !== "number" ||
      !Number.isFinite(data.confirmed_at_ms)
    ) {
      continue;
    }
    const meetingNumber =
      typeof data.meeting_number === "number" &&
      Number.isFinite(data.meeting_number) &&
      data.meeting_number >= 1
        ? Math.floor(data.meeting_number)
        : 1;
    items.push({
      meetingNumber,
      party,
      confirmedAtMs: data.confirmed_at_ms,
      buyerPresence: parseStoredPresence(data.buyer_presence),
      sellerPresence: parseStoredPresence(data.seller_presence),
    });
  }
  return items;
}

export function parseStoredRepeatProposal(
  raw: unknown,
): HandoverRepeatProposal | null {
  if (typeof raw !== "object" || raw === null) return null;
  const data = raw as Record<string, unknown>;
  if (!Array.isArray(data.windows)) return null;
  const windows = data.windows
    .map(parseStoredWindow)
    .filter((item): item is HandoverWindowRecord => item !== null);
  if (windows.length === 0) return null;
  const status =
    data.status === "accepted" || data.status === "declined"
      ? data.status
      : "pending";
  return {
    windows,
    proposedAtMs:
      typeof data.proposed_at_ms === "number" &&
      Number.isFinite(data.proposed_at_ms)
        ? data.proposed_at_ms
        : 0,
    proposedBy: typeof data.proposed_by === "string" ? data.proposed_by : "",
    status,
    acceptedAtMs:
      typeof data.accepted_at_ms === "number" &&
      Number.isFinite(data.accepted_at_ms)
        ? data.accepted_at_ms
        : null,
    acceptedWindowId:
      typeof data.accepted_window_id === "string"
        ? data.accepted_window_id
        : null,
  };
}

export function parseStoredPauseIntervals(raw: unknown): CompletionPauseInterval[] {
  if (!Array.isArray(raw)) return [];
  const parsed: CompletionPauseInterval[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const data = item as Record<string, unknown>;
    const kind =
      data.kind === "active_dispute" || data.kind === "safety_hold"
        ? data.kind
        : null;
    if (
      !kind ||
      typeof data.started_at_ms !== "number" ||
      !Number.isFinite(data.started_at_ms)
    ) {
      continue;
    }
    const endedAtMs =
      data.ended_at_ms === null || data.ended_at_ms === undefined
        ? null
        : typeof data.ended_at_ms === "number" && Number.isFinite(data.ended_at_ms)
          ? data.ended_at_ms
          : null;
    parsed.push({
      kind,
      startedAtMs: data.started_at_ms,
      endedAtMs,
    });
  }
  return parsed;
}

export function collectOrderDisputePhotos(order: Partial<MarketplaceOrderDocument>): {
  disputePhotoIds: string[];
  disputePhotoUrls: string[];
} {
  const disputePhotoIds = Array.isArray(order.dispute_photo_ids)
    ? order.dispute_photo_ids.filter((id): id is string => isPhotoId(id))
    : [];
  const rawUrls = Array.isArray(order.dispute_photo_urls)
    ? order.dispute_photo_urls.filter(
        (url): url is string =>
          typeof url === "string" &&
          (url.startsWith("/api/photos?id=") || isValidListingPhotoDataUrl(url)),
      )
    : [];
  const legacyUrl = isValidListingPhotoDataUrl(order.dispute_photo_url)
    ? [order.dispute_photo_url]
    : [];
  const disputePhotoUrls = Array.from(
    new Set([...disputePhotoIds.map(photoUrl), ...rawUrls, ...legacyUrl]),
  ).slice(0, MAX_PHOTOS);
  return { disputePhotoIds, disputePhotoUrls };
}

export function mapOrderDocumentToItem(
  orderId: string,
  order: Partial<MarketplaceOrderDocument>,
  role: "buyer" | "seller",
  counterparty: MemberProfile | undefined,
  overrides: Partial<MarketplaceOrderItem> = {},
): MarketplaceOrderItem {
  const snapshot = order.listing_snapshot!;
  const nowMs = Date.now();
  const createdAtMs = order.created_at?.toMillis?.() ?? nowMs;
  const paymentVerifiedAtMs = order.payment_verified_at?.toMillis?.() ?? null;
  const checkoutMs = paymentVerifiedAtMs ?? createdAtMs;
  const deadlines = getOrderHandoverDeadlines(checkoutMs);
  const { disputePhotoIds, disputePhotoUrls } = collectOrderDisputePhotos(order);
  const status: OrderStatus = overrides.status ?? normalizeOrderStatus(order.status);

  const scheduleProposal =
    overrides.scheduleProposal !== undefined
      ? overrides.scheduleProposal
      : parseStoredScheduleProposal(order.schedule_proposal);
  const pendingAdjustment =
    overrides.pendingAdjustment !== undefined
      ? overrides.pendingAdjustment
      : parseStoredPendingAdjustment(order.pending_adjustment);
  const agreedSchedule =
    overrides.agreedSchedule !== undefined
      ? overrides.agreedSchedule
      : parseStoredAgreedSchedule(order.agreed_schedule);
  const rescheduleRequest =
    overrides.rescheduleRequest !== undefined
      ? overrides.rescheduleRequest
      : parseStoredRescheduleRequest(order.reschedule_request);

  const rawPoint = isValidMapPoint(order.handover_point) ? order.handover_point : null;
  const rawAddress =
    typeof order.handover_address === "string" ? order.handover_address : null;
  const rawLandmark =
    typeof order.handover_landmark === "string" ? order.handover_landmark : null;
  const rawPointKind: HandoverPointKind | null =
    order.handover_point_kind === "front_gate"
      ? "front_gate"
      : order.handover_point_kind === "public"
        ? "public"
        : rawPoint
          ? "public"
          : null;

  const hidePointBeforeProposal = role === "buyer" && status === "awaiting_seller";

  const handoverTime =
    overrides.handoverTime !== undefined
      ? overrides.handoverTime
      : agreedSchedule?.window.startTime ??
        (typeof order.handover_time === "string" ? order.handover_time : null);
  const handoverEndTime =
    overrides.handoverEndTime !== undefined
      ? overrides.handoverEndTime
      : agreedSchedule?.window.endTime ?? null;
  const handoverStartMs =
    overrides.handoverStartMs !== undefined
      ? overrides.handoverStartMs
      : agreedSchedule?.window.startMs ??
        (typeof order.handover_start_ms === "number" ? order.handover_start_ms : null);
  const handoverEndMs =
    overrides.handoverEndMs !== undefined
      ? overrides.handoverEndMs
      : agreedSchedule?.window.endMs ??
        (typeof order.handover_end_ms === "number" ? order.handover_end_ms : null);
  const handoverDate =
    overrides.handoverDate !== undefined
      ? overrides.handoverDate
      : agreedSchedule?.window.date ??
        (handoverStartMs ? wibDate(handoverStartMs) : null);

  // Legacy seller-entered appointments remain readable without fabricating buyer agreement.
  const legacySellerEnteredSchedule =
    status === "handover_scheduled" &&
    agreedSchedule === null &&
    scheduleProposal === null &&
    Boolean(handoverTime || handoverStartMs);

  const safetyHoldActive =
    overrides.safetyHoldActive !== undefined
      ? overrides.safetyHoldActive
      : Boolean(order.safety_hold_active || order.safety_hold);
  const pauseIntervals = parseStoredPauseIntervals(order.completion_pause_intervals);
  const completionClock = computeCompletionClock(
    {
      checkoutMs,
      status,
      safetyHoldActive,
      pauseIntervals,
    },
    nowMs,
  );

  const cancellationReason: OrderTerminationReason | null =
    overrides.cancellationReason !== undefined
      ? overrides.cancellationReason
      : typeof order.cancellation_reason === "string"
        ? (order.cancellation_reason as OrderTerminationReason)
        : null;

  const isStruckViewer =
    order.strike_party === role ||
    (!order.strike_party &&
      role === "buyer" &&
      order.cancellation_reason === "buyer_contact_block");

  return {
    id: orderId,
    listingId: order.listing_id ?? "",
    buyerId: order.buyer_id ?? "",
    sellerId: order.seller_id ?? "",
    role,
    counterpartyName: formatPublicIdentity(counterparty),
    ...(role === "seller" ? { buyerMemberTier: resolveMemberTier(counterparty) } : {}),
    listingSnapshot: {
      title: snapshot.title,
      photoDataUrl: listingPhotos(snapshot)[0] ?? null,
      priceIdr: snapshot.price_idr,
      category: snapshot.category,
      condition: snapshot.condition,
    },
    paymentMethod: isValidPaymentMethod(order.payment_method) ? order.payment_method : "qris",
    paymentId: typeof order.payment_id === "string" ? order.payment_id : null,
    midtransOrderId: typeof order.midtrans_order_id === "string" ? order.midtrans_order_id : null,
    paymentVerifiedAtMs,
    settlementHistory: Array.isArray(order.settlement_history) ? order.settlement_history : [],
    safetyHold: safetyHoldActive,
    safetyReportId: typeof order.safety_report_id === "string" ? order.safety_report_id : null,
    escrowStatus: (order.escrow_status ?? "held") as EscrowStatus,
    status,
    handoverPoint: hidePointBeforeProposal ? null : rawPoint,
    handoverPointKind: hidePointBeforeProposal ? null : rawPointKind,
    handoverPointPublicWellLit: hidePointBeforeProposal
      ? false
      : Boolean(order.handover_point_public_well_lit),
    frontGateOptIn: hidePointBeforeProposal ? false : Boolean(order.front_gate_opt_in),
    handoverAddress: hidePointBeforeProposal ? null : rawAddress,
    handoverLandmark: hidePointBeforeProposal ? null : rawLandmark,
    handoverDate,
    handoverTime,
    handoverEndTime,
    handoverStartMs,
    handoverEndMs,
    scheduleProposal: hidePointBeforeProposal ? null : scheduleProposal,
    pendingAdjustment: hidePointBeforeProposal ? null : pendingAdjustment,
    agreedSchedule: hidePointBeforeProposal ? null : agreedSchedule,
    rescheduleRequest: hidePointBeforeProposal ? null : rescheduleRequest,
    legacySellerEnteredSchedule,
    proposalDeadlineMs: deadlines.proposalDeadlineMs,
    agreementDeadlineMs: deadlines.agreementDeadlineMs,
    completionDeadlineMs: completionClock.effectiveDeadlineMs,
    effectiveCompletionDeadlineMs: completionClock.effectiveDeadlineMs,
    completionClockPaused: completionClock.paused,
    pausedDurationMs: completionClock.pausedDurationMs,
    safetyHoldActive,
    acceptedAtMs: order.accepted_at?.toMillis?.() ?? null,
    completedAtMs: order.completed_at?.toMillis?.() ?? null,
    buyerSatisfied: Boolean(order.buyer_satisfied),
    buyerPresence:
      overrides.buyerPresence !== undefined
        ? overrides.buyerPresence
        : parseStoredPresence(order.buyer_presence),
    sellerPresence:
      overrides.sellerPresence !== undefined
        ? overrides.sellerPresence
        : parseStoredPresence(order.seller_presence),
    buyerHandoverConfirmedAtMs:
      overrides.buyerHandoverConfirmedAtMs !== undefined
        ? overrides.buyerHandoverConfirmedAtMs
        : typeof order.buyer_handover_confirmed_at_ms === "number" &&
            Number.isFinite(order.buyer_handover_confirmed_at_ms)
          ? order.buyer_handover_confirmed_at_ms
          : null,
    sellerHandoverConfirmedAtMs:
      overrides.sellerHandoverConfirmedAtMs !== undefined
        ? overrides.sellerHandoverConfirmedAtMs
        : typeof order.seller_handover_confirmed_at_ms === "number" &&
            Number.isFinite(order.seller_handover_confirmed_at_ms)
          ? order.seller_handover_confirmed_at_ms
          : null,
    meetingNumber:
      overrides.meetingNumber !== undefined
        ? overrides.meetingNumber
        : typeof order.meeting_number === "number" &&
            Number.isFinite(order.meeting_number) &&
            order.meeting_number >= 1
          ? Math.floor(order.meeting_number)
          : 1,
    meetingClosedAtMs:
      overrides.meetingClosedAtMs !== undefined
        ? overrides.meetingClosedAtMs
        : typeof order.meeting_closed_at_ms === "number" &&
            Number.isFinite(order.meeting_closed_at_ms)
          ? order.meeting_closed_at_ms
          : null,
    confirmationEvidence:
      overrides.confirmationEvidence !== undefined
        ? overrides.confirmationEvidence
        : parseStoredConfirmationEvidence(order.confirmation_evidence),
    repeatProposal:
      overrides.repeatProposal !== undefined
        ? overrides.repeatProposal
        : parseStoredRepeatProposal(order.repeat_proposal),
    disputeCaseType:
      overrides.disputeCaseType !== undefined
        ? overrides.disputeCaseType
        : order.dispute_case_type === "incomplete_handover"
          ? "incomplete_handover"
          : null,
    disputeOpenedBy:
      overrides.disputeOpenedBy !== undefined
        ? overrides.disputeOpenedBy
        : order.dispute_opened_by === "buyer" ||
            order.dispute_opened_by === "seller"
          ? order.dispute_opened_by
          : null,
    presenceDemoHelperEnabled: isPresenceDemoHelperAllowedOnServer(),
    demoHandoverTimeAdvanced: Boolean(
      order.demo_handover_time_advanced && isPresenceDemoHelperAllowedOnServer(),
    ),
    cancelledByBuyerBlock: order.cancellation_reason === "buyer_contact_block",
    cancellationReason,
    cancelledBy:
      overrides.cancelledBy !== undefined
        ? overrides.cancelledBy
        : order.cancelled_by ?? null,
    relistOutcome:
      overrides.relistOutcome !== undefined
        ? overrides.relistOutcome
        : order.relist_outcome ?? null,
    ...(isStruckViewer && order.strike_expires_ms
      ? {
          strikeExpiresMs: order.strike_expires_ms,
          strikeReason:
            typeof order.strike_reason === "string" ? order.strike_reason : null,
        }
      : {}),
    disputeReason: typeof order.dispute_reason === "string" ? order.dispute_reason : null,
    disputeNote: typeof order.dispute_note === "string" ? order.dispute_note : null,
    disputePhotoUrl: disputePhotoUrls[0] ?? null,
    disputePhotoIds,
    disputePhotoUrls,
    disputeResolutionDecision: order.dispute_resolution_decision ?? null,
    disputeResolutionReason: order.dispute_resolution_reason ?? null,
    disputedAtMs: order.disputed_at?.toMillis?.() ?? null,
    resolvedAtMs: order.resolved_at?.toMillis?.() ?? null,
    createdAtMs,
    ...overrides,
  };
}
