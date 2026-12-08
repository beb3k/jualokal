import {
  ArrowLeft,
  ArrowUp,
  ChevronDown,
  MessageCircle,
  MoreHorizontal,
  ShieldAlert,
  UserX,
} from "@/components/ui/animated-icons";
import { Fragment, useCallback, useEffect, useId, useRef, useState } from "react";

import { ADJUSTMENT_CUTOFF_MS, chatPrompts, REPLY_LIMIT, type ChatTarget, type ChatView } from "@/chat";
import {
  GlassMessage,
  GlassMessageContent,
  GlassMessageList,
  GlassMessageTyping,
} from "@/components/ui/glass-message";
import { formatRupiah } from "@/format";
import { cancelBlockedOrder, blockChatContact, getChat, getListingQuestions, sendChat } from "@/utils/chat";
import { Button } from "./ui/button";

const CLUSTER_GAP_MS = 5 * 60 * 1000;

function getInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function getDayKey(sentAt: number): string {
  const d = new Date(sentAt);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function formatDayDivider(sentAt: number): string {
  const date = new Date(sentAt);
  const now = new Date();
  const todayKey = getDayKey(now.getTime());
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const msgKey = getDayKey(sentAt);
  if (msgKey === todayKey) return "Today";
  if (msgKey === getDayKey(yesterday.getTime())) return "Yesterday";
  return date.toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

function formatChatTimeOnly(sentAt: number): string {
  return new Date(sentAt).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export type ConversationHeaderMeta = {
  title: string;
  memberName: string;
  memberTier: string;
  buyerTier: string | null;
  contextLabel: string;
  thumbnailUrl?: string | null;
  orderStatusLabel?: string | null;
  priceIdr?: number | null;
  onBack?: () => void;
};

export function ChatPanel({
  target,
  label,
  onBlocked,
}: {
  target: ChatTarget;
  label: string;
  onBlocked?: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="order-chat-wrapper">
      <button
        className="order-chat-toggle-btn"
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="order-chat-toggle-label">
          <MessageCircle aria-hidden="true" className="size-4" />
          <span>{label}</span>
        </span>
        <ChevronDown
          aria-hidden="true"
          className={"order-chat-toggle-chevron size-4" + (open ? " is-open" : "")}
        />
      </button>
      {open && (
        <Conversation
          key={JSON.stringify(target)}
          target={target}
          onBlocked={onBlocked}
          variant="inline"
        />
      )}
    </div>
  );
}

export function Conversation({
  target,
  onBlocked,
  variant = "inline",
  headerMeta,
}: {
  target: ChatTarget;
  onBlocked?: () => void;
  variant?: "inline" | "page";
  headerMeta?: ConversationHeaderMeta;
}) {
  const [chat, setChat] = useState<ChatView | null>(null);
  const [draft, setDraft] = useState("");
  const draftLength = Array.from(draft.trim()).length;
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [safetyMenuOpen, setSafetyMenuOpen] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [category, setCategory] = useState("threat-or-harassment");
  const [description, setDescription] = useState("");
  const [now, setNow] = useState(Date.now);
  const request = useRef(0);
  const logRef = useRef<HTMLDivElement | null>(null);
  const safetyMenuRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const replyInputId = useId();
  const { kind, id, buyerId } = target;

  const refresh = useCallback(async () => {
    const current = ++request.current;
    try {
      const response = await getChat({ data: { kind, id, buyerId } });
      if (current !== request.current) return;
      if (!response.ok) throw new Error(response.message);
      setChat(response.value);
      setNow(Date.now());
    } catch (err) {
      if (current !== request.current) return;
      setChat(null);
      setError(err instanceof Error ? err.message : "Could not load the conversation.");
    }
  }, [kind, id, buyerId]);

  useEffect(() => {
    function refreshWhenVisible() {
      if (!document.hidden) void refresh();
    }
    refreshWhenVisible();
    const timer = window.setInterval(refreshWhenVisible, 5000);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      request.current++;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [refresh]);

  useEffect(() => {
    if (chat?.contactBlocked) onBlocked?.();
  }, [chat?.contactBlocked, onBlocked]);

  useEffect(() => {
    const el = logRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [chat?.messages.length, busy]);

  useEffect(() => {
    if (!safetyMenuOpen) return;
    function handleOutside(event: MouseEvent) {
      if (
        safetyMenuRef.current &&
        !safetyMenuRef.current.contains(event.target as Node)
      ) {
        setSafetyMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [safetyMenuOpen]);

  // Auto-size seller pill textarea smoothly up to 4 lines.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 104)}px`;
  }, [draft]);

  const cutoff = chat?.handoverAt == null ? null : chat.handoverAt - ADJUSTMENT_CUTOFF_MS;
  useEffect(() => {
    if (cutoff === null || cutoff <= Date.now()) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.min(cutoff - Date.now() + 1, 2147483647),
    );
    return () => window.clearTimeout(timer);
  }, [cutoff]);

  async function submit(
    action: "prompt" | "reply" | "block" | "report" | "recover",
    promptId?: string,
  ) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const response =
        action === "prompt" || action === "reply"
          ? await sendChat({
              data: action === "prompt" ? { target, promptId } : { target, text: draft },
            })
          : action === "recover"
            ? await cancelBlockedOrder({ data: target })
            : await blockChatContact({
                data: action === "block" ? { target } : { target, report: { category, description } },
              });
      if (!response.ok) throw new Error(response.message);
      if (action === "reply") setDraft("");
      if (action === "block" || action === "recover") {
        setSafetyMenuOpen(false);
        setNotice(
          response.value
            ? "Order cancelled. Escrow refunded and the listing returned to sale."
            : "Contact blocked.",
        );
        window.dispatchEvent(new Event("jualokal-orders-changed"));
      }
      if (action === "report") {
        setReporting(false);
        setSafetyMenuOpen(false);
        setDescription("");
        setNotice("Safety Report submitted.");
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not save your change. Please try again.",
      );
    } finally {
      await refresh();
      setBusy(false);
    }
  }

  function triggerBlockContact() {
    if (!chat) return;
    const member = chat.role === "buyer" ? "seller" : "buyer";
    if (
      window.confirm(
        `Permanently block this ${member}? You will no longer see each other's listings, profiles, or inbox conversations. You cannot undo this block. Your past orders stay in Orders.\n\nAny paid order awaiting handover where you bought from this member will be cancelled and refunded. Each item returns to sale, and you receive a 30-day Reliability Strike per cancelled order.`,
      )
    ) {
      void submit("block");
    }
  }

  const safetyMenuControl =
    chat?.opened ? (
      <div className="ios-chat-menu-wrap" ref={safetyMenuRef}>
        <button
          aria-expanded={safetyMenuOpen}
          aria-haspopup="menu"
          aria-label="Conversation safety actions"
          className="ios-chat-icon-btn"
          onClick={() => setSafetyMenuOpen((prev) => !prev)}
          title="Safety & block options"
          type="button"
        >
          <MoreHorizontal aria-hidden="true" className="size-4" />
        </button>
        {safetyMenuOpen ? (
          <div className="ios-chat-menu" role="menu">
            {!chat.contactBlocked ? (
              <button
                className="ios-chat-menu-item is-danger"
                disabled={busy}
                onClick={triggerBlockContact}
                role="menuitem"
                type="button"
              >
                <UserX aria-hidden="true" className="size-4" />
                <span>Block contact</span>
              </button>
            ) : null}
            <button
              aria-expanded={reporting}
              className="ios-chat-menu-item"
              onClick={() => {
                setReporting((prev) => !prev);
                setSafetyMenuOpen(false);
              }}
              role="menuitem"
              type="button"
            >
              <ShieldAlert aria-hidden="true" className="size-4" />
              <span>Safety Report</span>
            </button>
          </div>
        ) : null}
      </div>
    ) : null;

  return (
    <div
      className={
        variant === "page"
          ? "ios-chat-shell ios-chat-shell--page"
          : "ios-chat-shell ios-chat-shell--inline"
      }
    >
      {headerMeta ? (
        <header className="ios-chat-header">
          <div className="ios-chat-header-left">
            {headerMeta.onBack ? (
              <button
                className="ios-chat-back-btn"
                onClick={headerMeta.onBack}
                type="button"
              >
                <ArrowLeft aria-hidden="true" className="size-4" />
                <span>Back to Messages</span>
              </button>
            ) : null}
            <span className="ios-chat-header-avatar" aria-hidden="true">
              {headerMeta.thumbnailUrl ? (
                <img
                  alt=""
                  className="size-full object-cover"
                  src={headerMeta.thumbnailUrl}
                />
              ) : (
                getInitials(headerMeta.memberName)
              )}
            </span>
            <div className="ios-chat-header-info">
              <div className="ios-chat-header-title-row">
                <h1 className="ios-chat-header-title">{headerMeta.title}</h1>
                {headerMeta.orderStatusLabel ? (
                  <span className="ios-chat-status-pill">
                    {headerMeta.orderStatusLabel}
                  </span>
                ) : (
                  <span className="ios-chat-context-pill">
                    {headerMeta.contextLabel}
                  </span>
                )}
              </div>
              <p className="ios-chat-header-sub">
                <span>{headerMeta.memberName}</span>
                <span aria-hidden="true">·</span>
                <span>{headerMeta.memberTier}</span>
                {headerMeta.buyerTier ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{headerMeta.buyerTier}</span>
                  </>
                ) : null}
                {typeof headerMeta.priceIdr === "number" ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <strong>{formatRupiah(headerMeta.priceIdr)}</strong>
                  </>
                ) : null}
              </p>
            </div>
          </div>
          <div className="ios-chat-header-right">{safetyMenuControl}</div>
        </header>
      ) : chat?.opened ? (
        <div className="ios-chat-inline-topbar">
          <span className="ios-chat-inline-caption">
            {kind === "order" ? "Order chat" : "Listing question"}
          </span>
          {safetyMenuControl}
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="ios-chat-banner is-error">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="ios-chat-banner is-notice">
          {notice}
        </p>
      ) : null}

      {chat?.canCancelBlockedOrder ? (
        <div className="ios-chat-recovery-bar">
          <Button
            type="button"
            size="sm"
            disabled={busy}
            onClick={() => {
              if (
                window.confirm(
                  "Cancel this buyer-blocked order, refund escrow and return the item to sale?",
                )
              ) {
                void submit("recover");
              }
            }}
          >
            Cancel blocked order
          </Button>
        </div>
      ) : null}

      {reporting ? (
        <form
          className="ios-chat-report-sheet seller-field-group"
          onSubmit={(event) => {
            event.preventDefault();
            void submit("report");
          }}
        >
          <div className="ios-chat-report-head">
            <strong>Submit a Safety Report</strong>
            <button
              className="ios-chat-report-close"
              onClick={() => setReporting(false)}
              type="button"
            >
              Close
            </button>
          </div>
          <label>
            Report category{" "}
            <select
              className="seller-select"
              value={category}
              onChange={(event) => setCategory(event.target.value)}
            >
              <option value="threat-or-harassment">Threat or harassment</option>
              <option value="immediate-physical-danger">Immediate physical danger</option>
            </select>
          </label>
          <label>
            What happened?{" "}
            <textarea
              className="seller-textarea"
              maxLength={1000}
              onChange={(event) => setDescription(event.target.value)}
              required
              rows={3}
              value={description}
            />
          </label>
          <p className="seller-helper-text">
            Your report is private. Submitting it blocks contact with this member.
          </p>
          <Button disabled={busy || !description.trim()} size="sm" type="submit">
            Submit Safety Report
          </Button>
        </form>
      ) : null}

      {!chat && !error ? (
        <div className="ios-chat-scroll ios-chat-scroll--empty">
          <p role="status" className="ios-chat-empty">
            Loading conversation…
          </p>
        </div>
      ) : null}

      {chat ? (
        <>
          <div ref={logRef} className="ios-chat-scroll">
            <GlassMessageList aria-label="Message history" className="ios-chat-log">
              {chat.messages.length === 0 ? (
                <div className="ios-chat-empty-state">
                  <MessageCircle aria-hidden="true" className="size-5 opacity-60" />
                  <p className="ios-chat-empty">
                    No messages yet.{" "}
                    {chat.role === "buyer"
                      ? "Tap a quick message below to start."
                      : "Send a concise reply below."}
                  </p>
                </div>
              ) : null}

              {chat.messages.map((message, index) => {
                const isMine = message.role === chat.role;
                const prev = index > 0 ? chat.messages[index - 1] : null;
                const next =
                  index < chat.messages.length - 1 ? chat.messages[index + 1] : null;

                const dayKey = getDayKey(message.sentAt);
                const showDateDivider = !prev || getDayKey(prev.sentAt) !== dayKey;

                const groupedWithPrev = Boolean(
                  !showDateDivider &&
                    prev &&
                    prev.role === message.role &&
                    message.sentAt - prev.sentAt <= CLUSTER_GAP_MS,
                );
                const groupedWithNext = Boolean(
                  next &&
                    getDayKey(next.sentAt) === dayKey &&
                    next.role === message.role &&
                    next.sentAt - message.sentAt <= CLUSTER_GAP_MS,
                );

                return (
                  <Fragment key={message.id}>
                    {showDateDivider ? (
                      <div className="ios-chat-day-divider" role="separator">
                        <span>{formatDayDivider(message.sentAt)}</span>
                      </div>
                    ) : null}
                    <GlassMessage
                      avatar={!isMine ? getInitials(message.senderName) : undefined}
                      footer={
                        !groupedWithNext ? (
                          <time
                            dateTime={new Date(message.sentAt).toISOString()}
                            title={new Date(message.sentAt).toLocaleString("en-GB")}
                          >
                            {formatChatTimeOnly(message.sentAt)}
                          </time>
                        ) : undefined
                      }
                      from={isMine ? "user" : "assistant"}
                      groupedWithNext={groupedWithNext}
                      groupedWithPrev={groupedWithPrev}
                      name={!isMine ? message.senderName : undefined}
                    >
                      <GlassMessageContent>{message.text}</GlassMessageContent>
                    </GlassMessage>
                  </Fragment>
                );
              })}

              {busy ? (
                <div className="flex justify-end pt-1">
                  <GlassMessageTyping aria-label="Sending message" />
                </div>
              ) : null}
            </GlassMessageList>
          </div>

          {chat.readOnly ? (
            <div className="ios-chat-composer-dock">
              <p className="ios-chat-readonly-note">This conversation is read-only.</p>
            </div>
          ) : chat.role === "buyer" ? (
            <div className="ios-chat-composer-dock ios-chat-composer-dock--buyer">
              <p className="ios-chat-dock-hint">Tap a quick message to send</p>
              <div
                aria-label="Preset messages"
                className="ios-chat-quick-dock"
                role="group"
              >
                {chatPrompts(kind, chat.handoverAt, Math.max(now, Date.now())).map((prompt) => (
                  <button
                    className="ios-chat-quick-pill"
                    disabled={busy}
                    key={prompt.id}
                    onClick={() => void submit("prompt", prompt.id)}
                    type="button"
                  >
                    {prompt.text}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <form
              className="ios-chat-composer-dock ios-chat-composer-dock--seller"
              onSubmit={(event) => {
                event.preventDefault();
                void submit("reply");
              }}
            >
              <div className="ios-chat-pill-input-wrap">
                <label className="sr-only" htmlFor={replyInputId}>
                  Seller reply
                </label>
                <textarea
                  ref={textareaRef}
                  className="ios-chat-pill-textarea"
                  id={replyInputId}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      if (!busy && draft.trim() && draftLength <= REPLY_LIMIT) {
                        void submit("reply");
                      }
                    }
                  }}
                  placeholder="Message…"
                  required
                  rows={1}
                  value={draft}
                />
                <button
                  aria-label="Send reply"
                  className="ios-chat-send-circle"
                  disabled={busy || !draft.trim() || draftLength > REPLY_LIMIT}
                  title="Send reply"
                  type="submit"
                >
                  <ArrowUp aria-hidden="true" className="size-4" strokeWidth={2.5} />
                </button>
              </div>
              <div className="ios-chat-composer-meta">
                {draftLength > REPLY_LIMIT ? (
                  <span className="order-chat-limit-error" role="alert">
                    Shorten your reply to {REPLY_LIMIT} characters.
                  </span>
                ) : (
                  <span className="ios-chat-enter-hint">
                    Enter to send · Shift+Enter for new line
                  </span>
                )}
                <small className={draftLength > REPLY_LIMIT ? "is-over" : ""}>
                  {draftLength}/{REPLY_LIMIT}
                </small>
              </div>
            </form>
          )}
        </>
      ) : null}
    </div>
  );
}

export function ListingQuestions({ listingId }: { listingId: string }) {
  const [buyers, setBuyers] = useState<{ buyerId: string; name: string }[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function load() {
    setLoading(true);
    setError("");
    try {
      const response = await getListingQuestions({ data: listingId });
      if (!response.ok) throw new Error(response.message);
      setBuyers(response.value);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load buyer questions.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="order-chat-wrapper">
      <button
        type="button"
        disabled={loading}
        className="order-chat-toggle-btn"
        onClick={() => void load()}
      >
        {buyers ? "Refresh buyer questions" : "Buyer questions"}
      </button>
      {error && <p role="alert">{error}</p>}
      {buyers?.length === 0 && <p>No buyers have asked a question yet.</p>}
      {buyers?.map((buyer) => (
        <ChatPanel
          key={buyer.buyerId}
          label={"Conversation with " + buyer.name}
          onBlocked={() =>
            setBuyers((current) => current?.filter((row) => row.buyerId !== buyer.buyerId) ?? null)
          }
          target={{ kind: "listing", id: listingId, buyerId: buyer.buyerId }}
        />
      ))}
    </div>
  );
}
