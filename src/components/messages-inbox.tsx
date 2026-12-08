import { Link } from "@tanstack/react-router";
import { MessageCircle, Search, X } from "@/components/ui/animated-icons";
import { useMemo, useState } from "react";

import type { InboxThread } from "@/chat";
import { getInbox } from "@/utils/chat";
import { Conversation } from "./chat-panel";
import { useInboxValue } from "./use-inbox-value";

type InboxFilter = "all" | "order" | "listing" | "unread";

function getInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function formatInboxTime(timestamp: number): string {
  const date = new Date(timestamp);
  const now = new Date();
  const isToday =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (isToday) {
    return date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();
  if (isYesterday) return "Yesterday";
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

export function MessagesInbox({
  backMode,
  embeddedInShell = false,
}: {
  backMode: "buy" | "sell";
  embeddedInShell?: boolean;
}) {
  const { value: rows, error, retry } = useInboxValue(getInbox);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState<InboxFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");

  const selected = useMemo<InboxThread | null>(() => {
    if (!selectedId || !rows) return null;
    return rows.find((row) => row.id === selectedId) ?? null;
  }, [rows, selectedId]);

  const unreadCount = useMemo(
    () => (rows ? rows.filter((row) => row.unread).length : 0),
    [rows],
  );

  const filteredRows = useMemo(() => {
    if (!rows) return null;
    const q = searchQuery.trim().toLowerCase();
    return rows.filter((row) => {
      if (filter === "order" && row.target.kind !== "order") return false;
      if (filter === "listing" && row.target.kind !== "listing") return false;
      if (filter === "unread" && !row.unread) return false;
      if (!q) return true;
      return (
        row.title.toLowerCase().includes(q) ||
        row.memberName.toLowerCase().includes(q) ||
        (row.preview ?? "").toLowerCase().includes(q) ||
        (row.orderStatusLabel ?? "").toLowerCase().includes(q)
      );
    });
  }, [rows, filter, searchQuery]);

  return (
    <div className="member-shell messages-page-shell">
      {!embeddedInShell ? (
        <header className="member-header">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true">
              J
            </span>
            <span>jualokal</span>
          </div>
          <Link
            to="/dashboard"
            search={{ mode: backMode }}
            className="button button-compact button-outline"
          >
            Back to marketplace
          </Link>
        </header>
      ) : null}

      <main
        className={`messages-ios-viewport${selected ? " has-active-thread" : ""}`}
        aria-label="Messages"
      >
        <aside aria-label="Messages inbox" className="messages-ios-sidebar">
          <div className="messages-ios-sidebar-head">
            <div className="messages-ios-title-row">
              <h1>Messages</h1>
              {unreadCount > 0 ? (
                <span className="messages-ios-unread-count">{unreadCount} unread</span>
              ) : null}
            </div>
            <Link
              className="messages-ios-market-link"
              search={{ mode: backMode }}
              to="/dashboard"
            >
              Back to marketplace
            </Link>
          </div>

          <div className="messages-ios-search-wrap">
            <Search aria-hidden="true" className="messages-ios-search-icon" />
            <input
              aria-label="Search conversations"
              className="messages-ios-search-input"
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Search items or members…"
              type="search"
              value={searchQuery}
            />
            {searchQuery ? (
              <button
                aria-label="Clear search"
                className="messages-ios-search-clear"
                onClick={() => setSearchQuery("")}
                type="button"
              >
                <X aria-hidden="true" className="size-3.5" />
              </button>
            ) : null}
          </div>

          <div aria-label="Filter conversations" className="messages-ios-filters" role="tablist">
            {(
              [
                { id: "all", label: "All" },
                { id: "order", label: "Orders" },
                { id: "listing", label: "Listings" },
                { id: "unread", label: unreadCount > 0 ? `Unread (${unreadCount})` : "Unread" },
              ] as const
            ).map((tab) => (
              <button
                aria-selected={filter === tab.id}
                className={`messages-ios-filter-pill${filter === tab.id ? " is-active" : ""}`}
                key={tab.id}
                onClick={() => setFilter(tab.id)}
                role="tab"
                type="button"
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="messages-ios-list-scroll">
            {error ? (
              <div className="messages-ios-state-box" role="alert">
                <p>{error}</p>
                <button
                  className="button button-compact button-outline"
                  onClick={retry}
                  type="button"
                >
                  Try again
                </button>
              </div>
            ) : filteredRows === null ? (
              <p className="messages-ios-state-text" role="status">
                Loading conversations…
              </p>
            ) : filteredRows.length === 0 ? (
              <p className="messages-ios-state-text">
                {rows && rows.length > 0
                  ? "No conversations match your current filter."
                  : "No conversations yet. Ask a question on a listing or open a paid order to start one."}
              </p>
            ) : (
              <ul className="messages-ios-list">
                {filteredRows.map((row) => {
                  const isSelected = selected?.id === row.id;
                  const previewText = row.preview
                    ? row.lastMessageDirection === "outgoing"
                      ? `You: ${row.preview}`
                      : row.preview
                    : "No messages yet";
                  return (
                    <li key={row.id}>
                      <button
                        aria-current={isSelected ? "true" : undefined}
                        className={`messages-ios-row${isSelected ? " is-selected" : ""}${row.unread ? " is-unread" : ""}`}
                        onClick={() => setSelectedId(row.id)}
                        type="button"
                      >
                        <span
                          aria-hidden="true"
                          className={`messages-ios-unread-dot${row.unread ? " is-visible" : ""}`}
                        />
                        <span className="messages-ios-avatar" aria-hidden="true">
                          {row.thumbnailUrl ? (
                            <img
                              alt=""
                              className="size-full object-cover"
                              src={row.thumbnailUrl}
                            />
                          ) : (
                            getInitials(row.memberName)
                          )}
                        </span>
                        <span className="messages-ios-row-body">
                          <span className="messages-ios-row-top">
                            <strong className="messages-ios-row-name">{row.memberName}</strong>
                            <time
                              className="messages-ios-row-time"
                              dateTime={new Date(row.timestamp).toISOString()}
                            >
                              {formatInboxTime(row.timestamp)}
                            </time>
                          </span>
                          <span className="messages-ios-row-subject">
                            <span className="messages-ios-row-title">{row.title}</span>
                            <span className="messages-ios-row-tag">
                              {row.orderStatusLabel ??
                                (row.target.kind === "order" ? "Order" : "Listing")}
                            </span>
                          </span>
                          <span className="messages-ios-row-preview">{previewText}</span>
                        </span>
                        {row.unread ? <span className="sr-only">Unread</span> : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>

        <section
          aria-label={selected ? `Conversation: ${selected.title}` : "Conversation pane"}
          className="messages-ios-stage"
        >
          {selected ? (
            <Conversation
              headerMeta={{
                title: selected.title,
                memberName: selected.memberName,
                memberTier: selected.memberTier,
                buyerTier: selected.buyerTier,
                contextLabel:
                  selected.target.kind === "order" ? "Order chat" : "Listing question",
                thumbnailUrl: selected.thumbnailUrl,
                orderStatusLabel: selected.orderStatusLabel,
                priceIdr: selected.priceIdr,
                onBack: () => setSelectedId(null),
              }}
              key={selected.id}
              onBlocked={() => setSelectedId(null)}
              target={selected.target}
              variant="page"
            />
          ) : (
            <div className="messages-ios-empty-stage">
              <div className="messages-ios-empty-orb">
                <MessageCircle aria-hidden="true" className="size-7" />
              </div>
              <h2>Select a conversation</h2>
              <p>
                Open an order chat or listing question on the left to coordinate handovers and
                item details.
              </p>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
