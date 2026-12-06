import { MessagesLink } from "@/components/messages-link";
import { MessagesInbox } from "@/components/messages-inbox";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { useBrowsingLocation } from "@/use-browsing-location";

import { isActiveOrderStatus, type MarketplaceOrderItem } from "@/buyer-domain";
import { BuyerWorkspace } from "@/components/buyer-workspace";
import { OrdersWorkspace } from "@/components/orders-workspace";
import { SellerAnchorMap } from "@/components/seller-anchor-map";
import { SellerWorkspace } from "@/components/seller-workspace";
import type { MapPoint } from "@/map-points";
import {
  PAYOUT_PROVIDERS,
  type SellerListingItem,
  type SellerProfileState,
} from "@/seller-domain";
import {
  MEMBER_TIER_LIMITS,
  TRUSTED_MEMBER_PARTNER_TARGET,
  formatMemberTierLabel,
  type MemberTier,
} from "@/trust";
import { getCurrentMember } from "@/utils/auth";
import { getMyOrders } from "@/utils/buyer";
import { completeSellerActivation, getSellerListings } from "@/utils/seller";
import {
  submitVerificationRequest,
  type MemberVerificationRequestSummary,
} from "@/utils/verification";

type VerifiedMemberExperienceProps = {
  activeStrikeCount: number;
  needsOnboarding?: boolean;
  showInbox?: boolean;
  differentPartnerCount: number;
  hasTierBlocker: boolean;
  identityVerified: boolean;
  initialListings: SellerListingItem[];
  initialMode?: "buy" | "sell" | "orders";
  initialOrders: MarketplaceOrderItem[];
  initialSeller: SellerProfileState;
  initialSellerActivationOpen?: boolean;
  initialVerificationRequest?: MemberVerificationRequestSummary | null;
  isAdmin: boolean;
  memberTier: MemberTier;
  onExit: () => Promise<boolean>;
  profilePictureAdded: boolean;
  publicIdentity: string;
  qualifyingPartnerCount: number;
  successfulHandoverCount: number;
};

type SellerActivationPayload = {
  homeAnchor: MapPoint;
  address: string;
  landmark: string | null;
  payoutProvider: string;
  payoutAccountNumber: string;
  payoutAccountHolder: string;
  rulesAccepted: true;
};

const DEFAULT_MAP_CENTER: MapPoint = { lat: -6.9175, lng: 107.6191 };

function SellerActivationPanel({
  error,
  onActivated,
  onClose,
  submitting,
}: {
  error: string | null;
  onActivated: (payload: SellerActivationPayload) => Promise<void>;
  onClose: () => void;
  submitting: boolean;
}) {
  const [hydrated, setHydrated] = useState(false);
  const [homeAnchor, setHomeAnchor] = useState<MapPoint | null>(null);
  const [address, setAddress] = useState("");
  const [landmark, setLandmark] = useState("");
  const [payoutProvider, setPayoutProvider] = useState("");
  const [payoutAccountNumber, setPayoutAccountNumber] = useState("");
  const [payoutAccountHolder, setPayoutAccountHolder] = useState("");
  const [rulesAccepted, setRulesAccepted] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    setHydrated(true);
  }, []);

  function handlePickPin(point: MapPoint, resolvedAddress?: string) {
    setHomeAnchor(point);
    setLocalError(null);
    if (resolvedAddress) {
      setAddress(resolvedAddress);
    } else if (!address.trim() || address.startsWith("Coordinates ")) {
      setAddress(`Coordinates ${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}`);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLocalError(null);
    if (!homeAnchor) {
      setLocalError("Drop your private Home Anchor pin on the map first.");
      return;
    }
    const cleanAddress = address.trim();
    if (!cleanAddress) {
      setLocalError("Enter a location label or address for your Home Anchor.");
      return;
    }
    if (!rulesAccepted) {
      setLocalError("Accept Jualokal's listing and handover rules to activate selling.");
      return;
    }

    void onActivated({
      homeAnchor,
      address: cleanAddress,
      landmark: landmark.trim() || null,
      payoutProvider: payoutProvider.trim(),
      payoutAccountNumber: payoutAccountNumber.trim(),
      payoutAccountHolder: payoutAccountHolder.trim(),
      rulesAccepted: true,
    });
  }

  const displayError = localError ?? error;

  return (
    <div className="dialog-backdrop">
      <section
        aria-labelledby="seller-activation-title"
        aria-modal="true"
        className="registration-panel seller-activation-panel"
        role="dialog"
      >
        <button
          aria-label="Close Seller Activation"
          className="icon-button"
          onClick={onClose}
          type="button"
        >
          ×
        </button>
        <p className="eyebrow">Seller Activation</p>
        <h2 id="seller-activation-title">Seller Activation</h2>
        <p className="panel-lead">
          One-time setup for Basic, Verified, and Trusted Members. Set your private Home Anchor,
          add a private payout destination, and accept Jualokal's rules to start selling
          immediately without manual approval.
        </p>
        <div className="registration-note">
          <span aria-hidden="true">◇</span>
          <p>
            Your exact Home Anchor and full payout details are stored in a private server-only
            record and are never exposed to visitors, buyers, or other Sellers.
          </p>
        </div>

        <form className="grid gap-5 mt-5" onSubmit={handleSubmit}>
          <div className="grid gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong className="text-sm">1. Private Home Anchor pin</strong>
              <button
                className="button button-compact button-outline"
                onClick={() => handlePickPin(DEFAULT_MAP_CENTER)}
                type="button"
              >
                Place pin at map center
              </button>
            </div>
            <SellerAnchorMap
              homeAnchor={homeAnchor}
              onPickLocation={(point) => handlePickPin(point)}
              onSearchSelect={(point, label) => handlePickPin(point, label)}
            />
            <p className="text-xs text-muted-foreground">
              {homeAnchor
                ? `Private pin selected: ${homeAnchor.lat.toFixed(5)}, ${homeAnchor.lng.toFixed(5)} (buyers only see an approximate Seller Discovery Marker within 1 km).`
                : "Click the map, search a place, or place the pin at map center to drop your Home Anchor."}
            </p>
            <div className="grid gap-2">
              <label className="text-sm font-medium" htmlFor="activation-address">
                Location label / address
              </label>
              <input
                className="h-10 rounded-md border bg-background px-3 text-sm"
                id="activation-address"
                maxLength={400}
                onChange={(event) => setAddress(event.target.value)}
                placeholder="e.g. Jl. Dipatiukur No. 12, Coblong, Bandung"
                required
                type="text"
                value={address}
              />
            </div>
            <div className="grid gap-2">
              <label className="text-sm font-medium" htmlFor="activation-landmark">
                Landmark note (optional)
              </label>
              <input
                className="h-10 rounded-md border bg-background px-3 text-sm"
                id="activation-landmark"
                maxLength={200}
                onChange={(event) => setLandmark(event.target.value)}
                placeholder="e.g. Near convenience store gate"
                type="text"
                value={landmark}
              />
            </div>
          </div>

          <div className="grid gap-3">
            <strong className="text-sm">2. Private payout destination</strong>
            <div className="grid gap-2">
              <label className="text-sm font-medium" htmlFor="activation-payout-provider">
                Bank or e-wallet
              </label>
              <input
                className="h-10 rounded-md border bg-background px-3 text-sm"
                id="activation-payout-provider"
                list="activation-payout-providers"
                maxLength={60}
                minLength={2}
                onChange={(event) => setPayoutProvider(event.target.value)}
                placeholder="e.g. BCA, Mandiri, GoPay, OVO"
                required
                type="text"
                value={payoutProvider}
              />
              <datalist id="activation-payout-providers">
                {PAYOUT_PROVIDERS.map((provider) => (
                  <option key={provider} value={provider} />
                ))}
              </datalist>
            </div>
            <div className="grid gap-2">
              <label className="text-sm font-medium" htmlFor="activation-payout-number">
                Account or e-wallet number
              </label>
              <input
                autoComplete="off"
                className="h-10 rounded-md border bg-background px-3 text-sm"
                id="activation-payout-number"
                inputMode="numeric"
                maxLength={32}
                minLength={6}
                onChange={(event) => setPayoutAccountNumber(event.target.value)}
                placeholder="Enter full account or e-wallet number"
                required
                type="text"
                value={payoutAccountNumber}
              />
              <p className="text-xs text-muted-foreground">
                Only the last 4 digits are displayed back to you after saving.
              </p>
            </div>
            <div className="grid gap-2">
              <label className="text-sm font-medium" htmlFor="activation-payout-holder">
                Account holder name
              </label>
              <input
                className="h-10 rounded-md border bg-background px-3 text-sm"
                id="activation-payout-holder"
                maxLength={100}
                minLength={2}
                onChange={(event) => setPayoutAccountHolder(event.target.value)}
                placeholder="Full name on the bank or e-wallet account"
                required
                type="text"
                value={payoutAccountHolder}
              />
            </div>
          </div>

          <fieldset className="activation-requirements">
            <legend>3. Selling and handover rules</legend>
            <label htmlFor="activation-rules">
              <input
                checked={rulesAccepted}
                id="activation-rules"
                onChange={(event) => setRulesAccepted(event.target.checked)}
                required
                type="checkbox"
              />
              <span>
                <strong>I accept Jualokal's listing, privacy, and in-person handover rules</strong>
                <small>
                  Listings must be portable local items with honest condition notes, and handovers
                  must stay within your 2 km Seller Convenience Zone.
                </small>
              </span>
            </label>
          </fieldset>

          {displayError ? (
            <p className="text-sm text-destructive" role="alert">
              {displayError}
            </p>
          ) : null}

          <button
            className="button button-primary"
            disabled={!hydrated || submitting}
            type="submit"
          >
            {submitting ? "Activating Seller…" : "Complete Seller Activation"}
          </button>
          <button className="text-button" disabled={submitting} onClick={onClose} type="button">
            Keep buyer-only membership
          </button>
        </form>
      </section>
    </div>
  );
}

function VerifiedMemberExperience({
  activeStrikeCount,
  needsOnboarding = false,
  showInbox = false,
  differentPartnerCount,
  hasTierBlocker,
  identityVerified,
  initialListings,
  initialMode,
  initialOrders,
  initialSeller,
  initialSellerActivationOpen = false,
  initialVerificationRequest = null,
  isAdmin,
  memberTier,
  onExit,
  profilePictureAdded,
  publicIdentity,
  qualifyingPartnerCount,
  successfulHandoverCount,
}: VerifiedMemberExperienceProps) {
  const [currentMemberTier, setCurrentMemberTier] = useState<MemberTier>(memberTier);
  const [currentIdentityVerified, setCurrentIdentityVerified] = useState(identityVerified);
  const [currentHandoverCount, setCurrentHandoverCount] = useState(successfulHandoverCount);
  const [currentPartnerCount, setCurrentPartnerCount] = useState(differentPartnerCount);
  const [currentQualifyingPartners, setCurrentQualifyingPartners] = useState(qualifyingPartnerCount);
  const [currentStrikes, setCurrentStrikes] = useState(activeStrikeCount);
  const [currentBlocker, setCurrentBlocker] = useState(hasTierBlocker);
  const [verificationRequest, setVerificationRequest] =
    useState<MemberVerificationRequestSummary | null>(initialVerificationRequest);
  const [verifyName, setVerifyName] = useState(
    initialVerificationRequest?.nameConfirmation ?? publicIdentity,
  );
  const [verifyContact, setVerifyContact] = useState(
    initialVerificationRequest?.contactReference ?? "",
  );
  const [verifyNote, setVerifyNote] = useState(initialVerificationRequest?.note ?? "");
  const [verifySubmitting, setVerifySubmitting] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const { activePurchases: currentPurchaseLimit, activeListings: currentListingLimit } =
    MEMBER_TIER_LIMITS[currentMemberTier];
  const [sellerState, setSellerState] = useState<SellerProfileState>(initialSeller);
  const [sellerListings, setSellerListings] = useState<SellerListingItem[]>(initialListings);
  const [orders, setOrders] = useState<MarketplaceOrderItem[]>(initialOrders);
  const [activeView, setActiveView] = useState<"buyer" | "seller" | "orders" | "member">(() => {
    if (initialMode === "buy") return "buyer";
    if (initialMode === "orders") return "orders";
    if (initialMode === "sell" && initialSeller.sellerActivated) return "seller";
    return "member";
  });
  const browsingLocation = useBrowsingLocation(!showInbox && activeView === "buyer");
  const [activationOpen, setActivationOpen] = useState(
    initialSellerActivationOpen && !initialSeller.sellerActivated,
  );
  const [activatingSeller, setActivatingSeller] = useState(false);
  const [activationError, setActivationError] = useState<string | null>(null);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const sellerActivated = sellerState.sellerActivated;

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (showInbox) {
      document.title = "Messages · Jualokal";
      return;
    }

    const identitySuffix = publicIdentity ? ` (${publicIdentity})` : "";
    let nextTitle = `Member${identitySuffix} · Jualokal`;
    let nextPath = "/dashboard";

    if (sellerActivated && activeView === "seller") {
      nextTitle = `Seller${identitySuffix} · Jualokal`;
      nextPath = "/dashboard?mode=seller";
    } else if (activeView === "buyer") {
      nextTitle = `Buyer${identitySuffix} · Jualokal`;
      nextPath = "/dashboard?mode=buyer";
    } else if (activeView === "orders") {
      nextTitle = `Orders${identitySuffix} · Jualokal`;
      nextPath = "/dashboard?mode=orders";
    } else if (activationOpen) {
      nextTitle = `Seller Activation${identitySuffix} · Jualokal`;
      document.title = nextTitle;
      return;
    }

    document.title = nextTitle;
    const current = `${window.location.pathname}${window.location.search}`;
    if (current !== nextPath && window.location.pathname === "/dashboard") {
      window.history.replaceState(window.history.state, "", nextPath);
    }
  }, [showInbox, activeView, sellerActivated, activationOpen, publicIdentity]);
  const activeOrderCount = orders.filter((order) => isActiveOrderStatus(order.status)).length;
  const activeSellerOrderCount = orders.filter(
    (order) => order.role === "seller" && isActiveOrderStatus(order.status),
  ).length;
  const tierLabel = formatMemberTierLabel(currentMemberTier);
  const initials = publicIdentity
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  async function handleSignOut() {
    setSignOutError(null);
    setSigningOut(true);
    const completed = await onExit();
    if (!completed) {
      setSignOutError("Sign out failed. Your session remains active; try again.");
      setSigningOut(false);
    }
  }

  async function handleSubmitVerification(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setVerifyError(null);
    setVerifySubmitting(true);
    try {
      const result = await submitVerificationRequest({
        data: {
          nameConfirmation: verifyName,
          contactReference: verifyContact,
          note: verifyNote.trim() || null,
        },
      });
      if (!result.ok) {
        setVerifyError(result.message);
        return;
      }
      setVerificationRequest(result.request);
    } catch (error) {
      setVerifyError(
        error instanceof Error
          ? error.message
          : "Could not submit verification request. Try again.",
      );
    } finally {
      setVerifySubmitting(false);
    }
  }

  async function handleCompleteSellerActivation(payload: SellerActivationPayload) {
    setActivationError(null);
    setActivatingSeller(true);
    try {
      const result = await completeSellerActivation({ data: payload });
      if (!result.ok) {
        setActivationError(result.message);
        return;
      }
      const existingListings = await getSellerListings().catch(() => []);
      setSellerState(result.seller);
      setSellerListings(existingListings);
      setActivationOpen(false);
      setActiveView("seller");
    } catch (error) {
      setActivationError(
        error instanceof Error
          ? error.message
          : "Seller Activation could not be completed. Try again.",
      );
    } finally {
      setActivatingSeller(false);
    }
  }

  async function openOrdersView() {
    setActiveView("orders");
    const freshOrders = await getMyOrders().catch(() => null);
    if (freshOrders) setOrders(freshOrders);
  }

  async function openSellerView() {
    setActiveView("seller");
    const [freshMember, freshListings, freshOrders] = await Promise.all([
      getCurrentMember().catch(() => null),
      getSellerListings().catch(() => null),
      getMyOrders().catch(() => null),
    ]);
    if (freshMember) {
      setSellerState(freshMember.seller);
      setCurrentMemberTier(freshMember.memberTier);
      setCurrentIdentityVerified(freshMember.identityVerified);
      setCurrentHandoverCount(freshMember.successfulHandoverCount);
      setCurrentPartnerCount(freshMember.transactionPartnerCount);
      setCurrentQualifyingPartners(freshMember.qualifyingPartnerCount);
      setCurrentStrikes(freshMember.activeStrikeCount);
      setCurrentBlocker(freshMember.hasTierBlocker);
    }
    if (freshListings) setSellerListings(freshListings);
    if (freshOrders) setOrders(freshOrders);
  }

  if (showInbox) return <MessagesInbox backMode={activeView === "seller" ? "sell" : "buy"} />;

  if (sellerActivated && activeView === "seller") {
    return (
      <SellerWorkspace
        activeOrderCount={activeOrderCount}
        activeSellerOrderCount={activeSellerOrderCount}
        differentPartnerCount={currentPartnerCount}
        initialListings={sellerListings}
        memberTier={currentMemberTier}
        onOpenBuyerMode={() => setActiveView("buyer")}
        onOpenBuyerView={() => setActiveView("member")}
        onOpenOrders={() => void openOrdersView()}
        onSellerChange={setSellerState}
        onSignOut={handleSignOut}
        publicIdentity={publicIdentity}
        seller={sellerState}
        signingOut={signingOut}
        signOutError={signOutError}
      />
    );
  }

  if (activeView === "orders") {
    return (
      <OrdersWorkspace
        onOpenBuyerMode={() => setActiveView("buyer")}
        onOpenProfile={() => setActiveView("member")}
        onOpenSellerMode={sellerActivated ? () => void openSellerView() : undefined}
        onOrdersChange={setOrders}
        onSignOut={handleSignOut}
        orders={orders}
        publicIdentity={publicIdentity}
        seller={sellerState}
        signingOut={signingOut}
        signOutError={signOutError}
      />
    );
  }

  if (activeView === "buyer") {
    return (
      <>
        <BuyerWorkspace
          browsingLocation={browsingLocation}
          needsOnboarding={needsOnboarding}
          onOpenOrders={needsOnboarding ? () => window.location.assign("/dashboard") : () => void openOrdersView()}
          onOpenProfile={needsOnboarding ? () => window.location.assign("/dashboard") : () => setActiveView("member")}
          onOpenSellerMode={
            needsOnboarding ? () => window.location.assign("/dashboard?mode=sell") :
            sellerActivated ? () => void openSellerView() : () => setActivationOpen(true)
          }
          onOrdersChange={setOrders}
          onSignOut={handleSignOut}
          orders={orders}
          publicIdentity={publicIdentity}
          sellerActivated={sellerActivated}
          signingOut={signingOut}
          signOutError={signOutError}
        />
        {activationOpen ? (
          <SellerActivationPanel
            error={activationError}
            onActivated={handleCompleteSellerActivation}
            onClose={() => setActivationOpen(false)}
            submitting={activatingSeller}
          />
        ) : null}
      </>
    );
  }

  return (
    <div className="member-shell">
      <header className="member-header">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            J
          </span>
          <span>jualokal</span>
        </div>
        <div className="member-header-actions">
          <MessagesLink />
          {isAdmin ? (
            <a className="button button-compact button-outline" href="/admin">
              Admin Console
            </a>
          ) : null}
          {signOutError ? <p role="alert">{signOutError}</p> : null}
          <button
            className="button button-compact button-outline"
            disabled={signingOut}
            onClick={handleSignOut}
          >
            {signingOut ? "Signing out…" : "Sign out"}
          </button>
        </div>
      </header>

      <main aria-label="Member marketplace dashboard" className="member-main">
        <section className="member-hero">
          <div>
            <p className="eyebrow">
              {sellerActivated ? `${tierLabel} · Seller active` : `${tierLabel} · Active`}
            </p>
            <h1>{tierLabel}</h1>
            <p>
              {currentMemberTier === "basic"
                ? "Your Public Identity is saved. You can browse and participate immediately as a Basic Member under starter limits, and verify your identity anytime to unlock higher limits."
                : sellerActivated
                  ? "Your member account and Seller workspace are active. Manage your private Home Anchor, active listings, and nearby handovers here."
                  : "Your account is active. Browse nearby listings, purchase with escrow protection, or complete Seller Activation when you are ready to sell."}
            </p>
          </div>
          <div className="member-hero-actions">
            <button
              className="button member-hero-cta"
              onClick={() => setActiveView("buyer")}
              type="button"
            >
              Browse nearby listings (10 km)
            </button>
            {sellerActivated ? (
              <button
                className="button member-hero-cta"
                onClick={() => void openSellerView()}
                type="button"
              >
                Open Seller workspace
              </button>
            ) : null}
            <button
              className="button button-outline"
              onClick={() => void openOrdersView()}
              type="button"
            >
              Orders{activeOrderCount > 0 ? ` (${activeOrderCount})` : ""}
            </button>
          </div>
        </section>

        <section aria-label="Tier Progress" className="member-card">
          <div className="member-card-heading">
            <div>
              <p className="eyebrow">Private to your account</p>
              <h2>Tier Progress</h2>
            </div>
            <span className="status-pill status-success">{tierLabel}</span>
          </div>
          <div className="access-status-grid">
            <article>
              <small>Active purchases</small>
              <strong>
                {currentPurchaseLimit} active Purchase{" "}
                {currentPurchaseLimit === 1 ? "Commitment" : "Commitments"}
              </strong>
              <p>Every tier allows 1 active 5-minute Checkout Hold at a time.</p>
            </article>
            <article>
              <small>Active listings</small>
              <strong>{currentListingLimit} active listings</strong>
              <p>
                {sellerActivated
                  ? "Seller Activation is complete."
                  : "Available immediately after one-time Seller Activation."}
              </p>
            </article>
            <article>
              <small>Trusted Member progress</small>
              <strong>
                {currentQualifyingPartners} of {TRUSTED_MEMBER_PARTNER_TARGET} different partners
              </strong>
              <p>
                {currentMemberTier === "trusted"
                  ? "Public Handover Points and optional front-gate handovers before 18:00."
                  : currentMemberTier === "basic"
                    ? "Public Handover Points only. Clean handovers while Basic count toward Trusted once verified."
                    : `Public Handover Points only. Complete ${TRUSTED_MEMBER_PARTNER_TARGET} clean handovers with ${TRUSTED_MEMBER_PARTNER_TARGET} different partners for Trusted Member.`}
              </p>
            </article>
          </div>
          {currentStrikes > 0 || currentBlocker ? (
            <div className="privacy-note" role="status">
              <span aria-hidden="true">◇</span>
              <p>
                {currentStrikes > 0
                  ? `${currentStrikes} active Reliability ${currentStrikes === 1 ? "Strike" : "Strikes"} on your account. `
                  : ""}
                {currentBlocker
                  ? "An active dispute or trust blocker currently pauses Trusted Member eligibility."
                  : ""}
              </p>
            </div>
          ) : null}
        </section>

        <section aria-label="Public Identity" className="member-card public-identity-card">
          <div className="public-identity-profile">
            <div className="public-identity-avatar" aria-hidden="true">
              {initials}
            </div>
            <div>
              <p className="eyebrow">Visible to other members</p>
              <h2>{publicIdentity}</h2>
              <p className="profile-picture-status">
                Profile picture{" "}
                <strong>{profilePictureAdded ? "Optional · Added" : "Optional · Not added"}</strong>
              </p>
            </div>
          </div>
          <p>
            Public Identity uses only your first name and optional last initial. A member with a
            single name appears using that single name.
          </p>

          <section aria-label="Trust Summary" className="trust-summary">
            <article>
              <small>Identity Verification</small>
              <strong>{currentIdentityVerified ? "Verified" : "Not verified"}</strong>
            </article>
            <article>
              <small>Handovers</small>
              <strong>{currentHandoverCount} successful handovers</strong>
            </article>
            <article>
              <small>Transaction partners</small>
              <strong>{currentPartnerCount} different partners</strong>
            </article>
            <article>
              <small>Member Tier</small>
              <strong>{tierLabel}</strong>
            </article>
          </section>

          <div className="privacy-note">
            <span aria-hidden="true">◇</span>
            <p>
              Your email, full legal name, private Home Anchor, Tier Progress, and enforcement
              details remain hidden from other members.
            </p>
          </div>
        </section>

        <section aria-label="Identity Verification" className="member-card">
          <div className="member-card-heading">
            <div>
              <p className="eyebrow">Private to your account</p>
              <h2>Identity Verification</h2>
            </div>
            <span
              className={
                currentIdentityVerified ? "status-pill status-success" : "status-pill"
              }
            >
              {currentIdentityVerified
                ? "Verified"
                : verificationRequest?.status === "pending"
                  ? "Verification pending review"
                  : verificationRequest?.status === "rejected"
                    ? "Action needed"
                    : "Optional upgrade"}
            </span>
          </div>

          {currentIdentityVerified ? (
            <p>
              Your identity is verified. You hold {tierLabel} limits ({currentPurchaseLimit} active
              Purchase Commitments and {currentListingLimit} active listings after Seller
              Activation).
            </p>
          ) : verificationRequest?.status === "pending" ? (
            <div className="grid gap-3">
              <p>
                <strong>Verification pending review.</strong> An Admin will review your submission.
                You can continue browsing, buying, and selling as a Basic Member while you wait.
              </p>
              <div className="privacy-note">
                <span aria-hidden="true">◇</span>
                <p>
                  Submitted: <strong>{verificationRequest.nameConfirmation}</strong> ·{" "}
                  {verificationRequest.contactReference}
                  {verificationRequest.note ? ` · ${verificationRequest.note}` : ""}
                </p>
              </div>
            </div>
          ) : (
            <div className="grid gap-4">
              {verificationRequest?.status === "rejected" && verificationRequest.rejectionReason ? (
                <div
                  className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm"
                  role="status"
                >
                  <p className="font-semibold text-destructive">Verification not approved</p>
                  <p className="mt-1 text-foreground">
                    Private feedback: {verificationRequest.rejectionReason}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Only you can see this feedback. Edit your details below and resubmit.
                  </p>
                </div>
              ) : null}

              <p>
                Upgrade from Basic Member to Verified Member (
                {MEMBER_TIER_LIMITS.verified.activePurchases} active Purchase Commitments and{" "}
                {MEMBER_TIER_LIMITS.verified.activeListings} active listings) with a lightweight
                Admin check.
              </p>

              <div className="privacy-note">
                <span aria-hidden="true">◇</span>
                <p>
                  Lightweight MVP check only: never upload real government ID cards (KTP), selfies,
                  or biometric data here.
                </p>
              </div>

              <form className="grid gap-4" onSubmit={handleSubmitVerification}>
                <div className="grid gap-2">
                  <label className="text-sm font-medium" htmlFor="verify-name">
                    Name confirmation
                  </label>
                  <input
                    className="h-10 rounded-md border bg-background px-3 text-sm"
                    id="verify-name"
                    maxLength={100}
                    minLength={2}
                    onChange={(event) => setVerifyName(event.target.value)}
                    placeholder="Confirm your full name"
                    required
                    type="text"
                    value={verifyName}
                  />
                </div>
                <div className="grid gap-2">
                  <label className="text-sm font-medium" htmlFor="verify-contact">
                    Phone number or campus/student email
                  </label>
                  <input
                    className="h-10 rounded-md border bg-background px-3 text-sm"
                    id="verify-contact"
                    maxLength={120}
                    minLength={5}
                    onChange={(event) => setVerifyContact(event.target.value)}
                    placeholder="e.g. +62 812-xxxx-xxxx or you@campus.ac.id"
                    required
                    type="text"
                    value={verifyContact}
                  />
                </div>
                <div className="grid gap-2">
                  <label className="text-sm font-medium" htmlFor="verify-note">
                    Short note (optional)
                  </label>
                  <textarea
                    className="rounded-md border bg-background p-3 text-sm"
                    id="verify-note"
                    maxLength={300}
                    onChange={(event) => setVerifyNote(event.target.value)}
                    placeholder="e.g. Campus affiliation or local community note (no ID numbers)"
                    rows={2}
                    value={verifyNote}
                  />
                </div>
                {verifyError ? (
                  <p className="text-sm text-destructive" role="alert">
                    {verifyError}
                  </p>
                ) : null}
                <div>
                  <button
                    className="button button-primary"
                    disabled={verifySubmitting}
                    type="submit"
                  >
                    {verifySubmitting
                      ? "Submitting…"
                      : verificationRequest?.status === "rejected"
                        ? "Resubmit verification request"
                        : "Submit verification request"}
                  </button>
                </div>
              </form>
            </div>
          )}
        </section>

        {sellerActivated ? null : (
          <section aria-label="Seller Activation" className="member-card seller-activation-card">
            <div>
              <p className="eyebrow">Separate from membership</p>
              <h2>Seller Activation</h2>
              <p>
                Your {tierLabel} access is active for browsing and buying. Complete one-time Seller
                Activation to list up to {currentListingLimit} active items nearby.
              </p>
            </div>
            <div className="seller-activation-action">
              <span className="status-pill">Not activated</span>
              <button className="button button-primary" onClick={() => setActivationOpen(true)}>
                Activate selling
              </button>
            </div>
          </section>
        )}
      </main>

      {activationOpen ? (
        <SellerActivationPanel
          error={activationError}
          onActivated={handleCompleteSellerActivation}
          onClose={() => setActivationOpen(false)}
          submitting={activatingSeller}
        />
      ) : null}
    </div>
  );
}

export default VerifiedMemberExperience;
