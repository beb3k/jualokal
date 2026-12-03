import { createServerFn } from "@tanstack/react-start";
import { deleteCookie, getCookie } from "@tanstack/react-start/server";
import { FieldValue } from "firebase-admin/firestore";

import {
  getAdminAuth,
  getAdminFirestore,
  isMemberSuspended,
  marketplaceOrdersCollection,
  memberProfileRef,
  resolveMemberTier,
  sellerListingsCollection,
  type MarketplaceOrderDocument,
  type MemberProfile,
  type SellerListingDocument,
} from "./firebase.server";
import {
  BUYER_DISCOVERY_RADIUS_KM,
  haversineDistanceKm,
  isActiveOrderStatus,
  isValidPaymentMethod,
  normalizeOrderStatus,
  type EscrowStatus,
  type MarketplaceOrderItem,
  type NearbyListingItem,
  type PaymentMethod,
} from "@/buyer-domain";
import { DISCOVERY_CATEGORIES, type DiscoveryCategory } from "@/discovery";
import type { MapPoint } from "@/map-points";
import {
  isValidListingPhotoDataUrl,
  isValidMapPoint,
  type SellerListingCategory,
  type SellerListingCondition,
} from "@/seller-domain";
import { MEMBER_TIER_LIMITS, formatMemberTierLabel } from "@/trust";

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

function formatPublicIdentity(profile: MemberProfile | undefined): string {
  if (!profile || !profile.public_first_name) return "Member";
  return [profile.public_first_name, profile.public_last_initial]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(" ");
}

type NearbyListingsInput = {
  lat: number;
  lng: number;
  category: DiscoveryCategory;
};

type CreateBuyerOrderInput = {
  listingId: string;
  paymentMethod: PaymentMethod;
};

function parseNearbyListingsInput(input: unknown): NearbyListingsInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Koordinat pencarian tidak valid.");
  }
  const data = input as Record<string, unknown>;
  const point: MapPoint = {
    lat: typeof data.lat === "number" ? data.lat : Number.NaN,
    lng: typeof data.lng === "number" ? data.lng : Number.NaN,
  };
  if (!isValidMapPoint(point)) {
    throw new Error("Koordinat pencarian tidak valid.");
  }
  const category =
    typeof data.category === "string" &&
    (DISCOVERY_CATEGORIES as readonly string[]).includes(data.category)
      ? (data.category as DiscoveryCategory)
      : "All";

  return { lat: point.lat, lng: point.lng, category };
}

function parseCreateBuyerOrderInput(input: unknown): CreateBuyerOrderInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Data pesanan tidak valid.");
  }
  const data = input as Record<string, unknown>;
  const listingId = typeof data.listingId === "string" ? data.listingId.trim() : "";
  if (listingId.length === 0 || listingId.length > 128) {
    throw new Error("ID barang tidak valid.");
  }
  if (!isValidPaymentMethod(data.paymentMethod)) {
    throw new Error("Pilih metode pembayaran yang tersedia.");
  }
  return { listingId, paymentMethod: data.paymentMethod };
}

async function fetchProfilesByIds(ids: Iterable<string>): Promise<Map<string, MemberProfile>> {
  const uniqueIds = Array.from(new Set(ids)).filter((id) => id.length > 0);
  const map = new Map<string, MemberProfile>();
  if (uniqueIds.length === 0) return map;

  const refs = uniqueIds.map((id) => memberProfileRef(id));
  const snapshots = await getAdminFirestore().getAll(...refs);
  for (const snap of snapshots) {
    if (!snap.exists) continue;
    const data = snap.data() as MemberProfile | undefined;
    if (data) map.set(snap.id, data);
  }
  return map;
}

export const getNearbyActiveListings = createServerFn({ method: "GET" })
  .validator(parseNearbyListingsInput)
  .handler(async ({ data }): Promise<NearbyListingItem[]> => {
    const user = await getSessionUser();
    if (user === null) return [];

    const requesterSnap = await memberProfileRef(user.id).get();
    const requester = requesterSnap.data() as MemberProfile | undefined;
    if (
      !requester ||
      !requester.public_first_name ||
      requester.is_restricted ||
      isMemberSuspended(requester)
    ) {
      return [];
    }

    const baseQuery = sellerListingsCollection().where("status", "==", "active");
    const snapshot =
      data.category !== "All"
        ? await baseQuery.where("category", "==", data.category).get()
        : await baseQuery.get();

    const origin: MapPoint = { lat: data.lat, lng: data.lng };
    const activeDocs: Array<{ id: string; raw: SellerListingDocument }> = [];

    for (const doc of snapshot.docs) {
      const raw = doc.data() as Partial<SellerListingDocument>;
      if (
        typeof raw.seller_id !== "string" ||
        typeof raw.title !== "string" ||
        typeof raw.category !== "string" ||
        typeof raw.condition !== "string" ||
        typeof raw.description !== "string" ||
        typeof raw.price_idr !== "number"
      ) {
        continue;
      }
      activeDocs.push({ id: doc.id, raw: raw as SellerListingDocument });
    }

    if (activeDocs.length === 0) return [];

    const sellerProfiles = await fetchProfilesByIds(activeDocs.map((entry) => entry.raw.seller_id));
    const results: NearbyListingItem[] = [];

    for (const { id, raw } of activeDocs) {
      const sellerProfile = sellerProfiles.get(raw.seller_id);
      if (sellerProfile?.is_restricted || isMemberSuspended(sellerProfile)) continue;

      // Always filter and measure distance strictly against the locked public_location
      // (never home_anchor) so every returned pin sits cleanly inside Buyer's 10 km circle.
      const effectivePublicLocation = isValidMapPoint(sellerProfile?.public_location)
        ? sellerProfile.public_location
        : isValidMapPoint(raw.public_location)
          ? raw.public_location
          : null;
      if (!effectivePublicLocation) continue;

      const distanceKm = haversineDistanceKm(origin, effectivePublicLocation);
      if (distanceKm > BUYER_DISCOVERY_RADIUS_KM) continue;

      // Privacy boundary: expose ONLY public_location, public identity, and unified memberTier.
      // Never return home_anchor, home_anchor_address, or home_anchor_landmark.
      results.push({
        id,
        sellerId: raw.seller_id,
        sellerPublicIdentity: formatPublicIdentity(sellerProfile),
        sellerMemberTier: resolveMemberTier(sellerProfile),
        isOwnListing: raw.seller_id === user.id,
        title: raw.title,
        category: raw.category as SellerListingCategory,
        condition: raw.condition as SellerListingCondition,
        description: raw.description,
        priceIdr: raw.price_idr,
        photoDataUrl: isValidListingPhotoDataUrl(raw.photo_data_url) ? raw.photo_data_url : null,
        publicLocation: effectivePublicLocation,
        distanceKm: Number(distanceKm.toFixed(2)),
        createdAtMs: raw.created_at?.toMillis?.() ?? Date.now(),
      });
    }

    results.sort((a, b) => a.distanceKm - b.distanceKm || b.createdAtMs - a.createdAtMs);
    return results;
  });

export const createBuyerOrder = createServerFn({ method: "POST" })
  .validator(parseCreateBuyerOrderInput)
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

      const buyerRef = memberProfileRef(user.id);
      const listingRef = sellerListingsCollection().doc(data.listingId);
      const ordersCol = marketplaceOrdersCollection();

      try {
        const created = await getAdminFirestore().runTransaction(async (transaction) => {
          const [buyerSnap, listingSnap] = await Promise.all([
            transaction.get(buyerRef),
            transaction.get(listingRef),
          ]);

          const buyer = buyerSnap.data() as MemberProfile | undefined;
          if (
            !buyer ||
            !buyer.public_first_name ||
            buyer.is_restricted ||
            isMemberSuspended(buyer)
          ) {
            throw new Error("Akun Anda belum memenuhi syarat untuk membuat pesanan.");
          }

          const buyerTier = resolveMemberTier(buyer);
          const maxActivePurchases = MEMBER_TIER_LIMITS[buyerTier].activePurchases;
          const buyerOrdersSnap = await transaction.get(
            ordersCol.where("buyer_id", "==", user.id),
          );
          const activeBuyerOrders = buyerOrdersSnap.docs.filter((doc) => {
            const rawOrder = doc.data() as Partial<MarketplaceOrderDocument>;
            return isActiveOrderStatus(normalizeOrderStatus(rawOrder.status));
          }).length;
          if (activeBuyerOrders >= maxActivePurchases) {
            throw new Error(
              `${formatMemberTierLabel(buyerTier)} active Purchase Commitment limit (${maxActivePurchases}) reached.`,
            );
          }

          if (!listingSnap.exists) {
            throw new Error("Barang tidak ditemukan.");
          }
          const listing = listingSnap.data() as Partial<SellerListingDocument>;
          if (
            typeof listing.seller_id !== "string" ||
            typeof listing.title !== "string" ||
            typeof listing.category !== "string" ||
            typeof listing.condition !== "string" ||
            typeof listing.price_idr !== "number"
          ) {
            throw new Error("Data barang tidak lengkap.");
          }

          if (listing.seller_id === user.id) {
            throw new Error("Anda tidak dapat membeli barang milik akun Anda sendiri.");
          }

          if (listing.status !== "active") {
            throw new Error(
              "Barang ini sudah dikunci oleh pembeli lain atau tidak lagi tersedia.",
            );
          }

          const sellerSnap = await transaction.get(memberProfileRef(listing.seller_id));
          const sellerProfile = sellerSnap.data() as MemberProfile | undefined;
          if (sellerProfile?.is_restricted || isMemberSuspended(sellerProfile)) {
            throw new Error("Barang ini sedang tidak tersedia.");
          }

          const photoDataUrl = isValidListingPhotoDataUrl(listing.photo_data_url)
            ? listing.photo_data_url
            : null;
          const orderRef = ordersCol.doc();
          const nowMs = Date.now();

          transaction.update(listingRef, {
            status: "reserved",
            updated_at: FieldValue.serverTimestamp(),
          });

          transaction.create(orderRef, {
            listing_id: listingRef.id,
            buyer_id: user.id,
            seller_id: listing.seller_id,
            listing_snapshot: {
              title: listing.title,
              photo_data_url: photoDataUrl,
              price_idr: listing.price_idr,
              category: listing.category as SellerListingCategory,
              condition: listing.condition as SellerListingCondition,
            },
            payment_method: data.paymentMethod,
            escrow_status: "held",
            status: "awaiting_seller",
            handover_point: null,
            handover_address: null,
            handover_landmark: null,
            handover_time: null,
            accepted_at: null,
            completed_at: null,
            buyer_satisfied: false,
            dispute_reason: null,
            dispute_note: null,
            dispute_photo_url: null,
            disputed_at: null,
            resolved_at: null,
            created_at: FieldValue.serverTimestamp(),
            updated_at: FieldValue.serverTimestamp(),
          });

          const item: MarketplaceOrderItem = {
            id: orderRef.id,
            listingId: listingRef.id,
            buyerId: user.id,
            sellerId: listing.seller_id,
            role: "buyer",
            counterpartyName: formatPublicIdentity(sellerProfile),
            listingSnapshot: {
              title: listing.title,
              photoDataUrl,
              priceIdr: listing.price_idr,
              category: listing.category as SellerListingCategory,
              condition: listing.condition as SellerListingCondition,
            },
            paymentMethod: data.paymentMethod,
            escrowStatus: "held",
            status: "awaiting_seller",
            handoverPoint: null,
            handoverAddress: null,
            handoverLandmark: null,
            handoverTime: null,
            acceptedAtMs: null,
            completedAtMs: null,
            buyerSatisfied: false,
            disputeReason: null,
            disputeNote: null,
            disputePhotoUrl: null,
            disputedAtMs: null,
            resolvedAtMs: null,
            createdAtMs: nowMs,
          };
          return item;
        });

        return { ok: true, order: created };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Pesanan gagal diproses. Coba lagi.",
        };
      }
    },
  );

export const getMyOrders = createServerFn({ method: "GET" }).handler(
  async (): Promise<MarketplaceOrderItem[]> => {
    const user = await getSessionUser();
    if (user === null) return [];

    const ordersCol = marketplaceOrdersCollection();
    const [asBuyerSnap, asSellerSnap] = await Promise.all([
      ordersCol.where("buyer_id", "==", user.id).get(),
      ordersCol.where("seller_id", "==", user.id).get(),
    ]);

    const rawEntries: Array<{
      id: string;
      role: "buyer" | "seller";
      raw: MarketplaceOrderDocument;
      counterpartyId: string;
    }> = [];
    const seen = new Set<string>();

    for (const doc of asBuyerSnap.docs) {
      if (seen.has(doc.id)) continue;
      seen.add(doc.id);
      const raw = doc.data() as Partial<MarketplaceOrderDocument>;
      if (!raw.listing_snapshot || typeof raw.seller_id !== "string") continue;
      rawEntries.push({
        id: doc.id,
        role: "buyer",
        raw: raw as MarketplaceOrderDocument,
        counterpartyId: raw.seller_id,
      });
    }

    for (const doc of asSellerSnap.docs) {
      if (seen.has(doc.id)) continue;
      seen.add(doc.id);
      const raw = doc.data() as Partial<MarketplaceOrderDocument>;
      if (!raw.listing_snapshot || typeof raw.buyer_id !== "string") continue;
      rawEntries.push({
        id: doc.id,
        role: "seller",
        raw: raw as MarketplaceOrderDocument,
        counterpartyId: raw.buyer_id,
      });
    }

    if (rawEntries.length === 0) return [];

    const profiles = await fetchProfilesByIds(rawEntries.map((entry) => entry.counterpartyId));
    const orders: MarketplaceOrderItem[] = rawEntries.map(({ id, role, raw, counterpartyId }) => ({
      id,
      listingId: raw.listing_id,
      buyerId: raw.buyer_id,
      sellerId: raw.seller_id,
      role,
      counterpartyName: formatPublicIdentity(profiles.get(counterpartyId)),
      listingSnapshot: {
        title: raw.listing_snapshot.title,
        photoDataUrl: isValidListingPhotoDataUrl(raw.listing_snapshot.photo_data_url)
          ? raw.listing_snapshot.photo_data_url
          : null,
        priceIdr: raw.listing_snapshot.price_idr,
        category: raw.listing_snapshot.category,
        condition: raw.listing_snapshot.condition,
      },
      paymentMethod: isValidPaymentMethod(raw.payment_method) ? raw.payment_method : "qris",
      escrowStatus: (raw.escrow_status ?? "held") as EscrowStatus,
      status: normalizeOrderStatus(raw.status),
      handoverPoint: isValidMapPoint(raw.handover_point) ? raw.handover_point : null,
      handoverAddress:
        typeof raw.handover_address === "string" ? raw.handover_address : null,
      handoverLandmark:
        typeof raw.handover_landmark === "string" ? raw.handover_landmark : null,
      handoverTime: typeof raw.handover_time === "string" ? raw.handover_time : null,
      acceptedAtMs: raw.accepted_at?.toMillis?.() ?? null,
      completedAtMs: raw.completed_at?.toMillis?.() ?? null,
      buyerSatisfied: Boolean(raw.buyer_satisfied),
      disputeReason: typeof raw.dispute_reason === "string" ? raw.dispute_reason : null,
      disputeNote: typeof raw.dispute_note === "string" ? raw.dispute_note : null,
      disputePhotoUrl: isValidListingPhotoDataUrl(raw.dispute_photo_url)
        ? raw.dispute_photo_url
        : null,
      disputedAtMs: raw.disputed_at?.toMillis?.() ?? null,
      resolvedAtMs: raw.resolved_at?.toMillis?.() ?? null,
      createdAtMs: raw.created_at?.toMillis?.() ?? Date.now(),
    }));

    orders.sort((a, b) => b.createdAtMs - a.createdAtMs);
    return orders;
  },
);
