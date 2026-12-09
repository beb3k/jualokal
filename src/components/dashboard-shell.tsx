import { Link } from "@tanstack/react-router";
import { JualokalLogo } from "@/components/jualokal-logo";
import {
  Compass,
  Home,
  LogOut,
  MenuToggleIcon,
  MessageCircle,
  Package,
  Shield,
  Store,
} from "@/components/ui/animated-icons";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { getInboxUnreadCount } from "@/utils/chat";
import { useInboxValue } from "./use-inbox-value";

export type DashboardShellSection = "overview" | "buyer" | "seller" | "orders" | "messages";

const navigationIconMotion = { duration: 0.9, amplitude: 0.55, ease: [0.4, 0, 0.3, 1] } as const;

type DashboardShellProps = {
  activeSection: DashboardShellSection;
  activeOrderCount: number;
  children: ReactNode;
  isAdmin: boolean;
  onOpenBuyer: () => void;
  onOpenOrders: () => void;
  onOpenOverview: () => void;
  onOpenSeller: () => void;
  onSignOut: () => void;
  publicIdentity: string;
  sellerActivated: boolean;
  signingOut: boolean;
  signOutError: string | null;
};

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

export function DashboardShell({
  activeSection,
  activeOrderCount,
  children,
  isAdmin,
  onOpenBuyer,
  onOpenOrders,
  onOpenOverview,
  onOpenSeller,
  onSignOut,
  publicIdentity,
  sellerActivated,
  signingOut,
  signOutError,
}: DashboardShellProps) {
  const { value: unreadCount } = useInboxValue(getInboxUnreadCount);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const initials = getInitials(publicIdentity);
  const ordersLabel = activeOrderCount > 0 ? `Orders (${activeOrderCount})` : "Orders";
  const messagesLabel = unreadCount
    ? `Messages, ${unreadCount} unread conversations`
    : "Messages";
  const sellerLabel = sellerActivated ? "Seller workspace" : "Seller activation";

  useEffect(() => {
    if (!drawerOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setDrawerOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawerOpen]);

  return (
    <div className="jl-dash-shell">
      {/* Desktop navigation rail */}
      <aside aria-label="Primary dashboard navigation" className="jl-dash-rail">
        <div className="jl-dash-rail-top">
          <button
            aria-label="Jualokal overview"
            className="jl-dash-logo-btn"
            onClick={onOpenOverview}
            title="Jualokal Overview"
            type="button"
          >
            <JualokalLogo decorative variant="mark" />
          </button>

          <nav aria-label="Marketplace sections" className="jl-dash-nav">
            <button
              aria-current={activeSection === "overview" ? "page" : undefined}
              aria-label="Overview"
              className={`jl-rail-btn${activeSection === "overview" ? " is-active" : ""}`}
              onClick={onOpenOverview}
              title="Overview"
              type="button"
            >
              <Home {...navigationIconMotion} aria-hidden="true" className="size-5" />
              <span aria-hidden="true" className="jl-nav-label">Overview</span>
            </button>

            <button
              aria-current={activeSection === "buyer" ? "page" : undefined}
              aria-label="Buy nearby"
              className={`jl-rail-btn${activeSection === "buyer" ? " is-active" : ""}`}
              onClick={onOpenBuyer}
              title="Buy nearby"
              type="button"
            >
              <Compass {...navigationIconMotion} aria-hidden="true" className="size-5" />
              <span aria-hidden="true" className="jl-nav-label">Buy</span>
            </button>

            <button
              aria-current={activeSection === "orders" ? "page" : undefined}
              aria-label={ordersLabel}
              className={`jl-rail-btn${activeSection === "orders" ? " is-active" : ""}`}
              onClick={onOpenOrders}
              title={ordersLabel}
              type="button"
            >
              <Package {...navigationIconMotion} aria-hidden="true" className="size-5" />
              <span aria-hidden="true" className="jl-nav-label">Orders</span>
              {activeOrderCount > 0 ? (
                <span aria-hidden="true" className="jl-rail-badge">
                  {activeOrderCount}
                </span>
              ) : null}
            </button>

            <Link
              aria-current={activeSection === "messages" ? "page" : undefined}
              aria-label={messagesLabel}
              className={`jl-rail-btn${activeSection === "messages" ? " is-active" : ""}`}
              search={{ mode: "messages" }}
              title="Messages"
              to="/dashboard"
            >
              <MessageCircle {...navigationIconMotion} aria-hidden="true" className="size-5" />
              <span aria-hidden="true" className="jl-nav-label">Messages</span>
              {unreadCount ? (
                <span aria-hidden="true" className="jl-rail-badge">
                  {unreadCount}
                </span>
              ) : null}
            </Link>

            <span aria-hidden="true" className="jl-dash-nav-divider" />

            <button
              aria-current={activeSection === "seller" ? "page" : undefined}
              aria-label={sellerLabel}
              className={`jl-rail-btn${activeSection === "seller" ? " is-active" : ""}`}
              onClick={onOpenSeller}
              title={sellerLabel}
              type="button"
            >
              <Store {...navigationIconMotion} aria-hidden="true" className="size-5" />
              <span aria-hidden="true" className="jl-nav-label">Sell</span>
            </button>

            {isAdmin && activeSection !== "overview" ? (
              <a
                aria-label="Admin Console"
                className="jl-rail-btn"
                href="/admin"
                title="Admin Console"
              >
                <Shield {...navigationIconMotion} aria-hidden="true" className="size-5" />
                <span aria-hidden="true" className="jl-nav-label">Admin</span>
              </a>
            ) : null}
          </nav>
        </div>

        <div className="jl-dash-rail-footer">
          <button
            aria-label={signingOut ? "Signing out…" : "Sign out"}
            className="jl-rail-btn"
            disabled={signingOut}
            onClick={onSignOut}
            title={signingOut ? "Signing out…" : "Sign out"}
            type="button"
          >
            <LogOut {...navigationIconMotion} aria-hidden="true" className="size-5" />
          </button>

          <button
            aria-label={`Public Identity: ${publicIdentity}`}
            className="jl-dash-avatar-btn"
            onClick={onOpenOverview}
            title={publicIdentity}
            type="button"
          >
            {initials}
          </button>
        </div>
      </aside>

      {/* Mobile top bar (shown <= 620px) */}
      <header className="jl-dash-mobile-top">
        <button
          aria-label="Jualokal overview"
          className="jl-dash-mobile-brand"
          onClick={onOpenOverview}
          type="button"
        >
          <JualokalLogo decorative />
        </button>

        <div className="jl-dash-mobile-top-actions">
          <button
            className="jl-dash-mobile-signout"
            disabled={signingOut}
            onClick={onSignOut}
            type="button"
          >
            <LogOut {...navigationIconMotion} aria-hidden="true" className="size-3.5" />
            <span>{signingOut ? "Signing out…" : "Sign out"}</span>
          </button>

          <button
            aria-label={`Public Identity: ${publicIdentity}`}
            className="jl-dash-mobile-avatar"
            onClick={onOpenOverview}
            type="button"
          >
            {initials}
          </button>
        </div>
      </header>

      {/* Main content area */}
      <div className="jl-dash-content">
        {signOutError ? (
          <p className="jl-dash-shell-alert" role="alert">
            {signOutError}
          </p>
        ) : null}
        <div className="jl-dash-view-stage" key={activeSection}>
          {children}
        </div>
      </div>

      {/* Mobile navigation strip (shown <= 620px) */}
      <nav aria-label="Mobile dashboard navigation" className="jl-dash-mobile-bar">
        <button
          aria-current={activeSection === "overview" ? "page" : undefined}
          aria-label="Overview"
          className={`jl-rail-btn${activeSection === "overview" ? " is-active" : ""}`}
          onClick={() => {
            setDrawerOpen(false);
            onOpenOverview();
          }}
          type="button"
        >
          <Home {...navigationIconMotion} aria-hidden="true" className="size-5" />
          <span aria-hidden="true" className="jl-nav-label">Overview</span>
        </button>

        <button
          aria-current={activeSection === "buyer" ? "page" : undefined}
          aria-label="Buy nearby"
          className={`jl-rail-btn${activeSection === "buyer" ? " is-active" : ""}`}
          onClick={() => {
            setDrawerOpen(false);
            onOpenBuyer();
          }}
          type="button"
        >
          <Compass {...navigationIconMotion} aria-hidden="true" className="size-5" />
          <span aria-hidden="true" className="jl-nav-label">Buy</span>
        </button>

        <button
          aria-current={activeSection === "orders" ? "page" : undefined}
          aria-label={ordersLabel}
          className={`jl-rail-btn${activeSection === "orders" ? " is-active" : ""}`}
          onClick={() => {
            setDrawerOpen(false);
            onOpenOrders();
          }}
          type="button"
        >
          <Package {...navigationIconMotion} aria-hidden="true" className="size-5" />
          <span aria-hidden="true" className="jl-nav-label">Orders</span>
          {activeOrderCount > 0 ? (
            <span aria-hidden="true" className="jl-rail-badge">
              {activeOrderCount}
            </span>
          ) : null}
        </button>

        <Link
          aria-current={activeSection === "messages" ? "page" : undefined}
          aria-label={messagesLabel}
          className={`jl-rail-btn${activeSection === "messages" ? " is-active" : ""}`}
          onClick={() => setDrawerOpen(false)}
          search={{ mode: "messages" }}
          to="/dashboard"
        >
          <MessageCircle {...navigationIconMotion} aria-hidden="true" className="size-5" />
          <span aria-hidden="true" className="jl-nav-label">Messages</span>
          {unreadCount ? (
            <span aria-hidden="true" className="jl-rail-badge">
              {unreadCount}
            </span>
          ) : null}
        </Link>

        <button
          aria-expanded={drawerOpen}
          aria-label={drawerOpen ? "Close more menu" : "Open more menu"}
          className={`jl-rail-btn${drawerOpen || activeSection === "seller" ? " is-active" : ""}`}
          onClick={() => setDrawerOpen((current) => !current)}
          type="button"
        >
          <MenuToggleIcon duration={520} aria-hidden="true" className="size-5" open={drawerOpen} />
          <span aria-hidden="true" className="jl-nav-label">More</span>
        </button>
      </nav>

      {/* Mobile more drawer */}
      {drawerOpen ? (
        <div
          className="jl-dash-mobile-drawer-backdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setDrawerOpen(false);
            }
          }}
        >
          <div aria-label="More marketplace actions" className="jl-dash-mobile-drawer" role="dialog">
            <button
              className="jl-dash-mobile-drawer-item"
              onClick={() => {
                setDrawerOpen(false);
                onOpenSeller();
              }}
              type="button"
            >
              <Store {...navigationIconMotion} aria-hidden="true" className="size-5" />
              <span>{sellerLabel}</span>
            </button>

            {isAdmin && activeSection !== "overview" ? (
              <a className="jl-dash-mobile-drawer-item" href="/admin">
                <Shield {...navigationIconMotion} aria-hidden="true" className="size-5" />
                <span>Admin Console</span>
              </a>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
