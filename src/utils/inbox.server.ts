import type { DocumentSnapshot, QueryDocumentSnapshot } from "firebase-admin/firestore";
import type { ChatTarget, InboxThread } from "@/chat";
import {
  formatOrderStatusLabel,
  getBuyerTierLabel,
  isActiveOrderStatus,
  normalizeOrderStatus,
} from "@/buyer-domain";
import { photoUrl } from "@/photo-domain";
import { getSellerTierLabel, normalizeSellerTier } from "@/seller-domain";
import {
  getAdminFirestore,
  marketplaceOrdersCollection,
  memberProfileRef,
  orderMessagesCollection,
  sellerListingsCollection,
} from "./firebase.server";
import { blockedMemberIds } from "./contact-block.server";
import { getSessionUser } from "./session.server";

type Subject = {
  target: ChatTarget;
  title: string;
  buyerId: string;
  sellerId: string;
  createdAt: number;
  thumbnailUrl: string | null;
  orderStatusLabel: string | null;
  priceIdr: number | null;
  thread?: QueryDocumentSnapshot;
};

function resolveFirstPhotoUrl(photoIds: unknown, fallbackDataUrl: unknown): string | null {
  if (Array.isArray(photoIds) && typeof photoIds[0] === "string" && photoIds[0].trim()) {
    return photoUrl(photoIds[0]);
  }
  if (typeof fallbackDataUrl === "string" && fallbackDataUrl.trim()) {
    return fallbackDataUrl;
  }
  return null;
}

async function activeInbox() {
  const user = await getSessionUser();
  if (!user) throw new Error("Sign in to open Messages.");
  const viewer = await memberProfileRef(user.id).get();
  if (!viewer.exists || viewer.get("is_restricted")) throw new Error("Messages are unavailable.");

  const db = getAdminFirestore();
  const chats = db.collection("chat_threads");
  const orders = marketplaceOrdersCollection();
  const [buyerChats, sellerChats, purchases, sales] = await Promise.all([
    chats.where("buyer_id", "==", user.id).get(),
    chats.where("seller_id", "==", user.id).get(),
    orders
      .where("buyer_id", "==", user.id)
      .where("escrow_status", "==", "held")
      .select(
        "buyer_id",
        "seller_id",
        "status",
        "listing_snapshot.title",
        "listing_snapshot.photo_ids",
        "listing_snapshot.photo_data_url",
        "listing_snapshot.price_idr",
        "created_at",
      )
      .get(),
    orders
      .where("seller_id", "==", user.id)
      .where("escrow_status", "==", "held")
      .select(
        "buyer_id",
        "seller_id",
        "status",
        "listing_snapshot.title",
        "listing_snapshot.photo_ids",
        "listing_snapshot.photo_data_url",
        "listing_snapshot.price_idr",
        "created_at",
      )
      .get(),
  ]);

  const threads = new Map([...buyerChats.docs, ...sellerChats.docs].map((doc) => [doc.id, doc]));
  const listingThreads = [...threads.values()].filter((doc) => doc.get("kind") === "listing");
  const listingIds = new Set<string>(listingThreads.map((doc) => doc.get("subject_id")));
  const listings = listingIds.size
    ? await db.getAll(...Array.from(listingIds, (id) => sellerListingsCollection().doc(id)), {
        fieldMask: [
          "seller_id",
          "status",
          "title",
          "photo_ids",
          "photo_data_url",
          "price_idr",
          "created_at",
        ],
      })
    : [];
  const byListing = new Map(listings.map((doc) => [doc.id, doc]));
  const subjects: Subject[] = [];
  for (const thread of listingThreads) {
    const listing = byListing.get(thread.get("subject_id"));
    if (listing?.get("status") !== "active" || listing.get("seller_id") !== thread.get("seller_id"))
      continue;
    const buyerId: string = thread.get("buyer_id");
    const rawPrice = listing.get("price_idr");
    subjects.push({
      thread,
      title: listing.get("title"),
      buyerId,
      sellerId: thread.get("seller_id"),
      target: { kind: "listing", id: listing.id, buyerId },
      createdAt: listing.get("created_at")?.toMillis() ?? 0,
      thumbnailUrl: resolveFirstPhotoUrl(
        listing.get("photo_ids"),
        listing.get("photo_data_url"),
      ),
      orderStatusLabel: null,
      priceIdr: typeof rawPrice === "number" && Number.isFinite(rawPrice) ? rawPrice : null,
    });
  }
  // Paid orders created before chat_threads existed still have a private conversation.
  for (const order of [...purchases.docs, ...sales.docs]) {
    if (!isActiveOrderStatus(order.get("status"))) continue;
    const thread = threads.get("order_" + order.id);
    const buyerId: string = order.get("buyer_id");
    const sellerId: string = order.get("seller_id");
    if (thread && (thread.get("buyer_id") !== buyerId || thread.get("seller_id") !== sellerId)) continue;
    const rawPrice = order.get("listing_snapshot.price_idr");
    subjects.push({
      thread,
      target: { kind: "order", id: order.id },
      buyerId,
      sellerId,
      title: order.get("listing_snapshot.title"),
      createdAt: order.get("created_at")?.toMillis() ?? 0,
      thumbnailUrl: resolveFirstPhotoUrl(
        order.get("listing_snapshot.photo_ids"),
        order.get("listing_snapshot.photo_data_url"),
      ),
      orderStatusLabel: formatOrderStatusLabel(normalizeOrderStatus(order.get("status"))),
      priceIdr: typeof rawPrice === "number" && Number.isFinite(rawPrice) ? rawPrice : null,
    });
  }

  const otherId = (s: Subject) => s.buyerId === user.id ? s.sellerId : s.buyerId;
  const blocked = await blockedMemberIds(user.id, subjects.map(otherId));
  return {
    subjects: subjects.filter(subject => !blocked.has(otherId(subject))),
    uid: user.id,
    viewerVerified: viewer.get("identity_verification_status") === "simulated_verified",
  };
}

function unreadFlag(subject: Subject, uid: string): boolean | undefined {
  return subject.thread?.get(subject.buyerId === uid ? "buyer_unread" : "seller_unread");
}

async function messageSummary(subject: Subject, uid: string) {
  const { thread, target } = subject;
  let preview: string | null | undefined = thread?.get("last_message_text");
  let sender: string | undefined = thread?.get("last_sender_id");
  let timestamp: number = thread?.get("updated_at")?.toMillis() ?? subject.createdAt;
  if (preview === undefined) {
    const messages =
      target.kind === "order"
        ? orderMessagesCollection(target.id)
        : thread!.ref.collection("chat_messages");
    const latest: DocumentSnapshot | undefined = (
      await messages
        .orderBy("created_at", "desc")
        .limit(1)
        .select("text", "sender_id", "created_at")
        .get()
    ).docs[0];
    preview = latest?.get("text") ?? null;
    sender = latest?.get("sender_id");
    timestamp = latest?.get("created_at")?.toMillis() ?? timestamp;
  }
  const unread = unreadFlag(subject, uid) ?? Boolean(sender && sender !== uid);
  const lastMessageDirection: "incoming" | "outgoing" | null = sender
    ? sender === uid
      ? "outgoing"
      : "incoming"
    : null;
  return { preview: preview ?? null, timestamp, unread, lastMessageDirection };
}

export async function countUnreadConversations() {
  const { subjects, uid } = await activeInbox();
  const flags = await Promise.all(subjects.map(async (subject) =>
    unreadFlag(subject, uid) ?? (await messageSummary(subject, uid)).unread
  ));
  return flags.filter(Boolean).length;
}

export async function loadInbox(): Promise<InboxThread[]> {
  const { subjects, uid, viewerVerified } = await activeInbox();
  const otherId = (subject: Subject) =>
    subject.buyerId === uid ? subject.sellerId : subject.buyerId;
  const ids = new Set(subjects.map(otherId));
  if (!ids.size) return [];
  const profiles = await getAdminFirestore().getAll(...Array.from(ids, memberProfileRef), {
    fieldMask: ["public_first_name", "public_last_initial", "member_tier", "buyer_tier", "identity_verification_status", "is_restricted"],
  });
  const members = new Map(profiles.map((doc) => [doc.id, doc]));
  const rows = await Promise.all(
    subjects.map(async (subject) => {
      const { thread, target } = subject;
      const profile = members.get(otherId(subject));
      const { preview, timestamp, unread, lastMessageDirection } = await messageSummary(subject, uid);
      const showBuyerTier = viewerVerified && subject.sellerId === uid &&
        profile?.get("identity_verification_status") === "simulated_verified" && !profile.get("is_restricted");
      return {
        id: thread?.id ?? "order_" + target.id,
        target,
        title: subject.title,
        memberName:
          [profile?.get("public_first_name"), profile?.get("public_last_initial")]
            .filter(Boolean)
            .join(" ") || "Member",
        memberTier: getSellerTierLabel(normalizeSellerTier(profile?.get("member_tier"))),
        buyerTier: showBuyerTier ? getBuyerTierLabel(profile.get("buyer_tier")) : null,
        preview,
        timestamp,
        unread,
        lastMessageDirection,
        thumbnailUrl: subject.thumbnailUrl,
        orderStatusLabel: subject.orderStatusLabel,
        priceIdr: subject.priceIdr,
      };
    }),
  );
  return rows.sort(
    (a, b) =>
      Number(b.preview !== null) - Number(a.preview !== null) ||
      b.timestamp - a.timestamp ||
      a.id.localeCompare(b.id),
  );
}
