import { Link } from "@tanstack/react-router";
import { useState } from "react";

import type { InboxThread } from "@/chat";
import { getInbox } from "@/utils/chat";
import { useInboxValue } from "./use-inbox-value";
import { Conversation } from "./chat-panel";

export function MessagesInbox({
  backMode,
  embeddedInShell = false,
}: {
  backMode: "buy" | "sell";
  embeddedInShell?: boolean;
}) {
  const [selected, setSelected] = useState<InboxThread | null>(null);
  return (
    <div className="member-shell">
      <header className={embeddedInShell ? "seller-ws-header seller-ws-header--embedded" : "member-header"}>
        {embeddedInShell ? (
          <span className="seller-ws-badge">Messages</span>
        ) : (
          <div className="brand">
            <span className="brand-mark" aria-hidden="true">
              J
            </span>
            <span>jualokal</span>
          </div>
        )}
        <Link
          to="/dashboard"
          search={{ mode: backMode }}
          className="button button-compact button-outline"
        >
          Back to marketplace
        </Link>
      </header>
      <main className="member-main messages-main">
        {selected ? (
          <section className="seller-panel-card">
            <button type="button" className="buyer-back-btn" onClick={() => setSelected(null)}>
              Back to Messages
            </button>
            <p className="eyebrow">
              {selected.target.kind === "order" ? "Order chat" : "Listing question"}
            </p>
            <h1>{selected.title}</h1>
            <p>
              {selected.memberName} · {selected.memberTier}{selected.buyerTier && " · " + selected.buyerTier}
            </p>
            <Conversation key={selected.id} target={selected.target} onBlocked={() => setSelected(null)} />
          </section>
        ) : (
          <InboxList onOpen={setSelected} />
        )}
      </main>
    </div>
  );
}

function InboxList({ onOpen }: { onOpen: (thread: InboxThread) => void }) {
  const { value: rows, error, retry } = useInboxValue(getInbox);
  return (
    <section className="seller-panel-card" aria-label="Messages inbox">
      <h1>Messages</h1>
      {error ? (
        <div role="alert">
          <p>{error}</p>
          <button
            className="button button-compact button-outline"
            type="button"
            onClick={retry}
          >
            Try again
          </button>
        </div>
      ) : rows === null ? (
        <p role="status">Loading conversations…</p>
      ) : rows.length === 0 ? (
        <p>No conversations yet. Ask a question on a listing or open a paid order to start one.</p>
      ) : (
        <ul className="messages-list">
          {rows.map((row) => (
            <li key={row.id}>
              <button type="button" className="messages-row" onClick={() => onOpen(row)}>
                <span className="messages-context">
                  {row.target.kind === "listing" ? "Listing question" : "Order chat"}
                </span>
                <time dateTime={new Date(row.timestamp).toISOString()}>
                  {new Date(row.timestamp).toLocaleString("en-GB", {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </time>
                <strong>{row.title}</strong>
                {row.unread && <span className="messages-unread">Unread</span>}
                <span className="messages-member">
                  {row.memberName} · {row.memberTier}{row.buyerTier && " · " + row.buyerTier}
                </span>
                <span className="messages-preview">{row.preview ?? "No messages yet"}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
