import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { normalizeOrderStatus, type MarketplaceOrderItem } from "@/buyer-domain";
import {
  evaluateOrderCancellation,
  evaluateOrderExpiry,
  type CompletionPauseKind,
  type LifecycleOrderSnapshot,
  type OrderParty,
  type OrderTerminationReason,
} from "@/handover-lifecycle";
import {
  getSellerListingQuota,
  LISTING_SLOT_STATUSES,
} from "@/seller-domain";
import {
  deriveMemberTier,
  STRIKE_DURATION_MS,
  SUSPENSION_DURATION_MS,
} from "@/trust";
import {
  getActiveReliabilityStrikes,
  getAdminFirestore,
  isIdentityVerifiedStatus,
  isMemberSuspended,
  marketplaceOrdersCollection,
  memberProfileRef,
  resolveMemberTier,
  sellerListingsCollection,
  type CompletionPauseIntervalDocument,
  type MarketplaceOrderDocument,
  type MemberProfile,
  type ReliabilityStrikeDocument,
  type SellerListingDocument,
} from "./firebase.server";
import {
  mapOrderDocumentToItem,
  parseStoredAgreedSchedule,
  parseStoredPauseIntervals,
  parseStoredPendingAdjustment,
  parseStoredRescheduleRequest,
  parseStoredScheduleProposal,
} from "./order-mapper.server";

export function buildLifecycleSnapshot(
  order: Partial<MarketplaceOrderDocument>,
  nowMs: number,
): LifecycleOrderSnapshot {
  const checkoutMs = order.payment_verified_at?.toMillis?.() ?? order.created_at?.toMillis?.() ?? nowMs;
  const scheduleProposal = parseStoredScheduleProposal(order.schedule_proposal);
  const pendingAdjustment = parseStoredPendingAdjustment(order.pending_adjustment);
  const agreedSchedule = parseStoredAgreedSchedule(order.agreed_schedule);
  const rescheduleRequest = parseStoredRescheduleRequest(order.reschedule_request);
  const pauseIntervals = parseStoredPauseIntervals(order.completion_pause_intervals);

  const pendingAdjustmentStatus =
    pendingAdjustment?.status === "approved"
      ? "accepted"
      : pendingAdjustment?.status ?? null;
  const rescheduleStatus =
    rescheduleRequest?.status === "approved"
      ? "accepted"
      : rescheduleRequest?.status ?? null;

  return {
    status: normalizeOrderStatus(order.status),
    escrowStatus: typeof order.escrow_status === "string" ? order.escrow_status : "held",
    checkoutMs,
    hasProposal: scheduleProposal !== null,
    pendingAdjustmentStatus,
    agreedStartMs:
      agreedSchedule?.window.startMs ??
      (typeof order.handover_start_ms === "number" ? order.handover_start_ms : null),
    rescheduleStatus,
    safetyHoldActive: Boolean(order.safety_hold_active || order.safety_hold),
    pauseIntervals,
  };
}

export function appendOpenPauseInterval(
  existing: CompletionPauseIntervalDocument[] | undefined,
  kind: CompletionPauseKind,
  startedAtMs: number,
): CompletionPauseIntervalDocument[] {
  const list = Array.isArray(existing) ? existing.slice() : [];
  const alreadyOpen = list.some(
    (entry) => entry && entry.kind === kind && entry.ended_at_ms === null,
  );
  if (alreadyOpen) {
    return list;
  }
  list.push({
    kind,
    started_at_ms: startedAtMs,
    ended_at_ms: null,
  });
  return list;
}

export function closeOpenPauseIntervals(
  existing: CompletionPauseIntervalDocument[] | undefined,
  endedAtMs: number,
  kind?: CompletionPauseKind,
): CompletionPauseIntervalDocument[] {
  if (!Array.isArray(existing)) return [];
  return existing.map((entry) => {
    if (
      entry &&
      entry.ended_at_ms === null &&
      (kind === undefined || entry.kind === kind)
    ) {
      return {
        ...entry,
        ended_at_ms: Math.max(entry.started_at_ms, endedAtMs),
      };
    }
    return entry;
  });
}

export function buildPrivateStrikePlan(
  memberProfile: MemberProfile | undefined,
  params: {
    strikeId: string;
    orderId: string;
    reason: string;
    nowMs: number;
  },
): {
  alreadyIssued: boolean;
  strikeExpiresMs: number;
  nextProfile: MemberProfile | undefined;
  updatePayload: Record<string, unknown> | null;
} {
  if (!memberProfile) {
    return {
      alreadyIssued: false,
      strikeExpiresMs: params.nowMs + STRIKE_DURATION_MS,
      nextProfile: undefined,
      updatePayload: null,
    };
  }

  const existingStrikes: ReliabilityStrikeDocument[] = Array.isArray(
    memberProfile.reliability_strikes,
  )
    ? memberProfile.reliability_strikes.slice()
    : [];

  const duplicate = existingStrikes.find((item) => item?.id === params.strikeId);
  if (duplicate) {
    return {
      alreadyIssued: true,
      strikeExpiresMs: duplicate.expires_at_ms,
      nextProfile: memberProfile,
      updatePayload: null,
    };
  }

  const activeStructuredCount = getActiveReliabilityStrikes(
    memberProfile,
    params.nowMs,
  ).length;
  const legacyBuyerActive =
    existingStrikes.length === 0 &&
    typeof memberProfile.buyer_strike_expires_ms === "number" &&
    memberProfile.buyer_strike_expires_ms > params.nowMs;
  const priorActiveCount = activeStructuredCount + (legacyBuyerActive ? 1 : 0);

  const strikeExpiresMs = params.nowMs + STRIKE_DURATION_MS;
  const newStrike: ReliabilityStrikeDocument = {
    id: params.strikeId,
    order_id: params.orderId,
    reason: params.reason,
    issued_at_ms: params.nowMs,
    expires_at_ms: strikeExpiresMs,
    cleared_at_ms: null,
  };
  const nextStrikes = [...existingStrikes, newStrike];
  const nextActiveCount = priorActiveCount + 1;

  const currentSuspendedUntil = Math.max(
    typeof memberProfile.suspended_until_ms === "number"
      ? memberProfile.suspended_until_ms
      : 0,
    typeof memberProfile.trade_suspended_until_ms === "number"
      ? memberProfile.trade_suspended_until_ms
      : 0,
  );
  const nextSuspendedUntil =
    nextActiveCount >= 2
      ? Math.max(currentSuspendedUntil, params.nowMs + SUSPENSION_DURATION_MS)
      : currentSuspendedUntil > params.nowMs
        ? currentSuspendedUntil
        : null;

  const identityVerified = isIdentityVerifiedStatus(
    memberProfile.identity_verification_status,
  );
  const nextTier = deriveMemberTier({
    identityVerified,
    qualifyingPartnerCount: 0,
    hasBlocker: true,
  });

  const stamp = FieldValue.serverTimestamp();
  const updatePayload: Record<string, unknown> = {
    reliability_strikes: nextStrikes,
    active_strike_count: nextActiveCount,
    qualifying_partner_ids: [],
    member_tier: nextTier,
    buyer_strike_expires_ms: Math.max(
      typeof memberProfile.buyer_strike_expires_ms === "number"
        ? memberProfile.buyer_strike_expires_ms
        : 0,
      strikeExpiresMs,
    ),
    updated_at: stamp,
  };

  if (nextSuspendedUntil !== null) {
    updatePayload.suspended_until_ms = nextSuspendedUntil;
    updatePayload.trade_suspended_until_ms = nextSuspendedUntil;
  }

  const nextProfile: MemberProfile = {
    ...memberProfile,
    reliability_strikes: nextStrikes,
    active_strike_count: nextActiveCount,
    qualifying_partner_ids: [],
    member_tier: nextTier,
    ...(nextSuspendedUntil !== null
      ? {
          suspended_until_ms: nextSuspendedUntil,
          trade_suspended_until_ms: nextSuspendedUntil,
        }
      : {}),
  };

  return {
    alreadyIssued: false,
    strikeExpiresMs,
    nextProfile,
    updatePayload,
  };
}

export function decideRelistOutcome(params: {
  listing: Partial<SellerListingDocument> | undefined;
  sellerId: string;
  postStrikeSellerProfile: MemberProfile | undefined;
  otherActiveSlotCount: number;
  nowMs: number;
}): "active" | "paused" | null {
  const { listing, sellerId, postStrikeSellerProfile, otherActiveSlotCount, nowMs } =
    params;
  if (!listing || listing.seller_id !== sellerId || listing.status !== "reserved") {
    return null;
  }

  if (
    !postStrikeSellerProfile ||
    postStrikeSellerProfile.is_restricted ||
    isMemberSuspended(postStrikeSellerProfile, nowMs)
  ) {
    return "paused";
  }

  const quota = getSellerListingQuota(
    resolveMemberTier(postStrikeSellerProfile, nowMs),
  );
  return otherActiveSlotCount < quota ? "active" : "paused";
}

export function buildSettlementOrderUpdate(params: {
  reason: OrderTerminationReason;
  cancelledBy: OrderParty | "system";
  strikeParty: OrderParty | null;
  strikeReason: string | null;
  strikeExpiresMs?: number;
  relistOutcome: "active" | "paused" | null;
  existingPauseIntervals?: CompletionPauseIntervalDocument[];
  nowMs: number;
}): Record<string, unknown> {
  const stamp = FieldValue.serverTimestamp();
  const update: Record<string, unknown> = {
    status: "cancelled",
    escrow_status: "refunded",
    cancellation_reason: params.reason,
    cancelled_by: params.cancelledBy,
    strike_party: params.strikeParty,
    strike_reason: params.strikeReason,
    relist_outcome: params.relistOutcome,
    resolved_at: stamp,
    updated_at: stamp,
  };
  if (typeof params.strikeExpiresMs === "number") {
    update.strike_expires_ms = params.strikeExpiresMs;
  }
  if (Array.isArray(params.existingPauseIntervals)) {
    update.completion_pause_intervals = closeOpenPauseIntervals(
      params.existingPauseIntervals,
      params.nowMs,
    );
  }
  return update;
}

export type ExpireOrderResult =
  | {
      settled: false;
      reason: null;
    }
  | {
      settled: true;
      reason:
        | "scheduling_expiry_proposal"
        | "scheduling_expiry_agreement"
        | "scheduling_expiry_completion";
      strikeParty: OrderParty | null;
      relistOutcome: "active" | "paused" | null;
    };

export async function expireOrderById(
  orderId: string,
  nowMs = Date.now(),
): Promise<ExpireOrderResult> {
  const orderRef = marketplaceOrdersCollection().doc(orderId);

  return getAdminFirestore().runTransaction(async (tx: Transaction) => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) {
      return { settled: false, reason: null };
    }
    const order = orderSnap.data() as Partial<MarketplaceOrderDocument>;
    const snapshot = buildLifecycleSnapshot(order, nowMs);
    const expiry = evaluateOrderExpiry(snapshot, nowMs);
    if (!expiry) {
      return { settled: false, reason: null };
    }

    if (
      typeof order.buyer_id !== "string" ||
      typeof order.seller_id !== "string" ||
      typeof order.listing_id !== "string"
    ) {
      return { settled: false, reason: null };
    }

    const buyerRef = memberProfileRef(order.buyer_id);
    const sellerRef = memberProfileRef(order.seller_id);
    const listingRef = sellerListingsCollection().doc(order.listing_id);
    const activeSlotsQuery = sellerListingsCollection()
      .where("seller_id", "==", order.seller_id)
      .where("status", "in", LISTING_SLOT_STATUSES)
      .select();

    const [buyerSnap, sellerSnap, listingSnap, activeSlotsSnap] =
      await Promise.all([
        tx.get(buyerRef),
        tx.get(sellerRef),
        tx.get(listingRef),
        tx.get(activeSlotsQuery),
      ]);

    const buyerProfile = buyerSnap.data() as MemberProfile | undefined;
    const sellerProfile = sellerSnap.data() as MemberProfile | undefined;
    const listing = listingSnap.exists
      ? (listingSnap.data() as Partial<SellerListingDocument>)
      : undefined;

    let postStrikeSeller = sellerProfile;
    let strikeExpiresMs: number | undefined;

    if (expiry.strikeParty === "seller" && sellerSnap.exists) {
      const plan = buildPrivateStrikePlan(sellerProfile, {
        strikeId: `order:${orderId}:${expiry.reason}:seller`,
        orderId,
        reason: expiry.strikeReason ?? "Scheduling expiry strike.",
        nowMs,
      });
      postStrikeSeller = plan.nextProfile;
      strikeExpiresMs = plan.strikeExpiresMs;
      if (plan.updatePayload) {
        tx.update(sellerRef, plan.updatePayload);
      }
    } else if (expiry.strikeParty === "buyer" && buyerSnap.exists) {
      const plan = buildPrivateStrikePlan(buyerProfile, {
        strikeId: `order:${orderId}:${expiry.reason}:buyer`,
        orderId,
        reason: expiry.strikeReason ?? "Scheduling expiry strike.",
        nowMs,
      });
      strikeExpiresMs = plan.strikeExpiresMs;
      if (plan.updatePayload) {
        tx.update(buyerRef, plan.updatePayload);
      }
    }

    const otherActiveSlotCount = activeSlotsSnap.docs.filter(
      (doc) => doc.id !== listingRef.id,
    ).length;
    const relistOutcome = decideRelistOutcome({
      listing,
      sellerId: order.seller_id,
      postStrikeSellerProfile: postStrikeSeller,
      otherActiveSlotCount,
      nowMs,
    });

    const stamp = FieldValue.serverTimestamp();
    if (relistOutcome !== null && listingSnap.exists) {
      tx.update(listingRef, {
        status: relistOutcome,
        revision: FieldValue.increment(1),
        updated_at: stamp,
      });
      if (sellerSnap.exists) {
        tx.update(sellerRef, { listing_capacity_updated_at: stamp });
      }
    }

    tx.update(
      orderRef,
      buildSettlementOrderUpdate({
        reason: expiry.reason,
        cancelledBy: "system",
        strikeParty: expiry.strikeParty,
        strikeReason: expiry.strikeReason,
        strikeExpiresMs,
        relistOutcome,
        existingPauseIntervals: order.completion_pause_intervals,
        nowMs,
      }),
    );

    return {
      settled: true,
      reason: expiry.reason,
      strikeParty: expiry.strikeParty,
      relistOutcome,
    };
  });
}

export async function sweepOverdueOrders(nowMs = Date.now()): Promise<{
  checked: number;
  settledCount: number;
  settledOrderIds: string[];
}> {
  const heldSnap = await marketplaceOrdersCollection()
    .where("escrow_status", "==", "held")
    .get();

  const candidates: string[] = [];
  for (const doc of heldSnap.docs) {
    const order = doc.data() as Partial<MarketplaceOrderDocument>;
    const snapshot = buildLifecycleSnapshot(order, nowMs);
    if (evaluateOrderExpiry(snapshot, nowMs) !== null) {
      candidates.push(doc.id);
    }
  }

  const settledOrderIds: string[] = [];
  for (const orderId of candidates) {
    const result = await expireOrderById(orderId, nowMs);
    if (result.settled) {
      settledOrderIds.push(orderId);
    }
  }

  return {
    checked: heldSnap.size,
    settledCount: settledOrderIds.length,
    settledOrderIds,
  };
}

export async function cancelPaidOrderByMember(params: {
  orderId: string;
  actorId: string;
  nowMs?: number;
}): Promise<
  | {
      ok: true;
      alreadySettled: boolean;
      order: MarketplaceOrderItem;
    }
  | { ok: false; message: string }
> {
  const nowMs = params.nowMs ?? Date.now();
  const orderRef = marketplaceOrdersCollection().doc(params.orderId);

  try {
    const outcome = await getAdminFirestore().runTransaction(async (tx) => {
      const orderSnap = await tx.get(orderRef);
      if (!orderSnap.exists) {
        throw new Error("Order not found.");
      }
      const order = orderSnap.data() as Partial<MarketplaceOrderDocument>;
      if (
        !order.listing_snapshot ||
        typeof order.buyer_id !== "string" ||
        typeof order.seller_id !== "string" ||
        typeof order.listing_id !== "string"
      ) {
        throw new Error("Order data is incomplete.");
      }

      const actorRole: OrderParty | null =
        order.buyer_id === params.actorId
          ? "buyer"
          : order.seller_id === params.actorId
            ? "seller"
            : null;
      if (actorRole === null) {
        throw new Error("Only the buyer or seller of this order can cancel it.");
      }

      const buyerRef = memberProfileRef(order.buyer_id);
      const sellerRef = memberProfileRef(order.seller_id);
      const listingRef = sellerListingsCollection().doc(order.listing_id);
      const activeSlotsQuery = sellerListingsCollection()
        .where("seller_id", "==", order.seller_id)
        .where("status", "in", LISTING_SLOT_STATUSES)
        .select();

      const [buyerSnap, sellerSnap, listingSnap, activeSlotsSnap] =
        await Promise.all([
          tx.get(buyerRef),
          tx.get(sellerRef),
          tx.get(listingRef),
          tx.get(activeSlotsQuery),
        ]);

      const buyerProfile = buyerSnap.data() as MemberProfile | undefined;
      const sellerProfile = sellerSnap.data() as MemberProfile | undefined;
      const counterparty = actorRole === "buyer" ? sellerProfile : buyerProfile;

      // Idempotent retry: if the same member already cancelled this order, return the settled state once.
      if (
        normalizeOrderStatus(order.status) === "cancelled" &&
        order.escrow_status === "refunded" &&
        order.cancelled_by === actorRole
      ) {
        return {
          alreadySettled: true,
          order: mapOrderDocumentToItem(orderRef.id, order, actorRole, counterparty),
        };
      }

      const snapshot = buildLifecycleSnapshot(order, nowMs);

      // If the order is already past a scheduling/completion deadline, apply Scheduling Expiry instead of dodging its rule.
      const overdue = evaluateOrderExpiry(snapshot, nowMs);
      const settlement = overdue
        ? {
            reason: overdue.reason as OrderTerminationReason,
            cancelledBy: "system" as const,
            strikeParty: overdue.strikeParty,
            strikeReason: overdue.strikeReason,
          }
        : (() => {
            const evaluation = evaluateOrderCancellation(snapshot, actorRole, nowMs);
            if (!evaluation.ok) {
              throw new Error(evaluation.message);
            }
            return {
              reason: evaluation.reason as OrderTerminationReason,
              cancelledBy: actorRole as OrderParty,
              strikeParty: evaluation.strikeParty,
              strikeReason: evaluation.strikeReason,
            };
          })();

      let postStrikeSeller = sellerProfile;
      let strikeExpiresMs: number | undefined;

      if (settlement.strikeParty === "seller" && sellerSnap.exists) {
        const plan = buildPrivateStrikePlan(sellerProfile, {
          strikeId: `order:${orderRef.id}:${settlement.reason}:seller`,
          orderId: orderRef.id,
          reason: settlement.strikeReason ?? "Late cancellation strike.",
          nowMs,
        });
        postStrikeSeller = plan.nextProfile;
        strikeExpiresMs = plan.strikeExpiresMs;
        if (plan.updatePayload) {
          tx.update(sellerRef, plan.updatePayload);
        }
      } else if (settlement.strikeParty === "buyer" && buyerSnap.exists) {
        const plan = buildPrivateStrikePlan(buyerProfile, {
          strikeId: `order:${orderRef.id}:${settlement.reason}:buyer`,
          orderId: orderRef.id,
          reason: settlement.strikeReason ?? "Late cancellation strike.",
          nowMs,
        });
        strikeExpiresMs = plan.strikeExpiresMs;
        if (plan.updatePayload) {
          tx.update(buyerRef, plan.updatePayload);
        }
      }

      const listing = listingSnap.exists
        ? (listingSnap.data() as Partial<SellerListingDocument>)
        : undefined;
      const otherActiveSlotCount = activeSlotsSnap.docs.filter(
        (doc) => doc.id !== listingRef.id,
      ).length;
      const relistOutcome = decideRelistOutcome({
        listing,
        sellerId: order.seller_id,
        postStrikeSellerProfile: postStrikeSeller,
        otherActiveSlotCount,
        nowMs,
      });

      const stamp = FieldValue.serverTimestamp();
      if (relistOutcome !== null && listingSnap.exists) {
        tx.update(listingRef, {
          status: relistOutcome,
          revision: FieldValue.increment(1),
          updated_at: stamp,
        });
        if (sellerSnap.exists) {
          tx.update(sellerRef, { listing_capacity_updated_at: stamp });
        }
      }

      tx.update(
        orderRef,
        buildSettlementOrderUpdate({
          reason: settlement.reason,
          cancelledBy: settlement.cancelledBy,
          strikeParty: settlement.strikeParty,
          strikeReason: settlement.strikeReason,
          strikeExpiresMs,
          relistOutcome,
          existingPauseIntervals: order.completion_pause_intervals,
          nowMs,
        }),
      );

      const viewerGetsStrike = settlement.strikeParty === actorRole;
      const mapped = mapOrderDocumentToItem(orderRef.id, order, actorRole, counterparty, {
        status: "cancelled",
        escrowStatus: "refunded",
        cancellationReason: settlement.reason,
        cancelledBy: settlement.cancelledBy,
        relistOutcome,
        resolvedAtMs: nowMs,
        ...(viewerGetsStrike && typeof strikeExpiresMs === "number"
          ? {
              strikeExpiresMs,
              strikeReason: settlement.strikeReason,
            }
          : {}),
      });

      return {
        alreadySettled: false,
        order: mapped,
      };
    });

    return { ok: true, ...outcome };
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error
          ? error.message
          : "Could not cancel this order. Please try again.",
    };
  }
}
