import { useNavigate } from "@tanstack/react-router";
import { MessagesInbox } from "@/components/messages-inbox";
import { DashboardOverview } from "@/components/dashboard-overview";
import { DashboardShell, type DashboardShellSection } from "@/components/dashboard-shell";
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
import type { MemberTier } from "@/trust";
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
  const navigate = useNavigate();
  const [verifySubmitting, setVerifySubmitting] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [sellerState, setSellerState] = useState<SellerProfileState>(initialSeller);
  const [sellerListings, setSellerListings] = useState<SellerListingItem[]>(
    Array.isArray(initialListings) ? initialListings : [],
  );
  const [orders, setOrders] = useState<MarketplaceOrderItem[]>(
    Array.isArray(initialOrders) ? initialOrders : [],
  );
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

  useEffect(() => {
    if (showInbox) return;
    if (initialMode === "buy") setActiveView("buyer");
    else if (initialMode === "orders") setActiveView("orders");
    else if (initialMode === "sell" && sellerActivated) setActiveView("seller");
  }, [initialMode, sellerActivated, showInbox]);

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

  async function openOverviewView() {
    setActiveView("member");
    if (showInbox) {
      await navigate({ to: "/dashboard", search: {} });
    }
  }

  async function openBuyerView() {
    setActiveView("buyer");
    if (showInbox) {
      await navigate({ to: "/dashboard", search: { mode: "buyer" } });
    }
  }

  async function openOrdersView() {
    setActiveView("orders");
    if (showInbox) {
      await navigate({ to: "/dashboard", search: { mode: "orders" } });
    }
    const freshOrders = await getMyOrders().catch(() => null);
    if (freshOrders) setOrders(freshOrders);
  }

  async function openSellerView() {
    setActiveView("seller");
    if (showInbox) {
      await navigate({ to: "/dashboard", search: { mode: "seller" } });
    }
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

  function handleOpenSellerEntry() {
    if (needsOnboarding) {
      window.location.assign("/dashboard?mode=sell");
      return;
    }
    if (sellerActivated) {
      void openSellerView();
      return;
    }
    if (showInbox) {
      void navigate({ to: "/dashboard", search: { mode: "sell" } });
    }
    setActivationOpen(true);
  }

  const activeSection: DashboardShellSection = showInbox
    ? "messages"
    : sellerActivated && activeView === "seller"
      ? "seller"
      : activeView === "orders"
        ? "orders"
        : activeView === "buyer"
          ? "buyer"
          : "overview";

  return (
    <DashboardShell
      activeOrderCount={activeOrderCount}
      activeSection={activeSection}
      isAdmin={isAdmin}
      onOpenBuyer={() => void openBuyerView()}
      onOpenOrders={
        needsOnboarding
          ? () => window.location.assign("/dashboard")
          : () => void openOrdersView()
      }
      onOpenOverview={
        needsOnboarding
          ? () => window.location.assign("/dashboard")
          : () => void openOverviewView()
      }
      onOpenSeller={handleOpenSellerEntry}
      onSignOut={() => void handleSignOut()}
      publicIdentity={publicIdentity}
      sellerActivated={sellerActivated}
      signingOut={signingOut}
      signOutError={signOutError}
    >
      {showInbox ? (
        <div className="jl-dash-workspace-host">
          <MessagesInbox backMode={activeView === "seller" ? "sell" : "buy"} embeddedInShell />
        </div>
      ) : sellerActivated && activeView === "seller" ? (
        <div className="jl-dash-workspace-host">
          <SellerWorkspace
            activeOrderCount={activeOrderCount}
            activeSellerOrderCount={activeSellerOrderCount}
            differentPartnerCount={currentPartnerCount}
            embeddedInShell
            initialListings={sellerListings}
            memberTier={currentMemberTier}
            onOpenBuyerMode={() => void openBuyerView()}
            onOpenBuyerView={() => void openOverviewView()}
            onOpenOrders={() => void openOrdersView()}
            onSellerChange={setSellerState}
            onSignOut={handleSignOut}
            publicIdentity={publicIdentity}
            seller={sellerState}
            signingOut={signingOut}
            signOutError={signOutError}
          />
        </div>
      ) : activeView === "orders" ? (
        <div className="jl-dash-workspace-host">
          <OrdersWorkspace
            embeddedInShell
            onOpenBuyerMode={() => void openBuyerView()}
            onOpenProfile={() => void openOverviewView()}
            onOpenSellerMode={sellerActivated ? () => void openSellerView() : undefined}
            onOrdersChange={setOrders}
            onSignOut={handleSignOut}
            orders={orders}
            publicIdentity={publicIdentity}
            seller={sellerState}
            signingOut={signingOut}
            signOutError={signOutError}
          />
        </div>
      ) : activeView === "buyer" ? (
        <div className="jl-dash-workspace-host">
          <BuyerWorkspace
            browsingLocation={browsingLocation}
            embeddedInShell
            needsOnboarding={needsOnboarding}
            onOpenOrders={
              needsOnboarding
                ? () => window.location.assign("/dashboard")
                : () => void openOrdersView()
            }
            onOpenProfile={
              needsOnboarding
                ? () => window.location.assign("/dashboard")
                : () => void openOverviewView()
            }
            onOpenSellerMode={handleOpenSellerEntry}
            onOrdersChange={setOrders}
            onSignOut={handleSignOut}
            orders={orders}
            publicIdentity={publicIdentity}
            sellerActivated={sellerActivated}
            signingOut={signingOut}
            signOutError={signOutError}
          />
        </div>
      ) : (
        <DashboardOverview
          activeOrderCount={activeOrderCount}
          activeSellerOrderCount={activeSellerOrderCount}
          currentBlocker={currentBlocker}
          currentHandoverCount={currentHandoverCount}
          currentIdentityVerified={currentIdentityVerified}
          currentMemberTier={currentMemberTier}
          currentPartnerCount={currentPartnerCount}
          currentQualifyingPartners={currentQualifyingPartners}
          currentStrikes={currentStrikes}
          isAdmin={isAdmin}
          onOpenBuyer={() => void openBuyerView()}
          onOpenOrders={() => void openOrdersView()}
          onOpenSeller={() => void openSellerView()}
          onOpenSellerActivation={() => setActivationOpen(true)}
          onSubmitVerification={handleSubmitVerification}
          onVerifyContactChange={setVerifyContact}
          onVerifyNameChange={setVerifyName}
          onVerifyNoteChange={setVerifyNote}
          orders={orders}
          profilePictureAdded={profilePictureAdded}
          publicIdentity={publicIdentity}
          sellerActivated={sellerActivated}
          sellerListings={sellerListings}
          verificationRequest={verificationRequest}
          verifyContact={verifyContact}
          verifyError={verifyError}
          verifyName={verifyName}
          verifyNote={verifyNote}
          verifySubmitting={verifySubmitting}
        />
      )}

      {activationOpen ? (
        <SellerActivationPanel
          error={activationError}
          onActivated={handleCompleteSellerActivation}
          onClose={() => setActivationOpen(false)}
          submitting={activatingSeller}
        />
      ) : null}
    </DashboardShell>
  );
}

export default VerifiedMemberExperience;
