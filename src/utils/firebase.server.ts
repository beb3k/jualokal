import { getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import type { Timestamp } from "firebase-admin/firestore";

import { firebaseEmulatorHosts, getFirebaseProjectId, useFirebaseEmulators } from "./firebase-config";
import type { EscrowStatus, OrderStatus, PaymentMethod } from "@/buyer-domain";
import type { MapPoint } from "@/map-points";
import type {
  SellerListingCategory,
  SellerListingCondition,
  SellerTier,
} from "@/seller-domain";

export type IdentityVerificationStatus = "unverified" | "simulated_verified";
export type BuyerTier = "verified_buyer" | "reliable_buyer" | "trusted_buyer";
export type { SellerTier };

// Firestore document `member_profiles/{memberId}`. Field names mirror the former
// Postgres table so the privacy boundaries stay easy to compare.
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
  buyer_tier: BuyerTier;
  buyer_strike_expires_ms?: number;
  trade_suspended_until_ms?: number;
  is_restricted: boolean;
  seller_activated?: boolean;
  member_tier?: SellerTier;
  seller_tier?: SellerTier;
  checkout_listing_id?: string;
  checkout_expires_ms?: number;
  satisfied_transactions_count?: number;
  home_anchor?: MapPoint | null;
  public_location?: MapPoint | null;
  home_anchor_address?: string | null;
  home_anchor_landmark?: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
};

export type SellerListingDocument = {
  seller_id: string;
  title: string;
  category: SellerListingCategory;
  condition: SellerListingCondition;
  description: string;
  price_idr: number;
  photo_ids?: string[];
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
  escrow_status: EscrowStatus;
  status: OrderStatus;
  handover_point: MapPoint | null;
  handover_address: string | null;
  handover_landmark: string | null;
  handover_time: string | null;
  handover_start_ms?: number | null;
  accepted_at: Timestamp | null;
  completed_at: Timestamp | null;
  buyer_satisfied: boolean;
  cancellation_reason?: "buyer_contact_block";
  strike_expires_ms?: number;
  dispute_reason?: string | null;
  dispute_note?: string | null;
  dispute_photo_url?: string | null;
  disputed_at?: Timestamp | null;
  resolved_at?: Timestamp | null;
  created_at: Timestamp;
  updated_at: Timestamp;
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

export const MEMBER_PROFILES = "member_profiles";
export const SELLER_LISTINGS = "listings";
export const MARKETPLACE_ORDERS = "orders";
export const ORDER_MESSAGES_SUBCOLLECTION = "messages";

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

export function sellerListingsCollection() {
  return getAdminFirestore().collection(SELLER_LISTINGS);
}

export function marketplaceOrdersCollection() {
  return getAdminFirestore().collection(MARKETPLACE_ORDERS);
}

export function orderMessagesCollection(orderId: string) {
  return marketplaceOrdersCollection().doc(orderId).collection(ORDER_MESSAGES_SUBCOLLECTION);
}

// Replaces the former `create_member_profile` signup trigger: every
// authenticated member gets an unverified profile on first use.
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
      buyer_tier: "verified_buyer",
      is_restricted: false,
      seller_activated: false,
      seller_tier: "basic",
      satisfied_transactions_count: 0,
      home_anchor: null,
      public_location: null,
      home_anchor_address: null,
      home_anchor_landmark: null,
      created_at: FieldValue.serverTimestamp(),
      updated_at: FieldValue.serverTimestamp(),
    });
  });

  const snapshot = await ref.get();
  const profile = snapshot.data() as MemberProfile | undefined;
  if (profile === undefined) throw new Error("Authenticated member profile is unavailable.");
  return profile;
}
