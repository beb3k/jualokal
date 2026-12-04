import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Camera, Check, Copy, ImageIcon, MapPin, Package, ShieldCheck, ShoppingBag } from "lucide-react";

import { SellerAnchorMap } from "@/components/seller-anchor-map";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatRupiah } from "@/format";
import type { MapPoint } from "@/map-points";
import {
  formatQuotaFullMessage,
  getSellerListingQuota,
  isValidListingPhotoDataUrl,
  PAYOUT_PROVIDERS,
  SELLER_LISTING_CATEGORIES,
  SELLER_LISTING_CONDITIONS,
  type SellerListingCategory,
  type SellerListingCondition,
  type SellerListingItem,
  type SellerProfileState,
} from "@/seller-domain";
import {
  TRUSTED_MEMBER_PARTNER_TARGET,
  formatMemberTierLabel,
  type MemberTier,
} from "@/trust";
import {
  createSellerListing,
  saveSellerHomeAnchor,
  updateSellerPayoutDestination,
} from "@/utils/seller";

const NOMINATIM_TIMEOUT_MS = 6_000;
const PHOTO_MAX_WIDTH = 800;
const PHOTO_QUALITY = 0.75;

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read image file."));
    };
    image.src = url;
  });
}

// Storage emulator is not configured, so photos are compressed in the browser and
// stored as a small data URL on the listing document.
async function compressListingPhoto(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("Choose an image file (JPG, PNG, or WebP).");
  const image = await loadImage(file);
  const scale = Math.min(1, PHOTO_MAX_WIDTH / image.naturalWidth);
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser cannot process images.");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);

  let dataUrl = canvas.toDataURL("image/webp", PHOTO_QUALITY);
  if (!dataUrl.startsWith("data:image/webp")) {
    dataUrl = canvas.toDataURL("image/jpeg", PHOTO_QUALITY);
  }
  if (!isValidListingPhotoDataUrl(dataUrl)) {
    dataUrl = canvas.toDataURL("image/jpeg", 0.55);
  }
  if (!isValidListingPhotoDataUrl(dataUrl)) {
    throw new Error("Photo is still too large after compression. Choose a smaller image.");
  }
  return dataUrl;
}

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

export function SellerWorkspace({
  publicIdentity,
  memberTier,
  differentPartnerCount,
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

  const [payoutProvider, setPayoutProvider] = useState(seller.payoutSummary?.provider ?? "");
  const [payoutAccountNumber, setPayoutAccountNumber] = useState("");
  const [payoutAccountHolder, setPayoutAccountHolder] = useState(
    seller.payoutSummary?.accountHolderName ?? "",
  );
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
    setPayoutProvider(seller.payoutSummary?.provider ?? "");
    setPayoutAccountHolder(seller.payoutSummary?.accountHolderName ?? "");
  }, [seller]);

  const [listings, setListings] = useState<SellerListingItem[]>(initialListings);
  useEffect(() => {
    setListings(initialListings);
  }, [initialListings]);
  const [createFormOpen, setCreateFormOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState<SellerListingCategory>(SELLER_LISTING_CATEGORIES[0]);
  const [condition, setCondition] = useState<SellerListingCondition>(SELLER_LISTING_CONDITIONS[0]);
  const [description, setDescription] = useState("");
  const [priceInput, setPriceInput] = useState("");
  const [photoDataUrl, setPhotoDataUrl] = useState<string | null>(null);
  const [photoProcessing, setPhotoProcessing] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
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
  const tierLabel = formatMemberTierLabel(memberTier);
  const activeCount = listings.length;
  const quotaReached = activeCount >= maxQuota;
  const quotaPercent = Math.min(100, Math.round((activeCount / maxQuota) * 100));

  function handleSearchSelect(point: MapPoint, resolvedAddress: string) {
    geocodeAbortRef.current?.abort();
    geocodeAbortRef.current = null;
    setGeocoding(false);
    setDraftAnchor(point);
    setAddress(resolvedAddress);
    setGeocodeFallbackNotice(null);
    setLocationMessage(null);
    setCopiedAddress(false);
  }

  async function handlePhotoChange(file: File | undefined) {
    setPhotoError(null);
    if (!file) return;
    setPhotoProcessing(true);
    try {
      setPhotoDataUrl(await compressListingPhoto(file));
    } catch (error) {
      setPhotoDataUrl(null);
      setPhotoError(error instanceof Error ? error.message : "Could not process photo.");
    } finally {
      setPhotoProcessing(false);
      if (photoInputRef.current) photoInputRef.current.value = "";
    }
  }

  async function handlePickLocation(point: MapPoint) {
    setDraftAnchor(point);
    setLocationMessage(null);
    setGeocodeFallbackNotice(null);
    setCopiedAddress(false);

    geocodeAbortRef.current?.abort();
    const controller = new AbortController();
    geocodeAbortRef.current = controller;
    const timeoutId = window.setTimeout(() => controller.abort(), NOMINATIM_TIMEOUT_MS);

    setGeocoding(true);
    try {
      const resolved = await reverseGeocodeNominatim(point, controller.signal);
      if (controller.signal.aborted) return;
      if (resolved) {
        setAddress(resolved);
      } else {
        setAddress(formatCoordsFallback(point));
        setGeocodeFallbackNotice(
          "Could not look up a street label from OpenStreetMap. Your pin coordinates are saved — edit the label manually and click Save Home Anchor.",
        );
      }
    } catch {
      if (controller.signal.aborted && geocodeAbortRef.current !== controller) return;
      setAddress(formatCoordsFallback(point));
      setGeocodeFallbackNotice(
        "OpenStreetMap reverse geocoding failed or timed out. Your pin coordinates are still recorded — edit the label manually and click Save Home Anchor.",
      );
    } finally {
      window.clearTimeout(timeoutId);
      if (geocodeAbortRef.current === controller) {
        setGeocoding(false);
      }
    }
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
        text: "Click the map to place your private Home Anchor pin first.",
      });
      return;
    }

    const effectiveAddress = address.trim() || formatCoordsFallback(draftAnchor);
    setSavingLocation(true);
    try {
      const result = await saveSellerHomeAnchor({
        data: {
          homeAnchor: draftAnchor,
          address: effectiveAddress,
          landmark: landmark.trim() || null,
        },
      });
      if (!result.ok) {
        setLocationMessage({ kind: "error", text: result.message });
        return;
      }
      setAddress(result.seller.homeAnchorAddress ?? effectiveAddress);
      onSellerChange(result.seller);
      setLocationMessage({
        kind: "success",
        text: "Home Anchor saved. Your exact location stays private — buyers only see an approximate Seller Discovery Marker within 1 km.",
      });
    } catch (error) {
      setLocationMessage({
        kind: "error",
        text:
          error instanceof Error
            ? error.message
            : "Could not save Home Anchor. Check your connection and try again.",
      });
    } finally {
      setSavingLocation(false);
    }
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
      setPayoutAccountNumber("");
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

    if (quotaReached) {
      setListingMessage({ kind: "error", text: formatQuotaFullMessage(memberTier) });
      return;
    }

    if (!seller.publicLocation) {
      setListingMessage({
        kind: "error",
        text: "Place your Home Anchor pin and click Save Home Anchor before adding a listing.",
      });
      return;
    }

    const numericPrice = Number(priceInput.replace(/[^\d]/g, ""));
    if (!Number.isFinite(numericPrice) || numericPrice < 1000) {
      setListingMessage({
        kind: "error",
        text: "Enter a minimum price of Rp 1,000.",
      });
      return;
    }

    setSubmittingListing(true);
    try {
      const result = await createSellerListing({
        data: {
          title,
          category,
          condition,
          description,
          priceIdr: numericPrice,
          photoDataUrl,
        },
      });
      if (!result.ok) {
        setListingMessage({ kind: "error", text: result.message });
        return;
      }
      setListings((current) => [result.listing, ...current]);
      setTitle("");
      setDescription("");
      setPriceInput("");
      setPhotoDataUrl(null);
      setPhotoError(null);
      setCreateFormOpen(false);
      setListingMessage({
        kind: "success",
        text: `"${result.listing.title}" is now listed with an approximate Seller Discovery Marker.`,
      });
    } catch {
      setListingMessage({
        kind: "error",
        text: "Could not save listing. Try again.",
      });
    } finally {
      setSubmittingListing(false);
    }
  }

  return (
    <div className="seller-workspace-shell">
      <header className="seller-ws-header">
        <div className="seller-ws-header-start">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true">
              J
            </span>
            <span>jualokal</span>
          </div>
          <span className="seller-ws-badge">Seller Workspace</span>
        </div>
        <div className="seller-ws-header-end">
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
              Buyer Mode
            </button>
          ) : null}
          {onOpenBuyerView ? (
            <button
              className="button button-compact button-outline"
              onClick={onOpenBuyerView}
              type="button"
            >
              Member Dashboard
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
        </div>
        {signOutError ? (
          <p className="seller-ws-header-alert" role="alert">
            {signOutError}
          </p>
        ) : null}
      </header>

      <main aria-label="Seller Map Workspace" className="seller-workspace-main">
        {/* Map: top on mobile, sticky left column on desktop */}
        <SellerAnchorMap
          homeAnchor={draftAnchor}
          onPickLocation={handlePickLocation}
          onSearchSelect={handleSearchSelect}
        />

        {/* Panels: below the map on mobile, scrollable right column on desktop */}
        <div className="seller-workspace-panel">
          {/* 1. Private Home Anchor Panel */}
          <section aria-label="Home Anchor" className="seller-panel-card">
            <div className="seller-panel-heading">
              <div>
                <p className="eyebrow">Private to your account · Home Anchor</p>
                <h1>Set your Home Anchor</h1>
              </div>
              <span
                className={
                  seller.publicLocation ? "status-pill status-success" : "status-pill"
                }
              >
                {seller.publicLocation ? "Saved" : "Not set"}
              </span>
            </div>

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

              <Button
                className="w-full sm:w-auto"
                disabled={!hydrated || !draftAnchor || savingLocation}
                type="submit"
              >
                {savingLocation ? "Saving Home Anchor…" : "Save Home Anchor"}
              </Button>
            </form>
          </section>

          {/* 2. Private Payout Destination Panel */}
          <section aria-label="Payout Destination" className="seller-panel-card">
            <div className="seller-panel-heading">
              <div>
                <p className="eyebrow">Private to your account · Editable anytime</p>
                <h2>Payout Destination</h2>
              </div>
              <span
                className={
                  seller.payoutSummary ? "status-pill status-success" : "status-pill"
                }
              >
                {seller.payoutSummary ? "Saved" : "Not set"}
              </span>
            </div>

            {seller.payoutSummary ? (
              <div className="seller-privacy-banner">
                <ShieldCheck aria-hidden="true" className="seller-inline-icon" />
                <p>
                  Current destination:{" "}
                  <strong>
                    {seller.payoutSummary.provider} · {seller.payoutSummary.maskedAccountNumber} ·{" "}
                    {seller.payoutSummary.accountHolderName}
                  </strong>
                  . Full account numbers are never shown back in the browser.
                </p>
              </div>
            ) : null}

            <form className="seller-location-form" onSubmit={handleSavePayout}>
              <div className="seller-field-group">
                <Label htmlFor="seller-payout-provider">Bank or e-wallet</Label>
                <Input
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

              <Button
                className="w-full sm:w-auto"
                disabled={!hydrated || savingPayout}
                type="submit"
              >
                {savingPayout ? "Saving payout destination…" : "Save payout destination"}
              </Button>
            </form>
          </section>

          {/* 3. Member Tier & Listing Quota Panel */}
          <section aria-label="Member Tier and Listing Quota" className="seller-panel-card">
            <div className="seller-quota-header">
              <div>
                <p className="eyebrow">Member Tier & Active Listing Quota</p>
                <h2 className="seller-quota-title">
                  {tierLabel} · {activeCount}/{maxQuota} listings
                </h2>
              </div>
              <Badge
                className={
                  quotaReached ? "bg-destructive/15 text-destructive" : undefined
                }
              >
                {quotaReached ? "Quota full" : `${maxQuota - activeCount} slots remaining`}
              </Badge>
            </div>

            <div
              aria-label={`Quota used ${activeCount} of ${maxQuota} active listings`}
              aria-valuemax={maxQuota}
              aria-valuemin={0}
              aria-valuenow={activeCount}
              className="seller-quota-track"
              role="progressbar"
            >
              <div
                className={
                  quotaReached ? "seller-quota-fill is-full" : "seller-quota-fill"
                }
                style={{ width: `${quotaPercent}%` }}
              />
            </div>

            <p className="seller-helper-text">
              Completed transaction partners:{" "}
              <strong>{differentPartnerCount}</strong>
              {memberTier === "basic"
                ? " · Complete Identity Verification to become a Verified Member (up to 5 active listings)."
                : memberTier === "verified"
                  ? ` · Complete ${TRUSTED_MEMBER_PARTNER_TARGET} clean handovers with ${TRUSTED_MEMBER_PARTNER_TARGET} different partners to become a Trusted Member (up to 10 active listings).`
                  : " · You are at Trusted Member (up to 10 active listings)."}
            </p>

            {quotaReached ? (
              <div className="seller-quota-alert" role="status">
                {formatQuotaFullMessage(memberTier)}
              </div>
            ) : null}
          </section>

          {/* 4. Create Listing Form & Active Listings */}
          <section aria-label="Seller Active Listings" className="seller-panel-card">
            <div className="seller-listings-header">
              <div>
                <p className="eyebrow">Seller Inventory</p>
                <h2>Active Listings ({activeCount})</h2>
              </div>
              <Button
                disabled={quotaReached}
                onClick={() => {
                  setListingMessage(null);
                  setCreateFormOpen((open) => !open);
                }}
                type="button"
              >
                {createFormOpen ? "Close Form" : "+ Add Listing"}
              </Button>
            </div>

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

            {createFormOpen && !quotaReached ? (
              <form className="seller-create-form" onSubmit={handleCreateListing}>
                {!seller.publicLocation ? (
                  <p className="seller-warning-text" role="status">
                    Save your private Home Anchor pin above before adding a listing so buyers only
                    see an approximate Seller Discovery Marker.
                  </p>
                ) : null}

                <div className="seller-field-group">
                  <Label htmlFor="listing-title">Item Title</Label>
                  <Input
                    id="listing-title"
                    maxLength={100}
                    minLength={3}
                    onChange={(event) => setTitle(event.target.value)}
                    placeholder="e.g. Olympus Trip 35 Analog Camera"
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
                    <Label htmlFor="listing-condition">Condition</Label>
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
                  <Input
                    id="listing-price"
                    inputMode="numeric"
                    min={1000}
                    onChange={(event) => setPriceInput(event.target.value)}
                    placeholder="e.g. 150000"
                    required
                    step={500}
                    type="number"
                    value={priceInput}
                  />
                </div>

                <div className="seller-field-group">
                  <Label htmlFor="listing-description">Description / Condition Notes</Label>
                  <textarea
                    className="seller-textarea"
                    id="listing-description"
                    maxLength={1000}
                    minLength={5}
                    onChange={(event) => setDescription(event.target.value)}
                    placeholder="Describe item condition, included accessories, and any known defects honestly."
                    required
                    rows={3}
                    value={description}
                  />
                </div>

                <div className="seller-field-group">
                  <Label htmlFor="listing-photo">Item Photo</Label>
                  <div className="seller-photo-field">
                    <div className="seller-photo-preview">
                      {photoDataUrl ? (
                        <img alt="Listing photo preview" src={photoDataUrl} />
                      ) : (
                        <span>
                          <ImageIcon aria-hidden="true" className="seller-inline-icon" />
                          {photoProcessing ? "Processing…" : "No photo yet"}
                        </span>
                      )}
                    </div>
                    <div className="seller-photo-actions">
                      <input
                        accept="image/*"
                        capture="environment"
                        className="visually-hidden"
                        id="listing-photo"
                        onChange={(event) => handlePhotoChange(event.target.files?.[0])}
                        ref={photoInputRef}
                        type="file"
                      />
                      <Button
                        disabled={photoProcessing}
                        onClick={() => photoInputRef.current?.click()}
                        type="button"
                        variant="outline"
                      >
                        <Camera aria-hidden="true" className="size-4" />
                        {photoDataUrl ? "Change Photo" : "Choose / Take Photo"}
                      </Button>
                      {photoDataUrl ? (
                        <button
                          className="seller-photo-remove"
                          onClick={() => setPhotoDataUrl(null)}
                          type="button"
                        >
                          Remove photo
                        </button>
                      ) : null}
                      <p className="seller-helper-text">
                        Automatically compressed (max width 800px) to stay lightweight.
                      </p>
                    </div>
                  </div>
                  {photoError ? (
                    <p className="seller-feedback-error" role="alert">
                      {photoError}
                    </p>
                  ) : null}
                </div>

                <div className="seller-form-actions">
                  <Button disabled={submittingListing || photoProcessing} type="submit">
                    {submittingListing ? "Saving listing…" : "Save Listing"}
                  </Button>
                  <Button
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
                <p>
                  No active listings yet. Click <strong>+ Add Listing</strong> to start selling
                  portable items nearby.
                </p>
              </div>
            ) : (
              <ul className="seller-listings-grid">
                {listings.map((item) => (
                  <li className="seller-listing-card" key={item.id}>
                    <div className="seller-listing-thumb">
                      {item.photoDataUrl ? (
                        <img alt={`Photo of ${item.title}`} src={item.photoDataUrl} />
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
                      <p className="seller-listing-location">
                        Privacy zone active · Approximate Seller Discovery Marker within 1 km
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
