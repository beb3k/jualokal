import { MessagesLink } from "./messages-link";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ImageIcon,
  MapPin,
  RefreshCw,
  RotateCcw,
  Scale,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  Store,
} from "lucide-react";

import {
  COD_HANDOVER_MAX_RADIUS_KM,
  formatDistanceKm,
  formatEscrowStatusLabel,
  formatOrderStatusLabel,
  formatPaymentMethodLabel,
  HANDOVER_TIME_SLOTS,
  haversineDistanceKm,
  isActiveOrderStatus,
  MATERIAL_MISMATCH_REASONS,
  type MarketplaceOrderItem,
  type MaterialMismatchReasonLabel,
  type OrderStatus,
} from "@/buyer-domain";
import { HandoverLocationMap } from "@/components/handover-location-map";
import { ChatPanel } from "@/components/chat-panel";
import { PhotoUploader } from "@/components/photo-uploader";
import { wibDate } from "@/chat";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatRupiah } from "@/format";
import type { MapPoint } from "@/map-points";
import {
  formatSnapPaymentStatusLabel,
  type SnapPaymentSessionView,
} from "@/payment-domain";
import type { SafetyCategory } from "@/safety";
import type { SellerProfileState } from "@/seller-domain";
import { formatMemberTierLabel } from "@/trust";
import { getMyOrders } from "@/utils/buyer";
import {
  acceptOrderAndSetHandover,
  approveOrderRefund,
  confirmOrderReceivedAndSatisfied,
  escalateOrderDispute,
  submitMaterialMismatch,
} from "@/utils/orders";
import { getMyPaymentSessions } from "@/utils/payments";
import { fileSafetyReport } from "@/utils/safety";

const NOMINATIM_TIMEOUT_MS = 6_000;

const ORDER_STEPS = [
  { step: 1, label: "Menunggu Seller" },
  { step: 2, label: "Titik COD Dijadwalkan" },
  { step: 3, label: "Serah-Terima" },
  { step: 4, label: "Selesai" },
] as const;

function getOrderStepNumber(status: OrderStatus): number {
  if (status === "awaiting_seller") return 1;
  if (status === "handover_scheduled" || status === "disputed" || status === "under_review") {
    return 3;
  }
  if (status === "completed" || status === "refunded") return 4;
  return 1;
}

function formatCoordsFallback(point: MapPoint) {
  return `Koordinat ${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}`;
}

async function reverseGeocodeNominatim(
  point: MapPoint,
  signal: AbortSignal,
): Promise<string | null> {
  const url = new URL("https://nominatim.openstreetmap.org/reverse");
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("lat", String(point.lat));
  url.searchParams.set("lon", String(point.lng));
  url.searchParams.set("accept-language", "id,en");

  const response = await fetch(url.toString(), {
    signal,
    headers: { Accept: "application/json" },
  });
  if (!response.ok) return null;
  const payload = (await response.json()) as { display_name?: unknown };
  if (typeof payload.display_name === "string" && payload.display_name.trim() !== "") {
    return payload.display_name.trim();
  }
  return null;
}

function OrderStepper({ status }: { status: OrderStatus }) {
  const activeStep = getOrderStepNumber(status);
  const isFinished = status === "completed" || status === "refunded";
  return (
    <ol aria-label="Tahap status pesanan" className="order-stepper">
      {ORDER_STEPS.map((item) => {
        const isDone =
          isFinished ||
          item.step < activeStep ||
          ((status === "handover_scheduled" ||
            status === "disputed" ||
            status === "under_review") &&
            item.step <= 2);
        const isCurrent = !isFinished && item.step === activeStep;
        return (
          <li
            className={
              isDone
                ? "order-step is-done"
                : isCurrent
                  ? "order-step is-current"
                  : "order-step"
            }
            key={item.step}
          >
            <span className="order-step-dot">{isDone ? "✓" : item.step}</span>
            <span className="order-step-label">
              {item.step === 4 && status === "refunded" ? "Refund" : item.label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

type OrdersWorkspaceProps = {
  publicIdentity: string;
  seller: SellerProfileState;
  orders: MarketplaceOrderItem[];
  onOrdersChange: (nextOrders: MarketplaceOrderItem[]) => void;
  onOpenSellerMode?: () => void;
  onOpenBuyerMode: () => void;
  onOpenProfile: () => void;
  onSignOut: () => Promise<void>;
  signingOut: boolean;
  signOutError: string | null;
};

export function OrdersWorkspace({
  publicIdentity,
  seller,
  orders,
  onOrdersChange,
  onOpenSellerMode,
  onOpenBuyerMode,
  onOpenProfile,
  onSignOut,
  signingOut,
  signOutError,
}: OrdersWorkspaceProps) {
  const [roleFilter, setRoleFilter] = useState<"all" | "seller" | "buyer">("all");
  const [refreshing, setRefreshing] = useState(false);

  // Seller COD picker state
  const [acceptingOrderId, setAcceptingOrderId] = useState<string | null>(null);
  const [codPoint, setCodPoint] = useState<MapPoint | null>(null);
  const [codAddress, setCodAddress] = useState("");
  const [codLandmark, setCodLandmark] = useState("");
  const [codDate, setCodDate] = useState(() => wibDate(Date.now()));
  const [codTime, setCodTime] = useState<string>("16:00");
  const [geocoding, setGeocoding] = useState(false);
  const [geocodeFallbackNotice, setGeocodeFallbackNotice] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [submittingAccept, setSubmittingAccept] = useState(false);
  const [acceptError, setAcceptError] = useState<string | null>(null);

  // Buyer completion & Material Mismatch (0-5 photos) state
  const [confirmingOrderId, setConfirmingOrderId] = useState<string | null>(null);
  const [complainingOrderId, setComplainingOrderId] = useState<string | null>(null);
  const [disputeReason, setDisputeReason] = useState<MaterialMismatchReasonLabel>(
    MATERIAL_MISMATCH_REASONS[0],
  );
  const [disputeNote, setDisputeNote] = useState("");
  const [disputePhotoIds, setDisputePhotoIds] = useState<string[]>([]);
  const [disputePhotoBusy, setDisputePhotoBusy] = useState(false);
  const [submittingComplaint, setSubmittingComplaint] = useState(false);

  // Safety report state
  const [safetyOrderId, setSafetyOrderId] = useState<string | null>(null);
  const [safetyCategory, setSafetyCategory] = useState<SafetyCategory>(
    "immediate-physical-danger",
  );
  const [safetyDescription, setSafetyDescription] = useState("");
  const [safetyEvidence, setSafetyEvidence] = useState("");
  const [submittingSafety, setSubmittingSafety] = useState(false);

  // Midtrans Snap Sandbox payment history state
  const [showSnapHistory, setShowSnapHistory] = useState(false);
  const [snapSessions, setSnapSessions] = useState<SnapPaymentSessionView[] | null>(null);
  const [loadingSnapHistory, setLoadingSnapHistory] = useState(false);

  // Seller dispute resolution state
  const [resolvingDisputeOrderId, setResolvingDisputeOrderId] = useState<string | null>(null);

  const [orderNotice, setOrderNotice] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);

  const geocodeAbortRef = useRef<AbortController | null>(null);

  useEffect(() => () => geocodeAbortRef.current?.abort(), []);

  const acceptingOrder =
    orders.find((order) => order.id === acceptingOrderId && order.role === "seller") ?? null;

  const filteredOrders = orders.filter((order) =>
    roleFilter === "all" ? true : order.role === roleFilter,
  );

  const incomingSellerCount = orders.filter(
    (order) =>
      order.role === "seller" &&
      (order.status === "awaiting_seller" || order.status === "disputed"),
  ).length;

  const codDistanceKm =
    codPoint && seller.homeAnchor ? haversineDistanceKm(seller.homeAnchor, codPoint) : null;
  const codOutOfBounds =
    codDistanceKm !== null && codDistanceKm > COD_HANDOVER_MAX_RADIUS_KM;

  const awaitingHandover = orders.some(order => order.status === "awaiting_seller" || order.status === "handover_scheduled");
  useEffect(() => {
    if (!awaitingHandover) return;
    let active = true;
    let request = 0;
    async function sync() {
      if (document.hidden) return;
      const current = ++request;
      try {
        const fresh = await getMyOrders();
        if (active && current === request) onOrdersChange(fresh);
      } catch { /* Keep the last order list available for a manual refresh. */ }
    }
    const timer = window.setInterval(sync, 5000);
    window.addEventListener("jualokal-orders-changed", sync);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("jualokal-orders-changed", sync);
    };
  }, [awaitingHandover, onOrdersChange]);

  async function handleRefreshOrders() {
    setRefreshing(true);
    try {
      const fresh = await getMyOrders();
      onOrdersChange(fresh);
    } finally {
      setRefreshing(false);
    }
  }

  function startAcceptCod(order: MarketplaceOrderItem) {
    setAcceptingOrderId(order.id);
    setCodPoint(null);
    setCodAddress("");
    setCodLandmark("");
    setCodTime("16:00");
    setGeocodeFallbackNotice(null);
    setAcceptError(null);
    setOrderNotice(null);
  }

  function closeAcceptCod() {
    geocodeAbortRef.current?.abort();
    setAcceptingOrderId(null);
    setAcceptError(null);
  }

  async function handlePickCodPoint(point: MapPoint) {
    setCodPoint(point);
    setAcceptError(null);
    setGeocodeFallbackNotice(null);

    geocodeAbortRef.current?.abort();
    const controller = new AbortController();
    geocodeAbortRef.current = controller;
    const timeoutId = window.setTimeout(() => controller.abort(), NOMINATIM_TIMEOUT_MS);

    setGeocoding(true);
    try {
      const resolved = await reverseGeocodeNominatim(point, controller.signal);
      if (controller.signal.aborted) return;
      if (resolved) {
        setCodAddress(resolved);
      } else {
        setCodAddress(formatCoordsFallback(point));
        setGeocodeFallbackNotice(
          "Alamat otomatis tidak ditemukan. Koordinat tetap terekam dan dapat diedit manual.",
        );
      }
    } catch {
      if (controller.signal.aborted && geocodeAbortRef.current !== controller) return;
      setCodAddress(formatCoordsFallback(point));
      setGeocodeFallbackNotice(
        "Reverse geocoding lambat/gagal. Koordinat tetap terekam — lengkapi alamat manual jika perlu.",
      );
    } finally {
      window.clearTimeout(timeoutId);
      if (geocodeAbortRef.current === controller) {
        setGeocoding(false);
      }
    }
  }

  function handleCodSearchSelect(point: MapPoint, resolvedAddress: string) {
    geocodeAbortRef.current?.abort();
    geocodeAbortRef.current = null;
    setGeocoding(false);
    setCodPoint(point);
    setCodAddress(resolvedAddress);
    setGeocodeFallbackNotice(null);
    setAcceptError(null);
  }

  async function copyText(id: string, text: string) {
    if (!text.trim()) return;
    try {
      await navigator.clipboard.writeText(text.trim());
      setCopiedId(id);
      window.setTimeout(() => {
        setCopiedId((current) => (current === id ? null : current));
      }, 2000);
    } catch {
      setCopiedId(null);
    }
  }

  async function handleSubmitAcceptCod(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!acceptingOrder) return;
    setAcceptError(null);

    if (!seller.homeAnchor) {
      setAcceptError(
        "Home Anchor Anda belum disetel. Buka Mode Seller untuk menyimpan Home Anchor terlebih dahulu.",
      );
      return;
    }
    if (!codPoint) {
      setAcceptError("Klik peta atau cari tempat publik untuk menaruh titik COD.");
      return;
    }
    if (codOutOfBounds) {
      setAcceptError(
        `Titik COD berada di luar batas ${COD_HANDOVER_MAX_RADIUS_KM} km dari Home Anchor Anda.`,
      );
      return;
    }

    const effectiveAddress = codAddress.trim() || formatCoordsFallback(codPoint);
    setSubmittingAccept(true);
    try {
      const result = await acceptOrderAndSetHandover({
        data: {
          orderId: acceptingOrder.id,
          handoverPoint: codPoint,
          handoverAddress: effectiveAddress,
          handoverLandmark: codLandmark.trim() || null,
          handoverDate: codDate,
          handoverTime: codTime,
        },
      });
      if (!result.ok) {
        setAcceptError(result.message);
        return;
      }

      onOrdersChange(
        orders.map((order) => (order.id === result.order.id ? result.order : order)),
      );
      setAcceptingOrderId(null);
      setOrderNotice({
        kind: "success",
        text: `Titik COD untuk "${result.order.listingSnapshot.title}" berhasil dijadwalkan pukul ${result.order.handoverTime} WIB.`,
      });
    } catch {
      setAcceptError("Gagal menjadwalkan titik COD. Coba lagi.");
    } finally {
      setSubmittingAccept(false);
    }
  }

  async function handleBuyerConfirmSatisfied(order: MarketplaceOrderItem) {
    setOrderNotice(null);
    setConfirmingOrderId(order.id);
    try {
      const result = await confirmOrderReceivedAndSatisfied({
        data: { orderId: order.id },
      });
      if (!result.ok) {
        setOrderNotice({ kind: "error", text: result.message });
        return;
      }

      onOrdersChange(
        orders.map((item) => (item.id === result.order.id ? result.order : item)),
      );
      if (complainingOrderId === order.id) setComplainingOrderId(null);
      setOrderNotice({
        kind: "success",
        text: `Transaksi selesai! Dana Escrow dicairkan ke Seller ${result.order.counterpartyName} (Member Tier: ${formatMemberTierLabel(result.sellerNextTier)}, ${result.sellerHandoverCount} serah-terima berhasil).`,
      });
    } catch {
      setOrderNotice({
        kind: "error",
        text: "Konfirmasi penerimaan barang gagal diproses. Coba lagi.",
      });
    } finally {
      setConfirmingOrderId(null);
    }
  }

  function openComplaintForm(orderId: string) {
    setComplainingOrderId(orderId);
    setDisputeReason(MATERIAL_MISMATCH_REASONS[0]);
    setDisputeNote("");
    setDisputePhotoIds([]);
    setOrderNotice(null);
  }

  async function handleSubmitComplaint(event: FormEvent<HTMLFormElement>, orderId: string) {
    event.preventDefault();
    setOrderNotice(null);
    setSubmittingComplaint(true);
    try {
      const result = await submitMaterialMismatch({
        data: {
          orderId,
          reason: disputeReason,
          note: disputeNote,
          photoIds: disputePhotoIds,
        },
      });
      if (!result.ok) {
        setOrderNotice({ kind: "error", text: result.message });
        return;
      }
      onOrdersChange(
        orders.map((item) => (item.id === result.order.id ? result.order : item)),
      );
      setComplainingOrderId(null);
      setDisputeNote("");
      setDisputePhotoIds([]);
      setOrderNotice({
        kind: "success",
        text: "Klaim Material Mismatch berhasil dikirim. Dana Escrow dibekukan sementara menunggu respon Seller.",
      });
    } catch {
      setOrderNotice({ kind: "error", text: "Komplain gagal dikirim. Coba lagi." });
    } finally {
      setSubmittingComplaint(false);
    }
  }

  function openSafetyForm(orderId: string) {
    setSafetyOrderId(orderId);
    setSafetyCategory("immediate-physical-danger");
    setSafetyDescription("");
    setSafetyEvidence("");
    setOrderNotice(null);
  }

  async function handleSubmitSafetyReport(
    event: FormEvent<HTMLFormElement>,
    order: MarketplaceOrderItem,
  ) {
    event.preventDefault();
    setOrderNotice(null);
    setSubmittingSafety(true);
    try {
      const result = await fileSafetyReport({
        data: {
          orderId: order.id,
          category: safetyCategory,
          description: safetyDescription,
          evidenceLabel: safetyEvidence.trim() || null,
          credibleImmediateDanger: safetyCategory === "immediate-physical-danger",
        },
      });
      if (!result.ok) {
        setOrderNotice({ kind: "error", text: result.message });
        return;
      }
      const fresh = await getMyOrders();
      onOrdersChange(fresh);
      setSafetyOrderId(null);
      setSafetyDescription("");
      setSafetyEvidence("");
      setOrderNotice({
        kind: "success",
        text: result.safetyHoldApplied
          ? "Laporan keamanan diterima. Kontak diblokir dan Escrow langsung ditempatkan pada Safety Hold."
          : "Laporan keamanan diterima dan kontak diblokir.",
      });
    } catch {
      setOrderNotice({ kind: "error", text: "Gagal mengirim laporan keamanan. Coba lagi." });
    } finally {
      setSubmittingSafety(false);
    }
  }

  async function handleToggleSnapHistory() {
    const next = !showSnapHistory;
    setShowSnapHistory(next);
    if (next) {
      setLoadingSnapHistory(true);
      try {
        const list = await getMyPaymentSessions();
        setSnapSessions(list);
      } finally {
        setLoadingSnapHistory(false);
      }
    }
  }

  async function handleSellerApproveRefund(order: MarketplaceOrderItem) {
    setOrderNotice(null);
    setResolvingDisputeOrderId(order.id);
    try {
      const result = await approveOrderRefund({ data: { orderId: order.id } });
      if (!result.ok) {
        setOrderNotice({ kind: "error", text: result.message });
        return;
      }
      onOrdersChange(
        orders.map((item) => (item.id === result.order.id ? result.order : item)),
      );
      setOrderNotice({
        kind: "success",
        text: `Refund disetujui! Dana dikembalikan ke Buyer dan "${result.order.listingSnapshot.title}" aktif kembali untuk dijual.`,
      });
    } catch {
      setOrderNotice({ kind: "error", text: "Refund gagal diproses. Coba lagi." });
    } finally {
      setResolvingDisputeOrderId(null);
    }
  }

  async function handleSellerEscalateDispute(order: MarketplaceOrderItem) {
    setOrderNotice(null);
    setResolvingDisputeOrderId(order.id);
    try {
      const result = await escalateOrderDispute({ data: { orderId: order.id } });
      if (!result.ok) {
        setOrderNotice({ kind: "error", text: result.message });
        return;
      }
      onOrdersChange(
        orders.map((item) => (item.id === result.order.id ? result.order : item)),
      );
      setOrderNotice({
        kind: "success",
        text: "Komplain dieskalasi ke tim mediasi Jualokal. Dana Escrow tetap dibekukan hingga mediasi selesai.",
      });
    } catch {
      setOrderNotice({ kind: "error", text: "Eskalasi komplain gagal diproses. Coba lagi." });
    } finally {
      setResolvingDisputeOrderId(null);
    }
  }

  return (
    <div className="seller-workspace-shell orders-workspace-shell">
      <header className="seller-ws-header">
        <div className="seller-ws-header-start">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true">
              J
            </span>
            <span>jualokal</span>
          </div>
          <span className="seller-ws-badge">Orders & COD Handover</span>
        </div>

        <div className="seller-ws-header-end">
          <MessagesLink />
          {seller.sellerActivated && onOpenSellerMode ? (
            <button
              className="button button-compact button-outline"
              onClick={onOpenSellerMode}
              type="button"
            >
              <Store aria-hidden="true" className="size-4" />
              Mode Seller
            </button>
          ) : null}

          <button
            className="button button-compact button-outline"
            onClick={onOpenBuyerMode}
            type="button"
          >
            <ShoppingBag aria-hidden="true" className="size-4" />
            Mode Buyer
          </button>

          <button
            className="button button-compact button-outline"
            onClick={onOpenProfile}
            type="button"
          >
            Profil Member
          </button>

          <span className="seller-ws-identity">{publicIdentity}</span>

          <button
            className="button button-compact button-outline"
            disabled={signingOut}
            onClick={onSignOut}
            type="button"
          >
            {signingOut ? "Signing out…" : "Sign out"}
          </button>
        </div>

        {signOutError ? (
          <p className="seller-ws-header-alert" role="alert">
            {signOutError}
          </p>
        ) : null}
      </header>

      {acceptingOrder ? (
        <main
          aria-label={`Pilih Titik COD ${COD_HANDOVER_MAX_RADIUS_KM} km`}
          className="seller-workspace-main"
        >
          <section
            aria-label={`Peta Penentuan Titik COD ${COD_HANDOVER_MAX_RADIUS_KM} km`}
            className="seller-map-section"
          >
            {seller.homeAnchor ? (
              <HandoverLocationMap
                handoverPoint={codPoint}
                homeAnchor={seller.homeAnchor}
                mode="seller-picker"
                onPickPoint={(point) => void handlePickCodPoint(point)}
                onSearchSelect={handleCodSearchSelect}
                outOfBounds={codOutOfBounds}
              />
            ) : (
              <div className="handover-missing-anchor">
                <p>Home Anchor belum disetel. Atur Home Anchor di Mode Seller terlebih dahulu.</p>
                {onOpenSellerMode ? (
                  <Button onClick={onOpenSellerMode} type="button">
                    Buka Mode Seller
                  </Button>
                ) : null}
              </div>
            )}
          </section>

          <div className="seller-workspace-panel">
            <section className="seller-panel-card">
              <button className="buyer-back-btn" onClick={closeAcceptCod} type="button">
                <ArrowLeft aria-hidden="true" className="size-4" />
                Kembali ke Daftar Orders
              </button>

              <div>
                <p className="eyebrow">
                  Accept Pesanan · Peta COD {COD_HANDOVER_MAX_RADIUS_KM} km
                </p>
                <h1>{acceptingOrder.listingSnapshot.title}</h1>
                <p className="seller-helper-text">
                  Pembeli: <strong>{acceptingOrder.counterpartyName}</strong> ·{" "}
                  <strong>{formatRupiah(acceptingOrder.listingSnapshot.priceIdr)}</strong>
                </p>
              </div>

              <OrderStepper status={acceptingOrder.status} />

              {codDistanceKm !== null ? (
                <div
                  className={
                    codOutOfBounds
                      ? "cod-distance-indicator is-invalid"
                      : "cod-distance-indicator is-valid"
                  }
                  role="status"
                >
                  <MapPin aria-hidden="true" className="size-4" />
                  <span>
                    {codOutOfBounds
                      ? `${formatDistanceKm(codDistanceKm)} dari lokasimu · Melebihi batas maksimal ${COD_HANDOVER_MAX_RADIUS_KM} km`
                      : `${formatDistanceKm(codDistanceKm)} dari lokasimu · Dalam batas ${COD_HANDOVER_MAX_RADIUS_KM} km`}
                  </span>
                </div>
              ) : (
                <p className="seller-helper-text">
                  Klik peta atau gunakan kotak pencarian di sebelah kiri untuk memilih titik COD
                  publik dalam radius {COD_HANDOVER_MAX_RADIUS_KM} km dari Home Anchor Anda.
                </p>
              )}

              <form className="seller-location-form" onSubmit={handleSubmitAcceptCod}>
                <div className="seller-field-group">
                  <div className="seller-field-header">
                    <Label htmlFor="cod-address">Alamat Lengkap Titik COD</Label>
                    <button
                      className="seller-copy-btn"
                      disabled={!codAddress.trim() && !codPoint}
                      onClick={() =>
                        void copyText(
                          "cod-draft",
                          codAddress.trim() || (codPoint ? formatCoordsFallback(codPoint) : ""),
                        )
                      }
                      type="button"
                    >
                      {copiedId === "cod-draft" ? (
                        <>
                          <Check aria-hidden="true" className="seller-inline-icon" /> Tersalin
                        </>
                      ) : (
                        <>
                          <Copy aria-hidden="true" className="seller-inline-icon" /> Copy
                        </>
                      )}
                    </button>
                  </div>
                  <textarea
                    className="seller-textarea"
                    id="cod-address"
                    onChange={(event) => setCodAddress(event.target.value)}
                    placeholder={
                      geocoding
                        ? "Mengambil alamat dari OpenStreetMap…"
                        : "Alamat titik COD akan terisi otomatis saat Anda klik peta, atau ketik manual"
                    }
                    rows={2}
                    value={codAddress}
                  />
                  {geocodeFallbackNotice ? (
                    <p className="seller-warning-text" role="status">
                      {geocodeFallbackNotice}
                    </p>
                  ) : null}
                </div>

                <div className="seller-field-group">
                  <Label htmlFor="cod-landmark">Catatan Patokan (opsional)</Label>
                  <Input
                    id="cod-landmark"
                    maxLength={200}
                    onChange={(event) => setCodLandmark(event.target.value)}
                    placeholder="Misal: Depan Indomaret / meja luar kafe"
                    value={codLandmark}
                  />
                </div>

                <div className="seller-field-group">
                  <Label htmlFor="cod-date">Handover date (Bandung)</Label>
                  <Input id="cod-date" type="date" min={wibDate(Date.now())} value={codDate} required onChange={event => setCodDate(event.target.value)} />
                  <Label htmlFor="cod-time">
                    <Clock aria-hidden="true" className="seller-inline-icon" /> Jam Ketemuan (WIB)
                  </Label>
                  <select
                    className="seller-select"
                    id="cod-time"
                    onChange={(event) => setCodTime(event.target.value)}
                    value={codTime}
                  >
                    {HANDOVER_TIME_SLOTS.map((slot) => (
                      <option key={slot} value={slot}>
                        {slot} WIB
                      </option>
                    ))}
                  </select>
                  <div className="seller-privacy-banner">
                    <ShieldCheck aria-hidden="true" className="seller-inline-icon" />
                    <p>
                      Demi keamanan bersama, jadwal COD hanya tersedia hingga pukul 18:00 WIB.
                    </p>
                  </div>
                </div>

                {acceptError ? (
                  <p className="seller-feedback-error" role="alert">
                    {acceptError}
                  </p>
                ) : null}

                <div className="buyer-checkout-actions">
                  <Button
                    className="w-full"
                    disabled={
                      !seller.homeAnchor || !codPoint || codOutOfBounds || submittingAccept
                    }
                    size="lg"
                    type="submit"
                  >
                    {submittingAccept
                      ? "Menyimpan jadwal COD…"
                      : "Konfirmasi & Jadwalkan Titik COD"}
                  </Button>
                  <Button
                    className="w-full"
                    disabled={submittingAccept}
                    onClick={closeAcceptCod}
                    type="button"
                    variant="outline"
                  >
                    Batal
                  </Button>
                </div>
              </form>
            </section>
          </div>
        </main>
      ) : (
        <main aria-label="Daftar Orders" className="orders-page-main">
          <div className="orders-page-header">
            <div>
              <p className="eyebrow">Transaksi, Chat & Serah-Terima COD</p>
              <h1>Daftar Orders ({orders.length})</h1>
            </div>
            <div className="orders-page-controls">
              <div className="orders-filter-tabs" role="tablist">
                <button
                  aria-selected={roleFilter === "all"}
                  className={
                    roleFilter === "all" ? "orders-filter-tab is-active" : "orders-filter-tab"
                  }
                  onClick={() => setRoleFilter("all")}
                  role="tab"
                  type="button"
                >
                  Semua ({orders.length})
                </button>
                <button
                  aria-selected={roleFilter === "seller"}
                  className={
                    roleFilter === "seller" ? "orders-filter-tab is-active" : "orders-filter-tab"
                  }
                  onClick={() => setRoleFilter("seller")}
                  role="tab"
                  type="button"
                >
                  Pesanan Masuk
                  {incomingSellerCount > 0 ? (
                    <span className="buyer-order-badge">{incomingSellerCount}</span>
                  ) : null}
                </button>
                <button
                  aria-selected={roleFilter === "buyer"}
                  className={
                    roleFilter === "buyer" ? "orders-filter-tab is-active" : "orders-filter-tab"
                  }
                  onClick={() => setRoleFilter("buyer")}
                  role="tab"
                  type="button"
                >
                  Pembelian Saya
                </button>
              </div>
              <button
                className="seller-copy-btn"
                onClick={() => void handleToggleSnapHistory()}
                type="button"
              >
                {showSnapHistory ? "Tutup Riwayat Snap" : "Riwayat Snap"}
              </button>
              <button
                className="seller-copy-btn"
                disabled={refreshing}
                onClick={() => void handleRefreshOrders()}
                type="button"
              >
                <RefreshCw aria-hidden="true" className="seller-inline-icon" />
                {refreshing ? "Memuat…" : "Refresh"}
              </button>
            </div>
          </div>

          {showSnapHistory ? (
            <section aria-label="Midtrans Snap Settlement History" className="seller-panel-card">
              <div className="seller-field-header">
                <div>
                  <p className="eyebrow">Midtrans Snap Sandbox</p>
                  <h2>Riwayat Pembayaran & Settlement</h2>
                </div>
              </div>
              {loadingSnapHistory ? (
                <p className="seller-helper-text">Memuat riwayat pembayaran Snap…</p>
              ) : !snapSessions || snapSessions.length === 0 ? (
                <p className="seller-helper-text">Belum ada sesi pembayaran Midtrans Snap Sandbox.</p>
              ) : (
                <ul className="orders-cards-list">
                  {snapSessions.map((session) => (
                    <li className="order-handover-details" key={session.paymentId}>
                      <div className="seller-field-header">
                        <strong>{session.listingTitle}</strong>
                        <Badge>{formatSnapPaymentStatusLabel(session.status)}</Badge>
                      </div>
                      <p className="seller-helper-text">
                        Order ID: <code>{session.midtransOrderId}</code> ·{" "}
                        {formatPaymentMethodLabel(session.paymentMethod)} ·{" "}
                        <strong>{formatRupiah(session.amountIdr)}</strong>
                      </p>
                      <p className="seller-helper-text">
                        Paid terverifikasi server:{" "}
                        <strong>{session.paidVerifiedServerSide ? "Ya" : "Tidak"}</strong> ·
                        Browser return tercatat:{" "}
                        <strong>{session.browserReturnObserved ? "Ya" : "Tidak"}</strong>
                      </p>
                      {session.settlementHistory.length > 0 ? (
                        <ul className="seller-helper-text" style={{ paddingLeft: 18 }}>
                          {session.settlementHistory.map((evt) => (
                            <li key={evt.eventId}>
                              <strong>[{evt.status}]</strong> ({evt.source}) — {evt.note}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : null}

          {orderNotice ? (
            <p
              className={
                orderNotice.kind === "error"
                  ? "seller-feedback-error"
                  : "seller-feedback-success"
              }
              role={orderNotice.kind === "error" ? "alert" : "status"}
            >
              {orderNotice.text}
            </p>
          ) : null}

          {filteredOrders.length === 0 ? (
            <section className="seller-panel-card">
              <div className="seller-empty-listings">
                <p>Belum ada pesanan pada tab ini.</p>
              </div>
            </section>
          ) : (
            <ul className="orders-cards-list">
              {filteredOrders.map((order) => (
                <li className="seller-panel-card order-full-card" key={order.id}>
                  <div className="order-card-top">
                    <div className="order-card-item">
                      <div className="seller-listing-thumb">
                        {order.listingSnapshot.photoDataUrl ? (
                          <img
                            alt={`Foto ${order.listingSnapshot.title}`}
                            src={order.listingSnapshot.photoDataUrl}
                          />
                        ) : (
                          <span aria-hidden="true">
                            <ImageIcon className="seller-inline-icon" /> Tanpa foto
                          </span>
                        )}
                      </div>
                      <div className="seller-listing-body">
                        <div className="seller-listing-topline">
                          <Badge>
                            {order.role === "seller"
                              ? "Pesanan Masuk (Seller)"
                              : "Pembelian (Buyer)"}
                          </Badge>
                          <span
                            className={
                              order.status === "disputed" || order.status === "under_review"
                                ? "seller-condition-pill is-dispute"
                                : order.status === "refunded"
                                  ? "seller-condition-pill is-refunded"
                                  : "seller-condition-pill"
                            }
                          >
                            {formatOrderStatusLabel(order.status)}
                          </span>
                        </div>
                        <h2>{order.listingSnapshot.title}</h2>
                        <p className="seller-listing-price">
                          {formatRupiah(order.listingSnapshot.priceIdr)}
                        </p>
                        <p className="seller-helper-text">
                          {order.role === "seller" ? "Pembeli" : "Penjual"}:{" "}
                          <strong>{order.counterpartyName}</strong> ·{" "}
                          {formatPaymentMethodLabel(order.paymentMethod)}
                          {order.midtransOrderId ? (
                            <>
                              {" "}
                              · <code>{order.midtransOrderId}</code>
                            </>
                          ) : null}
                        </p>
                        <p className="buyer-escrow-pill">
                          <ShieldCheck aria-hidden="true" className="seller-inline-icon" />{" "}
                          {formatEscrowStatusLabel(order.escrowStatus)}
                        </p>
                      </div>
                    </div>
                  </div>

                  {order.settlementHistory && order.settlementHistory.length > 0 ? (
                    <details>
                      <summary className="seller-helper-text">
                        Settlement History ({order.settlementHistory.length})
                      </summary>
                      <ul className="seller-helper-text" style={{ marginTop: 6, paddingLeft: 18 }}>
                        {order.settlementHistory.map((evt) => (
                          <li key={evt.eventId}>
                            <strong>[{evt.status}]</strong> ({evt.source}) — {evt.note}
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : null}

                  {order.safetyHold ? (
                    <div className="order-dispute-banner" role="alert">
                      <div className="order-dispute-header">
                        <ShieldAlert aria-hidden="true" className="size-5" />
                        <div>
                          <strong>Safety Hold Aktif — Dana Escrow Ditahan & Kontak Diblokir</strong>
                          <p>
                            Laporan bahaya mendesak telah diterima. Pertemuan serah-terima
                            dihentikan dan dana Escrow ditahan hingga tim Jualokal menyelesaikan
                            peninjauan keamanan.
                          </p>
                        </div>
                      </div>
                    </div>
                  ) : null}

                  {order.status === "cancelled" ? (
                    <div className="seller-privacy-banner">
                      <p>{order.cancelledByBuyerBlock ? "Order cancelled after buyer contact block. Escrow refunded. The listing returned to sale." : "Order cancelled."}
                        {order.strikeExpiresMs && order.role === "buyer" && (
                          <> Your Reliability Strike {order.strikeExpiresMs > Date.now() ? "expires" : "expired"} on {new Date(order.strikeExpiresMs).toLocaleDateString("en-GB")}.</>
                        )}
                      </p>
                    </div>
                  ) : <OrderStepper status={order.status} />}

                  {/* Seller POV: Accept & Pilih Titik COD */}
                  {!order.safetyHold && order.role === "seller" && order.status === "awaiting_seller" ? (
                    <div className="order-action-box">
                      <p className="seller-helper-text">
                        Dana pembeli sudah ditahan di Escrow. Terima pesanan ini dan tentukan titik
                        pertemuan COD dalam radius maksimal {COD_HANDOVER_MAX_RADIUS_KM} km dari
                        Home Anchor Anda (maksimal pukul 18:00 WIB).
                      </p>
                      <Button onClick={() => startAcceptCod(order)} size="lg" type="button">
                        Accept & Pilih Titik COD
                      </Button>
                    </div>
                  ) : null}

                  {/* Buyer POV waiting for Seller */}
                  {!order.safetyHold && order.role === "buyer" && order.status === "awaiting_seller" ? (
                    <div className="order-info-box">
                      <p className="seller-helper-text">
                        Menunggu Seller <strong>{order.counterpartyName}</strong> menerima pesanan
                        dan menentukan titik pertemuan COD (maks {COD_HANDOVER_MAX_RADIUS_KM} km,
                        sebelum pukul 18:00 WIB).
                      </p>
                    </div>
                  ) : null}

                  {/* Scheduled COD view */}
                  {!order.safetyHold && order.status === "handover_scheduled" && order.handoverPoint ? (
                    <div className="order-handover-section">
                      {order.role === "buyer" ? (
                        <HandoverLocationMap
                          handoverPoint={order.handoverPoint}
                          mode="buyer-view"
                        />
                      ) : null}

                      <div className="order-handover-details">
                        <div className="seller-field-header">
                          <p className="eyebrow">Detail Titik Pertemuan COD</p>
                          {order.handoverAddress ? (
                            <button
                              className="seller-copy-btn"
                              onClick={() =>
                                void copyText(
                                  order.id,
                                  order.handoverLandmark
                                    ? `${order.handoverAddress} (${order.handoverLandmark})`
                                    : order.handoverAddress ?? "",
                                )
                              }
                              type="button"
                            >
                              {copiedId === order.id ? (
                                <>
                                  <Check aria-hidden="true" className="seller-inline-icon" />{" "}
                                  Tersalin
                                </>
                              ) : (
                                <>
                                  <Copy aria-hidden="true" className="seller-inline-icon" /> Copy
                                  Alamat
                                </>
                              )}
                            </button>
                          ) : null}
                        </div>

                        <p className="order-handover-address">
                          <MapPin aria-hidden="true" className="seller-inline-icon" />{" "}
                          {order.handoverAddress ?? formatCoordsFallback(order.handoverPoint)}
                        </p>
                        {order.handoverLandmark ? (
                          <p className="seller-helper-text">
                            <strong>Patokan:</strong> {order.handoverLandmark}
                          </p>
                        ) : null}
                        {order.handoverTime ? (
                          <p className="order-handover-time">
                            <Clock aria-hidden="true" className="seller-inline-icon" /> Jadwal:{" "}
                            <strong>{order.handoverDate} {order.handoverTime} WIB</strong>
                          </p>
                        ) : null}

                        {order.role === "buyer" ? (
                          <div className="order-buyer-confirm-box">
                            <p className="seller-helper-text">
                              Pastikan Anda sudah memeriksa barang secara langsung saat ketemuan.
                              Konfirmasi ini mencairkan dana Escrow ke Seller, atau ajukan komplain
                              jika ada kendala.
                            </p>
                            <div className="order-buyer-actions-row">
                              <Button
                                disabled={confirmingOrderId === order.id || submittingComplaint}
                                onClick={() => void handleBuyerConfirmSatisfied(order)}
                                size="lg"
                                type="button"
                              >
                                <CheckCircle2 aria-hidden="true" className="size-4" />
                                {confirmingOrderId === order.id
                                  ? "Menyelesaikan transaksi…"
                                  : "Barang Diterima & Puas"}
                              </Button>

                              <Button
                                className="order-complain-trigger-btn"
                                disabled={confirmingOrderId === order.id || submittingComplaint}
                                onClick={() =>
                                  complainingOrderId === order.id
                                    ? setComplainingOrderId(null)
                                    : openComplaintForm(order.id)
                                }
                                size="lg"
                                type="button"
                                variant="outline"
                              >
                                <AlertTriangle aria-hidden="true" className="size-4" />
                                {complainingOrderId === order.id
                                  ? "Tutup Form Komplain"
                                  : "Ajukan Komplain"}
                              </Button>
                            </div>

                            {complainingOrderId === order.id ? (
                              <form
                                className="order-complaint-form"
                                onSubmit={(event) => void handleSubmitComplaint(event, order.id)}
                              >
                                <p className="eyebrow">Form Komplain & Pembekuan Escrow</p>

                                <div className="seller-field-group">
                                  <Label htmlFor={`dispute-reason-${order.id}`}>
                                    Alasan Material Mismatch / Komplain
                                  </Label>
                                  <select
                                    className="seller-select"
                                    id={`dispute-reason-${order.id}`}
                                    onChange={(event) =>
                                      setDisputeReason(
                                        event.target.value as MaterialMismatchReasonLabel,
                                      )
                                    }
                                    value={disputeReason}
                                  >
                                    {MATERIAL_MISMATCH_REASONS.map((reasonOption) => (
                                      <option key={reasonOption} value={reasonOption}>
                                        {reasonOption}
                                      </option>
                                    ))}
                                  </select>
                                </div>

                                <div className="seller-field-group">
                                  <Label htmlFor={`dispute-note-${order.id}`}>
                                    Catatan Singkat
                                  </Label>
                                  <textarea
                                    className="seller-textarea"
                                    id={`dispute-note-${order.id}`}
                                    maxLength={600}
                                    minLength={5}
                                    onChange={(event) => setDisputeNote(event.target.value)}
                                    placeholder="Jelaskan kendala secara jelas (misal: cacat tidak disebutkan atau barang berbeda)."
                                    required
                                    rows={3}
                                    value={disputeNote}
                                  />
                                </div>

                                <PhotoUploader
                                  disabled={submittingComplaint}
                                  ids={disputePhotoIds}
                                  onBusy={setDisputePhotoBusy}
                                  onChange={setDisputePhotoIds}
                                  purpose="complaint"
                                />

                                <div className="seller-form-actions">
                                  <Button
                                    disabled={submittingComplaint || disputePhotoBusy}
                                    type="submit"
                                  >
                                    {submittingComplaint
                                      ? "Mengirim komplain…"
                                      : "Kirim Komplain & Bekukan Escrow"}
                                  </Button>
                                  <Button
                                    disabled={submittingComplaint}
                                    onClick={() => setComplainingOrderId(null)}
                                    type="button"
                                    variant="outline"
                                  >
                                    Batal
                                  </Button>
                                </div>
                              </form>
                            ) : null}
                          </div>
                        ) : (
                          <p className="seller-helper-text">
                            Menunggu pembeli <strong>{order.counterpartyName}</strong>{" "}
                            mengonfirmasi <strong>Barang Diterima & Puas</strong> setelah
                            serah-terima untuk mencairkan dana Escrow.
                          </p>
                        )}
                      </div>
                    </div>
                  ) : null}

                  {/* Disputed status banner (Seller gets Approve Refund / Escalate; Buyer sees frozen status) */}
                  {order.status === "disputed" ? (
                    <div className="order-dispute-banner" role="alert">
                      <div className="order-dispute-header">
                        <AlertTriangle aria-hidden="true" className="size-5" />
                        <div>
                          <strong>
                            Komplain Diajukan · Dana Escrow Dibekukan (
                            {order.disputeReason ?? "Komplain"})
                          </strong>
                          <p>
                            {order.role === "seller"
                              ? `Pembeli ${order.counterpartyName} mengajukan komplain. Tinjau catatan & bukti lalu pilih Setujui Refund atau Eskalasi ke Admin.`
                              : "Komplain Anda telah diterima. Dana Escrow dibekukan menunggu respon Seller."}
                          </p>
                        </div>
                      </div>

                      {order.disputeNote ? (
                        <p className="order-dispute-note">
                          <strong>Catatan Pembeli:</strong> {order.disputeNote}
                        </p>
                      ) : null}

                      {(order.disputePhotoUrls?.length ?? 0) > 0 ? (
                        <div className="order-buyer-actions-row">
                          {order.disputePhotoUrls!.map((photoSrc, index) => (
                            <div className="order-dispute-photo" key={photoSrc}>
                              <img
                                alt={`Foto bukti komplain Buyer ${index + 1}`}
                                src={photoSrc}
                              />
                            </div>
                          ))}
                        </div>
                      ) : order.disputePhotoUrl ? (
                        <div className="order-dispute-photo">
                          <img alt="Foto bukti komplain Buyer" src={order.disputePhotoUrl} />
                        </div>
                      ) : null}

                      {!order.safetyHold && order.role === "seller" ? (
                        <div className="order-dispute-actions">
                          <Button
                            disabled={resolvingDisputeOrderId === order.id}
                            onClick={() => void handleSellerApproveRefund(order)}
                            type="button"
                          >
                            <RotateCcw aria-hidden="true" className="size-4" />
                            {resolvingDisputeOrderId === order.id
                              ? "Memproses…"
                              : "Setujui Refund"}
                          </Button>
                          <Button
                            disabled={resolvingDisputeOrderId === order.id}
                            onClick={() => void handleSellerEscalateDispute(order)}
                            type="button"
                            variant="outline"
                          >
                            <Scale aria-hidden="true" className="size-4" />
                            Eskalasi ke Admin
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {/* Under review status (Admin Mediation) */}
                  {order.status === "under_review" ? (
                    <div className="order-under-review-banner" role="status">
                      <div className="order-dispute-header">
                        <Scale aria-hidden="true" className="size-5" />
                        <div>
                          <strong>Dana Dibekukan — Menunggu Mediasi Tim Jualokal</strong>
                          <p>
                            Komplain ({order.disputeReason ?? "Kendala transaksi"}) sedang ditinjau
                            oleh tim mediasi Jualokal. Dana Escrow tetap aman dibekukan hingga ada
                            keputusan resmi.
                          </p>
                        </div>
                      </div>
                      {order.disputeNote ? (
                        <p className="order-dispute-note">
                          <strong>Catatan Komplain:</strong> {order.disputeNote}
                        </p>
                      ) : null}
                      {(order.disputePhotoUrls?.length ?? 0) > 0 ? (
                        <div className="order-buyer-actions-row">
                          {order.disputePhotoUrls!.map((photoSrc, index) => (
                            <div className="order-dispute-photo" key={photoSrc}>
                              <img alt={`Foto bukti komplain ${index + 1}`} src={photoSrc} />
                            </div>
                          ))}
                        </div>
                      ) : order.disputePhotoUrl ? (
                        <div className="order-dispute-photo">
                          <img alt="Foto bukti komplain" src={order.disputePhotoUrl} />
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {/* Refunded status */}
                  {order.status === "refunded" ? (
                    <div className="order-refunded-banner" role="status">
                      <RotateCcw aria-hidden="true" className="size-5" />
                      <div>
                        <strong>Refund Selesai · Dana Dikembalikan ke Buyer</strong>
                        <p>
                          Dana Escrow telah dikembalikan ke Buyer dan barang dikembalikan ke status{" "}
                          <strong>aktif</strong> (atau dijeda jika terkait pelanggaran).
                        </p>
                        {order.disputeResolutionReason ? (
                          <p>
                            <strong>Alasan Admin:</strong> {order.disputeResolutionReason}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  ) : null}

                  {/* Completed state */}
                  {order.status === "completed" ? (
                    <div className="order-completed-banner">
                      <CheckCircle2 aria-hidden="true" className="size-5" />
                      <div>
                        <strong>
                          {order.disputeResolutionDecision === "release_seller"
                            ? "Transaksi Selesai · Keputusan Mediasi Admin (Release Seller)"
                            : "Transaksi Selesai · Pembeli Puas"}
                        </strong>
                        <p>
                          Dana Escrow telah dicairkan ke Seller dan progres Seller Tier otomatis
                          diperbarui.
                        </p>
                        {order.disputeResolutionReason ? (
                          <p>
                            <strong>Alasan Admin:</strong> {order.disputeResolutionReason}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  ) : null}

                  {!order.safetyHold && isActiveOrderStatus(order.status) ? (
                    <div className="seller-field-group">
                      <div>
                        <Button
                          onClick={() =>
                            safetyOrderId === order.id
                              ? setSafetyOrderId(null)
                              : openSafetyForm(order.id)
                          }
                          size="sm"
                          type="button"
                          variant="outline"
                        >
                          <ShieldAlert aria-hidden="true" className="size-4" />
                          {safetyOrderId === order.id ? "Tutup Laporan Keamanan" : "Laporkan Bahaya / Safety Report"}
                        </Button>
                      </div>

                      {safetyOrderId === order.id ? (
                        <form
                          className="order-complaint-form"
                          onSubmit={(event) => void handleSubmitSafetyReport(event, order)}
                        >
                          <p className="eyebrow">Safety Report Privat</p>
                          <div className="seller-field-group">
                            <Label htmlFor={`safety-category-${order.id}`}>Kategori Keamanan</Label>
                            <select
                              className="seller-select"
                              id={`safety-category-${order.id}`}
                              onChange={(event) =>
                                setSafetyCategory(event.target.value as SafetyCategory)
                              }
                              value={safetyCategory}
                            >
                              <option value="immediate-physical-danger">
                                Bahaya fisik mendesak (immediate-physical-danger)
                              </option>
                              <option value="threat-or-harassment">
                                Ancaman atau pelecehan (threat-or-harassment)
                              </option>
                            </select>
                          </div>
                          <div className="seller-field-group">
                            <Label htmlFor={`safety-desc-${order.id}`}>Deskripsi Kejadian</Label>
                            <textarea
                              className="seller-textarea"
                              id={`safety-desc-${order.id}`}
                              maxLength={1000}
                              minLength={5}
                              onChange={(event) => setSafetyDescription(event.target.value)}
                              placeholder="Jelaskan kondisi tidak aman. Identitas pelapor dan isi laporan tetap privat."
                              required
                              rows={3}
                              value={safetyDescription}
                            />
                          </div>
                          <div className="seller-field-group">
                            <Label htmlFor={`safety-evidence-${order.id}`}>
                              Label Bukti (opsional)
                            </Label>
                            <Input
                              id={`safety-evidence-${order.id}`}
                              maxLength={200}
                              onChange={(event) => setSafetyEvidence(event.target.value)}
                              placeholder="Misal: Screenshot ancaman di lokasi COD"
                              value={safetyEvidence}
                            />
                          </div>
                          <p className="seller-helper-text">
                            Melaporkan langsung memblokir kontak kedua akun. Untuk bahaya fisik
                            mendesak, dana Escrow otomatis ditempatkan ke Safety Hold.
                          </p>
                          <div className="seller-form-actions">
                            <Button disabled={submittingSafety} type="submit">
                              {submittingSafety ? "Mengirim laporan…" : "Kirim Safety Report"}
                            </Button>
                            <Button
                              disabled={submittingSafety}
                              onClick={() => setSafetyOrderId(null)}
                              type="button"
                              variant="outline"
                            >
                              Batal
                            </Button>
                          </div>
                        </form>
                      ) : null}
                    </div>
                  ) : null}

                  <ChatPanel target={{ kind: "order", id: order.id }} label="Order chat" />
                </li>
              ))}
            </ul>
          )}
        </main>
      )}
    </div>
  );
}
