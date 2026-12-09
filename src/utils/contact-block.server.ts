import { createHash } from "node:crypto";
import { FieldValue, type DocumentData, type Transaction } from "firebase-admin/firestore";
import { STRIKE_DURATION_MS, SUSPENSION_DURATION_MS } from "@/trust";
import { getAdminFirestore, marketplaceOrdersCollection, memberProfileRef, sellerListingsCollection } from "./firebase.server";

export function contactBlockRef(first: string, second: string) {
  const key = createHash("sha256").update(JSON.stringify([first, second].sort())).digest("hex");
  return getAdminFirestore().collection("contact_blocks").doc(key);
}

export async function blockedMemberIds(viewerId: string, counterpartIds: Iterable<string>) {
  const ids = Array.from(new Set(counterpartIds));
  if (ids.length === 0) return new Set<string>();
  const refs = ids.map(id => contactBlockRef(viewerId, id));
  const blocks = await getAdminFirestore().getAll(...refs, { fieldMask: ["active"] });
  return new Set(ids.filter((_, index) => blocks[index].get("active") === true));
}

export function pendingHandover(order: DocumentData) {
  return order.escrow_status === "held" &&
    !order.safety_hold_active && !order.safety_hold &&
    ["awaiting_seller", "schedule_proposed", "handover_scheduled", "scheduled"].includes(order.status);
}

export async function cancelBuyerBlockedHandovers(tx: Transaction, buyerId: string, sellerId: string, orderId?: string) {
  const snapshot = await tx.get(
    marketplaceOrdersCollection()
      .where("buyer_id", "==", buyerId)
      .where("seller_id", "==", sellerId)
      .where("escrow_status", "==", "held")
      .select("listing_id", "status", "escrow_status", "safety_hold_active", "safety_hold"),
  );
  const pending = snapshot.docs.filter(order => (!orderId || order.id === orderId) && pendingHandover(order.data()));
  if (!pending.length) return 0;

  const buyerRef = memberProfileRef(buyerId);
  const buyer = await tx.get(buyerRef);
  const listings = await tx.getAll(
    ...pending.map(order => sellerListingsCollection().doc(order.get("listing_id"))),
    { fieldMask: ["seller_id", "status"] },
  );
  const now = Date.now();
  const stamp = FieldValue.serverTimestamp();
  const strikeExpiry = now + STRIKE_DURATION_MS;
  const repeated = pending.length > 1 || (buyer.get("buyer_strike_expires_ms") ?? 0) > now;
  for (const order of pending) {
    // The settled order is also the private strike record. Retries cannot issue it twice.
    tx.update(order.ref, {
      status: "cancelled", escrow_status: "refunded", cancellation_reason: "buyer_contact_block",
      resolved_at: stamp, updated_at: stamp, strike_expires_ms: strikeExpiry,
      handover_point: null, handover_point_source: null, handover_point_kind: null, handover_point_public_well_lit: false, front_gate_opt_in: false,
      handover_address: null, handover_landmark: null, handover_time: null, handover_start_ms: null, handover_end_ms: null,
      schedule_proposal: null, pending_adjustment: null, agreed_schedule: null, reschedule_request: null,
    });
  }
  for (const listing of listings) {
    if (listing.get("seller_id") === sellerId && listing.get("status") === "reserved") {
      tx.update(listing.ref, { status: "active", revision: FieldValue.increment(1), updated_at: stamp });
    }
  }
  tx.update(memberProfileRef(sellerId), { listing_capacity_updated_at: stamp });
  tx.update(buyerRef, {
    buyer_tier: "verified_buyer", buyer_strike_expires_ms: strikeExpiry, updated_at: stamp,
    ...(repeated ? { trade_suspended_until_ms: Math.max(buyer.get("trade_suspended_until_ms") ?? 0, now + SUSPENSION_DURATION_MS) } : {}),
  });
  return pending.length;
}
