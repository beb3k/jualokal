import type { DiscoveryCategory } from "./discovery";
import {
  HANDOVER_DAY_END_MINUTE,
  HANDOVER_DAY_START_MINUTE,
  HANDOVER_WINDOW_DURATION_MINUTES,
  HANDOVER_WINDOW_START_SLOTS,
  parseClockMinutes,
  type HandoverAdjustmentRequest,
  type HandoverAgreedSchedule,
  type HandoverPointKind,
  type HandoverRescheduleRequest,
  type HandoverScheduleProposal,
} from "./handover-schedule";
import type { OrderParty, OrderTerminationReason } from "./handover-lifecycle";
import type { HandoverPresenceRecord } from "./handover-presence";
import type {
  HandoverConfirmationEvidenceItem,
  HandoverRepeatProposal,
} from "./handover-resolution";
import type { MapPoint } from "./map-points";
import type { ThumbnailCrop } from "./photo-domain";
import type { SettlementHistoryEntry } from "./payment-domain";
import type {
  SellerListingCategory,
  SellerListingCondition,
} from "./seller-domain";
import type { MemberTier } from "./trust";

const buyerTierLabels = {
  verified_buyer: "Verified Buyer",
  reliable_buyer: "Reliable Buyer",
  trusted_buyer: "Trusted Buyer",
} as const;

export function getBuyerTierLabel(tier: unknown) {
  if (tier === "trusted_buyer" || tier === "reliable_buyer") return buyerTierLabels[tier];
  return buyerTierLabels.verified_buyer;
}

export const BUYER_DISCOVERY_RADIUS_KM = 10;
const NEARBY_DISTANCE_BANDS = ["Under 1 km", "1-3 km", "3-5 km", "5-10 km"] as const;
type NearbyDistanceBand = (typeof NEARBY_DISTANCE_BANDS)[number];

export function nearbyDistanceBand(distanceKm: number): NearbyDistanceBand | null {
  if (!Number.isFinite(distanceKm) || distanceKm < 0 || distanceKm > BUYER_DISCOVERY_RADIUS_KM) return null;
  if (distanceKm < 1) return "Under 1 km";
  if (distanceKm < 3) return "1-3 km";
  if (distanceKm < 5) return "3-5 km";
  return "5-10 km";
}

type NearbyListOrder = Pick<NearbyListingItem, "distanceBand" | "createdAtMs">;

export function compareNearbyListings(a: NearbyListOrder, b: NearbyListOrder) {
  return NEARBY_DISTANCE_BANDS.indexOf(a.distanceBand) - NEARBY_DISTANCE_BANDS.indexOf(b.distanceBand)
    || b.createdAtMs - a.createdAtMs;
}

export const COD_HANDOVER_MAX_RADIUS_KM = 2;

export const HANDOVER_TIME_SLOTS = HANDOVER_WINDOW_START_SLOTS;

export const DISPUTE_REASONS = [
  "Barang tidak sesuai",
  "Seller tidak datang",
  "Lainnya",
] as const;

export const MATERIAL_MISMATCH_REASONS = [
  "Barang tidak sesuai",
  "Cacat tidak disebutkan",
  "Kondisi tidak sesuai grade",
  "Ukuran atau kelengkapan tidak sesuai",
  "Diduga barang palsu/tiruan",
  "Seller tidak datang",
  "Lainnya",
] as const;

export const EXCLUDED_MISMATCH_REASONS = [
  "changed-mind",
  "subjective-dislike",
  "personal-preference",
  "fit-without-misdescription",
] as const;

export type DisputeReason = (typeof DISPUTE_REASONS)[number];
export type MaterialMismatchReasonLabel = (typeof MATERIAL_MISMATCH_REASONS)[number];
export type DisputeResolutionDecision = "refund_buyer" | "release_seller";

export const PAYMENT_METHODS = [
  {
    id: "qris",
    label: "QRIS",
    description: "Scan instan via mobile banking atau dompet digital.",
  },
  {
    id: "virtual_account",
    label: "Virtual Account",
    description: "Transfer otomatis via BCA, Mandiri, BNI, atau BRI.",
  },
  {
    id: "e_wallet",
    label: "E-Wallet",
    description: "Bayar langsung lewat GoPay, OVO, DANA, atau ShopeePay.",
  },
] as const;

export type PaymentMethod = (typeof PAYMENT_METHODS)[number]["id"];
export type OrderStatus =
  | "awaiting_seller"
  | "schedule_proposed"
  | "handover_scheduled"
  | "completed"
  | "disputed"
  | "refunded"
  | "under_review"
  | "cancelled";
export type EscrowStatus = "held" | "released" | "refunded";

export type NearbyListingItem = {
  id: string;
  sellerId: string;
  sellerPublicIdentity: string;
  sellerMemberTier: MemberTier;
  isOwnListing: boolean;
  title: string;
  category: SellerListingCategory;
  condition: SellerListingCondition;
  description: string;
  priceIdr: number;
  disclosure: string;
  specifications: string;
  revision: number;
  photos: string[];
  photoThumbnailCrops?: Array<ThumbnailCrop | null>;
  photoDataUrl: string | null;
  publicLocation: MapPoint;
  distanceBand: NearbyDistanceBand;
  createdAtMs: number;
};

export type SellerMapGroup = {
  sellerId: string;
  sellerPublicIdentity: string;
  sellerMemberTier: MemberTier;
  isOwnSeller: boolean;
  publicLocation: MapPoint;
  distanceBand: NearbyDistanceBand;
  listings: NearbyListingItem[];
};

export type MarketplaceOrderSnapshot = {
  title: string;
  photoDataUrl: string | null;
  priceIdr: number;
  category: SellerListingCategory;
  condition: SellerListingCondition;
};

export type MarketplaceOrderItem = {
  id: string;
  listingId: string;
  buyerId: string;
  sellerId: string;
  role: "buyer" | "seller";
  counterpartyName: string;
  buyerMemberTier?: MemberTier;
  listingSnapshot: MarketplaceOrderSnapshot;
  paymentMethod: PaymentMethod;
  paymentId?: string | null;
  midtransOrderId?: string | null;
  paymentVerifiedAtMs?: number | null;
  settlementHistory?: SettlementHistoryEntry[];
  escrowStatus: EscrowStatus;
  status: OrderStatus;
  safetyHold?: boolean;
  safetyReportId?: string | null;
  handoverPoint: MapPoint | null;
  handoverPointKind?: HandoverPointKind | null;
  handoverPointPublicWellLit?: boolean;
  frontGateOptIn?: boolean;
  handoverAddress: string | null;
  handoverLandmark: string | null;
  handoverTime: string | null;
  handoverEndTime?: string | null;
  handoverDate?: string | null;
  handoverStartMs?: number | null;
  handoverEndMs?: number | null;
  scheduleProposal?: HandoverScheduleProposal | null;
  pendingAdjustment?: HandoverAdjustmentRequest | null;
  agreedSchedule?: HandoverAgreedSchedule | null;
  rescheduleRequest?: HandoverRescheduleRequest | null;
  legacySellerEnteredSchedule?: boolean;
  proposalDeadlineMs: number;
  agreementDeadlineMs: number;
  completionDeadlineMs: number;
  effectiveCompletionDeadlineMs?: number;
  completionClockPaused?: boolean;
  pausedDurationMs?: number;
  safetyHoldActive?: boolean;
  acceptedAtMs: number | null;
  completedAtMs: number | null;
  buyerSatisfied: boolean;
  buyerPresence?: HandoverPresenceRecord | null;
  sellerPresence?: HandoverPresenceRecord | null;
  buyerHandoverConfirmedAtMs?: number | null;
  sellerHandoverConfirmedAtMs?: number | null;
  meetingNumber?: number;
  meetingClosedAtMs?: number | null;
  confirmationEvidence?: HandoverConfirmationEvidenceItem[];
  repeatProposal?: HandoverRepeatProposal | null;
  disputeCaseType?: "incomplete_handover" | null;
  disputeOpenedBy?: OrderParty | null;
  presenceDemoHelperEnabled?: boolean;
  demoHandoverTimeAdvanced?: boolean;
  cancelledByBuyerBlock?: boolean;
  cancellationReason?: OrderTerminationReason | null;
  cancelledBy?: OrderParty | "system" | null;
  relistOutcome?: "active" | "paused" | null;
  strikeExpiresMs?: number;
  strikeReason?: string | null;
  disputeReason: string | null;
  disputeNote: string | null;
  disputePhotoUrl: string | null;
  disputePhotoUrls?: string[];
  disputePhotoIds?: string[];
  disputeResolutionDecision?: DisputeResolutionDecision | null;
  disputeResolutionReason?: string | null;
  disputedAtMs: number | null;
  resolvedAtMs: number | null;
  createdAtMs: number;
};

const EARTH_RADIUS_KM = 6371.0088;

export function haversineDistanceKm(a: MapPoint, b: MapPoint): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function formatDistanceKm(distanceKm: number): string {
  if (distanceKm < 0.1) return "< 0.1 km";
  return `${distanceKm.toFixed(1)} km`;
}

export function groupListingsBySeller(listings: NearbyListingItem[]): SellerMapGroup[] {
  const bySeller = new Map<string, SellerMapGroup>();
  for (const item of listings) {
    const existing = bySeller.get(item.sellerId);
    if (!existing) {
      bySeller.set(item.sellerId, {
        sellerId: item.sellerId,
        sellerPublicIdentity: item.sellerPublicIdentity,
        sellerMemberTier: item.sellerMemberTier,
        isOwnSeller: item.isOwnListing,
        publicLocation: item.publicLocation,
        distanceBand: item.distanceBand,
        listings: [item],
      });
    } else {
      existing.listings.push(item);
    }
  }

  return Array.from(bySeller.values());
}

export function isValidHandoverTimeWib(value: unknown): value is string {
  const startMinutes = parseClockMinutes(value);
  if (startMinutes === null) return false;
  return (
    startMinutes >= HANDOVER_DAY_START_MINUTE &&
    startMinutes + HANDOVER_WINDOW_DURATION_MINUTES <= HANDOVER_DAY_END_MINUTE
  );
}

export function isValidDisputeReason(value: unknown): value is MaterialMismatchReasonLabel {
  return (
    typeof value === "string" &&
    (MATERIAL_MISMATCH_REASONS as readonly string[]).includes(value)
  );
}

export function isExcludedMismatchReason(value: unknown): boolean {
  return (
    typeof value === "string" &&
    (EXCLUDED_MISMATCH_REASONS as readonly string[]).includes(value)
  );
}

export function normalizeOrderStatus(value: unknown): OrderStatus {
  if (value === "schedule_proposed") return "schedule_proposed";
  if (value === "handover_scheduled" || value === "scheduled") return "handover_scheduled";
  if (value === "completed") return "completed";
  if (value === "disputed") return "disputed";
  if (value === "refunded") return "refunded";
  if (value === "under_review") return "under_review";
  if (value === "cancelled") return "cancelled";
  return "awaiting_seller";
}

export function isValidPaymentMethod(value: unknown): value is PaymentMethod {
  return value === "qris" || value === "virtual_account" || value === "e_wallet";
}

export function formatPaymentMethodLabel(method: PaymentMethod): string {
  if (method === "qris") return "QRIS";
  if (method === "virtual_account") return "Virtual Account";
  return "E-Wallet";
}

export function formatOrderStatusLabel(status: OrderStatus): string {
  if (status === "awaiting_seller") return "Awaiting Seller";
  if (status === "schedule_proposed") return "Schedule Proposed";
  if (status === "handover_scheduled") return "Handover Scheduled";
  if (status === "completed") return "Completed";
  if (status === "disputed") return "Dispute Opened";
  if (status === "refunded") return "Refunded";
  if (status === "under_review") return "Under Admin Review";
  return "Cancelled";
}

export function formatEscrowStatusLabel(status: EscrowStatus): string {
  if (status === "held") return "Simulated Escrow Held";
  if (status === "released") return "Simulated Escrow Released";
  return "Simulated Escrow Refunded";
}

export function formatCancellationReasonLabel(
  reason: OrderTerminationReason | null | undefined,
): string {
  if (reason === "buyer_cancellation") return "Cancelled by Buyer";
  if (reason === "seller_cancellation") return "Cancelled by Seller";
  if (reason === "scheduling_expiry_proposal") {
    return "Scheduling Expiry (4-hour proposal deadline missed)";
  }
  if (reason === "scheduling_expiry_agreement") {
    return "Scheduling Expiry (24-hour mutual agreement deadline missed)";
  }
  if (reason === "scheduling_expiry_completion") {
    return "Scheduling Expiry (7-day handover completion deadline missed)";
  }
  if (reason === "buyer_contact_block") {
    return "Cancelled after buyer contact block";
  }
  if (reason === "buyer_no_show") {
    return "Buyer No-Show (15-minute grace period passed)";
  }
  if (reason === "seller_no_show") {
    return "Seller No-Show (15-minute grace period passed)";
  }
  return "Order cancelled";
}

export function isActiveOrderStatus(status: OrderStatus): boolean {
  return (
    status === "awaiting_seller" ||
    status === "schedule_proposed" ||
    status === "handover_scheduled" ||
    status === "disputed" ||
    status === "under_review"
  );
}

export function isOrderChatReadOnly(status: OrderStatus): boolean {
  return status === "completed" || status === "refunded" || status === "cancelled";
}

export type BuyerCategoryFilter = DiscoveryCategory;
