import { createServerFn } from "@tanstack/react-start";
import { deleteCookie, getCookie } from "@tanstack/react-start/server";
import { FieldValue } from "firebase-admin/firestore";

import {
  getAdminAuth,
  getAdminFirestore,
  hasProfileTierBlocker,
  isIdentityVerifiedStatus,
  isMemberSuspended,
  isPresenceDemoHelperAllowedOnServer,
  marketplaceOrdersCollection,
  memberProfileRef,
  resolveMemberTier,
  sellerListingsCollection,
  sellerPrivateProfileRef,
  type MarketplaceOrderDocument,
  type MemberProfile,
  type SellerPrivateProfileDocument,
} from "./firebase.server";
import {
  mapOrderDocumentToItem,
  parseStoredAgreedSchedule,
  parseStoredPendingAdjustment,
  parseStoredPresence,
  parseStoredRescheduleRequest,
  parseStoredScheduleProposal,
  serializePresenceForDoc,
  serializeWindowForDoc,
} from "./order-mapper.server";
import {
  appendOpenPauseInterval,
  buildLifecycleSnapshot,
  cancelPaidOrderByMember,
  closeOpenPauseIntervals,
} from "./order-lifecycle.server";
import {
  COD_HANDOVER_MAX_RADIUS_KM,
  formatDistanceKm,
  haversineDistanceKm,
  isValidDisputeReason,
  normalizeOrderStatus,
  type DisputeReason,
  type MarketplaceOrderItem,
} from "@/buyer-domain";
import { evaluateOrderExpiry } from "@/handover-lifecycle";
import {
  evaluateDemoPresenceHelperPreset,
  evaluateDevicePresenceReading,
  isPresenceEligibleForWindow,
  isValidDemoPresencePreset,
  isWithinAgreedHandoverWindow,
  type DemoPresenceHelperPreset,
  type HandoverPresenceRecord,
} from "@/handover-presence";
import type { HandoverPointSource } from "@/handover-places";
import {
  HANDOVER_AGREEMENT_DEADLINE_MS,
  HANDOVER_COMPLETION_ALLOWANCE_MS,
  validateBuyerAdjustmentWindow,
  validateHandoverRescheduleApproval,
  validateHandoverRescheduleRequest,
  validateScheduleProposal,
  type HandoverPointKind,
  type HandoverWindowInput,
} from "@/handover-schedule";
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
  reason: DisputeReason;
  note: string;
  photoDataUrl: string | null;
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
  if (!isValidDisputeReason(data.reason)) {
    throw new Error("Pilih alasan komplain yang tersedia.");
  }
  const note = typeof data.note === "string" ? data.note.trim() : "";
  if (note.length < 5 || note.length > 600) {
    throw new Error("Tuliskan catatan singkat komplain (minimal 5 karakter).");
  }
  let photoDataUrl: string | null = null;
  if (data.photoDataUrl !== undefined && data.photoDataUrl !== null) {
    if (!isValidListingPhotoDataUrl(data.photoDataUrl)) {
      throw new Error("Foto bukti tidak valid atau terlalu besar. Pilih gambar lain.");
    }
    photoDataUrl = data.photoDataUrl;
  }
  return { orderId, reason: data.reason, note, photoDataUrl };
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
            if (distanceKm > COD_HANDOVER_MAX_RADIUS_KM) {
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
          if (order.safety_hold_active) {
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

      if (order.safety_hold_active) {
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

      const windowBounds = resolveAgreedWindowBounds(order);
      if (!windowBounds) {
        throw new Error(
          "An agreed 30-minute handover window is required before confirming handover.",
        );
      }
      if (!isWithinAgreedHandoverWindow(windowBounds.startMs, windowBounds.endMs, nowMs)) {
        throw new Error(
          "Handover confirmation is only available during the agreed 30-minute handover window.",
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

      const nextBuyerConfirmedAtMs =
        actorRole === "buyer" ? nowMs : existingBuyerConfirmedAtMs;
      const nextSellerConfirmedAtMs =
        actorRole === "seller" ? nowMs : existingSellerConfirmedAtMs;
      const bothConfirmed =
        nextBuyerConfirmedAtMs !== null && nextSellerConfirmedAtMs !== null;

      if (!bothConfirmed) {
        // ADR 0018: A single unmatched declaration is preserved as evidence with Escrow held.
        const singleUpdate: Record<string, unknown> = {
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

      transaction.update(orderRef, {
        status: "completed",
        escrow_status: "released",
        buyer_satisfied: true,
        buyer_handover_confirmed_at_ms: nextBuyerConfirmedAtMs,
        seller_handover_confirmed_at_ms: nextSellerConfirmedAtMs,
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
        status: "completed",
        completedAtMs: nowMs,
        buyerSatisfied: true,
        buyerHandoverConfirmedAtMs: nextBuyerConfirmedAtMs,
        sellerHandoverConfirmedAtMs: nextSellerConfirmedAtMs,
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

export const submitOrderComplaint = createServerFn({ method: "POST" })
  .validator(parseSubmitComplaintInput)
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
          if (order.buyer_id !== user.id) {
            throw new Error("Hanya pembeli pesanan ini yang dapat mengajukan komplain.");
          }
          if (normalizeOrderStatus(order.status) !== "handover_scheduled") {
            throw new Error("Komplain hanya dapat diajukan saat status COD dijadwalkan.");
          }
          if (!order.listing_snapshot || typeof order.seller_id !== "string") {
            throw new Error("Data pesanan tidak lengkap.");
          }

          const sellerRef = memberProfileRef(order.seller_id);
          const sellerSnap = await transaction.get(sellerRef);
          const seller = sellerSnap.data() as MemberProfile | undefined;
          const nowMs = Date.now();

          const nextPauseIntervals = appendOpenPauseInterval(
            order.completion_pause_intervals,
            "active_dispute",
            nowMs,
          );

          transaction.update(orderRef, {
            status: "disputed",
            escrow_status: "held",
            dispute_reason: data.reason,
            dispute_note: data.note,
            dispute_photo_url: data.photoDataUrl,
            completion_pause_intervals: nextPauseIntervals,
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

          return mapOrderDocumentToItem(
            orderRef.id,
            { ...order, completion_pause_intervals: nextPauseIntervals },
            "buyer",
            seller,
            {
              status: "disputed",
              escrowStatus: "held",
              disputeReason: data.reason,
              disputeNote: data.note,
              disputePhotoUrl: data.photoDataUrl,
              disputedAtMs: nowMs,
              completionClockPaused: true,
            },
          );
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
    },
  );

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

          let relistStatus = "paused";
          if (listingSnap.exists) {
            const sellerRef = memberProfileRef(order.seller_id!);
            const seller = await transaction.get(sellerRef);
            const active = await transaction.get(sellerListingsCollection().where("seller_id", "==", order.seller_id).where("status", "in", LISTING_SLOT_STATUSES).select());
            const otherSlots = active.docs.filter(doc => doc.id !== listingRef.id).length;
            if (seller.exists && otherSlots < getSellerListingQuota(resolveMemberTier(seller.data() as MemberProfile | undefined))) {
              relistStatus = "active";
              transaction.update(sellerRef, { listing_capacity_updated_at: FieldValue.serverTimestamp() });
            }
          }
          const buyer = buyerSnap.data() as MemberProfile | undefined;
          const seller = sellerSnap.data() as MemberProfile | undefined;
          const nowMs = Date.now();

          const closedPauseIntervals = closeOpenPauseIntervals(
            order.completion_pause_intervals,
            nowMs,
            "active_dispute",
          );

          transaction.update(orderRef, {
            status: "refunded",
            escrow_status: "refunded",
            completion_pause_intervals: closedPauseIntervals,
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

          return mapOrderDocumentToItem(orderRef.id, order, "seller", buyer, {
            status: "refunded",
            escrowStatus: "refunded",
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
