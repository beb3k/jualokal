import { createHash, randomUUID } from "node:crypto";
import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { chatPrompts, legacyHandoverStart, sellerReply, type ChatTarget, type ChatView } from "@/chat";
import { blockedMemberIds, contactBlockRef, cancelBuyerBlockedHandovers, pendingHandover } from "./contact-block.server";
import { isActiveOrderStatus, normalizeOrderStatus } from "@/buyer-domain";
import {
  getAdminFirestore,
  memberProfileRef,
  marketplaceOrdersCollection,
  orderMessagesCollection,
  sellerListingsCollection,
  type MarketplaceOrderDocument,
} from "./firebase.server";
import { appendOpenPauseInterval } from "./order-lifecycle.server";
import { getSessionUser } from "./session.server";

const unavailable = "This conversation is unavailable.";

function key(...parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

async function memberId() {
  const user = await getSessionUser();
  if (!user) throw new Error("Sign in to use chat.");
  return user.id;
}

async function resolveChat(tx: Transaction, target: ChatTarget, uid: string) {
  const db = getAdminFirestore();
  const orderChat = target.kind === "order";
  const subject = orderChat
    ? marketplaceOrdersCollection().doc(target.id)
    : sellerListingsCollection().doc(target.id);
  const data = (await tx.get(subject)).data();
  if (!data || typeof data.seller_id !== "string") throw new Error(unavailable);
  const sellerId: string = data.seller_id;
  const role = uid === sellerId ? "seller" : "buyer";
  const buyerId: string = orderChat ? data.buyer_id : (target.buyerId ?? uid);
  if (!buyerId || buyerId === sellerId || (role === "buyer" && buyerId !== uid))
    throw new Error(unavailable);

  const thread = db
    .collection("chat_threads")
    .doc(orderChat ? "order_" + target.id : key("listing", target.id, buyerId));
  const block = contactBlockRef(buyerId, sellerId);
  const [threadDoc, blocked, buyer, seller] = await tx.getAll(
    thread,
    block,
    memberProfileRef(buyerId),
    memberProfileRef(sellerId),
  );
  if (!(role === "buyer" ? buyer : seller).exists) throw new Error(unavailable);
  if (
    threadDoc.exists &&
    (threadDoc.get("buyer_id") !== buyerId || threadDoc.get("seller_id") !== sellerId)
  )
    throw new Error(unavailable);
  const opened = orderChat || threadDoc.exists;
  const active = orderChat
    ? data.escrow_status === "held" && isActiveOrderStatus(data.status)
    : data.status === "active";
  if (!opened && (role === "seller" || !active)) throw new Error(unavailable);
  const contactBlocked = blocked.get("active") === true;
  const readOnly =
    !active ||
    contactBlocked ||
    !buyer.exists ||
    !seller.exists ||
    buyer.get("is_restricted") === true ||
    seller.get("is_restricted") === true;
  const handoverAt: number | null =
    orderChat && data.handover_time
      ? (data.handover_start_ms ??
        (data.accepted_at ? legacyHandoverStart(data.handover_time, data.accepted_at.toMillis()) : 0))
      : null;
  const sender = role === "buyer" ? buyer : seller;
  const senderName =
    [sender.get("public_first_name"), sender.get("public_last_initial")].filter(Boolean).join(" ") ||
    "Member";
  return {
    role: role as "buyer" | "seller",
    unread: threadDoc.get(role + "_unread") as boolean | undefined,
    thread,
    block,
    opened,
    readOnly,
    contactBlocked,
    safetyBlocked: Boolean(blocked.get("reporters")?.length),
    canCancelBlockedOrder: orderChat && role === "seller" && contactBlocked && pendingHandover(data) &&
      blocked.get("blocked_by")?.includes(buyerId) === true && !blocked.get("reporters")?.length,
    buyerId,
    sellerId,
    senderName,
    handoverAt,
    title: orderChat ? data.listing_snapshot?.title : data.title,
    messages: orderChat ? orderMessagesCollection(target.id) : thread.collection("chat_messages"),
  };
}

export async function readChat(target: ChatTarget): Promise<ChatView> {
  const uid = await memberId();
  return getAdminFirestore().runTransaction(async (tx) => {
    const chat = await resolveChat(tx, target, uid);
    const rows = chat.opened ? (await tx.get(chat.messages.orderBy("created_at"))).docs : [];
    const latest = rows.at(-1);
    if (latest && (chat.unread === true || (chat.unread === undefined && latest.get("sender_id") !== uid))) {
      // The message read and receipt share a transaction so a later delivery stays unread.
      tx.set(chat.thread, {
        kind: target.kind, subject_id: target.id, title: chat.title ?? "Listing",
        buyer_id: chat.buyerId, seller_id: chat.sellerId,
        last_message_text: latest.get("text"), last_sender_id: latest.get("sender_id"),
        updated_at: latest.get("created_at"), [chat.role + "_unread"]: false,
      }, { merge: true });
    }
    return {
      opened: chat.opened,
      role: chat.role,
      readOnly: chat.readOnly,
      contactBlocked: chat.contactBlocked,
      canCancelBlockedOrder: chat.canCancelBlockedOrder,
      handoverAt: chat.handoverAt,
      messages: rows.map((row) => ({
        id: row.id,
        role: row.get("sender_role") === "seller" ? "seller" : "buyer",
        senderName: row.get("sender_name") ?? "Member",
        text: row.get("text"),
        sentAt: row.get("created_at").toMillis(),
      })),
    };
  });
}

export async function writeChat(target: ChatTarget, message: { promptId: string } | { text: string }) {
  const uid = await memberId();
  await getAdminFirestore().runTransaction(async (tx) => {
    const chat = await resolveChat(tx, target, uid);
    if (chat.readOnly) throw new Error("This conversation is read-only.");
    let text: string;
    if (chat.role === "buyer") {
      if (!("promptId" in message)) throw new Error("Choose a preset question.");
      const prompt = chatPrompts(target.kind, chat.handoverAt, Date.now()).find(
        (option) => option.id === message.promptId,
      );
      if (!prompt) throw new Error("That prompt is unavailable.");
      text = prompt.text;
    } else {
      if (!chat.opened || !("text" in message)) throw new Error("Reply inside an open conversation.");
      text = sellerReply(message.text);
    }
    const stamp = FieldValue.serverTimestamp();
    tx.set(
      chat.thread,
      {
        kind: target.kind,
        subject_id: target.id,
        title: chat.title ?? "Listing",
        buyer_id: chat.buyerId,
        seller_id: chat.sellerId,
        last_message_text: text,
        last_sender_id: uid,
        [chat.role === "buyer" ? "seller_unread" : "buyer_unread"]: true,
        updated_at: stamp,
      },
      { merge: true },
    );
    tx.create(chat.messages.doc(), {
      sender_id: uid,
      sender_name: chat.senderName,
      sender_role: chat.role,
      text,
      is_predefined: chat.role === "buyer",
      created_at: stamp,
      ...("promptId" in message ? { prompt_id: message.promptId } : {}),
      ...(target.kind === "order" ? { order_id: target.id } : {}),
    });
  });
}

export async function listingQuestions(id: string) {
  const uid = await memberId();
  const listing = await sellerListingsCollection().doc(id).get();
  if (listing.get("seller_id") !== uid) throw new Error(unavailable);
  const threads = await getAdminFirestore()
    .collection("chat_threads")
    .where("seller_id", "==", uid)
    .where("subject_id", "==", id)
    .where("kind", "==", "listing")
    .get();
  const buyers = threads.docs.map(doc => doc.get("buyer_id") as string);
  const blocked = await blockedMemberIds(uid, buyers);
  const entries = await Promise.all(
    buyers.filter(id => !blocked.has(id)).map(async buyerId => {
      const buyer = await memberProfileRef(buyerId).get();
      return {
        buyerId,
        name:
          [buyer.get("public_first_name"), buyer.get("public_last_initial")].filter(Boolean).join(" ") ||
          "Member",
      };
    }),
  );
  return entries;
}

export async function stopContact(
  target: ChatTarget,
  report: { category: string; description: string } | null,
) {
  const uid = await memberId();
  const db = getAdminFirestore();
  return db.runTransaction(async (tx) => {
    const chat = await resolveChat(tx, target, uid);
    if (!chat.opened) throw new Error(unavailable);
    // A manual block acts on purchases made by the blocker, even from a listing conversation.
    const cancelled = report || chat.safetyBlocked ? 0 : await cancelBuyerBlockedHandovers(
      tx, uid, uid === chat.buyerId ? chat.sellerId : chat.buyerId,
    );
    if (report) {
      const reportId = key(chat.block.id, uid, target.kind, target.id);
      const reportRef = db.collection("safety_reports").doc(reportId);
      const immediateDanger = report.category === "immediate-physical-danger";
      const nowMs = Date.now();
      const stamp = FieldValue.serverTimestamp();
      const [existingReportSnap, orderSnap, buyerOrdersSnap, sellerOrdersSnap] =
        await Promise.all([
          tx.get(reportRef),
          immediateDanger && target.kind === "order"
            ? tx.get(marketplaceOrdersCollection().doc(target.id))
            : Promise.resolve(null),
          immediateDanger && target.kind === "listing"
            ? tx.get(
                marketplaceOrdersCollection()
                  .where("buyer_id", "==", chat.buyerId)
                  .where("seller_id", "==", chat.sellerId)
                  .where("escrow_status", "==", "held"),
              )
            : Promise.resolve(null),
          immediateDanger && target.kind === "listing"
            ? tx.get(
                marketplaceOrdersCollection()
                  .where("buyer_id", "==", chat.sellerId)
                  .where("seller_id", "==", chat.buyerId)
                  .where("escrow_status", "==", "held"),
              )
            : Promise.resolve(null),
        ]);

      let safetyHoldApplied = false;
      if (immediateDanger && !existingReportSnap.exists) {
        const orderDocs = orderSnap?.exists
          ? [orderSnap]
          : [...(buyerOrdersSnap?.docs ?? []), ...(sellerOrdersSnap?.docs ?? [])];
        for (const doc of orderDocs) {
          const raw = doc.data() as Partial<MarketplaceOrderDocument>;
          const status = normalizeOrderStatus(raw.status);
          if (raw.escrow_status === "held" && isActiveOrderStatus(status)) {
            safetyHoldApplied = true;
            const nextStatus =
              status === "awaiting_seller" || status === "handover_scheduled"
                ? "under_review"
                : status;
            const baseHistory = Array.isArray(raw.settlement_history)
              ? raw.settlement_history
              : [];
            tx.update(doc.ref, {
              safety_hold: true,
              safety_hold_active: true,
              safety_hold_previous_status: raw.safety_hold_previous_status ?? status,
              completion_pause_intervals: appendOpenPauseInterval(raw.completion_pause_intervals, "safety_hold", nowMs),
              safety_report_id: reportId,
              escrow_status: "held",
              status: nextStatus,
              settlement_history: [
                ...baseHistory,
                {
                  eventId: `evt_${randomUUID().slice(0, 12)}`,
                  status: "safety_hold",
                  midtransTransactionStatus: "settlement",
                  source: "server_safety_hold",
                  note: "Safety Hold aktif karena laporan bahaya mendesak; Escrow ditahan dan kontak diblokir.",
                  atMs: nowMs,
                },
              ],
              updated_at: stamp,
            });
          }
        }
      }

      if (!existingReportSnap.exists) {
        tx.create(reportRef, {
          ...report,
          reporter_id: uid,
          reported_member_id: uid === chat.sellerId ? chat.buyerId : chat.sellerId,
          order_id: target.kind === "order" ? target.id : null,
          subject_id: target.id,
          kind: target.kind,
          pair_id: chat.block.id,
          credible_immediate_danger: immediateDanger,
          safety_hold_applied: safetyHoldApplied,
          status: "pending",
          review: null,
          appeal: null,
          created_at_ms: nowMs,
          created_at: stamp,
          updated_at: stamp,
        });
      }
    }
    tx.set(
      chat.block,
      {
        active: true,
        [report ? "reporters" : "blocked_by"]: FieldValue.arrayUnion(uid),
        updated_at: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
    return cancelled;
  });
}


export async function recoverBlockedOrder(target: ChatTarget) {
  const uid = await memberId();
  return getAdminFirestore().runTransaction(async tx => {
    const chat = await resolveChat(tx, target, uid);
    if (!chat.canCancelBlockedOrder) throw new Error("This order cannot be cancelled for a buyer block.");
    return cancelBuyerBlockedHandovers(tx, chat.buyerId, chat.sellerId, target.id);
  });
}
