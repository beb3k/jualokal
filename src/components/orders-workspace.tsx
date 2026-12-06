import { MessagesLink } from "./messages-link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ImageIcon,
  MapPin,
  RefreshCw,
  RotateCcw,
  Scale,
  ShieldCheck,
  ShoppingBag,
  Store,
} from "lucide-react";

import {
  COD_HANDOVER_MAX_RADIUS_KM,
  DISPUTE_REASONS,
  formatDistanceKm,
  formatEscrowStatusLabel,
  formatOrderStatusLabel,
  formatPaymentMethodLabel,
  HANDOVER_TIME_SLOTS,
  haversineDistanceKm,
  type DisputeReason,
  type MarketplaceOrderItem,
  type OrderStatus,
} from "@/buyer-domain";
import { HandoverLocationMap } from "@/components/handover-location-map";
import { ChatPanel } from "@/components/chat-panel";
import { wibDate } from "@/chat";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatRupiah } from "@/format";
import {
  fetchNearbyPublicPlaces,
  HANDOVER_PLACES_TIMEOUT_MS,
  type HandoverPointSource,
  type PublicHandoverPlace,
} from "@/handover-places";
import { offsetPoint, type MapPoint } from "@/map-points";
import {
  isValidListingPhotoDataUrl,
  type SellerProfileState,
} from "@/seller-domain";
import { formatMemberTierLabel } from "@/trust";
import { getMyOrders } from "@/utils/buyer";
import {
  acceptOrderAndSetHandover,
  approveOrderRefund,
  confirmOrderReceivedAndSatisfied,
  escalateOrderDispute,
  submitOrderComplaint,
} from "@/utils/orders";

const NOMINATIM_TIMEOUT_MS = 6_000;
const PHOTO_MAX_WIDTH = 800;
const PHOTO_QUALITY = 0.75;

const ORDER_STEPS = [
  { step: 1, label: "Awaiting Seller" },
  { step: 2, label: "Handover Scheduled" },
  { step: 3, label: "In-Person Handover" },
  { step: 4, label: "Completed" },
] as const;

function getOrderStepNumber(status: OrderStatus): number {
  if (status === "awaiting_seller") return 1;
  if (status === "handover_scheduled" || status === "disputed" || status === "under_review") {
    return 3;
  }
  if (status === "completed" || status === "refunded") return 4;
  return 1;
}

function defaultHandoverDateWib(defaultTime = "16:00"): string {
  const now = Date.now();
  const today = wibDate(now);
  const candidate = Date.parse(`${today}T${defaultTime}:00+07:00`);
  if (Number.isFinite(candidate) && candidate > now + 5 * 60_000) {
    return today;
  }
  return wibDate(now + 24 * 60 * 60_000);
}

function formatCoordsFallback(point: MapPoint) {
  return `Coordinates ${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}`;
}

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
      reject(new Error("Could not read the evidence image."));
    };
    image.src = url;
  });
}

async function compressDisputePhoto(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) {
    throw new Error("Choose an image file (JPG, PNG, or WebP).");
  }
  const image = await loadImage(file);
  const scale = Math.min(1, PHOTO_MAX_WIDTH / image.naturalWidth);
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Browser could not process the image.");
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
    throw new Error("Photo is still too large after compression. Choose another image.");
  }
  return dataUrl;
}

async function reverseGeocodeNominatim(
  point: MapPoint,
  signal: AbortSignal,
): Promise<string | null> {
  const url = new URL("https://nominatim.openstreetmap.org/reverse");
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("lat", String(point.lat));
  url.searchParams.set("lon", String(point.lng));
  url.searchParams.set("accept-language", "en,id");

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
    <ol aria-label="Order progress" className="order-stepper">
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
              {item.step === 4 && status === "refunded" ? "Refunded" : item.label}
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

type PlacesLookupStatus = "idle" | "loading" | "success" | "empty" | "error";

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

  // Seller Handover Point picker state
  const [acceptingOrderId, setAcceptingOrderId] = useState<string | null>(null);
  const [codPoint, setCodPoint] = useState<MapPoint | null>(null);
  const [pinSource, setPinSource] = useState<HandoverPointSource>("osm_directory");
  const [customPickerOpen, setCustomPickerOpen] = useState(false);
  const [selectedPlaceId, setSelectedPlaceId] = useState<string | null>(null);
  const [publicPlaces, setPublicPlaces] = useState<PublicHandoverPlace[]>([]);
  const [placesStatus, setPlacesStatus] = useState<PlacesLookupStatus>("idle");
  const [placesNotice, setPlacesNotice] = useState<string | null>(null);

  const [codAddress, setCodAddress] = useState("");
  const [codLandmark, setCodLandmark] = useState("");
  const [codDate, setCodDate] = useState(() => defaultHandoverDateWib("16:00"));
  const [codTime, setCodTime] = useState<string>("16:00");
  const [geocoding, setGeocoding] = useState(false);
  const [geocodeFallbackNotice, setGeocodeFallbackNotice] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [submittingAccept, setSubmittingAccept] = useState(false);
  const [acceptError, setAcceptError] = useState<string | null>(null);

  // Buyer completion & complaint state
  const [confirmingOrderId, setConfirmingOrderId] = useState<string | null>(null);
  const [complainingOrderId, setComplainingOrderId] = useState<string | null>(null);
  const [disputeReason, setDisputeReason] = useState<DisputeReason>(DISPUTE_REASONS[0]);
  const [disputeNote, setDisputeNote] = useState("");
  const [disputePhotoUrl, setDisputePhotoUrl] = useState<string | null>(null);
  const [disputePhotoProcessing, setDisputePhotoProcessing] = useState(false);
  const [disputePhotoError, setDisputePhotoError] = useState<string | null>(null);
  const [submittingComplaint, setSubmittingComplaint] = useState(false);
  const disputePhotoInputRef = useRef<HTMLInputElement | null>(null);

  // Seller dispute resolution state
  const [resolvingDisputeOrderId, setResolvingDisputeOrderId] = useState<string | null>(null);

  const [orderNotice, setOrderNotice] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);

  const geocodeAbortRef = useRef<AbortController | null>(null);
  const placesAbortRef = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      geocodeAbortRef.current?.abort();
      placesAbortRef.current?.abort();
    },
    [],
  );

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

  const loadNearbyPublicPlaces = useCallback(async (anchor: MapPoint) => {
    placesAbortRef.current?.abort();
    const controller = new AbortController();
    placesAbortRef.current = controller;
    const timeoutId = window.setTimeout(() => controller.abort(), HANDOVER_PLACES_TIMEOUT_MS);

    setPlacesStatus("loading");
    setPlacesNotice(null);

    try {
      const places = await fetchNearbyPublicPlaces(anchor, controller.signal);
      if (placesAbortRef.current !== controller) return;

      if (places.length === 0) {
        setPublicPlaces([]);
        setPlacesStatus("empty");
        setPlacesNotice(
          `No OpenStreetMap public places were found within ${COD_HANDOVER_MAX_RADIUS_KM} km. Drop a custom public pin with a required landmark, or retry the lookup.`,
        );
        setCustomPickerOpen(true);
        setPinSource("custom_pin");
        setSelectedPlaceId(null);
      } else {
        setPublicPlaces(places);
        setPlacesStatus("success");
        setPlacesNotice(null);
      }
    } catch {
      if (placesAbortRef.current !== controller) return;
      setPublicPlaces([]);
      setPlacesStatus("error");
      setPlacesNotice(
        "Could not load nearby OpenStreetMap public places. Drop a custom public pin with a required landmark, or retry the lookup.",
      );
      setCustomPickerOpen(true);
      setPinSource("custom_pin");
      setSelectedPlaceId(null);
    } finally {
      window.clearTimeout(timeoutId);
    }
  }, []);

  const homeAnchorLat = seller.homeAnchor?.lat ?? null;
  const homeAnchorLng = seller.homeAnchor?.lng ?? null;

  useEffect(() => {
    if (!acceptingOrder?.id || homeAnchorLat === null || homeAnchorLng === null) return;
    void loadNearbyPublicPlaces({ lat: homeAnchorLat, lng: homeAnchorLng });
    return () => {
      placesAbortRef.current?.abort();
    };
  }, [acceptingOrder?.id, homeAnchorLat, homeAnchorLng, loadNearbyPublicPlaces]);

  const awaitingHandover = orders.some(
    (order) => order.status === "awaiting_seller" || order.status === "handover_scheduled",
  );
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
      } catch {
        /* Keep the last order list available for a manual refresh. */
      }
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
    geocodeAbortRef.current?.abort();
    placesAbortRef.current?.abort();
    setAcceptingOrderId(order.id);
    setCodPoint(null);
    setPinSource("osm_directory");
    setCustomPickerOpen(false);
    setSelectedPlaceId(null);
    setPublicPlaces([]);
    setPlacesStatus("idle");
    setPlacesNotice(null);
    setCodAddress("");
    setCodLandmark("");
    setCodDate(defaultHandoverDateWib("16:00"));
    setCodTime("16:00");
    setGeocodeFallbackNotice(null);
    setAcceptError(null);
    setOrderNotice(null);
  }

  function closeAcceptCod() {
    geocodeAbortRef.current?.abort();
    placesAbortRef.current?.abort();
    setAcceptingOrderId(null);
    setAcceptError(null);
  }

  function handleSelectPublicPlace(place: PublicHandoverPlace) {
    geocodeAbortRef.current?.abort();
    geocodeAbortRef.current = null;
    setGeocoding(false);
    setSelectedPlaceId(place.id);
    setPinSource("osm_directory");
    setCustomPickerOpen(false);
    setCodPoint(place.point);
    setCodAddress(place.address);
    setGeocodeFallbackNotice(null);
    setAcceptError(null);
  }

  function handleOpenCustomPicker() {
    setCustomPickerOpen(true);
    setPinSource("custom_pin");
    setSelectedPlaceId(null);
    setAcceptError(null);
  }

  async function handlePickCodPoint(point: MapPoint) {
    setPinSource("custom_pin");
    setCustomPickerOpen(true);
    setSelectedPlaceId(null);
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
          "Automatic address lookup did not return a street name. Coordinates are saved and you can edit the public location label below.",
        );
      }
    } catch {
      if (controller.signal.aborted && geocodeAbortRef.current !== controller) return;
      setCodAddress(formatCoordsFallback(point));
      setGeocodeFallbackNotice(
        "Reverse geocoding timed out or failed. Coordinates are saved — edit the public location label if needed.",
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
    setPinSource("custom_pin");
    setCustomPickerOpen(true);
    setSelectedPlaceId(null);
    setCodPoint(point);
    setCodAddress(resolvedAddress);
    setGeocodeFallbackNotice(null);
    setAcceptError(null);
  }

  function handleDropCustomPinNearZone() {
    if (!seller.homeAnchor) return;
    const nearbyCustomPoint = offsetPoint(seller.homeAnchor, 45, 0.35);
    void handlePickCodPoint({
      lat: Number(nearbyCustomPoint.lat.toFixed(6)),
      lng: Number(nearbyCustomPoint.lng.toFixed(6)),
    });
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
        "Seller Home Anchor is not saved. Open Seller Mode to set your Home Anchor first.",
      );
      return;
    }
    if (!codPoint) {
      setAcceptError("Select a nearby public place or drop a custom public pin first.");
      return;
    }
    if (codOutOfBounds) {
      setAcceptError(
        `Handover Point is outside the ${COD_HANDOVER_MAX_RADIUS_KM} km Seller Convenience Zone.`,
      );
      return;
    }
    if (pinSource === "custom_pin" && codLandmark.trim().length < 3) {
      setAcceptError("Add a landmark note (at least 3 characters) for a custom public pin.");
      return;
    }

    const effectiveAddress = codAddress.trim() || formatCoordsFallback(codPoint);
    setSubmittingAccept(true);
    try {
      const result = await acceptOrderAndSetHandover({
        data: {
          orderId: acceptingOrder.id,
          handoverPoint: codPoint,
          handoverPointSource: pinSource,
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
        text: `Handover Point scheduled for "${result.order.listingSnapshot.title}" on ${result.order.handoverDate ?? codDate} at ${result.order.handoverTime} WIB.`,
      });
    } catch (error) {
      setAcceptError(
        error instanceof Error
          ? error.message
          : "Could not save the Handover Point schedule. Please try again.",
      );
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
        text: `Transaction completed. Simulated Escrow released to Seller ${result.order.counterpartyName} (Member Tier: ${formatMemberTierLabel(result.sellerNextTier)}, ${result.sellerHandoverCount} successful handovers).`,
      });
    } catch {
      setOrderNotice({
        kind: "error",
        text: "Could not confirm receipt. Please try again.",
      });
    } finally {
      setConfirmingOrderId(null);
    }
  }

  function openComplaintForm(orderId: string) {
    setComplainingOrderId(orderId);
    setDisputeReason(DISPUTE_REASONS[0]);
    setDisputeNote("");
    setDisputePhotoUrl(null);
    setDisputePhotoError(null);
    setOrderNotice(null);
  }

  async function handleDisputePhotoChange(file: File | undefined) {
    setDisputePhotoError(null);
    if (!file) return;
    setDisputePhotoProcessing(true);
    try {
      setDisputePhotoUrl(await compressDisputePhoto(file));
    } catch (error) {
      setDisputePhotoUrl(null);
      setDisputePhotoError(error instanceof Error ? error.message : "Could not process photo.");
    } finally {
      setDisputePhotoProcessing(false);
      if (disputePhotoInputRef.current) disputePhotoInputRef.current.value = "";
    }
  }

  async function handleSubmitComplaint(event: FormEvent<HTMLFormElement>, orderId: string) {
    event.preventDefault();
    setOrderNotice(null);
    setSubmittingComplaint(true);
    try {
      const result = await submitOrderComplaint({
        data: {
          orderId,
          reason: disputeReason,
          note: disputeNote,
          photoDataUrl: disputePhotoUrl,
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
      setDisputePhotoUrl(null);
      setOrderNotice({
        kind: "success",
        text: "Dispute submitted. Simulated Escrow remains held while the Seller responds.",
      });
    } catch {
      setOrderNotice({ kind: "error", text: "Could not submit dispute. Please try again." });
    } finally {
      setSubmittingComplaint(false);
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
        text: `Refund approved. Simulated Escrow was refunded to the Buyer and "${result.order.listingSnapshot.title}" returned to sale.`,
      });
    } catch {
      setOrderNotice({ kind: "error", text: "Could not process refund. Please try again." });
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
        text: "Dispute escalated for Jualokal review. Simulated Escrow remains held until resolution.",
      });
    } catch {
      setOrderNotice({ kind: "error", text: "Could not escalate dispute. Please try again." });
    } finally {
      setResolvingDisputeOrderId(null);
    }
  }

  const selectedPlace =
    selectedPlaceId !== null
      ? publicPlaces.find((place) => place.id === selectedPlaceId) ?? null
      : null;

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
          <span className="seller-ws-badge">Orders & Handover</span>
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
              Seller Mode
            </button>
          ) : null}

          <button
            className="button button-compact button-outline"
            onClick={onOpenBuyerMode}
            type="button"
          >
            <ShoppingBag aria-hidden="true" className="size-4" />
            Buyer Mode
          </button>

          <button
            className="button button-compact button-outline"
            onClick={onOpenProfile}
            type="button"
          >
            Member Profile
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
          aria-label={`Choose Handover Point within ${COD_HANDOVER_MAX_RADIUS_KM} km`}
          className="seller-workspace-main"
        >
          <section
            aria-label={`Handover Point Map (${COD_HANDOVER_MAX_RADIUS_KM} km Seller Convenience Zone)`}
            className="seller-map-section"
          >
            {seller.homeAnchor ? (
              <HandoverLocationMap
                handoverPoint={codPoint}
                homeAnchor={seller.homeAnchor}
                mode="seller-picker"
                onPickPoint={(point) => void handlePickCodPoint(point)}
                onSearchSelect={handleCodSearchSelect}
                onSelectPublicPlace={handleSelectPublicPlace}
                outOfBounds={codOutOfBounds}
                publicPlaces={publicPlaces}
                selectedPlaceId={selectedPlaceId}
              />
            ) : (
              <div className="handover-missing-anchor">
                <p>
                  Your private Home Anchor is not saved yet. Set your Home Anchor in Seller Mode
                  first.
                </p>
                {onOpenSellerMode ? (
                  <Button onClick={onOpenSellerMode} type="button">
                    Open Seller Mode
                  </Button>
                ) : null}
              </div>
            )}
          </section>

          <div className="seller-workspace-panel">
            <section className="seller-panel-card">
              <button className="buyer-back-btn" onClick={closeAcceptCod} type="button">
                <ArrowLeft aria-hidden="true" className="size-4" />
                Back to Orders
              </button>

              <div>
                <p className="eyebrow">
                  Choose Handover Point · {COD_HANDOVER_MAX_RADIUS_KM} km Seller Convenience Zone
                </p>
                <h1>{acceptingOrder.listingSnapshot.title}</h1>
                <p className="seller-helper-text">
                  Buyer: <strong>{acceptingOrder.counterpartyName}</strong> ·{" "}
                  <strong>{formatRupiah(acceptingOrder.listingSnapshot.priceIdr)}</strong>
                </p>
              </div>

              <OrderStepper status={acceptingOrder.status} />

              {seller.homeAnchor ? (
                <section aria-label="Nearby public places" className="handover-places-section">
                  <div className="handover-places-header">
                    <div>
                      <p className="handover-places-title">Nearby public places (OpenStreetMap)</p>
                      <p className="seller-helper-text">
                        Select a public place from the map or list inside your{" "}
                        {COD_HANDOVER_MAX_RADIUS_KM} km Seller Convenience Zone, or switch to a
                        custom public pin. Your Home Anchor stays private.
                      </p>
                    </div>
                    <div className="handover-places-actions">
                      <button
                        className="seller-copy-btn"
                        disabled={placesStatus === "loading"}
                        onClick={() =>
                          seller.homeAnchor && void loadNearbyPublicPlaces(seller.homeAnchor)
                        }
                        type="button"
                      >
                        <RefreshCw aria-hidden="true" className="seller-inline-icon" />
                        {placesStatus === "loading"
                          ? "Loading…"
                          : placesStatus === "error" || placesStatus === "empty"
                            ? "Retry place lookup"
                            : "Refresh places"}
                      </button>
                      <button
                        aria-pressed={customPickerOpen || pinSource === "custom_pin"}
                        className={
                          customPickerOpen || pinSource === "custom_pin"
                            ? "seller-copy-btn is-active"
                            : "seller-copy-btn"
                        }
                        onClick={handleOpenCustomPicker}
                        type="button"
                      >
                        <MapPin aria-hidden="true" className="seller-inline-icon" />
                        Use custom public pin
                      </button>
                    </div>
                  </div>

                  {placesStatus === "loading" ? (
                    <p className="seller-helper-text" role="status">
                      Loading nearby OpenStreetMap public places within{" "}
                      {COD_HANDOVER_MAX_RADIUS_KM} km…
                    </p>
                  ) : null}

                  {placesNotice ? (
                    <div
                      className={
                        placesStatus === "error"
                          ? "handover-places-notice is-error"
                          : "handover-places-notice"
                      }
                      role={placesStatus === "error" ? "alert" : "status"}
                    >
                      <p>{placesNotice}</p>
                      <Button
                        disabled={placesStatus === "loading"}
                        onClick={() =>
                          seller.homeAnchor && void loadNearbyPublicPlaces(seller.homeAnchor)
                        }
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        <RefreshCw aria-hidden="true" className="size-3.5" />
                        Retry lookup
                      </Button>
                    </div>
                  ) : null}

                  {publicPlaces.length > 0 ? (
                    <ul className="handover-places-list">
                      {publicPlaces.map((place) => {
                        const isSelected = selectedPlaceId === place.id;
                        return (
                          <li key={place.id}>
                            <button
                              aria-pressed={isSelected}
                              className={
                                isSelected
                                  ? "handover-place-option is-selected"
                                  : "handover-place-option"
                              }
                              onClick={() => handleSelectPublicPlace(place)}
                              type="button"
                            >
                              <div className="handover-place-option-top">
                                <strong>{place.name}</strong>
                                <span className="handover-place-distance">
                                  {formatDistanceKm(place.distanceKm)}
                                </span>
                              </div>
                              <span className="handover-place-meta">
                                {place.categoryLabel} · {place.address}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : null}

                  {customPickerOpen || pinSource === "custom_pin" ? (
                    <div
                      aria-label="Custom public pin picker"
                      className="handover-custom-picker-box"
                      role="region"
                    >
                      <p className="handover-custom-picker-title">Custom public pin</p>
                      <p className="seller-helper-text">
                        Click the map inside your {COD_HANDOVER_MAX_RADIUS_KM} km zone, use the map
                        search bar, or drop a starting pin below. A landmark note is required so the
                        buyer knows where to meet.
                      </p>
                      <div className="handover-custom-picker-actions">
                        <Button
                          onClick={handleDropCustomPinNearZone}
                          size="sm"
                          type="button"
                          variant="outline"
                        >
                          <MapPin aria-hidden="true" className="size-3.5" />
                          Place custom pin inside 2 km zone
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </section>
              ) : null}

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
                      ? `${formatDistanceKm(codDistanceKm)} from your Home Anchor · Outside the ${COD_HANDOVER_MAX_RADIUS_KM} km limit`
                      : selectedPlace
                        ? `${selectedPlace.name} · ${formatDistanceKm(codDistanceKm)} from your Home Anchor · Within ${COD_HANDOVER_MAX_RADIUS_KM} km`
                        : `Custom public pin · ${formatDistanceKm(codDistanceKm)} from your Home Anchor · Within ${COD_HANDOVER_MAX_RADIUS_KM} km`}
                  </span>
                </div>
              ) : (
                <p className="seller-helper-text">
                  Choose a nearby public place above or drop a custom public pin inside your{" "}
                  {COD_HANDOVER_MAX_RADIUS_KM} km Seller Convenience Zone.
                </p>
              )}

              <form className="seller-location-form" noValidate onSubmit={handleSubmitAcceptCod}>
                <div className="seller-field-group">
                  <div className="seller-field-header">
                    <Label htmlFor="cod-address">Public Handover Point label</Label>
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
                    id="cod-address"
                    onChange={(event) => setCodAddress(event.target.value)}
                    placeholder={
                      geocoding
                        ? "Resolving public location label from OpenStreetMap…"
                        : "Filled automatically when you select a public place or drop a pin"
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
                  <Label htmlFor="cod-landmark">
                    {pinSource === "custom_pin"
                      ? "Landmark note (required for custom pin)"
                      : "Landmark note (optional)"}
                  </Label>
                  <Input
                    aria-required={pinSource === "custom_pin"}
                    id="cod-landmark"
                    maxLength={200}
                    onChange={(event) => setCodLandmark(event.target.value)}
                    placeholder="e.g. Main park gate near the fountain"
                    required={pinSource === "custom_pin"}
                    value={codLandmark}
                  />
                </div>

                <div className="seller-field-group">
                  <Label htmlFor="cod-date">Handover date (WIB)</Label>
                  <Input
                    id="cod-date"
                    min={wibDate(Date.now())}
                    onChange={(event) => setCodDate(event.target.value)}
                    required
                    type="date"
                    value={codDate}
                  />
                  <Label htmlFor="cod-time">
                    <Clock aria-hidden="true" className="seller-inline-icon" /> Handover time (WIB)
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
                      The buyer receives only the chosen Handover Point and landmark. Your Home
                      Anchor and 2 km convenience zone are never shared.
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
                      ? "Saving Handover Point…"
                      : "Confirm & Schedule Handover"}
                  </Button>
                  <Button
                    className="w-full"
                    disabled={submittingAccept}
                    onClick={closeAcceptCod}
                    type="button"
                    variant="outline"
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            </section>
          </div>
        </main>
      ) : (
        <main aria-label="Orders" className="orders-page-main">
          <div className="orders-page-header">
            <div>
              <p className="eyebrow">Transactions, Chat & Handover</p>
              <h1>Orders ({orders.length})</h1>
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
                  All ({orders.length})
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
                  Incoming Orders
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
                  My Purchases
                </button>
              </div>
              <button
                className="seller-copy-btn"
                disabled={refreshing}
                onClick={() => void handleRefreshOrders()}
                type="button"
              >
                <RefreshCw aria-hidden="true" className="seller-inline-icon" />
                {refreshing ? "Loading…" : "Refresh"}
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
                <p>No orders in this tab yet.</p>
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
                            alt={`Photo of ${order.listingSnapshot.title}`}
                            src={order.listingSnapshot.photoDataUrl}
                          />
                        ) : (
                          <span aria-hidden="true">
                            <ImageIcon className="seller-inline-icon" /> No photo
                          </span>
                        )}
                      </div>
                      <div className="seller-listing-body">
                        <div className="seller-listing-topline">
                          <Badge>
                            {order.role === "seller" ? "Incoming Order (Seller)" : "Purchase (Buyer)"}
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
                          {order.role === "seller" ? "Buyer" : "Seller"}:{" "}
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

                  {order.status === "cancelled" ? (
                    <div className="seller-privacy-banner">
                      <p>
                        {order.cancelledByBuyerBlock
                          ? "Order cancelled after buyer contact block. Escrow refunded. The listing returned to sale."
                          : "Order cancelled."}
                        {order.strikeExpiresMs && order.role === "buyer" && (
                          <>
                            {" "}
                            Your Reliability Strike{" "}
                            {order.strikeExpiresMs > Date.now() ? "expires" : "expired"} on{" "}
                            {new Date(order.strikeExpiresMs).toLocaleDateString("en-GB")}.
                          </>
                        )}
                      </p>
                    </div>
                  ) : (
                    <OrderStepper status={order.status} />
                  )}

                  {/* Seller POV: Choose Handover Point & Schedule */}
                  {order.role === "seller" && order.status === "awaiting_seller" ? (
                    <div className="order-action-box">
                      <p className="seller-helper-text">
                        Buyer funds are held in simulated Escrow. Choose a nearby public Handover
                        Point within {COD_HANDOVER_MAX_RADIUS_KM} km of your Home Anchor and
                        schedule the handover.
                      </p>
                      <Button onClick={() => startAcceptCod(order)} size="lg" type="button">
                        Choose Handover Point & Schedule
                      </Button>
                    </div>
                  ) : null}

                  {/* Buyer POV waiting for Seller */}
                  {order.role === "buyer" && order.status === "awaiting_seller" ? (
                    <div className="order-info-box">
                      <p className="seller-helper-text">
                        Waiting for Seller <strong>{order.counterpartyName}</strong> to choose a
                        public Handover Point and schedule the handover.
                      </p>
                    </div>
                  ) : null}

                  {/* Scheduled Handover view */}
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
                          <p className="eyebrow">Scheduled Handover Point</p>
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
                                  Copied
                                </>
                              ) : (
                                <>
                                  <Copy aria-hidden="true" className="seller-inline-icon" /> Copy
                                  location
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
                            <strong>Landmark:</strong> {order.handoverLandmark}
                          </p>
                        ) : null}
                        {order.handoverTime ? (
                          <p className="order-handover-time">
                            <Clock aria-hidden="true" className="seller-inline-icon" /> Schedule:{" "}
                            <strong>
                              {order.handoverDate} {order.handoverTime} WIB
                            </strong>
                          </p>
                        ) : null}

                        {order.role === "buyer" ? (
                          <div className="order-buyer-confirm-box">
                            <p className="seller-helper-text">
                              Inspect the item in person against the Purchase Snapshot before
                              confirming receipt, or open a dispute if there is a Material Mismatch.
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
                                  ? "Completing transaction…"
                                  : "Confirm Item Received"}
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
                                  ? "Close Dispute Form"
                                  : "Open Dispute"}
                              </Button>
                            </div>

                            {complainingOrderId === order.id ? (
                              <form
                                className="order-complaint-form"
                                onSubmit={(event) => void handleSubmitComplaint(event, order.id)}
                              >
                                <p className="eyebrow">Dispute & Escrow Hold Form</p>

                                <div className="seller-field-group">
                                  <Label htmlFor={`dispute-reason-${order.id}`}>
                                    Dispute reason
                                  </Label>
                                  <select
                                    className="seller-select"
                                    id={`dispute-reason-${order.id}`}
                                    onChange={(event) =>
                                      setDisputeReason(event.target.value as DisputeReason)
                                    }
                                    value={disputeReason}
                                  >
                                    {DISPUTE_REASONS.map((reasonOption) => (
                                      <option key={reasonOption} value={reasonOption}>
                                        {reasonOption}
                                      </option>
                                    ))}
                                  </select>
                                </div>

                                <div className="seller-field-group">
                                  <Label htmlFor={`dispute-note-${order.id}`}>Details</Label>
                                  <textarea
                                    className="seller-textarea"
                                    id={`dispute-note-${order.id}`}
                                    maxLength={600}
                                    minLength={5}
                                    onChange={(event) => setDisputeNote(event.target.value)}
                                    placeholder="Describe the issue clearly (e.g. undisclosed defect or missing item)."
                                    required
                                    rows={3}
                                    value={disputeNote}
                                  />
                                </div>

                                <div className="seller-field-group">
                                  <Label htmlFor={`dispute-photo-${order.id}`}>
                                    Evidence photo (optional)
                                  </Label>
                                  <div className="seller-photo-field">
                                    <div className="seller-photo-preview">
                                      {disputePhotoUrl ? (
                                        <img alt="Evidence photo preview" src={disputePhotoUrl} />
                                      ) : (
                                        <span>
                                          <ImageIcon
                                            aria-hidden="true"
                                            className="seller-inline-icon"
                                          />
                                          {disputePhotoProcessing ? "Processing…" : "Optional"}
                                        </span>
                                      )}
                                    </div>
                                    <div className="seller-photo-actions">
                                      <input
                                        accept="image/*"
                                        capture="environment"
                                        className="visually-hidden"
                                        id={`dispute-photo-${order.id}`}
                                        onChange={(event) =>
                                          void handleDisputePhotoChange(event.target.files?.[0])
                                        }
                                        ref={disputePhotoInputRef}
                                        type="file"
                                      />
                                      <Button
                                        disabled={disputePhotoProcessing}
                                        onClick={() => disputePhotoInputRef.current?.click()}
                                        type="button"
                                        variant="outline"
                                      >
                                        <Camera aria-hidden="true" className="size-4" />
                                        {disputePhotoUrl
                                          ? "Replace Evidence Photo"
                                          : "Upload Evidence Photo"}
                                      </Button>
                                      {disputePhotoUrl ? (
                                        <button
                                          className="seller-photo-remove"
                                          onClick={() => setDisputePhotoUrl(null)}
                                          type="button"
                                        >
                                          Remove photo
                                        </button>
                                      ) : null}
                                    </div>
                                  </div>
                                  {disputePhotoError ? (
                                    <p className="seller-feedback-error" role="alert">
                                      {disputePhotoError}
                                    </p>
                                  ) : null}
                                </div>

                                <div className="seller-form-actions">
                                  <Button
                                    disabled={submittingComplaint || disputePhotoProcessing}
                                    type="submit"
                                  >
                                    {submittingComplaint
                                      ? "Submitting dispute…"
                                      : "Submit Dispute & Hold Escrow"}
                                  </Button>
                                  <Button
                                    disabled={submittingComplaint}
                                    onClick={() => setComplainingOrderId(null)}
                                    type="button"
                                    variant="outline"
                                  >
                                    Cancel
                                  </Button>
                                </div>
                              </form>
                            ) : null}
                          </div>
                        ) : (
                          <p className="seller-helper-text">
                            Waiting for Buyer <strong>{order.counterpartyName}</strong> to inspect
                            and confirm receipt at handover.
                          </p>
                        )}
                      </div>
                    </div>
                  ) : null}

                  {/* Disputed status banner */}
                  {order.status === "disputed" ? (
                    <div className="order-dispute-banner" role="alert">
                      <div className="order-dispute-header">
                        <AlertTriangle aria-hidden="true" className="size-5" />
                        <div>
                          <strong>
                            Dispute Opened · Simulated Escrow Held ({order.disputeReason ?? "Dispute"}
                            )
                          </strong>
                          <p>
                            {order.role === "seller"
                              ? `Buyer ${order.counterpartyName} opened a dispute. Review the details and approve a refund or escalate to Jualokal review.`
                              : "Your dispute was submitted. Simulated Escrow remains held while the Seller responds."}
                          </p>
                        </div>
                      </div>

                      {order.disputeNote ? (
                        <p className="order-dispute-note">
                          <strong>Buyer note:</strong> {order.disputeNote}
                        </p>
                      ) : null}

                      {order.disputePhotoUrl ? (
                        <div className="order-dispute-photo">
                          <img alt="Buyer dispute evidence photo" src={order.disputePhotoUrl} />
                        </div>
                      ) : null}

                      {order.role === "seller" ? (
                        <div className="order-dispute-actions">
                          <Button
                            disabled={resolvingDisputeOrderId === order.id}
                            onClick={() => void handleSellerApproveRefund(order)}
                            type="button"
                          >
                            <RotateCcw aria-hidden="true" className="size-4" />
                            {resolvingDisputeOrderId === order.id
                              ? "Processing…"
                              : "Approve Refund"}
                          </Button>
                          <Button
                            disabled={resolvingDisputeOrderId === order.id}
                            onClick={() => void handleSellerEscalateDispute(order)}
                            type="button"
                            variant="outline"
                          >
                            <Scale aria-hidden="true" className="size-4" />
                            Escalate to Admin
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {/* Under review status */}
                  {order.status === "under_review" ? (
                    <div className="order-under-review-banner" role="status">
                      <div className="order-dispute-header">
                        <Scale aria-hidden="true" className="size-5" />
                        <div>
                          <strong>Simulated Escrow Held — Under Jualokal Admin Review</strong>
                          <p>
                            This dispute ({order.disputeReason ?? "Transaction issue"}) is under
                            review. Simulated Escrow remains held until a decision is recorded.
                          </p>
                        </div>
                      </div>
                      {order.disputeNote ? (
                        <p className="order-dispute-note">
                          <strong>Dispute details:</strong> {order.disputeNote}
                        </p>
                      ) : null}
                      {order.disputePhotoUrl ? (
                        <div className="order-dispute-photo">
                          <img alt="Dispute evidence photo" src={order.disputePhotoUrl} />
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {/* Refunded status */}
                  {order.status === "refunded" ? (
                    <div className="order-refunded-banner" role="status">
                      <RotateCcw aria-hidden="true" className="size-5" />
                      <div>
                        <strong>Refund Completed · Simulated Escrow Returned to Buyer</strong>
                        <p>
                          Simulated Escrow was refunded to the Buyer and the listing returned to
                          sale.
                        </p>
                      </div>
                    </div>
                  ) : null}

                  {/* Completed state */}
                  {order.status === "completed" ? (
                    <div className="order-completed-banner">
                      <CheckCircle2 aria-hidden="true" className="size-5" />
                      <div>
                        <strong>Transaction Completed</strong>
                        <p>
                          Simulated Escrow was released to the Seller and Member Tier progress was
                          updated.
                        </p>
                      </div>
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
