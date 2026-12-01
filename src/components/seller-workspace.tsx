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
  getSellerTierLabel,
  isValidListingPhotoDataUrl,
  SELLER_LISTING_CATEGORIES,
  SELLER_LISTING_CONDITIONS,
  SELLER_TIER_CONFIG,
  type SellerListingCategory,
  type SellerListingCondition,
  type SellerListingItem,
  type SellerProfileState,
} from "@/seller-domain";
import { createSellerListing, saveSellerHomeAnchor } from "@/utils/seller";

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
      reject(new Error("Gambar tidak dapat dibaca."));
    };
    image.src = url;
  });
}

// Storage emulator is not configured, so photos are compressed in the browser and
// stored as a small data URL on the listing document.
async function compressListingPhoto(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("Pilih file gambar (JPG, PNG, atau WebP).");
  const image = await loadImage(file);
  const scale = Math.min(1, PHOTO_MAX_WIDTH / image.naturalWidth);
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Browser tidak dapat memproses gambar.");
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
    throw new Error("Foto terlalu besar setelah dikompres. Pilih gambar lain.");
  }
  return dataUrl;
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

type SellerWorkspaceProps = {
  publicIdentity: string;
  seller: SellerProfileState;
  initialListings: SellerListingItem[];
  activeOrderCount?: number;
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
  seller,
  initialListings,
  activeOrderCount = 0,
  onSellerChange,
  onOpenBuyerMode,
  onOpenOrders,
  onOpenBuyerView,
  onSignOut,
  signingOut,
  signOutError,
}: SellerWorkspaceProps) {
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

  const tierConfig = SELLER_TIER_CONFIG[seller.sellerTier];
  const maxQuota = getSellerListingQuota(seller.sellerTier);
  const tierLabel = getSellerTierLabel(seller.sellerTier);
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
      setPhotoError(error instanceof Error ? error.message : "Foto gagal diproses.");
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
          "Alamat otomatis tidak ditemukan dari OpenStreetMap. Koordinat tetap terekam — Anda dapat mengedit alamat secara manual lalu klik Simpan Lokasi.",
        );
      }
    } catch {
      if (controller.signal.aborted && geocodeAbortRef.current !== controller) return;
      setAddress(formatCoordsFallback(point));
      setGeocodeFallbackNotice(
        "Reverse geocoding OpenStreetMap gagal atau timeout. Koordinat tetap terekam — Anda dapat melengkapi alamat secara manual dan langsung Simpan Lokasi.",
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
        text: "Klik peta di atas untuk menaruh pin Home Anchor terlebih dahulu.",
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
        text: "Home Anchor tersimpan privat. Lokasi publik otomatis digeser 300–800 m untuk menjaga privasi alamat Anda.",
      });
    } catch {
      setLocationMessage({
        kind: "error",
        text: "Gagal menyimpan lokasi. Periksa koneksi lalu coba lagi.",
      });
    } finally {
      setSavingLocation(false);
    }
  }

  async function handleCreateListing(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setListingMessage(null);

    if (quotaReached) {
      setListingMessage({ kind: "error", text: formatQuotaFullMessage(seller.sellerTier) });
      return;
    }

    if (!seller.publicLocation) {
      setListingMessage({
        kind: "error",
        text: "Taruh pin Home Anchor dan klik Simpan Lokasi di atas sebelum menambahkan barang.",
      });
      return;
    }

    const numericPrice = Number(priceInput.replace(/[^\d]/g, ""));
    if (!Number.isFinite(numericPrice) || numericPrice < 1000) {
      setListingMessage({
        kind: "error",
        text: "Masukkan harga barang minimal Rp 1.000.",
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
        text: `"${result.listing.title}" berhasil ditambahkan ke daftar barang aktif dengan lokasi publik tersamarkan.`,
      });
    } catch {
      setListingMessage({
        kind: "error",
        text: "Gagal menyimpan barang baru. Coba lagi.",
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
              Mode Buyer
            </button>
          ) : null}
          {onOpenBuyerView ? (
            <button
              className="button button-compact button-outline"
              onClick={onOpenBuyerView}
              type="button"
            >
              Profil Member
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
          publicLocation={seller.publicLocation}
          onPickLocation={handlePickLocation}
          onSearchSelect={handleSearchSelect}
        />

        {/* Panels: below the map on mobile, scrollable right column on desktop */}
        <div className="seller-workspace-panel">
          {/* 1. Specific Location Panel */}
          <section aria-label="Specific Location" className="seller-panel-card">
            <div className="seller-panel-heading">
              <div>
                <p className="eyebrow">Specific Location · Home Anchor</p>
                <h1>Atur lokasi basis Seller</h1>
              </div>
              <span
                className={
                  seller.publicLocation ? "status-pill status-success" : "status-pill"
                }
              >
                {seller.publicLocation ? "Lokasi tersimpan" : "Belum disetel"}
              </span>
            </div>

            <form className="seller-location-form" onSubmit={handleSaveLocation}>
              <div className="seller-field-group">
                <div className="seller-field-header">
                  <Label htmlFor="seller-address">
                    <MapPin aria-hidden="true" className="seller-inline-icon" /> Alamat Lokasi
                  </Label>
                  <button
                    className="seller-copy-btn"
                    disabled={!address.trim() && !draftAnchor}
                    onClick={handleCopyAddress}
                    type="button"
                  >
                    {copiedAddress ? (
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
                  id="seller-address"
                  onChange={(event) => setAddress(event.target.value)}
                  placeholder={
                    geocoding
                      ? "Mengambil alamat dari OpenStreetMap…"
                      : "Klik peta di atas untuk mengisi alamat otomatis, atau ketik alamat manual di sini"
                  }
                  rows={2}
                  value={address}
                />
                {geocoding ? (
                  <p className="seller-helper-text" role="status">
                    Mencari alamat dari OpenStreetMap…
                  </p>
                ) : null}
                {geocodeFallbackNotice ? (
                  <p className="seller-warning-text" role="status">
                    {geocodeFallbackNotice}
                  </p>
                ) : null}
                {draftAnchor ? (
                  <p className="seller-coords-meta">
                    Pin Home Anchor (privat): {draftAnchor.lat.toFixed(5)},{" "}
                    {draftAnchor.lng.toFixed(5)}
                    {seller.publicLocation
                      ? ` · Lokasi publik tersamarkan: ${seller.publicLocation.lat.toFixed(5)}, ${seller.publicLocation.lng.toFixed(5)}`
                      : ""}
                  </p>
                ) : null}
              </div>

              <div className="seller-field-group">
                <Label htmlFor="seller-landmark">Catatan Patokan (opsional)</Label>
                <Input
                  id="seller-landmark"
                  maxLength={200}
                  onChange={(event) => setLandmark(event.target.value)}
                  placeholder="Misal: Dekat minimarket/gerbang"
                  value={landmark}
                />
              </div>

              <div className="seller-privacy-banner">
                <ShieldCheck aria-hidden="true" className="seller-inline-icon" />
                <p>
                  Koordinat <strong>Home Anchor</strong> disimpan privat. Pembeli hanya melihat{" "}
                  <strong>lokasi publik</strong> yang digeser acak 300–800 meter dari titik asli.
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
                disabled={!draftAnchor || savingLocation}
                type="submit"
              >
                {savingLocation ? "Menyimpan lokasi…" : "Simpan Lokasi"}
              </Button>
            </form>
          </section>

          {/* 2. Seller Tier & Listing Quota Panel */}
          <section aria-label="Seller Tier dan Kuota" className="seller-panel-card">
            <div className="seller-quota-header">
              <div>
                <p className="eyebrow">Seller Tier & Kuota Barang Aktif</p>
                <h2 className="seller-quota-title">
                  {tierLabel} · {activeCount}/{maxQuota} barang
                </h2>
              </div>
              <Badge
                className={
                  quotaReached ? "bg-destructive/15 text-destructive" : undefined
                }
              >
                {quotaReached ? "Kuota penuh" : `${maxQuota - activeCount} slot tersisa`}
              </Badge>
            </div>

            <div
              aria-label={`Kuota terpakai ${activeCount} dari ${maxQuota} barang`}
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
              Transaksi dengan pembeli puas:{" "}
              <strong>{seller.satisfiedTransactionsCount}</strong>
              {tierConfig.nextTierLabel && tierConfig.requiredSatisfiedTransactions !== null
                ? ` · Minimal ${tierConfig.requiredSatisfiedTransactions} transaksi puas untuk naik ke ${tierConfig.nextTierLabel}.`
                : " · Anda berada di tier tertinggi (maks 20 barang aktif)."}
            </p>

            {quotaReached ? (
              <div className="seller-quota-alert" role="status">
                {formatQuotaFullMessage(seller.sellerTier)}
              </div>
            ) : null}
          </section>

          {/* 3. Create Listing Form & Active Listings */}
          <section aria-label="Barang Aktif Seller" className="seller-panel-card">
            <div className="seller-listings-header">
              <div>
                <p className="eyebrow">Inventaris Seller</p>
                <h2>Daftar Barang Aktif ({activeCount})</h2>
              </div>
              <Button
                disabled={quotaReached}
                onClick={() => {
                  setListingMessage(null);
                  setCreateFormOpen((open) => !open);
                }}
                type="button"
              >
                {createFormOpen ? "Tutup Form" : "+ Tambah Barang"}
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
                    Simpan pin Home Anchor di panel lokasi di atas terlebih dahulu agar barang
                    memiliki lokasi publik tersamarkan.
                  </p>
                ) : null}

                <div className="seller-field-group">
                  <Label htmlFor="listing-title">Nama Barang</Label>
                  <Input
                    id="listing-title"
                    maxLength={100}
                    minLength={3}
                    onChange={(event) => setTitle(event.target.value)}
                    placeholder="Misal: Kamera Analog Olympus Trip 35"
                    required
                    value={title}
                  />
                </div>

                <div className="seller-form-grid-2">
                  <div className="seller-field-group">
                    <Label htmlFor="listing-category">Kategori</Label>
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
                    <Label htmlFor="listing-condition">Kondisi</Label>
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
                  <Label htmlFor="listing-price">Harga (Rp)</Label>
                  <Input
                    id="listing-price"
                    inputMode="numeric"
                    min={1000}
                    onChange={(event) => setPriceInput(event.target.value)}
                    placeholder="Contoh: 150000"
                    required
                    step={500}
                    type="number"
                    value={priceInput}
                  />
                </div>

                <div className="seller-field-group">
                  <Label htmlFor="listing-description">Deskripsi / Catatan Kondisi</Label>
                  <textarea
                    className="seller-textarea"
                    id="listing-description"
                    maxLength={1000}
                    minLength={5}
                    onChange={(event) => setDescription(event.target.value)}
                    placeholder="Jelaskan kondisi barang, kelengkapan, dan cacat yang diketahui secara jujur."
                    required
                    rows={3}
                    value={description}
                  />
                </div>

                <div className="seller-field-group">
                  <Label htmlFor="listing-photo">Foto Barang</Label>
                  <div className="seller-photo-field">
                    <div className="seller-photo-preview">
                      {photoDataUrl ? (
                        <img alt="Preview foto barang" src={photoDataUrl} />
                      ) : (
                        <span>
                          <ImageIcon aria-hidden="true" className="seller-inline-icon" />
                          {photoProcessing ? "Memproses…" : "Belum ada foto"}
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
                        {photoDataUrl ? "Ganti Foto" : "Pilih / Ambil Foto"}
                      </Button>
                      {photoDataUrl ? (
                        <button
                          className="seller-photo-remove"
                          onClick={() => setPhotoDataUrl(null)}
                          type="button"
                        >
                          Hapus foto
                        </button>
                      ) : null}
                      <p className="seller-helper-text">
                        Dikompres otomatis (maks lebar 800px) agar ringan.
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
                    {submittingListing ? "Menyimpan barang…" : "Simpan Barang"}
                  </Button>
                  <Button
                    onClick={() => setCreateFormOpen(false)}
                    type="button"
                    variant="outline"
                  >
                    Batal
                  </Button>
                </div>
              </form>
            ) : null}

            {listings.length === 0 ? (
              <div className="seller-empty-listings">
                <p>
                  Belum ada barang aktif. Klik <strong>+ Tambah Barang</strong> untuk mulai
                  menjual barang bekas di sekitar Anda.
                </p>
              </div>
            ) : (
              <ul className="seller-listings-grid">
                {listings.map((item) => (
                  <li className="seller-listing-card" key={item.id}>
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
                      <p className="seller-listing-location">
                        Lokasi publik: {item.publicLocation.lat.toFixed(4)},{" "}
                        {item.publicLocation.lng.toFixed(4)}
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
