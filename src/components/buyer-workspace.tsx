import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  CheckCircle2,
  ImageIcon,
  MapPin,
  Package,
  RefreshCw,
  ShieldCheck,
  Store,
} from "lucide-react";

import {
  BUYER_DISCOVERY_RADIUS_KM,
  COD_HANDOVER_MAX_RADIUS_KM,
  formatDistanceKm,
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
import { BuyerDiscoveryMap } from "@/components/buyer-discovery-map";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DISCOVERY_CATEGORIES, type DiscoveryCategory } from "@/discovery";
import { formatRupiah } from "@/format";
import type { MapPoint } from "@/map-points";
import { getSellerTierLabel } from "@/seller-domain";
import { startListingHold, cancelListingHold, createBuyerOrder, getNearbyActiveListings } from "@/utils/buyer";

const DEFAULT_SEARCH_CENTER: MapPoint = { lat: -6.9175, lng: 107.6191 };

type PanelView = "browse" | "seller" | "detail" | "checkout" | "confirmation";

type BuyerWorkspaceProps = {
  publicIdentity: string;
  sellerActivated: boolean;
  initialSearchCenter?: MapPoint | null;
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
  publicIdentity,
  sellerActivated,
  initialSearchCenter,
  orders,
  onOrdersChange,
  onOpenOrders,
  onOpenSellerMode,
  onOpenProfile,
  onSignOut,
  signingOut,
  signOutError,
}: BuyerWorkspaceProps) {
  const [searchCenter, setSearchCenter] = useState<MapPoint>(
    initialSearchCenter ?? DEFAULT_SEARCH_CENTER,
  );
  const [searchLabel, setSearchLabel] = useState<string>(
    initialSearchCenter ? "Area sekitar Anda" : "Bandung (default)",
  );
  const [category, setCategory] = useState<DiscoveryCategory>("All");
  const [listings, setListings] = useState<NearbyListingItem[]>([]);
  const [loadingListings, setLoadingListings] = useState(true);
  const [listingsError, setListingsError] = useState<string | null>(null);

  const [panelView, setPanelView] = useState<PanelView>("browse");
  const [selectedSellerId, setSelectedSellerId] = useState<string | null>(null);
  const [selectedListingId, setSelectedListingId] = useState<string | null>(null);
  const [detailReturnView, setDetailReturnView] = useState<"browse" | "seller">("browse");
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("qris");
  const [holdUntil, setHoldUntil] = useState(0);
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [latestOrder, setLatestOrder] = useState<MarketplaceOrderItem | null>(null);

  const activeOrderCount = orders.filter((order) => isActiveOrderStatus(order.status)).length;
  const sellerGroups = useMemo(() => groupListingsBySeller(listings), [listings]);
  const selectedSellerGroup =
    sellerGroups.find((group) => group.sellerId === selectedSellerId) ?? null;
  const selectedListing = listings.find((item) => item.id === selectedListingId) ?? null;

  const loadNearbyListings = useCallback(
    async (center: MapPoint, activeCategory: DiscoveryCategory) => {
      setLoadingListings(true);
      setListingsError(null);
      try {
        const items = await getNearbyActiveListings({
          data: { lat: center.lat, lng: center.lng, category: activeCategory },
        });
        setListings(items);
      } catch {
        setListingsError("Gagal memuat daftar barang terdekat. Coba muat ulang.");
      } finally {
        setLoadingListings(false);
      }
    },
    [],
  );

  useEffect(() => {
    void loadNearbyListings(searchCenter, category);
  }, [searchCenter, category, loadNearbyListings]);

  function handleChangeCenter(nextPoint: MapPoint, label?: string) {
    setSearchCenter(nextPoint);
    setSearchLabel(
      label ?? `Koordinat ${nextPoint.lat.toFixed(4)}, ${nextPoint.lng.toFixed(4)}`,
    );
    if (panelView === "seller" || panelView === "detail" || panelView === "checkout") {
      setPanelView("browse");
      setSelectedSellerId(null);
      setSelectedListingId(null);
    }
  }

  function handleSelectSeller(sellerId: string) {
    setSelectedSellerId(sellerId);
    setSelectedListingId(null);
    setCheckoutError(null);
    setPanelView("seller");
  }

  function handleSelectListing(listing: NearbyListingItem, fromView: "browse" | "seller") {
    setSelectedSellerId(listing.sellerId);
    setSelectedListingId(listing.id);
    setDetailReturnView(fromView);
    setCheckoutError(null);
    setPanelView("detail");
  }

  async function startCheckout() {
    if (!selectedListing) return;
    setSubmittingOrder(true);
    setCheckoutError(null);
    try {
      const until = await startListingHold({ data: { listingId: selectedListing.id, revision: selectedListing.revision } });
      setHoldUntil(until);
      setPanelView("checkout");
    } catch (error) {
      setCheckoutError(error instanceof Error ? error.message : "Checkout unavailable.");
    } finally {
      setSubmittingOrder(false);
    }
  }

  useEffect(() => {
    if (panelView !== "checkout" || !selectedListingId || !holdUntil) return;
    const data = { listingId: selectedListingId, until: holdUntil };
    const timer = window.setTimeout(() => {
      setPanelView("detail");
      setCheckoutError("Your checkout hold expired.");
    }, Math.max(0, holdUntil - Date.now()));
    return () => {
      window.clearTimeout(timer);
      void cancelListingHold({ data }).catch(() => {});
    };
  }, [panelView, selectedListingId, holdUntil]);

  async function handlePayAndLockOrder() {
    if (!selectedListing) return;
    setCheckoutError(null);
    setSubmittingOrder(true);
    try {
      const result = await createBuyerOrder({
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

      setLatestOrder(result.order);
      onOrdersChange([result.order, ...orders.filter((o) => o.id !== result.order.id)]);
      setListings((current) => current.filter((item) => item.id !== selectedListing.id));
      setSelectedListingId(null);
      setPanelView("confirmation");
    } catch {
      setCheckoutError("Gagal memproses pembayaran Escrow. Coba lagi.");
    } finally {
      setSubmittingOrder(false);
    }
  }

  return (
    <div className="seller-workspace-shell buyer-workspace-shell">
      <header className="seller-ws-header">
        <div className="seller-ws-header-start">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true">
              J
            </span>
            <span>jualokal</span>
          </div>
          <label className="buyer-category-filter">
            <span className="visually-hidden">Filter kategori barang</span>
            <select
              aria-label="Filter kategori"
              className="buyer-category-select"
              onChange={(event) => {
                setCategory(event.target.value as DiscoveryCategory);
                setPanelView("browse");
                setSelectedSellerId(null);
                setSelectedListingId(null);
              }}
              value={category}
            >
              {DISCOVERY_CATEGORIES.map((itemCategory) => (
                <option key={itemCategory} value={itemCategory}>
                  {itemCategory === "All" ? "Semua Kategori" : itemCategory}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="seller-ws-header-end">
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

      <main aria-label="Buyer Discovery Workspace" className="seller-workspace-main">
        <BuyerDiscoveryMap
          onChangeCenter={handleChangeCenter}
          onSelectSeller={handleSelectSeller}
          searchCenter={searchCenter}
          selectedSellerId={selectedSellerId}
          sellerGroups={sellerGroups}
          totalListingsCount={listings.length}
        />

        <div className="seller-workspace-panel">
          {panelView === "browse" ? (
            <section aria-label="Barang Terdekat dalam Radius 10 km" className="seller-panel-card">
              <div className="seller-panel-heading">
                <div>
                  <p className="eyebrow">Eksplorasi Radius {BUYER_DISCOVERY_RADIUS_KM} km</p>
                  <h1>
                    {loadingListings
                      ? "Mencari barang di sekitar…"
                      : `${listings.length} barang dari ${sellerGroups.length} Seller`}
                  </h1>
                  <p className="seller-helper-text">
                    <MapPin aria-hidden="true" className="seller-inline-icon" /> {searchLabel}
                  </p>
                </div>
                <button
                  className="seller-copy-btn"
                  disabled={loadingListings}
                  onClick={() => void loadNearbyListings(searchCenter, category)}
                  type="button"
                >
                  <RefreshCw aria-hidden="true" className="seller-inline-icon" />
                  Muat ulang
                </button>
              </div>

              {listingsError ? (
                <p className="seller-feedback-error" role="alert">
                  {listingsError}
                </p>
              ) : null}

              {!loadingListings && listings.length === 0 ? (
                <div className="seller-empty-listings">
                  <p>
                    Belum ada barang aktif dalam radius {BUYER_DISCOVERY_RADIUS_KM} km di area ini
                    {category !== "All" ? ` untuk kategori ${category}` : ""}.
                  </p>
                  <p className="seller-helper-text" style={{ marginTop: 8 }}>
                    Coba cari area lain lewat kotak pencarian peta, klik peta untuk menggeser titik
                    pencarian, atau ubah filter kategori.
                  </p>
                  {category !== "All" ? (
                    <div style={{ marginTop: 12 }}>
                      <Button
                        onClick={() => setCategory("All")}
                        type="button"
                        variant="outline"
                      >
                        Tampilkan Semua Kategori
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : (
                <ul className="seller-listings-grid">
                  {listings.map((item) => (
                    <li key={item.id}>
                      <button
                        className="seller-listing-card buyer-listing-card-btn"
                        onClick={() => handleSelectListing(item, "browse")}
                        type="button"
                      >
                        <div className="seller-listing-thumb">
                          {item.photoDataUrl ? (
                            <img alt={`Foto ${item.title}`} src={item.photoDataUrl} />
                          ) : (
                            <span aria-hidden="true">
                              <ImageIcon className="seller-inline-icon" /> Tanpa foto
                            </span>
                          )}
                        </div>
                        <div className="seller-listing-body">
                          <div className="seller-listing-topline">
                            <Badge>{item.category}</Badge>
                            <span className="seller-condition-pill">{item.condition}</span>
                          </div>
                          <h3>{item.title}</h3>
                          <p className="seller-listing-price">{formatRupiah(item.priceIdr)}</p>
                          <div className="buyer-listing-meta">
                            <span>{formatDistanceKm(item.distanceKm)}</span>
                            <span aria-hidden="true">·</span>
                            <span>{item.sellerPublicIdentity}</span>
                            <span className="buyer-tier-pill">
                              {getSellerTierLabel(item.sellerTier)}
                            </span>
                            {item.isOwnListing ? (
                              <span className="buyer-own-pill">Barang Anda</span>
                            ) : null}
                          </div>
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : null}

          {panelView === "seller" && selectedSellerGroup ? (
            <section aria-label="Profil dan Barang Seller" className="seller-panel-card">
              <button
                className="buyer-back-btn"
                onClick={() => {
                  setPanelView("browse");
                  setSelectedSellerId(null);
                }}
                type="button"
              >
                <ArrowLeft aria-hidden="true" className="size-4" />
                Semua barang terdekat
              </button>

              <div className="buyer-detail-seller-box">
                <div>
                  <p className="eyebrow">Profil Seller</p>
                  <h1 style={{ margin: "4px 0 0", fontSize: "1.25rem" }}>
                    {selectedSellerGroup.sellerPublicIdentity}
                  </h1>
                  <p className="seller-helper-text" style={{ marginTop: 4 }}>
                    {selectedSellerGroup.listings.length} barang aktif tersedia di area ini
                  </p>
                </div>
                <div className="buyer-detail-badges">
                  <span className="buyer-tier-pill">
                    {getSellerTierLabel(selectedSellerGroup.sellerTier)}
                  </span>
                  <span className="buyer-distance-pill">
                    <MapPin aria-hidden="true" className="seller-inline-icon" />{" "}
                    {formatDistanceKm(selectedSellerGroup.distanceKm)}
                  </span>
                  {selectedSellerGroup.isOwnSeller ? (
                    <span className="buyer-own-pill">Akun Anda</span>
                  ) : null}
                </div>
              </div>

              <ul className="seller-listings-grid">
                {selectedSellerGroup.listings.map((item) => (
                  <li key={item.id}>
                    <button
                      className="seller-listing-card buyer-listing-card-btn"
                      onClick={() => handleSelectListing(item, "seller")}
                      type="button"
                    >
                      <div className="seller-listing-thumb">
                        {item.photoDataUrl ? (
                          <img alt={`Foto ${item.title}`} src={item.photoDataUrl} />
                        ) : (
                          <span aria-hidden="true">
                            <ImageIcon className="seller-inline-icon" /> Tanpa foto
                          </span>
                        )}
                      </div>
                      <div className="seller-listing-body">
                        <div className="seller-listing-topline">
                          <Badge>{item.category}</Badge>
                          <span className="seller-condition-pill">{item.condition}</span>
                        </div>
                        <h3>{item.title}</h3>
                        <p className="seller-listing-price">{formatRupiah(item.priceIdr)}</p>
                        <p className="seller-listing-desc">{item.description}</p>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {panelView === "detail" && selectedListing ? (
            <section aria-label="Detail Barang" className="seller-panel-card">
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
                  ? `Kembali ke barang ${selectedSellerGroup.sellerPublicIdentity}`
                  : "Kembali ke daftar barang"}
              </button>

              {selectedListing.photos.length ? selectedListing.photos.map((src, i) => (
                <div className="buyer-detail-photo" key={src}>
                  <img alt={`Foto ${i + 1} · ${selectedListing.title}`} src={src} />
                </div>
              )) : (
                <div className="buyer-detail-photo-empty">
                  <ImageIcon aria-hidden="true" className="size-6" />
                  <span>Belum ada foto barang</span>
                </div>
              )}

              <div className="buyer-detail-header">
                <div className="seller-listing-topline">
                  <Badge>{selectedListing.category}</Badge>
                  <span className="seller-condition-pill">{selectedListing.condition}</span>
                </div>
                <h1>{selectedListing.title}</h1>
                <p className="buyer-detail-price">{formatRupiah(selectedListing.priceIdr)}</p>
              </div>

              <div className="buyer-detail-seller-box">
                <div>
                  <p className="eyebrow">Penjual</p>
                  <strong>{selectedListing.sellerPublicIdentity}</strong>
                </div>
                <div className="buyer-detail-badges">
                  <span className="buyer-tier-pill">
                    {getSellerTierLabel(selectedListing.sellerTier)}
                  </span>
                  <span className="buyer-distance-pill">
                    <MapPin aria-hidden="true" className="seller-inline-icon" />{" "}
                    {formatDistanceKm(selectedListing.distanceKm)}
                  </span>
                </div>
              </div>

              <div className="buyer-detail-section">
                <p className="eyebrow">Description</p>
                <p className="buyer-detail-desc">{selectedListing.description}</p>
                {selectedListing.disclosure && <><h2>Condition disclosure</h2><p>{selectedListing.disclosure}</p></>}
                {selectedListing.specifications && <><h2>Measurements and specifications</h2><p>{selectedListing.specifications}</p></>}
              </div>

              <div className="seller-privacy-banner">
                <ShieldCheck aria-hidden="true" className="seller-inline-icon" />
                <p>
                  Lokasi di peta adalah <strong>area publik perkiraan</strong> Seller. Titik
                  ketemuan COD resmi akan ditentukan Seller (dalam {COD_HANDOVER_MAX_RADIUS_KM} km)
                  setelah pembayaran Escrow terkunci.
                </p>
              </div>

              {checkoutError && <p className="seller-feedback-error" role="alert">{checkoutError}</p>}
              {selectedListing.isOwnListing ? (
                <p className="seller-warning-text" role="status">
                  Ini adalah barang milik akun Anda sendiri. Gunakan akun pembeli lain untuk menguji
                  checkout.
                </p>
              ) : null}

              <Button
                className="w-full"
                disabled={selectedListing.isOwnListing || submittingOrder}
                onClick={() => void startCheckout()}
                size="lg"
                type="button"
              >
                Buy now
              </Button>
            </section>
          ) : null}

          {panelView === "checkout" && selectedListing ? (
            <section aria-label="Checkout Escrow" className="seller-panel-card">
              <button
                className="buyer-back-btn"
                disabled={submittingOrder}
                onClick={() => setPanelView("detail")}
                type="button"
              >
                <ArrowLeft aria-hidden="true" className="size-4" />
                Kembali ke detail barang
              </button>

              <div>
                <p className="eyebrow">Checkout Escrow</p>
                <h1>Konfirmasi Pembayaran</h1>
              </div>

              <div className="buyer-checkout-summary">
                <div className="seller-listing-thumb">
                  {selectedListing.photoDataUrl ? (
                    <img
                      alt={`Foto ${selectedListing.title}`}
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

              <fieldset className="buyer-payment-methods">
                <legend>Pilih Metode Pembayaran</legend>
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
                      onChange={() => setPaymentMethod(method.id)}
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
                  Dana ditahan aman oleh sistem Escrow Jualokal sampai barang diterima saat
                  ketemuan.
                </p>
              </div>

              {checkoutError ? (
                <p className="seller-feedback-error" role="alert">
                  {checkoutError}
                </p>
              ) : null}

              <div className="buyer-checkout-actions">
                <Button
                  className="w-full"
                  disabled={submittingOrder}
                  onClick={() => void handlePayAndLockOrder()}
                  size="lg"
                  type="button"
                >
                  {submittingOrder ? "Memproses pesanan…" : "Bayar & Kunci Pesanan"}
                </Button>
                <Button
                  className="w-full"
                  disabled={submittingOrder}
                  onClick={() => setPanelView("detail")}
                  type="button"
                  variant="outline"
                >
                  Cancel checkout
                </Button>
              </div>
            </section>
          ) : null}

          {panelView === "confirmation" && latestOrder ? (
            <section aria-label="Konfirmasi Pesanan" className="seller-panel-card">
              <div className="buyer-confirm-icon">
                <CheckCircle2 aria-hidden="true" className="size-8" />
              </div>
              <div>
                <p className="eyebrow">Pembayaran Escrow Tercatat</p>
                <h1>Menunggu Konfirmasi Seller</h1>
                <p className="seller-helper-text" style={{ marginTop: 6 }}>
                  Pesanan Anda sudah masuk ke Seller{" "}
                  <strong>{latestOrder.counterpartyName}</strong> dan barang telah dikunci agar
                  tidak dibeli orang lain.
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
                  onClick={() => setPanelView("browse")}
                  type="button"
                  variant="outline"
                >
                  Kembali Eksplorasi Peta
                </Button>
              </div>
            </section>
          ) : null}
        </div>
      </main>
    </div>
  );
}
