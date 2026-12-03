import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Lock, MessageSquare, RefreshCw, Send } from "lucide-react";

import {
  isOrderChatReadOnly,
  PREDEFINED_ORDER_CHAT_MESSAGES,
  type OrderChatMessageItem,
  type OrderStatus,
} from "@/buyer-domain";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getOrderMessages, sendOrderMessage } from "@/utils/orders";

const POLL_INTERVAL_MS = 5_000;

function formatChatTime(timestampMs: number): string {
  try {
    return new Intl.DateTimeFormat("id-ID", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(timestampMs));
  } catch {
    return "";
  }
}

type OrderChatPanelProps = {
  orderId: string;
  currentUserRole: "buyer" | "seller";
  status: OrderStatus;
};

export function OrderChatPanel({
  orderId,
  currentUserRole,
  status,
}: OrderChatPanelProps) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<OrderChatMessageItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const readOnly = isOrderChatReadOnly(status);

  const fetchMessages = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const result = await getOrderMessages({ data: { orderId } });
        if (!result.ok) {
          if (!silent) setError(result.message);
          return;
        }
        setError(null);
        setMessages(result.messages);
      } catch {
        if (!silent) setError("Gagal memuat pesan chat.");
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [orderId],
  );

  useEffect(() => {
    if (!open) return;
    void fetchMessages(false);
    if (readOnly) return;

    const timer = window.setInterval(() => {
      void fetchMessages(true);
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [open, readOnly, fetchMessages]);

  useEffect(() => {
    if (!open) return;
    const node = listRef.current;
    if (node) {
      node.scrollTop = node.scrollHeight;
    }
  }, [open, messages.length]);

  async function dispatchMessage(text: string, isPredefined: boolean) {
    const trimmed = text.trim();
    if (!trimmed || readOnly || sending) return;
    setError(null);
    setSending(true);
    try {
      const result = await sendOrderMessage({
        data: { orderId, text: trimmed, isPredefined },
      });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setMessages((current) => [...current, result.message]);
      if (!isPredefined) setDraft("");
    } catch {
      setError("Pesan gagal dikirim. Coba lagi.");
    } finally {
      setSending(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void dispatchMessage(draft, false);
  }

  return (
    <div className="order-chat-wrapper">
      <div className="order-chat-toggle-row">
        <button
          aria-expanded={open}
          className="order-chat-toggle-btn"
          onClick={() => setOpen((current) => !current)}
          type="button"
        >
          <MessageSquare aria-hidden="true" className="size-4" />
          <span>
            {open
              ? "Tutup Chat Pesanan"
              : readOnly
                ? "Lihat Arsip Chat Pesanan"
                : "Buka Chat Pesanan"}
          </span>
          {readOnly ? <span className="order-chat-readonly-pill">Arsip</span> : null}
        </button>

        {open ? (
          <button
            className="seller-copy-btn"
            disabled={loading}
            onClick={() => void fetchMessages(false)}
            type="button"
          >
            <RefreshCw aria-hidden="true" className="seller-inline-icon" />
            {loading ? "Memuat…" : "Refresh Chat"}
          </button>
        ) : null}
      </div>

      {open ? (
        <div className="order-chat-box">
          <div className="order-chat-messages" ref={listRef} role="log">
            {loading && messages.length === 0 ? (
              <p className="order-chat-empty">Memuat riwayat chat…</p>
            ) : messages.length === 0 ? (
              <p className="order-chat-empty">
                {readOnly
                  ? "Tidak ada riwayat pesan pada pesanan ini."
                  : "Belum ada pesan. Gunakan pesan cepat atau ketik pesan untuk koordinasi COD di sini."}
              </p>
            ) : (
              messages.map((msg) => {
                const isMine = msg.senderRole === currentUserRole;
                return (
                  <div
                    className={
                      isMine ? "order-chat-bubble is-mine" : "order-chat-bubble is-theirs"
                    }
                    key={msg.id}
                  >
                    <div className="order-chat-bubble-meta">
                      <strong>
                        {isMine ? "Anda" : msg.senderName} (
                        {msg.senderRole === "seller" ? "Seller" : "Buyer"})
                      </strong>
                      <span>{formatChatTime(msg.createdAtMs)} WIB</span>
                    </div>
                    <p>{msg.text}</p>
                    {msg.isPredefined ? (
                      <span className="order-chat-quick-tag">Pesan cepat</span>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>

          {error ? (
            <p className="seller-feedback-error" role="alert">
              {error}
            </p>
          ) : null}

          {readOnly ? (
            <div className="order-chat-archive-note">
              <Lock aria-hidden="true" className="seller-inline-icon" />
              <span>
                Pesanan sudah selesai/refund. Riwayat chat disimpan sebagai arsip (hanya baca).
              </span>
            </div>
          ) : (
            <div className="order-chat-composer">
              <div className="order-chat-predefined" role="group" aria-label="Pesan cepat COD">
                {PREDEFINED_ORDER_CHAT_MESSAGES.map((quickText) => (
                  <button
                    className="order-chat-quick-btn"
                    disabled={sending}
                    key={quickText}
                    onClick={() => void dispatchMessage(quickText, true)}
                    type="button"
                  >
                    {quickText}
                  </button>
                ))}
              </div>

              <form className="order-chat-form" onSubmit={handleSubmit}>
                <Input
                  aria-label="Ketik pesan chat pesanan"
                  disabled={sending}
                  maxLength={500}
                  onChange={(event) => setDraft(event.target.value)}
                  placeholder="Ketik pesan koordinasi COD…"
                  value={draft}
                />
                <Button disabled={sending || draft.trim() === ""} type="submit">
                  <Send aria-hidden="true" className="size-4" />
                  Kirim
                </Button>
              </form>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
