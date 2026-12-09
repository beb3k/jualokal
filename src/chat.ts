import { HANDOVER_RESCHEDULE_CUTOFF_MS } from "./handover-schedule";

export const LISTING_PROMPTS = [
  { id: "defects", text: "Are there any defects that are not in the listing?" },
  { id: "measurements", text: "What are the exact size and measurements?" },
  { id: "accessories", text: "Which parts and accessories are included?" },
  { id: "usage", text: "How long have you used this item?" },
  { id: "handover-availability", text: "When are you usually available for handover?" },
] as const;

export const ORDER_PROMPTS = [
  { id: "on-my-way", text: "I'm on my way to the handover point." },
  { id: "arrived", text: "I have arrived at the handover point." },
  { id: "late", text: "I'm running late." },
  { id: "nearby", text: "Where exactly near the spot are you standing?" },
  { id: "adjust-time", text: "Could we adjust the handover time?" },
] as const;

export const REPLY_LIMIT = 150;
export const ADJUSTMENT_CUTOFF_MS = HANDOVER_RESCHEDULE_CUTOFF_MS;
export type ChatTarget = { kind: "listing" | "order"; id: string; buyerId?: string };
export type InboxThread = {
  id: string;
  target: ChatTarget;
  title: string;
  memberName: string;
  memberTier: string;
  buyerTier: string | null;
  preview: string | null;
  timestamp: number;
  unread: boolean;
  lastMessageDirection?: "incoming" | "outgoing" | null;
  thumbnailUrl?: string | null;
  orderStatusLabel?: string | null;
  priceIdr?: number | null;
};
export type ChatMessage = {
  id: string;
  senderName: string;
  role: "seller" | "buyer";
  text: string;
  sentAt: number;
};
export type ChatView = {
  opened: boolean;
  readOnly: boolean;
  contactBlocked: boolean;
  canCancelBlockedOrder: boolean;
  role: "buyer" | "seller";
  handoverAt: number | null;
  messages: ChatMessage[];
};

export function chatPrompts(kind: ChatTarget["kind"], handoverAt: number | null, now: number) {
  if (kind === "listing") return LISTING_PROMPTS;
  if (handoverAt === null || handoverAt - now > ADJUSTMENT_CUTOFF_MS) return ORDER_PROMPTS;
  return ORDER_PROMPTS.filter((prompt) => prompt.id !== "adjust-time");
}

export function wibDate(at: number) {
  return new Date(at + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

// Older orders stored only a clock time. Use its first occurrence after acceptance in Bandung.
export function legacyHandoverStart(time: string, acceptedAt: number) {
  const sameDay = Date.parse(wibDate(acceptedAt) + "T" + time + ":00+07:00");
  return sameDay >= acceptedAt ? sameDay : sameDay + 24 * 60 * 60 * 1000;
}

export function sellerReply(input: string) {
  const text = input.trim();
  if (!text || text.length > REPLY_LIMIT * 2 || Array.from(text).length > REPLY_LIMIT)
    throw new Error("Write a reply of 1 to 150 characters.");
  const normalized = text.normalize("NFKC").replace(/[\u200b-\u200f\ufeff]/gu, "");
  const externalLink =
    /(?:[a-z][a-z0-9+.-]*:\/\/|www\.|(?:[\p{L}\d-]+\.)+(?:[a-z]{2,63}|xn--[\w-]+)\b|(?:\d{1,3}\.){3}\d{1,3})/iu;
  const contact =
    /@[\p{L}\d_]|(?:\b(?:whats\s*app|telegram|instagram|facebook|tiktok|wechat|snapchat)\b|\b(?:wa|ig|fb|line)\s*[:@])/iu;
  const account =
    /(?:\+?\d[\s()./-]*){7,}|\b(?:bank|rekening|rek|account|iban|bca|bni|bri|mandiri)\b[\s\w:#.-]{0,20}\d{3}/iu;
  if (externalLink.test(normalized) || contact.test(normalized) || account.test(normalized)) {
    throw new Error(
      "Keep contact and payment in Jualokal. Remove phone numbers, social handles, links, and bank details.",
    );
  }
  return text;
}
