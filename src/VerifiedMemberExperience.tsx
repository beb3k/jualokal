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
import {
  SellerActivationWizard,
  type SellerActivationPayload,
} from "@/components/seller-activation-wizard";
import { SellerWorkspace } from "@/components/seller-workspace";
import {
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
  const [activationOpen, setActivationOpen] = useState(
    initialSellerActivationOpen && !initialSeller.sellerActivated,
  );
  const browsingLocation = useBrowsingLocation(!activationOpen && !showInbox && activeView === "buyer");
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
    if (activationOpen) {
      document.title = `Seller Activation${identitySuffix} · Jualokal`;
      return;
    }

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
    if (showInbox) {
      setActivationError(null);
      setActivationOpen(false);
      return;
    }
    if (initialMode === "buy") setActiveView("buyer");
    else if (initialMode === "orders") setActiveView("orders");
    else if (initialMode === "sell") {
      if (sellerActivated) setActiveView("seller");
      else setActivationOpen(true);
    }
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

  function closeSellerActivation() {
    setActivationError(null);
    setActivationOpen(false);
  }

  async function openOverviewView() {
    closeSellerActivation();
    setActiveView("member");
    if (showInbox) {
      await navigate({ to: "/dashboard", search: {} });
    }
  }

  async function openBuyerView() {
    closeSellerActivation();
    setActiveView("buyer");
    if (showInbox) {
      await navigate({ to: "/dashboard", search: { mode: "buyer" } });
    }
  }

  async function openOrdersView() {
    closeSellerActivation();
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
    : activationOpen || (sellerActivated && activeView === "seller")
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
      ) : activationOpen ? (
        <SellerActivationWizard
          error={activationError}
          onActivated={handleCompleteSellerActivation}
          onClose={closeSellerActivation}
          submitting={activatingSeller}
        />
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
    </DashboardShell>
  );
}

export default VerifiedMemberExperience;
