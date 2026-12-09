import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Crosshair,
  Lock,
  MapPin,
  ShieldCheck,
} from "@/components/ui/animated-icons";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";

import { SellerAnchorMap } from "@/components/seller-anchor-map";
import { JualokalLogo } from "@/components/jualokal-logo";
import {
  PayoutProviderDropdown,
  PayoutProviderLogo,
} from "@/components/ui/payout-provider-dropdown";
import type { MapPoint } from "@/map-points";
import { isValidMapPoint, maskPayoutAccountNumber } from "@/seller-domain";

export type SellerActivationPayload = {
  homeAnchor: MapPoint;
  address: string;
  landmark: string | null;
  payoutProvider: string;
  payoutAccountNumber: string;
  payoutAccountHolder: string;
  rulesAccepted: true;
};

type SellerActivationWizardProps = {
  error: string | null;
  onActivated: (payload: SellerActivationPayload) => Promise<void>;
  onClose: () => void;
  submitting: boolean;
};

type WizardStep = 1 | 2 | 3;

const DEFAULT_MAP_CENTER: MapPoint = { lat: -6.9175, lng: 107.6191 };

const STEP_LABELS: readonly { step: WizardStep; title: string }[] = [
  { step: 1, title: "Home Anchor" },
  { step: 2, title: "Payout" },
  { step: 3, title: "Rules" },
];

export function SellerActivationWizard({
  error,
  onActivated,
  onClose,
  submitting,
}: SellerActivationWizardProps) {
  const [hydrated, setHydrated] = useState(false);
  const [step, setStep] = useState<WizardStep>(1);
  const [stepDirection, setStepDirection] = useState<"forward" | "back">("forward");
  const [step1PanelCollapsed, setStep1PanelCollapsed] = useState(false);
  const [mapViewportCenter, setMapViewportCenter] = useState<MapPoint>(DEFAULT_MAP_CENTER);

  // Kept strictly in component memory for this flow; never written to browser storage.
  const [homeAnchor, setHomeAnchor] = useState<MapPoint | null>(null);
  const [address, setAddress] = useState("");
  const [landmark, setLandmark] = useState("");
  const [payoutProvider, setPayoutProvider] = useState("");
  const [payoutAccountNumber, setPayoutAccountNumber] = useState("");
  const [payoutAccountHolder, setPayoutAccountHolder] = useState("");
  const [rulesAccepted, setRulesAccepted] = useState(false);

  const [touched, setTouched] = useState<{
    address?: boolean;
    provider?: boolean;
    accountNumber?: boolean;
    accountHolder?: boolean;
  }>({});
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  const cleanAddress = address.trim();
  const cleanLandmark = landmark.trim();
  const cleanProvider = payoutProvider.trim();
  const compactAccountNumber = payoutAccountNumber.trim().replace(/\s+/g, "");
  const cleanHolder = payoutAccountHolder.trim();

  const step1Valid = Boolean(
    homeAnchor &&
      isValidMapPoint(homeAnchor) &&
      cleanAddress.length > 0 &&
      cleanAddress.length <= 400 &&
      cleanLandmark.length <= 200,
  );

  const providerValid = cleanProvider.length >= 2 && cleanProvider.length <= 60;
  const accountNumberValid =
    compactAccountNumber.length >= 6 && compactAccountNumber.length <= 32;
  const accountHolderValid = cleanHolder.length >= 2 && cleanHolder.length <= 100;
  const step2Valid = providerValid && accountNumberValid && accountHolderValid;

  const canComplete = hydrated && !submitting && step1Valid && step2Valid && rulesAccepted;

  function handlePickPin(point: MapPoint, resolvedAddress?: string) {
    setHomeAnchor(point);
    setMapViewportCenter(point);
    setLocalError(null);
    if (resolvedAddress) {
      setAddress(resolvedAddress);
    } else if (!address.trim() || address.startsWith("Coordinates ")) {
      setAddress(`Coordinates ${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}`);
    }
  }

  function handleContinue() {
    setLocalError(null);
    if (step === 1) {
      if (!homeAnchor || !isValidMapPoint(homeAnchor)) {
        setLocalError("Drop your private Home Anchor pin on the map first.");
        return;
      }
      if (!cleanAddress) {
        setTouched((prev) => ({ ...prev, address: true }));
        setLocalError("Enter a location label or address for your Home Anchor.");
        return;
      }
      setStepDirection("forward");
      setStep(2);
      return;
    }

    if (step === 2) {
      if (!step2Valid) {
        setTouched((prev) => ({
          ...prev,
          provider: true,
          accountNumber: true,
          accountHolder: true,
        }));
        if (!providerValid) {
          setLocalError("Select a bank or e-wallet provider.");
        } else if (!accountNumberValid) {
          setLocalError("Enter a valid account or e-wallet number (6 to 32 characters).");
        } else {
          setLocalError("Enter the account holder name (2 to 100 characters).");
        }
        return;
      }
      setStepDirection("forward");
      setStep(3);
    }
  }

  function handleBack() {
    setLocalError(null);
    setStepDirection("back");
    if (step === 3) setStep(2);
    else if (step === 2) setStep(1);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step < 3) {
      handleContinue();
      return;
    }

    setLocalError(null);
    if (!homeAnchor || !isValidMapPoint(homeAnchor) || !cleanAddress) {
      setLocalError("Complete your private Home Anchor in Step 1 before activating.");
      return;
    }
    if (!step2Valid) {
      setLocalError("Complete your private payout destination in Step 2 before activating.");
      return;
    }
    if (!rulesAccepted) {
      setLocalError("Accept Jualokal's listing and handover rules to activate selling.");
      return;
    }

    void onActivated({
      homeAnchor,
      address: cleanAddress,
      landmark: cleanLandmark || null,
      payoutProvider: cleanProvider,
      payoutAccountNumber: compactAccountNumber,
      payoutAccountHolder: cleanHolder,
      rulesAccepted: true,
    });
  }

  const displayError = localError ?? error;

  const step1Overlay = step1PanelCollapsed ? (
    <button
      aria-expanded={false}
      className="seller-wizard-overlay-chip"
      onClick={() => setStep1PanelCollapsed(false)}
      type="button"
    >
      <MapPin aria-hidden="true" className="size-4" />
      <span>Private Home Anchor</span>
      {step1Valid ? (
        <span aria-hidden="true" className="seller-wizard-ready-dot" />
      ) : null}
      <ChevronDown aria-hidden="true" className="size-4 seller-wizard-chip-chevron" />
    </button>
  ) : (
    <aside
      aria-label="Private Home Anchor details"
      className="seller-wizard-overlay-card"
    >
      <div className="seller-wizard-overlay-head">
        <div>
          <p className="eyebrow">Step 1 of 3</p>
          <h2>Private Home Anchor</h2>
        </div>
        <button
          aria-expanded={true}
          aria-label="Collapse Private Home Anchor panel"
          className="seller-wizard-collapse-btn"
          onClick={() => setStep1PanelCollapsed(true)}
          title="Minimize panel to pan map"
          type="button"
        >
          <ChevronUp aria-hidden="true" className="size-4" />
        </button>
      </div>

      <div className="seller-wizard-overlay-scroll">
        <div className="seller-wizard-pin-card">
          <div className="seller-wizard-pin-row">
            <span className={`seller-wizard-pin-badge${homeAnchor ? " is-placed" : ""}`}>
              <MapPin aria-hidden="true" className="size-3.5" />
              {homeAnchor ? "Private pin placed" : "Drop your private pin"}
            </span>
            <button
              className="seller-wizard-center-btn"
              onClick={() => handlePickPin(mapViewportCenter)}
              type="button"
            >
              <Crosshair aria-hidden="true" className="size-3.5" />
              Place pin at map center
            </button>
          </div>
          <p className="seller-wizard-pin-hint">
            {homeAnchor
              ? "Drag the pin or tap the map to fine-tune. Buyers only see an approximate marker within 1 km."
              : "Tap anywhere on the map, search a place, or use My location."}
          </p>
        </div>

        <div className="seller-wizard-fields">
          <div className="seller-wizard-field">
            <label htmlFor="activation-address">Location label / address</label>
            <input
              id="activation-address"
              maxLength={400}
              onBlur={() => setTouched((prev) => ({ ...prev, address: true }))}
              onChange={(event) => {
                setAddress(event.target.value);
                setLocalError(null);
              }}
              placeholder="e.g. Jl. Dipatiukur No. 12, Coblong, Bandung"
              required
              type="text"
              value={address}
            />
            {touched.address && !cleanAddress ? (
              <p className="seller-wizard-field-hint is-error">
                Enter a location label or address for your Home Anchor.
              </p>
            ) : null}
          </div>

          <div className="seller-wizard-field">
            <label htmlFor="activation-landmark">Landmark note (optional)</label>
            <input
              id="activation-landmark"
              maxLength={200}
              onChange={(event) => setLandmark(event.target.value)}
              placeholder="e.g. Near convenience store gate"
              type="text"
              value={landmark}
            />
          </div>
        </div>

        <div className="seller-wizard-privacy-note">
          <ShieldCheck aria-hidden="true" className="size-4 shrink-0" />
          <p>
            Stored in a private server-only record. Never shared with visitors, buyers, or other
            Sellers.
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
              <span>Private Home Anchor ready</span>
            </>
          ) : (
            <span>Drop pin &amp; add label</span>
          )}
        </span>
        <button
          className="seller-wizard-primary-btn"
          disabled={submitting || !step1Valid}
          onClick={handleContinue}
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
      aria-labelledby="seller-activation-title"
      aria-modal="true"
      className="seller-wizard-backdrop"
      role="dialog"
    >
      <form className="seller-wizard-shell" noValidate onSubmit={handleSubmit}>
        <header className="seller-wizard-header">
          <div className="seller-wizard-header-inner">
            <div className="seller-wizard-brand-group">
              <span aria-hidden="true" className="brand-mark seller-wizard-brand-mark">
                <JualokalLogo decorative variant="mark" />
              </span>
              <div className="seller-wizard-title-row">
                <h1 id="seller-activation-title">Seller Activation</h1>
                <span aria-live="polite" className="seller-wizard-step-pill">
                  Step {step} of 3
                </span>
              </div>
            </div>

            <ol aria-label="Setup steps" className="seller-wizard-stepper">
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
              Keep buyer-only membership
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
              <SellerAnchorMap
                homeAnchor={homeAnchor}
                initialCenter={homeAnchor ?? mapViewportCenter}
                onCenterChange={setMapViewportCenter}
                onPickLocation={(point) => handlePickPin(point)}
                onSearchSelect={(point, label) => handlePickPin(point, label)}
                overlay={step1Overlay}
              />
            </div>
          ) : null}

          {step === 2 ? (
            <div className="seller-wizard-centered-step">
              <section
                aria-label="Private payout destination"
                className={`seller-wizard-card seller-wizard-step-enter seller-wizard-step-enter--${stepDirection}`}
                key="step-2"
              >
                <div className="seller-wizard-step-heading">
                  <p className="eyebrow">Step 2 of 3</p>
                  <h2>Private payout destination</h2>
                  <p className="seller-wizard-lead">
                    Choose the bank or e-wallet where Jualokal sends your escrow payout after each
                    confirmed handover.
                  </p>
                </div>

                <div className="seller-wizard-fields">
                  <div className="seller-wizard-field">
                    <label
                      htmlFor="activation-payout-provider"
                      id="activation-payout-provider-label"
                    >
                      Bank or e-wallet
                    </label>
                    <PayoutProviderDropdown
                      disabled={submitting}
                      id="activation-payout-provider"
                      labelId="activation-payout-provider-label"
                      onBlur={() => setTouched((prev) => ({ ...prev, provider: true }))}
                      onChange={(nextProvider) => {
                        setPayoutProvider(nextProvider);
                        setLocalError(null);
                      }}
                      value={payoutProvider}
                    />
                    {touched.provider && !providerValid ? (
                      <p className="seller-wizard-field-hint is-error">
                        Select a bank or e-wallet provider.
                      </p>
                    ) : null}
                  </div>

                  <div className="seller-wizard-field">
                    <label htmlFor="activation-payout-number">Account or e-wallet number</label>
                    <input
                      autoComplete="off"
                      id="activation-payout-number"
                      inputMode="numeric"
                      maxLength={32}
                      minLength={6}
                      onBlur={() => setTouched((prev) => ({ ...prev, accountNumber: true }))}
                      onChange={(event) => {
                        setPayoutAccountNumber(event.target.value);
                        setLocalError(null);
                      }}
                      placeholder="Enter full account or e-wallet number"
                      required
                      type="text"
                      value={payoutAccountNumber}
                    />
                    <p
                      className={`seller-wizard-field-hint${touched.accountNumber && !accountNumberValid ? " is-error" : ""}`}
                    >
                      {touched.accountNumber && !accountNumberValid
                        ? "Enter a valid account or e-wallet number (6 to 32 characters)."
                        : "Only the last 4 digits are displayed back to you after saving."}
                    </p>
                  </div>

                  <div className="seller-wizard-field">
                    <label htmlFor="activation-payout-holder">Account holder name</label>
                    <input
                      id="activation-payout-holder"
                      maxLength={100}
                      minLength={2}
                      onBlur={() => setTouched((prev) => ({ ...prev, accountHolder: true }))}
                      onChange={(event) => {
                        setPayoutAccountHolder(event.target.value);
                        setLocalError(null);
                      }}
                      placeholder="Full name on the bank or e-wallet account"
                      required
                      type="text"
                      value={payoutAccountHolder}
                    />
                    {touched.accountHolder && !accountHolderValid ? (
                      <p className="seller-wizard-field-hint is-error">
                        Enter the account holder name (2 to 100 characters).
                      </p>
                    ) : null}
                  </div>
                </div>

                <div className="seller-wizard-privacy-note">
                  <Lock aria-hidden="true" className="size-4 shrink-0" />
                  <p>
                    Full payout details are stored in a private server-only record. Only the last 4
                    digits are displayed back to you after saving.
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
                    onClick={handleBack}
                    type="button"
                  >
                    <ArrowLeft aria-hidden="true" className="size-4" />
                    <span>Back</span>
                  </button>
                  <button
                    className="seller-wizard-primary-btn"
                    disabled={submitting || !step2Valid}
                    onClick={handleContinue}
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
                aria-label="Selling and handover rules"
                className={`seller-wizard-card seller-wizard-card--wide seller-wizard-step-enter seller-wizard-step-enter--${stepDirection}`}
                key="step-3"
              >
                <div className="seller-wizard-step-heading">
                  <p className="eyebrow">Step 3 of 3</p>
                  <h2>Selling and handover rules</h2>
                  <p className="seller-wizard-lead">
                    One-time setup for Basic, Verified, and Trusted Members. Accept Jualokal's
                    rules to start selling immediately without manual approval.
                  </p>
                </div>

                <dl className="seller-wizard-summary">
                  <div>
                    <dt>Private Home Anchor</dt>
                    <dd>
                      <MapPin aria-hidden="true" className="size-4 seller-wizard-summary-icon" />
                      <span>
                        {cleanAddress}
                        {cleanLandmark ? ` · ${cleanLandmark}` : ""}
                      </span>
                    </dd>
                  </div>
                  <div>
                    <dt>Private payout destination</dt>
                    <dd>
                      <PayoutProviderLogo provider={cleanProvider} size={22} />
                      <span>
                        {cleanProvider} · {maskPayoutAccountNumber(compactAccountNumber)} ·{" "}
                        {cleanHolder}
                      </span>
                    </dd>
                  </div>
                </dl>

                <fieldset className="activation-requirements seller-wizard-rules-fieldset">
                  <legend>Selling and handover rules</legend>
                  <label className="seller-wizard-rules-label" htmlFor="activation-rules">
                    <input
                      checked={rulesAccepted}
                      id="activation-rules"
                      onChange={(event) => {
                        setRulesAccepted(event.target.checked);
                        setLocalError(null);
                      }}
                      required
                      type="checkbox"
                    />
                    <span>
                      <strong>
                        I accept Jualokal's listing, privacy, and in-person handover rules
                      </strong>
                      <small>
                        Listings must be portable local items with honest condition notes, and
                        handovers must stay within your 2 km Seller Convenience Zone.
                      </small>
                    </span>
                  </label>
                </fieldset>

                <div className="seller-wizard-privacy-note">
                  <ShieldCheck aria-hidden="true" className="size-4 shrink-0" />
                  <p>
                    Your exact Home Anchor and full payout details are stored in a private
                    server-only record and are never exposed to visitors, buyers, or other Sellers.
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
                    onClick={handleBack}
                    type="button"
                  >
                    <ArrowLeft aria-hidden="true" className="size-4" />
                    <span>Back</span>
                  </button>
                  <button
                    className="seller-wizard-primary-btn"
                    disabled={!canComplete}
                    type="submit"
                  >
                    <span>
                      {submitting ? "Activating Seller…" : "Complete Seller Activation"}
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
