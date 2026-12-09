import { Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Handshake,
  Layers,
  Lock,
  Shield,
  ShieldCheck,
  Sparkles,
  Store,
  UserCheck,
} from "@/components/ui/animated-icons";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";

import { isActiveOrderStatus, type MarketplaceOrderItem } from "@/buyer-domain";
import type { InboxThread } from "@/chat";
import type { SellerListingItem } from "@/seller-domain";
import {
  MEMBER_TIER_LIMITS,
  TRUSTED_MEMBER_PARTNER_TARGET,
  formatMemberTierLabel,
  type MemberTier,
} from "@/trust";
import { getInbox } from "@/utils/chat";
import type { MemberVerificationRequestSummary } from "@/utils/verification";
import { useInboxValue } from "./use-inbox-value";

type HandoverFilter = "all" | "buy" | "sell";

type DashboardOverviewProps = {
  activeOrderCount: number;
  activeSellerOrderCount: number;
  currentBlocker: boolean;
  currentHandoverCount: number;
  currentIdentityVerified: boolean;
  currentMemberTier: MemberTier;
  currentPartnerCount: number;
  currentQualifyingPartners: number;
  currentStrikes: number;
  isAdmin: boolean;
  onOpenBuyer: () => void;
  onOpenOrders: () => void;
  onOpenSeller: () => void;
  onOpenSellerActivation: () => void;
  onSubmitVerification: (event: FormEvent<HTMLFormElement>) => Promise<void>;
  orders: MarketplaceOrderItem[];
  profilePictureAdded: boolean;
  publicIdentity: string;
  sellerActivated: boolean;
  sellerListings: SellerListingItem[];
  verificationRequest: MemberVerificationRequestSummary | null;
  verifyContact: string;
  verifyError: string | null;
  verifyName: string;
  verifyNote: string;
  verifySubmitting: boolean;
  onVerifyContactChange: (value: string) => void;
  onVerifyNameChange: (value: string) => void;
  onVerifyNoteChange: (value: string) => void;
};

const CAPACITY_BAR_COUNT = 24;

function getInitials(publicIdentity: string): string {
  const parts = publicIdentity
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return parts || "JM";
}

function IdentityVerificationModal({
  currentIdentityVerified,
  currentListingLimit,
  currentPurchaseLimit,
  onClose,
  onSubmit,
  onVerifyContactChange,
  onVerifyNameChange,
  onVerifyNoteChange,
  tierLabel,
  verificationRequest,
  verifyContact,
  verifyError,
  verifyName,
  verifyNote,
  verifySubmitting,
}: {
  currentIdentityVerified: boolean;
  currentListingLimit: number;
  currentPurchaseLimit: number;
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => Promise<void>;
  onVerifyContactChange: (value: string) => void;
  onVerifyNameChange: (value: string) => void;
  onVerifyNoteChange: (value: string) => void;
  tierLabel: string;
  verificationRequest: MemberVerificationRequestSummary | null;
  verifyContact: string;
  verifyError: string | null;
  verifyName: string;
  verifyNote: string;
  verifySubmitting: boolean;
}) {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onClose();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div
      className="dialog-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <section
        aria-labelledby="identity-verification-modal-title"
        aria-modal="true"
        className="registration-panel"
        role="dialog"
      >
        <button
          aria-label="Close Identity Verification"
          className="icon-button"
          onClick={onClose}
          type="button"
        >
          ×
        </button>
        <p className="eyebrow">Private to your account</p>
        <h2 id="identity-verification-modal-title">Identity Verification</h2>

        {currentIdentityVerified ? (
          <div className="grid gap-4">
            <p className="panel-lead">
              Your identity is verified. You hold {tierLabel} limits ({currentPurchaseLimit} active
              Purchase Commitments and {currentListingLimit} active listings after Seller
              Activation).
            </p>
            <button className="button button-primary" onClick={onClose} type="button">
              Done
            </button>
          </div>
        ) : verificationRequest?.status === "pending" ? (
          <div className="grid gap-4">
            <p className="panel-lead">
              <strong>Verification pending review.</strong> An Admin will review your submission.
              You can continue browsing, buying, and selling as a Basic Member while you wait.
            </p>
            <div className="registration-note">
              <span aria-hidden="true">◇</span>
              <p>
                Submitted: <strong>{verificationRequest.nameConfirmation}</strong> ·{" "}
                {verificationRequest.contactReference}
                {verificationRequest.note ? ` · ${verificationRequest.note}` : ""}
              </p>
            </div>
            <button className="button button-primary" onClick={onClose} type="button">
              Close
            </button>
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

            <p className="panel-lead">
              Upgrade from Basic Member to Verified Member (
              {MEMBER_TIER_LIMITS.verified.activePurchases} active Purchase Commitments and{" "}
              {MEMBER_TIER_LIMITS.verified.activeListings} active listings) with a lightweight Admin
              check.
            </p>

            <div className="registration-note">
              <span aria-hidden="true">◇</span>
              <p>
                Lightweight MVP check only: never upload real government ID cards (KTP), selfies, or
                biometric data here.
              </p>
            </div>

            <form
              className="grid gap-4"
              onSubmit={(event) => {
                void onSubmit(event);
              }}
            >
              <div className="grid gap-2">
                <label className="text-sm font-medium" htmlFor="verify-name">
                  Name confirmation
                </label>
                <input
                  className="h-10 rounded-md border bg-background px-3 text-sm"
                  id="verify-name"
                  maxLength={100}
                  minLength={2}
                  onChange={(event) => onVerifyNameChange(event.target.value)}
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
                  onChange={(event) => onVerifyContactChange(event.target.value)}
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
                  onChange={(event) => onVerifyNoteChange(event.target.value)}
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
            </form>
          </div>
        )}
      </section>
    </div>
  );
}

export function DashboardOverview({
  activeOrderCount,
  activeSellerOrderCount,
  currentBlocker,
  currentHandoverCount,
  currentIdentityVerified,
  currentMemberTier,
  currentPartnerCount,
  currentQualifyingPartners,
  currentStrikes,
  isAdmin,
  onOpenBuyer,
  onOpenOrders,
  onOpenSeller,
  onOpenSellerActivation,
  onSubmitVerification,
  onVerifyContactChange,
  onVerifyNameChange,
  onVerifyNoteChange,
  orders,
  profilePictureAdded,
  publicIdentity,
  sellerActivated,
  sellerListings,
  verificationRequest,
  verifyContact,
  verifyError,
  verifyName,
  verifyNote,
  verifySubmitting,
}: DashboardOverviewProps) {
  const [handoverFilter, setHandoverFilter] = useState<HandoverFilter>("all");
  const [identitySlide, setIdentitySlide] = useState<0 | 1 | 2>(0);
  const [slideDirection, setSlideDirection] = useState<"next" | "prev">("next");
  const [verifyModalOpen, setVerifyModalOpen] = useState(false);
  const {
    value: inboxThreads,
    error: inboxError,
    retry: retryInbox,
  } = useInboxValue(getInbox);

  const tierLabel = formatMemberTierLabel(currentMemberTier);
  const initials = getInitials(publicIdentity);
  const { activePurchases: currentPurchaseLimit, activeListings: currentListingLimit } =
    MEMBER_TIER_LIMITS[currentMemberTier];

  const activeBuyerOrderCount = orders.filter(
    (order) => order.role === "buyer" && isActiveOrderStatus(order.status),
  ).length;
  const completedBuyerCount = orders.filter(
    (order) => order.role === "buyer" && order.status === "completed",
  ).length;
  const completedSellerCount = orders.filter(
    (order) => order.role === "seller" && order.status === "completed",
  ).length;
  const activeSellerListingCount = sellerListings.filter(
    (item) => item.status === "active" || item.status === "reserved",
  ).length;

  const incomingThreads: InboxThread[] = (inboxThreads ?? []).filter(
    (thread) =>
      thread.lastMessageDirection === "incoming" ||
      (thread.lastMessageDirection == null && thread.unread),
  );
  const outgoingThreads: InboxThread[] = (inboxThreads ?? []).filter(
    (thread) => thread.lastMessageDirection === "outgoing",
  );

  const totalUsedCapacity = sellerActivated
    ? activeBuyerOrderCount + activeSellerListingCount
    : activeBuyerOrderCount;
  const totalCapacityLimit = sellerActivated
    ? currentPurchaseLimit + currentListingLimit
    : currentPurchaseLimit;
  const filledBars =
    totalCapacityLimit > 0
      ? Math.min(
          CAPACITY_BAR_COUNT,
          Math.max(
            totalUsedCapacity > 0 ? 1 : 0,
            Math.round((totalUsedCapacity / totalCapacityLimit) * CAPACITY_BAR_COUNT),
          ),
        )
      : 0;
  const capacityFull = totalUsedCapacity >= totalCapacityLimit && totalCapacityLimit > 0;

  const displayedHandoverMetric =
    handoverFilter === "buy"
      ? { value: completedBuyerCount, unit: "/Bought" }
      : handoverFilter === "sell"
        ? { value: completedSellerCount, unit: "/Sold" }
        : { value: currentHandoverCount, unit: "/Handovers" };

  const progressChipLabel =
    currentMemberTier === "trusted"
      ? "Trusted"
      : currentStrikes > 0 || currentBlocker
        ? "Action needed"
        : currentMemberTier === "basic" && currentQualifyingPartners >= TRUSTED_MEMBER_PARTNER_TARGET
          ? "Verify to unlock"
          : "On track";

  const topAction = !currentIdentityVerified
    ? verificationRequest?.status === "pending"
      ? {
          label: "Verification pending",
          onClick: () => setVerifyModalOpen(true),
          icon: ShieldCheck,
        }
      : verificationRequest?.status === "rejected"
        ? {
            label: "Resubmit verification",
            onClick: () => setVerifyModalOpen(true),
            icon: ShieldCheck,
          }
        : {
            label: "Verify identity",
            onClick: () => setVerifyModalOpen(true),
            icon: Sparkles,
          }
    : !sellerActivated
      ? {
          label: "Start selling",
          onClick: onOpenSellerActivation,
          icon: Store,
        }
      : {
          label: "Seller dashboard",
          onClick: onOpenSeller,
          icon: Store,
        };

  const TopActionIcon = topAction.icon;

  return (
    <>
      <main aria-label="Member marketplace dashboard" className="jl-dash-main">
        {/* Top bar */}
        <header className="jl-dash-topbar">
          <div className="jl-dash-greeting">
            <p>Your neighborhood noticeboard</p>
            <h1>Hi, {publicIdentity}!</h1>
          </div>

          <div className="jl-dash-topbar-actions">
            {isAdmin ? (
              <a className="jl-dash-admin-pill" href="/admin">
                <Shield aria-hidden="true" className="size-4" />
                <span>Admin Console</span>
              </a>
            ) : null}

            <button
              className="jl-dash-action-pill"
              onClick={topAction.onClick}
              type="button"
            >
              <TopActionIcon aria-hidden="true" className="size-4" />
              <span>{topAction.label}</span>
            </button>
          </div>
        </header>

        {/* Conditional private enforcement alert banner */}
        {currentStrikes > 0 || currentBlocker ? (
          <div className="jl-dash-private-alert" role="status">
            <AlertTriangle aria-hidden="true" className="size-5 shrink-0" />
            <p>
              <strong>Private account notice: </strong>
              {currentStrikes > 0
                ? `${currentStrikes} active Reliability ${currentStrikes === 1 ? "Strike" : "Strikes"} on your account. `
                : ""}
              {currentBlocker
                ? "An active dispute or trust blocker currently pauses Trusted Member eligibility."
                : ""}
            </p>
          </div>
        ) : null}

        {/* Row A: Hero Photo Card + Featured Forest-Green Progress Card */}
        <div className="jl-bento-row-a">
          <section aria-label="Marketplace overview hero" className="jl-bento-card jl-bento-card--lg jl-card-hero">
            <div className="jl-hero-top">
              <span className="jl-hero-eyebrow">
                <ShieldCheck aria-hidden="true" className="size-3.5" />
                <span>
                  {sellerActivated
                    ? "Seller active · 10 km discovery"
                    : "Nearby discovery · 10 km radius"}
                </span>
              </span>
              <h2>{tierLabel}</h2>
              <p className="jl-hero-sub">
                {currentMemberTier === "basic"
                  ? "Browse and trade nearby immediately under starter limits. Verify your identity anytime to unlock higher purchase and listing capacity."
                  : sellerActivated
                    ? "Your account and Seller workspace are active. Manage listings, coordinate public handovers, and track escrow safely."
                    : "Your account is verified. Browse nearby listings with escrow protection or complete one-time Seller Activation to list items."}
              </p>
            </div>

            <div aria-hidden="true" className="jl-board-photo">
              <img alt="" src="/landing/principles/6-nearby-cafe.webp" />
            </div>

            <div className="jl-hero-footer">
              {sellerActivated ? (
                <div className="jl-hero-trust-note">
                  <span aria-hidden="true" className="jl-hero-trust-icon">
                    <Lock className="size-5" />
                  </span>
                  <div>
                    <strong>Home Anchor private</strong>
                    <span>In-person handovers · Escrow protected</span>
                  </div>
                </div>
              ) : null}

              <div className="jl-hero-cta-group">
                {sellerActivated ? (
                  <button
                    className="jl-hero-secondary-cta"
                    onClick={onOpenSeller}
                    type="button"
                  >
                    <Store aria-hidden="true" className="size-4" />
                    <span>Open Seller workspace</span>
                  </button>
                ) : (
                  <button
                    className="jl-hero-secondary-cta"
                    onClick={onOpenSellerActivation}
                    type="button"
                  >
                    <Store aria-hidden="true" className="size-4" />
                    <span>Activate selling</span>
                  </button>
                )}

                <button
                  className="jl-hero-primary-cta"
                  onClick={onOpenBuyer}
                  type="button"
                >
                  <span aria-hidden="true" className="jl-woodbu-sweep" />
                  <span className="jl-hero-cta-label">Browse nearby listings (10 km)</span>
                  <span aria-hidden="true" className="jl-hero-cta-arrow">
                    <ArrowRight className="size-5" />
                  </span>
                </button>
              </div>
            </div>
          </section>

          <section
            aria-label="Handover Progress"
            className="jl-bento-card jl-bento-card--lg jl-card-featured"
          >
            <div className="jl-featured-head">
              <div>
                <h3>Handover Progress</h3>
                <p>
                  Complete {TRUSTED_MEMBER_PARTNER_TARGET} clean handovers with different partners
                  to unlock Trusted limits.
                </p>
              </div>
              <span className="jl-ochre-chip">
                <Handshake aria-hidden="true" className="size-3.5" />
                <span>{progressChipLabel}</span>
              </span>
            </div>

            <div
              aria-label={`${Math.min(currentQualifyingPartners, TRUSTED_MEMBER_PARTNER_TARGET)} of ${TRUSTED_MEMBER_PARTNER_TARGET} qualifying partners completed`}
              className="jl-partner-slots"
              role="img"
            >
              {Array.from({ length: TRUSTED_MEMBER_PARTNER_TARGET }, (_, index) => {
                const filled = index < currentQualifyingPartners;
                return (
                  <div
                    className={`jl-partner-slot${filled ? " is-filled" : ""}`}
                    key={`partner-slot-${index + 1}`}
                  >
                    {filled ? (
                      <Check aria-hidden="true" className="size-5" />
                    ) : (
                      <Handshake aria-hidden="true" className="size-5" />
                    )}
                    <span>{index + 1}</span>
                  </div>
                );
              })}
            </div>

            <div className="jl-featured-bottom">
              <div
                aria-label="Filter handover count"
                className="jl-mode-toggles"
                data-active-index={
                  handoverFilter === "all" ? 0 : handoverFilter === "buy" ? 1 : 2
                }
                role="group"
              >
                <span aria-hidden="true" className="jl-mode-toggle-thumb" />
                {(
                  [
                    { id: "all", label: "All" },
                    { id: "buy", label: "Buy" },
                    { id: "sell", label: "Sell" },
                  ] as const
                ).map((option) => (
                  <button
                    aria-pressed={handoverFilter === option.id}
                    className="jl-dash-mode-toggle"
                    key={option.id}
                    onClick={() => setHandoverFilter(option.id)}
                    type="button"
                  >
                    {option.label}
                  </button>
                ))}
              </div>

              <div className="jl-giant-metric" key={handoverFilter}>
                <strong>{displayedHandoverMetric.value}</strong>
                <span>{displayedHandoverMetric.unit}</span>
              </div>
            </div>
          </section>
        </div>

        {/* Row B: Public Identity Paged Card + Tier Progress Capacity Card + Active Orders & Verification Card */}
        <div className="jl-bento-row-b">
          {/* B1: Public Identity & Privacy Guide (Paged 1/3) */}
          <section aria-label="Public Identity" className="jl-bento-card jl-card-b1">
            <div className="jl-b1-head">
              <div aria-hidden="true" className="jl-b1-avatar">
                {initials}
              </div>
              <div className="jl-b1-identity">
                <small>Visible to other members</small>
                <h3>{publicIdentity}</h3>
                <p className="jl-b1-photo-note">
                  Profile picture:{" "}
                  <strong>{profilePictureAdded ? "Optional · Added" : "Optional · Not added"}</strong>
                </p>
              </div>
            </div>

            <div
              className={`jl-slide-stage jl-slide-stage--${slideDirection}`}
              key={identitySlide}
            >
              {identitySlide === 0 ? (
                <>
                  <span className="jl-dark-tag">
                    <UserCheck aria-hidden="true" className="size-3.5" />
                    <span>Trust Summary</span>
                  </span>
                  <section aria-label="Trust Summary" className="jl-trust-grid">
                    <article className="jl-trust-cell">
                      <small>Identity</small>
                      <strong>{currentIdentityVerified ? "Verified" : "Not verified"}</strong>
                    </article>
                    <article className="jl-trust-cell">
                      <small>Handovers</small>
                      <strong>{currentHandoverCount} successful handovers</strong>
                    </article>
                    <article className="jl-trust-cell">
                      <small>Partners</small>
                      <strong>{currentPartnerCount} different partners</strong>
                    </article>
                    <article className="jl-trust-cell">
                      <small>Member Tier</small>
                      <strong>{tierLabel}</strong>
                    </article>
                  </section>
                </>
              ) : identitySlide === 1 ? (
                <section aria-label="Incoming messages" className="jl-msg-slide">
                  <div className="jl-msg-slide-head">
                    <span className="jl-dark-tag">
                      <ArrowDownLeft aria-hidden="true" className="size-3.5" />
                      <span>Incoming messages</span>
                      <span className="jl-tag-count">{incomingThreads.length}</span>
                    </span>
                    <Link
                      className="jl-msg-open-link"
                      search={{ mode: "messages" }}
                      to="/dashboard"
                    >
                      Open inbox
                    </Link>
                  </div>

                  {inboxError ? (
                    <div className="jl-msg-empty" role="alert">
                      <p>{inboxError}</p>
                      <button
                        className="jl-verify-strip-btn"
                        onClick={retryInbox}
                        type="button"
                      >
                        Try again
                      </button>
                    </div>
                  ) : inboxThreads === null ? (
                    <p className="jl-slide-copy" role="status">
                      Loading incoming messages…
                    </p>
                  ) : incomingThreads.length === 0 ? (
                    <p className="jl-slide-copy">
                      No incoming messages yet. Replies from nearby members will appear here.
                    </p>
                  ) : (
                    <ul className="jl-msg-list">
                      {incomingThreads.slice(0, 2).map((thread) => (
                        <li key={thread.id}>
                          <Link
                            className="jl-msg-row"
                            search={{ mode: "messages" }}
                            to="/dashboard"
                          >
                            <div className="jl-msg-row-top">
                              <strong>{thread.title}</strong>
                              {thread.unread ? (
                                <span aria-label="Unread" className="jl-msg-dot" />
                              ) : null}
                            </div>
                            <span className="jl-msg-meta">{thread.memberName}</span>
                            <span className="jl-msg-preview">
                              {thread.preview ?? "Conversation started"}
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              ) : (
                <section aria-label="Outgoing messages" className="jl-msg-slide">
                  <div className="jl-msg-slide-head">
                    <span className="jl-dark-tag">
                      <ArrowUpRight aria-hidden="true" className="size-3.5" />
                      <span>Outgoing messages</span>
                      <span className="jl-tag-count">{outgoingThreads.length}</span>
                    </span>
                    <Link
                      className="jl-msg-open-link"
                      search={{ mode: "messages" }}
                      to="/dashboard"
                    >
                      Open inbox
                    </Link>
                  </div>

                  {inboxError ? (
                    <div className="jl-msg-empty" role="alert">
                      <p>{inboxError}</p>
                      <button
                        className="jl-verify-strip-btn"
                        onClick={retryInbox}
                        type="button"
                      >
                        Try again
                      </button>
                    </div>
                  ) : inboxThreads === null ? (
                    <p className="jl-slide-copy" role="status">
                      Loading outgoing messages…
                    </p>
                  ) : outgoingThreads.length === 0 ? (
                    <p className="jl-slide-copy">
                      No outgoing messages yet. Questions or replies you send will appear here.
                    </p>
                  ) : (
                    <ul className="jl-msg-list">
                      {outgoingThreads.slice(0, 2).map((thread) => (
                        <li key={thread.id}>
                          <Link
                            className="jl-msg-row"
                            search={{ mode: "messages" }}
                            to="/dashboard"
                          >
                            <div className="jl-msg-row-top">
                              <strong>{thread.title}</strong>
                            </div>
                            <span className="jl-msg-meta">To {thread.memberName}</span>
                            <span className="jl-msg-preview">
                              {thread.preview ?? "Message sent"}
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )}
            </div>

            <div className="jl-b1-footer">
              <span className="jl-pager-count">
                <strong>{identitySlide + 1}</strong>/3
              </span>
              <div className="jl-pager-controls">
                <button
                  aria-label="Previous card slide"
                  className="jl-dash-pager-btn"
                  onClick={() => {
                    setSlideDirection("prev");
                    setIdentitySlide((current) => ((current + 2) % 3) as 0 | 1 | 2);
                  }}
                  type="button"
                >
                  <ChevronLeft aria-hidden="true" className="size-4" />
                </button>
                <button
                  aria-label="Next card slide"
                  className="jl-dash-pager-btn"
                  onClick={() => {
                    setSlideDirection("next");
                    setIdentitySlide((current) => ((current + 1) % 3) as 0 | 1 | 2);
                  }}
                  type="button"
                >
                  <ChevronRight aria-hidden="true" className="size-4" />
                </button>
              </div>
            </div>
          </section>

          {/* B2: Tier Progress & Segmented Capacity Meter */}
          <section aria-label="Tier Progress" className="jl-bento-card jl-card-b2">
            <div className="jl-card-head-row">
              <div className="jl-card-title-wrap">
                <span aria-hidden="true" className="jl-icon-chip">
                  <Layers className="size-5" />
                </span>
                <h3>Tier Progress</h3>
              </div>
              <span className="jl-card-right-stat">
                <strong>{totalUsedCapacity}</strong> / {totalCapacityLimit} slots
              </span>
            </div>

            <div className="jl-card-subrow">
              <span>Private to your account</span>
              <span>
                {currentQualifyingPartners} of {TRUSTED_MEMBER_PARTNER_TARGET} different partners
              </span>
            </div>

            <div className="jl-b2-metric">
              <strong>{totalUsedCapacity}</strong>
              <span>/ {totalCapacityLimit} active</span>
            </div>

            <div>
              <div className="jl-scale-labels">
                <span>0</span>
                <span>{totalCapacityLimit}</span>
              </div>
              <div aria-hidden="true" className="jl-capacity-bars">
                {Array.from({ length: CAPACITY_BAR_COUNT }, (_, index) => {
                  const isOn = index < filledBars;
                  return (
                    <span
                      className={`jl-capacity-bar${isOn ? (capacityFull ? " is-full" : " is-on") : ""}`}
                      key={`cap-bar-${index + 1}`}
                    />
                  );
                })}
              </div>
            </div>

            <div
              className={`jl-b2-macros${
                sellerActivated ? " jl-b2-macros--two" : " jl-b2-macros--single"
              }`}
            >
              <div>
                <strong>
                  {activeBuyerOrderCount} / {currentPurchaseLimit}
                </strong>
                <span>
                  {currentPurchaseLimit} active Purchase{" "}
                  {currentPurchaseLimit === 1 ? "Commitment" : "Commitments"}
                </span>
              </div>
              {sellerActivated ? (
                <div>
                  <strong>
                    {activeSellerListingCount} / {currentListingLimit}
                  </strong>
                  <span>{currentListingLimit} active listings</span>
                </div>
              ) : null}
            </div>
          </section>

          {/* B3: Active Orders & Identity Verification Status */}
          <section aria-label="Active Orders" className="jl-bento-card jl-card-b3">
            <div className="jl-card-head-row">
              <div className="jl-card-title-wrap">
                <span aria-hidden="true" className="jl-icon-chip">
                  <ArrowLeftRight className="size-5" />
                </span>
                <h3>Active Orders</h3>
              </div>
              <span className="jl-card-right-stat">
                <strong>{orders.length}</strong> total
              </span>
            </div>

            <div className="jl-card-subrow">
              <span>
                {activeOrderCount > 0
                  ? `${activeSellerOrderCount} selling · ${activeBuyerOrderCount} buying`
                  : "No active handovers right now"}
              </span>
              <span>Escrow protected</span>
            </div>

            <svg
              aria-hidden="true"
              className="jl-b3-wave"
              fill="none"
              viewBox="0 0 350 80"
            >
              <defs>
                <linearGradient id="jlWavePrimary" x1="0" x2="350" y1="0" y2="0" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#173c2b" stopOpacity="0.14" />
                  <stop offset="48%" stopColor="#173c2b" stopOpacity="0.45" />
                  <stop offset="100%" stopColor="#173c2b" stopOpacity="0.1" />
                </linearGradient>
                <linearGradient id="jlWaveSecondary" x1="0" x2="350" y1="0" y2="0" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#d98e3e" stopOpacity="0.16" />
                  <stop offset="55%" stopColor="#d98e3e" stopOpacity="0.55" />
                  <stop offset="100%" stopColor="#d98e3e" stopOpacity="0.12" />
                </linearGradient>
              </defs>
              <path
                d="M10 54 C 58 20, 108 64, 162 34 C 216 4, 266 56, 340 24"
                stroke="url(#jlWavePrimary)"
                strokeLinecap="round"
                strokeWidth="8"
              />
              <path
                d="M10 64 C 72 48, 128 24, 192 48 C 248 68, 294 34, 340 46"
                stroke="url(#jlWaveSecondary)"
                strokeLinecap="round"
                strokeWidth="6"
              />
              <circle cx="162" cy="34" fill="#d98e3e" r="7" />
              <circle cx="162" cy="34" fill="#fffdf8" r="3" />
            </svg>

            <div className="jl-b3-orders-row">
              <div className="jl-b3-big-count">
                <strong>{activeOrderCount}</strong>
                <span>active</span>
              </div>
              <button className="jl-b3-orders-btn" onClick={onOpenOrders} type="button">
                <span>Open Orders</span>
                <ArrowRight aria-hidden="true" className="size-4" />
              </button>
            </div>

            <section
              aria-label="Identity Verification"
              className={`jl-verify-strip${
                verificationRequest?.status === "rejected" ? " jl-verify-strip--rejected" : ""
              }`}
            >
              <div className="jl-verify-strip-head">
                <strong>Identity Verification</strong>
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
                        ? "Verification not approved"
                        : "Optional upgrade"}
                </span>
              </div>

              {currentIdentityVerified ? (
                <p>
                  Your identity is verified. {tierLabel} limits are active on your account.
                </p>
              ) : verificationRequest?.status === "pending" ? (
                <>
                  <p>An Admin will review your submission. You can keep using Jualokal while you wait.</p>
                  <button
                    className="jl-verify-strip-btn"
                    onClick={() => setVerifyModalOpen(true)}
                    type="button"
                  >
                    View submission
                  </button>
                </>
              ) : verificationRequest?.status === "rejected" ? (
                <>
                  {verificationRequest.rejectionReason ? (
                    <p className="jl-verify-strip-reason">
                      Private feedback: {verificationRequest.rejectionReason}
                    </p>
                  ) : null}
                  <button
                    className="jl-verify-strip-btn"
                    onClick={() => setVerifyModalOpen(true)}
                    type="button"
                  >
                    Open resubmission
                  </button>
                </>
              ) : (
                <>
                  <p>
                    Upgrade to Verified Member ({MEMBER_TIER_LIMITS.verified.activePurchases} active
                    Purchase Commitments and {MEMBER_TIER_LIMITS.verified.activeListings} active
                    listings).
                  </p>
                  <button
                    className="jl-verify-strip-btn"
                    onClick={() => setVerifyModalOpen(true)}
                    type="button"
                  >
                    Open verification
                  </button>
                </>
              )}
            </section>
          </section>
        </div>
      </main>

      {verifyModalOpen ? (
        <IdentityVerificationModal
          currentIdentityVerified={currentIdentityVerified}
          currentListingLimit={currentListingLimit}
          currentPurchaseLimit={currentPurchaseLimit}
          onClose={() => setVerifyModalOpen(false)}
          onSubmit={onSubmitVerification}
          onVerifyContactChange={onVerifyContactChange}
          onVerifyNameChange={onVerifyNameChange}
          onVerifyNoteChange={onVerifyNoteChange}
          tierLabel={tierLabel}
          verificationRequest={verificationRequest}
          verifyContact={verifyContact}
          verifyError={verifyError}
          verifyName={verifyName}
          verifyNote={verifyNote}
          verifySubmitting={verifySubmitting}
        />
      ) : null}
    </>
  );
}
