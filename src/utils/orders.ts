import { createServerFn } from "@tanstack/react-start";
import { deleteCookie, getCookie } from "@tanstack/react-start/server";
import { FieldValue } from "firebase-admin/firestore";

import {
  getAdminAuth,
  getAdminFirestore,
  hasProfileTierBlocker,
  isIdentityVerifiedStatus,
  isMemberSuspended,
  marketplaceOrdersCollection,
  memberProfileRef,
  orderMessagesCollection,
  sellerListingsCollection,
  sellerPrivateProfileRef,
  type MarketplaceOrderDocument,
  type MemberProfile,
  type OrderMessageDocument,
  type SellerPrivateProfileDocument,
} from "./firebase.server";
import {
  COD_HANDOVER_MAX_RADIUS_KM,
  haversineDistanceKm,
  isOrderChatReadOnly,
  isValidDisputeReason,
  isValidHandoverTimeWib,
  isValidPaymentMethod,
  normalizeOrderStatus,
  type DisputeReason,
  type EscrowStatus,
  type MarketplaceOrderItem,
  type OrderChatMessageItem,
  type OrderStatus,
} from "@/buyer-domain";
import type { MapPoint } from "@/map-points";
import {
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

function formatPublicIdentity(profile: MemberProfile | undefined): string {
  if (!profile || !profile.public_first_name) return "Member";
  return [profile.public_first_name, profile.public_last_initial]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(" ");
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

function mapOrderToItem(
  orderId: string,
  order: Partial<MarketplaceOrderDocument>,
  role: "buyer" | "seller",
  counterparty: MemberProfile | undefined,
  overrides: Partial<MarketplaceOrderItem> = {},
): MarketplaceOrderItem {
  const snapshot = order.listing_snapshot!;
  const nowMs = Date.now();
  return {
    id: orderId,
    listingId: order.listing_id ?? "",
    buyerId: order.buyer_id ?? "",
    sellerId: order.seller_id ?? "",
    role,
    counterpartyName: formatPublicIdentity(counterparty),
    listingSnapshot: {
      title: snapshot.title,
      photoDataUrl: isValidListingPhotoDataUrl(snapshot.photo_data_url)
        ? snapshot.photo_data_url
        : null,
      priceIdr: snapshot.price_idr,
      category: snapshot.category,
      condition: snapshot.condition,
    },
    paymentMethod: isValidPaymentMethod(order.payment_method) ? order.payment_method : "qris",
    escrowStatus: (order.escrow_status ?? "held") as EscrowStatus,
    status: normalizeOrderStatus(order.status) as OrderStatus,
    handoverPoint: isValidMapPoint(order.handover_point) ? order.handover_point : null,
    handoverAddress:
      typeof order.handover_address === "string" ? order.handover_address : null,
    handoverLandmark:
      typeof order.handover_landmark === "string" ? order.handover_landmark : null,
    handoverTime: typeof order.handover_time === "string" ? order.handover_time : null,
    acceptedAtMs: order.accepted_at?.toMillis?.() ?? null,
    completedAtMs: order.completed_at?.toMillis?.() ?? null,
    buyerSatisfied: Boolean(order.buyer_satisfied),
    disputeReason: typeof order.dispute_reason === "string" ? order.dispute_reason : null,
    disputeNote: typeof order.dispute_note === "string" ? order.dispute_note : null,
    disputePhotoUrl: isValidListingPhotoDataUrl(order.dispute_photo_url)
      ? order.dispute_photo_url
      : null,
    disputedAtMs: order.disputed_at?.toMillis?.() ?? null,
    resolvedAtMs: order.resolved_at?.toMillis?.() ?? null,
    createdAtMs: order.created_at?.toMillis?.() ?? nowMs,
    ...overrides,
  };
}

function parseOrderIdOnly(input: unknown): { orderId: string } {
  if (typeof input !== "object" || input === null) {
    throw new Error("ID pesanan tidak valid.");
  }
  const data = input as Record<string, unknown>;
  const orderId = typeof data.orderId === "string" ? data.orderId.trim() : "";
  if (orderId.length === 0 || orderId.length > 128) {
    throw new Error("ID pesanan tidak valid.");
  }
  return { orderId };
}

type AcceptOrderInput = {
  orderId: string;
  handoverPoint: MapPoint;
  handoverAddress: string;
  handoverLandmark: string | null;
  handoverTime: string;
};

type SendOrderMessageInput = {
  orderId: string;
  text: string;
  isPredefined: boolean;
};

type SubmitComplaintInput = {
  orderId: string;
  reason: DisputeReason;
  note: string;
  photoDataUrl: string | null;
};

function parseAcceptOrderInput(input: unknown): AcceptOrderInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Data titik COD tidak valid.");
  }
  const data = input as Record<string, unknown>;
  const { orderId } = parseOrderIdOnly(data);
  if (!isValidMapPoint(data.handoverPoint)) {
    throw new Error("Pilih titik COD pada peta terlebih dahulu.");
  }
  const handoverAddress =
    typeof data.handoverAddress === "string" ? data.handoverAddress.trim() : "";
  if (handoverAddress.length === 0 || handoverAddress.length > 400) {
    throw new Error("Alamat titik COD wajib diisi.");
  }
  const landmarkRaw =
    typeof data.handoverLandmark === "string" ? data.handoverLandmark.trim() : "";
  if (landmarkRaw.length > 200) {
    throw new Error("Catatan patokan maksimal 200 karakter.");
  }
  if (!isValidHandoverTimeWib(data.handoverTime)) {
    throw new Error(
      "Demi keamanan bersama, jadwal COD hanya tersedia antara pukul 08:00 hingga 18:00 WIB.",
    );
  }

  return {
    orderId,
    handoverPoint: {
      lat: Number(data.handoverPoint.lat.toFixed(6)),
      lng: Number(data.handoverPoint.lng.toFixed(6)),
    },
    handoverAddress,
    handoverLandmark: landmarkRaw.length > 0 ? landmarkRaw : null,
    handoverTime: data.handoverTime.trim(),
  };
}

function parseSendOrderMessageInput(input: unknown): SendOrderMessageInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Pesan tidak valid.");
  }
  const data = input as Record<string, unknown>;
  const { orderId } = parseOrderIdOnly(data);
  const text = typeof data.text === "string" ? data.text.trim() : "";
  if (text.length === 0 || text.length > 500) {
    throw new Error("Tulis pesan antara 1 hingga 500 karakter.");
  }
  const isPredefined = Boolean(data.isPredefined);
  return { orderId, text, isPredefined };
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

export const acceptOrderAndSetHandover = createServerFn({ method: "POST" })
  .validator(parseAcceptOrderInput)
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
            throw new Error("Pesanan tidak ditemukan.");
          }
          const order = orderSnap.data() as Partial<MarketplaceOrderDocument>;
          if (order.seller_id !== user.id) {
            throw new Error("Anda tidak memiliki izin untuk menerima pesanan ini.");
          }
          if (normalizeOrderStatus(order.status) !== "awaiting_seller") {
            throw new Error("Pesanan ini sudah diproses sebelumnya.");
          }
          if (!order.listing_snapshot || typeof order.buyer_id !== "string") {
            throw new Error("Data pesanan tidak lengkap.");
          }

          const seller = sellerSnap.data() as MemberProfile | undefined;
          const privateSeller = privateSellerSnap.data() as
            | Partial<SellerPrivateProfileDocument>
            | undefined;
          if (!seller || seller.is_restricted || isMemberSuspended(seller)) {
            throw new Error("Akun Seller sedang dibatasi.");
          }
          const homeAnchor = isValidMapPoint(privateSeller?.home_anchor)
            ? privateSeller.home_anchor
            : null;
          if (!homeAnchor) {
            throw new Error(
              "Seller Home Anchor is not saved. Set your Home Anchor in Seller Workspace first.",
            );
          }

          const distanceKm = haversineDistanceKm(homeAnchor, data.handoverPoint);
          if (distanceKm > COD_HANDOVER_MAX_RADIUS_KM) {
            throw new Error(
              `Titik COD berjarak ${distanceKm.toFixed(1).replace(".", ",")} km dari Home Anchor Anda (maksimal ${COD_HANDOVER_MAX_RADIUS_KM} km).`,
            );
          }

          const buyerSnap = await transaction.get(memberProfileRef(order.buyer_id));
          const buyer = buyerSnap.data() as MemberProfile | undefined;
          const nowMs = Date.now();

          transaction.update(orderRef, {
            status: "handover_scheduled",
            handover_point: data.handoverPoint,
            handover_address: data.handoverAddress,
            handover_landmark: data.handoverLandmark,
            handover_time: data.handoverTime,
            accepted_at: FieldValue.serverTimestamp(),
            updated_at: FieldValue.serverTimestamp(),
          });

          return mapOrderToItem(orderRef.id, order, "seller", buyer, {
            status: "handover_scheduled",
            handoverPoint: data.handoverPoint,
            handoverAddress: data.handoverAddress,
            handoverLandmark: data.handoverLandmark,
            handoverTime: data.handoverTime,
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
              : "Gagal menyimpan jadwal titik COD. Coba lagi.",
        };
      }
    },
  );

export const confirmOrderReceivedAndSatisfied = createServerFn({ method: "POST" })
  .validator(parseOrderIdOnly)
  .handler(
    async ({
      data,
    }): Promise<
      | {
          ok: true;
          order: MarketplaceOrderItem;
          sellerNextTier: MemberTier;
          sellerHandoverCount: number;
        }
      | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (user === null) {
        return { ok: false, message: "Sesi login berakhir. Silakan masuk kembali." };
      }

      const orderRef = marketplaceOrdersCollection().doc(data.orderId);

      try {
        const outcome = await getAdminFirestore().runTransaction(async (transaction) => {
          const orderSnap = await transaction.get(orderRef);
          if (!orderSnap.exists) {
            throw new Error("Pesanan tidak ditemukan.");
          }
          const order = orderSnap.data() as Partial<MarketplaceOrderDocument>;
          if (order.buyer_id !== user.id) {
            throw new Error("Hanya pembeli pesanan ini yang dapat mengonfirmasi penerimaan.");
          }
          if (normalizeOrderStatus(order.status) !== "handover_scheduled") {
            throw new Error(
              "Pesanan belum berada pada tahap jadwal serah-terima COD atau sudah selesai.",
            );
          }
          if (
            !order.listing_snapshot ||
            typeof order.seller_id !== "string" ||
            typeof order.listing_id !== "string"
          ) {
            throw new Error("Data pesanan tidak lengkap.");
          }

          const buyerRef = memberProfileRef(user.id);
          const sellerRef = memberProfileRef(order.seller_id);
          const listingRef = sellerListingsCollection().doc(order.listing_id);
          const [buyerSnap, sellerSnap, listingSnap] = await Promise.all([
            transaction.get(buyerRef),
            transaction.get(sellerRef),
            transaction.get(listingRef),
          ]);

          const buyer = buyerSnap.data() as MemberProfile | undefined;
          const seller = sellerSnap.data() as MemberProfile | undefined;
          const sellerProgress = seller
            ? buildHandoverProfileUpdate(seller, user.id)
            : null;
          const buyerProgress = buyer
            ? buildHandoverProfileUpdate(buyer, order.seller_id)
            : null;
          const nowMs = Date.now();

          transaction.update(orderRef, {
            status: "completed",
            escrow_status: "released",
            buyer_satisfied: true,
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

          const updatedOrder = mapOrderToItem(orderRef.id, order, "buyer", seller, {
            escrowStatus: "released",
            status: "completed",
            completedAtMs: nowMs,
            buyerSatisfied: true,
          });

          return {
            order: updatedOrder,
            sellerNextTier: sellerProgress?.nextTier ?? "basic",
            sellerHandoverCount: sellerProgress?.nextHandoverCount ?? 0,
          };
        });

        return { ok: true, ...outcome };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Konfirmasi penerimaan barang gagal diproses. Coba lagi.",
        };
      }
    },
  );

export const getOrderMessages = createServerFn({ method: "GET" })
  .validator(parseOrderIdOnly)
  .handler(
    async ({
      data,
    }): Promise<
      { ok: true; messages: OrderChatMessageItem[] } | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (user === null) {
        return { ok: false, message: "Sesi login berakhir." };
      }

      const orderSnap = await marketplaceOrdersCollection().doc(data.orderId).get();
      if (!orderSnap.exists) {
        return { ok: false, message: "Pesanan tidak ditemukan." };
      }
      const order = orderSnap.data() as Partial<MarketplaceOrderDocument>;
      if (order.buyer_id !== user.id && order.seller_id !== user.id) {
        return { ok: false, message: "Anda tidak memiliki akses ke chat pesanan ini." };
      }

      const snap = await orderMessagesCollection(data.orderId)
        .orderBy("created_at", "asc")
        .get();

      const messages: OrderChatMessageItem[] = [];
      for (const doc of snap.docs) {
        const raw = doc.data() as Partial<OrderMessageDocument>;
        if (typeof raw.text !== "string" || typeof raw.sender_id !== "string") continue;
        messages.push({
          id: doc.id,
          orderId: data.orderId,
          senderId: raw.sender_id,
          senderName: typeof raw.sender_name === "string" ? raw.sender_name : "Member",
          senderRole: raw.sender_role === "seller" ? "seller" : "buyer",
          text: raw.text,
          isPredefined: Boolean(raw.is_predefined),
          createdAtMs: raw.created_at?.toMillis?.() ?? Date.now(),
        });
      }

      return { ok: true, messages };
    },
  );

export const sendOrderMessage = createServerFn({ method: "POST" })
  .validator(parseSendOrderMessageInput)
  .handler(
    async ({
      data,
    }): Promise<
      { ok: true; message: OrderChatMessageItem } | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (user === null) {
        return { ok: false, message: "Sesi login berakhir. Silakan masuk kembali." };
      }

      const orderRef = marketplaceOrdersCollection().doc(data.orderId);
      const [orderSnap, senderSnap] = await Promise.all([
        orderRef.get(),
        memberProfileRef(user.id).get(),
      ]);

      if (!orderSnap.exists) {
        return { ok: false, message: "Pesanan tidak ditemukan." };
      }
      const order = orderSnap.data() as Partial<MarketplaceOrderDocument>;
      if (order.buyer_id !== user.id && order.seller_id !== user.id) {
        return { ok: false, message: "Anda tidak memiliki akses ke chat pesanan ini." };
      }

      const status = normalizeOrderStatus(order.status);
      if (isOrderChatReadOnly(status)) {
        return {
          ok: false,
          message: "Pesanan sudah selesai/refund. Chat hanya dapat dibaca sebagai arsip.",
        };
      }

      const senderProfile = senderSnap.data() as MemberProfile | undefined;
      if (senderProfile?.is_restricted) {
        return { ok: false, message: "Akun sedang dibatasi." };
      }

      const senderRole: "buyer" | "seller" =
        order.seller_id === user.id ? "seller" : "buyer";
      const senderName = formatPublicIdentity(senderProfile);
      const msgRef = orderMessagesCollection(data.orderId).doc();
      const nowMs = Date.now();

      await msgRef.set({
        order_id: data.orderId,
        sender_id: user.id,
        sender_name: senderName,
        sender_role: senderRole,
        text: data.text,
        is_predefined: data.isPredefined,
        created_at: FieldValue.serverTimestamp(),
      });

      return {
        ok: true,
        message: {
          id: msgRef.id,
          orderId: data.orderId,
          senderId: user.id,
          senderName,
          senderRole,
          text: data.text,
          isPredefined: data.isPredefined,
          createdAtMs: nowMs,
        },
      };
    },
  );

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

          transaction.update(orderRef, {
            status: "disputed",
            escrow_status: "held",
            dispute_reason: data.reason,
            dispute_note: data.note,
            dispute_photo_url: data.photoDataUrl,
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

          return mapOrderToItem(orderRef.id, order, "buyer", seller, {
            status: "disputed",
            escrowStatus: "held",
            disputeReason: data.reason,
            disputeNote: data.note,
            disputePhotoUrl: data.photoDataUrl,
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

          const buyer = buyerSnap.data() as MemberProfile | undefined;
          const seller = sellerSnap.data() as MemberProfile | undefined;
          const nowMs = Date.now();

          transaction.update(orderRef, {
            status: "refunded",
            escrow_status: "refunded",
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
              status: "active",
              updated_at: FieldValue.serverTimestamp(),
            });
          }

          return mapOrderToItem(orderRef.id, order, "seller", buyer, {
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

          return mapOrderToItem(orderRef.id, order, "seller", buyer, {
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
