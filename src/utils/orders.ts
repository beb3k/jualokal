import { randomUUID } from "node:crypto";
import { legacyHandoverStart, wibDate } from "@/chat";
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
  paymentSessionRef,
  resolveMemberTier,
  sellerListingsCollection,
  sellerPrivateProfileRef,
  type MarketplaceOrderDocument,
  type MemberProfile,
  type PaymentSessionDocument,
  type SellerPrivateProfileDocument,
} from "./firebase.server";
import {
  COD_HANDOVER_MAX_RADIUS_KM,
  haversineDistanceKm,
  isExcludedMismatchReason,
  isValidDisputeReason,
  isValidHandoverTimeWib,
  isValidPaymentMethod,
  normalizeOrderStatus,
  type DisputeResolutionDecision,
  type EscrowStatus,
  type MarketplaceOrderItem,
  type MaterialMismatchReasonLabel,
  type OrderStatus,
} from "@/buyer-domain";
import type { MapPoint } from "@/map-points";
import type { SettlementHistoryEntry } from "@/payment-domain";
import { isPhotoId, MAX_PHOTOS, photoUrl } from "@/photo-domain";
import {
  getSellerListingQuota,
  LISTING_SLOT_STATUSES,
  listingPhotos,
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

function collectOrderDisputePhotos(order: Partial<MarketplaceOrderDocument>): {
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

function mapOrderToItem(
  orderId: string,
  order: Partial<MarketplaceOrderDocument>,
  role: "buyer" | "seller",
  counterparty: MemberProfile | undefined,
  overrides: Partial<MarketplaceOrderItem> = {},
): MarketplaceOrderItem {
  const snapshot = order.listing_snapshot!;
  const nowMs = Date.now();
  const { disputePhotoIds, disputePhotoUrls } = collectOrderDisputePhotos(order);
  return {
    id: orderId,
    listingId: order.listing_id ?? "",
    buyerId: order.buyer_id ?? "",
    sellerId: order.seller_id ?? "",
    role,
    counterpartyName: formatPublicIdentity(counterparty),
    listingSnapshot: {
      title: snapshot.title,
      photoDataUrl: listingPhotos(snapshot)[0] ?? null,
      priceIdr: snapshot.price_idr,
      category: snapshot.category,
      condition: snapshot.condition,
    },
    paymentMethod: isValidPaymentMethod(order.payment_method) ? order.payment_method : "qris",
    paymentId: typeof order.payment_id === "string" ? order.payment_id : null,
    midtransOrderId:
      typeof order.midtrans_order_id === "string" ? order.midtrans_order_id : null,
    paymentVerifiedAtMs: order.payment_verified_at?.toMillis?.() ?? null,
    settlementHistory: Array.isArray(order.settlement_history)
      ? order.settlement_history
      : [],
    escrowStatus: (order.escrow_status ?? "held") as EscrowStatus,
    status: normalizeOrderStatus(order.status) as OrderStatus,
    safetyHold: Boolean(order.safety_hold),
    safetyReportId:
      typeof order.safety_report_id === "string" ? order.safety_report_id : null,
    handoverPoint: isValidMapPoint(order.handover_point) ? order.handover_point : null,
    handoverAddress:
      typeof order.handover_address === "string" ? order.handover_address : null,
    handoverLandmark:
      typeof order.handover_landmark === "string" ? order.handover_landmark : null,
    handoverDate: order.handover_start_ms ? wibDate(order.handover_start_ms) : null,
    handoverTime: typeof order.handover_time === "string" ? order.handover_time : null,
    acceptedAtMs: order.accepted_at?.toMillis?.() ?? null,
    completedAtMs: order.completed_at?.toMillis?.() ?? null,
    buyerSatisfied: Boolean(order.buyer_satisfied),
    disputeReason: typeof order.dispute_reason === "string" ? order.dispute_reason : null,
    disputeNote: typeof order.dispute_note === "string" ? order.dispute_note : null,
    disputePhotoUrl: disputePhotoUrls[0] ?? null,
    disputePhotoUrls,
    disputePhotoIds,
    disputeResolutionDecision:
      order.dispute_resolution_decision === "refund_buyer" ||
      order.dispute_resolution_decision === "release_seller"
        ? order.dispute_resolution_decision
        : null,
    disputeResolutionReason:
      typeof order.dispute_resolution_reason === "string"
        ? order.dispute_resolution_reason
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
  handoverDate: string | null;
};

type SubmitComplaintInput = {
  orderId: string;
  reason: MaterialMismatchReasonLabel;
  note: string;
  photoIds: string[];
  photoDataUrls: string[];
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

  const date = data.handoverDate;
  if (date !== undefined && (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date + "T00:00:00Z")) || new Date(date + "T00:00:00Z").toISOString().slice(0, 10) !== date)) {
    throw new Error("Choose a valid handover date.");
  }

  return {
    orderId,
    handoverDate: typeof date === "string" ? date : null,
    handoverPoint: {
      lat: Number(data.handoverPoint.lat.toFixed(6)),
      lng: Number(data.handoverPoint.lng.toFixed(6)),
    },
    handoverAddress,
    handoverLandmark: landmarkRaw.length > 0 ? landmarkRaw : null,
    handoverTime: data.handoverTime.trim(),
  };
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
          if (order.safety_hold) {
            throw new Error("Pesanan sedang dalam Safety Hold. Tunggu peninjauan tim Jualokal.");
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

          const handoverStart = data.handoverDate
            ? Date.parse(data.handoverDate + "T" + data.handoverTime + ":00+07:00")
            : legacyHandoverStart(data.handoverTime, nowMs);
          if (handoverStart <= nowMs) throw new Error("Choose a handover time in the future.");

          transaction.update(orderRef, {
            handover_start_ms: handoverStart,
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
            handoverDate: wibDate(handoverStart),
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
          if (order.safety_hold) {
            throw new Error("Pesanan sedang dalam Safety Hold. Escrow tetap ditahan hingga tim Jualokal menyelesaikannya.");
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
          const payRef =
            typeof order.payment_id === "string" && order.payment_id
              ? paymentSessionRef(order.payment_id)
              : null;
          const paySnap = payRef ? await transaction.get(payRef) : null;
          const sellerProgress = seller
            ? buildHandoverProfileUpdate(seller, user.id)
            : null;
          const buyerProgress = buyer
            ? buildHandoverProfileUpdate(buyer, order.seller_id)
            : null;
          const nowMs = Date.now();
          const nextSettlementHistory = appendSettlementEntry(order.settlement_history, {
            status: "escrow_released",
            midtransTransactionStatus: "settlement",
            source: "server_escrow_release",
            note: "Pembeli mengonfirmasi barang diterima & sesuai; Escrow dicairkan ke Seller.",
            atMs: nowMs,
          });

          transaction.update(orderRef, {
            status: "completed",
            escrow_status: "released",
            buyer_satisfied: true,
            settlement_history: nextSettlementHistory,
            completed_at: FieldValue.serverTimestamp(),
            updated_at: FieldValue.serverTimestamp(),
          });
          if (payRef && paySnap?.exists) {
            const payDoc = paySnap.data() as Partial<PaymentSessionDocument>;
            transaction.update(payRef, {
              settlement_history: appendSettlementEntry(payDoc.settlement_history, {
                status: "escrow_released",
                midtransTransactionStatus: "settlement",
                source: "server_escrow_release",
                note: "Pembeli mengonfirmasi barang diterima & sesuai; Escrow dicairkan ke Seller.",
                atMs: nowMs,
              }),
              updated_at: FieldValue.serverTimestamp(),
            });
          }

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
            settlementHistory: nextSettlementHistory,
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
      if (order.safety_hold) {
        throw new Error("Pesanan sedang dalam Safety Hold. Tunggu peninjauan tim Jualokal.");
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
          if (order.safety_hold) {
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
          const payRef =
            typeof order.payment_id === "string" && order.payment_id
              ? paymentSessionRef(order.payment_id)
              : null;
          const paySnap = payRef ? await transaction.get(payRef) : null;
          const nextSettlementHistory = appendSettlementEntry(order.settlement_history, {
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
            resolved_at: FieldValue.serverTimestamp(),
            updated_at: FieldValue.serverTimestamp(),
          });
          if (payRef && paySnap?.exists) {
            const payDoc = paySnap.data() as Partial<PaymentSessionDocument>;
            transaction.update(payRef, {
              settlement_history: appendSettlementEntry(payDoc.settlement_history, {
                status: "escrow_refunded",
                midtransTransactionStatus: "cancel",
                source: "server_escrow_refund",
                note: "Seller menyetujui refund atas komplain; dana Escrow dikembalikan ke Buyer.",
                atMs: nowMs,
              }),
              updated_at: FieldValue.serverTimestamp(),
            });
          }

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

          return mapOrderToItem(orderRef.id, order, "seller", buyer, {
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
          if (order.safety_hold) {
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
        safetyHold: Boolean(raw.safety_hold),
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
          if (order.safety_hold) {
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

          const buyerRef = memberProfileRef(order.buyer_id);
          const sellerRef = memberProfileRef(order.seller_id);
          const listingRef = sellerListingsCollection().doc(order.listing_id);
          const payRef =
            typeof order.payment_id === "string" && order.payment_id
              ? paymentSessionRef(order.payment_id)
              : null;

          const [buyerSnap, sellerSnap, listingSnap, paySnap, activeSellerListingsSnap] =
            await Promise.all([
              transaction.get(buyerRef),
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

          const buyer = buyerSnap.data() as MemberProfile | undefined;
          const seller = sellerSnap.data() as MemberProfile | undefined;
          const nowMs = Date.now();
          const stamp = FieldValue.serverTimestamp();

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
          if (sellerSnap.exists && seller) {
            const clearedSeller: MemberProfile = { ...seller, has_tier_blocker: false };
            const sellerProgress = buildHandoverProfileUpdate(clearedSeller, order.buyer_id);
            transaction.update(sellerRef, {
              ...sellerProgress.update,
              has_tier_blocker: false,
            });
          }
          if (buyerSnap.exists && buyer) {
            const buyerProgress = buildHandoverProfileUpdate(buyer, order.seller_id);
            transaction.update(buyerRef, buyerProgress.update);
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
