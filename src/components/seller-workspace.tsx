import { MessagesLink } from "./messages-link";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Check, Copy, ImageIcon, MapPin, Package, ShieldCheck, ShoppingBag } from "lucide-react";

import { ListingQuestions } from "@/components/chat-panel";
import { PhotoUploader } from "@/components/photo-uploader";
import { SellerAnchorMap } from "@/components/seller-anchor-map";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RupiahPriceInput } from "@/components/ui/rupiah-price-input";
import { Label } from "@/components/ui/label";
import { formatRupiah } from "@/format";
import { MAX_PHOTOS } from "@/photo-domain";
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
import {
  TRUSTED_MEMBER_PARTNER_TARGET,
  formatMemberTierLabel,
  type MemberTier,
} from "@/trust";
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

export function SellerWorkspace({
  embeddedInShell = false,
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
  const [editing, setEditing] = useState<SellerListingItem | null>(null);
  const [disclosure, setDisclosure] = useState("");
  const [specifications, setSpecifications] = useState("");
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState<SellerListingCategory>(SELLER_LISTING_CATEGORIES[0]);
  const [condition, setCondition] = useState<SellerListingCondition>(SELLER_LISTING_CONDITIONS[0]);
  const [description, setDescription] = useState("");
  const [priceInput, setPriceInput] = useState("");
  const [photoIds, setPhotoIds] = useState<string[]>([]);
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
  const tierLabel = formatMemberTierLabel(memberTier);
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
    setListingMessage(null);
    setCreateFormOpen(true);
  }

  function updateList(item: SellerListingItem) {
    setListings(current => {
      const remaining = current.filter(other => other.id !== item.id);
      return item.status === "removed" ? remaining : [...remaining, item].sort((a, b) => b.createdAtMs - a.createdAtMs);
    });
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
    setSubmittingListing(true);
    const fields = { title, category, condition, description, disclosure, specifications, priceIdr: Number(priceInput), photoIds };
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
    <div className="seller-workspace-shell">
      <header className={embeddedInShell ? "seller-ws-header seller-ws-header--embedded" : "seller-ws-header"}>
        <div className="seller-ws-header-start">
          {embeddedInShell ? null : (
            <div className="brand">
              <span className="brand-mark" aria-hidden="true">
                J
              </span>
              <span>jualokal</span>
            </div>
          )}
          <span className="seller-ws-badge">Seller Workspace</span>
        </div>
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
                {quotaReached ? "At capacity" : `${maxQuota - activeCount} slots available`}
              </Badge>
            </div>

            <div
              aria-label={`${activeCount} of ${maxQuota} active listings`}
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

            {listings.some(item => item.status === "reserved") && (
              <p className="seller-helper-text">Paid items awaiting handover still use a listing slot.</p>
            )}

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

          {/* 4. My Listings & Create/Edit Form */}
          <section aria-label="My Listings" className="seller-panel-card">
            <div className="seller-listings-header">
              <div>
                <p className="eyebrow">Seller Inventory</p>
                <h2>My Listings</h2>
              </div>
              <Button
                disabled={(!createFormOpen && quotaReached) || photoProcessing || submittingListing}
                onClick={() => createFormOpen ? setCreateFormOpen(false) : openForm(null)}
                type="button"
              >
                {createFormOpen ? "Close form" : "Create listing"}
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

            {createFormOpen ? (
              <form className="seller-create-form" onSubmit={handleCreateListing}>
                <h3>{editing ? "Edit listing" : "Create listing"}</h3>
                {!seller.publicLocation ? (
                  <p className="seller-warning-text" role="status">
                    Save your private Home Anchor pin above before publishing so buyers only see an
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
                  <textarea className="seller-textarea" id="listing-disclosure" required maxLength={1000} rows={3}
                    placeholder="Describe every known defect, or state that there are none."
                    value={disclosure} onChange={event => setDisclosure(event.target.value)} />
                </div>
                <div className="seller-field-group">
                  <Label htmlFor="listing-specs">Measurements and specifications (optional)</Label>
                  <textarea className="seller-textarea" id="listing-specs" maxLength={1000} rows={2}
                    value={specifications} onChange={event => setSpecifications(event.target.value)} />
                </div>
                <PhotoUploader key={editing?.id ?? "new"} listing={editing} purpose="listing" ids={photoIds} onChange={setPhotoIds} onBusy={setPhotoProcessing} disabled={submittingListing} />

                <div className="seller-form-actions">
                  <Button disabled={submittingListing || photoProcessing || !photoIds.length || photoIds.length > MAX_PHOTOS || (!editing && quotaReached)} type="submit">
                    {submittingListing ? "Saving…" : editing ? "Save changes" : "Publish listing"}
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
                <p>
                  Your listings will appear here after you publish.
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
                      <p>{item.status === "reserved" ? "Paid order" : item.status === "hold" || item.holdUntil > Date.now() ? "Checkout hold" : item.status === "active" ? "Active" : item.status === "paused" ? "Paused" : "Sold"}</p>
                      <ListingQuestions listingId={item.id} />
                      <p>First published <time dateTime={new Date(item.createdAtMs).toISOString()}>{new Date(item.createdAtMs).toLocaleDateString("en-GB")}</time></p>
                      {(item.status === "active" || item.status === "paused") && item.holdUntil <= Date.now() ? (
                        <div className="seller-form-actions">
                          <Button type="button" variant="outline" disabled={submittingListing || photoProcessing} onClick={() => openForm(item)}>Edit</Button>
                          <Button type="button" variant="outline" disabled={submittingListing || photoProcessing || (item.status === "paused" && quotaReached)}
                            onClick={() => void changeStatus(item, item.status === "active" ? "pause" : "reactivate")}>
                            {item.status === "active" ? "Pause" : "Reactivate"}
                          </Button>
                          <Button type="button" variant="outline" disabled={submittingListing || photoProcessing} onClick={() => void changeStatus(item, "delete")}>Delete</Button>
                        </div>
                      ) : <p className="seller-helper-text">Listing changes are locked.</p>}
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
