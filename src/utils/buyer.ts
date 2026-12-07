import { wibDate } from "@/chat";
import { blockedMemberIds, contactBlockRef } from "./contact-block.server";
import { CHECKOUT_HOLD_MS } from "@/checkout";
import { createServerFn } from "@tanstack/react-start";
import { deleteCookie, getCookie } from "@tanstack/react-start/server";
import { FieldValue } from "firebase-admin/firestore";

import {
  getAdminAuth,
  getAdminFirestore,
  isMemberSuspended,
  marketplaceOrdersCollection,
  memberProfileRef,
  pendingPaymentsForHold,
  resolveMemberTier,
  sellerListingsCollection,
  sellerPrivateProfileRef,
  type MarketplaceOrderDocument,
  type MemberProfile,
  type SellerListingDocument,
  type SellerPrivateProfileDocument,
} from "./firebase.server";
import {
  nearbyDistanceBand,
  compareNearbyListings,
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
import { isPhotoId, photoUrl } from "@/photo-domain";
import {
  listingPhotos,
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
  holdUntil: number;
};

function parseNearbyListingsInput(input: unknown): NearbyListingsInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Invalid browsing location.");
  }
  const data = input as Record<string, unknown>;
  const point: MapPoint = {
    lat: typeof data.lat === "number" ? data.lat : Number.NaN,
    lng: typeof data.lng === "number" ? data.lng : Number.NaN,
  };
  if (!isValidMapPoint(point)) {
    throw new Error("Invalid browsing location.");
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
  if (typeof data.holdUntil !== "number" || !Number.isSafeInteger(data.holdUntil)) throw new Error("Invalid checkout hold.");
  return { listingId, paymentMethod: data.paymentMethod, holdUntil: data.holdUntil };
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

async function fetchPrivateSellersByIds(
  ids: Iterable<string>,
): Promise<Map<string, Partial<SellerPrivateProfileDocument>>> {
  const uniqueIds = Array.from(new Set(ids)).filter((id) => id.length > 0);
  const map = new Map<string, Partial<SellerPrivateProfileDocument>>();
  if (uniqueIds.length === 0) return map;

  const refs = uniqueIds.map((id) => sellerPrivateProfileRef(id));
  const snapshots = await getAdminFirestore().getAll(...refs);
  for (const snap of snapshots) {
    if (!snap.exists) continue;
    const data = snap.data() as Partial<SellerPrivateProfileDocument> | undefined;
    if (data) map.set(snap.id, data);
  }
  return map;
}

export const getNearbyActiveListings = createServerFn({ method: "POST" })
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
        raw.seller_id === user.id ||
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

    const sellerIds = activeDocs.map(entry => entry.raw.seller_id);
    const [sellerProfiles, sellerPrivateProfiles, blocked] = await Promise.all([
      fetchProfilesByIds(sellerIds),
      fetchPrivateSellersByIds(sellerIds),
      blockedMemberIds(user.id, sellerIds),
    ]);
    const results: NearbyListingItem[] = [];

    for (const { id, raw } of activeDocs) {
      if (blocked.has(raw.seller_id)) continue;
      const sellerProfile = sellerProfiles.get(raw.seller_id);
      const privateSeller = sellerPrivateProfiles.get(raw.seller_id);
      if (sellerProfile?.is_restricted || isMemberSuspended(sellerProfile)) continue;
      const legacyAnchor = (sellerProfile as Record<string, unknown> | undefined)?.home_anchor;
      const anchor = isValidMapPoint(privateSeller?.home_anchor)
        ? privateSeller.home_anchor
        : isValidMapPoint(legacyAnchor)
          ? legacyAnchor
          : null;
      const marker = isValidMapPoint(sellerProfile?.public_location)
        ? sellerProfile.public_location
        : isValidMapPoint(raw.public_location)
          ? raw.public_location
          : null;
      if (!anchor || !marker) continue;
      // Older records can have the private point copied into the public marker.
      if (marker.lat === anchor.lat && marker.lng === anchor.lng) continue;
      const distanceBand = nearbyDistanceBand(haversineDistanceKm(origin, anchor));
      if (!distanceBand) continue;

      const photos = listingPhotos(raw);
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
        disclosure: raw.condition_disclosure ?? "",
        specifications: raw.specifications ?? "",
        revision: raw.revision ?? 0,
        priceIdr: raw.price_idr,
        photos,
        photoDataUrl: photos[0] ?? null,
        publicLocation: { lat: marker.lat, lng: marker.lng },
        distanceBand,
        createdAtMs: raw.created_at?.toMillis?.() ?? 0,
      });
    }

    results.sort(compareNearbyListings);
    return results;
  });

function parseHoldInput(input: unknown) {
  const data = input as { listingId?: unknown; revision?: unknown } | null;
  if (!data || typeof data.listingId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(data.listingId) ||
      typeof data.revision !== "number" || !Number.isSafeInteger(data.revision)) throw new Error("Invalid listing.");
  return { listingId: data.listingId, revision: data.revision };
}

export const startListingHold = createServerFn({ method: "POST" })
  .validator(parseHoldInput)
  .handler(async ({ data }) => {
    const user = await getSessionUser();
    if (!user) throw new Error("Sign in to start checkout.");
    const ref = sellerListingsCollection().doc(data.listingId);
    const buyerRef = memberProfileRef(user.id);
    return getAdminFirestore().runTransaction(async tx => {
      const [item, member] = await tx.getAll(ref, buyerRef);
      const listing = item.data() as SellerListingDocument | undefined;
      const buyer = member.data() as MemberProfile | undefined;
      if (!buyer || !buyer.public_first_name || buyer.is_restricted || isMemberSuspended(buyer)) throw new Error("Checkout unavailable.");
      if (!listing || listing.status !== "active" || listing.seller_id === user.id) throw new Error("This listing is unavailable.");
      const seller = (await tx.get(memberProfileRef(listing.seller_id))).data();
      if (!seller || seller.is_restricted || (seller.trade_suspended_until_ms ?? 0) > Date.now()) throw new Error("This listing is unavailable.");
      if ((buyer.trade_suspended_until_ms ?? 0) > Date.now()) throw new Error("Buying is temporarily suspended.");
      if ((await tx.get(contactBlockRef(user.id, listing.seller_id))).get("active")) throw new Error("Checkout is unavailable between these members.");
      if ((listing.revision ?? 0) !== data.revision) throw new Error("This listing changed. Refresh before checkout.");
      const now = Date.now();
      if ((buyer.checkout_expires_ms ?? 0) > now && buyer.checkout_listing_id !== ref.id) throw new Error("Finish or cancel your current checkout.");
      if ((listing.hold_until_ms ?? 0) > now) {
        if (listing.hold_buyer_id !== user.id) throw new Error("Another buyer is checking out.");
        return listing.hold_until_ms!;
      }
      const until = now + CHECKOUT_HOLD_MS;
      tx.update(ref, { hold_buyer_id: user.id, hold_until_ms: until });
      tx.update(buyerRef, { checkout_listing_id: ref.id, checkout_expires_ms: until });
      return until;
    });
  });

export const cancelListingHold = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const data = input as { listingId: string; until: number };
    if (!data || typeof data.listingId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(data.listingId) ||
        !Number.isSafeInteger(data.until)) throw new Error("Invalid checkout hold.");
    return data;
  })
  .handler(async ({ data }) => {
    const user = await getSessionUser();
    if (!user) return;
    const ref = sellerListingsCollection().doc(data.listingId);
    const buyerRef = memberProfileRef(user.id);
    await getAdminFirestore().runTransaction(async tx => {
      const [listing, buyer] = await tx.getAll(ref, buyerRef);
      const pendingPayment = await tx.get(pendingPaymentsForHold(ref.id, user.id, data.until).limit(1));
      if (!pendingPayment.empty) return;

      if (listing.get("hold_buyer_id") === user.id && listing.get("hold_until_ms") === data.until) {
        tx.update(ref, { hold_buyer_id: FieldValue.delete(), hold_until_ms: FieldValue.delete() });
      }
      if (buyer.get("checkout_listing_id") === ref.id && buyer.get("checkout_expires_ms") === data.until) {
        tx.update(buyerRef, { checkout_listing_id: FieldValue.delete(), checkout_expires_ms: FieldValue.delete() });
      }
    });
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

          if (listing.hold_buyer_id !== user.id || listing.hold_until_ms !== data.holdUntil || data.holdUntil <= Date.now()) {
            throw new Error("Your checkout hold has expired. Open the listing again.");
          }
          const sellerSnap = await transaction.get(memberProfileRef(listing.seller_id));
          const sellerProfile = sellerSnap.data() as MemberProfile | undefined;
          if ((buyer.trade_suspended_until_ms ?? 0) > Date.now()) throw new Error("Buying is temporarily suspended.");
          if ((await transaction.get(contactBlockRef(user.id, listing.seller_id))).get("active")) throw new Error("Checkout is unavailable between these members.");
          if ((buyer.buyer_strike_expires_ms ?? 0) > Date.now()) {
            const commitments = await transaction.get(ordersCol.where("buyer_id", "==", user.id).where("escrow_status", "==", "held").limit(1));
            if (!commitments.empty) throw new Error("Your current buyer tier permits one active purchase.");
          }
          if (sellerProfile?.is_restricted || isMemberSuspended(sellerProfile) || (sellerProfile?.trade_suspended_until_ms ?? 0) > Date.now()) {
            throw new Error("Barang ini sedang tidak tersedia.");
          }

          const photoDataUrl = listingPhotos(listing)[0] ?? null;
          const orderRef = ordersCol.doc();
          const nowMs = Date.now();

          transaction.update(listingRef, {
            status: "reserved",
            hold_buyer_id: FieldValue.delete(),
            hold_until_ms: FieldValue.delete(),
            updated_at: FieldValue.serverTimestamp(),
          });

          transaction.update(buyerRef, { checkout_listing_id: FieldValue.delete(), checkout_expires_ms: FieldValue.delete() });
          transaction.create(getAdminFirestore().collection("chat_threads").doc("order_" + orderRef.id), {
            kind: "order", subject_id: orderRef.id, title: listing.title, buyer_id: user.id, seller_id: listing.seller_id,
            last_message_text: null,
            updated_at: FieldValue.serverTimestamp(),
          });
          transaction.create(orderRef, {
            listing_id: listingRef.id,
            buyer_id: user.id,
            seller_id: listing.seller_id,
            listing_snapshot: {
              title: listing.title,
              ...(listing.photo_ids?.length && listing.photo_ids[0] !== "legacy" ? { photo_ids: [listing.photo_ids[0]] } : { photo_data_url: photoDataUrl }),
              price_idr: listing.price_idr,
              category: listing.category as SellerListingCategory,
              condition: listing.condition as SellerListingCondition,
            },
            payment_method: data.paymentMethod,
            payment_id: null,
            midtrans_order_id: `JLK-DIRECT-${nowMs}`,
            settlement_history: [
              {
                eventId: `evt_direct_${nowMs}`,
                status: "escrow_held",
                midtransTransactionStatus: "settlement",
                source: "server_webhook_sandbox",
                note: "Pembayaran tercatat server-side; Escrow ditahan aman.",
                atMs: nowMs,
              },
            ],
            escrow_status: "held",
            status: "awaiting_seller",
            safety_hold: false,
            safety_report_id: null,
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
            dispute_photo_urls: [],
            dispute_photo_ids: [],
            dispute_resolution_decision: null,
            dispute_resolution_reason: null,
            dispute_resolved_by: null,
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
            paymentId: null,
            midtransOrderId: `JLK-DIRECT-${nowMs}`,
            paymentVerifiedAtMs: nowMs,
            settlementHistory: [
              {
                eventId: `evt_direct_${nowMs}`,
                status: "escrow_held",
                midtransTransactionStatus: "settlement",
                source: "server_webhook_sandbox",
                note: "Pembayaran tercatat server-side; Escrow ditahan aman.",
                atMs: nowMs,
              },
            ],
            escrowStatus: "held",
            status: "awaiting_seller",
            safetyHold: false,
            safetyReportId: null,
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
            disputePhotoUrls: [],
            disputePhotoIds: [],
            disputeResolutionDecision: null,
            disputeResolutionReason: null,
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
    const orders: MarketplaceOrderItem[] = rawEntries.map(({ id, role, raw, counterpartyId }) => {
      const disputePhotoIds = Array.isArray(raw.dispute_photo_ids)
        ? raw.dispute_photo_ids.filter((photoId): photoId is string => isPhotoId(photoId))
        : [];
      const rawUrls = Array.isArray(raw.dispute_photo_urls)
        ? raw.dispute_photo_urls.filter(
            (url): url is string =>
              typeof url === "string" &&
              (url.startsWith("/api/photos?id=") || isValidListingPhotoDataUrl(url)),
          )
        : [];
      const fallbackLegacy = isValidListingPhotoDataUrl(raw.dispute_photo_url)
        ? [raw.dispute_photo_url]
        : [];
      const disputePhotoUrls = Array.from(
        new Set([...disputePhotoIds.map(photoUrl), ...rawUrls, ...fallbackLegacy]),
      ).slice(0, 5);

      return {
        id,
        listingId: raw.listing_id,
        buyerId: raw.buyer_id,
        sellerId: raw.seller_id,
        role,
        counterpartyName: formatPublicIdentity(profiles.get(counterpartyId)),
        listingSnapshot: {
          title: raw.listing_snapshot.title,
          photoDataUrl: listingPhotos(raw.listing_snapshot)[0] ?? null,
          priceIdr: raw.listing_snapshot.price_idr,
          category: raw.listing_snapshot.category,
          condition: raw.listing_snapshot.condition,
        },
        paymentMethod: isValidPaymentMethod(raw.payment_method) ? raw.payment_method : "qris",
        paymentId: typeof raw.payment_id === "string" ? raw.payment_id : null,
        midtransOrderId:
          typeof raw.midtrans_order_id === "string" ? raw.midtrans_order_id : null,
        paymentVerifiedAtMs: raw.payment_verified_at?.toMillis?.() ?? null,
        settlementHistory: Array.isArray(raw.settlement_history)
          ? raw.settlement_history
          : [],
        escrowStatus: (raw.escrow_status ?? "held") as EscrowStatus,
        status: normalizeOrderStatus(raw.status),
        safetyHold: Boolean(raw.safety_hold),
        safetyReportId:
          typeof raw.safety_report_id === "string" ? raw.safety_report_id : null,
        handoverPoint: isValidMapPoint(raw.handover_point) ? raw.handover_point : null,
        handoverAddress:
          typeof raw.handover_address === "string" ? raw.handover_address : null,
        handoverLandmark:
          typeof raw.handover_landmark === "string" ? raw.handover_landmark : null,
        handoverDate: raw.handover_start_ms ? wibDate(raw.handover_start_ms) : null,
        handoverTime: typeof raw.handover_time === "string" ? raw.handover_time : null,
        acceptedAtMs: raw.accepted_at?.toMillis?.() ?? null,
        completedAtMs: raw.completed_at?.toMillis?.() ?? null,
        buyerSatisfied: Boolean(raw.buyer_satisfied),
        cancelledByBuyerBlock: raw.cancellation_reason === "buyer_contact_block",
        ...(role === "buyer" && raw.strike_expires_ms
          ? { strikeExpiresMs: raw.strike_expires_ms }
          : {}),
        disputeReason: typeof raw.dispute_reason === "string" ? raw.dispute_reason : null,
        disputeNote: typeof raw.dispute_note === "string" ? raw.dispute_note : null,
        disputePhotoUrl: disputePhotoUrls[0] ?? null,
        disputePhotoUrls,
        disputePhotoIds,
        disputeResolutionDecision:
          raw.dispute_resolution_decision === "refund_buyer" ||
          raw.dispute_resolution_decision === "release_seller"
            ? raw.dispute_resolution_decision
            : null,
        disputeResolutionReason:
          typeof raw.dispute_resolution_reason === "string"
            ? raw.dispute_resolution_reason
            : null,
        disputedAtMs: raw.disputed_at?.toMillis?.() ?? null,
        resolvedAtMs: raw.resolved_at?.toMillis?.() ?? null,
        createdAtMs: raw.created_at?.toMillis?.() ?? Date.now(),
      };
    });

    orders.sort((a, b) => b.createdAtMs - a.createdAtMs);
    return orders;
  },
);
