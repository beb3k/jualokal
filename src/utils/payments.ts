import { createHash, randomUUID } from "node:crypto";
import { createServerFn } from "@tanstack/react-start";
import { FieldValue, Timestamp } from "firebase-admin/firestore";

import {
  isActiveOrderStatus,
  isValidPaymentMethod,
  normalizeOrderStatus,
  type MarketplaceOrderItem,
  type PaymentMethod,
} from "@/buyer-domain";
import {
  buildSnapMethodInstruction,
  classifySnapVerificationTiming,
  SNAP_SANDBOX_EXPIRY_MS,
  type MidtransTransactionStatus,
  type SettlementHistoryEntry,
  type SnapPaymentSessionView,
  type SnapPaymentStatus,
} from "@/payment-domain";
import {
  listingPhotos,
  type SellerListingCategory,
  type SellerListingCondition,
} from "@/seller-domain";
import { formatMemberTierLabel, MEMBER_TIER_LIMITS } from "@/trust";
import { contactBlockRef } from "./contact-block.server";
import {
  getAdminFirestore,
  isMemberSuspended,
  marketplaceOrdersCollection,
  memberProfileRef,
  paymentSessionRef,
  paymentSessionsCollection,
  pendingPaymentsForHold,
  resolveMemberTier,
  sellerListingsCollection,
  type MarketplaceOrderDocument,
  type MemberProfile,
  type PaymentSessionDocument,
  type SellerListingDocument,
} from "./firebase.server";
import { getSessionUser } from "./session.server";

type CreateSnapSessionInput = {
  listingId: string;
  paymentMethod: PaymentMethod;
  holdUntil: number;
};

type BrowserReturnInput = {
  paymentId: string;
  reportedStatus: string | null;
};

type VerifySnapPaymentInput = {
  paymentId: string;
  simulatedOutcome: "settlement" | "expire" | "deny" | "cancel";
  simulatedTiming: "on_time" | "late";
};

function formatPublicIdentity(profile: MemberProfile | undefined): string {
  if (!profile || !profile.public_first_name) return "Member";
  return [profile.public_first_name, profile.public_last_initial]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(" ");
}

function parsePaymentIdInput(input: unknown): { paymentId: string } {
  if (typeof input !== "object" || input === null) {
    throw new Error("ID sesi pembayaran tidak valid.");
  }
  const raw = (input as Record<string, unknown>).paymentId;
  const paymentId = typeof raw === "string" ? raw.trim() : "";
  if (!/^[A-Za-z0-9_-]{4,128}$/.test(paymentId)) {
    throw new Error("ID sesi pembayaran tidak valid.");
  }
  return { paymentId };
}

function parseCreateSnapSessionInput(input: unknown): CreateSnapSessionInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Data pembayaran tidak valid.");
  }
  const data = input as Record<string, unknown>;
  const listingId = typeof data.listingId === "string" ? data.listingId.trim() : "";
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(listingId)) {
    throw new Error("ID barang tidak valid.");
  }
  if (!isValidPaymentMethod(data.paymentMethod)) {
    throw new Error("Pilih metode pembayaran QRIS, Virtual Account, atau E-Wallet.");
  }
  if (typeof data.holdUntil !== "number" || !Number.isSafeInteger(data.holdUntil)) {
    throw new Error("Checkout Hold tidak valid.");
  }
  return { listingId, paymentMethod: data.paymentMethod, holdUntil: data.holdUntil };
}

function parseBrowserReturnInput(input: unknown): BrowserReturnInput {
  const { paymentId } = parsePaymentIdInput(input);
  const rawStatus = (input as Record<string, unknown>).reportedStatus;
  const reportedStatus =
    typeof rawStatus === "string" && rawStatus.trim().length > 0
      ? rawStatus.trim().slice(0, 64)
      : null;
  return { paymentId, reportedStatus };
}

function parseVerifySnapPaymentInput(input: unknown): VerifySnapPaymentInput {
  const { paymentId } = parsePaymentIdInput(input);
  const data = input as Record<string, unknown>;
  const outcome =
    data.simulatedOutcome === undefined ? "settlement" : data.simulatedOutcome;
  if (
    outcome !== "settlement" &&
    outcome !== "expire" &&
    outcome !== "deny" &&
    outcome !== "cancel"
  ) {
    throw new Error("Status simulasi Midtrans Snap tidak valid.");
  }
  const timing = data.simulatedTiming === undefined ? "on_time" : data.simulatedTiming;
  if (timing !== "on_time" && timing !== "late") {
    throw new Error("Timing simulasi Midtrans Snap tidak valid.");
  }
  return { paymentId, simulatedOutcome: outcome, simulatedTiming: timing };
}

function toSnapSessionView(doc: PaymentSessionDocument): SnapPaymentSessionView {
  return {
    paymentId: doc.payment_id,
    midtransOrderId: doc.midtrans_order_id,
    snapToken: doc.snap_token,
    snapRedirectUrl: doc.snap_redirect_url,
    listingId: doc.listing_id,
    listingTitle: doc.listing_title,
    amountIdr: doc.amount_idr,
    paymentMethod: doc.payment_method,
    methodInstruction: doc.method_instruction,
    status: doc.status,
    browserReturnObserved: doc.browser_return_observed,
    paidVerifiedServerSide: doc.paid_verified_server_side,
    orderId: doc.order_id,
    holdUntilMs: doc.hold_until_ms,
    expiresAtMs: doc.expires_at_ms,
    verifiedAtMs: doc.verified_at_ms,
    createdAtMs: doc.created_at_ms,
    settlementHistory: Array.isArray(doc.settlement_history) ? doc.settlement_history : [],
  };
}

function buildSettlementEntry(input: {
  status: SettlementHistoryEntry["status"];
  midtransTransactionStatus: MidtransTransactionStatus;
  source: SettlementHistoryEntry["source"];
  note: string;
  atMs: number;
}): SettlementHistoryEntry {
  return {
    eventId: `evt_${randomUUID().slice(0, 12)}`,
    status: input.status,
    midtransTransactionStatus: input.midtransTransactionStatus,
    source: input.source,
    note: input.note,
    atMs: input.atMs,
  };
}

export const createSnapPaymentSession = createServerFn({ method: "POST" })
  .validator(parseCreateSnapSessionInput)
  .handler(
    async ({
      data,
    }): Promise<
      { ok: true; session: SnapPaymentSessionView } | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (!user) {
        return { ok: false, message: "Sesi login berakhir. Silakan masuk kembali." };
      }

      const db = getAdminFirestore();
      const buyerRef = memberProfileRef(user.id);
      const listingRef = sellerListingsCollection().doc(data.listingId);
      const ordersCol = marketplaceOrdersCollection();

      try {
        const session = await db.runTransaction(async (tx) => {
          const [buyerSnap, listingSnap] = await Promise.all([
            tx.get(buyerRef),
            tx.get(listingRef),
          ]);
          const buyer = buyerSnap.data() as MemberProfile | undefined;
          if (
            !buyer ||
            !buyer.public_first_name ||
            buyer.is_restricted ||
            isMemberSuspended(buyer)
          ) {
            throw new Error("Akun Anda belum memenuhi syarat untuk memulai pembayaran.");
          }
          if ((buyer.trade_suspended_until_ms ?? 0) > Date.now()) {
            throw new Error("Pembelian sementara ditangguhkan pada akun ini.");
          }

          const buyerTier = resolveMemberTier(buyer);
          const maxActivePurchases = MEMBER_TIER_LIMITS[buyerTier].activePurchases;
          const buyerOrdersSnap = await tx.get(ordersCol.where("buyer_id", "==", user.id));
          const activeBuyerOrders = buyerOrdersSnap.docs.filter((doc) =>
            isActiveOrderStatus(normalizeOrderStatus((doc.data() as Partial<MarketplaceOrderDocument>).status)),
          ).length;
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
            typeof listing.price_idr !== "number"
          ) {
            throw new Error("Data barang tidak lengkap.");
          }
          if (listing.seller_id === user.id) {
            throw new Error("Anda tidak dapat membeli barang milik sendiri.");
          }
          if (listing.status !== "active") {
            throw new Error("Barang ini sudah tidak tersedia untuk checkout.");
          }
          const nowMs = Date.now();
          if (
            listing.hold_buyer_id !== user.id ||
            listing.hold_until_ms !== data.holdUntil ||
            data.holdUntil <= nowMs
          ) {
            throw new Error("Checkout Hold 5 menit telah berakhir. Buka barang lagi untuk checkout.");
          }

          const [sellerSnap, blockSnap] = await Promise.all([
            tx.get(memberProfileRef(listing.seller_id)),
            tx.get(contactBlockRef(user.id, listing.seller_id)),
          ]);
          const seller = sellerSnap.data() as MemberProfile | undefined;
          if (blockSnap.get("active") === true) {
            throw new Error("Checkout tidak tersedia antara kedua akun ini.");
          }
          if (
            !seller ||
            seller.is_restricted ||
            isMemberSuspended(seller) ||
            (seller.trade_suspended_until_ms ?? 0) > nowMs
          ) {
            throw new Error("Barang ini sedang tidak tersedia.");
          }

          // Concurrent requests for the same hold must read and create the same document.
          const holdKey = JSON.stringify([listingRef.id, user.id, data.holdUntil]);
          const paymentId = "pay_" + createHash("sha256").update(holdKey).digest("hex");
          const payRef = paymentSessionRef(paymentId);
          const existing = await tx.get(payRef);
          if (existing.exists) return toSnapSessionView(existing.data() as PaymentSessionDocument);

          // Earlier sessions have random IDs. Resume one if this hold already has a payment.
          const older = await tx.get(pendingPaymentsForHold(listingRef.id, user.id, data.holdUntil).limit(1));
          if (!older.empty) return toSnapSessionView(older.docs[0].data() as PaymentSessionDocument);

          const midtransOrderId = `JLK-SNAP-${nowMs}-${randomUUID().slice(0, 6).toUpperCase()}`;
          const snapToken = `snap_sandbox_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
          const snapRedirectUrl = `/dashboard?mode=buy&snap_return=1&payment_id=${paymentId}&transaction_status=settlement`;
          const expiresAtMs = Math.min(data.holdUntil, nowMs + SNAP_SANDBOX_EXPIRY_MS);
          const methodInstruction = buildSnapMethodInstruction(
            data.paymentMethod,
            midtransOrderId,
          );
          const initEntry = buildSettlementEntry({
            status: "pending",
            midtransTransactionStatus: "pending",
            source: "server_snap_init",
            note: `Sesi Midtrans Snap Sandbox (${methodInstruction.title}) dibuat server-side untuk Rp ${listing.price_idr.toLocaleString("id-ID")}.`,
            atMs: nowMs,
          });

          const docData: PaymentSessionDocument = {
            payment_id: paymentId,
            midtrans_order_id: midtransOrderId,
            snap_token: snapToken,
            snap_redirect_url: snapRedirectUrl,
            buyer_id: user.id,
            seller_id: listing.seller_id,
            listing_id: listingSnap.id,
            listing_title: listing.title,
            amount_idr: listing.price_idr,
            payment_method: data.paymentMethod,
            method_instruction: methodInstruction,
            status: "pending",
            browser_return_observed: false,
            paid_verified_server_side: false,
            order_id: null,
            hold_until_ms: data.holdUntil,
            expires_at_ms: expiresAtMs,
            verified_at_ms: null,
            settlement_history: [initEntry],
            created_at_ms: nowMs,
            created_at: Timestamp.fromMillis(nowMs),
            updated_at: Timestamp.fromMillis(nowMs),
          };

          tx.create(payRef, docData);
          return toSnapSessionView(docData);
        });

        return { ok: true, session };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Gagal membuat sesi Midtrans Snap Sandbox.",
        };
      }
    },
  );

export const recordSnapBrowserReturn = createServerFn({ method: "POST" })
  .validator(parseBrowserReturnInput)
  .handler(
    async ({
      data,
    }): Promise<
      | { ok: true; session: SnapPaymentSessionView; message: string }
      | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (!user) {
        return { ok: false, message: "Sesi login berakhir. Silakan masuk kembali." };
      }

      const ref = paymentSessionRef(data.paymentId);
      try {
        const session = await getAdminFirestore().runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          if (!snap.exists) {
            throw new Error("Sesi pembayaran tidak ditemukan.");
          }
          const raw = snap.data() as PaymentSessionDocument;
          if (raw.buyer_id !== user.id) {
            throw new Error("Anda tidak memiliki akses ke sesi pembayaran ini.");
          }

          if (raw.status !== "pending") {
            return toSnapSessionView(raw);
          }

          const nowMs = Date.now();
          const reportedLabel = data.reportedStatus ?? "settlement";
          const historyEntry = buildSettlementEntry({
            status: "browser_return_observed",
            midtransTransactionStatus: "pending",
            source: "browser_return_untrusted",
            note: `Browser redirect kembali dengan parameter "${reportedLabel}". Ditolak sebagai bukti lunas — menunggu verifikasi webhook server-side Midtrans.`,
            atMs: nowMs,
          });
          const nextHistory = [...(raw.settlement_history ?? []), historyEntry];

          // Security invariant: browser return NEVER sets paid=true or status="paid".
          tx.update(ref, {
            browser_return_observed: true,
            paid_verified_server_side: false,
            status: "pending",
            settlement_history: nextHistory,
            updated_at: Timestamp.fromMillis(nowMs),
          });

          return toSnapSessionView({
            ...raw,
            browser_return_observed: true,
            paid_verified_server_side: false,
            status: "pending",
            settlement_history: nextHistory,
          });
        });

        return {
          ok: true,
          session,
          message:
            "Browser return dicatat, tetapi status tetap pending. Hanya verifikasi server-side yang dapat menandai paid.",
        };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Gagal mencatat browser return.",
        };
      }
    },
  );

export const verifySnapPayment = createServerFn({ method: "POST" })
  .validator(parseVerifySnapPaymentInput)
  .handler(
    async ({
      data,
    }): Promise<
      | {
          ok: true;
          status: "paid";
          session: SnapPaymentSessionView;
          order: MarketplaceOrderItem;
        }
      | {
          ok: false;
          status?: SnapPaymentStatus;
          session?: SnapPaymentSessionView;
          message: string;
        }
    > => {
      const user = await getSessionUser();
      if (!user) {
        return { ok: false, message: "Sesi login berakhir. Silakan masuk kembali." };
      }

      const db = getAdminFirestore();
      const payRef = paymentSessionRef(data.paymentId);
      const ordersCol = marketplaceOrdersCollection();

      try {
        const result = await db.runTransaction(async (tx) => {
          const paySnap = await tx.get(payRef);
          if (!paySnap.exists) {
            throw new Error("Sesi pembayaran Snap Sandbox tidak ditemukan.");
          }
          const raw = paySnap.data() as PaymentSessionDocument;
          if (raw.buyer_id !== user.id) {
            throw new Error("Anda tidak memiliki akses ke sesi pembayaran ini.");
          }

          if (raw.status !== "pending") {
            if (raw.status === "paid" && raw.order_id) {
              const existingOrderSnap = await tx.get(ordersCol.doc(raw.order_id));
              const sellerSnap = await tx.get(memberProfileRef(raw.seller_id));
              if (existingOrderSnap.exists) {
                const existingOrder = existingOrderSnap.data() as MarketplaceOrderDocument;
                return {
                  ok: true as const,
                  status: "paid" as const,
                  session: toSnapSessionView(raw),
                  order: mapCreatedOrder(
                    existingOrderSnap.id,
                    existingOrder,
                    formatPublicIdentity(sellerSnap.data() as MemberProfile | undefined),
                  ),
                };
              }
            }
            return {
              ok: false as const,
              status: raw.status,
              session: toSnapSessionView(raw),
              message: `Sesi pembayaran sudah berstatus "${raw.status}".`,
            };
          }

          const nowMs = Date.now();
          const effectiveVerifiedAtMs =
            data.simulatedTiming === "late"
              ? Math.max(nowMs, raw.expires_at_ms + 1000)
              : nowMs;

          const timing = classifySnapVerificationTiming({
            expiresAtMs: raw.expires_at_ms,
            verifiedAtMs: effectiveVerifiedAtMs,
            outcome: data.simulatedOutcome,
          });

          const listingRef = sellerListingsCollection().doc(raw.listing_id);
          const buyerRef = memberProfileRef(raw.buyer_id);
          const sellerRef = memberProfileRef(raw.seller_id);
          const blockRef = contactBlockRef(raw.buyer_id, raw.seller_id);

          const [listingSnap, buyerSnap, sellerSnap, blockSnap, buyerOrdersSnap] =
            await Promise.all([
              tx.get(listingRef),
              tx.get(buyerRef),
              tx.get(sellerRef),
              tx.get(blockRef),
              tx.get(ordersCol.where("buyer_id", "==", raw.buyer_id)),
            ]);

          const releaseHoldIfOwned = async () => {
            const pending = await tx.get(
              pendingPaymentsForHold(raw.listing_id, raw.buyer_id, raw.hold_until_ms).limit(2),
            );
            if (pending.docs.some(doc => doc.id !== payRef.id)) return;
            if (
              listingSnap.exists &&
              listingSnap.get("hold_buyer_id") === raw.buyer_id &&
              listingSnap.get("hold_until_ms") === raw.hold_until_ms
            ) {
              tx.update(listingRef, {
                hold_buyer_id: FieldValue.delete(),
                hold_until_ms: FieldValue.delete(),
              });
            }
            if (
              buyerSnap.exists &&
              buyerSnap.get("checkout_listing_id") === raw.listing_id &&
              buyerSnap.get("checkout_expires_ms") === raw.hold_until_ms
            ) {
              tx.update(buyerRef, {
                checkout_listing_id: FieldValue.delete(),
                checkout_expires_ms: FieldValue.delete(),
              });
            }
          };

          if (timing.kind !== "on_time") {
            await releaseHoldIfOwned();
            const noteByKind: Record<Exclude<typeof timing.kind, "on_time">, string> = {
              expired:
                "Sesi Midtrans Snap Sandbox kedaluwarsa sebelum pembayaran selesai.",
              late:
                "Settlement Midtrans diterima terlambat setelah batas Checkout Hold 5 menit berakhir. Pesanan ditolak dan dana disimulasikan dikembalikan.",
              failed:
                "Transaksi ditolak oleh Midtrans Snap Sandbox (deny).",
              cancelled:
                "Transaksi dibatalkan di Midtrans Snap Sandbox (cancel).",
            };
            const txStatusByKind: Record<
              Exclude<typeof timing.kind, "on_time">,
              MidtransTransactionStatus
            > = {
              expired: "expire",
              late: "settlement",
              failed: "deny",
              cancelled: "cancel",
            };
            const nextEntry = buildSettlementEntry({
              status: timing.nextStatus,
              midtransTransactionStatus: txStatusByKind[timing.kind],
              source:
                timing.kind === "expired"
                  ? "server_expiry_check"
                  : "server_webhook_sandbox",
              note: noteByKind[timing.kind],
              atMs: effectiveVerifiedAtMs,
            });
            const nextHistory = [...(raw.settlement_history ?? []), nextEntry];
            tx.update(payRef, {
              status: timing.nextStatus,
              paid_verified_server_side: false,
              verified_at_ms: effectiveVerifiedAtMs,
              settlement_history: nextHistory,
              updated_at: Timestamp.fromMillis(nowMs),
            });
            return {
              ok: false as const,
              status: timing.nextStatus,
              session: toSnapSessionView({
                ...raw,
                status: timing.nextStatus,
                paid_verified_server_side: false,
                verified_at_ms: effectiveVerifiedAtMs,
                settlement_history: nextHistory,
              }),
              message: noteByKind[timing.kind],
            };
          }

          // Verify listing hold & member eligibility atomically at settlement time.
          const listing = listingSnap.data() as Partial<SellerListingDocument> | undefined;
          const buyer = buyerSnap.data() as MemberProfile | undefined;
          const seller = sellerSnap.data() as MemberProfile | undefined;

          const holdStillValid =
            listingSnap.exists &&
            listing?.status === "active" &&
            listing.hold_buyer_id === raw.buyer_id &&
            listing.hold_until_ms === raw.hold_until_ms &&
            raw.hold_until_ms > effectiveVerifiedAtMs;

          if (!holdStillValid) {
            await releaseHoldIfOwned();
            const lateEntry = buildSettlementEntry({
              status: "late_settlement",
              midtransTransactionStatus: "settlement",
              source: "server_webhook_sandbox",
              note: "Checkout Hold tidak lagi aktif saat verifikasi server-side tiba. Pesanan tidak dibuat.",
              atMs: effectiveVerifiedAtMs,
            });
            const nextHistory = [...(raw.settlement_history ?? []), lateEntry];
            tx.update(payRef, {
              status: "late_settlement",
              paid_verified_server_side: false,
              verified_at_ms: effectiveVerifiedAtMs,
              settlement_history: nextHistory,
              updated_at: Timestamp.fromMillis(nowMs),
            });
            return {
              ok: false as const,
              status: "late_settlement" as const,
              session: toSnapSessionView({
                ...raw,
                status: "late_settlement",
                paid_verified_server_side: false,
                verified_at_ms: effectiveVerifiedAtMs,
                settlement_history: nextHistory,
              }),
              message:
                "Checkout Hold sudah berakhir atau barang tidak tersedia saat settlement tiba.",
            };
          }

          if (
            !buyer ||
            !buyer.public_first_name ||
            buyer.is_restricted ||
            isMemberSuspended(buyer, nowMs) ||
            (buyer.trade_suspended_until_ms ?? 0) > nowMs
          ) {
            throw new Error("Akun Buyer tidak lagi memenuhi syarat transaksi.");
          }
          if (
            !seller ||
            seller.is_restricted ||
            isMemberSuspended(seller, nowMs) ||
            (seller.trade_suspended_until_ms ?? 0) > nowMs ||
            blockSnap.get("active") === true
          ) {
            throw new Error("Transaksi tidak dapat dilanjutkan antara kedua akun ini.");
          }

          const buyerTier = resolveMemberTier(buyer);
          const activeBuyerOrders = buyerOrdersSnap.docs.filter((doc) =>
            isActiveOrderStatus(
              normalizeOrderStatus((doc.data() as Partial<MarketplaceOrderDocument>).status),
            ),
          ).length;
          if (activeBuyerOrders >= MEMBER_TIER_LIMITS[buyerTier].activePurchases) {
            throw new Error(
              `${formatMemberTierLabel(buyerTier)} active Purchase Commitment limit reached.`,
            );
          }

          const orderRef = ordersCol.doc();
          const settledEntry = buildSettlementEntry({
            status: "paid",
            midtransTransactionStatus: "settlement",
            source: "server_webhook_sandbox",
            note: `Midtrans Snap Sandbox settlement terverifikasi server-side tepat waktu (${raw.method_instruction.title}).`,
            atMs: effectiveVerifiedAtMs,
          });
          const escrowEntry = buildSettlementEntry({
            status: "escrow_held",
            midtransTransactionStatus: "settlement",
            source: "server_webhook_sandbox",
            note: `Dana Rp ${listing.price_idr!.toLocaleString("id-ID")} ditahan di Escrow Jualokal (${raw.midtrans_order_id}).`,
            atMs: effectiveVerifiedAtMs,
          });
          const nextHistory = [...(raw.settlement_history ?? []), settledEntry, escrowEntry];

          const photoDataUrl = listingPhotos(listing)[0] ?? null;
          const serverNow = FieldValue.serverTimestamp();

          tx.update(listingRef, {
            status: "reserved",
            hold_buyer_id: FieldValue.delete(),
            hold_until_ms: FieldValue.delete(),
            updated_at: serverNow,
          });
          tx.update(buyerRef, {
            checkout_listing_id: FieldValue.delete(),
            checkout_expires_ms: FieldValue.delete(),
          });
          tx.create(db.collection("chat_threads").doc("order_" + orderRef.id), {
            kind: "order",
            subject_id: orderRef.id,
            title: listing.title!,
            buyer_id: raw.buyer_id,
            seller_id: raw.seller_id,
            last_message_text: null,
            updated_at: serverNow,
          });

          const orderPayload: MarketplaceOrderDocument = {
            listing_id: listingRef.id,
            buyer_id: raw.buyer_id,
            seller_id: raw.seller_id,
            listing_snapshot: {
              title: listing.title!,
              ...(listing.photo_ids?.length && listing.photo_ids[0] !== "legacy"
                ? { photo_ids: [listing.photo_ids[0]] }
                : { photo_data_url: photoDataUrl }),
              price_idr: listing.price_idr!,
              category: listing.category as SellerListingCategory,
              condition: listing.condition as SellerListingCondition,
            },
            payment_method: raw.payment_method,
            payment_id: raw.payment_id,
            midtrans_order_id: raw.midtrans_order_id,
            payment_verified_at: Timestamp.fromMillis(effectiveVerifiedAtMs),
            settlement_history: nextHistory,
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
            created_at: Timestamp.fromMillis(nowMs),
            updated_at: Timestamp.fromMillis(nowMs),
          };
          tx.create(orderRef, orderPayload);

          tx.update(payRef, {
            status: "paid",
            paid_verified_server_side: true,
            order_id: orderRef.id,
            verified_at_ms: effectiveVerifiedAtMs,
            settlement_history: nextHistory,
            updated_at: Timestamp.fromMillis(nowMs),
          });

          return {
            ok: true as const,
            status: "paid" as const,
            session: toSnapSessionView({
              ...raw,
              status: "paid",
              paid_verified_server_side: true,
              order_id: orderRef.id,
              verified_at_ms: effectiveVerifiedAtMs,
              settlement_history: nextHistory,
            }),
            order: mapCreatedOrder(orderRef.id, orderPayload, formatPublicIdentity(seller)),
          };
        });

        return result;
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Verifikasi pembayaran Midtrans Snap gagal diproses.",
        };
      }
    },
  );

function mapCreatedOrder(
  orderId: string,
  order: MarketplaceOrderDocument,
  counterpartyName: string,
): MarketplaceOrderItem {
  return {
    id: orderId,
    listingId: order.listing_id,
    buyerId: order.buyer_id,
    sellerId: order.seller_id,
    role: "buyer",
    counterpartyName,
    listingSnapshot: {
      title: order.listing_snapshot.title,
      photoDataUrl: listingPhotos(order.listing_snapshot)[0] ?? null,
      priceIdr: order.listing_snapshot.price_idr,
      category: order.listing_snapshot.category,
      condition: order.listing_snapshot.condition,
    },
    paymentMethod: order.payment_method,
    paymentId: order.payment_id ?? null,
    midtransOrderId: order.midtrans_order_id ?? null,
    paymentVerifiedAtMs: order.payment_verified_at?.toMillis?.() ?? null,
    settlementHistory: order.settlement_history ?? [],
    escrowStatus: order.escrow_status,
    status: order.status,
    safetyHold: Boolean(order.safety_hold),
    safetyReportId: order.safety_report_id ?? null,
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
    createdAtMs: order.created_at?.toMillis?.() ?? Date.now(),
  };
}

export const getMyPaymentSessions = createServerFn({ method: "GET" }).handler(
  async (): Promise<SnapPaymentSessionView[]> => {
    const user = await getSessionUser();
    if (!user) return [];

    const snap = await paymentSessionsCollection()
      .where("buyer_id", "==", user.id)
      .get();

    const sessions = snap.docs
      .map((doc) => doc.data() as PaymentSessionDocument)
      .map(toSnapSessionView);
    sessions.sort((a, b) => b.createdAtMs - a.createdAtMs);
    return sessions;
  },
);

export const getOrderSettlementHistory = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    if (typeof input !== "object" || input === null) {
      throw new Error("ID pesanan tidak valid.");
    }
    const orderId =
      typeof (input as Record<string, unknown>).orderId === "string"
        ? ((input as Record<string, unknown>).orderId as string).trim()
        : "";
    if (!orderId || orderId.length > 128) {
      throw new Error("ID pesanan tidak valid.");
    }
    return { orderId };
  })
  .handler(
    async ({
      data,
    }): Promise<
      | {
          ok: true;
          midtransOrderId: string | null;
          paymentMethod: PaymentMethod;
          settlementHistory: SettlementHistoryEntry[];
        }
      | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (!user) return { ok: false, message: "Sign in required." };

      const [orderSnap, profileSnap] = await Promise.all([
        marketplaceOrdersCollection().doc(data.orderId).get(),
        memberProfileRef(user.id).get(),
      ]);
      if (!orderSnap.exists) {
        return { ok: false, message: "Pesanan tidak ditemukan." };
      }
      const order = orderSnap.data() as Partial<MarketplaceOrderDocument>;
      const profile = profileSnap.data() as MemberProfile | undefined;
      const isParticipant = order.buyer_id === user.id || order.seller_id === user.id;
      const isAdmin = Boolean(profile?.is_admin) && !profile?.is_restricted;
      if (!isParticipant && !isAdmin) {
        return { ok: false, message: "Anda tidak memiliki izin melihat riwayat pembayaran ini." };
      }

      let history = Array.isArray(order.settlement_history) ? order.settlement_history : [];
      if (history.length === 0 && typeof order.payment_id === "string" && order.payment_id) {
        const paySnap = await paymentSessionRef(order.payment_id).get();
        if (paySnap.exists) {
          const pay = paySnap.data() as PaymentSessionDocument;
          history = Array.isArray(pay.settlement_history) ? pay.settlement_history : [];
        }
      }

      return {
        ok: true,
        midtransOrderId: order.midtrans_order_id ?? null,
        paymentMethod: isValidPaymentMethod(order.payment_method)
          ? order.payment_method
          : "qris",
        settlementHistory: history,
      };
    },
  );
