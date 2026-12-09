import { createHash, randomUUID } from "node:crypto";
import { createServerFn } from "@tanstack/react-start";
import { FieldValue } from "firebase-admin/firestore";

import { isActiveOrderStatus, normalizeOrderStatus } from "@/buyer-domain";
import type { ChatTarget } from "@/chat";
import type { SettlementHistoryEntry } from "@/payment-domain";
import {
  SAFETY_APPEAL_WINDOW_MS,
  SIMULATED_SAFETY_CATEGORIES,
  type SafetyCategory,
} from "@/safety";
import { deriveMemberTier } from "@/trust";
import { appendOpenPauseInterval, closeOpenPauseIntervals } from "./order-lifecycle.server";
import { contactBlockRef } from "./contact-block.server";
import {
  getAdminFirestore,
  isIdentityVerifiedStatus,
  marketplaceOrdersCollection,
  memberProfileRef,
  paymentSessionRef,
  safetyReportRef,
  safetyReportsCollection,
  sellerListingsCollection,
  type MarketplaceOrderDocument,
  type MemberProfile,
  type PaymentSessionDocument,
  type SafetyReportDocument,
} from "./firebase.server";
import { getSessionUser } from "./session.server";

export type RedactedSafetyFindingView = {
  reportId: string;
  status: "confirmed" | "overturned";
  category: SafetyCategory;
  redactedOutcome: string;
  reviewedAtMs: number;
  appealDeadlineMs: number;
  canAppeal: boolean;
  appeal: {
    response: string;
    submittedAtMs: number;
    status: "pending" | "upheld" | "overturned";
    writtenOutcome: string | null;
    resolvedAtMs: number | null;
  } | null;
};

export type ReporterSafetyReportView = {
  reportId: string;
  orderId: string | null;
  category: SafetyCategory;
  description: string;
  evidenceLabel: string | null;
  safetyHoldApplied: boolean;
  status: SafetyReportDocument["status"];
  createdAtMs: number;
};

export type AdminSafetyReportItem = {
  reportId: string;
  reporterId: string;
  reporterPublicIdentity: string;
  reportedMemberId: string;
  reportedMemberPublicIdentity: string;
  orderId: string | null;
  category: SafetyCategory;
  description: string;
  evidenceLabel: string | null;
  safetyHoldApplied: boolean;
  status: SafetyReportDocument["status"];
  review: {
    reviewerId: string;
    outcome: "confirmed" | "dismissed";
    redactedOutcome: string;
    reviewedAtMs: number;
  } | null;
  appeal: {
    response: string;
    submittedAtMs: number;
    status: "pending" | "upheld" | "overturned";
    reviewerId: string | null;
    writtenOutcome: string | null;
    resolvedAtMs: number | null;
  } | null;
  createdAtMs: number;
};

function key(...parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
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

function isSafetyCategory(value: unknown): value is SafetyCategory {
  return (
    typeof value === "string" &&
    (SIMULATED_SAFETY_CATEGORIES as readonly string[]).includes(value)
  );
}

type FileSafetyReportInput = {
  orderId: string | null;
  target: ChatTarget | null;
  category: SafetyCategory;
  description: string;
  evidenceLabel: string | null;
  credibleImmediateDanger: boolean;
};

function parseFileSafetyReportInput(input: unknown): FileSafetyReportInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Data laporan keamanan tidak valid.");
  }
  const data = input as Record<string, unknown>;
  const orderId =
    typeof data.orderId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(data.orderId.trim())
      ? data.orderId.trim()
      : null;

  let target: ChatTarget | null = null;
  if (data.target && typeof data.target === "object") {
    const rawTarget = data.target as Record<string, unknown>;
    if (
      (rawTarget.kind === "order" || rawTarget.kind === "listing") &&
      typeof rawTarget.id === "string" &&
      /^[A-Za-z0-9_-]{1,128}$/.test(rawTarget.id)
    ) {
      target = {
        kind: rawTarget.kind,
        id: rawTarget.id,
        ...(typeof rawTarget.buyerId === "string" &&
        /^[A-Za-z0-9_-]{1,128}$/.test(rawTarget.buyerId)
          ? { buyerId: rawTarget.buyerId }
          : {}),
      };
    }
  }

  if (!orderId && !target) {
    throw new Error("Referensi pesanan atau percakapan wajib disertakan.");
  }
  if (!isSafetyCategory(data.category)) {
    throw new Error("Pilih kategori laporan keamanan yang tersedia.");
  }
  const description = typeof data.description === "string" ? data.description.trim() : "";
  if (description.length < 5 || description.length > 1000) {
    throw new Error("Jelaskan kejadian keamanan secara singkat (5 hingga 1.000 karakter).");
  }
  const evidenceRaw =
    typeof data.evidenceLabel === "string" ? data.evidenceLabel.trim() : "";
  if (evidenceRaw.length > 200) {
    throw new Error("Label bukti maksimal 200 karakter.");
  }
  const credibleImmediateDanger =
    typeof data.credibleImmediateDanger === "boolean"
      ? data.credibleImmediateDanger
      : data.category === "immediate-physical-danger";

  return {
    orderId,
    target,
    category: data.category,
    description,
    evidenceLabel: evidenceRaw.length > 0 ? evidenceRaw : null,
    credibleImmediateDanger,
  };
}

function parseReportIdInput(input: unknown): { reportId: string } {
  if (typeof input !== "object" || input === null) {
    throw new Error("ID laporan tidak valid.");
  }
  const reportId =
    typeof (input as Record<string, unknown>).reportId === "string"
      ? ((input as Record<string, unknown>).reportId as string).trim()
      : "";
  if (!/^[A-Za-z0-9_-]{4,128}$/.test(reportId)) {
    throw new Error("ID laporan tidak valid.");
  }
  return { reportId };
}

function parseAppealSafetyFindingInput(input: unknown): {
  reportId: string;
  response: string;
} {
  const { reportId } = parseReportIdInput(input);
  const rawResponse = (input as Record<string, unknown>).response;
  const response = typeof rawResponse === "string" ? rawResponse.trim() : "";
  if (response.length < 5 || response.length > 1000) {
    throw new Error("Tulis tanggapan banding Anda (5 hingga 1.000 karakter).");
  }
  return { reportId, response };
}

function parseReviewSafetyReportInput(input: unknown): {
  reportId: string;
  outcome: "confirmed" | "dismissed";
  redactedOutcome: string;
} {
  const { reportId } = parseReportIdInput(input);
  const data = input as Record<string, unknown>;
  if (data.outcome !== "confirmed" && data.outcome !== "dismissed") {
    throw new Error("Pilih keputusan confirmed atau dismissed.");
  }
  const redactedOutcome =
    typeof data.redactedOutcome === "string" ? data.redactedOutcome.trim() : "";
  if (redactedOutcome.length < 5 || redactedOutcome.length > 600) {
    throw new Error("Ringkasan keputusan teredaksi wajib diisi (5 hingga 600 karakter).");
  }
  return { reportId, outcome: data.outcome, redactedOutcome };
}

function parseResolveSafetyAppealInput(input: unknown): {
  reportId: string;
  outcome: "upheld" | "overturned";
  writtenOutcome: string;
} {
  const { reportId } = parseReportIdInput(input);
  const data = input as Record<string, unknown>;
  if (data.outcome !== "upheld" && data.outcome !== "overturned") {
    throw new Error("Pilih keputusan banding upheld atau overturned.");
  }
  const writtenOutcome =
    typeof data.writtenOutcome === "string" ? data.writtenOutcome.trim() : "";
  if (writtenOutcome.length < 5 || writtenOutcome.length > 600) {
    throw new Error("Keputusan tertulis banding wajib diisi (5 hingga 600 karakter).");
  }
  return { reportId, outcome: data.outcome, writtenOutcome };
}

function projectRedactedFinding(
  reportId: string,
  doc: SafetyReportDocument,
): RedactedSafetyFindingView | null {
  if ((doc.status !== "confirmed" && doc.status !== "overturned") || !doc.review) {
    return null;
  }
  const appealDeadlineMs = doc.review.reviewed_at_ms + SAFETY_APPEAL_WINDOW_MS;
  const nowMs = Date.now();
  return {
    reportId,
    status: doc.status,
    category: doc.category,
    redactedOutcome: doc.review.redacted_outcome,
    reviewedAtMs: doc.review.reviewed_at_ms,
    appealDeadlineMs,
    canAppeal: doc.status === "confirmed" && !doc.appeal && nowMs <= appealDeadlineMs,
    appeal: doc.appeal
      ? {
          response: doc.appeal.response,
          submittedAtMs: doc.appeal.submitted_at_ms,
          status: doc.appeal.status,
          writtenOutcome: doc.appeal.written_outcome,
          resolvedAtMs: doc.appeal.resolved_at_ms,
        }
      : null,
  };
}

export const fileSafetyReport = createServerFn({ method: "POST" })
  .validator(parseFileSafetyReportInput)
  .handler(
    async ({
      data,
    }): Promise<
      | {
          ok: true;
          reportId: string;
          contactBlocked: true;
          safetyHoldApplied: boolean;
        }
      | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (!user) {
        return { ok: false, message: "Sesi login berakhir. Silakan masuk kembali." };
      }

      const db = getAdminFirestore();
      const targetKind: "order" | "listing" =
        data.orderId || data.target?.kind === "order" ? "order" : "listing";
      const subjectId = data.orderId ?? data.target!.id;

      try {
        const result = await db.runTransaction(async (tx) => {
          let buyerId = "";
          let sellerId = "";
          let targetOrderId: string | null = null;
          let targetOrderData: Partial<MarketplaceOrderDocument> | null = null;

          if (targetKind === "order") {
            const orderSnap = await tx.get(marketplaceOrdersCollection().doc(subjectId));
            if (!orderSnap.exists) {
              throw new Error("Pesanan tidak ditemukan.");
            }
            const order = orderSnap.data() as Partial<MarketplaceOrderDocument>;
            if (typeof order.buyer_id !== "string" || typeof order.seller_id !== "string") {
              throw new Error("Data pesanan tidak lengkap.");
            }
            if (user.id !== order.buyer_id && user.id !== order.seller_id) {
              throw new Error("Hanya pihak transaksi yang dapat melaporkan insiden keamanan.");
            }
            buyerId = order.buyer_id;
            sellerId = order.seller_id;
            targetOrderId = orderSnap.id;
            targetOrderData = order;
          } else {
            const listingSnap = await tx.get(sellerListingsCollection().doc(subjectId));
            if (!listingSnap.exists) {
              throw new Error("Listing tidak ditemukan.");
            }
            sellerId = listingSnap.get("seller_id");
            buyerId = user.id === sellerId ? (data.target?.buyerId ?? "") : user.id;
            if (!buyerId || buyerId === sellerId) {
              throw new Error("Pihak yang dilaporkan tidak valid.");
            }
          }

          const reportedMemberId = user.id === buyerId ? sellerId : buyerId;
          if (reportedMemberId === user.id) {
            throw new Error("Anda tidak dapat melaporkan akun sendiri.");
          }

          const blockRef = contactBlockRef(buyerId, sellerId);
          const reportId = key(blockRef.id, user.id, targetKind, subjectId);
          const reportRef = safetyReportRef(reportId);
          const immediateDanger =
            data.category === "immediate-physical-danger" && data.credibleImmediateDanger;

          const [existingReportSnap, activeBuyerOrdersSnap, activeSellerOrdersSnap] =
            await Promise.all([
              tx.get(reportRef),
              immediateDanger && !targetOrderId
                ? tx.get(
                    marketplaceOrdersCollection()
                      .where("buyer_id", "==", buyerId)
                      .where("seller_id", "==", sellerId)
                      .where("escrow_status", "==", "held"),
                  )
                : Promise.resolve(null),
              immediateDanger && !targetOrderId
                ? tx.get(
                    marketplaceOrdersCollection()
                      .where("buyer_id", "==", sellerId)
                      .where("seller_id", "==", buyerId)
                      .where("escrow_status", "==", "held"),
                  )
                : Promise.resolve(null),
            ]);

          if (existingReportSnap.exists) {
            throw new Error("Laporan keamanan untuk transaksi ini sudah dikirim.");
          }

          const nowMs = Date.now();
          const stamp = FieldValue.serverTimestamp();
          let safetyHoldApplied = false;

          if (immediateDanger) {
            const candidateOrders: Array<{
              id: string;
              raw: Partial<MarketplaceOrderDocument>;
            }> = [];
            if (targetOrderId && targetOrderData) {
              candidateOrders.push({ id: targetOrderId, raw: targetOrderData });
            } else {
              for (const snap of [
                ...(activeBuyerOrdersSnap?.docs ?? []),
                ...(activeSellerOrdersSnap?.docs ?? []),
              ]) {
                candidateOrders.push({
                  id: snap.id,
                  raw: snap.data() as Partial<MarketplaceOrderDocument>,
                });
              }
            }

            for (const entry of candidateOrders) {
              const status = normalizeOrderStatus(entry.raw.status);
              if (entry.raw.escrow_status === "held" && isActiveOrderStatus(status)) {
                safetyHoldApplied = true;
                const nextStatus =
                  status === "awaiting_seller" || status === "handover_scheduled"
                    ? "under_review"
                    : status;
                const nextHistory = appendSettlementEntry(entry.raw.settlement_history, {
                  status: "safety_hold",
                  midtransTransactionStatus: "settlement",
                  source: "server_safety_hold",
                  note: "Safety Hold aktif karena laporan bahaya mendesak; Escrow ditahan dan kontak diblokir.",
                  atMs: nowMs,
                });
                tx.update(marketplaceOrdersCollection().doc(entry.id), {
                  safety_hold: true,
                  safety_hold_active: true,
                  safety_hold_previous_status: entry.raw.safety_hold_previous_status ?? status,
                  completion_pause_intervals: appendOpenPauseInterval(entry.raw.completion_pause_intervals, "safety_hold", nowMs),
                  safety_report_id: reportId,
                  escrow_status: "held",
                  status: nextStatus,
                  settlement_history: nextHistory,
                  updated_at: stamp,
                });
              }
            }
          }

          const reportDoc: SafetyReportDocument = {
            reporter_id: user.id,
            reported_member_id: reportedMemberId,
            order_id: targetOrderId,
            subject_id: subjectId,
            kind: targetKind,
            pair_id: blockRef.id,
            category: data.category,
            description: data.description,
            evidence_label: data.evidenceLabel,
            credible_immediate_danger: immediateDanger,
            safety_hold_applied: safetyHoldApplied,
            status: "pending",
            review: null,
            appeal: null,
            created_at_ms: nowMs,
            created_at: stamp as unknown as SafetyReportDocument["created_at"],
            updated_at: stamp as unknown as SafetyReportDocument["updated_at"],
          };

          tx.create(reportRef, reportDoc);
          tx.set(
            blockRef,
            {
              active: true,
              reporters: FieldValue.arrayUnion(user.id),
              updated_at: stamp,
            },
            { merge: true },
          );

          return {
            reportId,
            contactBlocked: true as const,
            safetyHoldApplied,
          };
        });

        return { ok: true, ...result };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Gagal mengirim laporan keamanan. Coba lagi.",
        };
      }
    },
  );

export const getMySafetyReports = createServerFn({ method: "GET" }).handler(
  async (): Promise<ReporterSafetyReportView[]> => {
    const user = await getSessionUser();
    if (!user) return [];

    const snap = await safetyReportsCollection()
      .where("reporter_id", "==", user.id)
      .get();

    const reports: ReporterSafetyReportView[] = snap.docs.map((doc) => {
      const raw = doc.data() as Partial<SafetyReportDocument>;
      return {
        reportId: doc.id,
        orderId: typeof raw.order_id === "string" ? raw.order_id : null,
        category: isSafetyCategory(raw.category) ? raw.category : "threat-or-harassment",
        description: typeof raw.description === "string" ? raw.description : "",
        evidenceLabel: typeof raw.evidence_label === "string" ? raw.evidence_label : null,
        safetyHoldApplied: Boolean(raw.safety_hold_applied),
        status: raw.status ?? "pending",
        createdAtMs: raw.created_at_ms ?? raw.created_at?.toMillis?.() ?? Date.now(),
      };
    });
    reports.sort((a, b) => b.createdAtMs - a.createdAtMs);
    return reports;
  },
);

export const getMySafetyFindings = createServerFn({ method: "GET" }).handler(
  async (): Promise<RedactedSafetyFindingView[]> => {
    const user = await getSessionUser();
    if (!user) return [];

    const snap = await safetyReportsCollection()
      .where("reported_member_id", "==", user.id)
      .get();

    const findings: RedactedSafetyFindingView[] = [];
    for (const doc of snap.docs) {
      const raw = doc.data() as SafetyReportDocument;
      const projected = projectRedactedFinding(doc.id, raw);
      if (projected) findings.push(projected);
    }
    findings.sort((a, b) => b.reviewedAtMs - a.reviewedAtMs);
    return findings;
  },
);

export const appealSafetyFinding = createServerFn({ method: "POST" })
  .validator(parseAppealSafetyFindingInput)
  .handler(
    async ({
      data,
    }): Promise<
      { ok: true; finding: RedactedSafetyFindingView } | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (!user) {
        return { ok: false, message: "Sesi login berakhir. Silakan masuk kembali." };
      }

      const ref = safetyReportRef(data.reportId);
      try {
        const finding = await getAdminFirestore().runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          if (!snap.exists) {
            throw new Error("Temuan keamanan tidak ditemukan.");
          }
          const raw = snap.data() as SafetyReportDocument;
          if (raw.reported_member_id !== user.id) {
            throw new Error("Hanya akun yang dilaporkan yang dapat mengajukan banding.");
          }
          if (raw.status !== "confirmed" || !raw.review) {
            throw new Error("Banding hanya tersedia untuk temuan keamanan yang telah dikonfirmasi.");
          }
          if (raw.appeal) {
            throw new Error("Anda sudah mengajukan satu kali banding untuk temuan ini.");
          }

          const nowMs = Date.now();
          if (nowMs > raw.review.reviewed_at_ms + SAFETY_APPEAL_WINDOW_MS) {
            throw new Error("Batas waktu pengajuan banding 7 hari telah berakhir.");
          }

          const appeal = {
            response: data.response,
            submitted_at_ms: nowMs,
            status: "pending" as const,
            reviewer_id: null,
            written_outcome: null,
            resolved_at_ms: null,
          };

          tx.update(ref, {
            appeal,
            updated_at: FieldValue.serverTimestamp(),
          });

          const projected = projectRedactedFinding(snap.id, { ...raw, appeal });
          if (!projected) throw new Error("Gagal memproyeksikan status banding.");
          return projected;
        });

        return { ok: true, finding };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Pengajuan banding gagal diproses. Coba lagi.",
        };
      }
    },
  );

export const listAdminSafetyReports = createServerFn({ method: "GET" }).handler(
  async (): Promise<
    { ok: true; reports: AdminSafetyReportItem[] } | { ok: false; message: string }
  > => {
    const user = await getSessionUser();
    if (!user) return { ok: false, message: "Sign in required." };

    const adminSnap = await memberProfileRef(user.id).get();
    const adminProfile = adminSnap.data() as MemberProfile | undefined;
    if (!adminProfile || adminProfile.is_restricted || !adminProfile.is_admin) {
      return { ok: false, message: "Admin access required." };
    }

    const snap = await safetyReportsCollection().get();
    if (snap.empty) return { ok: true, reports: [] };

    const memberIds = new Set<string>();
    for (const doc of snap.docs) {
      const raw = doc.data() as Partial<SafetyReportDocument>;
      if (typeof raw.reporter_id === "string") memberIds.add(raw.reporter_id);
      if (typeof raw.reported_member_id === "string") memberIds.add(raw.reported_member_id);
    }

    const profileSnaps = memberIds.size
      ? await getAdminFirestore().getAll(...Array.from(memberIds, memberProfileRef))
      : [];
    const profiles = new Map<string, MemberProfile>();
    for (const profileSnap of profileSnaps) {
      const profile = profileSnap.data() as MemberProfile | undefined;
      if (profileSnap.exists && profile) profiles.set(profileSnap.id, profile);
    }

    const reports: AdminSafetyReportItem[] = [];
    for (const doc of snap.docs) {
      const raw = doc.data() as Partial<SafetyReportDocument>;
      if (
        typeof raw.reporter_id !== "string" ||
        typeof raw.reported_member_id !== "string" ||
        typeof raw.description !== "string"
      ) {
        continue;
      }
      reports.push({
        reportId: doc.id,
        reporterId: raw.reporter_id,
        reporterPublicIdentity: formatPublicIdentity(profiles.get(raw.reporter_id)),
        reportedMemberId: raw.reported_member_id,
        reportedMemberPublicIdentity: formatPublicIdentity(
          profiles.get(raw.reported_member_id),
        ),
        orderId: typeof raw.order_id === "string" ? raw.order_id : null,
        category: isSafetyCategory(raw.category) ? raw.category : "threat-or-harassment",
        description: raw.description,
        evidenceLabel: typeof raw.evidence_label === "string" ? raw.evidence_label : null,
        safetyHoldApplied: Boolean(raw.safety_hold_applied),
        status: raw.status ?? "pending",
        review: raw.review
          ? {
              reviewerId: raw.review.reviewer_id,
              outcome: raw.review.outcome,
              redactedOutcome: raw.review.redacted_outcome,
              reviewedAtMs: raw.review.reviewed_at_ms,
            }
          : null,
        appeal: raw.appeal
          ? {
              response: raw.appeal.response,
              submittedAtMs: raw.appeal.submitted_at_ms,
              status: raw.appeal.status,
              reviewerId: raw.appeal.reviewer_id,
              writtenOutcome: raw.appeal.written_outcome,
              resolvedAtMs: raw.appeal.resolved_at_ms,
            }
          : null,
        createdAtMs: raw.created_at_ms ?? raw.created_at?.toMillis?.() ?? Date.now(),
      });
    }

    reports.sort((a, b) => b.createdAtMs - a.createdAtMs);
    return { ok: true, reports };
  },
);

export const adminReviewSafetyReport = createServerFn({ method: "POST" })
  .validator(parseReviewSafetyReportInput)
  .handler(
    async ({
      data,
    }): Promise<
      { ok: true; reportId: string; status: "confirmed" | "dismissed" } | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (!user) return { ok: false, message: "Sign in required." };

      const db = getAdminFirestore();
      const adminRef = memberProfileRef(user.id);
      const reportRef = safetyReportRef(data.reportId);

      try {
        await db.runTransaction(async (tx) => {
          const [adminSnap, reportSnap] = await Promise.all([
            tx.get(adminRef),
            tx.get(reportRef),
          ]);
          const adminProfile = adminSnap.data() as MemberProfile | undefined;
          if (!adminProfile || adminProfile.is_restricted || !adminProfile.is_admin) {
            throw new Error("Admin access required.");
          }
          if (!reportSnap.exists) {
            throw new Error("Laporan keamanan tidak ditemukan.");
          }
          const report = reportSnap.data() as SafetyReportDocument;
          if (report.status !== "pending") {
            throw new Error("Laporan keamanan ini sudah ditinjau sebelumnya.");
          }

          const reportedRef = memberProfileRef(report.reported_member_id);
          const blockRef = db.collection("contact_blocks").doc(report.pair_id);
          const heldOrdersSnap = await tx.get(
            marketplaceOrdersCollection().where("safety_report_id", "==", reportSnap.id),
          );
          const [reportedSnap, blockSnap, ...listingSnaps] = await Promise.all([
            tx.get(reportedRef),
            tx.get(blockRef),
            ...heldOrdersSnap.docs.map((orderDoc) => {
              const listingId = orderDoc.get("listing_id");
              return typeof listingId === "string" && listingId
                ? tx.get(sellerListingsCollection().doc(listingId))
                : Promise.resolve(null);
            }),
          ]);
          const paySnaps = await Promise.all(
            heldOrdersSnap.docs.map((orderDoc) => {
              const paymentId = orderDoc.get("payment_id");
              return typeof paymentId === "string" && paymentId
                ? tx.get(paymentSessionRef(paymentId))
                : Promise.resolve(null);
            }),
          );

          const nowMs = Date.now();
          const stamp = FieldValue.serverTimestamp();
          const review = {
            reviewer_id: user.id,
            outcome: data.outcome,
            redacted_outcome: data.redactedOutcome,
            reviewed_at_ms: nowMs,
          };

          tx.update(reportRef, {
            status: data.outcome,
            review,
            updated_at: stamp,
          });

          if (data.outcome === "confirmed") {
            const reported = reportedSnap.data() as MemberProfile | undefined;
            if (reportedSnap.exists && reported) {
              tx.update(reportedRef, {
                is_restricted: true,
                has_tier_blocker: true,
                qualifying_partner_ids: [],
                member_tier: deriveMemberTier({
                  identityVerified: isIdentityVerifiedStatus(
                    reported.identity_verification_status,
                  ),
                  qualifyingPartnerCount: 0,
                  hasBlocker: true,
                }),
                updated_at: stamp,
              });
            }

            heldOrdersSnap.docs.forEach((orderDoc, index) => {
              const order = orderDoc.data() as Partial<MarketplaceOrderDocument>;
              if (order.escrow_status === "held" && order.safety_hold) {
                const entry = {
                  status: "escrow_refunded" as const,
                  midtransTransactionStatus: "cancel" as const,
                  source: "server_escrow_refund" as const,
                  note: "Laporan keamanan dikonfirmasi Admin: Escrow dikembalikan ke Buyer dan Safety Hold selesai.",
                  atMs: nowMs,
                };
                tx.update(orderDoc.ref, {
                  status: "refunded",
                  escrow_status: "refunded",
                  safety_hold: false,
                  safety_hold_active: false,
                  safety_hold_previous_status: FieldValue.delete(),
                  completion_pause_intervals: closeOpenPauseIntervals(order.completion_pause_intervals, nowMs, "safety_hold"),
                  settlement_history: appendSettlementEntry(order.settlement_history, entry),
                  resolved_at: stamp,
                  updated_at: stamp,
                });
                const paySnap = paySnaps[index];
                if (paySnap?.exists) {
                  const payDoc = paySnap.data() as Partial<PaymentSessionDocument>;
                  tx.update(paySnap.ref, {
                    settlement_history: appendSettlementEntry(payDoc.settlement_history, entry),
                    updated_at: stamp,
                  });
                }
                const listingSnap = listingSnaps[index];
                if (listingSnap?.exists && listingSnap.get("status") === "reserved") {
                  tx.update(listingSnap.ref, {
                    status: "paused",
                    updated_at: stamp,
                  });
                }
              }
            });
          } else {
            // Dismissed report: release Safety Hold on active orders and remove report block if no other blocks remain.
            heldOrdersSnap.docs.forEach((orderDoc) => {
              const order = orderDoc.data() as Partial<MarketplaceOrderDocument>;
              if (order.safety_hold && order.escrow_status === "held") {
                const resumedStatus = order.safety_hold_previous_status ?? (order.handover_point
                  ? "handover_scheduled"
                  : "awaiting_seller");
                tx.update(orderDoc.ref, {
                  safety_hold: false,
                  safety_hold_active: false,
                  safety_hold_previous_status: FieldValue.delete(),
                  completion_pause_intervals: closeOpenPauseIntervals(order.completion_pause_intervals, nowMs, "safety_hold"),
                  status: resumedStatus,
                  settlement_history: appendSettlementEntry(order.settlement_history, {
                    status: "escrow_held",
                    midtransTransactionStatus: "settlement",
                    source: "server_safety_hold",
                    note: "Laporan keamanan ditolak Admin: Safety Hold dicabut dan transaksi dilanjutkan.",
                    atMs: nowMs,
                  }),
                  updated_at: stamp,
                });
              }
            });

            if (blockSnap.exists) {
              const reporters = Array.isArray(blockSnap.get("reporters"))
                ? (blockSnap.get("reporters") as string[]).filter((id) => id !== report.reporter_id)
                : [];
              const blockedBy = Array.isArray(blockSnap.get("blocked_by"))
                ? (blockSnap.get("blocked_by") as string[])
                : [];
              tx.update(blockRef, {
                reporters,
                active: reporters.length > 0 || blockedBy.length > 0,
                updated_at: stamp,
              });
            }
          }
        });

        return { ok: true, reportId: data.reportId, status: data.outcome };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Gagal menyimpan keputusan laporan keamanan.",
        };
      }
    },
  );

export const adminResolveSafetyAppeal = createServerFn({ method: "POST" })
  .validator(parseResolveSafetyAppealInput)
  .handler(
    async ({
      data,
    }): Promise<
      { ok: true; reportId: string; status: "upheld" | "overturned" } | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (!user) return { ok: false, message: "Sign in required." };

      const db = getAdminFirestore();
      const adminRef = memberProfileRef(user.id);
      const reportRef = safetyReportRef(data.reportId);

      try {
        await db.runTransaction(async (tx) => {
          const [adminSnap, reportSnap] = await Promise.all([
            tx.get(adminRef),
            tx.get(reportRef),
          ]);
          const adminProfile = adminSnap.data() as MemberProfile | undefined;
          if (!adminProfile || adminProfile.is_restricted || !adminProfile.is_admin) {
            throw new Error("Admin access required.");
          }
          if (!reportSnap.exists) {
            throw new Error("Laporan keamanan tidak ditemukan.");
          }
          const report = reportSnap.data() as SafetyReportDocument;
          if (!report.review || !report.appeal || report.appeal.status !== "pending") {
            throw new Error("Tidak ada banding aktif yang menunggu peninjauan.");
          }
          if (report.review.reviewer_id === user.id) {
            throw new Error(
              "Banding keamanan harus ditinjau oleh Admin yang berbeda dari peninjau awal.",
            );
          }

          const reportedRef = memberProfileRef(report.reported_member_id);
          const blockRef = db.collection("contact_blocks").doc(report.pair_id);
          const [reportedSnap, blockSnap, otherConfirmedSnap] = await Promise.all([
            tx.get(reportedRef),
            tx.get(blockRef),
            tx.get(
              safetyReportsCollection()
                .where("reported_member_id", "==", report.reported_member_id)
                .where("status", "==", "confirmed"),
            ),
          ]);

          const nowMs = Date.now();
          const stamp = FieldValue.serverTimestamp();
          const nextAppeal = {
            ...report.appeal,
            status: data.outcome,
            reviewer_id: user.id,
            written_outcome: data.writtenOutcome,
            resolved_at_ms: nowMs,
          };

          const overturned = data.outcome === "overturned";
          tx.update(reportRef, {
            status: overturned ? "overturned" : "confirmed",
            appeal: nextAppeal,
            updated_at: stamp,
          });

          if (overturned) {
            const otherConfirmed = otherConfirmedSnap.docs.some(
              (doc) => doc.id !== reportSnap.id,
            );
            const reported = reportedSnap.data() as MemberProfile | undefined;
            if (!otherConfirmed && reportedSnap.exists && reported) {
              const qualifyingCount = Array.isArray(reported.qualifying_partner_ids)
                ? reported.qualifying_partner_ids.length
                : 0;
              tx.update(reportedRef, {
                is_restricted: false,
                has_tier_blocker: false,
                member_tier: deriveMemberTier({
                  identityVerified: isIdentityVerifiedStatus(
                    reported.identity_verification_status,
                  ),
                  qualifyingPartnerCount: qualifyingCount,
                  hasBlocker: false,
                }),
                updated_at: stamp,
              });
            }

            if (blockSnap.exists) {
              const reporters = Array.isArray(blockSnap.get("reporters"))
                ? (blockSnap.get("reporters") as string[]).filter((id) => id !== report.reporter_id)
                : [];
              const blockedBy = Array.isArray(blockSnap.get("blocked_by"))
                ? (blockSnap.get("blocked_by") as string[])
                : [];
              tx.update(blockRef, {
                reporters,
                active: reporters.length > 0 || blockedBy.length > 0,
                updated_at: stamp,
              });
            }
          }
        });

        return { ok: true, reportId: data.reportId, status: data.outcome };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Gagal menyimpan keputusan banding keamanan.",
        };
      }
    },
  );
