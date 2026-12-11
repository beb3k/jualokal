import { MessagesLink } from "./messages-link";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  Check,
  Copy,
  ImageIcon,
  Layers,
  MapPin,
  Package,
  ShieldCheck,
  ShoppingBag,
  X,
} from "@/components/ui/animated-icons";

import { ListingQuestions } from "@/components/chat-panel";
import { PhotoUploader } from "@/components/photo-uploader";
import { JualokalLogo } from "@/components/jualokal-logo";
import { SellerAnchorMap } from "@/components/seller-anchor-map";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RupiahPriceInput } from "@/components/ui/rupiah-price-input";
import { Label } from "@/components/ui/label";
import { formatRupiah } from "@/format";
import { SELLER_MAP_ZOOM_STORAGE_KEY } from "@/lib/map-engine";
import {
  MAX_PHOTOS,
  thumbnailCropObjectPosition,
  type PhotoThumbnailCrops,
} from "@/photo-domain";
import type { MapPoint } from "@/map-points";
import {
  formatQuotaFullMessage,
  getSellerListingQuota,
  LISTING_SLOT_STATUSES,
  PAYOUT_PROVIDERS,
  SELLER_LISTING_CATEGORIES,
  SELLER_LISTING_CONDITIONS,
  type SellerListingCategory,
  type SellerListingCondition,
  type SellerListingItem,
  type SellerProfileState,
} from "@/seller-domain";
import type { MemberTier } from "@/trust";
import {
  changeSellerListingStatus,
  createSellerListing,
  editSellerListing,
  getSellerListings,
  saveSellerHomeAnchor,
  updateSellerPayoutDestination,
} from "@/utils/seller";

const NOMINATIM_TIMEOUT_MS = 6_000;

function formatCoordsFallback(point: MapPoint) {
  return `Coordinates ${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}`;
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

type SellerWorkspaceProps = {
  embeddedInShell?: boolean;
  publicIdentity: string;
  memberTier: MemberTier;
  differentPartnerCount: number;
  seller: SellerProfileState;
  initialListings: SellerListingItem[];
  activeOrderCount?: number;
  activeSellerOrderCount?: number;
  onSellerChange: (nextSeller: SellerProfileState) => void;
  onOpenBuyerMode?: () => void;
  onOpenOrders?: () => void;
  onOpenBuyerView?: () => void;
  onSignOut: () => Promise<void>;
  signingOut: boolean;
  signOutError: string | null;
};

type SellerPanel = "anchor" | "payout" | "listings" | null;

export function SellerWorkspace({
  embeddedInShell = false,
  publicIdentity,
  memberTier,
  seller,
  initialListings,
  activeOrderCount = 0,
  activeSellerOrderCount = 0,
  onSellerChange,
  onOpenBuyerMode,
  onOpenOrders,
  onOpenBuyerView,
  onSignOut,
  signingOut,
  signOutError,
}: SellerWorkspaceProps) {
  const [hydrated, setHydrated] = useState(false);
  const [activePanel, setActivePanel] = useState<SellerPanel>(
    seller.homeAnchor ? null : "anchor",
  );
  const [isChangingAnchor, setIsChangingAnchor] = useState(!seller.homeAnchor);
  const [draftAnchor, setDraftAnchor] = useState<MapPoint | null>(seller.homeAnchor);
  const [address, setAddress] = useState(seller.homeAnchorAddress ?? "");
  const [landmark, setLandmark] = useState(seller.homeAnchorLandmark ?? "");
  const [geocoding, setGeocoding] = useState(false);
  const [geocodeFallbackNotice, setGeocodeFallbackNotice] = useState<string | null>(null);
  const [copiedAddress, setCopiedAddress] = useState(false);
  const [savingLocation, setSavingLocation] = useState(false);
  const [locationMessage, setLocationMessage] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);
  const [mapToast, setMapToast] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);

  const [editingPayout, setEditingPayout] = useState(false);
  const [payoutProvider, setPayoutProvider] = useState("");
  const [payoutAccountNumber, setPayoutAccountNumber] = useState("");
  const [payoutAccountHolder, setPayoutAccountHolder] = useState("");
  const [savingPayout, setSavingPayout] = useState(false);
  const [payoutMessage, setPayoutMessage] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    setHydrated(true);
  }, []);

  useEffect(() => {
    setDraftAnchor(seller.homeAnchor);
    setAddress(seller.homeAnchorAddress ?? "");
    setLandmark(seller.homeAnchorLandmark ?? "");
    if (!seller.homeAnchor) {
      setIsChangingAnchor(true);
    }
  }, [seller]);

  useEffect(() => {
    if (activePanel !== "payout") closePayoutEditor();
  }, [activePanel]);

  const [listings, setListings] = useState<SellerListingItem[]>(initialListings);
  useEffect(() => {
    setListings(initialListings);
  }, [initialListings]);
  const [createFormOpen, setCreateFormOpen] = useState(false);
  const [editing, setEditing] = useState<SellerListingItem | null>(null);
  const [disclosure, setDisclosure] = useState("");
  const [specifications, setSpecifications] = useState("");
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState<SellerListingCategory>(SELLER_LISTING_CATEGORIES[0]);
  const [condition, setCondition] = useState<SellerListingCondition>(SELLER_LISTING_CONDITIONS[0]);
  const [description, setDescription] = useState("");
  const [priceInput, setPriceInput] = useState("");
  const [photoIds, setPhotoIds] = useState<string[]>([]);
  const [photoThumbnailCrops, setPhotoThumbnailCrops] = useState<PhotoThumbnailCrops>({});
  const [photoProcessing, setPhotoProcessing] = useState(false);
  const [submittingListing, setSubmittingListing] = useState(false);
  const [listingMessage, setListingMessage] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);

  const geocodeAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      geocodeAbortRef.current?.abort();
    };
  }, []);

  const maxQuota = getSellerListingQuota(memberTier);
  useEffect(() => {
    if (!activePanel && !isChangingAnchor) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        if (activePanel) {
          setActivePanel(null);
        } else if (isChangingAnchor && seller.homeAnchor) {
          setIsChangingAnchor(false);
          setDraftAnchor(seller.homeAnchor);
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activePanel, isChangingAnchor, seller.homeAnchor]);

  useEffect(() => {
    let current = true;
    async function refresh() {
      if (document.visibilityState !== "visible") return;
      try {
        const result = await getSellerListings();
        if (current) setListings(result);
      } catch { /* Keep the last successful list. Writes recheck the current state. */ }
    }
    const timer = window.setInterval(refresh, 15_000);
    window.addEventListener("focus", refresh);
    return () => { current = false; window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, []);

  const activeCount = listings.filter(item => LISTING_SLOT_STATUSES.includes(item.status)).length;
  const quotaReached = activeCount >= maxQuota;

  function togglePanel(panel: Exclude<SellerPanel, null>) {
    setActivePanel((current) => (current === panel ? null : panel));
  }

  function showMapToast(kind: "success" | "error", text: string) {
    setMapToast({ kind, text });
    window.setTimeout(() => {
      setMapToast((current) => (current?.text === text ? null : current));
    }, 4500);
  }

  async function persistHomeAnchor(
    point: MapPoint,
    resolvedAddress: string,
    landmarkText: string,
    fromMapPick: boolean,
  ) {
    const effectiveAddress = resolvedAddress.trim() || formatCoordsFallback(point);
    setSavingLocation(true);
    setLocationMessage(null);
    try {
      const result = await saveSellerHomeAnchor({
        data: {
          homeAnchor: point,
          address: effectiveAddress,
          landmark: landmarkText.trim() || null,
        },
      });
      if (!result.ok) {
        setDraftAnchor(seller.homeAnchor);
        setAddress(seller.homeAnchorAddress ?? "");
        setIsChangingAnchor(false);
        setLocationMessage({ kind: "error", text: result.message });
        if (fromMapPick) {
          showMapToast("error", result.message);
          setActivePanel("anchor");
        }
        return;
      }
      setAddress(result.seller.homeAnchorAddress ?? effectiveAddress);
      onSellerChange(result.seller);
      setIsChangingAnchor(false);
      const successText =
        "Home Anchor saved. Your exact location stays private — buyers only see an approximate Seller Discovery Marker within 1 km.";
      setLocationMessage({ kind: "success", text: successText });
      if (fromMapPick) {
        showMapToast("success", "Home Anchor updated and saved.");
      }
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : "Could not save Home Anchor. Check your connection and try again.";
      setDraftAnchor(seller.homeAnchor);
      setAddress(seller.homeAnchorAddress ?? "");
      setIsChangingAnchor(false);
      setLocationMessage({ kind: "error", text: msg });
      if (fromMapPick) {
        showMapToast("error", msg);
        setActivePanel("anchor");
      }
    } finally {
      setSavingLocation(false);
    }
  }

  function handleStartChangingAnchor() {
    setLocationMessage(null);
    setGeocodeFallbackNotice(null);
    setMapToast(null);
    setIsChangingAnchor(true);
    setActivePanel(null);
  }

  function handleCancelChangingAnchor() {
    geocodeAbortRef.current?.abort();
    geocodeAbortRef.current = null;
    setGeocoding(false);
    setIsChangingAnchor(false);
    setDraftAnchor(seller.homeAnchor);
    setAddress(seller.homeAnchorAddress ?? "");
  }

  function handleSearchSelect(point: MapPoint, resolvedAddress: string) {
    if (!isChangingAnchor) return;
    geocodeAbortRef.current?.abort();
    geocodeAbortRef.current = null;
    setGeocoding(false);
    setDraftAnchor(point);
    setAddress(resolvedAddress);
    setGeocodeFallbackNotice(null);
    setCopiedAddress(false);
    void persistHomeAnchor(point, resolvedAddress, landmark, true);
  }

  async function handlePickLocation(point: MapPoint) {
    if (!isChangingAnchor || savingLocation) return;
    setDraftAnchor(point);
    setLocationMessage(null);
    setGeocodeFallbackNotice(null);
    setCopiedAddress(false);

    geocodeAbortRef.current?.abort();
    const controller = new AbortController();
    geocodeAbortRef.current = controller;
    const timeoutId = window.setTimeout(() => controller.abort(), NOMINATIM_TIMEOUT_MS);

    setGeocoding(true);
    let resolvedLabel = formatCoordsFallback(point);
    try {
      const resolved = await reverseGeocodeNominatim(point, controller.signal);
      if (controller.signal.aborted) return;
      if (resolved) {
        resolvedLabel = resolved;
        setAddress(resolved);
      } else {
        setAddress(resolvedLabel);
        setGeocodeFallbackNotice(
          "Could not look up a street label from OpenStreetMap. Your pin coordinates were saved — you can edit the label here anytime.",
        );
      }
    } catch {
      if (controller.signal.aborted && geocodeAbortRef.current !== controller) return;
      setAddress(resolvedLabel);
      setGeocodeFallbackNotice(
        "OpenStreetMap reverse geocoding failed or timed out. Your pin coordinates were saved — you can edit the label here anytime.",
      );
    } finally {
      window.clearTimeout(timeoutId);
      if (geocodeAbortRef.current === controller) {
        setGeocoding(false);
      }
    }

    if (controller.signal.aborted) return;
    await persistHomeAnchor(point, resolvedLabel, landmark, true);
  }

  async function handleCopyAddress() {
    const textToCopy =
      address.trim() || (draftAnchor ? formatCoordsFallback(draftAnchor) : "");
    if (!textToCopy) return;
    try {
      await navigator.clipboard.writeText(textToCopy);
      setCopiedAddress(true);
      window.setTimeout(() => setCopiedAddress(false), 2000);
    } catch {
      setCopiedAddress(false);
    }
  }

  async function handleSaveLocation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLocationMessage(null);

    if (!draftAnchor) {
      setLocationMessage({
        kind: "error",
        text: "Click Change Home Anchor and pick a spot on the map first.",
      });
      return;
    }

    await persistHomeAnchor(draftAnchor, address, landmark, false);
  }

  function openForm(item: SellerListingItem | null) {
    setEditing(item);
    setTitle(item?.title ?? "");
    setCategory(item?.category ?? SELLER_LISTING_CATEGORIES[0]);
    setCondition(item?.condition ?? SELLER_LISTING_CONDITIONS[0]);
    setDescription(item?.description ?? "");
    setDisclosure(item?.disclosure ?? "");
    setSpecifications(item?.specifications ?? "");
    setPriceInput(item ? String(item.priceIdr) : "");
    setPhotoIds(item?.photoIds ?? []);
    setPhotoThumbnailCrops(item?.photoThumbnailCrops ?? {});
    setListingMessage(null);
    setCreateFormOpen(true);
  }

  function updateList(item: SellerListingItem) {
    setListings(current => {
      const remaining = current.filter(other => other.id !== item.id);
      return item.status === "removed" ? remaining : [...remaining, item].sort((a, b) => b.createdAtMs - a.createdAtMs);
    });
  }

  function openPayoutEditor() {
    setPayoutProvider(seller.payoutSummary?.provider ?? "");
    setPayoutAccountHolder(seller.payoutSummary?.accountHolderName ?? "");
    setPayoutAccountNumber("");
    setPayoutMessage(null);
    setEditingPayout(true);
  }

  function closePayoutEditor() {
    setEditingPayout(false);
    setPayoutAccountNumber("");
    setPayoutMessage(null);
  }

  async function handleSavePayout(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPayoutMessage(null);
    setSavingPayout(true);
    try {
      const result = await updateSellerPayoutDestination({
        data: {
          provider: payoutProvider.trim(),
          accountNumber: payoutAccountNumber.trim(),
          accountHolderName: payoutAccountHolder.trim(),
        },
      });
      if (!result.ok) {
        setPayoutMessage({ kind: "error", text: result.message });
        return;
      }
      onSellerChange(result.seller);
      closePayoutEditor();
      setPayoutMessage({
        kind: "success",
        text: "Payout destination updated. Only the masked summary is displayed.",
      });
    } catch (error) {
      setPayoutMessage({
        kind: "error",
        text:
          error instanceof Error
            ? error.message
            : "Could not update payout destination. Try again.",
      });
    } finally {
      setSavingPayout(false);
    }
  }

  async function handleCreateListing(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setListingMessage(null);
    setSubmittingListing(true);
    const fields = {
      title,
      category,
      condition,
      description,
      disclosure,
      specifications,
      priceIdr: Number(priceInput),
      photoIds,
      photoThumbnailCrops,
    };
    try {
      const result = editing
        ? await editSellerListing({ data: { ...fields, listingId: editing.id, revision: editing.revision } })
        : await createSellerListing({ data: fields });
      if (!result.ok) throw new Error(result.message);
      updateList(result.listing);
      setCreateFormOpen(false);
      setEditing(null);
      setListingMessage({ kind: "success", text: editing ? "Listing updated." : "Listing published." });
    } catch (error) {
      setListingMessage({ kind: "error", text: error instanceof Error ? error.message : "Could not save the listing." });
    } finally { setSubmittingListing(false); }
  }

  async function changeStatus(item: SellerListingItem, action: "pause" | "reactivate" | "delete") {
    if (action === "delete" && !window.confirm(`Delete “${item.title}”?`)) return;
    setSubmittingListing(true);
    try {
      const result = await changeSellerListingStatus({ data: { listingId: item.id, revision: item.revision, action } });
      if (!result.ok) throw new Error(result.message);
      updateList(result.listing);
      if (editing?.id === item.id) setCreateFormOpen(false);
      setListingMessage({ kind: "success", text: action === "delete" ? "Listing deleted." : "Listing status updated." });
    } catch (error) {
      setListingMessage({ kind: "error", text: error instanceof Error ? error.message : "Could not update the listing." });
    } finally { setSubmittingListing(false); }
  }

  return (
    <div className="seller-workspace-shell seller-workspace-shell--full">
      <header
        className={
          embeddedInShell
            ? "seller-ws-header seller-ws-header--embedded seller-ws-header--woodbu"
            : "seller-ws-header seller-ws-header--woodbu"
        }
      >
        <div className="seller-ws-header-start">
          {embeddedInShell ? null : (
            <div className="brand">
              <JualokalLogo />
            </div>
          )}
          <span className="seller-ws-badge">Seller Workspace</span>
        </div>

        <nav aria-label="Seller workspace panels" className="seller-woodbu-nav">
          <button
            aria-controls="seller-drawer-anchor"
            aria-expanded={activePanel === "anchor"}
            className={
              activePanel === "anchor"
                ? "seller-woodbu-nav-link is-active"
                : "seller-woodbu-nav-link"
            }
            onClick={() => togglePanel("anchor")}
            type="button"
          >
            <span aria-hidden="true" className="jl-woodbu-dot" />
            <span className="jl-woodbu-link-text">Home Anchor</span>
          </button>

          <button
            aria-controls="seller-drawer-payout"
            aria-expanded={activePanel === "payout"}
            className={
              activePanel === "payout"
                ? "seller-woodbu-nav-link is-active"
                : "seller-woodbu-nav-link"
            }
            onClick={() => togglePanel("payout")}
            type="button"
          >
            <span aria-hidden="true" className="jl-woodbu-dot" />
            <span className="jl-woodbu-link-text">Payout Destination</span>
          </button>

          <button
            aria-controls="seller-drawer-listings"
            aria-expanded={activePanel === "listings"}
            className={
              activePanel === "listings"
                ? "seller-woodbu-pill-btn is-active"
                : "seller-woodbu-pill-btn"
            }
            onClick={() => togglePanel("listings")}
            type="button"
          >
            <Layers aria-hidden="true" className="size-4" />
            <span>My Listings</span>
            <span className="seller-woodbu-pill-count">{listings.length}</span>
          </button>
        </nav>

        <div className="seller-ws-header-end">
          {embeddedInShell ? (
            <span className="seller-ws-identity">{publicIdentity}</span>
          ) : (
            <>
              <MessagesLink />
              {onOpenOrders ? (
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
              ) : null}
              {onOpenBuyerMode ? (
                <button
                  className="button button-compact button-outline"
                  onClick={onOpenBuyerMode}
                  type="button"
                >
                  <ShoppingBag aria-hidden="true" className="size-4" />
                  Buyer mode
                </button>
              ) : null}
              {onOpenBuyerView ? (
                <button
                  className="button button-compact button-outline"
                  onClick={onOpenBuyerView}
                  type="button"
                >
                  Member profile
                </button>
              ) : null}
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

      <main aria-label="Seller Map Workspace" className="seller-workspace-main seller-map-full-main">
        {/* Full-width Home Anchor map (read-only until Change Home Anchor is activated) */}
        <SellerAnchorMap
          hintText={
            isChangingAnchor
              ? savingLocation || geocoding
                ? "Saving your new private Home Anchor…"
                : "Click a new location on the map or search a place — saves immediately"
              : "Private Home Anchor set · Open Home Anchor and click Change Home Anchor to move it"
          }
          homeAnchor={draftAnchor}
          interactive={isChangingAnchor}
          onPickLocation={handlePickLocation}
          onSearchSelect={handleSearchSelect}
          zoomStorageKey={SELLER_MAP_ZOOM_STORAGE_KEY}
        />

        {isChangingAnchor && activePanel === null ? (
          <div className="seller-anchor-picking-banner" role="status">
            <span aria-hidden="true" className="seller-anchor-picking-banner-dot" />
            <span>
              {savingLocation || geocoding
                ? "Saving your new Home Anchor…"
                : "Click anywhere on the map or search a place to save your new Home Anchor."}
            </span>
            {seller.homeAnchor && !savingLocation ? (
              <button
                className="seller-anchor-picking-cancel"
                onClick={handleCancelChangingAnchor}
                type="button"
              >
                Cancel
              </button>
            ) : null}
          </div>
        ) : null}

        {!isChangingAnchor && mapToast ? (
          <div
            className={`seller-anchor-toast${mapToast.kind === "error" ? " is-error" : ""}`}
            role={mapToast.kind === "error" ? "alert" : "status"}
          >
            <span>{mapToast.text}</span>
          </div>
        ) : null}

        {/* Independent Woodbu Slide-Over Drawers */}
        {activePanel === "anchor" ? (
          <div className="seller-drawer-layer seller-drawer-layer--passthrough">
            <section
              aria-label="Home Anchor"
              className="seller-woodbu-drawer seller-woodbu-drawer--anchor"
              id="seller-drawer-anchor"
            >
              <div className="seller-woodbu-drawer-head">
                <div className="seller-woodbu-drawer-heading">
                  <p className="eyebrow">Private to your account · Home Anchor</p>
                  <div className="seller-woodbu-drawer-title-row">
                    <h1>Set your Home Anchor</h1>
                    <span
                      className={
                        seller.publicLocation ? "status-pill status-success" : "status-pill"
                      }
                    >
                      {seller.publicLocation ? "Saved" : "Not set"}
                    </span>
                  </div>
                </div>
                <button
                  aria-label="Close Home Anchor panel"
                  className="seller-woodbu-close-btn"
                  onClick={() => setActivePanel(null)}
                  title="Close panel"
                  type="button"
                >
                  <X aria-hidden="true" className="size-4" />
                </button>
              </div>

              <div className="seller-woodbu-drawer-body">
                {activeSellerOrderCount > 0 ? (
                  <p className="seller-warning-text" role="status">
                    Home Anchor is locked while you have {activeSellerOrderCount} active paid{" "}
                    {activeSellerOrderCount === 1 ? "order" : "orders"}. Complete or resolve active
                    orders before moving your Home Anchor.
                  </p>
                ) : null}

                <form className="seller-location-form" onSubmit={handleSaveLocation}>
                  <div className="seller-field-group">
                    <div className="seller-field-header">
                      <Label htmlFor="seller-address">
                        <MapPin aria-hidden="true" className="seller-inline-icon" /> Location label /
                        address
                      </Label>
                      <button
                        className="seller-copy-btn"
                        disabled={!address.trim() && !draftAnchor}
                        onClick={handleCopyAddress}
                        type="button"
                      >
                        {copiedAddress ? (
                          <>
                            <Check aria-hidden="true" className="seller-inline-icon" /> Copied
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
                      id="seller-address"
                      onChange={(event) => setAddress(event.target.value)}
                      placeholder={
                        geocoding
                          ? "Looking up location label from OpenStreetMap…"
                          : "Click the map to fill this automatically, or type a location label manually"
                      }
                      rows={2}
                      value={address}
                    />
                    {geocoding ? (
                      <p className="seller-helper-text" role="status">
                        Looking up location label from OpenStreetMap…
                      </p>
                    ) : null}
                    {geocodeFallbackNotice ? (
                      <p className="seller-warning-text" role="status">
                        {geocodeFallbackNotice}
                      </p>
                    ) : null}
                    {draftAnchor ? (
                      <p className="seller-coords-meta">
                        Private Home Anchor pin: {draftAnchor.lat.toFixed(5)},{" "}
                        {draftAnchor.lng.toFixed(5)}
                      </p>
                    ) : null}
                  </div>

                  <div className="seller-field-group">
                    <Label htmlFor="seller-landmark">Landmark note (optional)</Label>
                    <Input
                      id="seller-landmark"
                      maxLength={200}
                      onChange={(event) => setLandmark(event.target.value)}
                      placeholder="e.g. Near convenience store gate"
                      value={landmark}
                    />
                  </div>

                  <div className="seller-privacy-banner">
                    <ShieldCheck aria-hidden="true" className="seller-inline-icon" />
                    <p>
                      Your exact Home Anchor stays in a server-only private record. Buyers only see an
                      approximate Seller Discovery Marker within 1 km.
                    </p>
                  </div>

                  {locationMessage ? (
                    <p
                      className={
                        locationMessage.kind === "error"
                          ? "seller-feedback-error"
                          : "seller-feedback-success"
                      }
                      role={locationMessage.kind === "error" ? "alert" : "status"}
                    >
                      {locationMessage.text}
                    </p>
                  ) : null}

                  <div className="seller-anchor-actions">
                    <Button
                      className="w-full"
                      disabled={!hydrated || savingLocation || activeSellerOrderCount > 0}
                      onClick={handleStartChangingAnchor}
                      type="button"
                    >
                      <MapPin aria-hidden="true" className="size-4" />
                      {savingLocation
                        ? "Saving Home Anchor…"
                        : isChangingAnchor
                          ? "Pick new location on map"
                          : "Change Home Anchor"}
                    </Button>
                    {(address.trim() !== (seller.homeAnchorAddress ?? "").trim() ||
                      landmark.trim() !== (seller.homeAnchorLandmark ?? "").trim()) &&
                    draftAnchor ? (
                      <Button
                        className="w-full mt-2"
                        disabled={!hydrated || savingLocation}
                        type="submit"
                        variant="outline"
                      >
                        {savingLocation ? "Saving details…" : "Save label & landmark"}
                      </Button>
                    ) : null}
                  </div>
                </form>
              </div>
            </section>
          </div>
        ) : null}

        {activePanel === "payout" ? (
          <div className="seller-drawer-layer">
            <div
              aria-hidden="true"
              className="seller-woodbu-backdrop"
              onClick={() => setActivePanel(null)}
            />
            <section
              aria-label="Payout Destination"
              className="seller-woodbu-drawer"
              id="seller-drawer-payout"
            >
              <div className="seller-woodbu-drawer-head">
                <div className="seller-woodbu-drawer-heading">
                  <p className="eyebrow">Private to your account · Editable anytime</p>
                  <div className="seller-woodbu-drawer-title-row">
                    <h2>Payout Destination</h2>
                    <span
                      className={
                        seller.payoutSummary ? "status-pill status-success" : "status-pill"
                      }
                    >
                      {seller.payoutSummary ? "Saved" : "Not set"}
                    </span>
                  </div>
                </div>
                <button
                  aria-label="Close Payout Destination panel"
                  className="seller-woodbu-close-btn"
                  onClick={() => setActivePanel(null)}
                  title="Close panel"
                  type="button"
                >
                  <X aria-hidden="true" className="size-4" />
                </button>
              </div>

              <div className="seller-woodbu-drawer-body">
                {seller.payoutSummary ? (
                  <div className="seller-privacy-banner">
                    <ShieldCheck aria-hidden="true" className="seller-inline-icon" />
                    <p>
                      Current destination:{" "}
                      <strong>
                        {seller.payoutSummary.provider} · {seller.payoutSummary.maskedAccountNumber}{" "}
                        · {seller.payoutSummary.accountHolderName}
                      </strong>
                      . Full account numbers are never shown back in the browser.
                    </p>
                  </div>
                ) : null}

                {editingPayout ? (
                  <form className="seller-location-form" onSubmit={handleSavePayout}>
                    <div className="seller-field-group">
                      <Label htmlFor="seller-payout-provider">Bank or e-wallet</Label>
                      <Input
                        autoFocus
                        id="seller-payout-provider"
                        list="seller-payout-providers"
                        maxLength={60}
                        minLength={2}
                        onChange={(event) => setPayoutProvider(event.target.value)}
                        placeholder="e.g. BCA, Mandiri, GoPay, OVO"
                        required
                        value={payoutProvider}
                      />
                      <datalist id="seller-payout-providers">
                        {PAYOUT_PROVIDERS.map((provider) => (
                          <option key={provider} value={provider} />
                        ))}
                      </datalist>
                    </div>

                    <div className="seller-field-group">
                      <Label htmlFor="seller-payout-number">Account or e-wallet number</Label>
                      <Input
                        autoComplete="off"
                        id="seller-payout-number"
                        inputMode="numeric"
                        maxLength={32}
                        minLength={6}
                        onChange={(event) => setPayoutAccountNumber(event.target.value)}
                        placeholder="Enter new full account or e-wallet number"
                        required
                        value={payoutAccountNumber}
                      />
                    </div>

                    <div className="seller-field-group">
                      <Label htmlFor="seller-payout-holder">Account holder name</Label>
                      <Input
                        id="seller-payout-holder"
                        maxLength={100}
                        minLength={2}
                        onChange={(event) => setPayoutAccountHolder(event.target.value)}
                        placeholder="Full name on the bank or e-wallet account"
                        required
                        value={payoutAccountHolder}
                      />
                    </div>

                    <div className="flex flex-wrap gap-2">
                      <Button
                        disabled={savingPayout}
                        onClick={closePayoutEditor}
                        type="button"
                        variant="outline"
                      >
                        Cancel
                      </Button>
                      <Button disabled={!hydrated || savingPayout} type="submit">
                        {savingPayout ? "Saving payout destination…" : "Save payout destination"}
                      </Button>
                    </div>
                  </form>
                ) : (
                  <Button
                    autoFocus
                    disabled={savingPayout}
                    onClick={openPayoutEditor}
                    type="button"
                    variant="outline"
                  >
                    {seller.payoutSummary ? "Edit payout destination" : "Add payout destination"}
                  </Button>
                )}

                {payoutMessage ? (
                  <p
                    className={
                      payoutMessage.kind === "error"
                        ? "seller-feedback-error"
                        : "seller-feedback-success"
                    }
                    role={payoutMessage.kind === "error" ? "alert" : "status"}
                  >
                    {payoutMessage.text}
                  </p>
                ) : null}
              </div>
            </section>
          </div>
        ) : null}

        {activePanel === "listings" ? (
          <div className="seller-drawer-layer">
            <div
              aria-hidden="true"
              className="seller-woodbu-backdrop"
              onClick={() => setActivePanel(null)}
            />
            <section
              aria-label="My Listings"
              className="seller-woodbu-drawer seller-woodbu-drawer--wide"
              id="seller-drawer-listings"
            >
              <div className="seller-woodbu-drawer-head">
                <div className="seller-woodbu-drawer-heading">
                  <p className="eyebrow">
                    Seller Inventory · {activeCount}/{maxQuota} active
                  </p>
                  <h2>My Listings</h2>
                </div>
                <div className="seller-woodbu-drawer-head-actions">
                  <Button
                    disabled={
                      (!createFormOpen && quotaReached) || photoProcessing || submittingListing
                    }
                    onClick={() => (createFormOpen ? setCreateFormOpen(false) : openForm(null))}
                    size="sm"
                    type="button"
                  >
                    {createFormOpen ? "Close form" : "Create listing"}
                  </Button>
                  <button
                    aria-label="Close My Listings panel"
                    className="seller-woodbu-close-btn"
                    onClick={() => setActivePanel(null)}
                    title="Close panel"
                    type="button"
                  >
                    <X aria-hidden="true" className="size-4" />
                  </button>
                </div>
              </div>

              <div className="seller-woodbu-drawer-body">
                {quotaReached ? (
                  <div className="seller-quota-alert" role="status">
                    {formatQuotaFullMessage(memberTier)}
                  </div>
                ) : null}

                {listingMessage ? (
                  <p
                    className={
                      listingMessage.kind === "error"
                        ? "seller-feedback-error"
                        : "seller-feedback-success"
                    }
                    role={listingMessage.kind === "error" ? "alert" : "status"}
                  >
                    {listingMessage.text}
                  </p>
                ) : null}

                {createFormOpen ? (
                  <form className="seller-create-form" onSubmit={handleCreateListing}>
                    <h3>{editing ? "Edit listing" : "Create listing"}</h3>
                    {!seller.publicLocation ? (
                      <p className="seller-warning-text" role="status">
                        Save your private Home Anchor pin before publishing so buyers only see an
                        approximate Seller Discovery Marker.
                      </p>
                    ) : null}

                    <div className="seller-field-group">
                      <Label htmlFor="listing-title">Listing title</Label>
                      <Input
                        id="listing-title"
                        maxLength={100}
                        minLength={3}
                        onChange={(event) => setTitle(event.target.value)}
                        placeholder="e.g. Olympus Trip 35 camera"
                        required
                        value={title}
                      />
                    </div>

                    <div className="seller-form-grid-2">
                      <div className="seller-field-group">
                        <Label htmlFor="listing-category">Category</Label>
                        <select
                          className="seller-select"
                          id="listing-category"
                          onChange={(event) =>
                            setCategory(event.target.value as SellerListingCategory)
                          }
                          value={category}
                        >
                          {SELLER_LISTING_CATEGORIES.map((itemCategory) => (
                            <option key={itemCategory} value={itemCategory}>
                              {itemCategory}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="seller-field-group">
                        <Label htmlFor="listing-condition">Condition grade</Label>
                        <select
                          className="seller-select"
                          id="listing-condition"
                          onChange={(event) =>
                            setCondition(event.target.value as SellerListingCondition)
                          }
                          value={condition}
                        >
                          {SELLER_LISTING_CONDITIONS.map((itemCondition) => (
                            <option key={itemCondition} value={itemCondition}>
                              {itemCondition}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="seller-field-group">
                      <Label htmlFor="listing-price">Price (Rp)</Label>
                      <RupiahPriceInput
                        id="listing-price"
                        onDigitsChange={setPriceInput}
                        pattern={String.raw`[1-9][0-9]{0,2}(\.[0-9]{3})+`}
                        placeholder="e.g. 150.000"
                        required
                        title="Enter at least Rp 1.000."
                        digits={priceInput}
                      />
                    </div>

                    <div className="seller-field-group">
                      <Label htmlFor="listing-description">Description</Label>
                      <textarea
                        className="seller-textarea"
                        id="listing-description"
                        maxLength={1000}
                        minLength={5}
                        onChange={(event) => setDescription(event.target.value)}
                        placeholder="Describe the item and what is included."
                        required
                        rows={3}
                        value={description}
                      />
                    </div>

                    <div className="seller-field-group">
                      <Label htmlFor="listing-disclosure">Condition disclosure</Label>
                      <textarea
                        className="seller-textarea"
                        id="listing-disclosure"
                        maxLength={1000}
                        onChange={(event) => setDisclosure(event.target.value)}
                        placeholder="Describe every known defect, or state that there are none."
                        required
                        rows={3}
                        value={disclosure}
                      />
                    </div>
                    <div className="seller-field-group">
                      <Label htmlFor="listing-specs">
                        Measurements and specifications (optional)
                      </Label>
                      <textarea
                        className="seller-textarea"
                        id="listing-specs"
                        maxLength={1000}
                        onChange={(event) => setSpecifications(event.target.value)}
                        rows={2}
                        value={specifications}
                      />
                    </div>
                    <PhotoUploader
                      disabled={submittingListing}
                      ids={photoIds}
                      key={editing?.id ?? "new"}
                      listing={editing}
                      onBusy={setPhotoProcessing}
                      onChange={setPhotoIds}
                      onThumbnailCropsChange={setPhotoThumbnailCrops}
                      purpose="listing"
                      thumbnailCrops={photoThumbnailCrops}
                    />

                    <div className="seller-form-actions">
                      <Button
                        disabled={
                          submittingListing ||
                          photoProcessing ||
                          !photoIds.length ||
                          photoIds.length > MAX_PHOTOS ||
                          (!editing && quotaReached)
                        }
                        type="submit"
                      >
                        {submittingListing
                          ? "Saving…"
                          : editing
                            ? "Save changes"
                            : "Publish listing"}
                      </Button>
                      <Button
                        disabled={photoProcessing || submittingListing}
                        onClick={() => setCreateFormOpen(false)}
                        type="button"
                        variant="outline"
                      >
                        Cancel
                      </Button>
                    </div>
                  </form>
                ) : null}

                {listings.length === 0 ? (
                  <div className="seller-empty-listings">
                    <p>Your listings will appear here after you publish.</p>
                  </div>
                ) : (
                  <ul className="seller-listings-grid seller-woodbu-listings">
                    {listings.map((item) => (
                      <li className="seller-listing-card" key={item.id}>
                        <div className="seller-listing-thumb">
                          {item.photoDataUrl ? (
                            <img
                              alt={`Photo of ${item.title}`}
                              src={item.photoDataUrl}
                              style={
                                thumbnailCropObjectPosition(
                                  item.photoThumbnailCrops?.[item.photoIds[0] ?? ""],
                                )
                                  ? {
                                      objectPosition: thumbnailCropObjectPosition(
                                        item.photoThumbnailCrops?.[item.photoIds[0] ?? ""],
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
                          <p className="seller-listing-price">{formatRupiah(item.priceIdr)}</p>
                          <p className="seller-listing-desc">{item.description}</p>
                          <p className="seller-listing-status-line">
                            {item.status === "reserved"
                              ? "Paid order"
                              : item.status === "hold" || item.holdUntil > Date.now()
                                ? "Checkout hold"
                                : item.status === "active"
                                  ? "Active"
                                  : item.status === "paused"
                                    ? "Paused"
                                    : "Sold"}
                          </p>
                          <ListingQuestions listingId={item.id} />
                          <p className="seller-listing-date">
                            First published{" "}
                            <time dateTime={new Date(item.createdAtMs).toISOString()}>
                              {new Date(item.createdAtMs).toLocaleDateString("en-GB")}
                            </time>
                          </p>
                          {(item.status === "active" || item.status === "paused") &&
                          item.holdUntil <= Date.now() ? (
                            <div className="seller-form-actions">
                              <Button
                                disabled={submittingListing || photoProcessing}
                                onClick={() => openForm(item)}
                                size="sm"
                                type="button"
                                variant="outline"
                              >
                                Edit
                              </Button>
                              <Button
                                disabled={
                                  submittingListing ||
                                  photoProcessing ||
                                  (item.status === "paused" && quotaReached)
                                }
                                onClick={() =>
                                  void changeStatus(
                                    item,
                                    item.status === "active" ? "pause" : "reactivate",
                                  )
                                }
                                size="sm"
                                type="button"
                                variant="outline"
                              >
                                {item.status === "active" ? "Pause" : "Reactivate"}
                              </Button>
                              <Button
                                disabled={submittingListing || photoProcessing}
                                onClick={() => void changeStatus(item, "delete")}
                                size="sm"
                                type="button"
                                variant="outline"
                              >
                                Delete
                              </Button>
                            </div>
                          ) : (
                            <p className="seller-helper-text">Listing changes are locked.</p>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          </div>
        ) : null}
      </main>
    </div>
  );
}
