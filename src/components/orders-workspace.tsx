import { MessagesLink } from "./messages-link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Home,
  ImageIcon,
  MapPin,
  Plus,
  RefreshCw,
  RotateCcw,
  Scale,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  Store,
  Trash2,
} from "lucide-react";

import {
  COD_HANDOVER_MAX_RADIUS_KM,
  formatCancellationReasonLabel,
  formatDistanceKm,
  formatEscrowStatusLabel,
  formatOrderStatusLabel,
  formatPaymentMethodLabel,
  haversineDistanceKm,
  isActiveOrderStatus,
  MATERIAL_MISMATCH_REASONS,
  type MarketplaceOrderItem,
  type MaterialMismatchReasonLabel,
  type OrderStatus,
} from "@/buyer-domain";
import {
  HANDOVER_LATE_CANCELLATION_CUTOFF_MS,
  isLateCancellation,
} from "@/handover-lifecycle";
import {
  DEMO_PRESENCE_HELPER_PRESETS,
  HANDOVER_MAX_USABLE_ACCURACY_METERS,
  HANDOVER_PRESENCE_RADIUS_METERS,
  isPresenceEligibleForWindow,
  isWithinAgreedHandoverWindow,
  type DemoPresenceHelperPreset,
  type HandoverPresenceRecord,
} from "@/handover-presence";
import {
  canOpenIncompleteMeetingDispute,
  canProposeRepeatMeeting,
  HANDOVER_NO_SHOW_GRACE_MS,
  hasSingleUnmatchedDeclaration,
  isMeetingClosedOrEnded,
  isPastNoShowGracePeriod,
  MAX_HANDOVER_MEETINGS,
} from "@/handover-resolution";
import { HandoverLocationMap } from "@/components/handover-location-map";
import { ChatPanel } from "@/components/chat-panel";
import { PhotoUploader } from "@/components/photo-uploader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatRupiah } from "@/format";
import {
  fetchNearbyPublicPlaces,
  isPublicHandoverDistance,
  HANDOVER_PLACES_TIMEOUT_MS,
  type HandoverPointSource,
  type PublicHandoverPlace,
} from "@/handover-places";
import {
  buildDefaultProposedWindows,
  computeWindowEndTime,
  formatHandoverWindowLabel,
  formatWibDate,
  formatWibDateTime,
  HANDOVER_MAX_PROPOSED_WINDOWS,
  HANDOVER_MIN_PROPOSED_WINDOWS,
  HANDOVER_RESCHEDULE_CUTOFF_MS,
  HANDOVER_WINDOW_START_SLOTS,
  isWithinRescheduleCutoff,
  windowRequiresWellLitPublicPoint,
  type HandoverWindowInput,
} from "@/handover-schedule";
import { offsetPoint, type MapPoint } from "@/map-points";
import {
  formatSnapPaymentStatusLabel,
  type SnapPaymentSessionView,
} from "@/payment-domain";
import type { SafetyCategory } from "@/safety";
import type { SellerProfileState } from "@/seller-domain";
import { formatMemberTierLabel } from "@/trust";
import { getMyOrders } from "@/utils/buyer";
import {
  acceptHandoverRepeatMeeting,
  acceptProposedHandoverWindow,
  approveOrderRefund,
  cancelPaidOrder,
  closeIncompleteHandoverOrderMeeting,
  confirmOrderHandoverDeclaration,
  escalateOrderDispute,
  openIncompleteHandoverDispute,
  proposeHandoverRepeatMeeting,
  proposeHandoverSchedule,
  recordOrderHandoverPresence,
  reportOrderNoShow,
  requestHandoverReschedule,
  requestHandoverScheduleAdjustment,
  reviewHandoverReschedule,
  reviewHandoverScheduleAdjustment,
  submitMaterialMismatch,
} from "@/utils/orders";
import { getMyPaymentSessions } from "@/utils/payments";
import { fileSafetyReport } from "@/utils/safety";

const NOMINATIM_TIMEOUT_MS = 6_000;

const ORDER_STEPS = [
  { step: 1, label: "Proposal" },
  { step: 2, label: "Agreement" },
  { step: 3, label: "In-Person Handover" },
  { step: 4, label: "Completed" },
] as const;

function getOrderStepNumber(status: OrderStatus): number {
  if (status === "awaiting_seller") return 1;
  if (status === "schedule_proposed") return 2;
  if (status === "handover_scheduled" || status === "disputed" || status === "under_review") {
    return 3;
  }
  if (status === "completed" || status === "refunded") return 4;
  return 1;
}

function formatSlotRangeLabel(startTime: string): string {
  const endTime = computeWindowEndTime(startTime);
  return endTime ? `${startTime}–${endTime} WIB` : `${startTime} WIB`;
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
  embeddedInShell?: boolean;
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
  embeddedInShell = false,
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
  const [customPoint, setCustomPoint] = useState<MapPoint | null>(null);
  const [pinSource, setPinSource] = useState<HandoverPointSource>("osm_directory");
  const [customPickerOpen, setCustomPickerOpen] = useState(false);
  const [selectedPlaceId, setSelectedPlaceId] = useState<string | null>(null);
  const [directory, setDirectory] = useState<{ anchor: MapPoint; places: PublicHandoverPlace[] } | null>(null);
  const [placesStatus, setPlacesStatus] = useState<PlacesLookupStatus>("idle");
  const [placesNotice, setPlacesNotice] = useState<string | null>(null);

  const [codAddress, setCodAddress] = useState("");
  const [codLandmark, setCodLandmark] = useState("");
  const [proposedWindows, setProposedWindows] = useState<HandoverWindowInput[]>(() =>
    buildDefaultProposedWindows(Date.now(), Date.now()),
  );
  const [publicAndWellLit, setPublicAndWellLit] = useState(false);
  const [frontGateOptIn, setFrontGateOptIn] = useState(false);
  const [geocoding, setGeocoding] = useState(false);
  const [geocodeFallbackNotice, setGeocodeFallbackNotice] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [submittingAccept, setSubmittingAccept] = useState(false);
  const [acceptError, setAcceptError] = useState<string | null>(null);

  // Buyer agreement & adjustment state
  const [acceptingWindowKey, setAcceptingWindowKey] = useState<string | null>(null);
  const [adjustingOrderId, setAdjustingOrderId] = useState<string | null>(null);
  const [adjustmentDate, setAdjustmentDate] = useState(() =>
    formatWibDate(Date.now() + 24 * 60 * 60 * 1000),
  );
  const [adjustmentTime, setAdjustmentTime] = useState<string>("16:00");
  const [submittingAdjustment, setSubmittingAdjustment] = useState(false);
  const [reviewingAdjustmentKey, setReviewingAdjustmentKey] = useState<string | null>(null);

  // Agreed handover reschedule state (one reschedule per order, strictly > 12h before start)
  const [reschedulingOrderId, setReschedulingOrderId] = useState<string | null>(null);
  const [rescheduleDate, setRescheduleDate] = useState(() =>
    formatWibDate(Date.now() + 48 * 60 * 60 * 1000),
  );
  const [rescheduleTime, setRescheduleTime] = useState<string>("16:00");
  const [submittingReschedule, setSubmittingReschedule] = useState(false);
  const [reviewingRescheduleKey, setReviewingRescheduleKey] = useState<string | null>(null);
  const [clockNowMs, setClockNowMs] = useState(() => Date.now());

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

  // Handover presence verification state
  const [checkingPresenceOrderId, setCheckingPresenceOrderId] = useState<string | null>(null);
  const [demoPresencePresetByOrder, setDemoPresencePresetByOrder] = useState<
    Record<string, DemoPresenceHelperPreset>
  >({});

  // Order cancellation state
  const [cancellingOrderId, setCancellingOrderId] = useState<string | null>(null);
  const [submittingCancelOrderId, setSubmittingCancelOrderId] = useState<string | null>(null);

  // No-show, incomplete meeting, repeat, and Admin dispute state
  const [reportingNoShowOrderId, setReportingNoShowOrderId] = useState<string | null>(null);
  const [submittingNoShowOrderId, setSubmittingNoShowOrderId] = useState<string | null>(null);
  const [closingMeetingOrderId, setClosingMeetingOrderId] = useState<string | null>(null);
  const [proposingRepeatOrderId, setProposingRepeatOrderId] = useState<string | null>(null);
  const [repeatWindows, setRepeatWindows] = useState<HandoverWindowInput[]>(() =>
    buildDefaultProposedWindows(Date.now(), Date.now()),
  );
  const [submittingRepeatProposal, setSubmittingRepeatProposal] = useState(false);
  const [acceptingRepeatWindowKey, setAcceptingRepeatWindowKey] = useState<string | null>(null);
  const [openingDisputeOrderId, setOpeningDisputeOrderId] = useState<string | null>(null);
  const [incompleteDisputeNote, setIncompleteDisputeNote] = useState("");
  const [submittingIncompleteDispute, setSubmittingIncompleteDispute] = useState(false);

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
      (order.status === "awaiting_seller" ||
        (order.status === "schedule_proposed" && order.pendingAdjustment?.status === "pending") ||
        (order.status === "handover_scheduled" && order.rescheduleRequest?.status === "pending") ||
        order.status === "disputed"),
  ).length;

  const publicPlaces =
    directory &&
    directory.anchor.lat === seller.homeAnchor?.lat &&
    directory.anchor.lng === seller.homeAnchor.lng
      ? directory.places
      : [];
  const selectedPlace =
    selectedPlaceId !== null
      ? publicPlaces.find((place) => place.id === selectedPlaceId) ?? null
      : null;
  const codPoint = pinSource === "osm_directory" ? selectedPlace?.point ?? null : customPoint;
  const isFrontGateSelected = pinSource === "front_gate" && frontGateOptIn;
  const effectiveMapPoint = isFrontGateSelected ? seller.homeAnchor : codPoint;
  const codDistanceKm =
    effectiveMapPoint && seller.homeAnchor
      ? haversineDistanceKm(seller.homeAnchor, effectiveMapPoint)
      : null;
  const codOutOfBounds =
    !isFrontGateSelected &&
    codDistanceKm !== null &&
    codDistanceKm > COD_HANDOVER_MAX_RADIUS_KM;

  const publicCoordinates =
    !isFrontGateSelected && codPoint && codDistanceKm !== null && isPublicHandoverDistance(codDistanceKm)
      ? `${codPoint.lat}, ${codPoint.lng}`
      : null;

  const proposalHasEveningWindow = proposedWindows.some((win) =>
    windowRequiresWellLitPublicPoint({
      startTime: win.startTime,
      endTime: computeWindowEndTime(win.startTime) ?? "",
    }),
  );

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
        setDirectory(null);
        setPlacesStatus("empty");
        setPlacesNotice(
          `No OpenStreetMap public places were found within ${COD_HANDOVER_MAX_RADIUS_KM} km. Drop a custom public pin with a required landmark, or retry the lookup.`,
        );
        setCustomPickerOpen(true);
        setPinSource("custom_pin");
        setSelectedPlaceId(null);
      } else {
        setDirectory({ anchor, places });
        setPlacesStatus("success");
        setPlacesNotice(null);
      }
    } catch {
      if (placesAbortRef.current !== controller) return;
      setDirectory(null);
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
    (order) =>
      order.status === "awaiting_seller" ||
      order.status === "schedule_proposed" ||
      order.status === "handover_scheduled",
  );

  // Keep the 12-hour reschedule cutoff synchronized with the live clock.
  const nextRescheduleCutoffMs = orders.reduce<number | null>((earliest, order) => {
    if (order.status !== "handover_scheduled" || !order.agreedSchedule || order.rescheduleRequest) {
      return earliest;
    }
    const cutoff = order.agreedSchedule.window.startMs - HANDOVER_RESCHEDULE_CUTOFF_MS;
    if (cutoff <= clockNowMs) return earliest;
    return earliest === null ? cutoff : Math.min(earliest, cutoff);
  }, null);

  useEffect(() => {
    if (nextRescheduleCutoffMs === null) return;
    const delay = Math.min(Math.max(1, nextRescheduleCutoffMs - Date.now() + 1), 2_147_483_647);
    const timer = window.setTimeout(() => setClockNowMs(Date.now()), delay);
    return () => window.clearTimeout(timer);
  }, [nextRescheduleCutoffMs]);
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
    setCopiedId(null);
    setCustomPoint(null);
    setPinSource("osm_directory");
    setCustomPickerOpen(false);
    setSelectedPlaceId(null);
    setDirectory(null);
    setPlacesStatus("idle");
    setPlacesNotice(null);
    setCodAddress("");
    setCodLandmark("");
    setProposedWindows(buildDefaultProposedWindows(Date.now(), order.createdAtMs));
    setPublicAndWellLit(false);
    setFrontGateOptIn(false);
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
    setFrontGateOptIn(false);
    setCustomPickerOpen(false);
    setCustomPoint(null);
    setCodAddress(place.address);
    setGeocodeFallbackNotice(null);
    setAcceptError(null);
  }

  function handleOpenCustomPicker() {
    if (pinSource === "osm_directory") setCodAddress("");
    setCustomPickerOpen(true);
    setPinSource("custom_pin");
    setFrontGateOptIn(false);
    setSelectedPlaceId(null);
    setAcceptError(null);
  }

  function handleToggleFrontGateOptIn(checked: boolean) {
    setFrontGateOptIn(checked);
    setAcceptError(null);
    if (checked) {
      geocodeAbortRef.current?.abort();
      geocodeAbortRef.current = null;
      setGeocoding(false);
      setPinSource("front_gate");
      setCustomPickerOpen(false);
      setSelectedPlaceId(null);
      setPublicAndWellLit(false);
      setGeocodeFallbackNotice(null);
    } else {
      setPinSource(selectedPlaceId ? "osm_directory" : "custom_pin");
    }
  }

  function handleUpdateWindow(index: number, field: "date" | "startTime", value: string) {
    setProposedWindows((current) =>
      current.map((entry, idx) => (idx === index ? { ...entry, [field]: value } : entry)),
    );
    setAcceptError(null);
  }

  function handleAddWindow() {
    setProposedWindows((current) => {
      if (current.length >= HANDOVER_MAX_PROPOSED_WINDOWS) return current;
      const last = current[current.length - 1];
      const baseDate = last?.date || formatWibDate(Date.now() + 24 * 60 * 60 * 1000);
      const usedKeys = new Set(current.map((item) => `${item.date}_${item.startTime}`));
      const nextSlot =
        HANDOVER_WINDOW_START_SLOTS.find((slot) => !usedKeys.has(`${baseDate}_${slot}`)) ??
        "17:00";
      return [...current, { date: baseDate, startTime: nextSlot }];
    });
    setAcceptError(null);
  }

  function handleRemoveWindow(index: number) {
    setProposedWindows((current) => {
      if (current.length <= HANDOVER_MIN_PROPOSED_WINDOWS) return current;
      return current.filter((_, idx) => idx !== index);
    });
    setAcceptError(null);
  }

  async function handlePickCodPoint(point: MapPoint) {
    setPinSource("custom_pin");
    setFrontGateOptIn(false);
    setCustomPickerOpen(true);
    setSelectedPlaceId(null);
    if (!seller.homeAnchor || !isPublicHandoverDistance(haversineDistanceKm(seller.homeAnchor, point))) {
      geocodeAbortRef.current?.abort();
      geocodeAbortRef.current = null;
      setGeocoding(false);
      setCustomPoint(null);
      setCodAddress("");
      setGeocodeFallbackNotice(null);
      setAcceptError("Choose a public point within 2 km and separate from your private Home Anchor.");
      return;
    }
    setCustomPoint(point);
    setCodAddress("");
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
    if (!seller.homeAnchor || !isPublicHandoverDistance(haversineDistanceKm(seller.homeAnchor, point))) return;
    geocodeAbortRef.current?.abort();
    geocodeAbortRef.current = null;
    setGeocoding(false);
    setPinSource("custom_pin");
    setFrontGateOptIn(false);
    setCustomPickerOpen(true);
    setSelectedPlaceId(null);
    setCustomPoint(point);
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

    if (isFrontGateSelected) {
      if (acceptingOrder.buyerMemberTier !== "trusted") {
        setAcceptError("Front gate handover is available only when the buyer is a Trusted Member.");
        return;
      }
      if (proposalHasEveningWindow) {
        setAcceptError(
          "Front gate handover is only allowed when all offered windows finish by 18:00 WIB. Choose a public, well-lit point for windows from 18:00 WIB.",
        );
        return;
      }
      if (codLandmark.trim().length < 3) {
        setAcceptError(
          "Add a front-gate landmark note (at least 3 characters) so the buyer knows where to meet outside.",
        );
        return;
      }
    } else {
      if (!codPoint || codDistanceKm === 0) {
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
      if (proposalHasEveningWindow && !publicAndWellLit) {
        setAcceptError(
          "Windows from 18:00 WIB require confirming a public, well-lit Handover Point.",
        );
        return;
      }
    }

    if (proposedWindows.length < HANDOVER_MIN_PROPOSED_WINDOWS) {
      setAcceptError(
        `Propose at least ${HANDOVER_MIN_PROPOSED_WINDOWS} distinct future 30-minute WIB windows.`,
      );
      return;
    }

    const effectiveAddress = isFrontGateSelected
      ? "Seller front gate (private for this transaction)"
      : codAddress.trim() || (codPoint ? formatCoordsFallback(codPoint) : "");

    setSubmittingAccept(true);
    try {
      const result = await proposeHandoverSchedule({
        data: {
          orderId: acceptingOrder.id,
          handoverPoint: isFrontGateSelected ? null : codPoint,
          handoverPointSource: isFrontGateSelected ? "front_gate" : pinSource,
          handoverAddress: effectiveAddress,
          handoverLandmark: codLandmark.trim() || null,
          publicAndWellLit: !isFrontGateSelected && publicAndWellLit,
          frontGateOptIn: isFrontGateSelected,
          windows: proposedWindows,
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
        text: `Handover Schedule proposed for "${result.order.listingSnapshot.title}" (${result.order.scheduleProposal?.windows.length ?? proposedWindows.length} windows). Waiting for buyer agreement.`,
      });
    } catch (error) {
      setAcceptError(
        error instanceof Error
          ? error.message
          : "Could not save the Handover Schedule proposal. Please try again.",
      );
    } finally {
      setSubmittingAccept(false);
    }
  }

  async function handleBuyerAcceptWindow(order: MarketplaceOrderItem, windowId: string) {
    setOrderNotice(null);
    const key = `${order.id}:${windowId}`;
    setAcceptingWindowKey(key);
    try {
      const result = await acceptProposedHandoverWindow({
        data: { orderId: order.id, windowId },
      });
      if (!result.ok) {
        setOrderNotice({ kind: "error", text: result.message });
        return;
      }
      onOrdersChange(
        orders.map((item) => (item.id === result.order.id ? result.order : item)),
      );
      if (adjustingOrderId === order.id) setAdjustingOrderId(null);
      const agreed = result.order.agreedSchedule?.window;
      setOrderNotice({
        kind: "success",
        text: agreed
          ? `Handover Schedule agreed for "${result.order.listingSnapshot.title}" on ${formatHandoverWindowLabel(agreed)}.`
          : `Handover Schedule agreed for "${result.order.listingSnapshot.title}".`,
      });
    } catch {
      setOrderNotice({
        kind: "error",
        text: "Could not accept the handover window. Please try again.",
      });
    } finally {
      setAcceptingWindowKey(null);
    }
  }

  function openBuyerAdjustmentForm(order: MarketplaceOrderItem) {
    setAdjustingOrderId(order.id);
    const defaults = buildDefaultProposedWindows(Date.now(), order.createdAtMs);
    const offeredIds = new Set(order.scheduleProposal?.windows.map((w) => w.id) ?? []);
    const candidateDate = defaults[0]?.date ?? formatWibDate(Date.now() + 24 * 60 * 60 * 1000);
    const candidateTime =
      HANDOVER_WINDOW_START_SLOTS.find(
        (slot) =>
          !offeredIds.has(`${candidateDate}_${slot}`) &&
          (order.handoverPointKind !== "front_gate" ||
            !windowRequiresWellLitPublicPoint({
              startTime: slot,
              endTime: computeWindowEndTime(slot) ?? "",
            })),
      ) ?? "16:00";
    setAdjustmentDate(candidateDate);
    setAdjustmentTime(candidateTime);
    setOrderNotice(null);
  }

  async function handleBuyerRequestAdjustment(
    event: FormEvent<HTMLFormElement>,
    order: MarketplaceOrderItem,
  ) {
    event.preventDefault();
    setOrderNotice(null);
    setSubmittingAdjustment(true);
    try {
      const result = await requestHandoverScheduleAdjustment({
        data: {
          orderId: order.id,
          date: adjustmentDate,
          startTime: adjustmentTime,
        },
      });
      if (!result.ok) {
        setOrderNotice({ kind: "error", text: result.message });
        return;
      }
      onOrdersChange(
        orders.map((item) => (item.id === result.order.id ? result.order : item)),
      );
      setAdjustingOrderId(null);
      const reqWindow = result.order.pendingAdjustment?.window;
      setOrderNotice({
        kind: "success",
        text: reqWindow
          ? `Adjustment requested for ${formatHandoverWindowLabel(reqWindow)}. Waiting for seller approval.`
          : "Adjustment request sent. Waiting for seller approval.",
      });
    } catch {
      setOrderNotice({
        kind: "error",
        text: "Could not send the schedule adjustment request. Please try again.",
      });
    } finally {
      setSubmittingAdjustment(false);
    }
  }

  async function handleSellerReviewAdjustment(
    order: MarketplaceOrderItem,
    decision: "approve" | "decline",
  ) {
    setOrderNotice(null);
    const key = `${order.id}:${decision}`;
    setReviewingAdjustmentKey(key);
    try {
      const result = await reviewHandoverScheduleAdjustment({
        data: { orderId: order.id, decision },
      });
      if (!result.ok) {
        setOrderNotice({ kind: "error", text: result.message });
        return;
      }
      onOrdersChange(
        orders.map((item) => (item.id === result.order.id ? result.order : item)),
      );
      if (decision === "approve") {
        const agreed = result.order.agreedSchedule?.window;
        setOrderNotice({
          kind: "success",
          text: agreed
            ? `Buyer adjustment approved. Handover Schedule agreed for ${formatHandoverWindowLabel(agreed)}.`
            : "Buyer adjustment approved. Handover Schedule is now agreed.",
        });
      } else {
        setOrderNotice({
          kind: "success",
          text: "Buyer adjustment declined. Your original offered windows remain available.",
        });
      }
    } catch {
      setOrderNotice({
        kind: "error",
        text: "Could not review the adjustment request. Please try again.",
      });
    } finally {
      setReviewingAdjustmentKey(null);
    }
  }

  function openBuyerRescheduleForm(order: MarketplaceOrderItem) {
    setReschedulingOrderId(order.id);
    const currentWin = order.agreedSchedule?.window;
    const defaults = buildDefaultProposedWindows(Date.now(), order.createdAtMs);
    const candidateDate =
      currentWin?.date ?? defaults[0]?.date ?? formatWibDate(Date.now() + 48 * 60 * 60 * 1000);
    const candidateTime =
      HANDOVER_WINDOW_START_SLOTS.find(
        (slot) =>
          `${candidateDate}_${slot}` !== currentWin?.id &&
          (order.handoverPointKind !== "front_gate" ||
            !windowRequiresWellLitPublicPoint({
              startTime: slot,
              endTime: computeWindowEndTime(slot) ?? "",
            })) &&
          (order.handoverPointPublicWellLit ||
            !windowRequiresWellLitPublicPoint({
              startTime: slot,
              endTime: computeWindowEndTime(slot) ?? "",
            })),
      ) ?? "15:00";
    setRescheduleDate(candidateDate);
    setRescheduleTime(candidateTime);
    setOrderNotice(null);
  }

  async function handleBuyerRequestReschedule(
    event: FormEvent<HTMLFormElement>,
    order: MarketplaceOrderItem,
  ) {
    event.preventDefault();
    setOrderNotice(null);
    setSubmittingReschedule(true);
    try {
      const result = await requestHandoverReschedule({
        data: {
          orderId: order.id,
          date: rescheduleDate,
          startTime: rescheduleTime,
        },
      });
      if (!result.ok) {
        setOrderNotice({ kind: "error", text: result.message });
        return;
      }
      onOrdersChange(
        orders.map((item) => (item.id === result.order.id ? result.order : item)),
      );
      setReschedulingOrderId(null);
      const reqWin = result.order.rescheduleRequest?.window;
      setOrderNotice({
        kind: "success",
        text: reqWin
          ? `Reschedule requested for ${formatHandoverWindowLabel(reqWin)}. Your original appointment remains active until the seller approves.`
          : "Reschedule request sent. Your original appointment remains active until the seller approves.",
      });
    } catch {
      setOrderNotice({
        kind: "error",
        text: "Could not send the reschedule request. Please try again.",
      });
    } finally {
      setSubmittingReschedule(false);
    }
  }

  async function handleSellerReviewReschedule(
    order: MarketplaceOrderItem,
    decision: "approve" | "decline",
  ) {
    setOrderNotice(null);
    const key = `${order.id}:${decision}`;
    setReviewingRescheduleKey(key);
    try {
      const result = await reviewHandoverReschedule({
        data: { orderId: order.id, decision },
      });
      if (!result.ok) {
        setOrderNotice({ kind: "error", text: result.message });
        return;
      }
      onOrdersChange(
        orders.map((item) => (item.id === result.order.id ? result.order : item)),
      );
      window.dispatchEvent(new Event("jualokal-orders-changed"));
      if (decision === "approve") {
        const nextWin = result.order.agreedSchedule?.window;
        setOrderNotice({
          kind: "success",
          text: nextWin
            ? `Reschedule approved. Handover Schedule updated to ${formatHandoverWindowLabel(nextWin)}.`
            : "Reschedule approved. Handover Schedule has been updated.",
        });
      } else {
        setOrderNotice({
          kind: "success",
          text: "Reschedule request declined. The original agreed appointment remains active.",
        });
      }
    } catch {
      setOrderNotice({
        kind: "error",
        text: "Could not review the reschedule request. Please try again.",
      });
    } finally {
      setReviewingRescheduleKey(null);
    }
  }

  async function handleCancelOrder(order: MarketplaceOrderItem) {
    setOrderNotice(null);
    setSubmittingCancelOrderId(order.id);
    try {
      const result = await cancelPaidOrder({ data: { orderId: order.id } });
      if (!result.ok) {
        setOrderNotice({ kind: "error", text: result.message });
        return;
      }
      onOrdersChange(
        orders.map((item) => (item.id === result.order.id ? result.order : item)),
      );
      setCancellingOrderId(null);
      window.dispatchEvent(new Event("jualokal-orders-changed"));
      const relistText =
        result.order.relistOutcome === "active"
          ? " The listing returned to sale."
          : result.order.relistOutcome === "paused"
            ? " The listing was paused based on seller listing capacity or account status."
            : "";
      const strikeText = result.order.strikeExpiresMs
        ? " A private 30-day Reliability Strike was recorded on your account."
        : "";
      setOrderNotice({
        kind: "success",
        text: `${formatCancellationReasonLabel(result.order.cancellationReason)}. Simulated Escrow refunded to the Buyer.${relistText}${strikeText}`,
      });
    } catch {
      setOrderNotice({
        kind: "error",
        text: "Could not cancel this order. Please try again.",
      });
    } finally {
      setSubmittingCancelOrderId(null);
    }
  }

  function formatPresenceStatusText(
    presence: HandoverPresenceRecord | null | undefined,
    windowStartMs: number | null,
    windowEndMs: number | null,
  ): string {
    if (!presence) return "Not checked yet";
    const timeText = formatWibDateTime(presence.timestampMs);
    const accText =
      presence.accuracyM !== null ? ` · reported accuracy ${presence.accuracyM} m` : "";
    const helperTag = presence.source === "demo_helper" ? " (Classroom helper)" : "";
    if (
      presence.eligible &&
      windowStartMs !== null &&
      windowEndMs !== null &&
      isPresenceEligibleForWindow(presence, windowStartMs, windowEndMs)
    ) {
      return `Verified within ${HANDOVER_PRESENCE_RADIUS_METERS} m at ${timeText}${accText}${helperTag}`;
    }
    if (presence.result === "poor_accuracy") {
      return `Poor accuracy${accText} at ${timeText} — step outdoors and retry${helperTag}`;
    }
    if (presence.result === "outside_radius") {
      return `Outside ${HANDOVER_PRESENCE_RADIUS_METERS} m zone at ${timeText}${accText}${helperTag}`;
    }
    if (presence.result === "permission_denied") {
      return `Location permission denied at ${timeText} — confirmation unavailable${helperTag}`;
    }
    if (presence.result === "outside_window") {
      return `Checked outside the agreed handover window at ${timeText}${helperTag}`;
    }
    return `Location unavailable at ${timeText}${helperTag}`;
  }

  async function handleDevicePresenceCheck(order: MarketplaceOrderItem) {
    setOrderNotice(null);
    setCheckingPresenceOrderId(order.id);
    try {
      if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
        const result = await recordOrderHandoverPresence({
          data: {
            orderId: order.id,
            reading: null,
            permissionDenied: false,
            demoPreset: null,
          },
        });
        if (!result.ok) {
          setOrderNotice({ kind: "error", text: result.message });
          return;
        }
        onOrdersChange(
          orders.map((item) => (item.id === result.order.id ? result.order : item)),
        );
        setOrderNotice({ kind: "error", text: result.message });
        return;
      }

      const geoResult = await new Promise<
        | { ok: true; lat: number; lng: number; accuracyM: number }
        | { ok: false; permissionDenied: boolean }
      >((resolve) => {
        navigator.geolocation.getCurrentPosition(
          (position) => {
            resolve({
              ok: true,
              lat: position.coords.latitude,
              lng: position.coords.longitude,
              accuracyM: position.coords.accuracy,
            });
          },
          (error) => {
            resolve({
              ok: false,
              permissionDenied: error.code === 1,
            });
          },
          {
            enableHighAccuracy: true,
            timeout: 10_000,
            maximumAge: 0,
          },
        );
      });

      const result = await recordOrderHandoverPresence({
        data: {
          orderId: order.id,
          reading: geoResult.ok
            ? {
                lat: geoResult.lat,
                lng: geoResult.lng,
                accuracyM: geoResult.accuracyM,
              }
            : null,
          permissionDenied: !geoResult.ok && geoResult.permissionDenied,
          demoPreset: null,
        },
      });
      if (!result.ok) {
        setOrderNotice({ kind: "error", text: result.message });
        return;
      }
      onOrdersChange(
        orders.map((item) => (item.id === result.order.id ? result.order : item)),
      );
      window.dispatchEvent(new Event("jualokal-orders-changed"));
      setOrderNotice({
        kind: result.presence.eligible ? "success" : "error",
        text: result.message,
      });
    } catch {
      setOrderNotice({
        kind: "error",
        text: "Could not complete the one-time presence check. Please try again.",
      });
    } finally {
      setCheckingPresenceOrderId(null);
    }
  }

  async function handleDemoPresenceHelper(order: MarketplaceOrderItem) {
    setOrderNotice(null);
    setCheckingPresenceOrderId(order.id);
    const preset = demoPresencePresetByOrder[order.id] ?? "eligible_5m";
    try {
      const result = await recordOrderHandoverPresence({
        data: {
          orderId: order.id,
          reading: null,
          permissionDenied: false,
          demoPreset: preset,
        },
      });
      if (!result.ok) {
        setOrderNotice({ kind: "error", text: result.message });
        return;
      }
      onOrdersChange(
        orders.map((item) => (item.id === result.order.id ? result.order : item)),
      );
      window.dispatchEvent(new Event("jualokal-orders-changed"));
      setOrderNotice({
        kind: result.presence.eligible ? "success" : "error",
        text: result.message,
      });
    } catch {
      setOrderNotice({
        kind: "error",
        text: "Could not run the classroom presence helper. Please try again.",
      });
    } finally {
      setCheckingPresenceOrderId(null);
    }
  }

  async function handleConfirmHandoverDeclaration(order: MarketplaceOrderItem) {
    setOrderNotice(null);
    setConfirmingOrderId(order.id);
    try {
      const result = await confirmOrderHandoverDeclaration({
        data: { orderId: order.id },
      });
      if (!result.ok) {
        setOrderNotice({ kind: "error", text: result.message });
        return;
      }

      onOrdersChange(
        orders.map((item) => (item.id === result.order.id ? result.order : item)),
      );
      window.dispatchEvent(new Event("jualokal-orders-changed"));
      if (complainingOrderId === order.id && result.completed) {
        setComplainingOrderId(null);
      }
      setOrderNotice({
        kind: "success",
        text: result.completed
          ? `${result.message} (Seller Member Tier: ${formatMemberTierLabel(result.sellerNextTier)}, ${result.sellerHandoverCount} successful handovers).`
          : result.message,
      });
    } catch {
      setOrderNotice({
        kind: "error",
        text: "Could not record your handover confirmation. Please try again.",
      });
    } finally {
      setConfirmingOrderId(null);
    }
  }

  async function handleReportNoShow(order: MarketplaceOrderItem) {
    setOrderNotice(null);
    setSubmittingNoShowOrderId(order.id);
    try {
      const result = await reportOrderNoShow({ data: { orderId: order.id } });
      if (!result.ok) {
        setOrderNotice({ kind: "error", text: result.message });
        return;
      }
      onOrdersChange(
        orders.map((item) => (item.id === result.order.id ? result.order : item)),
      );
      setReportingNoShowOrderId(null);
      window.dispatchEvent(new Event("jualokal-orders-changed"));
      setOrderNotice({ kind: "success", text: result.message });
    } catch {
      setOrderNotice({
        kind: "error",
        text: "Could not report no-show. Please try again.",
      });
    } finally {
      setSubmittingNoShowOrderId(null);
    }
  }

  async function handleCloseIncompleteMeeting(order: MarketplaceOrderItem) {
    setOrderNotice(null);
    setClosingMeetingOrderId(order.id);
    try {
      const result = await closeIncompleteHandoverOrderMeeting({
        data: { orderId: order.id },
      });
      if (!result.ok) {
        setOrderNotice({ kind: "error", text: result.message });
        return;
      }
      onOrdersChange(
        orders.map((item) => (item.id === result.order.id ? result.order : item)),
      );
      window.dispatchEvent(new Event("jualokal-orders-changed"));
      setOrderNotice({ kind: "success", text: result.message });
    } catch {
      setOrderNotice({
        kind: "error",
        text: "Could not close the incomplete meeting. Please try again.",
      });
    } finally {
      setClosingMeetingOrderId(null);
    }
  }

  function openRepeatProposalForm(order: MarketplaceOrderItem) {
    setProposingRepeatOrderId(order.id);
    setRepeatWindows(buildDefaultProposedWindows(Date.now(), order.createdAtMs));
    setOrderNotice(null);
  }

  async function handleProposeRepeat(
    event: FormEvent<HTMLFormElement>,
    order: MarketplaceOrderItem,
  ) {
    event.preventDefault();
    setOrderNotice(null);
    setSubmittingRepeatProposal(true);
    try {
      const result = await proposeHandoverRepeatMeeting({
        data: {
          orderId: order.id,
          windows: repeatWindows,
        },
      });
      if (!result.ok) {
        setOrderNotice({ kind: "error", text: result.message });
        return;
      }
      onOrdersChange(
        orders.map((item) => (item.id === result.order.id ? result.order : item)),
      );
      setProposingRepeatOrderId(null);
      window.dispatchEvent(new Event("jualokal-orders-changed"));
      setOrderNotice({ kind: "success", text: result.message });
    } catch {
      setOrderNotice({
        kind: "error",
        text: "Could not send repeat handover windows. Please try again.",
      });
    } finally {
      setSubmittingRepeatProposal(false);
    }
  }

  async function handleAcceptRepeatWindow(
    order: MarketplaceOrderItem,
    windowId: string,
  ) {
    setOrderNotice(null);
    setAcceptingRepeatWindowKey(`${order.id}:${windowId}`);
    try {
      const result = await acceptHandoverRepeatMeeting({
        data: { orderId: order.id, windowId },
      });
      if (!result.ok) {
        setOrderNotice({ kind: "error", text: result.message });
        return;
      }
      onOrdersChange(
        orders.map((item) => (item.id === result.order.id ? result.order : item)),
      );
      window.dispatchEvent(new Event("jualokal-orders-changed"));
      setOrderNotice({ kind: "success", text: result.message });
    } catch {
      setOrderNotice({
        kind: "error",
        text: "Could not accept the repeat handover window. Please try again.",
      });
    } finally {
      setAcceptingRepeatWindowKey(null);
    }
  }

  async function handleOpenIncompleteDispute(
    event: FormEvent<HTMLFormElement>,
    order: MarketplaceOrderItem,
  ) {
    event.preventDefault();
    setOrderNotice(null);
    setSubmittingIncompleteDispute(true);
    try {
      const result = await openIncompleteHandoverDispute({
        data: {
          orderId: order.id,
          note: incompleteDisputeNote,
        },
      });
      if (!result.ok) {
        setOrderNotice({ kind: "error", text: result.message });
        return;
      }
      onOrdersChange(
        orders.map((item) => (item.id === result.order.id ? result.order : item)),
      );
      setOpeningDisputeOrderId(null);
      setIncompleteDisputeNote("");
      window.dispatchEvent(new Event("jualokal-orders-changed"));
      setOrderNotice({ kind: "success", text: result.message });
    } catch {
      setOrderNotice({
        kind: "error",
        text: "Could not open an Active Dispute case. Please try again.",
      });
    } finally {
      setSubmittingIncompleteDispute(false);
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
        text: "Dispute submitted. Simulated Escrow remains held while the Seller responds.",
      });
    } catch {
      setOrderNotice({ kind: "error", text: "Could not submit dispute. Please try again." });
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

  return (
    <div className="seller-workspace-shell orders-workspace-shell">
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
          <span className="seller-ws-badge">Orders & Handover</span>
        </div>

        <div className="seller-ws-header-end">
          {embeddedInShell ? (
            <span className="seller-ws-identity">{publicIdentity}</span>
          ) : (
            <>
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
            </>
          )}
        </div>

        {!embeddedInShell && signOutError ? (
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
                handoverPoint={isFrontGateSelected ? null : codPoint}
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
                  Propose Handover Schedule · {COD_HANDOVER_MAX_RADIUS_KM} km Seller Convenience
                  Zone
                </p>
                <h1>{acceptingOrder.listingSnapshot.title}</h1>
                <p className="seller-helper-text">
                  Buyer: <strong>{acceptingOrder.counterpartyName}</strong>
                  {acceptingOrder.buyerMemberTier ? (
                    <> ({formatMemberTierLabel(acceptingOrder.buyerMemberTier)})</>
                  ) : null}{" "}
                  · <strong>{formatRupiah(acceptingOrder.listingSnapshot.priceIdr)}</strong>
                </p>
              </div>

              <OrderStepper status={acceptingOrder.status} />

              <div className="schedule-deadlines-bar" role="note">
                <span>
                  <Clock aria-hidden="true" className="seller-inline-icon" />{" "}
                  <strong>Propose by (4h):</strong>{" "}
                  {formatWibDateTime(acceptingOrder.proposalDeadlineMs)}
                </span>
                <span>
                  <Calendar aria-hidden="true" className="seller-inline-icon" />{" "}
                  <strong>Agree by (24h):</strong>{" "}
                  {formatWibDateTime(acceptingOrder.agreementDeadlineMs)}
                </span>
                <span>
                  <strong>Handover allowance (7d):</strong>{" "}
                  {formatWibDateTime(acceptingOrder.completionDeadlineMs)}
                </span>
              </div>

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
                  {isFrontGateSelected ? (
                    <Home aria-hidden="true" className="size-4" />
                  ) : (
                    <MapPin aria-hidden="true" className="size-4" />
                  )}
                  <span>
                    {isFrontGateSelected
                      ? "Seller front gate opted in for this transaction · Eligible only when all windows finish by 18:00 WIB"
                      : codOutOfBounds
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
                {acceptingOrder.buyerMemberTier === "trusted" ? (
                  <fieldset className="schedule-optin-fieldset">
                    <legend className="schedule-fieldset-legend">
                      Optional front gate (Trusted Member only)
                    </legend>
                    <label className="schedule-checkbox-row" htmlFor="cod-front-gate-opt-in">
                      <input
                        checked={frontGateOptIn}
                        id="cod-front-gate-opt-in"
                        name="frontGateOptIn"
                        onChange={(event) => handleToggleFrontGateOptIn(event.target.checked)}
                        type="checkbox"
                      />
                      <span>
                        <strong>Opt in to offer my front gate for this transaction only</strong>
                        <small>
                          Off by default — member tier alone never discloses your front gate.
                          Requires every offered 30-minute window to finish by 18:00 WIB.
                        </small>
                      </span>
                    </label>
                  </fieldset>
                ) : (
                  <p className="seller-helper-text">
                    This transaction uses a public Handover Point. Front gate opt-in is available
                    only for Trusted Members on pre-18:00 WIB windows.
                  </p>
                )}

                {!isFrontGateSelected ? (
                  <div className="seller-field-group">
                    <div className="seller-field-header">
                      <Label htmlFor="cod-address">Public Handover Point label</Label>
                      <button
                        className="seller-copy-btn"
                        disabled={!publicCoordinates}
                        onClick={() => {
                          if (publicCoordinates) void copyText(`cod-draft-${publicCoordinates}`, publicCoordinates);
                        }}
                        type="button"
                      >
                        {publicCoordinates && copiedId === `cod-draft-${publicCoordinates}` ? (
                          <>
                            <Check aria-hidden="true" className="seller-inline-icon" /> Copied
                          </>
                        ) : (
                          <>
                            <Copy aria-hidden="true" className="seller-inline-icon" /> Copy coordinates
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
                ) : null}

                <div className="seller-field-group">
                  <Label htmlFor="cod-landmark">
                    {isFrontGateSelected
                      ? "Front-gate landmark note (required)"
                      : pinSource === "custom_pin"
                        ? "Landmark note (required for custom pin)"
                        : "Landmark note (optional)"}
                  </Label>
                  <Input
                    aria-required={isFrontGateSelected || pinSource === "custom_pin"}
                    id="cod-landmark"
                    maxLength={200}
                    onChange={(event) => setCodLandmark(event.target.value)}
                    placeholder={
                      isFrontGateSelected
                        ? "e.g. Outside the dark green front gate near the mailbox"
                        : "e.g. Main park gate near the fountain"
                    }
                    required={isFrontGateSelected || pinSource === "custom_pin"}
                    value={codLandmark}
                  />
                </div>

                <fieldset className="schedule-windows-fieldset">
                  <legend className="schedule-fieldset-legend">
                    Proposed 30-minute WIB windows (at least {HANDOVER_MIN_PROPOSED_WINDOWS})
                  </legend>
                  <p className="seller-helper-text">
                    Offer at least {HANDOVER_MIN_PROPOSED_WINDOWS} distinct future 30-minute windows
                    within 07:00–22:00 WIB (final slot 21:30–22:00 WIB) and inside the 7-day
                    handover allowance. The buyer chooses one window or requests an adjustment.
                  </p>
                  <div className="schedule-window-rows">
                    {proposedWindows.map((win, index) => (
                      <div className="schedule-window-row" key={index}>
                        <div className="schedule-window-field">
                          <Label htmlFor={`cod-window-date-${index}`}>
                            Window {index + 1} date (WIB)
                          </Label>
                          <Input
                            id={`cod-window-date-${index}`}
                            max={formatWibDate(acceptingOrder.completionDeadlineMs)}
                            min={formatWibDate(Date.now())}
                            name={`windowDate_${index}`}
                            onChange={(event) =>
                              handleUpdateWindow(index, "date", event.target.value)
                            }
                            required
                            type="date"
                            value={win.date}
                          />
                        </div>
                        <div className="schedule-window-field">
                          <Label htmlFor={`cod-window-time-${index}`}>
                            Window {index + 1} time (WIB)
                          </Label>
                          <select
                            className="seller-select"
                            id={`cod-window-time-${index}`}
                            name={`windowStartTime_${index}`}
                            onChange={(event) =>
                              handleUpdateWindow(index, "startTime", event.target.value)
                            }
                            value={win.startTime}
                          >
                            {HANDOVER_WINDOW_START_SLOTS.map((slot) => (
                              <option key={slot} value={slot}>
                                {formatSlotRangeLabel(slot)}
                              </option>
                            ))}
                          </select>
                        </div>
                        {proposedWindows.length > HANDOVER_MIN_PROPOSED_WINDOWS ? (
                          <button
                            aria-label={`Remove window ${index + 1}`}
                            className="schedule-window-remove-btn"
                            onClick={() => handleRemoveWindow(index)}
                            title={`Remove window ${index + 1}`}
                            type="button"
                          >
                            <Trash2 aria-hidden="true" className="size-4" />
                          </button>
                        ) : null}
                      </div>
                    ))}
                  </div>
                  {proposedWindows.length < HANDOVER_MAX_PROPOSED_WINDOWS ? (
                    <Button
                      onClick={handleAddWindow}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      <Plus aria-hidden="true" className="size-3.5" />
                      Add another 30-minute window
                    </Button>
                  ) : null}
                </fieldset>

                {!isFrontGateSelected ? (
                  <fieldset
                    className={
                      proposalHasEveningWindow
                        ? "schedule-optin-fieldset is-highlighted"
                        : "schedule-optin-fieldset"
                    }
                  >
                    <legend className="schedule-fieldset-legend">
                      {proposalHasEveningWindow
                        ? "Evening safety confirmation (required from 18:00 WIB)"
                        : "Public & well-lit point confirmation"}
                    </legend>
                    <label className="schedule-checkbox-row" htmlFor="cod-public-well-lit">
                      <input
                        checked={publicAndWellLit}
                        id="cod-public-well-lit"
                        name="publicAndWellLit"
                        onChange={(event) => {
                          setPublicAndWellLit(event.target.checked);
                          setAcceptError(null);
                        }}
                        required={proposalHasEveningWindow}
                        type="checkbox"
                      />
                      <span>
                        <strong>
                          Confirm this Handover Point is a public, well-lit location
                        </strong>
                        <small>
                          Required whenever any offered window starts at or extends past 18:00 WIB
                          (including 21:30–22:00 WIB).
                        </small>
                      </span>
                    </label>
                  </fieldset>
                ) : null}

                <div className="seller-privacy-banner">
                  <ShieldCheck aria-hidden="true" className="seller-inline-icon" />
                  <p>
                    {isFrontGateSelected
                      ? "Because you explicitly opted in for this Trusted Member transaction, only this buyer receives your front-gate pin and landmark note. Your 2 km convenience zone and home address stay private."
                      : "The buyer receives only the chosen Handover Point, landmark, and proposed windows. Your Home Anchor, 2 km convenience zone, and nearby directory are never shared."}
                  </p>
                </div>

                {acceptError ? (
                  <p className="seller-feedback-error" role="alert">
                    {acceptError}
                  </p>
                ) : null}

                <div className="buyer-checkout-actions">
                  <Button
                    className="w-full"
                    disabled={!seller.homeAnchor || submittingAccept}
                    size="lg"
                    type="submit"
                  >
                    {submittingAccept
                      ? "Sending Handover Proposal…"
                      : "Propose Handover Schedule"}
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
                  <span aria-hidden="true" className="jl-woodbu-dot" />
                  <span className="jl-woodbu-link-text">All</span>
                  <span className="orders-filter-count">{orders.length}</span>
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
                  <span aria-hidden="true" className="jl-woodbu-dot" />
                  <span className="jl-woodbu-link-text">Incoming Orders</span>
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
                  <span aria-hidden="true" className="jl-woodbu-dot" />
                  <span className="jl-woodbu-link-text">My Purchases</span>
                </button>
              </div>
              <button
                className="orders-toolbar-pill"
                onClick={() => void handleToggleSnapHistory()}
                type="button"
              >
                {showSnapHistory ? "Tutup Riwayat Snap" : "Riwayat Snap"}
              </button>
              <button
                className="orders-toolbar-pill"
                disabled={refreshing}
                onClick={() => void handleRefreshOrders()}
                type="button"
              >
                <RefreshCw aria-hidden="true" className="seller-inline-icon" />
                {refreshing ? "Loading…" : "Refresh"}
              </button>
            </div>
          </div>

          {showSnapHistory ? (
            <section
              aria-label="Midtrans Snap Settlement History"
              className="seller-panel-card orders-snap-panel"
            >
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
            <section className="orders-editorial-sheet orders-editorial-sheet--empty">
              <div className="seller-empty-listings">
                <p>No orders in this tab yet.</p>
              </div>
            </section>
          ) : (
            <section aria-label="Orders list" className="orders-editorial-sheet">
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

                  {order.status === "cancelled" ? (
                    <div className="seller-privacy-banner" role="status">
                      <p>
                        <strong>{formatCancellationReasonLabel(order.cancellationReason)}.</strong>{" "}
                        Simulated Escrow refunded to the Buyer.{" "}
                        {order.relistOutcome === "active"
                          ? "The listing returned to sale."
                          : order.relistOutcome === "paused"
                            ? "The listing was paused based on seller listing capacity or account status."
                            : order.cancelledByBuyerBlock
                              ? "The listing returned to sale."
                              : null}
                      </p>
                      {order.strikeExpiresMs ? (
                        <p className="seller-helper-text">
                          <strong>Private notice (visible only to you):</strong> A Reliability
                          Strike was recorded on your account and{" "}
                          {order.strikeExpiresMs > Date.now() ? "expires" : "expired"} on{" "}
                          {new Date(order.strikeExpiresMs).toLocaleDateString("en-GB")}.
                          {order.strikeReason ? ` Reason: ${order.strikeReason}` : ""}
                        </p>
                      ) : null}
                    </div>
                  ) : (
                    <OrderStepper status={order.status} />
                  )}

                  {order.safetyHoldActive &&
                  order.status !== "cancelled" &&
                  order.status !== "completed" &&
                  order.status !== "refunded" ? (
                    <div className="order-dispute-banner" role="alert">
                      <div className="order-dispute-header">
                        <AlertTriangle aria-hidden="true" className="size-5" />
                        <div>
                          <strong>Safety Hold Active · Completion Clock Paused</strong>
                          <p>
                            Contact is blocked and simulated Escrow is held. The 7-day
                            handover completion clock is paused while review is active, and
                            cancellation or completion actions are locked to prevent conflicting
                            settlement.
                          </p>
                        </div>
                      </div>
                    </div>
                  ) : null}

                  {/* Seller POV: Propose Handover Point & Schedule */}
                  {!order.safetyHoldActive && order.role === "seller" && order.status === "awaiting_seller" ? (
                    <div className="order-action-box">
                      <p className="seller-helper-text">
                        Buyer funds are held in simulated Escrow. Choose a nearby Handover Point
                        within {COD_HANDOVER_MAX_RADIUS_KM} km and propose at least{" "}
                        {HANDOVER_MIN_PROPOSED_WINDOWS} future 30-minute WIB windows before{" "}
                        <strong>{formatWibDateTime(order.proposalDeadlineMs)}</strong>.
                      </p>
                      <Button onClick={() => startAcceptCod(order)} size="lg" type="button">
                        Choose Handover Point & Propose Schedule
                      </Button>
                    </div>
                  ) : null}

                  {/* Buyer POV waiting for Seller */}
                  {!order.safetyHoldActive && order.role === "buyer" && order.status === "awaiting_seller" ? (
                    <div className="order-info-box">
                      <p className="seller-helper-text">
                        Waiting for Seller <strong>{order.counterpartyName}</strong> to propose a
                        Handover Point and at least {HANDOVER_MIN_PROPOSED_WINDOWS} 30-minute WIB
                        windows before{" "}
                        <strong>{formatWibDateTime(order.proposalDeadlineMs)}</strong>.
                      </p>
                    </div>
                  ) : null}

                  {/* Proposed Schedule view (Proposal recorded separately from agreement) */}
                  {!order.safetyHoldActive && order.status === "schedule_proposed" &&
                  order.handoverPoint &&
                  order.scheduleProposal ? (
                    <div className="order-handover-section">
                      {order.role === "buyer" ? (
                        <HandoverLocationMap
                          handoverPoint={order.handoverPoint}
                          mode="buyer-view"
                        />
                      ) : null}

                      <div className="order-handover-details">
                        <div className="seller-field-header">
                          <p className="eyebrow">Proposed Handover Schedule · Awaiting Agreement</p>
                          <span className="schedule-point-kind-pill">
                            {order.handoverPointKind === "front_gate"
                              ? "Seller front gate (this transaction only)"
                              : order.handoverPointPublicWellLit
                                ? "Public, well-lit point"
                                : "Public point"}
                          </span>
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
                        <p className="seller-helper-text">
                          <Clock aria-hidden="true" className="seller-inline-icon" /> Mutual
                          agreement deadline (24h):{" "}
                          <strong>{formatWibDateTime(order.agreementDeadlineMs)}</strong>
                        </p>

                        <div className="schedule-offered-block">
                          <p className="schedule-offered-title">Seller-offered 30-minute windows</p>
                          <ul className="schedule-offered-list">
                            {order.scheduleProposal.windows.map((win) => {
                              const acceptKey = `${order.id}:${win.id}`;
                              return (
                                <li className="schedule-offered-item" key={win.id}>
                                  <span>
                                    <Calendar aria-hidden="true" className="seller-inline-icon" />{" "}
                                    <strong>{formatHandoverWindowLabel(win)}</strong>
                                  </span>
                                  {order.role === "buyer" ? (
                                    <Button
                                      disabled={
                                        acceptingWindowKey !== null || submittingAdjustment
                                      }
                                      onClick={() => void handleBuyerAcceptWindow(order, win.id)}
                                      size="sm"
                                      type="button"
                                    >
                                      {acceptingWindowKey === acceptKey
                                        ? "Agreeing…"
                                        : "Accept window"}
                                    </Button>
                                  ) : null}
                                </li>
                              );
                            })}
                          </ul>
                        </div>

                        {order.pendingAdjustment?.status === "pending" ? (
                          <div className="schedule-adjustment-card is-pending" role="status">
                            <p className="schedule-adjustment-title">
                              Pending buyer adjustment request
                            </p>
                            <p className="seller-helper-text">
                              Requested window:{" "}
                              <strong>
                                {formatHandoverWindowLabel(order.pendingAdjustment.window)}
                              </strong>
                            </p>
                            {order.role === "seller" ? (
                              <div className="order-buyer-actions-row">
                                <Button
                                  disabled={reviewingAdjustmentKey !== null}
                                  onClick={() =>
                                    void handleSellerReviewAdjustment(order, "approve")
                                  }
                                  size="sm"
                                  type="button"
                                >
                                  {reviewingAdjustmentKey === `${order.id}:approve`
                                    ? "Approving…"
                                    : "Approve Adjustment"}
                                </Button>
                                <Button
                                  disabled={reviewingAdjustmentKey !== null}
                                  onClick={() =>
                                    void handleSellerReviewAdjustment(order, "decline")
                                  }
                                  size="sm"
                                  type="button"
                                  variant="outline"
                                >
                                  {reviewingAdjustmentKey === `${order.id}:decline`
                                    ? "Declining…"
                                    : "Decline Adjustment"}
                                </Button>
                              </div>
                            ) : (
                              <p className="seller-helper-text">
                                Waiting for Seller <strong>{order.counterpartyName}</strong> to
                                approve or decline. You can still accept one of the offered windows
                                above.
                              </p>
                            )}
                          </div>
                        ) : order.pendingAdjustment?.status === "declined" ? (
                          <div className="schedule-adjustment-card" role="status">
                            <p className="seller-helper-text">
                              {order.role === "buyer"
                                ? `Your adjustment request (${formatHandoverWindowLabel(order.pendingAdjustment.window)}) was declined. Accept one of the seller's offered windows above or request another 30-minute WIB window.`
                                : `You declined the buyer's adjustment request (${formatHandoverWindowLabel(order.pendingAdjustment.window)}). Your original offered windows remain active.`}
                            </p>
                          </div>
                        ) : order.role === "seller" ? (
                          <p className="seller-helper-text">
                            Waiting for Buyer <strong>{order.counterpartyName}</strong> to accept
                            an offered window or request a time adjustment.
                          </p>
                        ) : null}

                        {order.role === "buyer" &&
                        order.pendingAdjustment?.status !== "pending" ? (
                          <div className="schedule-adjust-toggle-wrap">
                            <Button
                              aria-expanded={adjustingOrderId === order.id}
                              onClick={() =>
                                adjustingOrderId === order.id
                                  ? setAdjustingOrderId(null)
                                  : openBuyerAdjustmentForm(order)
                              }
                              size="sm"
                              type="button"
                              variant="outline"
                            >
                              <Clock aria-hidden="true" className="size-3.5" />
                              {adjustingOrderId === order.id
                                ? "Cancel adjustment"
                                : "Request a different time"}
                            </Button>

                            {adjustingOrderId === order.id ? (
                              <form
                                className="schedule-adjustment-form"
                                onSubmit={(event) =>
                                  void handleBuyerRequestAdjustment(event, order)
                                }
                              >
                                <p className="seller-helper-text">
                                  Propose a future 30-minute WIB window within 07:00–22:00 WIB and
                                  inside the 7-day allowance. The seller must approve it before the
                                  schedule is agreed.
                                </p>
                                <div className="schedule-window-row">
                                  <div className="schedule-window-field">
                                    <Label htmlFor={`adjust-date-${order.id}`}>
                                      Preferred date (WIB)
                                    </Label>
                                    <Input
                                      id={`adjust-date-${order.id}`}
                                      max={formatWibDate(order.completionDeadlineMs)}
                                      min={formatWibDate(Date.now())}
                                      name="adjustmentDate"
                                      onChange={(event) => setAdjustmentDate(event.target.value)}
                                      required
                                      type="date"
                                      value={adjustmentDate}
                                    />
                                  </div>
                                  <div className="schedule-window-field">
                                    <Label htmlFor={`adjust-time-${order.id}`}>
                                      Preferred 30-minute window (WIB)
                                    </Label>
                                    <select
                                      className="seller-select"
                                      id={`adjust-time-${order.id}`}
                                      name="adjustmentTime"
                                      onChange={(event) => setAdjustmentTime(event.target.value)}
                                      value={adjustmentTime}
                                    >
                                      {HANDOVER_WINDOW_START_SLOTS.map((slot) => (
                                        <option key={slot} value={slot}>
                                          {formatSlotRangeLabel(slot)}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                </div>
                                <Button
                                  disabled={submittingAdjustment}
                                  size="sm"
                                  type="submit"
                                >
                                  {submittingAdjustment
                                    ? "Sending request…"
                                    : "Request Adjustment"}
                                </Button>
                              </form>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  ) : null}

                  {/* Scheduled Handover view */}
                  {!order.safetyHoldActive && order.status === "handover_scheduled" && order.handoverPoint ? (
                    <div className="order-handover-section">
                      {order.role === "buyer" ? (
                        <HandoverLocationMap
                          handoverPoint={order.handoverPoint}
                          mode="buyer-view"
                        />
                      ) : null}

                      <div className="order-handover-details">
                        <div className="seller-field-header">
                          <p className="eyebrow">
                            {order.legacySellerEnteredSchedule
                              ? "Seller-Entered Handover Point (Legacy)"
                              : "Agreed Handover Schedule"}
                          </p>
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
                        {order.agreedSchedule ? (
                          <>
                            <p className="order-handover-time">
                              <Clock aria-hidden="true" className="seller-inline-icon" /> Agreed
                              window:{" "}
                              <strong>
                                {formatHandoverWindowLabel(order.agreedSchedule.window)}
                              </strong>
                            </p>
                            <p className="seller-helper-text">
                              <Calendar aria-hidden="true" className="seller-inline-icon" />{" "}
                              Completion deadline (7d):{" "}
                              <strong>
                                {formatWibDateTime(
                                  order.effectiveCompletionDeadlineMs ?? order.completionDeadlineMs,
                                )}
                              </strong>
                              {order.completionClockPaused
                                ? " (paused while review is active)"
                                : order.pausedDurationMs && order.pausedDurationMs > 0
                                  ? ` (extended by ${Math.round(order.pausedDurationMs / (60 * 60 * 1000))}h paused time)`
                                  : ""}
                            </p>
                            <p className="seller-helper-text">
                              {order.agreedSchedule.agreedBy === "buyer"
                                ? "Agreed by Buyer from the seller's proposed windows."
                                : order.agreedSchedule.agreedBy === "buyer_accepted_repeat"
                                  ? "Agreed by Buyer for Repeat Meeting #2 (final permitted repeat — distinct from rescheduling)."
                                  : order.agreedSchedule.agreedBy === "seller_approved_reschedule"
                                    ? "Updated after Seller approved the buyer's reschedule request."
                                    : "Agreed after Seller approved the buyer's requested time adjustment."}
                              {order.handoverPointKind === "front_gate"
                                ? " · Seller front gate (opted in for this transaction only)."
                                : order.handoverPointPublicWellLit
                                  ? " · Confirmed public, well-lit Handover Point."
                                  : ""}
                            </p>

                            {/* Reschedule status & controls (1 request per order, strictly > 12h before agreed start) */}
                            {order.rescheduleRequest?.status === "pending" ? (
                              <div className="schedule-adjustment-card is-pending" role="status">
                                <p className="schedule-adjustment-title">
                                  Pending handover reschedule request
                                </p>
                                <p className="seller-helper-text">
                                  Requested new window:{" "}
                                  <strong>
                                    {formatHandoverWindowLabel(order.rescheduleRequest.window)}
                                  </strong>
                                </p>
                                <p className="seller-helper-text">
                                  The original appointment (
                                  <strong>
                                    {formatHandoverWindowLabel(order.agreedSchedule.window)}
                                  </strong>
                                  ) remains active until the seller approves.
                                </p>
                                {order.role === "seller" ? (
                                  <div className="order-buyer-actions-row">
                                    <Button
                                      disabled={reviewingRescheduleKey !== null}
                                      onClick={() =>
                                        void handleSellerReviewReschedule(order, "approve")
                                      }
                                      size="sm"
                                      type="button"
                                    >
                                      {reviewingRescheduleKey === `${order.id}:approve`
                                        ? "Approving…"
                                        : "Approve Reschedule"}
                                    </Button>
                                    <Button
                                      disabled={reviewingRescheduleKey !== null}
                                      onClick={() =>
                                        void handleSellerReviewReschedule(order, "decline")
                                      }
                                      size="sm"
                                      type="button"
                                      variant="outline"
                                    >
                                      {reviewingRescheduleKey === `${order.id}:decline`
                                        ? "Declining…"
                                        : "Decline Reschedule"}
                                    </Button>
                                  </div>
                                ) : (
                                  <p className="seller-helper-text">
                                    Waiting for Seller <strong>{order.counterpartyName}</strong> to
                                    approve or decline.
                                  </p>
                                )}
                              </div>
                            ) : order.rescheduleRequest?.status === "declined" ? (
                              <div className="schedule-adjustment-card" role="status">
                                <p className="seller-helper-text">
                                  Reschedule request (
                                  {formatHandoverWindowLabel(order.rescheduleRequest.window)}) was
                                  declined. The original appointment (
                                  <strong>
                                    {formatHandoverWindowLabel(order.agreedSchedule.window)}
                                  </strong>
                                  ) remains active. Only one reschedule request is allowed per
                                  order.
                                </p>
                              </div>
                            ) : order.rescheduleRequest?.status === "approved" ? (
                              <div className="schedule-adjustment-card" role="status">
                                <p className="seller-helper-text">
                                  Reschedule approved. Replaced{" "}
                                  {formatHandoverWindowLabel(
                                    order.rescheduleRequest.previousWindow,
                                  )}{" "}
                                  with{" "}
                                  <strong>
                                    {formatHandoverWindowLabel(order.rescheduleRequest.window)}
                                  </strong>
                                  . Only one reschedule request is allowed per order.
                                </p>
                              </div>
                            ) : order.role === "buyer" ? (
                              (() => {
                                const nowCheck = Math.max(clockNowMs, Date.now());
                                const cutoffMs =
                                  order.agreedSchedule.window.startMs -
                                  HANDOVER_RESCHEDULE_CUTOFF_MS;
                                const canReschedule = isWithinRescheduleCutoff(
                                  order.agreedSchedule.window.startMs,
                                  nowCheck,
                                );
                                if (!canReschedule) {
                                  return (
                                    <p className="seller-helper-text">
                                      Reschedule closed — changes must be requested strictly more
                                      than 12 hours before the agreed handover start (cutoff passed
                                      at {formatWibDateTime(cutoffMs)}).
                                    </p>
                                  );
                                }
                                return (
                                  <div className="schedule-adjust-toggle-wrap">
                                    <Button
                                      aria-expanded={reschedulingOrderId === order.id}
                                      onClick={() =>
                                        reschedulingOrderId === order.id
                                          ? setReschedulingOrderId(null)
                                          : openBuyerRescheduleForm(order)
                                      }
                                      size="sm"
                                      type="button"
                                      variant="outline"
                                    >
                                      <Calendar aria-hidden="true" className="size-3.5" />
                                      {reschedulingOrderId === order.id
                                        ? "Cancel reschedule"
                                        : "Request Reschedule (1 allowed)"}
                                    </Button>
                                    <p className="seller-helper-text">
                                      One reschedule request allowed strictly more than 12 hours
                                      before handover start (until {formatWibDateTime(cutoffMs)}).
                                      Chat messages alone do not change the appointment.
                                    </p>

                                    {reschedulingOrderId === order.id ? (
                                      <form
                                        className="schedule-adjustment-form"
                                        onSubmit={(event) =>
                                          void handleBuyerRequestReschedule(event, order)
                                        }
                                      >
                                        <p className="seller-helper-text">
                                          Choose a new future 30-minute WIB window within
                                          07:00–22:00 WIB and inside the original 7-day handover
                                          allowance (by{" "}
                                          <strong>
                                            {formatWibDateTime(order.completionDeadlineMs)}
                                          </strong>
                                          ). Your original appointment stays active until the seller
                                          approves.
                                        </p>
                                        <div className="schedule-window-row">
                                          <div className="schedule-window-field">
                                            <Label htmlFor={`reschedule-date-${order.id}`}>
                                              New date (WIB)
                                            </Label>
                                            <Input
                                              id={`reschedule-date-${order.id}`}
                                              max={formatWibDate(order.completionDeadlineMs)}
                                              min={formatWibDate(Date.now())}
                                              name="rescheduleDate"
                                              onChange={(event) =>
                                                setRescheduleDate(event.target.value)
                                              }
                                              required
                                              type="date"
                                              value={rescheduleDate}
                                            />
                                          </div>
                                          <div className="schedule-window-field">
                                            <Label htmlFor={`reschedule-time-${order.id}`}>
                                              New 30-minute window (WIB)
                                            </Label>
                                            <select
                                              className="seller-select"
                                              id={`reschedule-time-${order.id}`}
                                              name="rescheduleTime"
                                              onChange={(event) =>
                                                setRescheduleTime(event.target.value)
                                              }
                                              value={rescheduleTime}
                                            >
                                              {HANDOVER_WINDOW_START_SLOTS.map((slot) => (
                                                <option key={slot} value={slot}>
                                                  {formatSlotRangeLabel(slot)}
                                                </option>
                                              ))}
                                            </select>
                                          </div>
                                        </div>
                                        <Button
                                          disabled={submittingReschedule}
                                          size="sm"
                                          type="submit"
                                        >
                                          {submittingReschedule
                                            ? "Submitting request…"
                                            : "Submit Reschedule Request"}
                                        </Button>
                                      </form>
                                    ) : null}
                                  </div>
                                );
                              })()
                            ) : null}
                          </>
                        ) : order.handoverTime ? (
                          <>
                            <p className="order-handover-time">
                              <Clock aria-hidden="true" className="seller-inline-icon" /> Schedule:{" "}
                              <strong>
                                {order.handoverDate} {order.handoverTime} WIB
                              </strong>
                            </p>
                            {order.legacySellerEnteredSchedule ? (
                              <p className="seller-helper-text">
                                Recorded as a legacy seller-entered appointment (no buyer schedule
                                declaration recorded).
                              </p>
                            ) : null}
                          </>
                        ) : null}

                        {!order.safetyHoldActive
                          ? (() => {
                              const nowCheck = Math.max(clockNowMs, Date.now());
                              const windowStartMs =
                                order.agreedSchedule?.window.startMs ??
                                order.handoverStartMs ??
                                null;
                              const windowEndMs =
                                order.agreedSchedule?.window.endMs ??
                                order.handoverEndMs ??
                                null;
                              const inWindow =
                                windowStartMs !== null &&
                                windowEndMs !== null &&
                                isWithinAgreedHandoverWindow(
                                  windowStartMs,
                                  windowEndMs,
                                  nowCheck,
                                );
                              const windowUpcoming =
                                windowStartMs !== null && nowCheck < windowStartMs;
                              const buyerPresent =
                                windowStartMs !== null &&
                                windowEndMs !== null &&
                                isPresenceEligibleForWindow(
                                  order.buyerPresence,
                                  windowStartMs,
                                  windowEndMs,
                                );
                              const sellerPresent =
                                windowStartMs !== null &&
                                windowEndMs !== null &&
                                isPresenceEligibleForWindow(
                                  order.sellerPresence,
                                  windowStartMs,
                                  windowEndMs,
                                );
                              const bothPresent = buyerPresent && sellerPresent;
                              const myPresent =
                                order.role === "buyer" ? buyerPresent : sellerPresent;
                              const otherPresent =
                                order.role === "buyer" ? sellerPresent : buyerPresent;
                              const meetingNumber = order.meetingNumber ?? 1;
                              const meetingClosed = isMeetingClosedOrEnded(
                                order.meetingClosedAtMs,
                                windowEndMs,
                                nowCheck,
                              );
                              const pastGrace =
                                windowStartMs !== null &&
                                isPastNoShowGracePeriod(windowStartMs, nowCheck);
                              const graceEndMs =
                                windowStartMs !== null
                                  ? windowStartMs + HANDOVER_NO_SHOW_GRACE_MS
                                  : null;
                              const canReportCounterpartNoShow =
                                pastGrace && myPresent && !otherPresent && !meetingClosed;
                              const singleDeclaration = hasSingleUnmatchedDeclaration(
                                order.buyerHandoverConfirmedAtMs,
                                order.sellerHandoverConfirmedAtMs,
                              );
                              const evidenceCount = order.confirmationEvidence?.length ?? 0;
                              const canSellerProposeRepeat = canProposeRepeatMeeting({
                                status: order.status,
                                escrowStatus: order.escrowStatus,
                                safetyHoldActive: Boolean(order.safetyHoldActive),
                                meetingNumber,
                                meetingClosedAtMs: order.meetingClosedAtMs,
                                windowEndMs,
                                buyerConfirmedAtMs: order.buyerHandoverConfirmedAtMs,
                                sellerConfirmedAtMs: order.sellerHandoverConfirmedAtMs,
                                repeatProposalStatus: order.repeatProposal?.status ?? null,
                                nowMs: nowCheck,
                              });
                              const canOpenCase = canOpenIncompleteMeetingDispute({
                                status: order.status,
                                escrowStatus: order.escrowStatus,
                                safetyHoldActive: Boolean(order.safetyHoldActive),
                                evidenceCount,
                                buyerConfirmedAtMs: order.buyerHandoverConfirmedAtMs,
                                sellerConfirmedAtMs: order.sellerHandoverConfirmedAtMs,
                              });
                              const myConfirmed =
                                order.role === "buyer"
                                  ? order.buyerHandoverConfirmedAtMs !== null &&
                                    order.buyerHandoverConfirmedAtMs !== undefined
                                  : order.sellerHandoverConfirmedAtMs !== null &&
                                    order.sellerHandoverConfirmedAtMs !== undefined;
                              const otherConfirmed =
                                order.role === "buyer"
                                  ? order.sellerHandoverConfirmedAtMs !== null &&
                                    order.sellerHandoverConfirmedAtMs !== undefined
                                  : order.buyerHandoverConfirmedAtMs !== null &&
                                    order.buyerHandoverConfirmedAtMs !== undefined;
                              const canConfirmNow =
                                inWindow && !meetingClosed && bothPresent && !myConfirmed;
                              const selectedPreset =
                                demoPresencePresetByOrder[order.id] ?? "eligible_5m";

                              return (
                                <div className="order-buyer-confirm-box">
                                  <div className="order-presence-panel">
                                    <div className="seller-field-header">
                                      <p className="eyebrow">
                                        In-Person Presence & Mutual Handover (Meeting #{meetingNumber}
                                        {meetingNumber >= MAX_HANDOVER_MEETINGS
                                          ? " · Final Repeat"
                                          : ""}{" "}
                                        · {HANDOVER_PRESENCE_RADIUS_METERS} m)
                                      </p>
                                      <span className="schedule-point-kind-pill">
                                        {meetingClosed
                                          ? "Meeting closed / ended"
                                          : inWindow
                                            ? "Handover window open"
                                            : windowUpcoming
                                              ? "Before handover window"
                                              : "Handover window ended"}
                                      </span>
                                    </div>

                                    <p className="seller-helper-text">
                                      During the agreed 30-minute window, both Buyer and Seller take
                                      a one-time location reading within{" "}
                                      <strong>{HANDOVER_PRESENCE_RADIUS_METERS} m</strong> (usable
                                      accuracy up to{" "}
                                      <strong>{HANDOVER_MAX_USABLE_ACCURACY_METERS} m</strong>).
                                      Only the pass/fail result, timestamp, and reported accuracy
                                      are saved—never raw GPS coordinates. Location supports the
                                      claim and never replaces matching confirmations.
                                    </p>

                                    <ul className="order-presence-list">
                                      <li>
                                        <strong>Buyer presence:</strong>{" "}
                                        {formatPresenceStatusText(
                                          order.buyerPresence,
                                          windowStartMs,
                                          windowEndMs,
                                        )}
                                      </li>
                                      <li>
                                        <strong>Seller presence:</strong>{" "}
                                        {formatPresenceStatusText(
                                          order.sellerPresence,
                                          windowStartMs,
                                          windowEndMs,
                                        )}
                                      </li>
                                      <li>
                                        <strong>Handover declarations:</strong>{" "}
                                        {order.buyerHandoverConfirmedAtMs
                                          ? `Buyer confirmed (${formatWibDateTime(order.buyerHandoverConfirmedAtMs)})`
                                          : "Buyer not yet confirmed"}{" "}
                                        ·{" "}
                                        {order.sellerHandoverConfirmedAtMs
                                          ? `Seller confirmed (${formatWibDateTime(order.sellerHandoverConfirmedAtMs)})`
                                          : "Seller not yet confirmed"}
                                      </li>
                                    </ul>

                                    <div className="order-buyer-actions-row">
                                      <Button
                                        disabled={
                                          checkingPresenceOrderId === order.id ||
                                          !inWindow ||
                                          meetingClosed
                                        }
                                        onClick={() => void handleDevicePresenceCheck(order)}
                                        size="sm"
                                        type="button"
                                        variant="outline"
                                      >
                                        <MapPin aria-hidden="true" className="size-4" />
                                        {checkingPresenceOrderId === order.id
                                          ? "Checking device location…"
                                          : `Check My Presence (${HANDOVER_PRESENCE_RADIUS_METERS} m)`}
                                      </Button>
                                    </div>

                                    {order.presenceDemoHelperEnabled ? (
                                      <div
                                        className="order-demo-presence-helper"
                                        role="region"
                                        aria-label="Local / Demo Classroom Presence Helper"
                                      >
                                        <p className="schedule-adjustment-title">
                                          Local / Demo Classroom Presence Helper (Server-enforced,
                                          dev/demo only)
                                        </p>
                                        <div className="order-buyer-actions-row">
                                          <select
                                            aria-label="Classroom presence reading"
                                            className="seller-select"
                                            onChange={(event) =>
                                              setDemoPresencePresetByOrder((prev) => ({
                                                ...prev,
                                                [order.id]: event.target
                                                  .value as DemoPresenceHelperPreset,
                                              }))
                                            }
                                            value={selectedPreset}
                                          >
                                            {DEMO_PRESENCE_HELPER_PRESETS.map((preset) => (
                                              <option key={preset.value} value={preset.value}>
                                                {preset.label}
                                              </option>
                                            ))}
                                          </select>
                                          <Button
                                            disabled={
                                              checkingPresenceOrderId === order.id ||
                                              !inWindow ||
                                              meetingClosed
                                            }
                                            onClick={() => void handleDemoPresenceHelper(order)}
                                            size="sm"
                                            type="button"
                                            variant="outline"
                                          >
                                            {checkingPresenceOrderId === order.id
                                              ? "Recording…"
                                              : "Run Classroom Presence Check"}
                                          </Button>
                                        </div>
                                      </div>
                                    ) : null}
                                  </div>

                                  {myConfirmed ? (
                                    <div
                                      className="schedule-adjustment-card is-pending"
                                      role="status"
                                    >
                                      <p className="schedule-adjustment-title">
                                        Your confirmation is recorded as evidence · Simulated Escrow
                                        remains held
                                      </p>
                                      <p className="seller-helper-text">
                                        {order.role === "buyer"
                                          ? `Waiting for Seller ${order.counterpartyName} to independently confirm item transfer. Simulated Escrow releases immediately once both declarations match.`
                                          : `Waiting for Buyer ${order.counterpartyName} to independently confirm inspection and acceptance against the Purchase Snapshot. Simulated Escrow releases immediately once both declarations match.`}
                                      </p>
                                    </div>
                                  ) : otherConfirmed ? (
                                    <div
                                      className="schedule-adjustment-card is-pending"
                                      role="status"
                                    >
                                      <p className="schedule-adjustment-title">
                                        {order.role === "buyer"
                                          ? "Seller confirmed transfer · Your confirmation completes the sale"
                                          : "Buyer confirmed inspection & acceptance · Your confirmation completes the sale"}
                                      </p>
                                      <p className="seller-helper-text">
                                        Simulated Escrow is still held until your matching
                                        confirmation is recorded.
                                      </p>
                                    </div>
                                  ) : null}

                                  <p className="seller-helper-text">
                                    {order.role === "buyer"
                                      ? "Inspect the item in person against the Purchase Snapshot before confirming inspection and acceptance, or open a dispute if there is a Material Mismatch."
                                      : "Confirm item transfer only after handing over the item in person at the agreed Handover Point."}
                                  </p>

                                  {!inWindow ? (
                                    <p className="seller-helper-text">
                                      Presence checks and handover confirmation unlock during the
                                      agreed 30-minute handover window.
                                    </p>
                                  ) : !bothPresent ? (
                                    <p className="seller-helper-text">
                                      Both Buyer and Seller must pass the{" "}
                                      {HANDOVER_PRESENCE_RADIUS_METERS} m presence check before
                                      confirming handover.
                                    </p>
                                  ) : null}

                                  <div className="order-buyer-actions-row">
                                    <Button
                                      disabled={
                                        confirmingOrderId === order.id ||
                                        submittingComplaint ||
                                        !canConfirmNow
                                      }
                                      onClick={() =>
                                        void handleConfirmHandoverDeclaration(order)
                                      }
                                      size="lg"
                                      type="button"
                                    >
                                      <CheckCircle2 aria-hidden="true" className="size-4" />
                                      {confirmingOrderId === order.id
                                        ? "Recording confirmation…"
                                        : myConfirmed
                                          ? order.role === "buyer"
                                            ? "Inspection & Acceptance Recorded"
                                            : "Transfer Recorded"
                                          : order.role === "buyer"
                                            ? "Confirm Inspection & Acceptance"
                                            : "Confirm Item Transfer"}
                                    </Button>

                                    {order.role === "buyer" && !myConfirmed ? (
                                      <Button
                                        className="order-complain-trigger-btn"
                                        disabled={
                                          confirmingOrderId === order.id || submittingComplaint
                                        }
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
                                    ) : null}
                                  </div>

                                  {/* No-Show resolution (only present party after full 15-minute grace period) */}
                                  {graceEndMs !== null ? (
                                    <div className="order-presence-panel">
                                      <p className="eyebrow">
                                        No-Show Protection (15-Minute Grace Period)
                                      </p>
                                      {bothPresent ? (
                                        <p className="seller-helper-text">
                                          Both Buyer and Seller passed the 10 m presence check. A
                                          missing handover declaration alone is insufficient for a
                                          no-show — use the incomplete meeting options below if one
                                          confirmation is missing.
                                        </p>
                                      ) : canReportCounterpartNoShow ? (
                                        reportingNoShowOrderId === order.id ? (
                                          <div
                                            className="schedule-adjustment-card is-pending"
                                            role="region"
                                          >
                                            <p className="schedule-adjustment-title">
                                              {order.role === "buyer"
                                                ? "Confirm Seller No-Show Report"
                                                : "Confirm Buyer No-Show Report"}
                                            </p>
                                            <p className="seller-helper-text">
                                              {order.role === "buyer"
                                                ? "The full 15-minute grace period has passed and only you verified presence within 10 m. Simulated Escrow will be refunded in full, the listing will be paused, and a private Reliability Strike will be recorded on the absent Seller."
                                                : "The full 15-minute grace period has passed and only you verified presence within 10 m. Simulated Escrow will be refunded in full to the Buyer, the listing will return to sale if quota allows, and a private Reliability Strike will be recorded on the absent Buyer."}
                                            </p>
                                            <div className="order-buyer-actions-row">
                                              <Button
                                                disabled={submittingNoShowOrderId === order.id}
                                                onClick={() => void handleReportNoShow(order)}
                                                size="sm"
                                                type="button"
                                              >
                                                {submittingNoShowOrderId === order.id
                                                  ? "Recording no-show…"
                                                  : order.role === "buyer"
                                                    ? "Confirm Seller No-Show"
                                                    : "Confirm Buyer No-Show"}
                                              </Button>
                                              <Button
                                                disabled={submittingNoShowOrderId === order.id}
                                                onClick={() => setReportingNoShowOrderId(null)}
                                                size="sm"
                                                type="button"
                                                variant="outline"
                                              >
                                                Cancel
                                              </Button>
                                            </div>
                                          </div>
                                        ) : (
                                          <div className="order-buyer-actions-row">
                                            <Button
                                              onClick={() => setReportingNoShowOrderId(order.id)}
                                              size="sm"
                                              type="button"
                                              variant="outline"
                                            >
                                              <AlertTriangle aria-hidden="true" className="size-3.5" />
                                              {order.role === "buyer"
                                                ? "Report Seller No-Show"
                                                : "Report Buyer No-Show"}
                                            </Button>
                                            <span className="seller-helper-text">
                                              15-minute grace ended at{" "}
                                              <strong>{formatWibDateTime(graceEndMs)}</strong>. Your
                                              presence is verified and your counterpart has not
                                              checked in.
                                            </span>
                                          </div>
                                        )
                                      ) : (
                                        <p className="seller-helper-text">
                                          {!pastGrace
                                            ? `No-show reporting unlocks only after the full 15-minute grace period (after ${formatWibDateTime(graceEndMs)}) for a party who passed the 10 m presence check.`
                                            : "Only a party who passed the 10 m presence check during the agreed window can report an absent counterpart after the 15-minute grace period."}
                                        </p>
                                      )}
                                    </div>
                                  ) : null}

                                  {/* Incomplete Meeting, One Repeat Meeting (distinct from reschedule), and Active Dispute for Admin */}
                                  {singleDeclaration ||
                                  evidenceCount > 0 ||
                                  order.repeatProposal?.status === "pending" ? (
                                    <div className="order-presence-panel">
                                      <p className="eyebrow">
                                        Incomplete Meeting Resolution · Preserved Evidence (
                                        {Math.max(evidenceCount, singleDeclaration ? 1 : 0)}{" "}
                                        declaration
                                        {Math.max(evidenceCount, singleDeclaration ? 1 : 0) === 1
                                          ? ""
                                          : "s"}
                                        )
                                      </p>

                                      {singleDeclaration && !meetingClosed ? (
                                        <div className="order-buyer-actions-row">
                                          <Button
                                            disabled={closingMeetingOrderId === order.id}
                                            onClick={() =>
                                              void handleCloseIncompleteMeeting(order)
                                            }
                                            size="sm"
                                            type="button"
                                            variant="outline"
                                          >
                                            {closingMeetingOrderId === order.id
                                              ? "Closing meeting…"
                                              : "End Incomplete Meeting"}
                                          </Button>
                                          <span className="seller-helper-text">
                                            Closes this meeting with the single declaration
                                            preserved and Escrow held, blocking remote completion so
                                            you can arrange one repeat or open an Active Dispute.
                                          </span>
                                        </div>
                                      ) : null}

                                      {meetingClosed && singleDeclaration ? (
                                        <p className="seller-helper-text">
                                          This meeting ended with one handover declaration preserved
                                          as evidence and Simulated Escrow held. Remote confirmation
                                          cannot complete this meeting.
                                        </p>
                                      ) : null}

                                      {order.repeatProposal?.status === "pending" ? (
                                        <div
                                          className="schedule-adjustment-card is-pending"
                                          role="status"
                                        >
                                          <p className="schedule-adjustment-title">
                                            Proposed Repeat Meeting #2 (Final Repeat — Distinct from
                                            Rescheduling)
                                          </p>
                                          <p className="seller-helper-text">
                                            Meeting #2 requires fresh 10 m presence checks and fresh
                                            matching declarations from both Buyer and Seller.
                                            Earlier declarations are never combined across meetings.
                                          </p>
                                          <ul className="schedule-offered-list">
                                            {order.repeatProposal.windows.map((win) => {
                                              const acceptKey = `${order.id}:${win.id}`;
                                              return (
                                                <li
                                                  className="schedule-offered-item"
                                                  key={win.id}
                                                >
                                                  <span>
                                                    <Calendar
                                                      aria-hidden="true"
                                                      className="seller-inline-icon"
                                                    />{" "}
                                                    <strong>{formatHandoverWindowLabel(win)}</strong>
                                                  </span>
                                                  {order.role === "buyer" ? (
                                                    <Button
                                                      disabled={acceptingRepeatWindowKey !== null}
                                                      onClick={() =>
                                                        void handleAcceptRepeatWindow(order, win.id)
                                                      }
                                                      size="sm"
                                                      type="button"
                                                    >
                                                      {acceptingRepeatWindowKey === acceptKey
                                                        ? "Accepting…"
                                                        : "Accept Repeat Window"}
                                                    </Button>
                                                  ) : null}
                                                </li>
                                              );
                                            })}
                                          </ul>
                                        </div>
                                      ) : canSellerProposeRepeat ? (
                                        order.role === "seller" ? (
                                          <div className="schedule-adjust-toggle-wrap">
                                            <Button
                                              onClick={() =>
                                                proposingRepeatOrderId === order.id
                                                  ? setProposingRepeatOrderId(null)
                                                  : openRepeatProposalForm(order)
                                              }
                                              size="sm"
                                              type="button"
                                              variant="outline"
                                            >
                                              <Calendar aria-hidden="true" className="size-3.5" />
                                              {proposingRepeatOrderId === order.id
                                                ? "Cancel Repeat Proposal"
                                                : "Propose One Repeat Meeting (Final Repeat)"}
                                            </Button>

                                            {proposingRepeatOrderId === order.id ? (
                                              <form
                                                className="schedule-adjustment-form"
                                                onSubmit={(event) =>
                                                  void handleProposeRepeat(event, order)
                                                }
                                              >
                                                <p className="seller-helper-text">
                                                  Offer at least 2 future 30-minute WIB windows
                                                  inside the original 7-day completion allowance
                                                  (by{" "}
                                                  <strong>
                                                    {formatWibDateTime(
                                                      order.effectiveCompletionDeadlineMs ??
                                                        order.completionDeadlineMs,
                                                    )}
                                                  </strong>
                                                  ). Repeat scheduling is distinct from rescheduling
                                                  and requires fresh presence and matching
                                                  declarations at Meeting #2.
                                                </p>
                                                {repeatWindows.map((win, idx) => (
                                                  <div
                                                    className="schedule-window-row"
                                                    key={`repeat-win-${idx}`}
                                                  >
                                                    <div className="schedule-window-field">
                                                      <Label
                                                        htmlFor={`repeat-date-${order.id}-${idx}`}
                                                      >
                                                        Repeat window {idx + 1} date (WIB)
                                                      </Label>
                                                      <Input
                                                        id={`repeat-date-${order.id}-${idx}`}
                                                        max={formatWibDate(
                                                          order.effectiveCompletionDeadlineMs ??
                                                            order.completionDeadlineMs,
                                                        )}
                                                        min={formatWibDate(Date.now())}
                                                        onChange={(event) =>
                                                          setRepeatWindows((prev) =>
                                                            prev.map((item, itemIdx) =>
                                                              itemIdx === idx
                                                                ? {
                                                                    ...item,
                                                                    date: event.target.value,
                                                                  }
                                                                : item,
                                                            ),
                                                          )
                                                        }
                                                        required
                                                        type="date"
                                                        value={win.date}
                                                      />
                                                    </div>
                                                    <div className="schedule-window-field">
                                                      <Label
                                                        htmlFor={`repeat-time-${order.id}-${idx}`}
                                                      >
                                                        30-minute window (WIB)
                                                      </Label>
                                                      <select
                                                        className="seller-select"
                                                        id={`repeat-time-${order.id}-${idx}`}
                                                        onChange={(event) =>
                                                          setRepeatWindows((prev) =>
                                                            prev.map((item, itemIdx) =>
                                                              itemIdx === idx
                                                                ? {
                                                                    ...item,
                                                                    startTime: event.target.value,
                                                                  }
                                                                : item,
                                                            ),
                                                          )
                                                        }
                                                        value={win.startTime}
                                                      >
                                                        {HANDOVER_WINDOW_START_SLOTS.map((slot) => (
                                                          <option key={slot} value={slot}>
                                                            {formatSlotRangeLabel(slot)}
                                                          </option>
                                                        ))}
                                                      </select>
                                                    </div>
                                                  </div>
                                                ))}
                                                <Button
                                                  disabled={submittingRepeatProposal}
                                                  size="sm"
                                                  type="submit"
                                                >
                                                  {submittingRepeatProposal
                                                    ? "Sending repeat windows…"
                                                    : "Send Repeat Proposal"}
                                                </Button>
                                              </form>
                                            ) : null}
                                          </div>
                                        ) : (
                                          <p className="seller-helper-text">
                                            Waiting for Seller{" "}
                                            <strong>{order.counterpartyName}</strong> to propose one
                                            repeat meeting inside the 7-day allowance, or you may
                                            open an Active Dispute below.
                                          </p>
                                        )
                                      ) : meetingClosed &&
                                        meetingNumber >= MAX_HANDOVER_MEETINGS ? (
                                        <p className="seller-helper-text">
                                          This order already used its one permitted repeat meeting.
                                          No second repeat is available — open an Active Dispute for
                                          Admin resolution.
                                        </p>
                                      ) : null}

                                      {canOpenCase ? (
                                        openingDisputeOrderId === order.id ? (
                                          <form
                                            className="schedule-adjustment-form"
                                            onSubmit={(event) =>
                                              void handleOpenIncompleteDispute(event, order)
                                            }
                                          >
                                            <p className="schedule-adjustment-title">
                                              Open Active Dispute for Admin Resolution
                                            </p>
                                            <p className="seller-helper-text">
                                              Opening this case sends the preserved handover
                                              evidence to Jualokal Admin for review without settling
                                              or releasing Escrow. Retrying will never settle it.
                                            </p>
                                            <textarea
                                              className="seller-textarea"
                                              maxLength={600}
                                              onChange={(event) =>
                                                setIncompleteDisputeNote(event.target.value)
                                              }
                                              placeholder="Optional short note for Admin review (e.g. counterpart did not confirm before leaving)."
                                              rows={2}
                                              value={incompleteDisputeNote}
                                            />
                                            <div className="order-buyer-actions-row">
                                              <Button
                                                disabled={submittingIncompleteDispute}
                                                size="sm"
                                                type="submit"
                                              >
                                                {submittingIncompleteDispute
                                                  ? "Opening case…"
                                                  : "Submit Active Dispute Case"}
                                              </Button>
                                              <Button
                                                disabled={submittingIncompleteDispute}
                                                onClick={() => setOpeningDisputeOrderId(null)}
                                                size="sm"
                                                type="button"
                                                variant="outline"
                                              >
                                                Cancel
                                              </Button>
                                            </div>
                                          </form>
                                        ) : (
                                          <div className="order-buyer-actions-row">
                                            <Button
                                              onClick={() => {
                                                setOpeningDisputeOrderId(order.id);
                                                setIncompleteDisputeNote("");
                                              }}
                                              size="sm"
                                              type="button"
                                              variant="outline"
                                            >
                                              <Scale aria-hidden="true" className="size-3.5" />
                                              Open Active Dispute (Admin Review)
                                            </Button>
                                          </div>
                                        )
                                      ) : null}
                                    </div>
                                  ) : null}

                                  {order.role === "buyer" && !myConfirmed && complainingOrderId === order.id ? (
                                    <form
                                      className="order-complaint-form"
                                      onSubmit={(event) =>
                                        void handleSubmitComplaint(event, order.id)
                                      }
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
                                            setDisputeReason(event.target.value as MaterialMismatchReasonLabel)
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
                              );
                            })()
                          : null}
                      </div>
                    </div>
                  ) : null}

                  {/* Cancel Paid Order controls (protected against Safety Hold, Dispute, Under Review, Completed, Refunded, Cancelled) */}
                  {(order.status === "awaiting_seller" ||
                    order.status === "schedule_proposed" ||
                    order.status === "handover_scheduled") &&
                  order.escrowStatus === "held" &&
                  !order.safetyHoldActive ? (
                    (() => {
                      const nowCheck = Math.max(clockNowMs, Date.now());
                      const agreedStartMs =
                        order.agreedSchedule?.window.startMs ?? order.handoverStartMs ?? null;
                      const willStrike =
                        order.status === "handover_scheduled" &&
                        agreedStartMs !== null &&
                        isLateCancellation(agreedStartMs, nowCheck);
                      const lateCutoffMs =
                        agreedStartMs !== null
                          ? agreedStartMs - HANDOVER_LATE_CANCELLATION_CUTOFF_MS
                          : null;

                      return (
                        <div className="order-cancel-section">
                          {cancellingOrderId === order.id ? (
                            <div className="schedule-adjustment-card is-pending" role="region">
                              <p className="schedule-adjustment-title">
                                {willStrike
                                  ? "Confirm Late Cancellation (Private Reliability Strike Applies)"
                                  : "Confirm Order Cancellation (No Reliability Strike)"}
                              </p>
                              <p className="seller-helper-text">
                                {willStrike
                                  ? `You are cancelling at or within 4 hours of the agreed handover start (${lateCutoffMs ? `cutoff was ${formatWibDateTime(lateCutoffMs)}` : "within 4 hours"}). Simulated Escrow will be refunded in full to the Buyer, the listing will return to sale if quota allows, and a private 30-day Reliability Strike will be recorded on your account.`
                                  : "Simulated Escrow will be refunded in full to the Buyer with no Reliability Strike for either party, and the listing will return to sale if the seller's active listing quota allows."}
                              </p>
                              <div className="order-buyer-actions-row">
                                <Button
                                  disabled={submittingCancelOrderId === order.id}
                                  onClick={() => void handleCancelOrder(order)}
                                  size="sm"
                                  type="button"
                                >
                                  {submittingCancelOrderId === order.id
                                    ? "Cancelling order…"
                                    : willStrike
                                      ? "Confirm Late Cancellation"
                                      : "Confirm Cancellation"}
                                </Button>
                                <Button
                                  disabled={submittingCancelOrderId === order.id}
                                  onClick={() => setCancellingOrderId(null)}
                                  size="sm"
                                  type="button"
                                  variant="outline"
                                >
                                  Keep Order
                                </Button>
                              </div>
                            </div>
                          ) : (
                            <div className="order-buyer-actions-row">
                              <Button
                                onClick={() => setCancellingOrderId(order.id)}
                                size="sm"
                                type="button"
                                variant="outline"
                              >
                                <Trash2 aria-hidden="true" className="size-3.5" />
                                Cancel Order
                              </Button>
                              {order.status === "handover_scheduled" && lateCutoffMs !== null ? (
                                <span className="seller-helper-text">
                                  {willStrike
                                    ? "Cancelling now (within 4 hours of handover) applies a private Reliability Strike."
                                    : `Free cancellation without strike until ${formatWibDateTime(lateCutoffMs)} (more than 4 hours before handover).`}
                                </span>
                              ) : (
                                <span className="seller-helper-text">
                                  Cancel anytime before a handover schedule is agreed for a full
                                  refund with no strike.
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })()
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
                              ? `Buyer ${order.counterpartyName} opened a dispute. Review the details and approve a refund or escalate to Jualokal review. The 7-day handover completion clock is paused while this Active Dispute is open.`
                              : "Your dispute was submitted. Simulated Escrow remains held and the 7-day handover completion clock is paused while this Active Dispute is open."}
                          </p>
                        </div>
                      </div>

                      {order.disputeNote ? (
                        <p className="order-dispute-note">
                          <strong>Buyer note:</strong> {order.disputeNote}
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
                          <img alt="Buyer dispute evidence photo" src={order.disputePhotoUrl} />
                        </div>
                      ) : null}

                      {!order.safetyHoldActive && order.role === "seller" ? (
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
                            review. Simulated Escrow remains held and the 7-day handover completion
                            clock stays paused until an Admin records a decision.
                            {order.disputeCaseType === "incomplete_handover"
                              ? ` Opened by ${order.disputeOpenedBy === "seller" ? "Seller" : "Buyer"} · Preserved evidence: ${order.confirmationEvidence?.length ?? 0} declaration(s) · Available to Admin for resolution.`
                              : ""}
                          </p>
                        </div>
                      </div>
                      {order.disputeNote ? (
                        <p className="order-dispute-note">
                          <strong>Dispute details:</strong> {order.disputeNote}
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
                          Simulated Escrow was refunded to the Buyer.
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
                            ? "Transaction Completed · Admin Release to Seller"
                            : "Transaction Completed"}
                        </strong>
                        <p>
                          {order.disputeResolutionDecision === "release_seller"
                            ? "Simulated Escrow was released to the Seller by Admin decision."
                            : "Simulated Escrow was released to the Seller and Member Tier progress was updated."}
                        </p>
                        {order.disputeResolutionReason ? (
                          <p>
                            <strong>Alasan Admin:</strong> {order.disputeResolutionReason}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  ) : null}

                  {!order.safetyHoldActive && isActiveOrderStatus(order.status) ? (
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
            </section>
          )}
        </main>
      )}
    </div>
  );
}
