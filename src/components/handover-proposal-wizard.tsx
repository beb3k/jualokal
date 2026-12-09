import {
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Crosshair,
  Home,
  MapPin,
  RefreshCw,
  ShieldCheck,
} from "@/components/ui/animated-icons";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";

import {
  COD_HANDOVER_MAX_RADIUS_KM,
  formatDistanceKm,
  type MarketplaceOrderItem,
} from "@/buyer-domain";
import { HandoverLocationMap } from "@/components/handover-location-map";
import { JualokalLogo } from "@/components/jualokal-logo";
import { Button } from "@/components/ui/button";
import { HandoverTimePicker } from "@/components/ui/handover-time-picker";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatRupiah } from "@/format";
import type { HandoverPointSource, PublicHandoverPlace } from "@/handover-places";
import {
  computeWindowEndTime,
  formatWibDateTime,
  HANDOVER_MAX_PROPOSED_WINDOWS,
  HANDOVER_MIN_PROPOSED_WINDOWS,
  windowRequiresWellLitPublicPoint,
  type HandoverWindowInput,
} from "@/handover-schedule";
import type { MapPoint } from "@/map-points";
import type { SellerProfileState } from "@/seller-domain";
import { formatMemberTierLabel } from "@/trust";

type WizardStep = 1 | 2 | 3;
type PlacesLookupStatus = "idle" | "loading" | "success" | "empty" | "error";

const STEP_LABELS: readonly { step: WizardStep; title: string }[] = [
  { step: 1, title: "Handover Point" },
  { step: 2, title: "Schedule" },
  { step: 3, title: "Review" },
];

export type HandoverProposalWizardProps = {
  order: MarketplaceOrderItem;
  seller: SellerProfileState;
  codPoint: MapPoint | null;
  codDistanceKm: number | null;
  codOutOfBounds: boolean;
  isFrontGateSelected: boolean;
  pinSource: HandoverPointSource;
  customPickerOpen: boolean;
  selectedPlace: PublicHandoverPlace | null;
  selectedPlaceId: string | null;
  publicPlaces: PublicHandoverPlace[];
  placesStatus: PlacesLookupStatus;
  placesNotice: string | null;
  codAddress: string;
  codLandmark: string;
  publicCoordinates: string | null;
  copiedId: string | null;
  geocoding: boolean;
  geocodeFallbackNotice: string | null;
  proposedWindows: HandoverWindowInput[];
  proposalHasEveningWindow: boolean;
  publicAndWellLit: boolean;
  frontGateOptIn: boolean;
  submitting: boolean;
  error: string | null;
  onClose: () => void;
  onOpenSellerMode?: () => void;
  onReloadPublicPlaces: () => void;
  onSelectPublicPlace: (place: PublicHandoverPlace) => void;
  onOpenCustomPicker: () => void;
  onSelectNearbyTab: () => void;
  onDropCustomPinNearZone: () => void;
  onPickCodPoint: (point: MapPoint) => void;
  onCodSearchSelect: (point: MapPoint, address: string) => void;
  onCodAddressChange: (value: string) => void;
  onCodLandmarkChange: (value: string) => void;
  onCopyCoordinates: (id: string, text: string) => void;
  onToggleFrontGateOptIn: (checked: boolean) => void;
  onProposedWindowsChange: (next: HandoverWindowInput[]) => void;
  onPublicAndWellLitChange: (checked: boolean) => void;
  onClearError: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
};

export function HandoverProposalWizard({
  order,
  seller,
  codPoint,
  codDistanceKm,
  codOutOfBounds,
  isFrontGateSelected,
  pinSource,
  customPickerOpen,
  selectedPlace,
  selectedPlaceId,
  publicPlaces,
  placesStatus,
  placesNotice,
  codAddress,
  codLandmark,
  publicCoordinates,
  copiedId,
  geocoding,
  geocodeFallbackNotice,
  proposedWindows,
  proposalHasEveningWindow,
  publicAndWellLit,
  frontGateOptIn,
  submitting,
  error,
  onClose,
  onOpenSellerMode,
  onReloadPublicPlaces,
  onSelectPublicPlace,
  onOpenCustomPicker,
  onSelectNearbyTab,
  onDropCustomPinNearZone,
  onPickCodPoint,
  onCodSearchSelect,
  onCodAddressChange,
  onCodLandmarkChange,
  onCopyCoordinates,
  onToggleFrontGateOptIn,
  onProposedWindowsChange,
  onPublicAndWellLitChange,
  onClearError,
  onSubmit,
}: HandoverProposalWizardProps) {
  const [step, setStep] = useState<WizardStep>(1);
  const [stepDirection, setStepDirection] = useState<"forward" | "back">("forward");
  const [step1Collapsed, setStep1Collapsed] = useState(false);
  const [mapViewportCenter, setMapViewportCenter] = useState<MapPoint>(
    seller.homeAnchor ?? { lat: -6.9175, lng: 107.6191 },
  );
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  const activePointTab: "nearby" | "custom" =
    customPickerOpen || pinSource === "custom_pin" ? "custom" : "nearby";

  const cleanAddress = codAddress.trim();
  const cleanLandmark = codLandmark.trim();

  const landmarkRequired = isFrontGateSelected || pinSource === "custom_pin";
  const step1Valid = Boolean(
    seller.homeAnchor &&
      (isFrontGateSelected
        ? order.buyerMemberTier === "trusted" && cleanLandmark.length > 0
        : codPoint !== null &&
          !codOutOfBounds &&
          (!landmarkRequired || cleanLandmark.length > 0)),
  );

  const eveningBlockedForFrontGate = isFrontGateSelected && proposalHasEveningWindow;
  const eveningWellLitMissing =
    !isFrontGateSelected && proposalHasEveningWindow && !publicAndWellLit;
  const step2Valid =
    proposedWindows.length >= HANDOVER_MIN_PROPOSED_WINDOWS &&
    proposedWindows.length <= HANDOVER_MAX_PROPOSED_WINDOWS &&
    !eveningBlockedForFrontGate &&
    !eveningWellLitMissing;

  const displayError = localError ?? error;

  function goToStep(next: WizardStep) {
    setLocalError(null);
    onClearError();
    setStepDirection(next >= step ? "forward" : "back");
    setStep(next);
  }

  function handleContinueFromStep1() {
    setLocalError(null);
    onClearError();
    if (!seller.homeAnchor) {
      setLocalError("Set your private Home Anchor in Seller Mode first.");
      return;
    }
    if (isFrontGateSelected) {
      if (order.buyerMemberTier !== "trusted") {
        setLocalError("Front gate handover is available only for Trusted Members.");
        return;
      }
      if (!cleanLandmark) {
        setLocalError("Add a clear front-gate landmark note so the buyer knows where to meet.");
        return;
      }
      // Remove any evening slots automatically if front gate is chosen so Step 2 stays valid.
      const preEvening = proposedWindows.filter(
        (win) =>
          !windowRequiresWellLitPublicPoint({
            startTime: win.startTime,
            endTime: computeWindowEndTime(win.startTime) ?? win.startTime,
          }),
      );
      if (preEvening.length !== proposedWindows.length) {
        onProposedWindowsChange(preEvening);
      }
      goToStep(2);
      return;
    }

    if (!codPoint) {
      setLocalError(
        `Select a nearby public place or drop a custom public pin within ${COD_HANDOVER_MAX_RADIUS_KM} km.`,
      );
      return;
    }
    if (codOutOfBounds) {
      setLocalError(
        `Handover Point must be within ${COD_HANDOVER_MAX_RADIUS_KM} km of your Home Anchor.`,
      );
      return;
    }
    if (pinSource === "custom_pin" && !cleanLandmark) {
      setLocalError("Add a clear landmark note for your custom public pin.");
      return;
    }
    goToStep(2);
  }

  function handleContinueFromStep2() {
    setLocalError(null);
    onClearError();
    if (proposedWindows.length < HANDOVER_MIN_PROPOSED_WINDOWS) {
      setLocalError(
        `Select at least ${HANDOVER_MIN_PROPOSED_WINDOWS} distinct future 30-minute WIB windows.`,
      );
      return;
    }
    if (eveningBlockedForFrontGate) {
      setLocalError(
        "Front gate handover is only allowed when every window finishes by 18:00 WIB.",
      );
      return;
    }
    if (eveningWellLitMissing) {
      setLocalError(
        "Confirm that this Handover Point is a public, well-lit location for windows from 18:00 WIB.",
      );
      return;
    }
    goToStep(3);
  }

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    if (step === 1) {
      event.preventDefault();
      handleContinueFromStep1();
      return;
    }
    if (step === 2) {
      event.preventDefault();
      handleContinueFromStep2();
      return;
    }
    onSubmit(event);
  }

  const step1Overlay = step1Collapsed ? (
    <button
      aria-expanded={false}
      className="seller-wizard-overlay-chip"
      onClick={() => setStep1Collapsed(false)}
      type="button"
    >
      <MapPin aria-hidden="true" className="size-4" />
      <span>Handover Point</span>
      {step1Valid ? (
        <span aria-hidden="true" className="seller-wizard-ready-dot" />
      ) : null}
      <ChevronDown aria-hidden="true" className="size-4 seller-wizard-chip-chevron" />
    </button>
  ) : (
    <aside
      aria-label="Choose Handover Point details"
      className="seller-wizard-overlay-card handover-wizard-overlay-card"
    >
      <div className="seller-wizard-overlay-head">
        <div>
          <p className="eyebrow">
            Step 1 of 3 · {COD_HANDOVER_MAX_RADIUS_KM} km Zone
          </p>
          <h2>Choose Handover Point</h2>
        </div>
        <button
          aria-expanded={true}
          aria-label="Collapse Handover Point panel"
          className="seller-wizard-collapse-btn"
          onClick={() => setStep1Collapsed(true)}
          title="Minimize panel to pan map"
          type="button"
        >
          <ChevronUp aria-hidden="true" className="size-4" />
        </button>
      </div>

      <div className="seller-wizard-overlay-scroll">
        {!isFrontGateSelected ? (
          <div
            aria-label="Handover point mode"
            className="handover-mode-tabs"
            role="tablist"
          >
            <button
              aria-selected={activePointTab === "nearby"}
              className={`handover-mode-tab${activePointTab === "nearby" ? " is-active" : ""}`}
              onClick={() => {
                setLocalError(null);
                onSelectNearbyTab();
              }}
              role="tab"
              type="button"
            >
              Nearby places ({publicPlaces.length})
            </button>
            <button
              aria-selected={activePointTab === "custom"}
              className={`handover-mode-tab${activePointTab === "custom" ? " is-active" : ""}`}
              onClick={() => {
                setLocalError(null);
                onOpenCustomPicker();
              }}
              role="tab"
              type="button"
            >
              Custom public pin
            </button>
          </div>
        ) : null}

        {!isFrontGateSelected && placesNotice ? (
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
              onClick={onReloadPublicPlaces}
              size="sm"
              type="button"
              variant="outline"
            >
              <RefreshCw aria-hidden="true" className="size-3.5" />
              Retry lookup
            </Button>
          </div>
        ) : null}

        {!isFrontGateSelected && activePointTab === "nearby" ? (
          <section aria-label="Nearby public places" className="handover-wizard-subpanel">
            <div className="handover-wizard-subpanel-head">
              <p className="seller-helper-text">
                Pick an OpenStreetMap spot inside your {COD_HANDOVER_MAX_RADIUS_KM} km zone, or
                click a pin on the map.
              </p>
              <button
                className="seller-copy-btn"
                disabled={placesStatus === "loading"}
                onClick={onReloadPublicPlaces}
                type="button"
              >
                <RefreshCw aria-hidden="true" className="seller-inline-icon" />
                {placesStatus === "loading"
                  ? "Loading…"
                  : placesStatus === "error" || placesStatus === "empty"
                    ? "Retry lookup"
                    : "Refresh"}
              </button>
            </div>

            {placesStatus === "loading" ? (
              <p className="seller-helper-text" role="status">
                Loading nearby OpenStreetMap public places within {COD_HANDOVER_MAX_RADIUS_KM} km…
              </p>
            ) : null}

            {publicPlaces.length > 0 ? (
              <ul className="handover-places-list handover-places-list--overlay">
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
                        onClick={() => {
                          setLocalError(null);
                          onSelectPublicPlace(place);
                        }}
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
          </section>
        ) : null}

        {!isFrontGateSelected && activePointTab === "custom" ? (
          <section aria-label="Custom public pin picker" className="handover-wizard-subpanel">
            <div className="seller-wizard-pin-card">
              <div className="seller-wizard-pin-row">
                <span
                  className={`seller-wizard-pin-badge${codPoint && !codOutOfBounds ? " is-placed" : ""}`}
                >
                  <MapPin aria-hidden="true" className="size-3.5" />
                  {codPoint
                    ? codOutOfBounds
                      ? "Outside 2 km limit"
                      : "Custom pin placed"
                    : "Drop a custom public pin"}
                </span>
                <button
                  className="seller-wizard-center-btn"
                  onClick={() => {
                    setLocalError(null);
                    onPickCodPoint(mapViewportCenter);
                  }}
                  type="button"
                >
                  <Crosshair aria-hidden="true" className="size-3.5" />
                  Place pin at map center
                </button>
              </div>
              <p className="seller-wizard-pin-hint">
                Tap inside your {COD_HANDOVER_MAX_RADIUS_KM} km zone, search on the map, or drop a
                starting pin nearby.
              </p>
              <Button
                onClick={() => {
                  setLocalError(null);
                  onDropCustomPinNearZone();
                }}
                size="sm"
                type="button"
                variant="outline"
              >
                <MapPin aria-hidden="true" className="size-3.5" />
                Place custom pin inside 2 km zone
              </Button>
            </div>

            <div className="seller-field-group">
              <div className="seller-field-header">
                <Label htmlFor="cod-address">Public Handover Point label</Label>
                <button
                  className="seller-copy-btn"
                  disabled={!publicCoordinates}
                  onClick={() => {
                    if (publicCoordinates) {
                      onCopyCoordinates(`cod-draft-${publicCoordinates}`, publicCoordinates);
                    }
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
                onChange={(event) => {
                  setLocalError(null);
                  onCodAddressChange(event.target.value);
                }}
                placeholder={
                  geocoding
                    ? "Resolving public location label from OpenStreetMap…"
                    : "Filled automatically when you select a place or drop a pin"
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
              <Home aria-hidden="true" className="size-4 shrink-0" />
            ) : (
              <MapPin aria-hidden="true" className="size-4 shrink-0" />
            )}
            <span>
              {isFrontGateSelected
                ? "Seller front gate opted in · Pre-18:00 WIB windows only"
                : codOutOfBounds
                  ? `${formatDistanceKm(codDistanceKm)} from Home Anchor · Outside ${COD_HANDOVER_MAX_RADIUS_KM} km limit`
                  : selectedPlace
                    ? `${selectedPlace.name} (${selectedPlace.address}) · ${formatDistanceKm(codDistanceKm)} · Within ${COD_HANDOVER_MAX_RADIUS_KM} km`
                    : `Custom public pin · ${formatDistanceKm(codDistanceKm)} · Within ${COD_HANDOVER_MAX_RADIUS_KM} km`}
            </span>
          </div>
        ) : null}

        {order.buyerMemberTier === "trusted" ? (
          <fieldset className="schedule-optin-fieldset handover-wizard-frontgate">
            <legend className="schedule-fieldset-legend">
              Optional front gate (Trusted Member only)
            </legend>
            <label className="schedule-checkbox-row" htmlFor="cod-front-gate-opt-in">
              <input
                checked={frontGateOptIn}
                id="cod-front-gate-opt-in"
                name="frontGateOptIn"
                onChange={(event) => {
                  setLocalError(null);
                  onToggleFrontGateOptIn(event.target.checked);
                }}
                type="checkbox"
              />
              <span>
                <strong>Opt in to offer my front gate for this transaction only</strong>
                <small>
                  Off by default. Requires every offered 30-minute window to finish by 18:00 WIB.
                </small>
              </span>
            </label>
          </fieldset>
        ) : null}

        <div className="seller-wizard-field">
          <label htmlFor="cod-landmark">
            {isFrontGateSelected
              ? "Front-gate landmark note (required)"
              : pinSource === "custom_pin"
                ? "Landmark note (required for custom pin)"
                : "Landmark note (optional)"}
          </label>
          <Input
            aria-required={landmarkRequired}
            id="cod-landmark"
            maxLength={200}
            onChange={(event) => {
              setLocalError(null);
              onCodLandmarkChange(event.target.value);
            }}
            placeholder={
              isFrontGateSelected
                ? "e.g. Outside the dark green front gate near the mailbox"
                : "e.g. Main park gate near the fountain"
            }
            required={landmarkRequired}
            value={codLandmark}
          />
        </div>

        <div className="seller-wizard-privacy-note">
          <ShieldCheck aria-hidden="true" className="size-4 shrink-0" />
          <p>
            {isFrontGateSelected
              ? "Only this Trusted buyer receives your front-gate pin and landmark. Your home address stays private."
              : "Buyers see only the chosen public Handover Point and landmark. Your Home Anchor stays private."}
          </p>
        </div>

        {displayError ? (
          <p className="seller-feedback-error" role="alert">
            {displayError}
          </p>
        ) : null}
      </div>

      <div className="seller-wizard-overlay-actions">
        <span className={`seller-wizard-ready-pill${step1Valid ? " is-ready" : ""}`}>
          {step1Valid ? (
            <>
              <CheckCircle2 aria-hidden="true" className="size-3.5" />
              <span>Handover Point ready</span>
            </>
          ) : (
            <span>
              {landmarkRequired && !cleanLandmark
                ? "Add landmark note"
                : "Select point inside 2 km"}
            </span>
          )}
        </span>
        <button
          className="seller-wizard-primary-btn"
          disabled={submitting || !step1Valid}
          onClick={handleContinueFromStep1}
          type="button"
        >
          <span>Continue</span>
          <ArrowRight aria-hidden="true" className="size-4" />
        </button>
      </div>
    </aside>
  );

  return (
    <div
      aria-labelledby="handover-proposal-wizard-title"
      aria-modal="true"
      className="seller-wizard-backdrop"
      role="dialog"
    >
      <form className="seller-wizard-shell" noValidate onSubmit={handleFormSubmit}>
        <header className="seller-wizard-header">
          <div className="seller-wizard-header-inner">
            <div className="seller-wizard-brand-group">
              <span aria-hidden="true" className="brand-mark seller-wizard-brand-mark">
                <JualokalLogo decorative variant="mark" />
              </span>
              <div className="seller-wizard-title-row">
                <h1 id="handover-proposal-wizard-title">Propose Handover Schedule</h1>
                <span aria-live="polite" className="seller-wizard-step-pill">
                  Step {step} of 3
                </span>
              </div>
            </div>

            <ol aria-label="Handover proposal steps" className="seller-wizard-stepper">
              {STEP_LABELS.map((item) => {
                const isDone = item.step < step;
                const isCurrent = item.step === step;
                return (
                  <li
                    aria-current={isCurrent ? "step" : undefined}
                    className={`seller-wizard-stepper-item${isCurrent ? " is-current" : ""}${isDone ? " is-done" : ""}`}
                    key={item.step}
                  >
                    <span aria-hidden="true" className="seller-wizard-stepper-num">
                      {isDone ? <Check className="size-3" /> : item.step}
                    </span>
                    <span>{item.title}</span>
                  </li>
                );
              })}
            </ol>

            <button
              className="seller-wizard-exit-btn"
              disabled={submitting}
              onClick={onClose}
              type="button"
            >
              <ArrowLeft aria-hidden="true" className="size-3.5" />
              Back to Orders
            </button>
          </div>

          <div aria-hidden="true" className="seller-wizard-progress-track">
            <div
              className="seller-wizard-progress-fill"
              style={{ transform: `scaleX(${step / 3})` }}
            />
          </div>
        </header>

        <div className={`seller-wizard-body seller-wizard-body--step${step}`}>
          {step === 1 ? (
            <div className="seller-wizard-step1-fullmap">
              {seller.homeAnchor ? (
                <HandoverLocationMap
                  handoverPoint={isFrontGateSelected ? null : codPoint}
                  homeAnchor={seller.homeAnchor}
                  mode="seller-picker"
                  onCenterChange={setMapViewportCenter}
                  onPickPoint={(point) => {
                    setLocalError(null);
                    onPickCodPoint(point);
                  }}
                  onSearchSelect={(point, addr) => {
                    setLocalError(null);
                    onCodSearchSelect(point, addr);
                  }}
                  onSelectPublicPlace={(place) => {
                    setLocalError(null);
                    onSelectPublicPlace(place);
                  }}
                  outOfBounds={codOutOfBounds}
                  overlay={step1Overlay}
                  publicPlaces={publicPlaces}
                  selectedPlaceId={selectedPlaceId}
                />
              ) : (
                <div className="seller-wizard-centered-step">
                  <section className="seller-wizard-card">
                    <h2>Set your Home Anchor first</h2>
                    <p className="seller-wizard-lead">
                      Your private Home Anchor is not saved yet. Set your Home Anchor in Seller
                      Mode before choosing a Handover Point.
                    </p>
                    {onOpenSellerMode ? (
                      <Button onClick={onOpenSellerMode} type="button">
                        Open Seller Mode
                      </Button>
                    ) : null}
                  </section>
                </div>
              )}
            </div>
          ) : null}

          {step === 2 ? (
            <div className="seller-wizard-centered-step">
              <section
                aria-label="Propose 30-minute WIB handover windows"
                className={`seller-wizard-card seller-wizard-card--wide seller-wizard-step-enter seller-wizard-step-enter--${stepDirection}`}
                key="proposal-step-2"
              >
                <div className="seller-wizard-step-heading">
                  <p className="eyebrow">Step 2 of 3 · {order.listingSnapshot.title}</p>
                  <h2>Propose 30-minute WIB windows</h2>
                  <p className="seller-wizard-lead">
                    Choose {HANDOVER_MIN_PROPOSED_WINDOWS} to {HANDOVER_MAX_PROPOSED_WINDOWS}{" "}
                    distinct future 30-minute WIB windows within 07:00–22:00 WIB. The buyer picks
                    one or requests an adjustment.
                  </p>
                </div>

                <div className="schedule-deadlines-bar" role="note">
                  <span>
                    <Clock aria-hidden="true" className="seller-inline-icon" />{" "}
                    <strong>Propose by (4h):</strong>{" "}
                    {formatWibDateTime(order.proposalDeadlineMs)}
                  </span>
                  <span>
                    <Calendar aria-hidden="true" className="seller-inline-icon" />{" "}
                    <strong>Agree by (24h):</strong>{" "}
                    {formatWibDateTime(order.agreementDeadlineMs)}
                  </span>
                  <span>
                    <strong>Handover allowance (7d):</strong>{" "}
                    {formatWibDateTime(order.completionDeadlineMs)}
                  </span>
                </div>

                <HandoverTimePicker
                  ariaLabel="Proposed 30-minute WIB handover windows"
                  checkoutMs={order.createdAtMs}
                  forbidEvening={isFrontGateSelected}
                  maxDeadlineMs={order.completionDeadlineMs}
                  maxWindows={HANDOVER_MAX_PROPOSED_WINDOWS}
                  minWindows={HANDOVER_MIN_PROPOSED_WINDOWS}
                  mode="multiple"
                  onChange={(next) => {
                    setLocalError(null);
                    onClearError();
                    onProposedWindowsChange(next);
                  }}
                  values={proposedWindows}
                />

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
                          setLocalError(null);
                          onClearError();
                          onPublicAndWellLitChange(event.target.checked);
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
                ) : (
                  <p className="seller-helper-text">
                    Front gate handover is active for this Trusted Member. Evening slots from 18:00
                    WIB are disabled.
                  </p>
                )}

                {displayError ? (
                  <p className="seller-feedback-error" role="alert">
                    {displayError}
                  </p>
                ) : null}

                <div className="seller-wizard-card-actions">
                  <button
                    className="seller-wizard-secondary-btn"
                    disabled={submitting}
                    onClick={() => goToStep(1)}
                    type="button"
                  >
                    <ArrowLeft aria-hidden="true" className="size-4" />
                    <span>Back</span>
                  </button>
                  <button
                    className="seller-wizard-primary-btn"
                    disabled={submitting || !step2Valid}
                    onClick={handleContinueFromStep2}
                    type="button"
                  >
                    <span>Continue</span>
                    <ArrowRight aria-hidden="true" className="size-4" />
                  </button>
                </div>
              </section>
            </div>
          ) : null}

          {step === 3 ? (
            <div className="seller-wizard-centered-step">
              <section
                aria-label="Review and send handover proposal"
                className={`seller-wizard-card seller-wizard-card--wide seller-wizard-step-enter seller-wizard-step-enter--${stepDirection}`}
                key="proposal-step-3"
              >
                <div className="seller-wizard-step-heading">
                  <p className="eyebrow">Step 3 of 3</p>
                  <h2>Review &amp; send proposal</h2>
                  <p className="seller-wizard-lead">
                    <strong>{order.listingSnapshot.title}</strong> ·{" "}
                    {formatRupiah(order.listingSnapshot.priceIdr)} · Buyer{" "}
                    <strong>{order.counterpartyName}</strong>
                    {order.buyerMemberTier ? (
                      <> ({formatMemberTierLabel(order.buyerMemberTier)})</>
                    ) : null}
                  </p>
                </div>

                <dl className="seller-wizard-summary">
                  <div>
                    <dt className="handover-summary-dt">
                      <span>Handover Point</span>
                      <button
                        className="handover-summary-edit-btn"
                        onClick={() => goToStep(1)}
                        type="button"
                      >
                        Edit
                      </button>
                    </dt>
                    <dd>
                      {isFrontGateSelected ? (
                        <Home aria-hidden="true" className="size-4 seller-wizard-summary-icon" />
                      ) : (
                        <MapPin aria-hidden="true" className="size-4 seller-wizard-summary-icon" />
                      )}
                      <span>
                        {isFrontGateSelected
                          ? `Seller front gate (Trusted Member opt-in)${cleanLandmark ? ` · ${cleanLandmark}` : ""}`
                          : `${selectedPlace ? `${selectedPlace.name} · ` : ""}${cleanAddress || (codPoint ? `Coordinates ${codPoint.lat.toFixed(5)}, ${codPoint.lng.toFixed(5)}` : "")}${cleanLandmark ? ` · Landmark: ${cleanLandmark}` : ""}`}
                      </span>
                    </dd>
                  </div>

                  <div>
                    <dt className="handover-summary-dt">
                      <span>Proposed 30-minute WIB windows ({proposedWindows.length})</span>
                      <button
                        className="handover-summary-edit-btn"
                        onClick={() => goToStep(2)}
                        type="button"
                      >
                        Edit
                      </button>
                    </dt>
                    <dd className="handover-summary-windows">
                      <ul className="handover-summary-window-list">
                        {proposedWindows.map((win) => {
                          const endTime = computeWindowEndTime(win.startTime) ?? win.startTime;
                          return (
                            <li key={`${win.date}_${win.startTime}`}>
                              <Clock aria-hidden="true" className="size-3.5" />
                              <span>
                                {win.date} · {win.startTime}–{endTime} WIB
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                      {!isFrontGateSelected && publicAndWellLit ? (
                        <span className="handover-summary-badge">
                          Confirmed public &amp; well-lit
                        </span>
                      ) : null}
                    </dd>
                  </div>

                  <div>
                    <dt>Order deadlines</dt>
                    <dd>
                      <Calendar aria-hidden="true" className="size-4 seller-wizard-summary-icon" />
                      <span>
                        Propose by {formatWibDateTime(order.proposalDeadlineMs)} · Agree by{" "}
                        {formatWibDateTime(order.agreementDeadlineMs)} · Complete by{" "}
                        {formatWibDateTime(order.completionDeadlineMs)}
                      </span>
                    </dd>
                  </div>
                </dl>

                <div className="seller-wizard-privacy-note">
                  <ShieldCheck aria-hidden="true" className="size-4 shrink-0" />
                  <p>
                    {isFrontGateSelected
                      ? "Because you explicitly opted in for this Trusted Member transaction, only this buyer receives your front-gate pin and landmark note. Your 2 km convenience zone and home address stay private."
                      : "The buyer receives only the chosen Handover Point, landmark, and proposed windows. Your Home Anchor, 2 km convenience zone, and nearby directory are never shared."}
                  </p>
                </div>

                {displayError ? (
                  <p className="seller-feedback-error" role="alert">
                    {displayError}
                  </p>
                ) : null}

                <div className="seller-wizard-card-actions">
                  <button
                    className="seller-wizard-secondary-btn"
                    disabled={submitting}
                    onClick={() => goToStep(2)}
                    type="button"
                  >
                    <ArrowLeft aria-hidden="true" className="size-4" />
                    <span>Back</span>
                  </button>
                  <button
                    className="seller-wizard-primary-btn"
                    disabled={submitting || !step1Valid || !step2Valid}
                    type="submit"
                  >
                    <span>
                      {submitting ? "Sending Proposal…" : "Propose Handover Schedule"}
                    </span>
                  </button>
                </div>
              </section>
            </div>
          ) : null}
        </div>
      </form>
    </div>
  );
}
