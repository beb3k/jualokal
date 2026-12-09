import { getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import type { Timestamp, Transaction } from "firebase-admin/firestore";

import { firebaseEmulatorHosts, getFirebaseProjectId, useFirebaseEmulators } from "./firebase-config";
import type {
  DisputeResolutionDecision,
  EscrowStatus,
  OrderStatus,
  PaymentMethod,
} from "@/buyer-domain";
import type {
  CompletionPauseKind,
  OrderParty,
  OrderTerminationReason,
} from "@/handover-lifecycle";
import type { PresenceResultCode, PresenceSource } from "@/handover-presence";
import type { MapPoint } from "@/map-points";
import type {
  SettlementHistoryEntry,
  SnapMethodInstruction,
  SnapPaymentStatus,
} from "@/payment-domain";
import type { SafetyCategory } from "@/safety";
import type {
  SellerListingCategory,
  SellerListingCondition,
} from "@/seller-domain";
import { deriveMemberTier, type MemberTier } from "@/trust";

export type IdentityVerificationStatus =
  | "unverified"
  | "pending"
  | "verified"
  | "rejected"
  | "simulated_verified";
export type { MemberTier };

export function isIdentityVerifiedStatus(status: unknown): boolean {
  return status === "verified" || status === "simulated_verified";
}

export type ReliabilityStrikeDocument = {
  id: string;
  order_id: string;
  reason: string;
  issued_at_ms: number;
  expires_at_ms: number;
  cleared_at_ms: number | null;
};

export type CompletionPauseIntervalDocument = {
  kind: CompletionPauseKind;
  started_at_ms: number;
  ended_at_ms: number | null;
};

export type HandoverPresenceDocument = {
  eligible: boolean;
  result: PresenceResultCode;
  timestamp_ms: number;
  accuracy_m: number | null;
  source: PresenceSource;
};

export type HandoverConfirmationEvidenceDocument = {
  meeting_number: number;
  party: OrderParty;
  confirmed_at_ms: number;
  buyer_presence: HandoverPresenceDocument | null;
  seller_presence: HandoverPresenceDocument | null;
};

export type HandoverRepeatProposalDocument = {
  windows: Array<{
    id: string;
    date: string;
    start_time: string;
    end_time: string;
    start_ms: number;
    end_ms: number;
  }>;
  proposed_at_ms: number;
  proposed_by: string;
  status: "pending" | "accepted" | "declined";
  accepted_at_ms: number | null;
  accepted_window_id: string | null;
};

export type AdminDisputeCaseDocument = {
  case_id: string;
  order_id: string;
  listing_id: string;
  listing_title: string;
  price_idr: number;
  buyer_id: string;
  seller_id: string;
  case_type: "incomplete_handover";
  status: "open" | "resolved";
  escrow_status: EscrowStatus;
  opened_by_id: string;
  opened_by_role: OrderParty;
  note: string;
  meeting_number: number;
  confirmation_evidence: HandoverConfirmationEvidenceDocument[];
  opened_at_ms: number;
  created_at: Timestamp;
  updated_at: Timestamp;
};

export function isPresenceDemoHelperAllowedOnServer(): boolean {
  return (
    useFirebaseEmulators ||
    process.env.JUALOKAL_ALLOW_DEMO_PRESENCE_HELPER === "true"
  );
}

// Firestore document `member_profiles/{memberId}`.
// Protected account fields (`member_tier`, `identity_verification_status`,
// `is_admin`, handover counters, strikes, suspension, and restriction) are
// server-only and blocked from client writes in `firestore.rules`.
export type MemberProfile = {
  member_id: string;
  public_first_name: string | null;
  public_last_initial: string | null;
  profile_picture_path: string | null;
  identity_verification_status: IdentityVerificationStatus;
  identity_verified_at: Timestamp | null;
  verification_provider_reference: string | null;
  successful_handover_count: number;
  transaction_partner_count: number;
  successful_partner_ids?: string[];
  qualifying_partner_ids?: string[];
  member_tier?: MemberTier;
  is_admin?: boolean;
  active_strike_count?: number;
  reliability_strikes?: ReliabilityStrikeDocument[];
  suspended_until_ms?: number | null;
  has_tier_blocker?: boolean;
  buyer_strike_expires_ms?: number;
  trade_suspended_until_ms?: number;
  checkout_listing_id?: string;
  checkout_expires_ms?: number;
  is_restricted: boolean;
  seller_activated?: boolean;
  public_location?: MapPoint | null;
  created_at: Timestamp;
  updated_at: Timestamp;
};

// Server-only private seller document `seller_private_profiles/{memberId}`.
// Denied to ALL direct client reads and writes in `firestore.rules`. Holds exact
// Home Anchor coordinates/details, full payout destination, and rules acceptance.
export type SellerPrivateProfileDocument = {
  member_id: string;
  home_anchor: MapPoint;
  home_anchor_address: string;
  home_anchor_landmark: string | null;
  payout_provider: string;
  payout_account_number: string;
  payout_account_holder: string;
  rules_accepted_at: Timestamp;
  activated_at: Timestamp;
  updated_at: Timestamp;
};

export function getActiveReliabilityStrikes(
  profile: Partial<MemberProfile> | undefined,
  nowMs = Date.now(),
): ReliabilityStrikeDocument[] {
  if (!Array.isArray(profile?.reliability_strikes)) return [];
  return profile.reliability_strikes.filter(
    (strike) =>
      strike &&
      typeof strike.id === "string" &&
      strike.cleared_at_ms === null &&
      typeof strike.expires_at_ms === "number" &&
      Number.isFinite(strike.expires_at_ms) &&
      strike.expires_at_ms > nowMs,
  );
}

export function isMemberSuspended(
  profile: Partial<MemberProfile> | undefined,
  nowMs = Date.now(),
): boolean {
  const suspendedUntil = Math.max(
    typeof profile?.suspended_until_ms === "number" &&
      Number.isFinite(profile.suspended_until_ms)
      ? profile.suspended_until_ms
      : 0,
    typeof profile?.trade_suspended_until_ms === "number" &&
      Number.isFinite(profile.trade_suspended_until_ms)
      ? profile.trade_suspended_until_ms
      : 0,
  );
  return suspendedUntil > nowMs;
}

export function hasProfileTierBlocker(
  profile: Partial<MemberProfile> | undefined,
  nowMs = Date.now(),
): boolean {
  if (profile?.has_tier_blocker) return true;
  if (Array.isArray(profile?.reliability_strikes)) {
    return getActiveReliabilityStrikes(profile, nowMs).length > 0;
  }
  return Boolean(
    (typeof profile?.active_strike_count === "number" &&
      profile.active_strike_count > 0) ||
      (typeof profile?.buyer_strike_expires_ms === "number" &&
        profile.buyer_strike_expires_ms > nowMs),
  );
}

export function resolveMemberTier(
  profile: Partial<MemberProfile> | undefined,
  nowMs = Date.now(),
): MemberTier {
  if (!profile) return "basic";
  const identityVerified = isIdentityVerifiedStatus(
    profile.identity_verification_status,
  );
  if (!identityVerified) return "basic";

  if (hasProfileTierBlocker(profile, nowMs)) return "verified";

  if (Array.isArray(profile.qualifying_partner_ids)) {
    return deriveMemberTier({
      identityVerified: true,
      qualifyingPartnerCount: profile.qualifying_partner_ids.length,
      hasBlocker: false,
    });
  }

  return profile.member_tier === "trusted" ? "trusted" : "verified";
}

export type SellerListingDocument = {
  seller_id: string;
  title: string;
  category: SellerListingCategory;
  condition: SellerListingCondition;
  description: string;
  price_idr: number;
  photo_ids?: string[];
  photo_thumbnail_crops?: import("@/photo-domain").PhotoThumbnailCrops;
  photo_data_url?: string | null;
  public_location: MapPoint;
  status: import("@/seller-domain").ListingStatus;
  condition_disclosure?: string;
  specifications?: string;
  revision?: number;
  hold_buyer_id?: string;
  hold_until_ms?: number;
  created_at: Timestamp;
  updated_at: Timestamp;
};

export type MarketplaceOrderDocument = {
  listing_id: string;
  buyer_id: string;
  seller_id: string;
  listing_snapshot: {
    title: string;
    photo_ids?: string[];
    photo_data_url?: string | null;
    price_idr: number;
    category: SellerListingCategory;
    condition: SellerListingCondition;
  };
  payment_method: PaymentMethod;
  payment_id?: string | null;
  midtrans_order_id?: string | null;
  payment_verified_at?: Timestamp | null;
  settlement_history?: SettlementHistoryEntry[];
  escrow_status: EscrowStatus;
  status: OrderStatus;
  safety_hold?: boolean;
  safety_report_id?: string | null;
  safety_hold_previous_status?: OrderStatus;
  handover_point: MapPoint | null;
  handover_point_source?: "osm_directory" | "custom_pin" | "front_gate" | null;
  handover_point_kind?: "public" | "front_gate" | null;
  handover_point_public_well_lit?: boolean;
  front_gate_opt_in?: boolean;
  handover_address: string | null;
  handover_landmark: string | null;
  handover_time: string | null;
  handover_start_ms?: number | null;
  handover_end_ms?: number | null;
  schedule_proposal?: {
    point_kind: "public" | "front_gate";
    public_and_well_lit: boolean;
    front_gate_opt_in: boolean;
    windows: Array<{
      id: string;
      date: string;
      start_time: string;
      end_time: string;
      start_ms: number;
      end_ms: number;
    }>;
    proposed_at_ms: number;
    proposed_by: string;
  } | null;
  pending_adjustment?: {
    window: {
      id: string;
      date: string;
      start_time: string;
      end_time: string;
      start_ms: number;
      end_ms: number;
    };
    requested_at_ms: number;
    requested_by: string;
    status: "pending" | "approved" | "declined";
    reviewed_at_ms: number | null;
    reviewed_by: string | null;
  } | null;
  agreed_schedule?: {
    window: {
      id: string;
      date: string;
      start_time: string;
      end_time: string;
      start_ms: number;
      end_ms: number;
    };
    agreed_at_ms: number;
    agreed_by:
      | "buyer"
      | "seller_approved_adjustment"
      | "seller_approved_reschedule"
      | "buyer_accepted_repeat";
    buyer_agreed_at_ms: number;
    seller_approved_at_ms: number | null;
  } | null;
  demo_handover_time_advanced?: boolean;
  demo_original_handover_window?: {
    id: string;
    date: string;
    start_time: string;
    end_time: string;
    start_ms: number;
    end_ms: number;
  } | null;
  reschedule_request?: {
    window: {
      id: string;
      date: string;
      start_time: string;
      end_time: string;
      start_ms: number;
      end_ms: number;
    };
    previous_window: {
      id: string;
      date: string;
      start_time: string;
      end_time: string;
      start_ms: number;
      end_ms: number;
    };
    requested_at_ms: number;
    requested_by: string;
    status: "pending" | "approved" | "declined";
    reviewed_at_ms: number | null;
    reviewed_by: string | null;
  } | null;
  accepted_at: Timestamp | null;
  completed_at: Timestamp | null;
  buyer_satisfied: boolean;
  buyer_presence?: HandoverPresenceDocument | null;
  seller_presence?: HandoverPresenceDocument | null;
  buyer_handover_confirmed_at_ms?: number | null;
  seller_handover_confirmed_at_ms?: number | null;
  handover_credited_at_ms?: number | null;
  meeting_number?: number;
  meeting_closed_at_ms?: number | null;
  confirmation_evidence?: HandoverConfirmationEvidenceDocument[];
  repeat_proposal?: HandoverRepeatProposalDocument | null;
  dispute_case_type?: "incomplete_handover" | null;
  dispute_opened_by?: OrderParty | null;
  cancellation_reason?: OrderTerminationReason;
  cancelled_by?: OrderParty | "system" | null;
  strike_party?: OrderParty | null;
  strike_reason?: string | null;
  strike_expires_ms?: number;
  relist_outcome?: "active" | "paused" | null;
  safety_hold_active?: boolean;
  completion_pause_intervals?: CompletionPauseIntervalDocument[];
  dispute_reason?: string | null;
  dispute_note?: string | null;
  dispute_photo_url?: string | null;
  dispute_photo_urls?: string[];
  dispute_photo_ids?: string[];
  dispute_resolution_decision?: DisputeResolutionDecision | null;
  dispute_resolution_reason?: string | null;
  dispute_resolved_by?: string | null;
  disputed_at?: Timestamp | null;
  resolved_at?: Timestamp | null;
  created_at: Timestamp;
  updated_at: Timestamp;
};

export type PaymentSessionDocument = {
  payment_id: string;
  midtrans_order_id: string;
  snap_token: string;
  snap_redirect_url: string;
  buyer_id: string;
  seller_id: string;
  listing_id: string;
  listing_title: string;
  amount_idr: number;
  payment_method: PaymentMethod;
  method_instruction: SnapMethodInstruction;
  status: SnapPaymentStatus;
  browser_return_observed: boolean;
  paid_verified_server_side: boolean;
  order_id: string | null;
  hold_until_ms: number;
  expires_at_ms: number;
  verified_at_ms: number | null;
  settlement_history: SettlementHistoryEntry[];
  created_at_ms: number;
  created_at: Timestamp;
  updated_at: Timestamp;
};

export type SafetyReportAppealDocument = {
  response: string;
  submitted_at_ms: number;
  status: "pending" | "upheld" | "overturned";
  reviewer_id: string | null;
  written_outcome: string | null;
  resolved_at_ms: number | null;
};

export type SafetyReportReviewDocument = {
  reviewer_id: string;
  outcome: "confirmed" | "dismissed";
  redacted_outcome: string;
  reviewed_at_ms: number;
};

export type SafetyReportDocument = {
  reporter_id: string;
  reported_member_id: string;
  order_id?: string | null;
  subject_id: string;
  kind: "order" | "listing";
  pair_id: string;
  category: SafetyCategory;
  description: string;
  evidence_label?: string | null;
  credible_immediate_danger?: boolean;
  safety_hold_applied?: boolean;
  status: "pending" | "confirmed" | "dismissed" | "overturned";
  review?: SafetyReportReviewDocument | null;
  appeal?: SafetyReportAppealDocument | null;
  created_at_ms?: number;
  created_at: Timestamp;
  updated_at?: Timestamp;
};

export type OrderMessageDocument = {
  order_id: string;
  sender_id: string;
  sender_name: string;
  sender_role: "buyer" | "seller";
  text: string;
  is_predefined: boolean;
  created_at: Timestamp;
};

export type VerificationRequestStatus = "pending" | "approved" | "rejected";

export type VerificationRequestDocument = {
  member_id: string;
  name_confirmation: string;
  contact_reference: string;
  note: string | null;
  status: VerificationRequestStatus;
  provider: string;
  provider_reference: string;
  rejection_reason: string | null;
  reviewed_by: string | null;
  submitted_at: Timestamp;
  reviewed_at: Timestamp | null;
  updated_at: Timestamp;
};

export const MEMBER_PROFILES = "member_profiles";
export const SELLER_PRIVATE_PROFILES = "seller_private_profiles";
export const SELLER_LISTINGS = "listings";
export const MARKETPLACE_ORDERS = "orders";
export const ORDER_MESSAGES_SUBCOLLECTION = "messages";
export const VERIFICATION_REQUESTS = "verification_requests";
export const PAYMENT_SESSIONS = "payment_sessions";
export const SAFETY_REPORTS = "safety_reports";
export const DISPUTE_CASES = "dispute_cases";

function getAdminApp() {
  if (useFirebaseEmulators) {
    process.env.FIREBASE_AUTH_EMULATOR_HOST ??= firebaseEmulatorHosts.auth;
    process.env.FIRESTORE_EMULATOR_HOST ??= firebaseEmulatorHosts.firestore;
  }
  // Outside the emulators the Admin SDK uses Application Default Credentials.
  return getApps()[0] ?? initializeApp({ projectId: getFirebaseProjectId() });
}

export function getAdminAuth() {
  return getAuth(getAdminApp());
}

export function getAdminFirestore() {
  return getFirestore(getAdminApp());
}

export function memberProfileRef(memberId: string) {
  return getAdminFirestore().collection(MEMBER_PROFILES).doc(memberId);
}

export function sellerPrivateProfileRef(memberId: string) {
  return getAdminFirestore().collection(SELLER_PRIVATE_PROFILES).doc(memberId);
}

export function sellerListingsCollection() {
  return getAdminFirestore().collection(SELLER_LISTINGS);
}

export function marketplaceOrdersCollection() {
  return getAdminFirestore().collection(MARKETPLACE_ORDERS);
}

export function disputeCasesCollection() {
  return getAdminFirestore().collection(DISPUTE_CASES);
}

export function orderMessagesCollection(orderId: string) {
  return marketplaceOrdersCollection().doc(orderId).collection(ORDER_MESSAGES_SUBCOLLECTION);
}

export function verificationRequestsCollection() {
  return getAdminFirestore().collection(VERIFICATION_REQUESTS);
}

export function verificationRequestRef(memberId: string) {
  return verificationRequestsCollection().doc(memberId);
}

export function paymentSessionsCollection() {
  return getAdminFirestore().collection(PAYMENT_SESSIONS);
}

export function pendingPaymentsForHold(listingId: string, buyerId: string, holdUntil: number) {
  return paymentSessionsCollection()
    .where("listing_id", "==", listingId)
    .where("buyer_id", "==", buyerId)
    .where("hold_until_ms", "==", holdUntil)
    .where("status", "==", "pending");
}

export function paymentSessionRef(paymentId: string) {
  return paymentSessionsCollection().doc(paymentId);
}

export function safetyReportsCollection() {
  return getAdminFirestore().collection(SAFETY_REPORTS);
}

export function safetyReportRef(reportId: string) {
  return safetyReportsCollection().doc(reportId);
}

// Canonical server-only verification-provider transition boundary.
// In the MVP, Admin review drives transitions through this function; at full
// launch, an exchange-grade KYC provider webhook calls this same boundary with
// only the verified/rejected outcome and provider reference (never raw IDs or biometrics).
export function applyVerificationOutcome(
  transaction: Transaction,
  input: Readonly<{
    memberId: string;
    profile: MemberProfile;
    outcome: "pending" | "verified" | "rejected";
    providerReference?: string;
  }>,
): MemberTier {
  const ref = memberProfileRef(input.memberId);

  if (input.outcome === "verified") {
    const nextTier = resolveMemberTier({
      ...input.profile,
      identity_verification_status: "verified",
    });
    transaction.update(ref, {
      identity_verification_status: "verified",
      identity_verified_at: FieldValue.serverTimestamp(),
      verification_provider_reference: input.providerReference ?? null,
      member_tier: nextTier,
      updated_at: FieldValue.serverTimestamp(),
    });
    return nextTier;
  }

  transaction.update(ref, {
    identity_verification_status: input.outcome,
    member_tier: "basic",
    updated_at: FieldValue.serverTimestamp(),
  });
  return "basic";
}

// Replaces the former `create_member_profile` signup trigger: every
// authenticated member gets a Basic Member profile on first use.
export async function loadOrCreateMemberProfile(memberId: string): Promise<MemberProfile> {
  const ref = memberProfileRef(memberId);
  await getAdminFirestore().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (snapshot.exists) return;
    transaction.create(ref, {
      member_id: memberId,
      public_first_name: null,
      public_last_initial: null,
      profile_picture_path: null,
      identity_verification_status: "unverified",
      identity_verified_at: null,
      verification_provider_reference: null,
      successful_handover_count: 0,
      transaction_partner_count: 0,
      successful_partner_ids: [],
      qualifying_partner_ids: [],
      member_tier: "basic",
      is_admin: false,
      active_strike_count: 0,
      suspended_until_ms: null,
      has_tier_blocker: false,
      is_restricted: false,
      seller_activated: false,
      public_location: null,
      created_at: FieldValue.serverTimestamp(),
      updated_at: FieldValue.serverTimestamp(),
    });
  });

  const snapshot = await ref.get();
  const profile = snapshot.data() as MemberProfile | undefined;
  if (profile === undefined) throw new Error("Authenticated member profile is unavailable.");
  return profile;
}
