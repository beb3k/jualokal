import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ImageIcon,
  MapPin,
  RefreshCw,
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
  type MarketplaceOrderItem,
  type OrderStatus,
} from "@/buyer-domain";
import { HandoverLocationMap } from "@/components/handover-location-map";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatRupiah } from "@/format";
import type { MapPoint } from "@/map-points";
import { getSellerTierLabel, type SellerProfileState, type SellerTier } from "@/seller-domain";
import { getMyOrders } from "@/utils/buyer";
import {
  acceptOrderAndSetHandover,
  confirmOrderReceivedAndSatisfied,
} from "@/utils/orders";

const NOMINATIM_TIMEOUT_MS = 6_000;

const ORDER_STEPS = [
  { step: 1, label: "Menunggu Seller" },
  { step: 2, label: "Titik COD Dijadwalkan" },
  { step: 3, label: "Serah-Terima" },
  { step: 4, label: "Selesai" },
] as const;

function getOrderStepNumber(status: OrderStatus): number {
  if (status === "awaiting_seller") return 1;
  if (status === "handover_scheduled") return 3;
  if (status === "completed") return 4;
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
  return (
    <ol aria-label="Tahap status pesanan" className="order-stepper">
      {ORDER_STEPS.map((item) => {
        const isDone =
          status === "completed" ||
          item.step < activeStep ||
          (status === "handover_scheduled" && item.step <= 2);
        const isCurrent = status !== "completed" && item.step === activeStep;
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
            <span className="order-step-label">{item.label}</span>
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
  onSellerTierProgressUpdate?: (nextTier: SellerTier, satisfiedCount: number) => void;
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
  onSellerTierProgressUpdate,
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
  const [codTime, setCodTime] = useState<string>("16:00");
  const [geocoding, setGeocoding] = useState(false);
  const [geocodeFallbackNotice, setGeocodeFallbackNotice] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [submittingAccept, setSubmittingAccept] = useState(false);
  const [acceptError, setAcceptError] = useState<string | null>(null);

  // Buyer completion state
  const [confirmingOrderId, setConfirmingOrderId] = useState<string | null>(null);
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
    (order) => order.role === "seller" && order.status === "awaiting_seller",
  ).length;

  const codDistanceKm =
    codPoint && seller.homeAnchor ? haversineDistanceKm(seller.homeAnchor, codPoint) : null;
  const codOutOfBounds =
    codDistanceKm !== null && codDistanceKm > COD_HANDOVER_MAX_RADIUS_KM;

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
      if (order.sellerId === order.buyerId) {
        onSellerTierProgressUpdate?.(result.sellerNextTier, result.sellerSatisfiedCount);
      }
      setOrderNotice({
        kind: "success",
        text: `Transaksi selesai! Dana Escrow dicairkan ke Seller ${result.order.counterpartyName} (Tier Seller saat ini: ${getSellerTierLabel(result.sellerNextTier)}, ${result.sellerSatisfiedCount} transaksi puas).`,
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
        <main aria-label="Pilih Titik COD 4 km" className="seller-workspace-main">
          <section aria-label="Peta Penentuan Titik COD 4 km" className="seller-map-section">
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
                <p className="eyebrow">Accept Pesanan · Peta COD 4 km</p>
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
              <p className="eyebrow">Transaksi & Serah-Terima COD</p>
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
                disabled={refreshing}
                onClick={() => void handleRefreshOrders()}
                type="button"
              >
                <RefreshCw aria-hidden="true" className="seller-inline-icon" />
                {refreshing ? "Memuat…" : "Refresh"}
              </button>
            </div>
          </div>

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
                            {order.role === "seller" ? "Pesanan Masuk (Seller)" : "Pembelian (Buyer)"}
                          </Badge>
                          <span className="seller-condition-pill">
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
                        </p>
                        <p className="buyer-escrow-pill">
                          <ShieldCheck aria-hidden="true" className="seller-inline-icon" />{" "}
                          {formatEscrowStatusLabel(order.escrowStatus)}
                        </p>
                      </div>
                    </div>
                  </div>

                  <OrderStepper status={order.status} />

                  {/* Seller POV: Accept & Pilih Titik COD */}
                  {order.role === "seller" && order.status === "awaiting_seller" ? (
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
                  {order.role === "buyer" && order.status === "awaiting_seller" ? (
                    <div className="order-info-box">
                      <p className="seller-helper-text">
                        Menunggu Seller <strong>{order.counterpartyName}</strong> menerima pesanan
                        dan menentukan titik pertemuan COD (maks 4 km, sebelum pukul 18:00 WIB).
                      </p>
                    </div>
                  ) : null}

                  {/* Scheduled COD view (both Buyer and Seller see COD details; Buyer gets Map + Copy + Confirm Received) */}
                  {order.status === "handover_scheduled" && order.handoverPoint ? (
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
                            <strong>{order.handoverTime} WIB</strong>
                          </p>
                        ) : null}

                        {order.role === "buyer" ? (
                          <div className="order-buyer-confirm-box">
                            <p className="seller-helper-text">
                              Pastikan Anda sudah memeriksa barang secara langsung saat ketemuan.
                              Konfirmasi ini akan mencairkan dana Escrow ke Seller dan meningkatkan
                              progres tier Seller.
                            </p>
                            <Button
                              disabled={confirmingOrderId === order.id}
                              onClick={() => void handleBuyerConfirmSatisfied(order)}
                              size="lg"
                              type="button"
                            >
                              <CheckCircle2 aria-hidden="true" className="size-4" />
                              {confirmingOrderId === order.id
                                ? "Menyelesaikan transaksi…"
                                : "Barang Diterima & Puas"}
                            </Button>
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

                  {/* Completed state */}
                  {order.status === "completed" ? (
                    <div className="order-completed-banner">
                      <CheckCircle2 aria-hidden="true" className="size-5" />
                      <div>
                        <strong>Transaksi Selesai · Pembeli Puas</strong>
                        <p>
                          Dana Escrow telah dicairkan ke Seller dan progres Seller Tier otomatis
                          diperbarui.
                        </p>
                      </div>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </main>
      )}
    </div>
  );
}
