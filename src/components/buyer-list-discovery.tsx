import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  ArrowRight,
  ImageIcon,
  LocateFixed,
  MapPin,
  MessageCircle,
  RefreshCw,
  ShieldCheck,
  X,
} from "@/components/ui/animated-icons";

import {
  BUYER_DISCOVERY_RADIUS_KM,
  type NearbyListingItem,
} from "@/buyer-domain";
import { ChatPanel } from "@/components/chat-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { DiscoveryCategory } from "@/discovery";
import { formatRupiah } from "@/format";
import type { MapPoint } from "@/map-points";
import { formatMemberTierLabel } from "@/trust";

export type ListDrawerMode = "details" | "checkout" | "confirmation" | null;

type BuyerListDiscoveryProps = {
  allListingsCount: number;
  availableCategories: DiscoveryCategory[];
  category: DiscoveryCategory;
  categoryCounts: Partial<Record<DiscoveryCategory, number>>;
  checkoutError: string | null;
  drawerMode: ListDrawerMode;
  listings: NearbyListingItem[];
  listingsError: string | null;
  loadingListings: boolean;
  localTestEnabled: boolean;
  locating: boolean;
  locationError: string | null;
  locationSource: "device" | "test" | null;
  needsOnboarding: boolean;
  onBlockedSeller: (sellerId: string) => void;
  onCloseDrawer: () => void;
  onOpenDetails: (listing: NearbyListingItem) => void;
  onOpenProfile: () => void;
  onRefreshLocation: () => void;
  onSelectCategory: (nextCategory: DiscoveryCategory) => void;
  onSelectListing: (listingId: string) => void;
  onStartBuy: (listing: NearbyListingItem) => void;
  onUseTestPoint: (point: MapPoint) => void;
  renderCheckoutDrawer: () => ReactNode;
  renderConfirmationDrawer: () => ReactNode;
  searchCenter: MapPoint | null;
  selectedListingId: string | null;
  submittingOrder: boolean;
};

const SWAP_DELAY_MS = 380;
const RAIL_RESUME_IDLE_MS = 1500;
const RAIL_DRIFT_PX_PER_MS = 0.03; // 30 px/s, matching Woodbu
const NARROW_MEDIA_QUERY = "(max-width: 768px)";

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function useIsNarrowViewport(): boolean {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(NARROW_MEDIA_QUERY);
    const sync = () => setNarrow(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  return narrow;
}

type ThumbnailRailProps = {
  items: NearbyListingItem[];
  selectedId: string | null;
  vertical: boolean;
  onSelect: (listingId: string) => void;
};

function ThumbnailRail({ items, selectedId, vertical, onSelect }: ThumbnailRailProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const pausedByHoverRef = useRef(false);
  const pausedByFocusRef = useRef(false);
  const lastUserRef = useRef(0);
  const posRef = useRef(1);
  const targetRef = useRef<number | null>(null);
  const [overflows, setOverflows] = useState(false);

  // Smart wrap: duplicate and drift seamlessly when there are >= 3 items (or overflowing).
  // Keep 1-2 secondhand items rendered once cleanly without clone duplicates.
  const shouldLoop = items.length >= 3;

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const check = () => {
      const hasOverflow = vertical
        ? el.scrollHeight > el.clientHeight + 4
        : el.scrollWidth > el.clientWidth + 4;
      setOverflows(hasOverflow);
    };
    check();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(check);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, [items.length, vertical, shouldLoop]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const key = vertical ? "scrollTop" : "scrollLeft";
    const reduce = prefersReducedMotion();

    const halfSize = () => (shouldLoop ? (vertical ? el.scrollHeight : el.scrollWidth) / 2 : 0);

    const wrap = () => {
      if (!shouldLoop) return;
      const half = halfSize();
      if (half <= 0) return;
      const shift = posRef.current >= half ? -half : posRef.current <= 0 ? half : 0;
      if (shift !== 0) {
        posRef.current += shift;
        if (targetRef.current !== null) targetRef.current += shift;
      }
      el[key] = posRef.current;
    };

    const onUser = () => {
      lastUserRef.current = performance.now();
      targetRef.current = null;
      posRef.current = el[key];
    };

    const onScroll = () => {
      if (performance.now() - lastUserRef.current < RAIL_RESUME_IDLE_MS) {
        posRef.current = el[key];
        wrap();
      }
    };

    const onWheel = (event: WheelEvent) => {
      onUser();
      if (!vertical && Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
        event.preventDefault();
        el.scrollLeft += event.deltaY;
        posRef.current = el.scrollLeft;
        wrap();
      }
    };

    let last = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const dt = Math.min(now - last, 64);
      last = now;

      if (targetRef.current !== null) {
        const diff = targetRef.current - posRef.current;
        if (reduce || Math.abs(diff) < 0.75) {
          posRef.current = targetRef.current;
          targetRef.current = null;
          lastUserRef.current = now;
        } else {
          posRef.current += diff * Math.min(1, dt * 0.0085);
        }
        if (shouldLoop) {
          wrap();
        } else {
          el[key] = posRef.current;
        }
      } else if (
        shouldLoop &&
        overflows &&
        !reduce &&
        !document.hidden &&
        !pausedByHoverRef.current &&
        !pausedByFocusRef.current &&
        now - lastUserRef.current > RAIL_RESUME_IDLE_MS
      ) {
        posRef.current += dt * RAIL_DRIFT_PX_PER_MS;
        wrap();
      }

      raf = requestAnimationFrame(tick);
    };

    if (shouldLoop) {
      posRef.current = Math.max(1, el[key]);
      wrap();
    } else {
      posRef.current = el[key];
    }

    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("touchstart", onUser, { passive: true });
    el.addEventListener("touchmove", onUser, { passive: true });
    el.addEventListener("pointerdown", onUser, { passive: true });
    el.addEventListener("scroll", onScroll, { passive: true });
    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onUser);
      el.removeEventListener("touchmove", onUser);
      el.removeEventListener("pointerdown", onUser);
      el.removeEventListener("scroll", onScroll);
    };
  }, [vertical, shouldLoop, overflows]);

  // Smoothly glide the selected thumbnail into view (nearest copy if wrapped).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !selectedId) return;
    const viewSize = vertical ? el.clientHeight : el.clientWidth;
    if (viewSize <= 0) return;

    const buttons = el.querySelectorAll<HTMLButtonElement>("button[data-listing-id]");
    let best: number | null = null;
    buttons.forEach((btn) => {
      if (btn.dataset.listingId !== selectedId) return;
      const center =
        (vertical ? btn.offsetTop + btn.offsetHeight / 2 : btn.offsetLeft + btn.offsetWidth / 2) -
        viewSize / 2;
      const clamped = shouldLoop
        ? center
        : Math.max(
            0,
            Math.min(center, (vertical ? el.scrollHeight : el.scrollWidth) - viewSize),
          );
      if (best === null || Math.abs(clamped - posRef.current) < Math.abs(best - posRef.current)) {
        best = clamped;
      }
    });

    if (best !== null) {
      targetRef.current = best;
    }
  }, [selectedId, vertical, shouldLoop, items.length]);

  const renderedItems = useMemo(
    () =>
      shouldLoop
        ? [
            ...items.map((item) => ({ item, copy: 0 })),
            ...items.map((item) => ({ item, copy: 1 })),
          ]
        : items.map((item) => ({ item, copy: 0 })),
    [items, shouldLoop],
  );

  return (
    <div
      aria-label="Nearby listing thumbnails"
      className={
        vertical
          ? "buyer-woodbu-rail buyer-woodbu-rail--vertical"
          : "buyer-woodbu-rail buyer-woodbu-rail--horizontal"
      }
      onBlur={(event) => {
        if (!scrollRef.current?.contains(event.relatedTarget as Node | null)) {
          pausedByFocusRef.current = false;
          lastUserRef.current = performance.now();
        }
      }}
      onFocus={() => {
        pausedByFocusRef.current = true;
      }}
      onMouseEnter={() => {
        pausedByHoverRef.current = true;
      }}
      onMouseLeave={() => {
        pausedByHoverRef.current = false;
      }}
      ref={scrollRef}
    >
      <div
        className={
          vertical ? "buyer-woodbu-rail-track" : "buyer-woodbu-rail-track buyer-woodbu-rail-track--row"
        }
      >
        {renderedItems.map(({ item, copy }) => {
          const isSelected = item.id === selectedId;
          const isDuplicate = copy > 0;
          return (
            <button
              aria-hidden={isDuplicate || undefined}
              aria-pressed={!isDuplicate ? isSelected : undefined}
              className={
                isSelected
                  ? "buyer-woodbu-rail-item is-selected"
                  : "buyer-woodbu-rail-item"
              }
              data-copy={copy}
              data-listing-id={item.id}
              key={`${copy}-${item.id}`}
              onClick={() => onSelect(item.id)}
              tabIndex={isDuplicate ? -1 : 0}
              type="button"
            >
              <span className="buyer-woodbu-rail-thumb">
                {item.photoDataUrl ? (
                  <img alt={`Thumbnail ${item.title}`} loading="lazy" src={item.photoDataUrl} />
                ) : (
                  <span aria-hidden="true" className="buyer-woodbu-rail-thumb-empty">
                    <ImageIcon className="size-4" />
                  </span>
                )}
              </span>
              <span className="buyer-woodbu-rail-meta">
                <span className="buyer-woodbu-rail-title">{item.title}</span>
                <span className="buyer-woodbu-rail-sub">
                  {formatRupiah(item.priceIdr)} · {item.distanceBand}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function BuyerListDiscovery({
  allListingsCount,
  availableCategories,
  category,
  categoryCounts,
  checkoutError,
  drawerMode,
  listings,
  listingsError,
  loadingListings,
  localTestEnabled,
  locating,
  locationError,
  locationSource,
  needsOnboarding,
  onBlockedSeller,
  onCloseDrawer,
  onOpenDetails,
  onOpenProfile,
  onRefreshLocation,
  onSelectCategory,
  onSelectListing,
  onStartBuy,
  onUseTestPoint,
  renderCheckoutDrawer,
  renderConfirmationDrawer,
  searchCenter,
  selectedListingId,
  submittingOrder,
}: BuyerListDiscoveryProps) {
  const isNarrow = useIsNarrowViewport();

  // Keep target selection valid within the filtered list.
  const resolvedSelected = useMemo(() => {
    if (listings.length === 0) return null;
    if (selectedListingId) {
      const found = listings.find((item) => item.id === selectedListingId);
      if (found) return found;
    }
    return listings[0];
  }, [listings, selectedListingId]);

  const [displayedId, setDisplayedId] = useState<string | null>(resolvedSelected?.id ?? null);
  const [swapping, setSwapping] = useState(false);
  const [photoIndex, setPhotoIndex] = useState(0);
  const swapTimerRef = useRef<number | null>(null);

  const clearSwapTimer = useCallback(() => {
    if (swapTimerRef.current !== null) {
      window.clearTimeout(swapTimerRef.current);
      swapTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearSwapTimer(), [clearSwapTimer]);

  // Synchronize displayed preview with resolvedSelected using Woodbu's 380ms swap choreography.
  // Rapid selections cancel pending timers so photo, title, price, and purchase target stay in sync.
  useEffect(() => {
    const nextId = resolvedSelected?.id ?? null;
    if (nextId === displayedId) {
      clearSwapTimer();
      setSwapping(false);
      return;
    }

    if (!nextId || !displayedId || !listings.some((item) => item.id === displayedId) || prefersReducedMotion()) {
      clearSwapTimer();
      setDisplayedId(nextId);
      setPhotoIndex(0);
      setSwapping(false);
      return;
    }

    clearSwapTimer();
    setSwapping(true);
    swapTimerRef.current = window.setTimeout(() => {
      swapTimerRef.current = null;
      setDisplayedId(nextId);
      setPhotoIndex(0);
      setSwapping(false);
    }, SWAP_DELAY_MS);
  }, [resolvedSelected?.id, displayedId, listings, clearSwapTimer]);

  const displayedListing = useMemo(() => {
    if (!displayedId) return resolvedSelected;
    return listings.find((item) => item.id === displayedId) ?? resolvedSelected;
  }, [displayedId, listings, resolvedSelected]);

  // Ensure the active listing's photo index stays within bounds.
  const activePhotos = displayedListing?.photos ?? [];
  const safePhotoIndex = activePhotos.length > 0 ? Math.min(photoIndex, activePhotos.length - 1) : 0;
  const heroPhotoSrc = activePhotos[safePhotoIndex] ?? displayedListing?.photoDataUrl ?? null;

  // Close drawer on Escape.
  useEffect(() => {
    if (!drawerMode) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onCloseDrawer();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawerMode, onCloseDrawer]);

  const handleSelectThumbnail = useCallback(
    (listingId: string) => {
      onSelectListing(listingId);
    },
    [onSelectListing],
  );

  // Use displayedListing as the single source of truth for photo, title, price, and Buy action.
  const previewTarget = displayedListing;

  return (
    <section aria-label="Nearby listings list view" className="buyer-list-discovery">
      {/* Top Woodbu category navigation + location & refresh toolbar */}
      <div className="buyer-list-topbar">
        <div
          aria-label="Filter nearby listings by available category"
          className="buyer-list-cat-tabs"
          role="tablist"
        >
          {availableCategories.map((cat) => {
            const isActive = category === cat;
            const count = cat === "All" ? allListingsCount : (categoryCounts[cat] ?? 0);
            return (
              <button
                aria-selected={isActive}
                className={
                  isActive ? "buyer-list-cat-tab is-active" : "buyer-list-cat-tab"
                }
                key={cat}
                onClick={() => onSelectCategory(cat)}
                role="tab"
                type="button"
              >
                <span aria-hidden="true" className="jl-woodbu-dot" />
                <span className="jl-woodbu-link-text">{cat}</span>
                <span className="buyer-list-cat-count">{count}</span>
              </button>
            );
          })}
        </div>

        <div className="buyer-list-loc-controls">
          <span className="buyer-list-loc-pill">
            <MapPin aria-hidden="true" className="seller-inline-icon" />
            {searchCenter
              ? `${locationSource === "test" ? "Test location" : "Device location"} · Within ${BUYER_DISCOVERY_RADIUS_KM} km`
              : locating
                ? "Checking location…"
                : "Location not shared"}
          </span>

          <button
            className="orders-toolbar-pill buyer-list-refresh-btn"
            disabled={locating}
            onClick={onRefreshLocation}
            type="button"
          >
            <RefreshCw aria-hidden="true" className="seller-inline-icon" />
            Refresh nearby listings
          </button>

          {localTestEnabled && (locating || searchCenter || locationError) ? (
            <details className="buyer-list-test-location">
              <summary>Local test location</summary>
              <form
                className="seller-field-group"
                onSubmit={(event) => {
                  event.preventDefault();
                  const data = new FormData(event.currentTarget);
                  onUseTestPoint({
                    lat: Number(data.get("lat")),
                    lng: Number(data.get("lng")),
                  });
                }}
              >
                <label>
                  Test latitude{" "}
                  <input
                    max="90"
                    min="-90"
                    name="lat"
                    required
                    step="any"
                    type="number"
                  />
                </label>
                <label>
                  Test longitude{" "}
                  <input
                    max="180"
                    min="-180"
                    name="lng"
                    required
                    step="any"
                    type="number"
                  />
                </label>
                <Button size="sm" type="submit" variant="outline">
                  Use test location
                </Button>
              </form>
            </details>
          ) : null}
        </div>
      </div>

      {locationError ? (
        <p className="seller-feedback-error buyer-list-banner-alert" role="alert">
          {locationError}
        </p>
      ) : null}
      {listingsError ? (
        <p className="seller-feedback-error buyer-list-banner-alert" role="alert">
          {listingsError}
        </p>
      ) : null}

      {/* Main content area */}
      {!searchCenter ? (
        <div className="buyer-list-empty-stage">
          <p className="eyebrow">Discovery radius {BUYER_DISCOVERY_RADIUS_KM} km</p>
          <h1>Allow location to browse nearby listings</h1>
          <p className="seller-helper-text">
            Share your browsing location to see secondhand items within {BUYER_DISCOVERY_RADIUS_KM}{" "}
            km. Your exact address is never shown.
          </p>
          <Button disabled={locating} onClick={onRefreshLocation} type="button">
            <LocateFixed aria-hidden="true" className="size-4" />
            {locating ? "Locating…" : "Use my location"}
          </Button>
        </div>
      ) : listingsError ? null : loadingListings ? (
        <div className="buyer-list-empty-stage" role="status">
          <p className="eyebrow">Discovery radius {BUYER_DISCOVERY_RADIUS_KM} km</p>
          <h1>Finding nearby listings…</h1>
          <p className="seller-helper-text">
            Checking active listings within {BUYER_DISCOVERY_RADIUS_KM} km.
          </p>
        </div>
      ) : listings.length === 0 || !previewTarget ? (
        <div className="buyer-list-empty-stage">
          <p className="eyebrow">Discovery radius {BUYER_DISCOVERY_RADIUS_KM} km</p>
          <h1>
            {category === "All"
              ? "No nearby listings yet"
              : `No nearby listings in ${category}.`}
          </h1>
          <p className="seller-helper-text">
            {category === "All"
              ? "Check back soon or refresh your location to look for newly published items."
              : "Switch back to All to browse every nearby item available right now."}
          </p>
          {category !== "All" ? (
            <Button
              onClick={() => onSelectCategory("All")}
              type="button"
              variant="outline"
            >
              Show all categories
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="buyer-woodbu-layout">
          {/* Desktop left vertical thumbnail rail (moves below preview on narrow screens via CSS order) */}
          <aside className="buyer-woodbu-rail-col">
            <ThumbnailRail
              items={listings}
              onSelect={handleSelectThumbnail}
              selectedId={resolvedSelected?.id ?? null}
              vertical={!isNarrow}
            />
          </aside>

          {/* Woodbu signature "T" hairline divider */}
          <div aria-hidden="true" className="buyer-woodbu-divider" />

          {/* Right large preview stage */}
          <div aria-label="Selected listing preview" className="buyer-woodbu-stage">
            <div
              className={
                swapping
                  ? "buyer-woodbu-stage-inner is-swapping"
                  : "buyer-woodbu-stage-inner"
              }
            >
              {/* Top headline & category/condition tags */}
              <div className="buyer-woodbu-stage-head">
                <div className="buyer-woodbu-stage-badges">
                  <Badge>{previewTarget.category}</Badge>
                  <span className="seller-condition-pill">{previewTarget.condition}</span>
                  <span className="buyer-distance-pill">
                    <MapPin aria-hidden="true" className="seller-inline-icon" />{" "}
                    {previewTarget.distanceBand}
                  </span>
                </div>
                <h1>{previewTarget.title}</h1>
                <p className="buyer-woodbu-stage-sub">
                  Sold by <strong>{previewTarget.sellerPublicIdentity}</strong>{" "}
                  <span className="buyer-tier-pill">
                    {formatMemberTierLabel(previewTarget.sellerMemberTier)}
                  </span>
                </p>
              </div>

              {/* Center hero photo + callout metadata */}
              <div className="buyer-woodbu-hero-grid">
                <div className="buyer-woodbu-photo-wrap">
                  <div className="buyer-woodbu-photo-frame">
                    {heroPhotoSrc ? (
                      <img
                        alt={`Photo ${safePhotoIndex + 1} · ${previewTarget.title}`}
                        src={heroPhotoSrc}
                      />
                    ) : (
                      <div className="buyer-detail-photo-empty">
                        <ImageIcon aria-hidden="true" className="size-7" />
                        <span>No listing photos</span>
                      </div>
                    )}
                  </div>
                  <div aria-hidden="true" className="buyer-woodbu-photo-shadow" />

                  {activePhotos.length > 1 ? (
                    <div aria-label="Listing photos" className="buyer-woodbu-swatches" role="group">
                      {activePhotos.map((src, idx) => (
                        <button
                          aria-label={`View photo ${idx + 1} of ${activePhotos.length}`}
                          aria-pressed={idx === safePhotoIndex}
                          className={
                            idx === safePhotoIndex
                              ? "buyer-woodbu-swatch is-active"
                              : "buyer-woodbu-swatch"
                          }
                          key={src}
                          onClick={() => setPhotoIndex(idx)}
                          type="button"
                        >
                          <img alt="" src={src} />
                        </button>
                      ))}
                      <span className="buyer-woodbu-swatch-label">
                        Photo {safePhotoIndex + 1} of {activePhotos.length}
                      </span>
                    </div>
                  ) : null}
                </div>

                {/* Editorial callout notes beside the photo */}
                <div className="buyer-woodbu-callouts">
                  <div className="buyer-woodbu-callout-item">
                    <span className="buyer-woodbu-callout-line" aria-hidden="true" />
                    <div>
                      <small>Overview</small>
                      <p>{previewTarget.description}</p>
                    </div>
                  </div>

                  {previewTarget.disclosure ? (
                    <div className="buyer-woodbu-callout-item">
                      <span className="buyer-woodbu-callout-line" aria-hidden="true" />
                      <div>
                        <small>Condition disclosure</small>
                        <p>{previewTarget.disclosure}</p>
                      </div>
                    </div>
                  ) : null}

                  <div className="buyer-woodbu-callout-item">
                    <span className="buyer-woodbu-callout-line" aria-hidden="true" />
                    <div>
                      <small>Handover privacy</small>
                      <p>
                        Approximate area only ({previewTarget.distanceBand}). Exact handover point
                        is chosen after payment.
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {/* Bottom price + single-item Buy now action + Details & Chat */}
              <div className="buyer-woodbu-stage-footer">
                <div className="buyer-woodbu-price-block">
                  <span className="buyer-woodbu-price-label">Price</span>
                  <strong className="buyer-woodbu-price-value">
                    {formatRupiah(previewTarget.priceIdr)}
                  </strong>
                </div>

                <div className="buyer-woodbu-actions">
                  <button
                    className="buyer-list-buy-btn"
                    disabled={submittingOrder || swapping}
                    onClick={() =>
                      needsOnboarding ? onOpenProfile() : onStartBuy(previewTarget)
                    }
                    type="button"
                  >
                    <span aria-hidden="true" className="jl-woodbu-sweep" />
                    <span className="buyer-list-buy-label">
                      {needsOnboarding ? "Complete profile to buy" : "Buy now"}
                    </span>
                    <span aria-hidden="true" className="buyer-list-buy-arrow">
                      <ArrowRight className="size-4" />
                    </span>
                  </button>

                  <button
                    className="buyer-list-details-btn"
                    disabled={swapping}
                    onClick={() => onOpenDetails(previewTarget)}
                    type="button"
                  >
                    <MessageCircle aria-hidden="true" className="size-4" />
                    <span>Details &amp; Chat</span>
                  </button>
                </div>
              </div>

              {checkoutError && !drawerMode ? (
                <p className="seller-feedback-error" role="alert">
                  {checkoutError}
                </p>
              ) : null}
            </div>
          </div>
        </div>
      )}

      {/* Woodbu right slide-over drawer for Details & Chat, Checkout Escrow, and Confirmation */}
      {drawerMode && (drawerMode === "confirmation" || previewTarget) ? (
        <div className="seller-drawer-layer buyer-list-drawer-layer">
          <div
            aria-hidden="true"
            className="seller-woodbu-backdrop"
            onClick={onCloseDrawer}
          />
          <section
            aria-label={
              drawerMode === "details"
                ? "Listing details"
                : drawerMode === "checkout"
                  ? "Checkout Escrow"
                  : "Konfirmasi Pesanan"
            }
            className="seller-woodbu-drawer seller-woodbu-drawer--wide"
            role="dialog"
          >
            <div className="seller-woodbu-drawer-head">
              <div className="seller-woodbu-drawer-heading">
                <p className="eyebrow">
                  {drawerMode === "details"
                    ? `${previewTarget?.category ?? "Listing"} · ${previewTarget?.distanceBand ?? ""}`
                    : drawerMode === "checkout"
                      ? "Checkout Escrow"
                      : "Pembayaran Escrow Tercatat"}
                </p>
                <h2>
                  {drawerMode === "details"
                    ? previewTarget?.title
                    : drawerMode === "checkout"
                      ? "Konfirmasi Pembayaran"
                      : "Menunggu Konfirmasi Seller"}
                </h2>
              </div>
              <button
                aria-label="Close panel"
                className="seller-woodbu-close-btn"
                onClick={onCloseDrawer}
                title="Close panel"
                type="button"
              >
                <X aria-hidden="true" className="size-4" />
              </button>
            </div>

            <div className="seller-woodbu-drawer-body">
              {drawerMode === "details" && previewTarget ? (
                <>
                  <div className="buyer-detail-seller-box">
                    <div>
                      <p className="eyebrow">Seller</p>
                      <strong>{previewTarget.sellerPublicIdentity}</strong>
                    </div>
                    <div className="buyer-detail-badges">
                      <span className="buyer-tier-pill">
                        {formatMemberTierLabel(previewTarget.sellerMemberTier)}
                      </span>
                      <span className="buyer-distance-pill">
                        <MapPin aria-hidden="true" className="seller-inline-icon" />{" "}
                        {previewTarget.distanceBand}
                      </span>
                    </div>
                  </div>

                  <div className="buyer-detail-section">
                    <section className="buyer-detail-group">
                      <h3 className="buyer-detail-group-title">Description</h3>
                      <div className="buyer-detail-box">
                        <p className="buyer-detail-desc">{previewTarget.description}</p>
                      </div>
                    </section>
                    {previewTarget.disclosure ? (
                      <section className="buyer-detail-group">
                        <h3 className="buyer-detail-group-title">Condition disclosure</h3>
                        <div className="buyer-detail-box">
                          <p className="buyer-detail-desc">{previewTarget.disclosure}</p>
                        </div>
                      </section>
                    ) : null}
                    {previewTarget.specifications ? (
                      <section className="buyer-detail-group">
                        <h3 className="buyer-detail-group-title">
                          Measurements and specifications
                        </h3>
                        <div className="buyer-detail-box">
                          <p className="buyer-detail-desc">{previewTarget.specifications}</p>
                        </div>
                      </section>
                    ) : null}
                  </div>

                  <div className="seller-privacy-banner">
                    <ShieldCheck aria-hidden="true" className="seller-inline-icon" />
                    <p>
                      The seller’s exact address stays private. The seller selects a handover point
                      after payment.
                    </p>
                  </div>

                  <ChatPanel
                    key={previewTarget.id}
                    label="Ask the seller"
                    onBlocked={() => onBlockedSeller(previewTarget.sellerId)}
                    target={{ kind: "listing", id: previewTarget.id }}
                  />

                  {checkoutError ? (
                    <p className="seller-feedback-error" role="alert">
                      {checkoutError}
                    </p>
                  ) : null}

                  <Button
                    className="w-full"
                    disabled={submittingOrder}
                    onClick={() =>
                      needsOnboarding ? onOpenProfile() : onStartBuy(previewTarget)
                    }
                    size="lg"
                    type="button"
                  >
                    {needsOnboarding ? "Complete profile to buy" : "Buy now"}
                  </Button>
                </>
              ) : drawerMode === "checkout" ? (
                renderCheckoutDrawer()
              ) : drawerMode === "confirmation" ? (
                renderConfirmationDrawer()
              ) : null}
            </div>
          </section>
        </div>
      ) : null}
    </section>
  );
}
