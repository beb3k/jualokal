import { expect, test } from "@playwright/test";
import { Timestamp } from "firebase-admin/firestore";
import { signIn } from "./emulator-member";

test("Admin release closes an incomplete handover case without awarding handover credit", async ({
  browser, context, page, baseURL,
}) => {
  const { db, uid: buyerId } = await signIn(context);
  const adminContext = await browser.newContext({ baseURL });
  try {
    const admin = await signIn(adminContext);
    await db.doc(`member_profiles/${admin.uid}`).update({ is_admin: true });
    const seller = db.collection("member_profiles").doc();
    const listing = db.collection("listings").doc();
    const order = db.collection("orders").doc();
    const now = Timestamp.now();
    const title = `Incomplete handover ${order.id}`;
    await seller.set({ member_id: seller.id, public_first_name: "Test", successful_handover_count: 2 });
    await listing.set({ seller_id: seller.id, status: "reserved", title });
    await order.set({
      listing_id: listing.id, buyer_id: buyerId, seller_id: seller.id,
      listing_snapshot: { title, price_idr: 90000, category: "Portable household goods", condition: "Good" },
      status: "handover_scheduled", escrow_status: "held", payment_method: "qris",
      buyer_handover_confirmed_at_ms: now.toMillis(), buyer_satisfied: true,
      meeting_number: 1, meeting_closed_at_ms: now.toMillis(), created_at: now, updated_at: now,
    });

    await page.goto("/dashboard");
    const opened = await page.evaluate(async (id) => {
      const path = "/src/utils/orders.ts";
      const { openIncompleteHandoverDispute } = await import(/* @vite-ignore */ path);
      return openIncompleteHandoverDispute({ data: { orderId: id, note: "Seller transfer was not confirmed." } });
    }, order.id);
    expect(opened).toMatchObject({ ok: true, order: { status: "under_review", escrowStatus: "held" } });

    const adminPage = await adminContext.newPage();
    await adminPage.goto("/admin");
    const result = await adminPage.evaluate(async (id) => {
      const path = "/src/utils/orders.ts";
      const { adminResolveDispute, listAdminDisputes, listOpenAdminDisputeCases } = await import(/* @vite-ignore */ path);
      const queue = await listAdminDisputes();
      const inQueue = queue.disputes.some((item: { orderId: string }) => item.orderId === id);
      const decision = { data: { orderId: id, decision: "release_seller", reason: "Review confirms the transfer." } };
      const first = await adminResolveDispute(decision);
      const retry = await adminResolveDispute(decision);
      const remaining = await listOpenAdminDisputeCases();
      return { inQueue, first, retry, stillOpen: remaining.cases.some((item: { orderId: string }) => item.orderId === id) };
    }, order.id);
    expect(result).toMatchObject({
      inQueue: true, first: { ok: true, escrowStatus: "released" }, retry: { ok: false }, stillOpen: false,
    });

    const settled = await order.get();
    expect(settled.get("settlement_history")).toHaveLength(1);
    expect(settled.get("confirmation_evidence")).toHaveLength(1);
    expect(settled.get("seller_handover_confirmed_at_ms")).toBeUndefined();
    expect(settled.get("handover_credited_at_ms")).toBeUndefined();
    expect(settled.get("completion_pause_intervals")[0].ended_at_ms).toEqual(expect.any(Number));
    expect((await db.doc(`dispute_cases/${order.id}`).get()).data()).toMatchObject({
      status: "resolved", escrow_status: "released",
    });
    expect((await seller.get()).get("successful_handover_count")).toBe(2);
    expect((await db.doc(`member_profiles/${buyerId}`).get()).get("successful_handover_count")).toBe(0);
  } finally {
    await adminContext.close();
  }
});
