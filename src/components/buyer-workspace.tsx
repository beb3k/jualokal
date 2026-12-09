import { MessagesLink } from "./messages-link";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ImageIcon,
  List,
  Map as MapIcon,
  MapPin,
  Package,
  RefreshCw,
  ShieldCheck,
  Store,
  X,
} from "@/components/ui/animated-icons";

import {
  BUYER_DISCOVERY_RADIUS_KM,
  formatEscrowStatusLabel,
  formatOrderStatusLabel,
  formatPaymentMethodLabel,
  groupListingsBySeller,
  isActiveOrderStatus,
  PAYMENT_METHODS,
  type MarketplaceOrderItem,
  type NearbyListingItem,
  type PaymentMethod,
} from "@/buyer-domain";
import { ChatPanel } from "@/components/chat-panel";
import { BuyerDiscoveryMap } from "@/components/buyer-discovery-map";
import { BuyerListDiscovery, type ListDrawerMode } from "@/components/buyer-list-discovery";
import { BuyerListingDetailCard } from "@/components/buyer-listing-detail-card";
import { JualokalLogo } from "@/components/jualokal-logo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DISCOVERY_CATEGORIES, type DiscoveryCategory } from "@/discovery";
import { formatRupiah } from "@/format";
import {
  formatSnapPaymentStatusLabel,
  type SnapPaymentSessionView,
} from "@/payment-domain";
import { thumbnailCropObjectPosition } from "@/photo-domain";
import type { useBrowsingLocation } from "@/use-browsing-location";
import { useFirebaseEmulators } from "@/utils/firebase-config";
import { formatMemberTierLabel } from "@/trust";
import { startListingHold, cancelListingHold, getNearbyActiveListings } from "@/utils/buyer";
import {
  createSnapPaymentSession,
  recordSnapBrowserReturn,
  verifySnapPayment,
} from "@/utils/payments";


type PanelView = "browse" | "seller" | "detail" | "checkout" | "confirmation";

const NARROW_OVERLAY_MEDIA_QUERY = "(max-width: 768px)";
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

type BuyerWorkspaceProps = {
  embeddedInShell?: boolean;
  publicIdentity: string;
  sellerActivated: boolean;
  browsingLocation: ReturnType<typeof useBrowsingLocation>;
  needsOnboarding: boolean;
  orders: MarketplaceOrderItem[];
  onOrdersChange: (nextOrders: MarketplaceOrderItem[]) => void;
  onOpenOrders: () => void;
  onOpenSellerMode?: () => void;
  onOpenProfile: () => void;
  onSignOut: () => Promise<void>;
  signingOut: boolean;
  signOutError: string | null;
};

export function BuyerWorkspace({
  embeddedInShell = false,
  publicIdentity,
  sellerActivated,
  browsingLocation,
  needsOnboarding,
  orders,
  onOrdersChange,
  onOpenOrders,
  onOpenSellerMode,
  onOpenProfile,
  onSignOut,
  signingOut,
  signOutError,
}: BuyerWorkspaceProps) {
  const searchCenter = browsingLocation.point;
  const localTestEnabled = import.meta.env.DEV && useFirebaseEmulators &&
    typeof window !== "undefined" && ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
  const [viewMode, setViewMode] = useState<"map" | "list">("map");
  const [listDrawerMode, setListDrawerMode] = useState<ListDrawerMode>(null);
  const [category, setCategory] = useState<DiscoveryCategory>("All");
  const [allListings, setAllListings] = useState<NearbyListingItem[]>([]);
  const [loadingListings, setLoadingListings] = useState(true);
  const [listingsError, setListingsError] = useState<string | null>(null);

  const [panelView, setPanelView] = useState<PanelView>("browse");
  const [selectedSellerId, setSelectedSellerId] = useState<string | null>(null);
  const [selectedListingId, setSelectedListingId] = useState<string | null>(null);
  const [summaryPhotoIndex, setSummaryPhotoIndex] = useState(0);
  const [fullListingModalOpen, setFullListingModalOpen] = useState(false);
  const fullListingTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [detailReturnView, setDetailReturnView] = useState<"browse" | "seller">("browse");
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("qris");
  const [holdUntil, setHoldUntil] = useState(0);
  const [snapSession, setSnapSession] = useState<SnapPaymentSessionView | null>(null);
  const [snapNotice, setSnapNotice] = useState<string | null>(null);
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [latestOrder, setLatestOrder] = useState<MarketplaceOrderItem | null>(null);
  const [isNarrowViewport, setIsNarrowViewport] = useState(false);
  const [userOverlayExpanded, setUserOverlayExpanded] = useState<boolean | null>(null);
  const overlayExpanded = userOverlayExpanded ?? !isNarrowViewport;

  useIsomorphicLayoutEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mediaQuery = window.matchMedia(NARROW_OVERLAY_MEDIA_QUERY);
    const syncViewport = () => setIsNarrowViewport(mediaQuery.matches);
    syncViewport();
    mediaQuery.addEventListener("change", syncViewport);
    return () => mediaQuery.removeEventListener("change", syncViewport);
  }, []);

  const activeOrderCount = orders.filter((order) => isActiveOrderStatus(order.status)).length;
  const availableCategories = useMemo<DiscoveryCategory[]>(() => {
    const present = new Set(allListings.map((item) => item.category));
    return [
      "All",
      ...DISCOVERY_CATEGORIES.filter(
        (cat): cat is DiscoveryCategory => cat !== "All" && present.has(cat),
      ),
    ];
  }, [allListings]);
  const categoryCounts = useMemo<Partial<Record<DiscoveryCategory, number>>>(() => {
    const counts: Partial<Record<DiscoveryCategory, number>> = { All: allListings.length };
    for (const item of allListings) {
      counts[item.category] = (counts[item.category] ?? 0) + 1;
    }
    return counts;
  }, [allListings]);
  const listings = useMemo(
    () =>
      category === "All"
        ? allListings
        : allListings.filter((item) => item.category === category),
    [allListings, category],
  );
  const sellerGroups = useMemo(() => groupListingsBySeller(listings), [listings]);
  const selectedSellerGroup =
    sellerGroups.find((group) => group.sellerId === selectedSellerId) ?? null;
  const selectedListing = listings.find((item) => item.id === selectedListingId) ?? null;

  useEffect(() => {
    let current = true;
    setAllListings([]);
    setListingsError(null);
    setLoadingListings(Boolean(searchCenter));
    let request = 0;
    async function refresh() {
      if (!searchCenter) return;
      const sequence = ++request;
      try {
        const items = await getNearbyActiveListings({
          data: { ...searchCenter, category: "All" },
        });
        if (!current || sequence !== request) return;
        setAllListings(items);
        setListingsError(null);
      } catch {
        if (current && sequence === request) setListingsError("Nearby listings could not load. Select Refresh nearby listings to try again.");
      } finally {
        if (current && sequence === request) setLoadingListings(false);
      }
    }
    void refresh();
    window.addEventListener("focus", refresh);
    return () => {
      current = false;
      window.removeEventListener("focus", refresh);
    };
  }, [searchCenter]);

  // Preserve selection if it still belongs to the filtered results; otherwise update cleanly.
  useEffect(() => {
    if (loadingListings || listingsError) return;
    if ((panelView === "detail" && !selectedListing) || (panelView === "seller" && !selectedSellerGroup)) {
      setPanelView("browse");
      setFullListingModalOpen(false);
    }
    if (viewMode === "list") {
      if (listings.length === 0) {
        if (selectedListingId !== null) setSelectedListingId(null);
        if (listDrawerMode === "details" || listDrawerMode === "checkout") {
          setListDrawerMode(null);
        }
      } else if (!selectedListing) {
        setSelectedListingId(listings[0].id);
        if (listDrawerMode === "details" || listDrawerMode === "checkout") {
          setListDrawerMode(null);
        }
      }
    }
  }, [
    loadingListings,
    listingsError,
    panelView,
    selectedListing,
    selectedSellerGroup,
    viewMode,
    listings,
    selectedListingId,
    listDrawerMode,
  ]);

  useEffect(() => {
    if (!fullListingModalOpen) return;
    if (viewMode !== "map" || !selectedListing) {
      setFullListingModalOpen(false);
      return;
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setFullListingModalOpen(false);
        fullListingTriggerRef.current?.focus();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fullListingModalOpen, viewMode, selectedListing]);

  function closeFullListingModal() {
    setFullListingModalOpen(false);
    window.requestAnimationFrame(() => {
      fullListingTriggerRef.current?.focus();
    });
  }

  function handleSelectSeller(sellerId: string) {
    setSelectedSellerId(sellerId);
    setSelectedListingId(null);
    setFullListingModalOpen(false);
    setCheckoutError(null);
    setPanelView("seller");
    setUserOverlayExpanded(true);
  }

  function handleSelectListing(listing: NearbyListingItem, fromView: "browse" | "seller") {
    setSelectedSellerId(listing.sellerId);
    setSelectedListingId(listing.id);
    setSummaryPhotoIndex(0);
    setFullListingModalOpen(false);
    setDetailReturnView(fromView);
    setCheckoutError(null);
    setPanelView("detail");
    setUserOverlayExpanded(true);
  }

  async function startCheckout(targetListing?: NearbyListingItem) {
    const target = targetListing ?? selectedListing;
    if (!target) return;
    if (target.id !== selectedListingId) {
      setSelectedListingId(target.id);
      setSelectedSellerId(target.sellerId);
    }
    setSubmittingOrder(true);
    setCheckoutError(null);
    setSnapSession(null);
    setSnapNotice(null);
    try {
      const until = await startListingHold({ data: { listingId: target.id, revision: target.revision } });
      setHoldUntil(until);
      if (viewMode === "list") {
        setListDrawerMode("checkout");
      } else {
        setFullListingModalOpen(false);
        setPanelView("checkout");
      }
    } catch (error) {
      setCheckoutError(error instanceof Error ? error.message : "Checkout unavailable.");
    } finally {
      setSubmittingOrder(false);
    }
  }

  const isCheckoutActive =
    (viewMode === "map" && panelView === "checkout") ||
    (viewMode === "list" && listDrawerMode === "checkout");

  useEffect(() => {
    if (!isCheckoutActive || !selectedListingId || !holdUntil) return;
    const data = { listingId: selectedListingId, until: holdUntil };
    const timer = window.setTimeout(() => {
      if (viewMode === "list") {
        setListDrawerMode("details");
      } else {
        setPanelView("detail");
      }
      setSnapSession(null);
      setCheckoutError("Your checkout hold expired.");
    }, Math.max(0, holdUntil - Date.now()));
    return () => {
      window.clearTimeout(timer);
      void cancelListingHold({ data }).catch(() => {});
    };
  }, [isCheckoutActive, viewMode, selectedListingId, holdUntil]);

  async function handleStartSnapSandbox() {
    if (!selectedListing) return;
    setCheckoutError(null);
    setSnapNotice(null);
    setSubmittingOrder(true);
    try {
      const result = await createSnapPaymentSession({
        data: {
          listingId: selectedListing.id,
          paymentMethod,
          holdUntil,
        },
      });
      if (!result.ok) {
        setCheckoutError(result.message);
        return;
      }
      setSnapSession(result.session);
      setPaymentMethod(result.session.paymentMethod);
      setSnapNotice(
        "Sesi Midtrans Snap Sandbox dibuat. Status masih pending hingga verifikasi server-side.",
      );
    } catch {
      setCheckoutError("Gagal membuat sesi Midtrans Snap Sandbox. Coba lagi.");
    } finally {
      setSubmittingOrder(false);
    }
  }

  async function handleSimulateBrowserReturn() {
    if (!snapSession) return;
    setCheckoutError(null);
    setSubmittingOrder(true);
    try {
      const result = await recordSnapBrowserReturn({
        data: {
          paymentId: snapSession.paymentId,
          reportedStatus: "settlement",
        },
      });
      if (!result.ok) {
        setCheckoutError(result.message);
        return;
      }
      setSnapSession(result.session);
      setSnapNotice(result.message);
    } catch {
      setCheckoutError("Gagal mensimulasikan browser return.");
    } finally {
      setSubmittingOrder(false);
    }
  }

  async function handleVerifySnapServerSide(
    simulatedOutcome: "settlement" | "expire",
    simulatedTiming: "on_time" | "late",
  ) {
    if (!selectedListing || !snapSession) return;
    setCheckoutError(null);
    setSnapNotice(null);
    setSubmittingOrder(true);
    try {
      const result = await verifySnapPayment({
        data: {
          paymentId: snapSession.paymentId,
          simulatedOutcome,
          simulatedTiming,
        },
      });
      if (!result.ok) {
        if (result.session) setSnapSession(result.session);
        setCheckoutError(result.message);
        return;
      }

      setSnapSession(result.session);
      setLatestOrder(result.order);
      onOrdersChange([result.order, ...orders.filter((o) => o.id !== result.order.id)]);
      setAllListings((current) => current.filter((item) => item.id !== selectedListing.id));
      setSelectedListingId(null);
      if (viewMode === "list") {
        setListDrawerMode("confirmation");
      } else {
        setPanelView("confirmation");
      }
    } catch {
      setCheckoutError("Gagal memverifikasi pembayaran Midtrans Snap. Coba lagi.");
    } finally {
      setSubmittingOrder(false);
    }
  }

  function handleCategoryChange(nextCategory: DiscoveryCategory) {
    setCategory(nextCategory);
    setCheckoutError(null);
    const nextFiltered =
      nextCategory === "All"
        ? allListings
        : allListings.filter((item) => item.category === nextCategory);
    const stillSelected =
      selectedListingId !== null && nextFiltered.some((item) => item.id === selectedListingId);

    if (viewMode === "map") {
      setPanelView("browse");
      setSelectedSellerId(null);
      if (!stillSelected) setSelectedListingId(null);
    } else if (!stillSelected) {
      setSelectedListingId(nextFiltered[0]?.id ?? null);
      if (listDrawerMode === "details" || listDrawerMode === "checkout") {
        setListDrawerMode(null);
      }
    }
  }

  function handleSwitchViewMode(nextMode: "map" | "list") {
    if (nextMode === viewMode) return;
    setCheckoutError(null);
    setSnapSession(null);
    setSnapNotice(null);
    if (nextMode === "list") {
      if (panelView === "checkout" || panelView === "confirmation") {
        setPanelView("browse");
      }
      setListDrawerMode(null);
      if (!selectedListing && listings.length > 0) {
        setSelectedListingId(listings[0].id);
      }
    } else {
      setListDrawerMode(null);
    }
    setViewMode(nextMode);
  }

  function renderCheckoutBody(onCancel: () => void, showHeading: boolean) {
    if (!selectedListing) return null;
    return (
      <>
        {showHeading ? (
          <div>
            <p className="eyebrow">Checkout Escrow</p>
            <h1>Konfirmasi Pembayaran</h1>
          </div>
        ) : null}

        <div className="buyer-checkout-summary">
          <div className="seller-listing-thumb">
            {selectedListing.photoDataUrl ? (
              <img
                alt={`Photo ${selectedListing.title}`}
                src={selectedListing.photoDataUrl}
              />
            ) : (
              <span aria-hidden="true">
                <ImageIcon className="seller-inline-icon" />
              </span>
            )}
          </div>
          <div className="seller-listing-body">
            <h3>{selectedListing.title}</h3>
            <p className="seller-helper-text">
              {selectedListing.condition} · Penjual {selectedListing.sellerPublicIdentity}
            </p>
            <p className="buyer-checkout-total">
              Total: <strong>{formatRupiah(selectedListing.priceIdr)}</strong>
            </p>
          </div>
        </div>

        <fieldset
          className="buyer-payment-methods"
          disabled={Boolean(snapSession && snapSession.status === "pending")}
        >
          <legend>Pilih Metode Pembayaran (Midtrans Snap Sandbox)</legend>
          {PAYMENT_METHODS.map((method) => (
            <label
              className={
                paymentMethod === method.id
                  ? "buyer-payment-option is-selected"
                  : "buyer-payment-option"
              }
              key={method.id}
            >
              <input
                checked={paymentMethod === method.id}
                name="payment-method"
                onChange={() => {
                  setPaymentMethod(method.id);
                  setSnapSession(null);
                  setSnapNotice(null);
                }}
                type="radio"
                value={method.id}
              />
              <span>
                <strong>{method.label}</strong>
                <small>{method.description}</small>
              </span>
            </label>
          ))}
        </fieldset>

        <div className="seller-privacy-banner">
          <ShieldCheck aria-hidden="true" className="seller-inline-icon" />
          <p>
            Dana ditahan aman oleh sistem Escrow Jualokal setelah verifikasi server-side Midtrans
            Snap Sandbox. Redirect browser saja tidak dapat menandai paid.
          </p>
        </div>

        {snapSession ? (
          <section aria-label="Midtrans Snap Sandbox" className="order-handover-details">
            <div className="seller-field-header">
              <p className="eyebrow">{snapSession.methodInstruction.title}</p>
              <Badge>{formatSnapPaymentStatusLabel(snapSession.status)}</Badge>
            </div>
            <p className="seller-helper-text">
              Order ID: <strong>{snapSession.midtransOrderId}</strong> · Total:{" "}
              <strong>{formatRupiah(snapSession.amountIdr)}</strong>
            </p>
            <p className="seller-helper-text">
              Kanal: <strong>{snapSession.methodInstruction.channel}</strong> · Kode/VA:{" "}
              <code>{snapSession.methodInstruction.referenceCode}</code>
            </p>
            <p className="seller-helper-text">
              Snap Token: <code>{snapSession.snapToken}</code> · Paid server-side:{" "}
              <strong>{snapSession.paidVerifiedServerSide ? "Ya" : "Belum"}</strong>
            </p>
            <p className="seller-helper-text">{snapSession.methodInstruction.hint}</p>

            {snapNotice ? (
              <p className="seller-warning-text" role="status">
                {snapNotice}
              </p>
            ) : null}

            {snapSession.status === "pending" ? (
              <div className="buyer-checkout-actions">
                <Button
                  className="w-full"
                  disabled={submittingOrder}
                  onClick={() => void handleVerifySnapServerSide("settlement", "on_time")}
                  size="lg"
                  type="button"
                >
                  {submittingOrder
                    ? "Memverifikasi server-side…"
                    : "Verifikasi Pembayaran On-Time (Server)"}
                </Button>
                <Button
                  className="w-full"
                  disabled={submittingOrder}
                  onClick={() => void handleSimulateBrowserReturn()}
                  type="button"
                  variant="outline"
                >
                  Simulasi Browser Return (Tidak Menandai Paid)
                </Button>
                <details className="seller-field-group">
                  <summary className="seller-helper-text">
                    Simulasi Edge Case Midtrans Sandbox (Late / Expiry)
                  </summary>
                  <div className="buyer-checkout-actions" style={{ marginTop: 8 }}>
                    <Button
                      className="w-full"
                      disabled={submittingOrder}
                      onClick={() => void handleVerifySnapServerSide("settlement", "late")}
                      type="button"
                      variant="outline"
                    >
                      Simulasi Late Settlement (Setelah Expiry)
                    </Button>
                    <Button
                      className="w-full"
                      disabled={submittingOrder}
                      onClick={() => void handleVerifySnapServerSide("expire", "on_time")}
                      type="button"
                      variant="outline"
                    >
                      Simulasi Pembayaran Expired
                    </Button>
                  </div>
                </details>
              </div>
            ) : null}

            {snapSession.settlementHistory.length > 0 ? (
              <details open>
                <summary className="seller-helper-text">
                  Settlement History ({snapSession.settlementHistory.length})
                </summary>
                <ul className="seller-helper-text" style={{ marginTop: 6, paddingLeft: 18 }}>
                  {snapSession.settlementHistory.map((evt) => (
                    <li key={evt.eventId}>
                      <strong>[{evt.status}]</strong> ({evt.source}) — {evt.note}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </section>
        ) : null}

        {checkoutError ? (
          <p className="seller-feedback-error" role="alert">
            {checkoutError}
          </p>
        ) : null}

        <div className="buyer-checkout-actions">
          {!snapSession || snapSession.status !== "pending" ? (
            <Button
              className="w-full"
              disabled={submittingOrder}
              onClick={() => void handleStartSnapSandbox()}
              size="lg"
              type="button"
            >
              {submittingOrder ? "Membuat sesi Snap…" : "Bayar via Midtrans Snap Sandbox"}
            </Button>
          ) : null}
          <Button
            className="w-full"
            disabled={submittingOrder}
            onClick={onCancel}
            type="button"
            variant="outline"
          >
            Cancel checkout
          </Button>
        </div>
      </>
    );
  }

  function renderConfirmationBody(onBackToBrowse: () => void, backLabel: string, showHeading: boolean) {
    if (!latestOrder) return null;
    return (
      <>
        <div className="buyer-confirm-icon">
          <CheckCircle2 aria-hidden="true" className="size-8" />
        </div>
        <div>
          {showHeading ? (
            <>
              <p className="eyebrow">Pembayaran Escrow Tercatat</p>
              <h1>Menunggu Konfirmasi Seller</h1>
            </>
          ) : null}
          <p className="seller-helper-text" style={{ marginTop: 6 }}>
            Pesanan Anda sudah masuk ke Seller{" "}
            <strong>{latestOrder.counterpartyName}</strong> dan barang telah dikunci agar tidak
            dibeli orang lain.
          </p>
        </div>

        <div className="buyer-order-detail-box">
          <div>
            <span>Barang</span>
            <strong>{latestOrder.listingSnapshot.title}</strong>
          </div>
          <div>
            <span>Total Dibayar</span>
            <strong>{formatRupiah(latestOrder.listingSnapshot.priceIdr)}</strong>
          </div>
          <div>
            <span>Metode Bayar</span>
            <strong>{formatPaymentMethodLabel(latestOrder.paymentMethod)}</strong>
          </div>
          {latestOrder.midtransOrderId ? (
            <div>
              <span>Midtrans Order ID</span>
              <strong>{latestOrder.midtransOrderId}</strong>
            </div>
          ) : null}
          <div>
            <span>Status Escrow</span>
            <strong>{formatEscrowStatusLabel(latestOrder.escrowStatus)}</strong>
          </div>
          <div>
            <span>Status Pesanan</span>
            <strong>{formatOrderStatusLabel(latestOrder.status)}</strong>
          </div>
        </div>

        <div className="buyer-checkout-actions">
          <Button className="w-full" onClick={onOpenOrders} size="lg" type="button">
            Lihat Daftar Orders
          </Button>
          <Button
            className="w-full"
            onClick={onBackToBrowse}
            type="button"
            variant="outline"
          >
            {backLabel}
          </Button>
        </div>
      </>
    );
  }

  return (
    <div className="seller-workspace-shell buyer-workspace-shell">
      <header className={embeddedInShell ? "seller-ws-header seller-ws-header--embedded" : "seller-ws-header"}>
        <div className="seller-ws-header-start">
          {embeddedInShell ? (
            <span className="seller-ws-badge">Nearby Discovery</span>
          ) : (
            <div className="brand">
              <JualokalLogo />
            </div>
          )}

          <div
            aria-label="Discovery view"
            className="buyer-view-toggle"
            data-mode={viewMode}
            role="group"
          >
            <span aria-hidden="true" className="buyer-view-toggle-thumb" />
            <button
              aria-pressed={viewMode === "map"}
              className={
                viewMode === "map" ? "buyer-view-toggle-btn is-active" : "buyer-view-toggle-btn"
              }
              onClick={() => handleSwitchViewMode("map")}
              type="button"
            >
              <MapIcon aria-hidden="true" className="size-3.5" />
              <span>Map</span>
            </button>
            <button
              aria-pressed={viewMode === "list"}
              className={
                viewMode === "list" ? "buyer-view-toggle-btn is-active" : "buyer-view-toggle-btn"
              }
              onClick={() => handleSwitchViewMode("list")}
              type="button"
            >
              <List aria-hidden="true" className="size-3.5" />
              <span>List</span>
            </button>
          </div>

          {viewMode === "map" ? (
            <label className="buyer-category-filter">
              <span className="visually-hidden">Filter listings by category</span>
              <select
                aria-label="Category filter"
                className="buyer-category-select"
                onChange={(event) =>
                  handleCategoryChange(event.target.value as DiscoveryCategory)
                }
                value={category}
              >
                {DISCOVERY_CATEGORIES.map((itemCategory) => (
                  <option key={itemCategory} value={itemCategory}>
                    {itemCategory === "All" ? "All categories" : itemCategory}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>

        <div className="seller-ws-header-end">
          {embeddedInShell ? null : (
            <>
              <MessagesLink />
              <button
                className="button button-compact button-outline buyer-header-orders"
                onClick={onOpenOrders}
                type="button"
              >
                <Package aria-hidden="true" className="size-4" />
                <span>Orders</span>
                {activeOrderCount > 0 ? (
                  <span className="buyer-order-badge">{activeOrderCount}</span>
                ) : null}
              </button>
            </>
          )}

          {onOpenSellerMode ? (
            <button
              className="button button-compact button-outline"
              onClick={onOpenSellerMode}
              type="button"
            >
              <Store aria-hidden="true" className="size-4" />
              {sellerActivated ? "My Listings" : "Publish a listing"}
            </button>
          ) : null}

          {embeddedInShell ? null : (
            <>
              <button
                className="button button-compact button-outline"
                onClick={onOpenProfile}
                type="button"
              >
                Member profile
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
            </>
          )}
        </div>

        {!embeddedInShell && signOutError ? (
          <p className="seller-ws-header-alert" role="alert">
            {signOutError}
          </p>
        ) : null}
      </header>

      <main
        aria-label="Buyer Discovery Workspace"
        className={
          viewMode === "list"
            ? "seller-workspace-main buyer-discovery-main buyer-discovery-main--list"
            : "seller-workspace-main buyer-discovery-main"
        }
      >
        {viewMode === "list" ? (
          <BuyerListDiscovery
            allListingsCount={allListings.length}
            availableCategories={availableCategories}
            category={category}
            categoryCounts={categoryCounts}
            checkoutError={checkoutError}
            drawerMode={listDrawerMode}
            listings={listings}
            listingsError={listingsError}
            loadingListings={loadingListings}
            localTestEnabled={localTestEnabled}
            locating={browsingLocation.locating}
            locationError={browsingLocation.error}
            locationSource={browsingLocation.source}
            needsOnboarding={needsOnboarding}
            onBlockedSeller={(sellerId) => {
              setAllListings((items) => items.filter((item) => item.sellerId !== sellerId));
              setSelectedListingId(null);
              setSelectedSellerId(null);
              setListDrawerMode(null);
            }}
            onCloseDrawer={() => {
              setSnapSession(null);
              setSnapNotice(null);
              setCheckoutError(null);
              setListDrawerMode(null);
            }}
            onOpenDetails={(listing) => {
              setSelectedListingId(listing.id);
              setSelectedSellerId(listing.sellerId);
              setCheckoutError(null);
              setListDrawerMode("details");
            }}
            onOpenProfile={onOpenProfile}
            onRefreshLocation={browsingLocation.refresh}
            onSelectCategory={handleCategoryChange}
            onSelectListing={(listingId) => {
              const target = listings.find((item) => item.id === listingId);
              setSelectedListingId(listingId);
              if (target) setSelectedSellerId(target.sellerId);
              setCheckoutError(null);
            }}
            onStartBuy={(listing) => void startCheckout(listing)}
            onUseTestPoint={browsingLocation.useTestPoint}
            renderCheckoutDrawer={() =>
              renderCheckoutBody(() => {
                setSnapSession(null);
                setSnapNotice(null);
                setListDrawerMode(null);
              }, false)
            }
            renderConfirmationDrawer={() =>
              renderConfirmationBody(
                () => setListDrawerMode(null),
                "Kembali ke daftar barang",
                false,
              )
            }
            searchCenter={searchCenter}
            selectedListingId={selectedListingId}
            submittingOrder={submittingOrder}
          />
        ) : (
        <BuyerDiscoveryMap
          locating={browsingLocation.locating}
          onRequestLocation={browsingLocation.refresh}
          onSelectSeller={handleSelectSeller}
          overlayFullHeight={overlayExpanded && panelView === "detail" && Boolean(selectedListing)}
          overlay={
            !overlayExpanded ? (
              <button
                aria-expanded={false}
                className="buyer-overlay-chip"
                onClick={() => setUserOverlayExpanded(true)}
                type="button"
              >
                <List aria-hidden="true" className="size-4" />
                <span>Nearby listings</span>
                {searchCenter && !loadingListings && !listingsError ? (
                  <span className="buyer-overlay-chip-count">{listings.length}</span>
                ) : null}
                {browsingLocation.error || listingsError ? (
                  <span aria-hidden="true" className="buyer-overlay-chip-dot" />
                ) : null}
                <ChevronDown aria-hidden="true" className="size-4 buyer-overlay-chip-chevron" />
              </button>
            ) : (
              <>
                {panelView === "browse" ? (
                  <section
                    aria-label="Nearby listings within 10 km"
                    className="seller-panel-card buyer-overlay-card"
                  >
                    <div className="buyer-overlay-head">
                      <div className="buyer-overlay-head-top">
                        <div>
                          <p className="eyebrow">
                            Discovery radius {BUYER_DISCOVERY_RADIUS_KM} km
                          </p>
                          <h1>
                            {browsingLocation.locating
                              ? "Getting your location…"
                              : !searchCenter
                                ? "Location required"
                                : loadingListings
                                  ? "Finding nearby listings…"
                                  : "Nearby listings"}
                          </h1>
                        </div>
                        <button
                          aria-expanded={true}
                          aria-label="Collapse nearby listings"
                          className="buyer-overlay-collapse-btn"
                          onClick={() => setUserOverlayExpanded(false)}
                          title="Collapse panel"
                          type="button"
                        >
                          <ChevronUp aria-hidden="true" className="size-4" />
                        </button>
                      </div>

                      <div className="buyer-overlay-toolbar">
                        {searchCenter ? (
                          <p className="seller-helper-text buyer-overlay-loc-status">
                            <MapPin aria-hidden="true" className="seller-inline-icon" />{" "}
                            {browsingLocation.source === "test"
                              ? "Test location"
                              : "Device location"}
                          </p>
                        ) : (
                          <span className="seller-helper-text buyer-overlay-loc-status">
                            {browsingLocation.locating
                              ? "Checking location…"
                              : "Location not shared"}
                          </span>
                        )}
                        <button
                          className="seller-copy-btn buyer-overlay-refresh-btn"
                          disabled={browsingLocation.locating}
                          onClick={browsingLocation.refresh}
                          type="button"
                        >
                          <RefreshCw aria-hidden="true" className="seller-inline-icon" />
                          Refresh nearby listings
                        </button>
                      </div>
                    </div>

                    <div className="buyer-overlay-scroll">
                      {localTestEnabled &&
                        (browsingLocation.locating || searchCenter || browsingLocation.error) && (
                          <details className="buyer-overlay-test-location">
                            <summary>Local test location</summary>
                            <form
                              className="seller-field-group"
                              onSubmit={(event) => {
                                event.preventDefault();
                                const data = new FormData(event.currentTarget);
                                browsingLocation.useTestPoint({
                                  lat: Number(data.get("lat")),
                                  lng: Number(data.get("lng")),
                                });
                              }}
                            >
                              <label>
                                Test latitude{" "}
                                <input
                                  name="lat"
                                  type="number"
                                  step="any"
                                  min="-90"
                                  max="90"
                                  required
                                />
                              </label>
                              <label>
                                Test longitude{" "}
                                <input
                                  name="lng"
                                  type="number"
                                  step="any"
                                  min="-180"
                                  max="180"
                                  required
                                />
                              </label>
                              <Button type="submit" variant="outline">
                                Use test location
                              </Button>
                            </form>
                          </details>
                        )}
                      {browsingLocation.error && (
                        <p className="seller-feedback-error" role="alert">
                          {browsingLocation.error}
                        </p>
                      )}
                      {listingsError ? (
                        <p className="seller-feedback-error" role="alert">
                          {listingsError}
                        </p>
                      ) : null}

                      {!searchCenter ? (
                        !browsingLocation.locating && !browsingLocation.error ? (
                          <p className="buyer-overlay-empty-inline">
                            Share your location to view nearby listings.
                          </p>
                        ) : null
                      ) : listingsError ? null : loadingListings ? (
                        <p className="buyer-overlay-empty-inline">
                          Checking listings within {BUYER_DISCOVERY_RADIUS_KM} km…
                        </p>
                      ) : listings.length === 0 ? (
                        <div className="buyer-overlay-empty-inline">
                          <p>
                            {category === "All"
                              ? "No nearby listings yet"
                              : `No nearby listings in ${category}.`}
                          </p>
                          {category !== "All" ? (
                            <Button
                              onClick={() => setCategory("All")}
                              size="sm"
                              type="button"
                              variant="outline"
                            >
                              Show all categories
                            </Button>
                          ) : null}
                        </div>
                      ) : (
                        <ul className="seller-listings-grid buyer-overlay-listings">
                          {listings.map((item) => (
                            <li key={item.id}>
                              <button
                                className="seller-listing-card buyer-listing-card-btn"
                                onClick={() => handleSelectListing(item, "browse")}
                                type="button"
                              >
                                <div className="seller-listing-thumb">
                                  {item.photoDataUrl ? (
                                    <img
                                      alt={`Photo ${item.title}`}
                                      src={item.photoDataUrl}
                                      style={
                                        thumbnailCropObjectPosition(item.photoThumbnailCrops?.[0])
                                          ? {
                                              objectPosition: thumbnailCropObjectPosition(
                                                item.photoThumbnailCrops?.[0],
                                              ),
                                            }
                                          : undefined
                                      }
                                    />
                                  ) : (
                                    <span aria-hidden="true">
                                      <ImageIcon className="seller-inline-icon" /> No photo
                                    </span>
                                  )}
                                </div>
                                <div className="seller-listing-body">
                                  <div className="seller-listing-topline">
                                    <Badge>{item.category}</Badge>
                                    <span className="seller-condition-pill">{item.condition}</span>
                                  </div>
                                  <h3>{item.title}</h3>
                                  <p className="seller-listing-price">
                                    {formatRupiah(item.priceIdr)}
                                  </p>
                                  <div className="buyer-listing-meta">
                                    <span>{item.distanceBand}</span>
                                    <span aria-hidden="true">·</span>
                                    <span>{item.sellerPublicIdentity}</span>
                                    <span className="buyer-tier-pill">
                                      {formatMemberTierLabel(item.sellerMemberTier)}
                                    </span>
                                  </div>
                                </div>
                                <span aria-hidden="true" className="buyer-overlay-row-cue">
                                  <ArrowRight className="size-3.5" />
                                </span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </section>
                ) : null}

                {panelView === "seller" && selectedSellerGroup ? (
                  <section
                    aria-label="Seller listings"
                    className="seller-panel-card buyer-overlay-card"
                  >
                    <div className="buyer-overlay-subhead">
                      <button
                        className="buyer-back-btn"
                        onClick={() => {
                          setPanelView("browse");
                          setSelectedSellerId(null);
                        }}
                        type="button"
                      >
                        <ArrowLeft aria-hidden="true" className="size-4" />
                        All nearby listings
                      </button>
                      <button
                        aria-expanded={true}
                        aria-label="Collapse nearby listings"
                        className="buyer-overlay-collapse-btn"
                        onClick={() => setUserOverlayExpanded(false)}
                        title="Collapse panel"
                        type="button"
                      >
                        <ChevronUp aria-hidden="true" className="size-4" />
                      </button>
                    </div>

                    <div className="buyer-overlay-scroll">
                      <div className="buyer-detail-seller-box">
                        <div>
                          <p className="eyebrow">Seller profile</p>
                          <h1 className="buyer-overlay-seller-title">
                            {selectedSellerGroup.sellerPublicIdentity}
                          </h1>
                          <p className="seller-helper-text" style={{ marginTop: 4 }}>
                            {selectedSellerGroup.listings.length} active listings in this area
                          </p>
                        </div>
                        <div className="buyer-detail-badges">
                          <span className="buyer-tier-pill">
                            {formatMemberTierLabel(selectedSellerGroup.sellerMemberTier)}
                          </span>
                          <span className="buyer-distance-pill">
                            <MapPin aria-hidden="true" className="seller-inline-icon" />{" "}
                            {selectedSellerGroup.distanceBand}
                          </span>
                        </div>
                      </div>

                      <ul className="seller-listings-grid buyer-overlay-listings">
                        {selectedSellerGroup.listings.map((item) => (
                          <li key={item.id}>
                            <button
                              className="seller-listing-card buyer-listing-card-btn"
                              onClick={() => handleSelectListing(item, "seller")}
                              type="button"
                            >
                              <div className="seller-listing-thumb">
                                {item.photoDataUrl ? (
                                  <img
                                    alt={`Photo ${item.title}`}
                                    src={item.photoDataUrl}
                                    style={
                                      thumbnailCropObjectPosition(item.photoThumbnailCrops?.[0])
                                        ? {
                                            objectPosition: thumbnailCropObjectPosition(
                                              item.photoThumbnailCrops?.[0],
                                            ),
                                          }
                                        : undefined
                                    }
                                  />
                                ) : (
                                  <span aria-hidden="true">
                                    <ImageIcon className="seller-inline-icon" /> No photo
                                  </span>
                                )}
                              </div>
                              <div className="seller-listing-body">
                                <div className="seller-listing-topline">
                                  <Badge>{item.category}</Badge>
                                  <span className="seller-condition-pill">{item.condition}</span>
                                </div>
                                <h3>{item.title}</h3>
                                <p className="seller-listing-price">
                                  {formatRupiah(item.priceIdr)}
                                </p>
                                <p className="seller-listing-desc">{item.description}</p>
                              </div>
                              <span aria-hidden="true" className="buyer-overlay-row-cue">
                                <ArrowRight className="size-3.5" />
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </section>
                ) : null}

                {panelView === "detail" && selectedListing ? (() => {
                  const summaryPhotos = selectedListing.photos.length
                    ? selectedListing.photos
                    : selectedListing.photoDataUrl
                      ? [selectedListing.photoDataUrl]
                      : [];
                  const activeSummaryIdx =
                    summaryPhotos.length > 0
                      ? Math.min(summaryPhotoIndex, summaryPhotos.length - 1)
                      : 0;
                  const activeSummaryPhoto = summaryPhotos[activeSummaryIdx] ?? null;

                  return (
                  <section
                    aria-label="Listing details"
                    className="seller-panel-card buyer-overlay-card buyer-overlay-card--detail"
                  >
                    <div className="buyer-overlay-subhead">
                      <button
                        className="buyer-back-btn"
                        onClick={() => {
                          setSelectedListingId(null);
                          if (detailReturnView === "seller" && selectedSellerGroup) {
                            setPanelView("seller");
                          } else {
                            setSelectedSellerId(null);
                            setPanelView("browse");
                          }
                        }}
                        type="button"
                      >
                        <ArrowLeft aria-hidden="true" className="size-4" />
                        {detailReturnView === "seller" && selectedSellerGroup
                          ? `Back to listings from ${selectedSellerGroup.sellerPublicIdentity}`
                          : "Back to nearby listings"}
                      </button>
                      <button
                        aria-expanded={true}
                        aria-label="Collapse nearby listings"
                        className="buyer-overlay-collapse-btn"
                        onClick={() => setUserOverlayExpanded(false)}
                        title="Collapse panel"
                        type="button"
                      >
                        <ChevronUp aria-hidden="true" className="size-4" />
                      </button>
                    </div>

                    <div className="buyer-overlay-scroll buyer-map-detail-body">
                      <div className="buyer-map-detail-media">
                        {activeSummaryPhoto ? (
                          <div className="buyer-detail-photo buyer-map-detail-hero">
                            <img
                              alt={`Photo ${activeSummaryIdx + 1} · ${selectedListing.title}`}
                              src={activeSummaryPhoto}
                            />
                            {summaryPhotos.length > 1 ? (
                              <span className="buyer-map-detail-photo-badge">
                                {activeSummaryIdx + 1} / {summaryPhotos.length}
                              </span>
                            ) : null}
                          </div>
                        ) : (
                          <div className="buyer-detail-photo-empty buyer-map-detail-hero">
                            <ImageIcon aria-hidden="true" className="size-6" />
                            <span>No listing photos</span>
                          </div>
                        )}

                        {summaryPhotos.length > 1 ? (
                          <div
                            aria-label="Listing summary photos"
                            className="buyer-map-detail-thumbs"
                            role="group"
                          >
                            {summaryPhotos.map((src, idx) => (
                              <button
                                aria-label={`Preview photo ${idx + 1} of ${summaryPhotos.length}`}
                                aria-pressed={idx === activeSummaryIdx}
                                className={
                                  idx === activeSummaryIdx
                                    ? "buyer-map-detail-thumb is-active"
                                    : "buyer-map-detail-thumb"
                                }
                                key={`${src}-${idx}`}
                                onClick={() => setSummaryPhotoIndex(idx)}
                                type="button"
                              >
                                <img alt="" src={src} />
                              </button>
                            ))}
                            <span className="buyer-map-detail-photo-count">
                              Photo {activeSummaryIdx + 1} of {summaryPhotos.length}
                            </span>
                          </div>
                        ) : null}
                      </div>

                      <div className="buyer-map-detail-sections">
                        <div className="buyer-detail-header buyer-map-detail-header">
                          <div className="seller-listing-topline">
                            <Badge>{selectedListing.category}</Badge>
                            <span className="seller-condition-pill">
                              {selectedListing.condition}
                            </span>
                            <span className="buyer-distance-pill">
                              <MapPin aria-hidden="true" className="seller-inline-icon" />{" "}
                              {selectedListing.distanceBand}
                            </span>
                          </div>
                          <h1>{selectedListing.title}</h1>
                          <p className="buyer-detail-price">
                            {formatRupiah(selectedListing.priceIdr)}
                          </p>
                        </div>

                        <div className="buyer-detail-seller-box buyer-map-detail-seller-compact">
                          <div className="buyer-map-detail-seller-id">
                            <span className="eyebrow">Seller</span>
                            <button
                              className="buyer-back-btn"
                              onClick={() => handleSelectSeller(selectedListing.sellerId)}
                              type="button"
                            >
                              {selectedListing.sellerPublicIdentity}
                            </button>
                          </div>
                          <span className="buyer-tier-pill">
                            {formatMemberTierLabel(selectedListing.sellerMemberTier)}
                          </span>
                        </div>

                        <div className="buyer-detail-section buyer-map-detail-meta">
                          <section className="buyer-detail-group">
                            <h2 className="buyer-detail-group-title">Description</h2>
                            <div className="buyer-detail-box">
                              <p className="buyer-detail-desc">{selectedListing.description}</p>
                            </div>
                          </section>
                          {selectedListing.disclosure || selectedListing.specifications.trim() ? (
                            <div className="buyer-map-detail-secondary-grid">
                              {selectedListing.disclosure ? (
                                <section className="buyer-detail-group">
                                  <h2 className="buyer-detail-group-title">Condition disclosure</h2>
                                  <div className="buyer-detail-box">
                                    <p className="buyer-detail-desc">{selectedListing.disclosure}</p>
                                  </div>
                                </section>
                              ) : null}
                              {selectedListing.specifications.trim() ? (
                                <section className="buyer-detail-group">
                                  <h2 className="buyer-detail-group-title">
                                    Measurements and specifications
                                  </h2>
                                  <div className="buyer-detail-box">
                                    <p className="buyer-detail-desc">
                                      {selectedListing.specifications.trim()}
                                    </p>
                                  </div>
                                </section>
                              ) : null}
                            </div>
                          ) : null}
                        </div>

                        <div className="seller-privacy-banner buyer-map-detail-privacy">
                          <ShieldCheck aria-hidden="true" className="seller-inline-icon" />
                          <p>
                            The map shows the seller’s approximate area. The seller selects a
                            handover point after payment.
                          </p>
                        </div>

                        <ChatPanel
                          key={selectedListing.id}
                          label="Ask the seller"
                          onBlocked={() => {
                            setAllListings((items) =>
                              items.filter((item) => item.sellerId !== selectedListing.sellerId),
                            );
                            setSelectedListingId(null);
                            setSelectedSellerId(null);
                            setPanelView("browse");
                          }}
                          target={{ kind: "listing", id: selectedListing.id }}
                        />

                        {checkoutError ? (
                          <p className="seller-feedback-error" role="alert">
                            {checkoutError}
                          </p>
                        ) : null}
                      </div>
                    </div>

                    <div className="buyer-map-detail-actions">
                      <Button
                        className="w-full"
                        onClick={() => {
                          setCheckoutError(null);
                          setFullListingModalOpen(true);
                        }}
                        ref={fullListingTriggerRef}
                        size="lg"
                        type="button"
                        variant="outline"
                      >
                        View Full Listing
                      </Button>
                      <Button
                        className="w-full"
                        disabled={submittingOrder}
                        onClick={needsOnboarding ? onOpenProfile : () => void startCheckout()}
                        size="lg"
                        type="button"
                      >
                        {needsOnboarding ? "Complete profile to buy" : "Buy now"}
                      </Button>
                    </div>
                  </section>
                  );
                })() : null}

                {panelView === "checkout" && selectedListing ? (
                  <section
                    aria-label="Checkout Escrow"
                    className="seller-panel-card buyer-overlay-card"
                  >
                    <div className="buyer-overlay-subhead">
                      <button
                        className="buyer-back-btn"
                        disabled={submittingOrder}
                        onClick={() => setPanelView("detail")}
                        type="button"
                      >
                        <ArrowLeft aria-hidden="true" className="size-4" />
                        Kembali ke detail barang
                      </button>
                      <button
                        aria-expanded={true}
                        aria-label="Collapse nearby listings"
                        className="buyer-overlay-collapse-btn"
                        onClick={() => setUserOverlayExpanded(false)}
                        title="Collapse panel"
                        type="button"
                      >
                        <ChevronUp aria-hidden="true" className="size-4" />
                      </button>
                    </div>

                    <div className="buyer-overlay-scroll">
                      {renderCheckoutBody(() => {
                        setSnapSession(null);
                        setSnapNotice(null);
                        setPanelView("detail");
                      }, true)}
                    </div>
                  </section>
                ) : null}

                {panelView === "confirmation" && latestOrder ? (
                  <section
                    aria-label="Konfirmasi Pesanan"
                    className="seller-panel-card buyer-overlay-card"
                  >
                    <div className="buyer-overlay-subhead buyer-overlay-subhead--end">
                      <button
                        aria-expanded={true}
                        aria-label="Collapse nearby listings"
                        className="buyer-overlay-collapse-btn"
                        onClick={() => setUserOverlayExpanded(false)}
                        title="Collapse panel"
                        type="button"
                      >
                        <ChevronUp aria-hidden="true" className="size-4" />
                      </button>
                    </div>

                    <div className="buyer-overlay-scroll">
                      {renderConfirmationBody(
                        () => setPanelView("browse"),
                        "Kembali Eksplorasi Peta",
                        true,
                      )}
                    </div>
                  </section>
                ) : null}
              </>
            )
          }
          searchCenter={searchCenter}
          selectedSellerId={selectedSellerId}
          sellerGroups={sellerGroups}
          totalListingsCount={listings.length}
        />
        )}

        {viewMode === "map" && fullListingModalOpen && selectedListing ? (
          <div className="buyer-full-listing-modal-layer">
            <div
              aria-hidden="true"
              className="buyer-full-listing-backdrop"
              onClick={closeFullListingModal}
            />
            <section
              aria-label="Full listing details"
              aria-modal="true"
              className="buyer-full-listing-modal"
              role="dialog"
            >
              <div className="buyer-full-listing-modal-head">
                <p className="eyebrow">Full listing</p>
                <button
                  aria-label="Close full listing"
                  className="seller-woodbu-close-btn"
                  onClick={closeFullListingModal}
                  title="Close full listing"
                  type="button"
                >
                  <X aria-hidden="true" className="size-4" />
                </button>
              </div>
              <div className="buyer-full-listing-modal-body">
                <BuyerListingDetailCard
                  checkoutError={checkoutError}
                  headingLevel="h2"
                  listing={selectedListing}
                  needsOnboarding={needsOnboarding}
                  onOpenProfile={() => {
                    setFullListingModalOpen(false);
                    onOpenProfile();
                  }}
                  onStartBuy={(listing) => void startCheckout(listing)}
                  submittingOrder={submittingOrder}
                />
              </div>
            </section>
          </div>
        ) : null}
      </main>
    </div>
  );
}
