import { useState } from "react";
import type { FormEvent } from "react";

import { isActiveOrderStatus, type MarketplaceOrderItem } from "@/buyer-domain";
import { BuyerWorkspace } from "@/components/buyer-workspace";
import { OrdersWorkspace } from "@/components/orders-workspace";
import { SellerWorkspace } from "@/components/seller-workspace";
import type { SellerListingItem, SellerProfileState } from "@/seller-domain";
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
  differentPartnerCount: number;
  hasTierBlocker: boolean;
  identityVerified: boolean;
  initialListings: SellerListingItem[];
  initialMode?: "buy" | "sell";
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

function SellerActivationPanel({
  error,
  onActivated,
  onClose,
  submitting,
}: {
  error: string | null;
  onActivated: () => void;
  onClose: () => void;
  submitting: boolean;
}) {
  const [homeAnchorConfirmed, setHomeAnchorConfirmed] = useState(false);
  const [payoutConfirmed, setPayoutConfirmed] = useState(false);
  const [rulesAccepted, setRulesAccepted] = useState(false);
  const readyToActivate = homeAnchorConfirmed && payoutConfirmed && rulesAccepted;

  return (
    <div className="dialog-backdrop">
      <section
        aria-labelledby="seller-activation-title"
        aria-modal="true"
        className="registration-panel seller-activation-panel"
        role="dialog"
      >
        <button aria-label="Close Seller Activation" className="icon-button" onClick={onClose}>
          ×
        </button>
        <p className="eyebrow">Seller Activation</p>
        <h2 id="seller-activation-title">Seller Activation</h2>
        <p className="panel-lead">
          This one-time step is separate from Identity Verification and activates selling
          immediately after every requirement is confirmed.
        </p>
        <div className="registration-note">
          <span aria-hidden="true">◇</span>
          <p>
            Your exact Home Anchor is never shown to visitors, buyers, or other Sellers.
          </p>
        </div>

        <fieldset className="activation-requirements">
          <legend>Confirm all three requirements</legend>
          <label>
            <input
              checked={homeAnchorConfirmed}
              onChange={(event) => setHomeAnchorConfirmed(event.target.checked)}
              type="checkbox"
            />
            <span>
              <strong>Use a protected Home Anchor</strong>
              <small>Your exact pin stays private; buyers only see an approximate public area.</small>
            </span>
          </label>
          <label>
            <input
              checked={payoutConfirmed}
              onChange={(event) => setPayoutConfirmed(event.target.checked)}
              type="checkbox"
            />
            <span>
              <strong>Confirm payout readiness</strong>
              <small>Your payout destination stays private and is never shown to buyers.</small>
            </span>
          </label>
          <label>
            <input
              checked={rulesAccepted}
              onChange={(event) => setRulesAccepted(event.target.checked)}
              type="checkbox"
            />
            <span>
              <strong>Accept Jualokal's selling and handover rules</strong>
              <small>Listings and handovers must follow Jualokal's protected local rules.</small>
            </span>
          </label>
        </fieldset>

        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}

        <button
          className="button button-primary"
          disabled={!readyToActivate || submitting}
          onClick={onActivated}
        >
          {submitting ? "Activating Seller…" : "Complete Seller Activation"}
        </button>
        <button className="text-button" disabled={submitting} onClick={onClose}>
          Keep buyer-only membership
        </button>
      </section>
    </div>
  );
}

function VerifiedMemberExperience({
  activeStrikeCount,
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
    if (initialMode === "sell" && initialSeller.sellerActivated) return "seller";
    return "member";
  });
  const [activationOpen, setActivationOpen] = useState(
    initialSellerActivationOpen && !initialSeller.sellerActivated,
  );
  const [activatingSeller, setActivatingSeller] = useState(false);
  const [activationError, setActivationError] = useState<string | null>(null);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const sellerActivated = sellerState.sellerActivated;
  const activeOrderCount = orders.filter((order) => isActiveOrderStatus(order.status)).length;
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

  async function handleCompleteSellerActivation() {
    setActivationError(null);
    setActivatingSeller(true);
    try {
      const result = await completeSellerActivation();
      if (!result.ok) {
        setActivationError(result.message);
        return;
      }
      const existingListings = await getSellerListings().catch(() => []);
      setSellerState(result.seller);
      setSellerListings(existingListings);
      setActivationOpen(false);
      setActiveView("seller");
    } catch {
      setActivationError("Seller Activation could not be completed. Try again.");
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

  if (sellerActivated && activeView === "seller") {
    return (
      <SellerWorkspace
        activeOrderCount={activeOrderCount}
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
          initialSearchCenter={sellerState.homeAnchor ?? sellerState.publicLocation}
          onOpenOrders={() => void openOrdersView()}
          onOpenProfile={() => setActiveView("member")}
          onOpenSellerMode={
            sellerActivated ? () => void openSellerView() : undefined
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
