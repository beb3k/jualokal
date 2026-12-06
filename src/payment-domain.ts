import type { PaymentMethod } from "./buyer-domain";

export const SNAP_SANDBOX_EXPIRY_MS = 5 * 60 * 1000;

export type SnapPaymentStatus =
  | "pending"
  | "paid"
  | "expired"
  | "late_settlement"
  | "failed"
  | "cancelled";

export type MidtransTransactionStatus =
  | "pending"
  | "settlement"
  | "expire"
  | "deny"
  | "cancel";

export type SettlementEventSource =
  | "server_snap_init"
  | "browser_return_untrusted"
  | "server_webhook_sandbox"
  | "server_expiry_check"
  | "server_escrow_release"
  | "server_escrow_refund"
  | "server_safety_hold";

export type SettlementHistoryEntry = {
  eventId: string;
  status:
    | SnapPaymentStatus
    | "browser_return_observed"
    | "escrow_held"
    | "escrow_released"
    | "escrow_refunded"
    | "safety_hold";
  midtransTransactionStatus: MidtransTransactionStatus;
  source: SettlementEventSource;
  note: string;
  atMs: number;
};

export type SnapMethodInstruction = {
  title: string;
  channel: string;
  referenceCode: string;
  hint: string;
};

export type SnapPaymentSessionView = {
  paymentId: string;
  midtransOrderId: string;
  snapToken: string;
  snapRedirectUrl: string;
  listingId: string;
  listingTitle: string;
  amountIdr: number;
  paymentMethod: PaymentMethod;
  methodInstruction: SnapMethodInstruction;
  status: SnapPaymentStatus;
  browserReturnObserved: boolean;
  paidVerifiedServerSide: boolean;
  orderId: string | null;
  holdUntilMs: number;
  expiresAtMs: number;
  verifiedAtMs: number | null;
  createdAtMs: number;
  settlementHistory: SettlementHistoryEntry[];
};

export type SnapTimingVerificationResult =
  | { kind: "on_time"; nextStatus: "paid" }
  | { kind: "late"; nextStatus: "late_settlement" }
  | { kind: "expired"; nextStatus: "expired" }
  | { kind: "failed"; nextStatus: "failed" }
  | { kind: "cancelled"; nextStatus: "cancelled" };

export function classifySnapVerificationTiming(input: {
  expiresAtMs: number;
  verifiedAtMs: number;
  outcome: "settlement" | "expire" | "deny" | "cancel";
}): SnapTimingVerificationResult {
  if (input.outcome === "expire") {
    return { kind: "expired", nextStatus: "expired" };
  }
  if (input.outcome === "deny") {
    return { kind: "failed", nextStatus: "failed" };
  }
  if (input.outcome === "cancel") {
    return { kind: "cancelled", nextStatus: "cancelled" };
  }
  if (input.verifiedAtMs > input.expiresAtMs) {
    return { kind: "late", nextStatus: "late_settlement" };
  }
  return { kind: "on_time", nextStatus: "paid" };
}

export function buildSnapMethodInstruction(
  method: PaymentMethod,
  midtransOrderId: string,
): SnapMethodInstruction {
  const suffix = midtransOrderId.replace(/[^A-Za-z0-9]/g, "").slice(-10).padStart(10, "0");
  if (method === "qris") {
    return {
      title: "QRIS Midtrans Snap Sandbox",
      channel: "QRIS (GoPay / OVO / DANA / Mobile Banking)",
      referenceCode: `QRIS-SANDBOX-${suffix}`,
      hint: "Pembayaran hanya sah setelah verifikasi server-side Midtrans Sandbox; redirect browser tidak menandai lunas.",
    };
  }
  if (method === "virtual_account") {
    const digits = Array.from(suffix)
      .map((ch) => String(ch.charCodeAt(0) % 10))
      .join("");
    return {
      title: "Virtual Account Midtrans Snap Sandbox",
      channel: "Virtual Account Sandbox (BCA / Mandiri / BNI / BRI)",
      referenceCode: `8800${digits}`,
      hint: "Nomor VA simulasi terikat ke Checkout Hold 5 menit. Status paid hanya ditetapkan oleh verifikasi server-side.",
    };
  }
  return {
    title: "E-Wallet Midtrans Snap Sandbox",
    channel: "E-Wallet Sandbox (GoPay / OVO / DANA / ShopeePay)",
    referenceCode: `EWALLET-SANDBOX-${suffix}`,
    hint: "Otorisasi e-wallet simulasi; browser return tetap berstatus pending hingga webhook server-side terverifikasi.",
  };
}

export function formatSnapPaymentStatusLabel(status: SnapPaymentStatus): string {
  if (status === "paid") return "Terverifikasi Server (Paid · Escrow Held)";
  if (status === "expired") return "Kedaluwarsa (Expired)";
  if (status === "late_settlement") return "Terlambat Setelah Expiry (Ditolak)";
  if (status === "failed") return "Ditolak Gateway (Failed)";
  if (status === "cancelled") return "Dibatalkan";
  return "Menunggu Verifikasi Server-Side";
}
