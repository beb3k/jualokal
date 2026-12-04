import { MessagesLink } from "@/components/messages-link";
import { MessagesInbox } from "@/components/messages-inbox";
import { useState } from "react";
import { useBrowsingLocation } from "@/use-browsing-location";

import { isActiveOrderStatus, type MarketplaceOrderItem } from "@/buyer-domain";
import { BuyerWorkspace } from "@/components/buyer-workspace";
import { OrdersWorkspace } from "@/components/orders-workspace";
import { SellerWorkspace } from "@/components/seller-workspace";
import type { SellerListingItem, SellerProfileState } from "@/seller-domain";
import { getCurrentMember } from "@/utils/auth";
import { getMyOrders } from "@/utils/buyer";
import { completeSellerActivation, getSellerListings } from "@/utils/seller";

type VerifiedMemberExperienceProps = {
  buyerTier: "Verified Buyer" | "Reliable Buyer" | "Trusted Buyer";
  needsOnboarding: boolean;
  showInbox: boolean;
  differentPartnerCount: number;
  initialListings: SellerListingItem[];
  initialMode?: "buy" | "sell";
  initialOrders: MarketplaceOrderItem[];
  initialSeller: SellerProfileState;
  initialSellerActivationOpen?: boolean;
  onExit: () => Promise<boolean>;
  profilePictureAdded: boolean;
  publicIdentity: string;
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
            The exact Home Anchor is never shown to visitors, buyers, or other Sellers. No real
            payout details or money are collected.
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
              <small>No account number, payment details, funds, or money are requested yet.</small>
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
  buyerTier,
  needsOnboarding,
  showInbox,
  differentPartnerCount,
  initialListings,
  initialMode,
  initialOrders,
  initialSeller,
  initialSellerActivationOpen = false,
  onExit,
  profilePictureAdded,
  publicIdentity,
  successfulHandoverCount,
}: VerifiedMemberExperienceProps) {
  const [sellerState, setSellerState] = useState<SellerProfileState>(initialSeller);
  const [sellerListings, setSellerListings] = useState<SellerListingItem[]>(initialListings);
  const [orders, setOrders] = useState<MarketplaceOrderItem[]>(initialOrders);
  const [activeView, setActiveView] = useState<"buyer" | "seller" | "orders" | "member">(() => {
    if (initialMode === "buy") return "buyer";
    if (initialSeller.sellerActivated) return "seller";
    return "buyer";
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
  const activeOrderCount = orders.filter((order) => isActiveOrderStatus(order.status)).length;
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
      setActivationError("Could not activate selling. Try again.");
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
    if (freshMember) setSellerState(freshMember.seller);
    if (freshListings) setSellerListings(freshListings);
    if (freshOrders) setOrders(freshOrders);
  }

  if (showInbox) return <MessagesInbox backMode={activeView === "seller" ? "sell" : "buy"} />;

  if (sellerActivated && activeView === "seller") {
    return (
      <SellerWorkspace
        activeOrderCount={activeOrderCount}
        initialListings={sellerListings}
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
        onSellerTierProgressUpdate={(nextTier, satisfiedCount) =>
          setSellerState((current) => ({
            ...current,
            sellerTier: nextTier,
            satisfiedTransactionsCount: satisfiedCount,
          }))
        }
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

      <main aria-label="Verified Member marketplace" className="member-main">
        <section className="member-hero">
          <div>
            <p className="eyebrow">
              {sellerActivated ? "Verified Seller & Member" : "Admission complete · Simulation"}
            </p>
            <h1>{sellerActivated ? "Seller Account Active" : "Verified Member"}</h1>
            <p>
              {sellerActivated
                ? "Your Seller workspace is active. Manage your private Home Anchor and active listings from Seller Map Workspace."
                : "Simulated Identity Verification is complete. You can browse and buy as an accountable member without becoming a Seller."}
            </p>
          </div>
          <div className="member-hero-actions">
            <button
              className="button member-hero-cta"
              onClick={() => setActiveView("buyer")}
              type="button"
            >
              Buka Peta Buyer (10 km)
            </button>
            {sellerActivated ? (
              <button
                className="button member-hero-cta"
                onClick={() => void openSellerView()}
                type="button"
              >
                My Listings
              </button>
            ) : null}
          </div>
        </section>

        <section aria-label="Marketplace next steps" className="member-next-steps">
          <div className="member-next-steps-heading">
            <p className="eyebrow">Your marketplace path</p>
            <h2>Ready for the next local exchange.</h2>
            <p>
              Membership unlocks buying now. Seller Activation remains a separate choice when
              you are ready to list an item.
            </p>
          </div>
          <div className="member-next-steps-grid">
            <article>
              <span>01</span>
              <h3>Discover nearby</h3>
              <p>Browse private local inventory using a current Browsing Location.</p>
            </article>
            <article>
              <span>02</span>
              <h3>Purchase with confidence</h3>
              <p>Review the full listing before a protected Checkout Hold and handover.</p>
            </article>
            <article>
              <span>03</span>
              <h3>Sell when ready</h3>
              <p>Complete Seller Activation separately without publishing a Home Anchor.</p>
            </article>
          </div>
        </section>

        <section aria-label="Marketplace access" className="member-card">
          <div className="member-card-heading">
            <div>
              <p className="eyebrow">Normal marketplace access</p>
              <h2>Membership permissions</h2>
            </div>
            <span className="status-pill status-success">Unlocked</span>
          </div>
          <div className="access-status-grid">
            <article>
              <small>Marketplace</small>
              <strong>Browse enabled</strong>
              <p>Listings can appear here when normal inventory is available.</p>
            </article>
            <article>
              <small>Buyer access</small>
              <strong>Buy enabled</strong>
              <p>Buyer eligibility is active; no checkout is included in this preview.</p>
            </article>
            <article>
              <small>Seller access</small>
              <strong>{sellerActivated ? "Selling enabled" : "Selling locked"}</strong>
              <p>
                {sellerActivated
                  ? "Seller Activation is complete."
                  : "Seller Activation is a separate one-time step."}
              </p>
            </article>
          </div>
        </section>

        <section aria-label="Public Identity" className="member-card public-identity-card">
          <div className="public-identity-profile">
            <div className="public-identity-avatar" aria-hidden="true">
              {initials}
            </div>
            <div>
              <p className="eyebrow">Visible to other Verified Members</p>
              <h2>{publicIdentity}</h2>
              <p className="profile-picture-status">
                Profile picture <strong>{profilePictureAdded ? "Optional · Added" : "Optional · Not added"}</strong>
              </p>
            </div>
          </div>
          <p>
            Public Identity uses only a verified first name and last initial. A member with a
            single name appears using that single name.
          </p>

          <section aria-label="Trust Summary" className="trust-summary">
            <article>
              <small>Identity Verification</small>
              <strong>Simulated as verified</strong>
            </article>
            <article>
              <small>Handovers</small>
              <strong>{successfulHandoverCount} successful handovers</strong>
            </article>
            <article>
              <small>Transaction partners</small>
              <strong>{differentPartnerCount} different partners</strong>
            </article>
            <article>
              <small>Buyer Tier</small>
              <strong>{buyerTier}</strong>
            </article>
          </section>

          <div className="privacy-note">
            <span aria-hidden="true">◇</span>
            <p>
              Full legal identity, verification evidence, private contacts, detailed Trust
              Records, and private locations remain hidden.
            </p>
          </div>
        </section>

        {sellerActivated ? null : (
          <section aria-label="Seller Activation" className="member-card seller-activation-card">
            <div>
              <p className="eyebrow">Separate from membership</p>
              <h2>Seller Activation</h2>
              <p>
                Your Verified Member access is active. Selling remains unavailable until this
                separate simulated step is complete.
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
