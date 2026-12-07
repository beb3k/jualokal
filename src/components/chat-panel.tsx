import { ChevronDown, MessageCircle, SendHorizontal } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ADJUSTMENT_CUTOFF_MS, chatPrompts, REPLY_LIMIT, type ChatTarget, type ChatView } from "@/chat";
import { cancelBlockedOrder, blockChatContact, getChat, getListingQuestions, sendChat } from "@/utils/chat";
import { Button } from "./ui/button";

function formatChatTimestamp(sentAt: number): string {
  const date = new Date(sentAt);
  const now = new Date();
  const time = date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const isSameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (isSameDay) return time;
  const day = date.toLocaleDateString("en-GB", { day: "2-digit", month: "short" });
  return `${day}, ${time}`;
}

export function ChatPanel({ target, label, onBlocked }: { target: ChatTarget; label: string; onBlocked?: () => void }) {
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
      {open && <Conversation key={JSON.stringify(target)} target={target} onBlocked={onBlocked} />}
    </div>
  );
}

export function Conversation({ target, onBlocked }: { target: ChatTarget; onBlocked?: () => void }) {
  const [chat, setChat] = useState<ChatView | null>(null);
  const [draft, setDraft] = useState("");
  const draftLength = Array.from(draft.trim()).length;
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [category, setCategory] = useState("threat-or-harassment");
  const [description, setDescription] = useState("");
  const [now, setNow] = useState(Date.now);
  const request = useRef(0);
  const logRef = useRef<HTMLDivElement | null>(null);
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
  }, [chat?.messages.length]);

  const cutoff = chat?.handoverAt == null ? null : chat.handoverAt - ADJUSTMENT_CUTOFF_MS;
  useEffect(() => {
    if (cutoff === null || cutoff <= Date.now()) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.min(cutoff - Date.now() + 1, 2147483647),
    );
    return () => window.clearTimeout(timer);
  }, [cutoff]);

  async function submit(action: "prompt" | "reply" | "block" | "report" | "recover", promptId?: string) {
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
          : action === "recover" ? await cancelBlockedOrder({ data: target }) : await blockChatContact({
              data: action === "block" ? { target } : { target, report: { category, description } },
            });
      if (!response.ok) throw new Error(response.message);
      if (action === "reply") setDraft("");
      if (action === "block" || action === "recover") {
        setNotice(response.value ? "Order cancelled. Escrow refunded and the listing returned to sale." : "Contact blocked.");
        window.dispatchEvent(new Event("jualokal-orders-changed"));
      }
      if (action === "report") {
        setReporting(false);
        setDescription("");
        setNotice("Safety Report submitted.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save your change. Please try again.");
    } finally {
      await refresh();
      setBusy(false);
    }
  }

  return (
    <div className="order-chat-box">
      {error && (
        <p role="alert" className="order-chat-alert seller-feedback-error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="order-chat-notice">
          {notice}
        </p>
      )}
      {!chat && !error && (
        <div className="order-chat-messages">
          <p role="status" className="order-chat-empty">
            Loading conversation…
          </p>
        </div>
      )}
      {chat && (
        <>
          <div ref={logRef} className="order-chat-messages" role="log" aria-label="Message history">
            {chat.messages.length === 0 && <p className="order-chat-empty">No messages yet.</p>}
            {chat.messages.map((message) => {
              const isMine = message.role === chat.role;
              return (
                <div
                  key={message.id}
                  className={"order-chat-bubble " + (isMine ? "is-mine" : "is-theirs")}
                >
                  {!isMine && <strong className="order-chat-sender">{message.senderName}</strong>}
                  <p className="order-chat-text">{message.text}</p>
                  <time
                    className="order-chat-time"
                    dateTime={new Date(message.sentAt).toISOString()}
                    title={new Date(message.sentAt).toLocaleString("en-GB")}
                  >
                    {formatChatTimestamp(message.sentAt)}
                  </time>
                </div>
              );
            })}
          </div>
          {chat.readOnly ? (
            <div className="order-chat-composer">
              <p className="order-chat-archive-note">This conversation is read-only.</p>
            </div>
          ) : chat.role === "buyer" ? (
            <div className="order-chat-composer">
              <p className="order-chat-composer-hint">Tap a quick message to send</p>
              <div className="order-chat-predefined" role="group" aria-label="Preset messages">
                {chatPrompts(kind, chat.handoverAt, Math.max(now, Date.now())).map((prompt) => (
                  <button
                    type="button"
                    className="order-chat-quick-btn"
                    key={prompt.id}
                    disabled={busy}
                    onClick={() => void submit("prompt", prompt.id)}
                  >
                    {prompt.text}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <form
              className="order-chat-composer order-chat-form"
              onSubmit={(event) => {
                event.preventDefault();
                void submit("reply");
              }}
            >
              <div className="order-chat-input-row">
                <label className="sr-only" htmlFor={replyInputId}>
                  Seller reply
                </label>
                <textarea
                  id={replyInputId}
                  className="order-chat-input"
                  placeholder="Type a reply…"
                  rows={1}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      if (!busy && draft.trim() && draftLength <= REPLY_LIMIT) {
                        void submit("reply");
                      }
                    }
                  }}
                  required
                />
                <button
                  aria-label="Send reply"
                  className="order-chat-send-btn"
                  disabled={busy || !draft.trim() || draftLength > REPLY_LIMIT}
                  title="Send reply"
                  type="submit"
                >
                  <SendHorizontal aria-hidden="true" className="size-4" />
                </button>
              </div>
              <div className="order-chat-input-meta">
                {draftLength > REPLY_LIMIT ? (
                  <span className="order-chat-limit-error" role="alert">
                    Shorten your reply to 150 characters.
                  </span>
                ) : (
                  <span className="order-chat-enter-hint">Enter to send · Shift+Enter for new line</span>
                )}
                <small className={draftLength > REPLY_LIMIT ? "is-over" : ""}>
                  {draftLength}/{REPLY_LIMIT} characters
                </small>
              </div>
            </form>
          )}
          {chat.canCancelBlockedOrder && (
            <div className="order-chat-utility-bar">
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => {
                  if (window.confirm("Cancel this buyer-blocked order, refund escrow and return the item to sale?"))
                    void submit("recover");
                }}
              >
                Cancel blocked order
              </Button>
            </div>
          )}
          {chat.opened && (
            <div className="order-chat-utility-bar">
              {!chat.contactBlocked && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    const member = chat.role === "buyer" ? "seller" : "buyer";
                    if (window.confirm(
                      `Permanently block this ${member}? You will no longer see each other's listings, profiles, or inbox conversations. You cannot undo this block. Your past orders stay in Orders.\n\nAny paid order awaiting handover where you bought from this member will be cancelled and refunded. Each item returns to sale, and you receive a 30-day Reliability Strike per cancelled order.`,
                    ))
                      void submit("block");
                  }}
                >
                  Block contact
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-expanded={reporting}
                onClick={() => setReporting(!reporting)}
              >
                Safety Report
              </Button>
            </div>
          )}
          {reporting && (
            <form
              className="order-chat-report-form seller-field-group"
              onSubmit={(event) => {
                event.preventDefault();
                void submit("report");
              }}
            >
              <label>
                Report category{" "}
                <select value={category} onChange={(event) => setCategory(event.target.value)}>
                  <option value="threat-or-harassment">Threat or harassment</option>
                  <option value="immediate-physical-danger">Immediate physical danger</option>
                </select>
              </label>
              <label>
                What happened?{" "}
                <textarea
                  required
                  maxLength={1000}
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                />
              </label>
              <p>Your report is private. Submitting it blocks contact with this member.</p>
              <Button disabled={busy || !description.trim()} type="submit">
                Submit Safety Report
              </Button>
            </form>
          )}
        </>
      )}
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
          onBlocked={() => setBuyers(current => current?.filter(row => row.buyerId !== buyer.buyerId) ?? null)}
          target={{ kind: "listing", id: listingId, buyerId: buyer.buyerId }}
        />
      ))}
    </div>
  );
}
