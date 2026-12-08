import { randomUUID } from "node:crypto";
import { createServerFn } from "@tanstack/react-start";
import { deleteCookie, getCookie } from "@tanstack/react-start/server";
import { FieldValue, type Transaction } from "firebase-admin/firestore";

import {
  disputeCasesCollection,
  getAdminAuth,
  getAdminFirestore,
  hasProfileTierBlocker,
  isIdentityVerifiedStatus,
  isMemberSuspended,
  isPresenceDemoHelperAllowedOnServer,
  marketplaceOrdersCollection,
  memberProfileRef,
  paymentSessionRef,
  type PaymentSessionDocument,
  resolveMemberTier,
  sellerListingsCollection,
  sellerPrivateProfileRef,
  type AdminDisputeCaseDocument,
  type HandoverConfirmationEvidenceDocument,
  type MarketplaceOrderDocument,
  type MemberProfile,
  type SellerListingDocument,
  type SellerPrivateProfileDocument,
} from "./firebase.server";
import {
  collectOrderDisputePhotos,
  mapOrderDocumentToItem,
  parseStoredAgreedSchedule,
  parseStoredConfirmationEvidence,
  parseStoredPendingAdjustment,
  parseStoredPresence,
  parseStoredRepeatProposal,
  parseStoredRescheduleRequest,
  parseStoredScheduleProposal,
  serializePresenceForDoc,
  serializeWindowForDoc,
} from "./order-mapper.server";
import {
  appendOpenPauseInterval,
  buildLifecycleSnapshot,
  buildPrivateStrikePlan,
  buildSettlementOrderUpdate,
  cancelPaidOrderByMember,
  closeOpenPauseIntervals,
  decideRelistOutcome,
} from "./order-lifecycle.server";
import {
  COD_HANDOVER_MAX_RADIUS_KM,
  formatDistanceKm,
  haversineDistanceKm,
  isValidDisputeReason,
  normalizeOrderStatus,
  isExcludedMismatchReason,
  type DisputeResolutionDecision,
  type EscrowStatus,
  type OrderStatus,
  type MaterialMismatchReasonLabel,
  type MarketplaceOrderItem,
} from "@/buyer-domain";
import { computeCompletionClock, evaluateOrderExpiry } from "@/handover-lifecycle";
import {
  evaluateDemoPresenceHelperPreset,
  evaluateDevicePresenceReading,
  isPresenceEligibleForWindow,
  isValidDemoPresencePreset,
  isWithinAgreedHandoverWindow,
  type DemoPresenceHelperPreset,
  type HandoverPresenceRecord,
} from "@/handover-presence";
import {
  canOpenIncompleteMeetingDispute,
  canProposeRepeatMeeting,
  evaluateNoShowReport,
  hasSingleUnmatchedDeclaration,
  MAX_HANDOVER_MEETINGS,
  type AdminDisputeCaseSummary,
} from "@/handover-resolution";
import { isPublicHandoverDistance, type HandoverPointSource } from "@/handover-places";
import {
  formatWibDate,
  HANDOVER_AGREEMENT_DEADLINE_MS,
  HANDOVER_COMPLETION_ALLOWANCE_MS,
  HANDOVER_WINDOW_DURATION_MS,
  validateBuyerAdjustmentWindow,
  validateHandoverRescheduleApproval,
  validateHandoverRescheduleRequest,
  validateScheduleProposal,
  WIB_OFFSET_MS,
  type HandoverPointKind,
  type HandoverWindowInput,
} from "@/handover-schedule";
import type { SettlementHistoryEntry } from "@/payment-domain";
import { isPhotoId, MAX_PHOTOS, photoUrl } from "@/photo-domain";
import type { MapPoint } from "@/map-points";
import {
  getSellerListingQuota,
  LISTING_SLOT_STATUSES,
  isValidListingPhotoDataUrl,
  isValidMapPoint,
} from "@/seller-domain";
import { deriveMemberTier, type MemberTier } from "@/trust";

const SESSION_COOKIE = "__session";

async function getSessionUser() {
  const sessionCookie = getCookie(SESSION_COOKIE);
  if (!sessionCookie) return null;

  try {
    const decoded = await getAdminAuth().verifySessionCookie(sessionCookie, true);
    return { id: decoded.uid, email: decoded.email ?? "" };
  } catch {
    deleteCookie(SESSION_COOKIE, { path: "/" });
    return null;
  }
}

function buildHandoverProfileUpdate(profile: MemberProfile, partnerId: string) {
  const prevPartners = Array.isArray(profile.successful_partner_ids)
    ? profile.successful_partner_ids
    : [];
  const nextPartners = prevPartners.includes(partnerId)
    ? prevPartners
    : [...prevPartners, partnerId];
  const hasBlocker = hasProfileTierBlocker(profile);
  const prevQualifying = Array.isArray(profile.qualifying_partner_ids)
    ? profile.qualifying_partner_ids
    : [];
  const nextQualifying =
    hasBlocker || prevQualifying.includes(partnerId)
      ? prevQualifying
      : [...prevQualifying, partnerId];
  const nextHandoverCount =
    (typeof profile.successful_handover_count === "number" &&
    Number.isFinite(profile.successful_handover_count)
      ? profile.successful_handover_count
      : 0) + 1;
  const nextTier = deriveMemberTier({
    identityVerified: isIdentityVerifiedStatus(profile.identity_verification_status),
    qualifyingPartnerCount: nextQualifying.length,
    hasBlocker,
  });

  return {
    nextTier,
    nextHandoverCount,
    nextPartnerCount: nextPartners.length,
    update: {
      successful_handover_count: nextHandoverCount,
      transaction_partner_count: nextPartners.length,
      successful_partner_ids: nextPartners,
      qualifying_partner_ids: nextQualifying,
      member_tier: nextTier,
      updated_at: FieldValue.serverTimestamp(),
    },
  };
}

function formatPublicIdentity(profile: MemberProfile | undefined): string {
  if (!profile || !profile.public_first_name) return "Member";
  return [profile.public_first_name, profile.public_last_initial]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(" ");
}

function appendSettlementEntry(
  existing: SettlementHistoryEntry[] | undefined,
  entry: Omit<SettlementHistoryEntry, "eventId">,
): SettlementHistoryEntry[] {
  const base = Array.isArray(existing) ? existing : [];
  return [
    ...base,
    {
      ...entry,
      eventId: `evt_${randomUUID().slice(0, 12)}`,
    },
  ];
}

async function recordSettlementHistory(
  transaction: Transaction,
  order: Partial<MarketplaceOrderDocument>,
  entry: Omit<SettlementHistoryEntry, "eventId">,
) {
  const history = appendSettlementEntry(order.settlement_history, entry);
  if (order.payment_id) {
    const payment = await transaction.get(paymentSessionRef(order.payment_id));
    if (payment.exists) {
      const previous = payment.get("settlement_history") as SettlementHistoryEntry[] | undefined;
      transaction.update(payment.ref, {
        settlement_history: [...(previous ?? []), history[history.length - 1]],
        updated_at: FieldValue.serverTimestamp(),
      });
    }
  }
  return history;
}

function parseOrderIdOnly(input: unknown): { orderId: string } {
  if (typeof input !== "object" || input === null) {
    throw new Error("Invalid order ID.");
  }
  const data = input as Record<string, unknown>;
  const orderId = typeof data.orderId === "string" ? data.orderId.trim() : "";
  if (orderId.length === 0 || orderId.length > 128) {
    throw new Error("Invalid order ID.");
  }
  return { orderId };
}

type ProposeHandoverScheduleInput = {
  orderId: string;
  handoverPoint: MapPoint | null;
  handoverPointSource: HandoverPointSource;
  handoverAddress: string;
  handoverLandmark: string | null;
  publicAndWellLit: boolean;
  frontGateOptIn: boolean;
  windows: HandoverWindowInput[];
};

type AcceptProposedWindowInput = {
  orderId: string;
  windowId: string;
};

type RequestAdjustmentInput = {
  orderId: string;
  date: string;
  startTime: string;
};

type ReviewAdjustmentInput = {
  orderId: string;
  decision: "approve" | "decline";
};

type SubmitComplaintInput = {
  orderId: string;
  reason: MaterialMismatchReasonLabel;
  note: string;
  photoIds: string[];
  photoDataUrls: string[];
};

function parseProposeHandoverScheduleInput(input: unknown): ProposeHandoverScheduleInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Invalid handover schedule proposal.");
  }
  const data = input as Record<string, unknown>;
  const { orderId } = parseOrderIdOnly(data);

  const rawSource = data.handoverPointSource;
  let handoverPointSource: HandoverPointSource = "custom_pin";
  if (rawSource !== undefined) {
    if (
      rawSource !== "osm_directory" &&
      rawSource !== "custom_pin" &&
      rawSource !== "front_gate"
    ) {
      throw new Error("Invalid Handover Point source.");
    }
    handoverPointSource = rawSource;
  }

  let handoverPoint: MapPoint | null = null;
  if (handoverPointSource !== "front_gate") {
    if (!isValidMapPoint(data.handoverPoint)) {
      throw new Error("Select a public place or drop a Handover Point pin first.");
    }
    handoverPoint = {
      lat: data.handoverPoint.lat,
      lng: data.handoverPoint.lng,
    };
  }

  const handoverAddress =
    typeof data.handoverAddress === "string" ? data.handoverAddress.trim() : "";
  if (
    handoverPointSource !== "front_gate" &&
    (handoverAddress.length === 0 || handoverAddress.length > 400)
  ) {
    throw new Error("Enter a public location name or label for the Handover Point.");
  }

  const landmarkRaw =
    typeof data.handoverLandmark === "string" ? data.handoverLandmark.trim() : "";
  if (landmarkRaw.length > 200) {
    throw new Error("Landmark note must be 200 characters or fewer.");
  }
  if (handoverPointSource === "custom_pin" && landmarkRaw.length < 3) {
    throw new Error("Add a landmark note (at least 3 characters) for a custom public pin.");
  }
  if (handoverPointSource === "front_gate" && landmarkRaw.length < 3) {
    throw new Error(
      "Add a front-gate landmark note (at least 3 characters) so the buyer knows where to meet outside.",
    );
  }

  const rawWindows = Array.isArray(data.windows) ? data.windows : [];
  const windows: HandoverWindowInput[] = rawWindows.map((entry) => {
    const item = typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>) : {};
    return {
      date: typeof item.date === "string" ? item.date.trim() : "",
      startTime: typeof item.startTime === "string" ? item.startTime.trim() : "",
    };
  });

  return {
    orderId,
    handoverPoint,
    handoverPointSource,
    handoverAddress,
    handoverLandmark: landmarkRaw.length > 0 ? landmarkRaw : null,
    publicAndWellLit: data.publicAndWellLit === true,
    frontGateOptIn: data.frontGateOptIn === true,
    windows,
  };
}

function parseAcceptProposedWindowInput(input: unknown): AcceptProposedWindowInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Invalid handover window selection.");
  }
  const data = input as Record<string, unknown>;
  const { orderId } = parseOrderIdOnly(data);
  const windowId = typeof data.windowId === "string" ? data.windowId.trim() : "";
  if (windowId.length === 0 || windowId.length > 64) {
    throw new Error("Choose an offered handover window.");
  }
  return { orderId, windowId };
}

function parseRequestAdjustmentInput(input: unknown): RequestAdjustmentInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Invalid adjustment request.");
  }
  const data = input as Record<string, unknown>;
  const { orderId } = parseOrderIdOnly(data);
  const date = typeof data.date === "string" ? data.date.trim() : "";
  const startTime = typeof data.startTime === "string" ? data.startTime.trim() : "";
  if (!date || !startTime) {
    throw new Error("Choose a date and 30-minute WIB start time for your adjustment request.");
  }
  return { orderId, date, startTime };
}

function parseReviewAdjustmentInput(input: unknown): ReviewAdjustmentInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Invalid adjustment review.");
  }
  const data = input as Record<string, unknown>;
  const { orderId } = parseOrderIdOnly(data);
  if (data.decision !== "approve" && data.decision !== "decline") {
    throw new Error("Choose whether to approve or decline the buyer's adjustment request.");
  }
  return { orderId, decision: data.decision };
}

function parseSubmitComplaintInput(input: unknown): SubmitComplaintInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Data komplain tidak valid.");
  }
  const data = input as Record<string, unknown>;
  const { orderId } = parseOrderIdOnly(data);
  if (isExcludedMismatchReason(data.reason)) {
    throw new Error(
      "Perubahan pikiran, ketidakcocokan ukuran tanpa kesalahan deskripsi, atau ketidaksukaan subjektif bukan termasuk Material Mismatch.",
    );
  }
  if (!isValidDisputeReason(data.reason)) {
    throw new Error("Pilih alasan komplain yang tersedia.");
  }
  const note = typeof data.note === "string" ? data.note.trim() : "";
  if (note.length < 5 || note.length > 600) {
    throw new Error("Tuliskan catatan singkat komplain (minimal 5 karakter).");
  }

  let photoIds: string[] = [];
  if (data.photoIds !== undefined) {
    if (
      !Array.isArray(data.photoIds) ||
      data.photoIds.length > MAX_PHOTOS ||
      !data.photoIds.every((id) => isPhotoId(id)) ||
      new Set(data.photoIds).size !== data.photoIds.length
    ) {
      throw new Error("Lampiran foto bukti maksimal 5 foto yang valid.");
    }
    photoIds = data.photoIds;
  }

  const photoDataUrls: string[] = [];
  if (data.photoDataUrls !== undefined) {
    if (!Array.isArray(data.photoDataUrls)) {
      throw new Error("Format foto bukti tidak valid.");
    }
    for (const rawUrl of data.photoDataUrls) {
      if (!isValidListingPhotoDataUrl(rawUrl)) {
        throw new Error("Foto bukti tidak valid atau terlalu besar. Pilih gambar lain.");
      }
      photoDataUrls.push(rawUrl);
    }
  } else if (data.photoDataUrl !== undefined && data.photoDataUrl !== null) {
    if (!isValidListingPhotoDataUrl(data.photoDataUrl)) {
      throw new Error("Foto bukti tidak valid atau terlalu besar. Pilih gambar lain.");
    }
    photoDataUrls.push(data.photoDataUrl);
  }

  if (photoIds.length + photoDataUrls.length > MAX_PHOTOS) {
    throw new Error("Maksimal 5 foto bukti untuk satu klaim Material Mismatch.");
  }

  return { orderId, reason: data.reason, note, photoIds, photoDataUrls };
}

function samePoint(a: MapPoint | null, b: MapPoint): boolean {
  return a !== null && Math.abs(a.lat - b.lat) < 1e-6 && Math.abs(a.lng - b.lng) < 1e-6;
}

export const proposeHandoverSchedule = createServerFn({ method: "POST" })
  .validator(parseProposeHandoverScheduleInput)
  .handler(
    async ({
      data,
    }): Promise<
      { ok: true; order: MarketplaceOrderItem } | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (user === null) {
        return { ok: false, message: "Your session expired. Sign in again." };
      }

      const orderRef = marketplaceOrdersCollection().doc(data.orderId);
      const sellerRef = memberProfileRef(user.id);
      const privateSellerRef = sellerPrivateProfileRef(user.id);

      try {
        const updatedOrder = await getAdminFirestore().runTransaction(async (transaction) => {
          const [orderSnap, sellerSnap, privateSellerSnap] = await Promise.all([
            transaction.get(orderRef),
            transaction.get(sellerRef),
            transaction.get(privateSellerRef),
          ]);

          if (!orderSnap.exists) {
            throw new Error("Order not found.");
          }
          const order = orderSnap.data() as Partial<MarketplaceOrderDocument>;
          if (order.seller_id !== user.id) {
            throw new Error("Only the seller of this order can propose a Handover Schedule.");
          }
          if (order.safety_hold_active || order.safety_hold) {
            throw new Error("Scheduling is paused during a Safety Hold.");
          }
          if (!order.listing_snapshot || typeof order.buyer_id !== "string") {
            throw new Error("Order details are incomplete.");
          }

          const seller = sellerSnap.data() as MemberProfile | undefined;
          const privateSeller = privateSellerSnap.data() as
            | Partial<SellerPrivateProfileDocument>
            | undefined;
          if (!seller || seller.is_restricted || isMemberSuspended(seller)) {
            throw new Error("Your Seller account is currently restricted.");
          }
          const homeAnchor = isValidMapPoint(privateSeller?.home_anchor)
            ? privateSeller.home_anchor
            : null;
          if (!homeAnchor) {
            throw new Error(
              "Seller Home Anchor is not saved. Set your Home Anchor in Seller Workspace first.",
            );
          }

          const buyerSnap = await transaction.get(memberProfileRef(order.buyer_id));
          const buyer = buyerSnap.data() as MemberProfile | undefined;
          const buyerTier = resolveMemberTier(buyer);
          const nowMs = Date.now();
          const checkoutMs = order.created_at?.toMillis?.() ?? nowMs;

          const pointKind: HandoverPointKind =
            data.handoverPointSource === "front_gate" ? "front_gate" : "public";
          const effectivePoint: MapPoint =
            pointKind === "front_gate" ? homeAnchor : data.handoverPoint!;

          if (pointKind === "public") {
            const distanceKm = haversineDistanceKm(homeAnchor, effectivePoint);
            if (distanceKm === 0) {
              throw new Error("Choose a public Handover Point separate from your private Home Anchor.");
            }
            if (!isPublicHandoverDistance(distanceKm)) {
              throw new Error(
                `Handover Point is ${formatDistanceKm(distanceKm)} from your Home Anchor (maximum ${COD_HANDOVER_MAX_RADIUS_KM} km).`,
              );
            }
          }

          const effectivePublicWellLit = pointKind === "public" && data.publicAndWellLit;
          const effectiveFrontGateOptIn = pointKind === "front_gate" && data.frontGateOptIn;

          const validation = validateScheduleProposal({
            checkoutMs,
            nowMs,
            buyerTier,
            pointKind,
            publicAndWellLit: effectivePublicWellLit,
            frontGateOptIn: effectiveFrontGateOptIn,
            windows: data.windows,
          });
          if (!validation.ok) {
            throw new Error(validation.message);
          }

          const currentStatus = normalizeOrderStatus(order.status);
          if (currentStatus === "schedule_proposed") {
            const existingProposal = parseStoredScheduleProposal(order.schedule_proposal);
            const existingPoint = isValidMapPoint(order.handover_point)
              ? order.handover_point
              : null;
            const sameWindowIds =
              existingProposal !== null &&
              existingProposal.pointKind === pointKind &&
              existingProposal.windows.length === validation.windows.length &&
              existingProposal.windows.every(
                (win, idx) => win.id === validation.windows[idx]?.id,
              );
            if (sameWindowIds && samePoint(existingPoint, effectivePoint)) {
              return mapOrderDocumentToItem(orderRef.id, order, "seller", buyer);
            }
            throw new Error("A handover schedule has already been proposed for this order.");
          }
          if (currentStatus !== "awaiting_seller") {
            throw new Error("This order is no longer awaiting a seller schedule proposal.");
          }

          const effectiveAddress =
            pointKind === "front_gate"
              ? "Seller front gate (private for this transaction)"
              : data.handoverAddress;

          const proposalDoc = {
            point_kind: pointKind,
            public_and_well_lit: effectivePublicWellLit,
            front_gate_opt_in: effectiveFrontGateOptIn,
            windows: validation.windows.map(serializeWindowForDoc),
            proposed_at_ms: nowMs,
            proposed_by: user.id,
          };

          transaction.update(orderRef, {
            status: "schedule_proposed",
            handover_point: effectivePoint,
            handover_point_source: data.handoverPointSource,
            handover_point_kind: pointKind,
            handover_point_public_well_lit: effectivePublicWellLit,
            front_gate_opt_in: effectiveFrontGateOptIn,
            handover_address: effectiveAddress,
            handover_landmark: data.handoverLandmark,
            handover_time: null,
            handover_start_ms: null,
            handover_end_ms: null,
            accepted_at: null,
            schedule_proposal: proposalDoc,
            pending_adjustment: null,
            agreed_schedule: null,
            updated_at: FieldValue.serverTimestamp(),
          });

          return mapOrderDocumentToItem(orderRef.id, order, "seller", buyer, {
            status: "schedule_proposed",
            handoverPoint: effectivePoint,
            handoverPointKind: pointKind,
            handoverPointPublicWellLit: effectivePublicWellLit,
            frontGateOptIn: effectiveFrontGateOptIn,
            handoverAddress: effectiveAddress,
            handoverLandmark: data.handoverLandmark,
            handoverDate: null,
            handoverTime: null,
            handoverEndTime: null,
            handoverStartMs: null,
            handoverEndMs: null,
            acceptedAtMs: null,
            scheduleProposal: {
              pointKind,
              publicAndWellLit: effectivePublicWellLit,
              frontGateOptIn: effectiveFrontGateOptIn,
              windows: validation.windows,
              proposedAtMs: nowMs,
              proposedBy: user.id,
            },
            pendingAdjustment: null,
            agreedSchedule: null,
            legacySellerEnteredSchedule: false,
          });
        });

        return { ok: true, order: updatedOrder };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Could not save the Handover Schedule proposal. Please try again.",
        };
      }
    },
  );

export const acceptProposedHandoverWindow = createServerFn({ method: "POST" })
  .validator(parseAcceptProposedWindowInput)
  .handler(
    async ({
      data,
    }): Promise<
      { ok: true; order: MarketplaceOrderItem } | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (user === null) {
        return { ok: false, message: "Your session expired. Sign in again." };
      }

      const orderRef = marketplaceOrdersCollection().doc(data.orderId);
      const buyerRef = memberProfileRef(user.id);

      try {
        const updatedOrder = await getAdminFirestore().runTransaction(async (transaction) => {
          const [orderSnap, buyerSnap] = await Promise.all([
            transaction.get(orderRef),
            transaction.get(buyerRef),
          ]);

          if (!orderSnap.exists) {
            throw new Error("Order not found.");
          }
          const order = orderSnap.data() as Partial<MarketplaceOrderDocument>;
          if (order.buyer_id !== user.id) {
            throw new Error("Only the buyer of this order can accept an offered handover window.");
          }
          if (order.safety_hold_active || order.safety_hold) {
            throw new Error("Scheduling is paused during a Safety Hold.");
          }
          if (!order.listing_snapshot || typeof order.seller_id !== "string") {
            throw new Error("Order details are incomplete.");
          }

          const buyer = buyerSnap.data() as MemberProfile | undefined;
          if (!buyer || buyer.is_restricted || isMemberSuspended(buyer)) {
            throw new Error("Your account is currently restricted.");
          }

          const sellerSnap = await transaction.get(memberProfileRef(order.seller_id));
          const seller = sellerSnap.data() as MemberProfile | undefined;

          const currentStatus = normalizeOrderStatus(order.status);
          const existingAgreed = parseStoredAgreedSchedule(order.agreed_schedule);
          if (currentStatus === "handover_scheduled") {
            if (
              existingAgreed?.window.id === data.windowId &&
              existingAgreed.agreedBy === "buyer"
            ) {
              return mapOrderDocumentToItem(orderRef.id, order, "buyer", seller);
            }
            throw new Error("A Handover Schedule has already been agreed for this order.");
          }
          if (currentStatus !== "schedule_proposed") {
            throw new Error("There is no active schedule proposal to accept for this order.");
          }

          const proposal = parseStoredScheduleProposal(order.schedule_proposal);
          if (!proposal) {
            throw new Error("This order has no proposed handover windows.");
          }

          const nowMs = Date.now();
          const checkoutMs = order.created_at?.toMillis?.() ?? nowMs;
          if (nowMs > checkoutMs + HANDOVER_AGREEMENT_DEADLINE_MS) {
            throw new Error("The 24-hour agreement deadline from checkout has passed.");
          }

          const chosen = proposal.windows.find((win) => win.id === data.windowId);
          if (!chosen) {
            throw new Error("Choose one of the handover windows offered by the seller.");
          }
          if (chosen.startMs <= nowMs) {
            throw new Error(
              "That offered handover window has already started. Choose another future window or request an adjustment.",
            );
          }
          if (chosen.endMs > checkoutMs + HANDOVER_COMPLETION_ALLOWANCE_MS) {
            throw new Error(
              "That handover window exceeds the 7-day handover allowance from checkout.",
            );
          }

          const agreedDoc = {
            window: serializeWindowForDoc(chosen),
            agreed_at_ms: nowMs,
            agreed_by: "buyer" as const,
            buyer_agreed_at_ms: nowMs,
            seller_approved_at_ms: null,
          };

          transaction.update(orderRef, {
            status: "handover_scheduled",
            handover_time: chosen.startTime,
            handover_start_ms: chosen.startMs,
            handover_end_ms: chosen.endMs,
            pending_adjustment: null,
            agreed_schedule: agreedDoc,
            accepted_at: FieldValue.serverTimestamp(),
            updated_at: FieldValue.serverTimestamp(),
          });

          return mapOrderDocumentToItem(orderRef.id, order, "buyer", seller, {
            status: "handover_scheduled",
            handoverDate: chosen.date,
            handoverTime: chosen.startTime,
            handoverEndTime: chosen.endTime,
            handoverStartMs: chosen.startMs,
            handoverEndMs: chosen.endMs,
            pendingAdjustment: null,
            agreedSchedule: {
              window: chosen,
              agreedAtMs: nowMs,
              agreedBy: "buyer",
              buyerAgreedAtMs: nowMs,
              sellerApprovedAtMs: null,
            },
            legacySellerEnteredSchedule: false,
            acceptedAtMs: nowMs,
          });
        });

        return { ok: true, order: updatedOrder };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Could not accept the handover window. Please try again.",
        };
      }
    },
  );

export const requestHandoverScheduleAdjustment = createServerFn({ method: "POST" })
  .validator(parseRequestAdjustmentInput)
  .handler(
    async ({
      data,
    }): Promise<
      { ok: true; order: MarketplaceOrderItem } | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (user === null) {
        return { ok: false, message: "Your session expired. Sign in again." };
      }

      const orderRef = marketplaceOrdersCollection().doc(data.orderId);
      const buyerRef = memberProfileRef(user.id);

      try {
        const updatedOrder = await getAdminFirestore().runTransaction(async (transaction) => {
          const [orderSnap, buyerSnap] = await Promise.all([
            transaction.get(orderRef),
            transaction.get(buyerRef),
          ]);

          if (!orderSnap.exists) {
            throw new Error("Order not found.");
          }
          const order = orderSnap.data() as Partial<MarketplaceOrderDocument>;
          if (order.buyer_id !== user.id) {
            throw new Error("Only the buyer of this order can request a schedule adjustment.");
          }
          if (order.safety_hold_active || order.safety_hold) {
            throw new Error("Scheduling is paused during a Safety Hold.");
          }
          if (!order.listing_snapshot || typeof order.seller_id !== "string") {
            throw new Error("Order details are incomplete.");
          }

          const buyer = buyerSnap.data() as MemberProfile | undefined;
          if (!buyer || buyer.is_restricted || isMemberSuspended(buyer)) {
            throw new Error("Your account is currently restricted.");
          }

          const currentStatus = normalizeOrderStatus(order.status);
          if (currentStatus !== "schedule_proposed") {
            throw new Error(
              "Schedule adjustments can only be requested while a seller proposal is open.",
            );
          }

          const proposal = parseStoredScheduleProposal(order.schedule_proposal);
          if (!proposal) {
            throw new Error("This order has no proposed handover windows.");
          }

          const sellerSnap = await transaction.get(memberProfileRef(order.seller_id));
          const seller = sellerSnap.data() as MemberProfile | undefined;

          const nowMs = Date.now();
          const checkoutMs = order.created_at?.toMillis?.() ?? nowMs;
          const validation = validateBuyerAdjustmentWindow({
            checkoutMs,
            nowMs,
            proposal,
            window: { date: data.date, startTime: data.startTime },
          });
          if (!validation.ok) {
            throw new Error(validation.message);
          }

          const existingAdjustment = parseStoredPendingAdjustment(order.pending_adjustment);
          if (existingAdjustment?.status === "pending") {
            if (existingAdjustment.window.id === validation.window.id) {
              return mapOrderDocumentToItem(orderRef.id, order, "buyer", seller);
            }
            throw new Error("An adjustment request is already waiting for the seller's approval.");
          }

          const adjustmentDoc = {
            window: serializeWindowForDoc(validation.window),
            requested_at_ms: nowMs,
            requested_by: user.id,
            status: "pending" as const,
            reviewed_at_ms: null,
            reviewed_by: null,
          };

          transaction.update(orderRef, {
            pending_adjustment: adjustmentDoc,
            updated_at: FieldValue.serverTimestamp(),
          });

          return mapOrderDocumentToItem(orderRef.id, order, "buyer", seller, {
            pendingAdjustment: {
              window: validation.window,
              requestedAtMs: nowMs,
              requestedBy: user.id,
              status: "pending",
              reviewedAtMs: null,
              reviewedBy: null,
            },
          });
        });

        return { ok: true, order: updatedOrder };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Could not send the schedule adjustment request. Please try again.",
        };
      }
    },
  );

export const reviewHandoverScheduleAdjustment = createServerFn({ method: "POST" })
  .validator(parseReviewAdjustmentInput)
  .handler(
    async ({
      data,
    }): Promise<
      { ok: true; order: MarketplaceOrderItem } | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (user === null) {
        return { ok: false, message: "Your session expired. Sign in again." };
      }

      const orderRef = marketplaceOrdersCollection().doc(data.orderId);
      const sellerRef = memberProfileRef(user.id);

      try {
        const updatedOrder = await getAdminFirestore().runTransaction(async (transaction) => {
          const [orderSnap, sellerSnap] = await Promise.all([
            transaction.get(orderRef),
            transaction.get(sellerRef),
          ]);

          if (!orderSnap.exists) {
            throw new Error("Order not found.");
          }
          const order = orderSnap.data() as Partial<MarketplaceOrderDocument>;
          if (order.seller_id !== user.id) {
            throw new Error(
              "Only the seller of this order can review a buyer adjustment request.",
            );
          }
          if (order.safety_hold_active || order.safety_hold) {
            throw new Error("Scheduling is paused during a Safety Hold.");
          }
          if (!order.listing_snapshot || typeof order.buyer_id !== "string") {
            throw new Error("Order details are incomplete.");
          }

          const seller = sellerSnap.data() as MemberProfile | undefined;
          if (!seller || seller.is_restricted || isMemberSuspended(seller)) {
            throw new Error("Your Seller account is currently restricted.");
          }

          const buyerSnap = await transaction.get(memberProfileRef(order.buyer_id));
          const buyer = buyerSnap.data() as MemberProfile | undefined;

          const currentStatus = normalizeOrderStatus(order.status);
          const existingAdjustment = parseStoredPendingAdjustment(order.pending_adjustment);
          const existingAgreed = parseStoredAgreedSchedule(order.agreed_schedule);

          if (
            data.decision === "approve" &&
            currentStatus === "handover_scheduled" &&
            existingAgreed?.agreedBy === "seller_approved_adjustment" &&
            existingAdjustment?.status === "approved"
          ) {
            return mapOrderDocumentToItem(orderRef.id, order, "seller", buyer);
          }
          if (
            data.decision === "decline" &&
            currentStatus === "schedule_proposed" &&
            existingAdjustment?.status === "declined"
          ) {
            return mapOrderDocumentToItem(orderRef.id, order, "seller", buyer);
          }

          if (
            currentStatus !== "schedule_proposed" ||
            !existingAdjustment ||
            existingAdjustment.status !== "pending"
          ) {
            throw new Error("There is no pending buyer adjustment request to review.");
          }

          const nowMs = Date.now();
          const checkoutMs = order.created_at?.toMillis?.() ?? nowMs;
          if (nowMs > checkoutMs + HANDOVER_AGREEMENT_DEADLINE_MS) {
            throw new Error("The 24-hour agreement deadline from checkout has passed.");
          }

          if (data.decision === "approve") {
            const requestedWindow = existingAdjustment.window;
            if (requestedWindow.startMs <= nowMs) {
              throw new Error(
                "The requested adjustment window has already started and can no longer be approved.",
              );
            }
            if (requestedWindow.endMs > checkoutMs + HANDOVER_COMPLETION_ALLOWANCE_MS) {
              throw new Error(
                "The requested adjustment window exceeds the 7-day handover allowance from checkout.",
              );
            }

            const reviewedAdjustment = {
              window: serializeWindowForDoc(requestedWindow),
              requested_at_ms: existingAdjustment.requestedAtMs,
              requested_by: existingAdjustment.requestedBy,
              status: "approved" as const,
              reviewed_at_ms: nowMs,
              reviewed_by: user.id,
            };
            const agreedDoc = {
              window: serializeWindowForDoc(requestedWindow),
              agreed_at_ms: nowMs,
              agreed_by: "seller_approved_adjustment" as const,
              buyer_agreed_at_ms: existingAdjustment.requestedAtMs,
              seller_approved_at_ms: nowMs,
            };

            transaction.update(orderRef, {
              status: "handover_scheduled",
              handover_time: requestedWindow.startTime,
              handover_start_ms: requestedWindow.startMs,
              handover_end_ms: requestedWindow.endMs,
              pending_adjustment: reviewedAdjustment,
              agreed_schedule: agreedDoc,
              accepted_at: FieldValue.serverTimestamp(),
              updated_at: FieldValue.serverTimestamp(),
            });

            return mapOrderDocumentToItem(orderRef.id, order, "seller", buyer, {
              status: "handover_scheduled",
              handoverDate: requestedWindow.date,
              handoverTime: requestedWindow.startTime,
              handoverEndTime: requestedWindow.endTime,
              handoverStartMs: requestedWindow.startMs,
              handoverEndMs: requestedWindow.endMs,
              pendingAdjustment: {
                ...existingAdjustment,
                status: "approved",
                reviewedAtMs: nowMs,
                reviewedBy: user.id,
              },
              agreedSchedule: {
                window: requestedWindow,
                agreedAtMs: nowMs,
                agreedBy: "seller_approved_adjustment",
                buyerAgreedAtMs: existingAdjustment.requestedAtMs,
                sellerApprovedAtMs: nowMs,
              },
              legacySellerEnteredSchedule: false,
              acceptedAtMs: nowMs,
            });
          }

          const declinedAdjustment = {
            window: serializeWindowForDoc(existingAdjustment.window),
            requested_at_ms: existingAdjustment.requestedAtMs,
            requested_by: existingAdjustment.requestedBy,
            status: "declined" as const,
            reviewed_at_ms: nowMs,
            reviewed_by: user.id,
          };

          transaction.update(orderRef, {
            pending_adjustment: declinedAdjustment,
            updated_at: FieldValue.serverTimestamp(),
          });

          return mapOrderDocumentToItem(orderRef.id, order, "seller", buyer, {
            pendingAdjustment: {
              ...existingAdjustment,
              status: "declined",
              reviewedAtMs: nowMs,
              reviewedBy: user.id,
            },
          });
        });

        return { ok: true, order: updatedOrder };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Could not review the adjustment request. Please try again.",
        };
      }
    },
  );

export const requestHandoverReschedule = createServerFn({ method: "POST" })
  .validator(parseRequestAdjustmentInput)
  .handler(
    async ({
      data,
    }): Promise<
      { ok: true; order: MarketplaceOrderItem } | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (user === null) {
        return { ok: false, message: "Your session expired. Sign in again." };
      }

      const orderRef = marketplaceOrdersCollection().doc(data.orderId);
      const buyerRef = memberProfileRef(user.id);

      try {
        const updatedOrder = await getAdminFirestore().runTransaction(async (transaction) => {
          const [orderSnap, buyerSnap] = await Promise.all([
            transaction.get(orderRef),
            transaction.get(buyerRef),
          ]);

          if (!orderSnap.exists) {
            throw new Error("Order not found.");
          }
          const order = orderSnap.data() as Partial<MarketplaceOrderDocument>;
          if (order.buyer_id !== user.id) {
            throw new Error("Only the buyer of this order can request a handover reschedule.");
          }
          if (order.safety_hold_active || order.safety_hold) {
            throw new Error("Scheduling is paused during a Safety Hold.");
          }
          if (!order.listing_snapshot || typeof order.seller_id !== "string") {
            throw new Error("Order details are incomplete.");
          }

          const buyer = buyerSnap.data() as MemberProfile | undefined;
          if (!buyer || buyer.is_restricted || isMemberSuspended(buyer)) {
            throw new Error("Your account is currently restricted.");
          }

          if (normalizeOrderStatus(order.status) !== "handover_scheduled") {
            throw new Error("Only an agreed Handover Schedule can be rescheduled.");
          }

          const agreedSchedule = parseStoredAgreedSchedule(order.agreed_schedule);
          if (!agreedSchedule) {
            throw new Error("Only a mutually agreed Handover Schedule can be rescheduled.");
          }

          const [sellerSnap, privateSellerSnap] = await Promise.all([
            transaction.get(memberProfileRef(order.seller_id)),
            transaction.get(sellerPrivateProfileRef(order.seller_id)),
          ]);
          const seller = sellerSnap.data() as MemberProfile | undefined;
          const privateSeller = privateSellerSnap.data() as
            | Partial<SellerPrivateProfileDocument>
            | undefined;

          const pointKind: HandoverPointKind =
            order.handover_point_kind === "front_gate" ? "front_gate" : "public";
          const handoverPoint = isValidMapPoint(order.handover_point)
            ? order.handover_point
            : null;
          if (!handoverPoint) {
            throw new Error("This order does not have a valid Handover Point.");
          }
          const homeAnchor = isValidMapPoint(privateSeller?.home_anchor)
            ? privateSeller.home_anchor
            : null;
          if (pointKind === "public" && homeAnchor) {
            const distanceKm = haversineDistanceKm(homeAnchor, handoverPoint);
            if (distanceKm > COD_HANDOVER_MAX_RADIUS_KM) {
              throw new Error(
                `Handover Point is outside the seller's ${COD_HANDOVER_MAX_RADIUS_KM} km convenience zone.`,
              );
            }
          }

          const existingReschedule = parseStoredRescheduleRequest(order.reschedule_request);
          const nowMs = Date.now();
          const checkoutMs = order.created_at?.toMillis?.() ?? nowMs;
          const buyerTier = resolveMemberTier(buyer);

          const validation = validateHandoverRescheduleRequest({
            checkoutMs,
            nowMs,
            currentWindow: agreedSchedule.window,
            existingReschedule,
            buyerTier,
            pointKind,
            publicAndWellLit: Boolean(order.handover_point_public_well_lit),
            frontGateOptIn: Boolean(order.front_gate_opt_in),
            requestedWindow: { date: data.date, startTime: data.startTime },
          });
          if (!validation.ok) {
            throw new Error(validation.message);
          }

          if (validation.idempotent) {
            return mapOrderDocumentToItem(orderRef.id, order, "buyer", seller);
          }

          const rescheduleDoc = {
            window: serializeWindowForDoc(validation.window),
            previous_window: serializeWindowForDoc(agreedSchedule.window),
            requested_at_ms: nowMs,
            requested_by: user.id,
            status: "pending" as const,
            reviewed_at_ms: null,
            reviewed_by: null,
          };

          // Keep the original agreed appointment active while the reschedule request is pending.
          transaction.update(orderRef, {
            reschedule_request: rescheduleDoc,
            updated_at: FieldValue.serverTimestamp(),
          });

          return mapOrderDocumentToItem(orderRef.id, order, "buyer", seller, {
            rescheduleRequest: {
              window: validation.window,
              previousWindow: agreedSchedule.window,
              requestedAtMs: nowMs,
              requestedBy: user.id,
              status: "pending",
              reviewedAtMs: null,
              reviewedBy: null,
            },
          });
        });

        return { ok: true, order: updatedOrder };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Could not send the reschedule request. Please try again.",
        };
      }
    },
  );

export const reviewHandoverReschedule = createServerFn({ method: "POST" })
  .validator(parseReviewAdjustmentInput)
  .handler(
    async ({
      data,
    }): Promise<
      { ok: true; order: MarketplaceOrderItem } | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (user === null) {
        return { ok: false, message: "Your session expired. Sign in again." };
      }

      const orderRef = marketplaceOrdersCollection().doc(data.orderId);
      const sellerRef = memberProfileRef(user.id);
      const privateSellerRef = sellerPrivateProfileRef(user.id);

      try {
        const updatedOrder = await getAdminFirestore().runTransaction(async (transaction) => {
          const [orderSnap, sellerSnap, privateSellerSnap] = await Promise.all([
            transaction.get(orderRef),
            transaction.get(sellerRef),
            transaction.get(privateSellerRef),
          ]);

          if (!orderSnap.exists) {
            throw new Error("Order not found.");
          }
          const order = orderSnap.data() as Partial<MarketplaceOrderDocument>;
          if (order.seller_id !== user.id) {
            throw new Error(
              "Only the seller of this order can review a buyer reschedule request.",
            );
          }
          if (order.safety_hold_active || order.safety_hold) {
            throw new Error("Scheduling is paused during a Safety Hold.");
          }
          if (!order.listing_snapshot || typeof order.buyer_id !== "string") {
            throw new Error("Order details are incomplete.");
          }

          const seller = sellerSnap.data() as MemberProfile | undefined;
          const privateSeller = privateSellerSnap.data() as
            | Partial<SellerPrivateProfileDocument>
            | undefined;
          if (!seller || seller.is_restricted || isMemberSuspended(seller)) {
            throw new Error("Your Seller account is currently restricted.");
          }

          const buyerSnap = await transaction.get(memberProfileRef(order.buyer_id));
          const buyer = buyerSnap.data() as MemberProfile | undefined;

          const currentStatus = normalizeOrderStatus(order.status);
          const existingReschedule = parseStoredRescheduleRequest(order.reschedule_request);
          const agreedSchedule = parseStoredAgreedSchedule(order.agreed_schedule);

          // Idempotent retries of approve/decline.
          if (
            data.decision === "approve" &&
            currentStatus === "handover_scheduled" &&
            existingReschedule?.status === "approved" &&
            agreedSchedule?.agreedBy === "seller_approved_reschedule"
          ) {
            return mapOrderDocumentToItem(orderRef.id, order, "seller", buyer);
          }
          if (
            data.decision === "decline" &&
            currentStatus === "handover_scheduled" &&
            existingReschedule?.status === "declined"
          ) {
            return mapOrderDocumentToItem(orderRef.id, order, "seller", buyer);
          }

          if (
            currentStatus !== "handover_scheduled" ||
            !agreedSchedule ||
            !existingReschedule ||
            existingReschedule.status !== "pending"
          ) {
            throw new Error("There is no pending buyer reschedule request to review.");
          }

          const nowMs = Date.now();
          const checkoutMs = order.created_at?.toMillis?.() ?? nowMs;

          if (data.decision === "approve") {
            const pointKind: HandoverPointKind =
              order.handover_point_kind === "front_gate" ? "front_gate" : "public";
            const handoverPoint = isValidMapPoint(order.handover_point)
              ? order.handover_point
              : null;
            if (!handoverPoint) {
              throw new Error("This order does not have a valid Handover Point.");
            }
            const homeAnchor = isValidMapPoint(privateSeller?.home_anchor)
              ? privateSeller.home_anchor
              : null;
            if (pointKind === "public" && homeAnchor) {
              const distanceKm = haversineDistanceKm(homeAnchor, handoverPoint);
              if (distanceKm > COD_HANDOVER_MAX_RADIUS_KM) {
                throw new Error(
                  `Handover Point is outside your ${COD_HANDOVER_MAX_RADIUS_KM} km convenience zone.`,
                );
              }
            }

            const approvalCheck = validateHandoverRescheduleApproval({
              checkoutMs,
              nowMs,
              currentWindow: agreedSchedule.window,
              requestedWindow: existingReschedule.window,
              buyerTier: resolveMemberTier(buyer),
              pointKind,
              publicAndWellLit: Boolean(order.handover_point_public_well_lit),
              frontGateOptIn: Boolean(order.front_gate_opt_in),
            });
            if (!approvalCheck.ok) {
              throw new Error(approvalCheck.message);
            }

            const nextWindow = approvalCheck.window;
            const approvedReschedule = {
              window: serializeWindowForDoc(nextWindow),
              previous_window: serializeWindowForDoc(existingReschedule.previousWindow),
              requested_at_ms: existingReschedule.requestedAtMs,
              requested_by: existingReschedule.requestedBy,
              status: "approved" as const,
              reviewed_at_ms: nowMs,
              reviewed_by: user.id,
            };
            const nextAgreedDoc = {
              window: serializeWindowForDoc(nextWindow),
              agreed_at_ms: nowMs,
              agreed_by: "seller_approved_reschedule" as const,
              buyer_agreed_at_ms: existingReschedule.requestedAtMs,
              seller_approved_at_ms: nowMs,
            };

            transaction.update(orderRef, {
              handover_time: nextWindow.startTime,
              handover_start_ms: nextWindow.startMs,
              handover_end_ms: nextWindow.endMs,
              agreed_schedule: nextAgreedDoc,
              reschedule_request: approvedReschedule,
              buyer_presence: null,
              seller_presence: null,
              buyer_handover_confirmed_at_ms: null,
              seller_handover_confirmed_at_ms: null,
              updated_at: FieldValue.serverTimestamp(),
            });

            return mapOrderDocumentToItem(orderRef.id, order, "seller", buyer, {
              handoverDate: nextWindow.date,
              handoverTime: nextWindow.startTime,
              handoverEndTime: nextWindow.endTime,
              handoverStartMs: nextWindow.startMs,
              handoverEndMs: nextWindow.endMs,
              buyerPresence: null,
              sellerPresence: null,
              buyerHandoverConfirmedAtMs: null,
              sellerHandoverConfirmedAtMs: null,
              agreedSchedule: {
                window: nextWindow,
                agreedAtMs: nowMs,
                agreedBy: "seller_approved_reschedule",
                buyerAgreedAtMs: existingReschedule.requestedAtMs,
                sellerApprovedAtMs: nowMs,
              },
              rescheduleRequest: {
                ...existingReschedule,
                window: nextWindow,
                status: "approved",
                reviewedAtMs: nowMs,
                reviewedBy: user.id,
              },
            });
          }

          // Declining leaves the original agreed appointment unchanged.
          const declinedReschedule = {
            window: serializeWindowForDoc(existingReschedule.window),
            previous_window: serializeWindowForDoc(existingReschedule.previousWindow),
            requested_at_ms: existingReschedule.requestedAtMs,
            requested_by: existingReschedule.requestedBy,
            status: "declined" as const,
            reviewed_at_ms: nowMs,
            reviewed_by: user.id,
          };

          transaction.update(orderRef, {
            reschedule_request: declinedReschedule,
            updated_at: FieldValue.serverTimestamp(),
          });

          return mapOrderDocumentToItem(orderRef.id, order, "seller", buyer, {
            rescheduleRequest: {
              ...existingReschedule,
              status: "declined",
              reviewedAtMs: nowMs,
              reviewedBy: user.id,
            },
          });
        });

        return { ok: true, order: updatedOrder };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Could not review the reschedule request. Please try again.",
        };
      }
    },
  );

export const cancelPaidOrder = createServerFn({ method: "POST" })
  .validator(parseOrderIdOnly)
  .handler(
    async ({
      data,
    }): Promise<
      | { ok: true; alreadySettled: boolean; order: MarketplaceOrderItem }
      | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (user === null) {
        return { ok: false, message: "Your session expired. Please sign in again." };
      }
      return cancelPaidOrderByMember({
        orderId: data.orderId,
        actorId: user.id,
      });
    },
  );

type RecordPresenceInput = {
  orderId: string;
  reading: { lat: number; lng: number; accuracyM: number } | null;
  permissionDenied: boolean;
  demoPreset: DemoPresenceHelperPreset | null;
};

function parseRecordPresenceInput(raw: unknown): RecordPresenceInput {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("Invalid presence check input.");
  }
  const data = raw as Record<string, unknown>;
  const { orderId } = parseOrderIdOnly({ orderId: data.orderId });
  const permissionDenied = data.permissionDenied === true;

  let demoPreset: DemoPresenceHelperPreset | null = null;
  if (data.demoPreset !== undefined && data.demoPreset !== null && data.demoPreset !== "") {
    if (!isValidDemoPresencePreset(data.demoPreset)) {
      throw new Error("Invalid classroom demo presence preset.");
    }
    demoPreset = data.demoPreset;
  }

  let reading: { lat: number; lng: number; accuracyM: number } | null = null;
  if (data.reading !== undefined && data.reading !== null) {
    if (typeof data.reading !== "object") {
      throw new Error("Invalid device location reading.");
    }
    const r = data.reading as Record<string, unknown>;
    if (
      typeof r.lat !== "number" ||
      !Number.isFinite(r.lat) ||
      typeof r.lng !== "number" ||
      !Number.isFinite(r.lng) ||
      typeof r.accuracyM !== "number" ||
      !Number.isFinite(r.accuracyM)
    ) {
      throw new Error("Device reading must include valid coordinates and accuracy.");
    }
    if (isValidMapPoint({ lat: r.lat, lng: r.lng })) {
      reading = { lat: r.lat, lng: r.lng, accuracyM: r.accuracyM };
    }
  }

  return { orderId, reading, permissionDenied, demoPreset };
}

function resolveAgreedWindowBounds(order: Partial<MarketplaceOrderDocument>): {
  startMs: number;
  endMs: number;
} | null {
  const agreed = parseStoredAgreedSchedule(order.agreed_schedule);
  if (agreed) {
    return { startMs: agreed.window.startMs, endMs: agreed.window.endMs };
  }
  if (
    typeof order.handover_start_ms === "number" &&
    Number.isFinite(order.handover_start_ms) &&
    typeof order.handover_end_ms === "number" &&
    Number.isFinite(order.handover_end_ms)
  ) {
    return { startMs: order.handover_start_ms, endMs: order.handover_end_ms };
  }
  return null;
}

export const recordOrderHandoverPresence = createServerFn({ method: "POST" })
  .validator(parseRecordPresenceInput)
  .handler(
    async ({
      data,
    }): Promise<
      | {
          ok: true;
          order: MarketplaceOrderItem;
          presence: HandoverPresenceRecord;
          message: string;
        }
      | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (user === null) {
        return { ok: false, message: "Your session expired. Please sign in again." };
      }

      if (data.demoPreset !== null && !isPresenceDemoHelperAllowedOnServer()) {
        return {
          ok: false,
          message:
            "The local/demo classroom presence helper is not enabled on this server.",
        };
      }

      const orderRef = marketplaceOrdersCollection().doc(data.orderId);
      try {
        const outcome = await getAdminFirestore().runTransaction(async (transaction) => {
          const orderSnap = await transaction.get(orderRef);
          if (!orderSnap.exists) {
            throw new Error("Order not found.");
          }
          const order = orderSnap.data() as Partial<MarketplaceOrderDocument>;
          if (
            !order.listing_snapshot ||
            typeof order.buyer_id !== "string" ||
            typeof order.seller_id !== "string"
          ) {
            throw new Error("Order data is incomplete.");
          }

          const actorRole: "buyer" | "seller" | null =
            order.buyer_id === user.id
              ? "buyer"
              : order.seller_id === user.id
                ? "seller"
                : null;
          if (actorRole === null) {
            throw new Error("Only the buyer or seller of this order can check presence.");
          }
          if (order.safety_hold_active || order.safety_hold) {
            throw new Error(
              "This order is under a Safety Hold. Presence checks are paused while safety review is active.",
            );
          }
          if (order.escrow_status !== "held") {
            throw new Error("This order has already been settled.");
          }
          if (normalizeOrderStatus(order.status) !== "handover_scheduled") {
            throw new Error(
              "Presence can only be checked after a handover schedule has been agreed.",
            );
          }
          if (
            typeof order.meeting_closed_at_ms === "number" &&
            Number.isFinite(order.meeting_closed_at_ms)
          ) {
            throw new Error(
              "This handover meeting is closed. Arrange one repeat meeting or open an Active Dispute.",
            );
          }

          const nowMs = Date.now();
          if (evaluateOrderExpiry(buildLifecycleSnapshot(order, nowMs), nowMs) !== null) {
            throw new Error(
              "This order passed its handover deadline and is pending Scheduling Expiry settlement.",
            );
          }

          const windowBounds = resolveAgreedWindowBounds(order);
          if (!windowBounds) {
            throw new Error("An agreed handover window is required before checking presence.");
          }
          if (!isValidMapPoint(order.handover_point)) {
            throw new Error("An agreed Handover Point is required before checking presence.");
          }

          const counterpartyId =
            actorRole === "buyer" ? order.seller_id : order.buyer_id;
          const counterpartySnap = await transaction.get(memberProfileRef(counterpartyId));
          const counterparty = counterpartySnap.data() as MemberProfile | undefined;

          const evaluation =
            data.demoPreset !== null
              ? evaluateDemoPresenceHelperPreset({
                  preset: data.demoPreset,
                  windowStartMs: windowBounds.startMs,
                  windowEndMs: windowBounds.endMs,
                  nowMs,
                })
              : evaluateDevicePresenceReading({
                  handoverPoint: order.handover_point,
                  devicePoint: data.reading
                    ? { lat: data.reading.lat, lng: data.reading.lng }
                    : null,
                  accuracyM: data.reading ? data.reading.accuracyM : null,
                  permissionDenied: data.permissionDenied,
                  windowStartMs: windowBounds.startMs,
                  windowEndMs: windowBounds.endMs,
                  nowMs,
                });

          // Store ONLY presence result, timestamp, and reported accuracy (never raw lat/lng).
          const presenceField =
            actorRole === "buyer" ? "buyer_presence" : "seller_presence";
          const serialized = serializePresenceForDoc(evaluation.record);

          transaction.update(orderRef, {
            [presenceField]: serialized,
            updated_at: FieldValue.serverTimestamp(),
          });

          const updatedOrder = mapOrderDocumentToItem(
            orderRef.id,
            { ...order, [presenceField]: serialized },
            actorRole,
            counterparty,
            actorRole === "buyer"
              ? { buyerPresence: evaluation.record }
              : { sellerPresence: evaluation.record },
          );

          return {
            order: updatedOrder,
            presence: evaluation.record,
            message: evaluation.message,
          };
        });

        return { ok: true, ...outcome };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Could not record presence check. Please try again.",
        };
      }
    },
  );

type HandoverConfirmationOutcome =
  | {
      ok: true;
      completed: boolean;
      alreadySettled: boolean;
      message: string;
      order: MarketplaceOrderItem;
      sellerNextTier: MemberTier;
      sellerHandoverCount: number;
    }
  | { ok: false; message: string };

async function runMutualHandoverConfirmation(params: {
  orderId: string;
  actorId: string;
  requiredRole?: "buyer" | "seller";
}): Promise<HandoverConfirmationOutcome> {
  const orderRef = marketplaceOrdersCollection().doc(params.orderId);

  try {
    const outcome = await getAdminFirestore().runTransaction(async (transaction) => {
      const orderSnap = await transaction.get(orderRef);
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

      const actorRole: "buyer" | "seller" | null =
        order.buyer_id === params.actorId
          ? "buyer"
          : order.seller_id === params.actorId
            ? "seller"
            : null;
      if (actorRole === null) {
        throw new Error("Only the buyer or seller of this order can confirm handover.");
      }
      if (params.requiredRole && actorRole !== params.requiredRole) {
        throw new Error(
          params.requiredRole === "buyer"
            ? "Only the buyer of this order can confirm receipt."
            : "Only the seller of this order can confirm item transfer.",
        );
      }

      const buyerRef = memberProfileRef(order.buyer_id);
      const sellerRef = memberProfileRef(order.seller_id);
      const listingRef = sellerListingsCollection().doc(order.listing_id);
      const [buyerSnap, sellerSnap, listingSnap] = await Promise.all([
        transaction.get(buyerRef),
        transaction.get(sellerRef),
        transaction.get(listingRef),
      ]);

      const buyer = buyerSnap.data() as MemberProfile | undefined;
      const seller = sellerSnap.data() as MemberProfile | undefined;
      const counterparty = actorRole === "buyer" ? seller : buyer;
      const currentSellerTier = resolveMemberTier(seller);
      const currentSellerHandovers =
        typeof seller?.successful_handover_count === "number" &&
        Number.isFinite(seller.successful_handover_count)
          ? seller.successful_handover_count
          : 0;

      // Idempotent handling for repeated taps or simultaneous final confirmations.
      if (
        normalizeOrderStatus(order.status) === "completed" &&
        order.escrow_status === "released"
      ) {
        return {
          completed: true,
          alreadySettled: true,
          message: "Handover is already completed and Simulated Escrow has been released.",
          order: mapOrderDocumentToItem(orderRef.id, order, actorRole, counterparty),
          sellerNextTier: currentSellerTier,
          sellerHandoverCount: currentSellerHandovers,
        };
      }

      if (order.safety_hold_active || order.safety_hold) {
        throw new Error(
          "This order is under a Safety Hold and cannot be completed while safety review is active.",
        );
      }
      if (order.escrow_status !== "held") {
        throw new Error("This order has already been settled.");
      }
      if (normalizeOrderStatus(order.status) !== "handover_scheduled") {
        throw new Error(
          "This order is not currently scheduled for handover or has already been settled.",
        );
      }

      const nowMs = Date.now();
      if (evaluateOrderExpiry(buildLifecycleSnapshot(order, nowMs), nowMs) !== null) {
        throw new Error(
          "This order passed its handover deadline and is pending Scheduling Expiry settlement.",
        );
      }

      if (
        typeof order.meeting_closed_at_ms === "number" &&
        Number.isFinite(order.meeting_closed_at_ms)
      ) {
        throw new Error(
          "This handover meeting is closed. A remote confirmation cannot complete an ended meeting — arrange one repeat meeting or open an Active Dispute.",
        );
      }

      const windowBounds = resolveAgreedWindowBounds(order);
      if (!windowBounds) {
        throw new Error(
          "An agreed 30-minute handover window is required before confirming handover.",
        );
      }
      if (!isWithinAgreedHandoverWindow(windowBounds.startMs, windowBounds.endMs, nowMs)) {
        throw new Error(
          "Handover confirmation is only available during the agreed 30-minute handover window. Remote confirmations outside the meeting cannot complete it.",
        );
      }

      const buyerPresence = parseStoredPresence(order.buyer_presence);
      const sellerPresence = parseStoredPresence(order.seller_presence);
      const buyerPresent = isPresenceEligibleForWindow(
        buyerPresence,
        windowBounds.startMs,
        windowBounds.endMs,
      );
      const sellerPresent = isPresenceEligibleForWindow(
        sellerPresence,
        windowBounds.startMs,
        windowBounds.endMs,
      );

      if (!buyerPresent && !sellerPresent) {
        throw new Error(
          "Both Buyer and Seller must complete an eligible presence check within 10 m during the agreed handover window before confirming.",
        );
      }
      if (!buyerPresent) {
        throw new Error(
          "Buyer must complete an eligible presence check within 10 m during the agreed handover window before confirming.",
        );
      }
      if (!sellerPresent) {
        throw new Error(
          "Seller must complete an eligible presence check within 10 m during the agreed handover window before confirming.",
        );
      }

      const existingBuyerConfirmedAtMs =
        typeof order.buyer_handover_confirmed_at_ms === "number" &&
        Number.isFinite(order.buyer_handover_confirmed_at_ms)
          ? order.buyer_handover_confirmed_at_ms
          : null;
      const existingSellerConfirmedAtMs =
        typeof order.seller_handover_confirmed_at_ms === "number" &&
        Number.isFinite(order.seller_handover_confirmed_at_ms)
          ? order.seller_handover_confirmed_at_ms
          : null;

      // Repeated tap by the same party while waiting for counterparty -> idempotent no-op.
      if (
        (actorRole === "buyer" && existingBuyerConfirmedAtMs !== null) ||
        (actorRole === "seller" && existingSellerConfirmedAtMs !== null)
      ) {
        return {
          completed: false,
          alreadySettled: false,
          message:
            actorRole === "buyer"
              ? "Your inspection and acceptance confirmation is already recorded as evidence. Simulated Escrow remains held until the Seller confirms transfer."
              : "Your transfer confirmation is already recorded as evidence. Simulated Escrow remains held until the Buyer confirms inspection and acceptance.",
          order: mapOrderDocumentToItem(orderRef.id, order, actorRole, counterparty),
          sellerNextTier: currentSellerTier,
          sellerHandoverCount: currentSellerHandovers,
        };
      }

      const meetingNumber =
        typeof order.meeting_number === "number" &&
        Number.isFinite(order.meeting_number) &&
        order.meeting_number >= 1
          ? Math.floor(order.meeting_number)
          : 1;
      const existingEvidenceDocs: HandoverConfirmationEvidenceDocument[] = Array.isArray(
        order.confirmation_evidence,
      )
        ? order.confirmation_evidence.slice()
        : [];
      const newEvidenceDoc: HandoverConfirmationEvidenceDocument = {
        meeting_number: meetingNumber,
        party: actorRole,
        confirmed_at_ms: nowMs,
        buyer_presence: order.buyer_presence ?? null,
        seller_presence: order.seller_presence ?? null,
      };
      const nextEvidenceDocs = [...existingEvidenceDocs, newEvidenceDoc];
      const nextEvidenceItems = parseStoredConfirmationEvidence(nextEvidenceDocs);

      const nextBuyerConfirmedAtMs =
        actorRole === "buyer" ? nowMs : existingBuyerConfirmedAtMs;
      const nextSellerConfirmedAtMs =
        actorRole === "seller" ? nowMs : existingSellerConfirmedAtMs;
      const bothConfirmed =
        nextBuyerConfirmedAtMs !== null && nextSellerConfirmedAtMs !== null;

      if (!bothConfirmed) {
        // ADR 0018: A single unmatched declaration is preserved as evidence with Escrow held.
        const singleUpdate: Record<string, unknown> = {
          confirmation_evidence: nextEvidenceDocs,
          meeting_number: meetingNumber,
          updated_at: FieldValue.serverTimestamp(),
        };
        if (actorRole === "buyer") {
          singleUpdate.buyer_handover_confirmed_at_ms = nowMs;
          singleUpdate.buyer_satisfied = true;
        } else {
          singleUpdate.seller_handover_confirmed_at_ms = nowMs;
        }
        transaction.update(orderRef, singleUpdate);

        const updatedOrder = mapOrderDocumentToItem(orderRef.id, order, actorRole, counterparty, {
          buyerSatisfied: actorRole === "buyer" ? true : Boolean(order.buyer_satisfied),
          buyerHandoverConfirmedAtMs: nextBuyerConfirmedAtMs,
          sellerHandoverConfirmedAtMs: nextSellerConfirmedAtMs,
          meetingNumber,
          confirmationEvidence: nextEvidenceItems,
        });

        return {
          completed: false,
          alreadySettled: false,
          message:
            actorRole === "buyer"
              ? "Buyer inspection and acceptance recorded as evidence. Simulated Escrow remains held until the Seller confirms transfer."
              : "Seller transfer confirmation recorded as evidence. Simulated Escrow remains held until the Buyer confirms inspection and acceptance.",
          order: updatedOrder,
          sellerNextTier: currentSellerTier,
          sellerHandoverCount: currentSellerHandovers,
        };
      }

      // Both declarations match -> finalize immediately, release Escrow, mark Sold, and credit both members ONCE.
      const sellerProgress = seller
        ? buildHandoverProfileUpdate(seller, order.buyer_id)
        : null;
      const buyerProgress = buyer
        ? buildHandoverProfileUpdate(buyer, order.seller_id)
        : null;

      const settlementHistory = await recordSettlementHistory(transaction, order, {
        status: "escrow_released",
        midtransTransactionStatus: "settlement",
        source: "server_escrow_release",
        note: "Both parties confirmed handover. Simulated Escrow released to the seller.",
        atMs: nowMs,
      });
      transaction.update(orderRef, {
        settlement_history: settlementHistory,
        status: "completed",
        escrow_status: "released",
        buyer_satisfied: true,
        buyer_handover_confirmed_at_ms: nextBuyerConfirmedAtMs,
        seller_handover_confirmed_at_ms: nextSellerConfirmedAtMs,
        confirmation_evidence: nextEvidenceDocs,
        meeting_number: meetingNumber,
        handover_credited_at_ms: nowMs,
        completed_at: FieldValue.serverTimestamp(),
        updated_at: FieldValue.serverTimestamp(),
      });

      if (listingSnap.exists) {
        transaction.update(listingRef, {
          status: "sold",
          updated_at: FieldValue.serverTimestamp(),
        });
      }

      if (sellerSnap.exists && sellerProgress) {
        transaction.update(sellerRef, sellerProgress.update);
      }

      if (buyerSnap.exists && buyerProgress) {
        transaction.update(buyerRef, buyerProgress.update);
      }

      const updatedOrder = mapOrderDocumentToItem(orderRef.id, order, actorRole, counterparty, {
        escrowStatus: "released",
        settlementHistory,
        status: "completed",
        completedAtMs: nowMs,
        buyerSatisfied: true,
        buyerHandoverConfirmedAtMs: nextBuyerConfirmedAtMs,
        sellerHandoverConfirmedAtMs: nextSellerConfirmedAtMs,
        meetingNumber,
        confirmationEvidence: nextEvidenceItems,
      });

      return {
        completed: true,
        alreadySettled: false,
        message: `Matching handover confirmations recorded. Simulated Escrow released to Seller, listing marked Sold, and both Member Tier counters updated.`,
        order: updatedOrder,
        sellerNextTier: sellerProgress?.nextTier ?? currentSellerTier,
        sellerHandoverCount: sellerProgress?.nextHandoverCount ?? currentSellerHandovers,
      };
    });

    return { ok: true, ...outcome };
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error
          ? error.message
          : "Could not confirm handover. Please try again.",
    };
  }
}

export const confirmOrderHandoverDeclaration = createServerFn({ method: "POST" })
  .validator(parseOrderIdOnly)
  .handler(async ({ data }): Promise<HandoverConfirmationOutcome> => {
    const user = await getSessionUser();
    if (user === null) {
      return { ok: false, message: "Your session expired. Please sign in again." };
    }
    return runMutualHandoverConfirmation({
      orderId: data.orderId,
      actorId: user.id,
    });
  });

// Legacy buyer completion entry point — enforces the exact same 10 m presence
// and mutual-confirmation rules so a buyer declaration alone cannot release Escrow.
export const confirmOrderReceivedAndSatisfied = createServerFn({ method: "POST" })
  .validator(parseOrderIdOnly)
  .handler(async ({ data }): Promise<HandoverConfirmationOutcome> => {
    const user = await getSessionUser();
    if (user === null) {
      return { ok: false, message: "Your session expired. Please sign in again." };
    }
    return runMutualHandoverConfirmation({
      orderId: data.orderId,
      actorId: user.id,
      requiredRole: "buyer",
    });
  });

export const reportOrderNoShow = createServerFn({ method: "POST" })
  .validator(parseOrderIdOnly)
  .handler(
    async ({
      data,
    }): Promise<
      | { ok: true; alreadySettled: boolean; message: string; order: MarketplaceOrderItem }
      | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (user === null) {
        return { ok: false, message: "Your session expired. Please sign in again." };
      }

      const orderRef = marketplaceOrdersCollection().doc(data.orderId);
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

          const actorRole: "buyer" | "seller" | null =
            order.buyer_id === user.id
              ? "buyer"
              : order.seller_id === user.id
                ? "seller"
                : null;
          if (actorRole === null) {
            throw new Error("Only the buyer or seller of this order can report a no-show.");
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

          // Idempotent retry if the same no-show was already recorded.
          const expectedReason =
            actorRole === "buyer" ? "seller_no_show" : "buyer_no_show";
          if (
            normalizeOrderStatus(order.status) === "cancelled" &&
            order.escrow_status === "refunded" &&
            order.cancellation_reason === expectedReason
          ) {
            return {
              alreadySettled: true,
              message:
                expectedReason === "seller_no_show"
                  ? "Seller No-Show was already recorded and Simulated Escrow was refunded."
                  : "Buyer No-Show was already recorded and Simulated Escrow was refunded.",
              order: mapOrderDocumentToItem(orderRef.id, order, actorRole, counterparty),
            };
          }

          const nowMs = Date.now();
          const windowBounds = resolveAgreedWindowBounds(order);
          const buyerPresence = parseStoredPresence(order.buyer_presence);
          const sellerPresence = parseStoredPresence(order.seller_presence);
          const buyerPresent =
            windowBounds !== null &&
            isPresenceEligibleForWindow(
              buyerPresence,
              windowBounds.startMs,
              windowBounds.endMs,
            );
          const sellerPresent =
            windowBounds !== null &&
            isPresenceEligibleForWindow(
              sellerPresence,
              windowBounds.startMs,
              windowBounds.endMs,
            );

          const evaluation = evaluateNoShowReport({
            status: normalizeOrderStatus(order.status),
            escrowStatus: typeof order.escrow_status === "string" ? order.escrow_status : "held",
            safetyHoldActive: Boolean(order.safety_hold_active || order.safety_hold),
            actorRole,
            windowStartMs: windowBounds?.startMs ?? null,
            buyerPresent,
            sellerPresent,
            nowMs,
          });
          if (!evaluation.ok) {
            throw new Error(evaluation.message);
          }

          const settlementHistory = await recordSettlementHistory(tx, order, {
            status: "escrow_refunded",
            midtransTransactionStatus: "cancel",
            source: "server_escrow_refund",
            note: evaluation.reason === "seller_no_show"
              ? "Seller no-show. Simulated Escrow refunded to the buyer."
              : "Buyer no-show. Simulated Escrow refunded to the buyer.",
            atMs: nowMs,
          });

          let postStrikeSeller = sellerProfile;
          let strikeExpiresMs: number | undefined;
          if (evaluation.strikeParty === "seller" && sellerSnap.exists) {
            const plan = buildPrivateStrikePlan(sellerProfile, {
              strikeId: `order:${orderRef.id}:${evaluation.reason}:seller`,
              orderId: orderRef.id,
              reason: evaluation.strikeReason,
              nowMs,
            });
            postStrikeSeller = plan.nextProfile;
            strikeExpiresMs = plan.strikeExpiresMs;
            if (plan.updatePayload) {
              tx.update(sellerRef, plan.updatePayload);
            }
          } else if (evaluation.strikeParty === "buyer" && buyerSnap.exists) {
            const plan = buildPrivateStrikePlan(buyerProfile, {
              strikeId: `order:${orderRef.id}:${evaluation.reason}:buyer`,
              orderId: orderRef.id,
              reason: evaluation.strikeReason,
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
          const relistOutcome: "active" | "paused" | null = evaluation.forcePauseListing
            ? listing && listing.seller_id === order.seller_id && listing.status === "reserved"
              ? "paused"
              : null
            : decideRelistOutcome({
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

          tx.update(orderRef, {
            settlement_history: settlementHistory,
            ...buildSettlementOrderUpdate({
              reason: evaluation.reason,
              cancelledBy: actorRole,
              strikeParty: evaluation.strikeParty,
              strikeReason: evaluation.strikeReason,
              strikeExpiresMs,
              relistOutcome,
              existingPauseIntervals: order.completion_pause_intervals,
              nowMs,
            }),
          });

          // The absent party receives the private strike — NEVER the reporting party.
          const mapped = mapOrderDocumentToItem(orderRef.id, order, actorRole, counterparty, {
            status: "cancelled",
            escrowStatus: "refunded",
            settlementHistory,
            cancellationReason: evaluation.reason,
            cancelledBy: actorRole,
            relistOutcome,
            resolvedAtMs: nowMs,
          });

          return {
            alreadySettled: false,
            message:
              evaluation.reason === "seller_no_show"
                ? "Seller No-Show recorded after the 15-minute grace period. Simulated Escrow was refunded to the Buyer and the listing was paused."
                : "Buyer No-Show recorded after the 15-minute grace period. Simulated Escrow was refunded to the Buyer and the listing returned to sale if quota allows.",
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
              : "Could not report no-show. Please try again.",
        };
      }
    },
  );

export const closeIncompleteHandoverOrderMeeting = createServerFn({ method: "POST" })
  .validator(parseOrderIdOnly)
  .handler(
    async ({
      data,
    }): Promise<
      | { ok: true; message: string; order: MarketplaceOrderItem }
      | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (user === null) {
        return { ok: false, message: "Your session expired. Please sign in again." };
      }

      const orderRef = marketplaceOrdersCollection().doc(data.orderId);
      try {
        const outcome = await getAdminFirestore().runTransaction(async (tx) => {
          const orderSnap = await tx.get(orderRef);
          if (!orderSnap.exists) throw new Error("Order not found.");
          const order = orderSnap.data() as Partial<MarketplaceOrderDocument>;
          if (
            !order.listing_snapshot ||
            typeof order.buyer_id !== "string" ||
            typeof order.seller_id !== "string"
          ) {
            throw new Error("Order data is incomplete.");
          }

          const actorRole: "buyer" | "seller" | null =
            order.buyer_id === user.id
              ? "buyer"
              : order.seller_id === user.id
                ? "seller"
                : null;
          if (actorRole === null) {
            throw new Error("Only the buyer or seller of this order can end an incomplete meeting.");
          }
          if (order.safety_hold_active || order.safety_hold) {
            throw new Error("This order is under a Safety Hold.");
          }
          if (normalizeOrderStatus(order.status) !== "handover_scheduled" || order.escrow_status !== "held") {
            throw new Error("This order is not in an active scheduled handover.");
          }
          if (
            !hasSingleUnmatchedDeclaration(
              order.buyer_handover_confirmed_at_ms,
              order.seller_handover_confirmed_at_ms,
            )
          ) {
            throw new Error(
              "An incomplete meeting requires exactly one handover declaration recorded.",
            );
          }

          const counterpartyId =
            actorRole === "buyer" ? order.seller_id : order.buyer_id;
          const counterpartySnap = await tx.get(memberProfileRef(counterpartyId));
          const counterparty = counterpartySnap.data() as MemberProfile | undefined;

          const nowMs = Date.now();
          const closedAtMs =
            typeof order.meeting_closed_at_ms === "number" &&
            Number.isFinite(order.meeting_closed_at_ms)
              ? order.meeting_closed_at_ms
              : nowMs;

          if (order.meeting_closed_at_ms == null) {
            tx.update(orderRef, {
              meeting_closed_at_ms: closedAtMs,
              updated_at: FieldValue.serverTimestamp(),
            });
          }

          const meetingNumber =
            typeof order.meeting_number === "number" && order.meeting_number >= 1
              ? Math.floor(order.meeting_number)
              : 1;

          return {
            message:
              meetingNumber < MAX_HANDOVER_MEETINGS
                ? "Incomplete meeting closed. The recorded declaration is preserved as evidence with Simulated Escrow held. Remote confirmations can no longer complete this meeting — arrange one repeat meeting or open an Active Dispute."
                : "Incomplete repeat meeting closed. The recorded declaration is preserved as evidence with Simulated Escrow held. No second repeat is permitted — open an Active Dispute for Admin resolution.",
            order: mapOrderDocumentToItem(orderRef.id, order, actorRole, counterparty, {
              meetingClosedAtMs: closedAtMs,
            }),
          };
        });

        return { ok: true, ...outcome };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Could not close incomplete meeting. Please try again.",
        };
      }
    },
  );

type ProposeRepeatInput = {
  orderId: string;
  windows: HandoverWindowInput[];
};

function parseProposeRepeatInput(raw: unknown): ProposeRepeatInput {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("Invalid repeat proposal input.");
  }
  const data = raw as Record<string, unknown>;
  const { orderId } = parseOrderIdOnly({ orderId: data.orderId });
  if (!Array.isArray(data.windows) || data.windows.length < 2) {
    throw new Error("Provide at least 2 future 30-minute WIB windows for the repeat meeting.");
  }
  const windows: HandoverWindowInput[] = [];
  for (const item of data.windows) {
    if (typeof item !== "object" || item === null) {
      throw new Error("Invalid repeat handover window.");
    }
    const entry = item as Record<string, unknown>;
    if (typeof entry.date !== "string" || typeof entry.startTime !== "string") {
      throw new Error("Each repeat window requires a WIB date and start time.");
    }
    windows.push({ date: entry.date.trim(), startTime: entry.startTime.trim() });
  }
  return { orderId, windows };
}

export const proposeHandoverRepeatMeeting = createServerFn({ method: "POST" })
  .validator(parseProposeRepeatInput)
  .handler(
    async ({
      data,
    }): Promise<
      | { ok: true; message: string; order: MarketplaceOrderItem }
      | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (user === null) {
        return { ok: false, message: "Your session expired. Please sign in again." };
      }

      const orderRef = marketplaceOrdersCollection().doc(data.orderId);
      try {
        const outcome = await getAdminFirestore().runTransaction(async (tx) => {
          const orderSnap = await tx.get(orderRef);
          if (!orderSnap.exists) throw new Error("Order not found.");
          const order = orderSnap.data() as Partial<MarketplaceOrderDocument>;
          if (
            !order.listing_snapshot ||
            typeof order.buyer_id !== "string" ||
            typeof order.seller_id !== "string"
          ) {
            throw new Error("Order data is incomplete.");
          }
          if (order.seller_id !== user.id) {
            throw new Error("Only the seller of this order can propose a repeat handover meeting.");
          }

          const buyerSnap = await tx.get(memberProfileRef(order.buyer_id));
          const buyer = buyerSnap.data() as MemberProfile | undefined;

          const nowMs = Date.now();
          const meetingNumber =
            typeof order.meeting_number === "number" && order.meeting_number >= 1
              ? Math.floor(order.meeting_number)
              : 1;
          if (meetingNumber >= MAX_HANDOVER_MEETINGS) {
            throw new Error(
              "Only one repeat meeting is allowed after an incomplete handover. Open an Active Dispute for Admin resolution instead.",
            );
          }

          const windowBounds = resolveAgreedWindowBounds(order);
          const existingRepeat = parseStoredRepeatProposal(order.repeat_proposal);
          const eligible = canProposeRepeatMeeting({
            status: normalizeOrderStatus(order.status),
            escrowStatus: typeof order.escrow_status === "string" ? order.escrow_status : "held",
            safetyHoldActive: Boolean(order.safety_hold_active || order.safety_hold),
            meetingNumber,
            meetingClosedAtMs: order.meeting_closed_at_ms,
            windowEndMs: windowBounds?.endMs ?? null,
            buyerConfirmedAtMs: order.buyer_handover_confirmed_at_ms,
            sellerConfirmedAtMs: order.seller_handover_confirmed_at_ms,
            repeatProposalStatus: existingRepeat?.status ?? null,
            nowMs,
          });
          if (!eligible) {
            throw new Error(
              "A repeat meeting can only be proposed after meeting #1 ends with a single unmatched declaration.",
            );
          }

          const snapshot = buildLifecycleSnapshot(order, nowMs);
          if (evaluateOrderExpiry(snapshot, nowMs) !== null) {
            throw new Error(
              "This order passed its handover completion deadline and cannot arrange a repeat meeting.",
            );
          }

          const completionClock = computeCompletionClock(snapshot, nowMs);
          const pointKind: HandoverPointKind =
            order.handover_point_kind === "front_gate" ? "front_gate" : "public";
          const buyerTier = resolveMemberTier(buyer, nowMs);

          // Validate repeat windows inside 07:00-22:00 WIB & remaining 7-day completion allowance.
          const validation = validateScheduleProposal({
            checkoutMs: snapshot.checkoutMs,
            nowMs,
            pointKind,
            publicAndWellLit: Boolean(order.handover_point_public_well_lit),
            frontGateOptIn: Boolean(order.front_gate_opt_in),
            buyerTier,
            windows: data.windows,
          });

          // Note: validateScheduleProposal checks the 4h initial proposal deadline, which doesn't apply to a repeat!
          // Re-validate each repeat window directly against future time, Handover Hours, evening well-lit rules, and effectiveCompletionDeadlineMs.
          const parsedWindows = validation.ok
            ? validation.windows
            : data.windows.map((w, idx) => {
                const startMs = Date.parse(`${w.date}T${w.startTime}:00+07:00`);
                const endMs = startMs + 30 * 60 * 1000;
                const startMin = Number(w.startTime.slice(0, 2)) * 60 + Number(w.startTime.slice(3, 5));
                const endHour = String(Math.floor((startMin + 30) / 60)).padStart(2, "0");
                const endMin = String((startMin + 30) % 60).padStart(2, "0");
                if (
                  !Number.isFinite(startMs) ||
                  startMin < 7 * 60 ||
                  startMin + 30 > 22 * 60
                ) {
                  throw new Error("Repeat windows must be 30-minute slots within 07:00–22:00 WIB.");
                }
                if (startMs <= nowMs) {
                  throw new Error("Repeat windows must be in the future.");
                }
                if (endMs > completionClock.effectiveDeadlineMs) {
                  throw new Error(
                    "Repeat windows must finish within the original 7-day handover completion allowance.",
                  );
                }
                if (startMin >= 18 * 60 && pointKind === "front_gate") {
                  throw new Error("Evening repeat windows (18:00+ WIB) cannot use a seller front gate.");
                }
                if (startMin >= 18 * 60 && !order.handover_point_public_well_lit) {
                  throw new Error("Evening repeat windows (18:00+ WIB) require a public, well-lit Handover Point.");
                }
                return {
                  id: `repeat-${idx + 1}-${w.date}-${w.startTime.replace(":", "")}`,
                  date: w.date,
                  startTime: w.startTime,
                  endTime: `${endHour}:${endMin}`,
                  startMs,
                  endMs,
                };
              });

          const uniqueKeys = new Set(parsedWindows.map((w) => `${w.date}|${w.startTime}`));
          if (uniqueKeys.size < 2) {
            throw new Error("Provide at least 2 distinct future 30-minute WIB windows for the repeat meeting.");
          }

          const repeatProposalDoc = {
            windows: parsedWindows.map(serializeWindowForDoc),
            proposed_at_ms: nowMs,
            proposed_by: user.id,
            status: "pending" as const,
            accepted_at_ms: null,
            accepted_window_id: null,
          };
          const closedAtMs =
            typeof order.meeting_closed_at_ms === "number"
              ? order.meeting_closed_at_ms
              : nowMs;

          tx.update(orderRef, {
            meeting_closed_at_ms: closedAtMs,
            repeat_proposal: repeatProposalDoc,
            updated_at: FieldValue.serverTimestamp(),
          });

          return {
            message:
              "Repeat handover windows sent to the Buyer. Once accepted, meeting #2 will require fresh 10 m presence checks and matching confirmations from both parties.",
            order: mapOrderDocumentToItem(orderRef.id, order, "seller", buyer, {
              meetingClosedAtMs: closedAtMs,
              repeatProposal: {
                windows: parsedWindows,
                proposedAtMs: nowMs,
                proposedBy: user.id,
                status: "pending",
                acceptedAtMs: null,
                acceptedWindowId: null,
              },
            }),
          };
        });

        return { ok: true, ...outcome };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Could not propose a repeat handover meeting. Please try again.",
        };
      }
    },
  );

type AcceptRepeatInput = {
  orderId: string;
  windowId: string;
};

function parseAcceptRepeatInput(raw: unknown): AcceptRepeatInput {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("Invalid repeat acceptance input.");
  }
  const data = raw as Record<string, unknown>;
  const { orderId } = parseOrderIdOnly({ orderId: data.orderId });
  if (typeof data.windowId !== "string" || data.windowId.trim() === "") {
    throw new Error("Choose one of the Seller's proposed repeat windows.");
  }
  return { orderId, windowId: data.windowId.trim() };
}

export const acceptHandoverRepeatMeeting = createServerFn({ method: "POST" })
  .validator(parseAcceptRepeatInput)
  .handler(
    async ({
      data,
    }): Promise<
      | { ok: true; message: string; order: MarketplaceOrderItem }
      | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (user === null) {
        return { ok: false, message: "Your session expired. Please sign in again." };
      }

      const orderRef = marketplaceOrdersCollection().doc(data.orderId);
      try {
        const outcome = await getAdminFirestore().runTransaction(async (tx) => {
          const orderSnap = await tx.get(orderRef);
          if (!orderSnap.exists) throw new Error("Order not found.");
          const order = orderSnap.data() as Partial<MarketplaceOrderDocument>;
          if (
            !order.listing_snapshot ||
            typeof order.buyer_id !== "string" ||
            typeof order.seller_id !== "string"
          ) {
            throw new Error("Order data is incomplete.");
          }
          if (order.buyer_id !== user.id) {
            throw new Error("Only the buyer of this order can accept a repeat handover window.");
          }
          if (order.safety_hold_active || order.safety_hold) {
            throw new Error("This order is under a Safety Hold.");
          }
          if (normalizeOrderStatus(order.status) !== "handover_scheduled" || order.escrow_status !== "held") {
            throw new Error("This order is no longer eligible for a repeat meeting.");
          }

          const meetingNumber =
            typeof order.meeting_number === "number" && order.meeting_number >= 1
              ? Math.floor(order.meeting_number)
              : 1;
          if (meetingNumber >= MAX_HANDOVER_MEETINGS) {
            throw new Error("This order already used its one permitted repeat meeting.");
          }

          const repeatProposal = parseStoredRepeatProposal(order.repeat_proposal);
          if (!repeatProposal || repeatProposal.status !== "pending") {
            throw new Error("There is no pending repeat meeting proposal to accept.");
          }
          const chosen = repeatProposal.windows.find((w) => w.id === data.windowId);
          if (!chosen) {
            throw new Error("Selected repeat window was not found.");
          }

          const nowMs = Date.now();
          if (chosen.startMs <= nowMs) {
            throw new Error("The selected repeat window has already started. Ask the Seller for a future slot.");
          }
          const snapshot = buildLifecycleSnapshot(order, nowMs);
          const completionClock = computeCompletionClock(snapshot, nowMs);
          if (chosen.endMs > completionClock.effectiveDeadlineMs) {
            throw new Error("The selected repeat window exceeds the 7-day handover completion allowance.");
          }

          const sellerSnap = await tx.get(memberProfileRef(order.seller_id));
          const seller = sellerSnap.data() as MemberProfile | undefined;

          const nextAgreedDoc = {
            window: serializeWindowForDoc(chosen),
            agreed_at_ms: nowMs,
            agreed_by: "buyer_accepted_repeat" as const,
            buyer_agreed_at_ms: nowMs,
            seller_approved_at_ms: repeatProposal.proposedAtMs,
          };
          const acceptedRepeatDoc = {
            windows: repeatProposal.windows.map(serializeWindowForDoc),
            proposed_at_ms: repeatProposal.proposedAtMs,
            proposed_by: repeatProposal.proposedBy,
            status: "accepted" as const,
            accepted_at_ms: nowMs,
            accepted_window_id: chosen.id,
          };

          // Advance to meeting #2 and CLEAR meeting #1's presence & active declarations
          // (meeting #1's evidence stays preserved in `confirmation_evidence`, never combined across meetings!).
          tx.update(orderRef, {
            meeting_number: MAX_HANDOVER_MEETINGS,
            meeting_closed_at_ms: null,
            handover_time: chosen.startTime,
            handover_start_ms: chosen.startMs,
            handover_end_ms: chosen.endMs,
            agreed_schedule: nextAgreedDoc,
            repeat_proposal: acceptedRepeatDoc,
            buyer_presence: null,
            seller_presence: null,
            buyer_handover_confirmed_at_ms: null,
            seller_handover_confirmed_at_ms: null,
            buyer_satisfied: false,
            updated_at: FieldValue.serverTimestamp(),
          });

          return {
            message:
              "Repeat handover scheduled (Meeting #2 — final permitted repeat). Both parties must complete fresh 10 m presence checks and fresh matching confirmations at this meeting.",
            order: mapOrderDocumentToItem(orderRef.id, order, "buyer", seller, {
              meetingNumber: MAX_HANDOVER_MEETINGS,
              meetingClosedAtMs: null,
              handoverDate: chosen.date,
              handoverTime: chosen.startTime,
              handoverEndTime: chosen.endTime,
              handoverStartMs: chosen.startMs,
              handoverEndMs: chosen.endMs,
              buyerPresence: null,
              sellerPresence: null,
              buyerHandoverConfirmedAtMs: null,
              sellerHandoverConfirmedAtMs: null,
              buyerSatisfied: false,
              agreedSchedule: {
                window: chosen,
                agreedAtMs: nowMs,
                agreedBy: "buyer_accepted_repeat",
                buyerAgreedAtMs: nowMs,
                sellerApprovedAtMs: repeatProposal.proposedAtMs,
              },
              repeatProposal: {
                ...repeatProposal,
                status: "accepted",
                acceptedAtMs: nowMs,
                acceptedWindowId: chosen.id,
              },
            }),
          };
        });

        return { ok: true, ...outcome };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Could not accept repeat handover window. Please try again.",
        };
      }
    },
  );

type OpenIncompleteDisputeInput = {
  orderId: string;
  note: string;
};

function parseOpenIncompleteDisputeInput(raw: unknown): OpenIncompleteDisputeInput {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("Invalid dispute case input.");
  }
  const data = raw as Record<string, unknown>;
  const { orderId } = parseOrderIdOnly({ orderId: data.orderId });
  const note =
    typeof data.note === "string" && data.note.trim().length > 0
      ? data.note.trim().slice(0, 600)
      : "Incomplete handover meeting — only one confirmation was recorded. Submitted for Admin review with Escrow held.";
  return { orderId, note };
}

export const openIncompleteHandoverDispute = createServerFn({ method: "POST" })
  .validator(parseOpenIncompleteDisputeInput)
  .handler(
    async ({
      data,
    }): Promise<
      | { ok: true; alreadyOpened: boolean; message: string; order: MarketplaceOrderItem }
      | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (user === null) {
        return { ok: false, message: "Your session expired. Please sign in again." };
      }

      const orderRef = marketplaceOrdersCollection().doc(data.orderId);
      const caseRef = disputeCasesCollection().doc(data.orderId);
      try {
        const outcome = await getAdminFirestore().runTransaction(async (tx) => {
          const [orderSnap, caseSnap] = await Promise.all([
            tx.get(orderRef),
            tx.get(caseRef),
          ]);
          if (!orderSnap.exists) throw new Error("Order not found.");
          const order = orderSnap.data() as Partial<MarketplaceOrderDocument>;
          if (
            !order.listing_snapshot ||
            typeof order.buyer_id !== "string" ||
            typeof order.seller_id !== "string" ||
            typeof order.listing_id !== "string"
          ) {
            throw new Error("Order data is incomplete.");
          }

          const actorRole: "buyer" | "seller" | null =
            order.buyer_id === user.id
              ? "buyer"
              : order.seller_id === user.id
                ? "seller"
                : null;
          if (actorRole === null) {
            throw new Error("Only the buyer or seller of this order can open an Active Dispute.");
          }

          const counterpartyId =
            actorRole === "buyer" ? order.seller_id : order.buyer_id;
          const counterpartySnap = await tx.get(memberProfileRef(counterpartyId));
          const counterparty = counterpartySnap.data() as MemberProfile | undefined;

          // Idempotent retry: opening or retrying a case NEVER settles, releases, or refunds Escrow.
          if (
            normalizeOrderStatus(order.status) === "under_review" &&
            order.dispute_case_type === "incomplete_handover"
          ) {
            return {
              alreadyOpened: true,
              message:
                "An Active Dispute case is already open for Admin review. Simulated Escrow remains held until an Admin records a decision.",
              order: mapOrderDocumentToItem(orderRef.id, order, actorRole, counterparty),
            };
          }

          const evidenceItems = parseStoredConfirmationEvidence(order.confirmation_evidence);
          const eligible = canOpenIncompleteMeetingDispute({
            status: normalizeOrderStatus(order.status),
            escrowStatus: typeof order.escrow_status === "string" ? order.escrow_status : "held",
            safetyHoldActive: Boolean(order.safety_hold_active || order.safety_hold),
            evidenceCount: evidenceItems.length,
            buyerConfirmedAtMs: order.buyer_handover_confirmed_at_ms,
            sellerConfirmedAtMs: order.seller_handover_confirmed_at_ms,
          });
          if (!eligible) {
            throw new Error(
              "An incomplete-handover Active Dispute can only be opened when at least one handover declaration is preserved as evidence and Escrow is held.",
            );
          }

          const nowMs = Date.now();
          const meetingNumber =
            typeof order.meeting_number === "number" && order.meeting_number >= 1
              ? Math.floor(order.meeting_number)
              : 1;
          const closedAtMs =
            typeof order.meeting_closed_at_ms === "number"
              ? order.meeting_closed_at_ms
              : nowMs;
          const nextPauseIntervals = appendOpenPauseInterval(
            order.completion_pause_intervals,
            "active_dispute",
            nowMs,
          );

          // Preserve evidence even if the order had a single active confirmation before evidence array existed.
          const preservedDocs: HandoverConfirmationEvidenceDocument[] =
            Array.isArray(order.confirmation_evidence) &&
            order.confirmation_evidence.length > 0
              ? order.confirmation_evidence
              : order.buyer_handover_confirmed_at_ms
                ? [
                    {
                      meeting_number: meetingNumber,
                      party: "buyer",
                      confirmed_at_ms: order.buyer_handover_confirmed_at_ms,
                      buyer_presence: order.buyer_presence ?? null,
                      seller_presence: order.seller_presence ?? null,
                    },
                  ]
                : order.seller_handover_confirmed_at_ms
                  ? [
                      {
                        meeting_number: meetingNumber,
                        party: "seller",
                        confirmed_at_ms: order.seller_handover_confirmed_at_ms,
                        buyer_presence: order.buyer_presence ?? null,
                        seller_presence: order.seller_presence ?? null,
                      },
                    ]
                  : [];

          const stamp = FieldValue.serverTimestamp();
          tx.update(orderRef, {
            status: "under_review",
            escrow_status: "held",
            dispute_reason: "Incomplete handover confirmation",
            dispute_note: data.note,
            dispute_case_type: "incomplete_handover",
            dispute_opened_by: actorRole,
            meeting_closed_at_ms: closedAtMs,
            confirmation_evidence: preservedDocs,
            completion_pause_intervals: nextPauseIntervals,
            disputed_at: stamp,
            updated_at: stamp,
          });

          if (!caseSnap.exists) {
            tx.set(caseRef, {
              case_id: orderRef.id,
              order_id: orderRef.id,
              listing_id: order.listing_id,
              listing_title: order.listing_snapshot.title,
              price_idr: order.listing_snapshot.price_idr,
              buyer_id: order.buyer_id,
              seller_id: order.seller_id,
              case_type: "incomplete_handover",
              status: "open",
              escrow_status: "held",
              opened_by_id: user.id,
              opened_by_role: actorRole,
              note: data.note,
              meeting_number: meetingNumber,
              confirmation_evidence: preservedDocs,
              opened_at_ms: nowMs,
              created_at: stamp,
              updated_at: stamp,
            });
          }

          const mapped = mapOrderDocumentToItem(
            orderRef.id,
            {
              ...order,
              completion_pause_intervals: nextPauseIntervals,
              confirmation_evidence: preservedDocs,
            },
            actorRole,
            counterparty,
            {
              status: "under_review",
              escrowStatus: "held",
              disputeReason: "Incomplete handover confirmation",
              disputeNote: data.note,
              disputeCaseType: "incomplete_handover",
              disputeOpenedBy: actorRole,
              meetingClosedAtMs: closedAtMs,
              disputedAtMs: nowMs,
              completionClockPaused: true,
            },
          );

          return {
            alreadyOpened: false,
            message:
              "Active Dispute case opened for Admin review. Simulated Escrow remains held and the 7-day completion clock is paused until an Admin resolves the case.",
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
              : "Could not open an Active Dispute case. Please try again.",
        };
      }
    },
  );

export const listOpenAdminDisputeCases = createServerFn({ method: "GET" }).handler(
  async (): Promise<
    | { ok: true; cases: AdminDisputeCaseSummary[] }
    | { ok: false; message: string }
  > => {
    const user = await getSessionUser();
    if (user === null) {
      return { ok: false, message: "Sign in as an Admin to view dispute cases." };
    }
    const adminProfileSnap = await memberProfileRef(user.id).get();
    const adminProfile = adminProfileSnap.data() as MemberProfile | undefined;
    if (!adminProfile?.is_admin || adminProfile.is_restricted) {
      return { ok: false, message: "Admin access is required." };
    }

    const snap = await disputeCasesCollection().where("status", "==", "open").get();
    if (snap.empty) return { ok: true, cases: [] };

    const docs = snap.docs.map((d) => d.data() as Partial<AdminDisputeCaseDocument>);
    const memberIds = Array.from(
      new Set(
        docs.flatMap((d) => [d.buyer_id, d.seller_id]).filter((id): id is string => typeof id === "string"),
      ),
    );
    const profileMap = new Map<string, string>();
    if (memberIds.length > 0) {
      const snaps = await getAdminFirestore().getAll(
        ...memberIds.map((id) => memberProfileRef(id)),
      );
      for (const pSnap of snaps) {
        if (!pSnap.exists) continue;
        const p = pSnap.data() as MemberProfile;
        const name = [p.public_first_name, p.public_last_initial].filter(Boolean).join(" ") || "Member";
        profileMap.set(pSnap.id, name);
      }
    }

    const cases: AdminDisputeCaseSummary[] = docs
      .filter((d) => typeof d.order_id === "string" && typeof d.buyer_id === "string" && typeof d.seller_id === "string")
      .map((d) => ({
        caseId: d.case_id ?? d.order_id!,
        orderId: d.order_id!,
        listingId: d.listing_id ?? "",
        listingTitle: d.listing_title ?? "Order",
        priceIdr: typeof d.price_idr === "number" ? d.price_idr : 0,
        buyerId: d.buyer_id!,
        sellerId: d.seller_id!,
        buyerName: profileMap.get(d.buyer_id!) ?? "Buyer",
        sellerName: profileMap.get(d.seller_id!) ?? "Seller",
        caseType: "incomplete_handover" as const,
        status: "open" as const,
        escrowStatus: d.escrow_status ?? "held",
        openedByRole: (d.opened_by_role === "seller" ? "seller" : "buyer") as "buyer" | "seller",
        note: typeof d.note === "string" ? d.note : "",
        meetingNumber: typeof d.meeting_number === "number" ? d.meeting_number : 1,
        evidenceCount: Array.isArray(d.confirmation_evidence) ? d.confirmation_evidence.length : 0,
        openedAtMs: typeof d.opened_at_ms === "number" ? d.opened_at_ms : Date.now(),
      }))
      .sort((a, b) => b.openedAtMs - a.openedAtMs);

    return { ok: true, cases };
  },
);

async function runSubmitMaterialMismatch(
  data: SubmitComplaintInput,
): Promise<{ ok: true; order: MarketplaceOrderItem } | { ok: false; message: string }> {
  const user = await getSessionUser();
  if (user === null) {
    return { ok: false, message: "Sesi login berakhir. Silakan masuk kembali." };
  }

  const db = getAdminFirestore();
  const orderRef = marketplaceOrdersCollection().doc(data.orderId);
  try {
    const updatedOrder = await db.runTransaction(async (transaction) => {
      const orderSnap = await transaction.get(orderRef);
      if (!orderSnap.exists) {
        throw new Error("Pesanan tidak ditemukan.");
      }
      const order = orderSnap.data() as Partial<MarketplaceOrderDocument>;
      if (order.buyer_id !== user.id) {
        throw new Error("Hanya pembeli pesanan ini yang dapat mengajukan komplain.");
      }
      if (order.safety_hold_active || order.safety_hold) {
        throw new Error("Pesanan sedang dalam Safety Hold. Tunggu peninjauan tim Jualokal.");
      }
      if (order.buyer_satisfied || order.buyer_handover_confirmed_at_ms) {
        throw new Error("You already confirmed inspection and acceptance of this item.");
      }
      if (normalizeOrderStatus(order.status) !== "handover_scheduled") {
        throw new Error("Komplain hanya dapat diajukan saat status COD dijadwalkan.");
      }
      if (!order.listing_snapshot || typeof order.seller_id !== "string") {
        throw new Error("Data pesanan tidak lengkap.");
      }

      const sellerRef = memberProfileRef(order.seller_id);
      const photoRefs = data.photoIds.map((id) => db.collection("photos").doc(id));
      const [sellerSnap, ...photoSnaps] = await Promise.all([
        transaction.get(sellerRef),
        ...photoRefs.map((ref) => transaction.get(ref)),
      ]);
      for (const photoSnap of photoSnaps) {
        if (
          !photoSnap.exists ||
          photoSnap.get("owner") !== user.id ||
          photoSnap.get("purpose") !== "complaint" ||
          photoSnap.get("state") !== "draft" ||
          photoSnap.get("removing")
        ) {
          throw new Error("Pilih foto bukti yang diunggah dari akun Anda.");
        }
      }

      const seller = sellerSnap.data() as MemberProfile | undefined;
      const nowMs = Date.now();
      const intervals = appendOpenPauseInterval(order.completion_pause_intervals, "active_dispute", nowMs);
      const disputePhotoUrls = [
        ...data.photoIds.map(photoUrl),
        ...data.photoDataUrls,
      ].slice(0, MAX_PHOTOS);
      const nextSettlementHistory = appendSettlementEntry(order.settlement_history, {
        status: "escrow_held",
        midtransTransactionStatus: "settlement",
        source: "server_webhook_sandbox",
        note: `Klaim Material Mismatch (${data.reason}) diajukan dengan ${disputePhotoUrls.length} foto bukti; Escrow ditahan.`,
        atMs: nowMs,
      });

      for (const photoSnap of photoSnaps) {
        transaction.update(photoSnap.ref, {
          state: "complaint",
          orderId: orderRef.id,
          draftListingId: FieldValue.delete(),
        });
      }

      transaction.update(orderRef, {
        status: "disputed",
        escrow_status: "held",
        dispute_reason: data.reason,
        dispute_note: data.note,
        dispute_photo_ids: data.photoIds,
        dispute_photo_urls: disputePhotoUrls,
        dispute_photo_url: disputePhotoUrls[0] ?? null,
        settlement_history: nextSettlementHistory,
        completion_pause_intervals: intervals,
        disputed_at: FieldValue.serverTimestamp(),
        updated_at: FieldValue.serverTimestamp(),
      });

      if (sellerSnap.exists && seller) {
        // Member Tier Reset: an Active Dispute drops Trusted Member back to
        // Verified Member (preserving verified identity) and resets progress.
        transaction.update(sellerRef, {
          has_tier_blocker: true,
          qualifying_partner_ids: [],
          member_tier: deriveMemberTier({
            identityVerified: isIdentityVerifiedStatus(
              seller.identity_verification_status,
            ),
            qualifyingPartnerCount: 0,
            hasBlocker: true,
          }),
          updated_at: FieldValue.serverTimestamp(),
        });
      }

      return mapOrderDocumentToItem(orderRef.id, { ...order, completion_pause_intervals: intervals }, "buyer", seller, {
        completionClockPaused: true,
        status: "disputed",
        escrowStatus: "held",
        disputeReason: data.reason,
        disputeNote: data.note,
        disputePhotoIds: data.photoIds,
        disputePhotoUrls,
        disputePhotoUrl: disputePhotoUrls[0] ?? null,
        settlementHistory: nextSettlementHistory,
        disputedAtMs: nowMs,
      });
    });

    return { ok: true, order: updatedOrder };
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error
          ? error.message
          : "Komplain gagal dikirim. Coba lagi.",
    };
  }
}

export const submitMaterialMismatch = createServerFn({ method: "POST" })
  .validator(parseSubmitComplaintInput)
  .handler(({ data }) => runSubmitMaterialMismatch(data));

export const submitOrderComplaint = createServerFn({ method: "POST" })
  .validator(parseSubmitComplaintInput)
  .handler(({ data }) => runSubmitMaterialMismatch(data));

export const approveOrderRefund = createServerFn({ method: "POST" })
  .validator(parseOrderIdOnly)
  .handler(
    async ({
      data,
    }): Promise<
      { ok: true; order: MarketplaceOrderItem } | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (user === null) {
        return { ok: false, message: "Sesi login berakhir. Silakan masuk kembali." };
      }

      const orderRef = marketplaceOrdersCollection().doc(data.orderId);
      try {
        const updatedOrder = await getAdminFirestore().runTransaction(async (transaction) => {
          const orderSnap = await transaction.get(orderRef);
          if (!orderSnap.exists) {
            throw new Error("Pesanan tidak ditemukan.");
          }
          const order = orderSnap.data() as Partial<MarketplaceOrderDocument>;
          if (order.seller_id !== user.id) {
            throw new Error("Hanya Seller pesanan ini yang dapat menyetujui refund.");
          }
          if (order.safety_hold_active || order.safety_hold) {
            throw new Error("Pesanan sedang dalam Safety Hold. Tunggu penyelesaian tim Jualokal.");
          }
          if (normalizeOrderStatus(order.status) !== "disputed") {
            throw new Error("Refund hanya dapat disetujui untuk pesanan berstatus komplain.");
          }
          if (
            !order.listing_snapshot ||
            typeof order.buyer_id !== "string" ||
            typeof order.listing_id !== "string"
          ) {
            throw new Error("Data pesanan tidak lengkap.");
          }

          const buyerRef = memberProfileRef(order.buyer_id);
          const sellerRef = memberProfileRef(order.seller_id);
          const listingRef = sellerListingsCollection().doc(order.listing_id);
          const [buyerSnap, sellerSnap, listingSnap] = await Promise.all([
            transaction.get(buyerRef),
            transaction.get(sellerRef),
            transaction.get(listingRef),
          ]);

          const relistStatus =
            order.dispute_reason === "Diduga barang palsu/tiruan" || order.dispute_reason === "suspected-counterfeit"
              ? "removed"
              : "paused";
          const buyer = buyerSnap.data() as MemberProfile | undefined;
          const seller = sellerSnap.data() as MemberProfile | undefined;
          const nowMs = Date.now();
          const intervals = closeOpenPauseIntervals(order.completion_pause_intervals, nowMs, "active_dispute");
          const nextSettlementHistory = await recordSettlementHistory(transaction, order, {
            status: "escrow_refunded",
            midtransTransactionStatus: "cancel",
            source: "server_escrow_refund",
            note: "Seller menyetujui refund atas komplain; dana Escrow dikembalikan ke Buyer.",
            atMs: nowMs,
          });

          transaction.update(orderRef, {
            status: "refunded",
            escrow_status: "refunded",
            settlement_history: nextSettlementHistory,
            completion_pause_intervals: intervals,
            resolved_at: FieldValue.serverTimestamp(),
            updated_at: FieldValue.serverTimestamp(),
          });
          if (sellerSnap.exists && seller?.has_tier_blocker) {
            transaction.update(sellerRef, {
              has_tier_blocker: false,
              updated_at: FieldValue.serverTimestamp(),
            });
          }

          if (listingSnap.exists) {
            transaction.update(listingRef, {
              status: relistStatus,
              updated_at: FieldValue.serverTimestamp(),
            });
          }

          return mapOrderDocumentToItem(orderRef.id, { ...order, completion_pause_intervals: intervals }, "seller", buyer, {
            status: "refunded",
            escrowStatus: "refunded",
            settlementHistory: nextSettlementHistory,
            resolvedAtMs: nowMs,
          });
        });

        return { ok: true, order: updatedOrder };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Refund gagal diproses. Coba lagi.",
        };
      }
    },
  );

export const escalateOrderDispute = createServerFn({ method: "POST" })
  .validator(parseOrderIdOnly)
  .handler(
    async ({
      data,
    }): Promise<
      { ok: true; order: MarketplaceOrderItem } | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (user === null) {
        return { ok: false, message: "Sesi login berakhir. Silakan masuk kembali." };
      }

      const orderRef = marketplaceOrdersCollection().doc(data.orderId);
      try {
        const updatedOrder = await getAdminFirestore().runTransaction(async (transaction) => {
          const orderSnap = await transaction.get(orderRef);
          if (!orderSnap.exists) {
            throw new Error("Pesanan tidak ditemukan.");
          }
          const order = orderSnap.data() as Partial<MarketplaceOrderDocument>;
          if (order.seller_id !== user.id) {
            throw new Error("Hanya Seller pesanan ini yang dapat mengeskalasi komplain.");
          }
          if (order.safety_hold_active || order.safety_hold) {
            throw new Error("Pesanan sudah berada dalam Safety Hold untuk ditinjau tim Jualokal.");
          }
          if (normalizeOrderStatus(order.status) !== "disputed") {
            throw new Error("Hanya pesanan berstatus komplain yang dapat dieskalasi ke Admin.");
          }
          if (!order.listing_snapshot || typeof order.buyer_id !== "string") {
            throw new Error("Data pesanan tidak lengkap.");
          }

          const buyerSnap = await transaction.get(memberProfileRef(order.buyer_id));
          const buyer = buyerSnap.data() as MemberProfile | undefined;

          transaction.update(orderRef, {
            status: "under_review",
            escrow_status: "held",
            updated_at: FieldValue.serverTimestamp(),
          });

          return mapOrderDocumentToItem(orderRef.id, order, "seller", buyer, {
            status: "under_review",
            escrowStatus: "held",
          });
        });

        return { ok: true, order: updatedOrder };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Eskalasi komplain gagal diproses. Coba lagi.",
        };
      }
    },
  );

export type AdminDisputeItem = {
  orderId: string;
  listingId: string;
  listingTitle: string;
  priceIdr: number;
  buyerId: string;
  buyerPublicIdentity: string;
  sellerId: string;
  sellerPublicIdentity: string;
  status: OrderStatus;
  escrowStatus: EscrowStatus;
  safetyHold: boolean;
  midtransOrderId: string | null;
  disputeReason: string | null;
  disputeNote: string | null;
  disputePhotoUrls: string[];
  disputedAtMs: number | null;
  createdAtMs: number;
};

type AdminResolveDisputeInput = {
  orderId: string;
  decision: DisputeResolutionDecision;
  reason: string;
};

function parseAdminResolveDisputeInput(input: unknown): AdminResolveDisputeInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Keputusan mediasi tidak valid.");
  }
  const data = input as Record<string, unknown>;
  const { orderId } = parseOrderIdOnly(data);
  if (data.decision !== "refund_buyer" && data.decision !== "release_seller") {
    throw new Error("Pilih keputusan refund_buyer atau release_seller.");
  }
  const reason = typeof data.reason === "string" ? data.reason.trim() : "";
  if (reason.length < 5 || reason.length > 600) {
    throw new Error("Alasan keputusan Admin wajib diisi (5 hingga 600 karakter).");
  }
  return { orderId, decision: data.decision, reason };
}

export const listAdminDisputes = createServerFn({ method: "GET" }).handler(
  async (): Promise<
    { ok: true; disputes: AdminDisputeItem[] } | { ok: false; message: string }
  > => {
    const user = await getSessionUser();
    if (user === null) return { ok: false, message: "Sign in required." };

    const adminSnap = await memberProfileRef(user.id).get();
    const adminProfile = adminSnap.data() as MemberProfile | undefined;
    if (!adminProfile || adminProfile.is_restricted || !adminProfile.is_admin) {
      return { ok: false, message: "Admin access required." };
    }

    const ordersSnap = await marketplaceOrdersCollection()
      .where("status", "in", ["disputed", "under_review"])
      .get();

    if (ordersSnap.empty) {
      return { ok: true, disputes: [] };
    }

    const memberIds = new Set<string>();
    for (const doc of ordersSnap.docs) {
      const raw = doc.data() as Partial<MarketplaceOrderDocument>;
      if (typeof raw.buyer_id === "string") memberIds.add(raw.buyer_id);
      if (typeof raw.seller_id === "string") memberIds.add(raw.seller_id);
    }

    const profileSnaps = memberIds.size
      ? await getAdminFirestore().getAll(...Array.from(memberIds, memberProfileRef))
      : [];
    const profiles = new Map<string, MemberProfile>();
    for (const snap of profileSnaps) {
      const profile = snap.data() as MemberProfile | undefined;
      if (snap.exists && profile) profiles.set(snap.id, profile);
    }

    const disputes: AdminDisputeItem[] = [];
    for (const doc of ordersSnap.docs) {
      const raw = doc.data() as Partial<MarketplaceOrderDocument>;
      if (!raw.listing_snapshot || typeof raw.buyer_id !== "string" || typeof raw.seller_id !== "string") {
        continue;
      }
      const { disputePhotoUrls } = collectOrderDisputePhotos(raw);
      disputes.push({
        orderId: doc.id,
        listingId: raw.listing_id ?? "",
        listingTitle: raw.listing_snapshot.title,
        priceIdr: raw.listing_snapshot.price_idr,
        buyerId: raw.buyer_id,
        buyerPublicIdentity: formatPublicIdentity(profiles.get(raw.buyer_id)),
        sellerId: raw.seller_id,
        sellerPublicIdentity: formatPublicIdentity(profiles.get(raw.seller_id)),
        status: normalizeOrderStatus(raw.status),
        escrowStatus: (raw.escrow_status ?? "held") as EscrowStatus,
        safetyHold: Boolean(raw.safety_hold_active || raw.safety_hold),
        midtransOrderId: typeof raw.midtrans_order_id === "string" ? raw.midtrans_order_id : null,
        disputeReason: typeof raw.dispute_reason === "string" ? raw.dispute_reason : null,
        disputeNote: typeof raw.dispute_note === "string" ? raw.dispute_note : null,
        disputePhotoUrls,
        disputedAtMs: raw.disputed_at?.toMillis?.() ?? null,
        createdAtMs: raw.created_at?.toMillis?.() ?? Date.now(),
      });
    }
    disputes.sort((a, b) => (a.disputedAtMs ?? a.createdAtMs) - (b.disputedAtMs ?? b.createdAtMs));
    return { ok: true, disputes };
  },
);

export const adminResolveDispute = createServerFn({ method: "POST" })
  .validator(parseAdminResolveDisputeInput)
  .handler(
    async ({
      data,
    }): Promise<
      | {
          ok: true;
          orderId: string;
          decision: DisputeResolutionDecision;
          reason: string;
          status: OrderStatus;
          escrowStatus: EscrowStatus;
        }
      | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (user === null) return { ok: false, message: "Sign in required." };

      const adminRef = memberProfileRef(user.id);
      const orderRef = marketplaceOrdersCollection().doc(data.orderId);

      try {
        const outcome = await getAdminFirestore().runTransaction(async (transaction) => {
          const [adminSnap, orderSnap] = await Promise.all([
            transaction.get(adminRef),
            transaction.get(orderRef),
          ]);
          const adminProfile = adminSnap.data() as MemberProfile | undefined;
          if (!adminProfile || adminProfile.is_restricted || !adminProfile.is_admin) {
            throw new Error("Admin access required.");
          }
          if (!orderSnap.exists) {
            throw new Error("Pesanan tidak ditemukan.");
          }
          const order = orderSnap.data() as Partial<MarketplaceOrderDocument>;
          const currentStatus = normalizeOrderStatus(order.status);
          if (currentStatus !== "disputed" && currentStatus !== "under_review") {
            throw new Error("Hanya pesanan bersengketa yang dapat diputus oleh Admin.");
          }
          if (order.escrow_status !== "held") {
            throw new Error("Dana Escrow untuk pesanan ini sudah diselesaikan sebelumnya.");
          }
          if (order.safety_hold_active || order.safety_hold) {
            throw new Error(
              "Pesanan memiliki Safety Hold aktif. Selesaikan laporan keamanan melalui antrean Safety Report.",
            );
          }
          if (
            typeof order.buyer_id !== "string" ||
            typeof order.seller_id !== "string" ||
            typeof order.listing_id !== "string"
          ) {
            throw new Error("Data pesanan tidak lengkap.");
          }

          const sellerRef = memberProfileRef(order.seller_id);
          const listingRef = sellerListingsCollection().doc(order.listing_id);
          const payRef =
            typeof order.payment_id === "string" && order.payment_id
              ? paymentSessionRef(order.payment_id)
              : null;

          const caseRef = disputeCasesCollection().doc(orderRef.id);
          const [caseSnap, sellerSnap, listingSnap, paySnap, activeSellerListingsSnap] =
            await Promise.all([
              transaction.get(caseRef),
              transaction.get(sellerRef),
              transaction.get(listingRef),
              payRef ? transaction.get(payRef) : Promise.resolve(null),
              transaction.get(
                sellerListingsCollection()
                  .where("seller_id", "==", order.seller_id)
                  .where("status", "in", LISTING_SLOT_STATUSES)
                  .select(),
              ),
            ]);

          const seller = sellerSnap.data() as MemberProfile | undefined;
          const nowMs = Date.now();
          const stamp = FieldValue.serverTimestamp();

          const intervals = closeOpenPauseIntervals(order.completion_pause_intervals, nowMs, "active_dispute");
          if (caseSnap.exists) {
            transaction.update(caseRef, {
              status: "resolved",
              escrow_status: data.decision === "refund_buyer" ? "refunded" : "released",
              updated_at: stamp,
            });
          }

          if (data.decision === "refund_buyer") {
            const isSuspectedCounterfeit =
              order.dispute_reason === "Diduga barang palsu/tiruan" ||
              order.dispute_reason === "suspected-counterfeit";
            let relistStatus: "active" | "paused" | "removed" = "paused";
            if (isSuspectedCounterfeit) {
              relistStatus = "removed";
            } else if (sellerSnap.exists && seller) {
              const otherSlots = activeSellerListingsSnap.docs.filter(
                (doc) => doc.id !== listingRef.id,
              ).length;
              if (otherSlots < getSellerListingQuota(resolveMemberTier(seller))) {
                relistStatus = "active";
              }
            }

            const entry = {
              status: "escrow_refunded" as const,
              midtransTransactionStatus: "cancel" as const,
              source: "server_escrow_refund" as const,
              note: `Keputusan Admin (Refund Buyer): ${data.reason}`,
              atMs: nowMs,
            };
            const nextOrderHistory = appendSettlementEntry(order.settlement_history, entry);

            transaction.update(orderRef, {
              status: "refunded",
              escrow_status: "refunded",
              dispute_resolution_decision: "refund_buyer",
              completion_pause_intervals: intervals,
              dispute_resolution_reason: data.reason,
              dispute_resolved_by: user.id,
              settlement_history: nextOrderHistory,
              resolved_at: stamp,
              updated_at: stamp,
            });
            if (payRef && paySnap?.exists) {
              const payDoc = paySnap.data() as Partial<PaymentSessionDocument>;
              transaction.update(payRef, {
                settlement_history: appendSettlementEntry(payDoc.settlement_history, entry),
                updated_at: stamp,
              });
            }
            if (listingSnap.exists) {
              transaction.update(listingRef, {
                status: relistStatus,
                updated_at: stamp,
              });
            }
            if (sellerSnap.exists && seller) {
              if (relistStatus === "active") {
                transaction.update(sellerRef, {
                  has_tier_blocker: false,
                  listing_capacity_updated_at: stamp,
                  updated_at: stamp,
                });
              } else if (seller.has_tier_blocker) {
                transaction.update(sellerRef, {
                  has_tier_blocker: false,
                  updated_at: stamp,
                });
              }
            }

            return {
              orderId: orderRef.id,
              decision: "refund_buyer" as const,
              reason: data.reason,
              status: "refunded" as const,
              escrowStatus: "refunded" as const,
            };
          }

          // decision === "release_seller"
          const entry = {
            status: "escrow_released" as const,
            midtransTransactionStatus: "settlement" as const,
            source: "server_escrow_release" as const,
            note: `Keputusan Admin (Release Seller): ${data.reason}`,
            atMs: nowMs,
          };
          const nextOrderHistory = appendSettlementEntry(order.settlement_history, entry);

          transaction.update(orderRef, {
            status: "completed",
            escrow_status: "released",
            dispute_resolution_decision: "release_seller",
            completion_pause_intervals: intervals,
            dispute_resolution_reason: data.reason,
            dispute_resolved_by: user.id,
            settlement_history: nextOrderHistory,
            completed_at: stamp,
            resolved_at: stamp,
            updated_at: stamp,
          });
          if (payRef && paySnap?.exists) {
            const payDoc = paySnap.data() as Partial<PaymentSessionDocument>;
            transaction.update(payRef, {
              settlement_history: appendSettlementEntry(payDoc.settlement_history, entry),
              updated_at: stamp,
            });
          }
          if (listingSnap.exists) {
            transaction.update(listingRef, {
              status: "sold",
              updated_at: stamp,
            });
          }
          // An Admin decision settles Escrow without creating handover declarations or credit.
          if (sellerSnap.exists && seller?.has_tier_blocker && order.dispute_case_type !== "incomplete_handover") {
            transaction.update(sellerRef, { has_tier_blocker: false, updated_at: stamp });
          }

          return {
            orderId: orderRef.id,
            decision: "release_seller" as const,
            reason: data.reason,
            status: "completed" as const,
            escrowStatus: "released" as const,
          };
        });

        return { ok: true, ...outcome };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Gagal menyimpan keputusan mediasi Admin.",
        };
      }
    },
  );

function formatWibClockHm(timestampMs: number): string {
  const shifted = new Date(timestampMs + WIB_OFFSET_MS);
  const hh = String(shifted.getUTCHours()).padStart(2, "0");
  const mm = String(shifted.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export const toggleDemoHandoverTime = createServerFn({ method: "POST" })
  .inputValidator((raw: unknown): { orderId: string; advance: boolean } => {
    if (typeof raw !== "object" || raw === null) {
      throw new Error("Invalid demo handover time request.");
    }
    const data = raw as Record<string, unknown>;
    const orderId = typeof data.orderId === "string" ? data.orderId.trim() : "";
    if (!orderId) {
      throw new Error("Order ID is required.");
    }
    if (typeof data.advance !== "boolean") {
      throw new Error("Advance flag must be a boolean.");
    }
    return { orderId, advance: data.advance };
  })
  .handler(
    async ({
      data,
    }): Promise<
      | { ok: true; order: MarketplaceOrderItem; message: string }
      | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (!user) {
        return { ok: false, message: "Sign in to toggle demo handover time." };
      }
      if (!isPresenceDemoHelperAllowedOnServer()) {
        return {
          ok: false,
          message: "The local/demo handover time helper is not enabled on this server.",
        };
      }

      const orderRef = marketplaceOrdersCollection().doc(data.orderId);
      try {
        const outcome = await getAdminFirestore().runTransaction(async (transaction) => {
          const orderSnap = await transaction.get(orderRef);
          if (!orderSnap.exists) {
            throw new Error("Order not found.");
          }
          const order = orderSnap.data() as Partial<MarketplaceOrderDocument>;
          if (
            !order.listing_snapshot ||
            typeof order.buyer_id !== "string" ||
            typeof order.seller_id !== "string"
          ) {
            throw new Error("Order data is incomplete.");
          }

          const actorRole: "buyer" | "seller" | null =
            order.buyer_id === user.id
              ? "buyer"
              : order.seller_id === user.id
                ? "seller"
                : null;
          if (actorRole === null) {
            throw new Error("Only the buyer or seller of this order can toggle demo handover time.");
          }
          if (order.safety_hold_active || order.safety_hold) {
            throw new Error("This order is under a Safety Hold.");
          }
          if (order.escrow_status !== "held") {
            throw new Error("This order has already been settled.");
          }
          if (normalizeOrderStatus(order.status) !== "handover_scheduled") {
            throw new Error(
              "Advance to handover time is only available after a handover schedule is agreed.",
            );
          }
          if (
            typeof order.meeting_closed_at_ms === "number" &&
            Number.isFinite(order.meeting_closed_at_ms)
          ) {
            throw new Error("This handover meeting is already closed.");
          }
          if (
            (typeof order.buyer_handover_confirmed_at_ms === "number" &&
              Number.isFinite(order.buyer_handover_confirmed_at_ms)) ||
            (typeof order.seller_handover_confirmed_at_ms === "number" &&
              Number.isFinite(order.seller_handover_confirmed_at_ms))
          ) {
            throw new Error(
              "Demo handover time is locked once either party submits a handover confirmation.",
            );
          }

          const counterpartyId =
            actorRole === "buyer" ? order.seller_id : order.buyer_id;
          const counterpartySnap = await transaction.get(memberProfileRef(counterpartyId));
          const counterparty = counterpartySnap.data() as MemberProfile | undefined;

          const nowMs = Date.now();

          if (data.advance) {
            const currentWindow =
              order.agreed_schedule?.window ??
              (typeof order.handover_start_ms === "number" &&
              typeof order.handover_end_ms === "number"
                ? {
                    id: `${formatWibDate(order.handover_start_ms)}_${order.handover_time ?? formatWibClockHm(order.handover_start_ms)}`,
                    date: formatWibDate(order.handover_start_ms),
                    start_time: order.handover_time ?? formatWibClockHm(order.handover_start_ms),
                    end_time: formatWibClockHm(order.handover_end_ms),
                    start_ms: order.handover_start_ms,
                    end_ms: order.handover_end_ms,
                  }
                : null);

            if (!currentWindow) {
              throw new Error("An agreed handover window is required before advancing demo time.");
            }

            const preservedOriginal =
              order.demo_original_handover_window ?? currentWindow;

            const shiftedStartMs = nowMs - 2 * 60 * 1000;
            const shiftedEndMs = shiftedStartMs + HANDOVER_WINDOW_DURATION_MS;
            const shiftedDate = formatWibDate(shiftedStartMs);
            const shiftedStartTime = formatWibClockHm(shiftedStartMs);
            const shiftedEndTime = formatWibClockHm(shiftedEndMs);
            const shiftedWindow = {
              id: `${shiftedDate}_${shiftedStartTime}`,
              date: shiftedDate,
              start_time: shiftedStartTime,
              end_time: shiftedEndTime,
              start_ms: shiftedStartMs,
              end_ms: shiftedEndMs,
            };

            const nextAgreedSchedule = order.agreed_schedule
              ? { ...order.agreed_schedule, window: shiftedWindow }
              : null;

            transaction.update(orderRef, {
              agreed_schedule: nextAgreedSchedule,
              handover_time: shiftedStartTime,
              handover_start_ms: shiftedStartMs,
              handover_end_ms: shiftedEndMs,
              demo_handover_time_advanced: true,
              demo_original_handover_window: preservedOriginal,
              updated_at: FieldValue.serverTimestamp(),
            });

            const updatedOrder = mapOrderDocumentToItem(
              orderRef.id,
              {
                ...order,
                agreed_schedule: nextAgreedSchedule,
                handover_time: shiftedStartTime,
                handover_start_ms: shiftedStartMs,
                handover_end_ms: shiftedEndMs,
                demo_handover_time_advanced: true,
                demo_original_handover_window: preservedOriginal,
              },
              actorRole,
              counterparty,
            );

            return {
              order: updatedOrder,
              message:
                "Demo handover time active: window shifted to right now so you can verify presence and complete mutual handover.",
            };
          }

          // Turning OFF: restore original window and clear demo-window presence records.
          const original = order.demo_original_handover_window;
          if (!original) {
            return {
              order: mapOrderDocumentToItem(orderRef.id, order, actorRole, counterparty),
              message: "Handover schedule is already at its original time.",
            };
          }

          const restoredAgreedSchedule = order.agreed_schedule
            ? { ...order.agreed_schedule, window: original }
            : null;

          transaction.update(orderRef, {
            agreed_schedule: restoredAgreedSchedule,
            handover_time: original.start_time,
            handover_start_ms: original.start_ms,
            handover_end_ms: original.end_ms,
            buyer_presence: null,
            seller_presence: null,
            demo_handover_time_advanced: false,
            demo_original_handover_window: null,
            updated_at: FieldValue.serverTimestamp(),
          });

          const updatedOrder = mapOrderDocumentToItem(
            orderRef.id,
            {
              ...order,
              agreed_schedule: restoredAgreedSchedule,
              handover_time: original.start_time,
              handover_start_ms: original.start_ms,
              handover_end_ms: original.end_ms,
              buyer_presence: null,
              seller_presence: null,
              demo_handover_time_advanced: false,
              demo_original_handover_window: null,
            },
            actorRole,
            counterparty,
          );

          return {
            order: updatedOrder,
            message: "Original handover schedule restored.",
          };
        });

        return { ok: true, ...outcome };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Could not update demo handover time. Please try again.",
        };
      }
    },
  );
