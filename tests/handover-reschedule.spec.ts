import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { getAuth } from "firebase-admin/auth";
import { Timestamp } from "firebase-admin/firestore";
import { signIn } from "./emulator-member";
import { ADJUSTMENT_CUTOFF_MS, chatPrompts } from "../src/chat";
import {
  formatWibDate,
  HANDOVER_RESCHEDULE_CUTOFF_MS,
  isWithinRescheduleCutoff,
  parseHandoverWindow,
  validateHandoverRescheduleApproval,
  validateHandoverRescheduleRequest,
} from "../src/handover-schedule";
import { offsetPoint } from "../src/map-points";

const HOME_ANCHOR = { lat: -6.914744, lng: 107.60981 };
const PUBLIC_MARKER = { lat: -6.9172, lng: 107.6124 };

async function stubExternalMapRequests(page: Page) {
  await page.route("https://tile.openstreetmap.org/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZcAAAAASUVORK5CYII=",
        "base64",
      ),
    }),
  );
}

async function openOrders(page: Page) {
  await page.goto("/dashboard", { waitUntil: "load" });
  const ordersBtn = page.getByRole("button", { name: /^Orders/ });
  if (!(await ordersBtn.isVisible().catch(() => false))) {
    await page.waitForTimeout(1000);
    if (!(await ordersBtn.isVisible().catch(() => false))) {
      await page.reload({ waitUntil: "load" });
    }
  }
  await expect(ordersBtn).toBeVisible({ timeout: 15_000 });
  await expect(async () => {
    if (await ordersBtn.isVisible()) {
      await ordersBtn.click();
    }
    await expect(page.getByRole("heading", { name: /^Orders \(/ })).toBeVisible({
      timeout: 2000,
    });
  }).toPass({ timeout: 15_000 });
}

test("order reschedule and predefined chat share the exact strictly-over-12-hour cutoff", () => {
  expect(ADJUSTMENT_CUTOFF_MS).toBe(HANDOVER_RESCHEDULE_CUTOFF_MS);
  expect(HANDOVER_RESCHEDULE_CUTOFF_MS).toBe(12 * 60 * 60 * 1000);

  const checkoutMs = Date.parse("2026-12-06T08:00:00+07:00");
  const currentParsed = parseHandoverWindow(
    { date: "2026-12-08", startTime: "14:00" },
    checkoutMs,
    checkoutMs + 1000,
  );
  expect(currentParsed.ok).toBe(true);
  if (!currentParsed.ok) return;
  const currentWindow = currentParsed.window;

  const justBeforeCutoff = currentWindow.startMs - HANDOVER_RESCHEDULE_CUTOFF_MS - 1;
  const exactly12Hours = currentWindow.startMs - HANDOVER_RESCHEDULE_CUTOFF_MS;
  const inside12Hours = currentWindow.startMs - HANDOVER_RESCHEDULE_CUTOFF_MS + 1;

  // Strictly more than 12 hours: allowed in BOTH order and Predefined Chat.
  expect(isWithinRescheduleCutoff(currentWindow.startMs, justBeforeCutoff)).toBe(true);
  expect(
    chatPrompts("order", currentWindow.startMs, justBeforeCutoff).some(
      (p) => p.id === "adjust-time",
    ),
  ).toBe(true);
  expect(
    validateHandoverRescheduleRequest({
      checkoutMs,
      nowMs: justBeforeCutoff,
      currentWindow,
      existingReschedule: null,
      buyerTier: "verified",
      pointKind: "public",
      publicAndWellLit: true,
      frontGateOptIn: false,
      requestedWindow: { date: "2026-12-09", startTime: "16:00" },
    }).ok,
  ).toBe(true);

  // Exactly 12 hours before agreed start: TOO LATE in BOTH order and Predefined Chat.
  expect(isWithinRescheduleCutoff(currentWindow.startMs, exactly12Hours)).toBe(false);
  expect(
    chatPrompts("order", currentWindow.startMs, exactly12Hours).some(
      (p) => p.id === "adjust-time",
    ),
  ).toBe(false);
  const atExact12h = validateHandoverRescheduleRequest({
    checkoutMs,
    nowMs: exactly12Hours,
    currentWindow,
    existingReschedule: null,
    buyerTier: "verified",
    pointKind: "public",
    publicAndWellLit: true,
    frontGateOptIn: false,
    requestedWindow: { date: "2026-12-09", startTime: "16:00" },
  });
  expect(atExact12h.ok).toBe(false);
  if (!atExact12h.ok) {
    expect(atExact12h.message).toContain("strictly more than 12 hours");
  }

  // Less than 12 hours before agreed start: rejected in BOTH.
  expect(isWithinRescheduleCutoff(currentWindow.startMs, inside12Hours)).toBe(false);
  expect(
    chatPrompts("order", currentWindow.startMs, inside12Hours).some(
      (p) => p.id === "adjust-time",
    ),
  ).toBe(false);
});

test("validateHandoverRescheduleRequest enforces one request per order, idempotent retries, place/time rules, and original 7-day allowance", () => {
  const checkoutMs = Date.parse("2026-12-06T10:00:00+07:00");
  const nowMs = Date.parse("2026-12-06T12:00:00+07:00");
  const currentParsed = parseHandoverWindow(
    { date: "2026-12-08", startTime: "10:00" },
    checkoutMs,
    nowMs,
  );
  expect(currentParsed.ok).toBe(true);
  if (!currentParsed.ok) return;
  const currentWindow = currentParsed.window;

  // Rejects requesting the exact same window as the current appointment.
  expect(
    validateHandoverRescheduleRequest({
      checkoutMs,
      nowMs,
      currentWindow,
      existingReschedule: null,
      buyerTier: "verified",
      pointKind: "public",
      publicAndWellLit: true,
      frontGateOptIn: false,
      requestedWindow: { date: "2026-12-08", startTime: "10:00" },
    }).ok,
  ).toBe(false);

  // Rejects windows exceeding the original 7-day allowance from checkout (2026-12-13 10:00 WIB).
  expect(
    validateHandoverRescheduleRequest({
      checkoutMs,
      nowMs,
      currentWindow,
      existingReschedule: null,
      buyerTier: "verified",
      pointKind: "public",
      publicAndWellLit: true,
      frontGateOptIn: false,
      requestedWindow: { date: "2026-12-13", startTime: "10:00" },
    }).ok,
  ).toBe(false);
  expect(
    validateHandoverRescheduleRequest({
      checkoutMs,
      nowMs,
      currentWindow,
      existingReschedule: null,
      buyerTier: "verified",
      pointKind: "public",
      publicAndWellLit: true,
      frontGateOptIn: false,
      requestedWindow: { date: "2026-12-13", startTime: "09:30" },
    }).ok,
  ).toBe(true);

  // Rechecks evening well-lit & front-gate rules.
  expect(
    validateHandoverRescheduleRequest({
      checkoutMs,
      nowMs,
      currentWindow,
      existingReschedule: null,
      buyerTier: "verified",
      pointKind: "public",
      publicAndWellLit: false,
      frontGateOptIn: false,
      requestedWindow: { date: "2026-12-09", startTime: "21:30" },
    }).ok,
  ).toBe(false);

  expect(
    validateHandoverRescheduleRequest({
      checkoutMs,
      nowMs,
      currentWindow,
      existingReschedule: null,
      buyerTier: "trusted",
      pointKind: "front_gate",
      publicAndWellLit: false,
      frontGateOptIn: true,
      requestedWindow: { date: "2026-12-09", startTime: "18:00" },
    }).ok,
  ).toBe(false);

  // Valid first request (final 21:30-22:00 slot at public well-lit point).
  const first = validateHandoverRescheduleRequest({
    checkoutMs,
    nowMs,
    currentWindow,
    existingReschedule: null,
    buyerTier: "verified",
    pointKind: "public",
    publicAndWellLit: true,
    frontGateOptIn: false,
    requestedWindow: { date: "2026-12-09", startTime: "21:30" },
  });
  expect(first.ok).toBe(true);
  if (!first.ok) return;
  expect(first.idempotent).toBe(false);

  const pendingRecord = {
    window: first.window,
    previousWindow: currentWindow,
    requestedAtMs: nowMs,
    requestedBy: "buyer-1",
    status: "pending" as const,
    reviewedAtMs: null,
    reviewedBy: null,
  };

  // Retrying the exact same pending submission succeeds idempotently (does NOT consume a second request).
  const retrySame = validateHandoverRescheduleRequest({
    checkoutMs,
    nowMs: nowMs + 5_000,
    currentWindow,
    existingReschedule: pendingRecord,
    buyerTier: "verified",
    pointKind: "public",
    publicAndWellLit: true,
    frontGateOptIn: false,
    requestedWindow: { date: "2026-12-09", startTime: "21:30" },
  });
  expect(retrySame.ok).toBe(true);
  if (retrySame.ok) {
    expect(retrySame.idempotent).toBe(true);
  }

  // Requesting a different slot while pending OR after declined/approved is rejected.
  expect(
    validateHandoverRescheduleRequest({
      checkoutMs,
      nowMs: nowMs + 5_000,
      currentWindow,
      existingReschedule: pendingRecord,
      buyerTier: "verified",
      pointKind: "public",
      publicAndWellLit: true,
      frontGateOptIn: false,
      requestedWindow: { date: "2026-12-09", startTime: "15:00" },
    }).ok,
  ).toBe(false);

  for (const status of ["declined", "approved"] as const) {
    expect(
      validateHandoverRescheduleRequest({
        checkoutMs,
        nowMs: nowMs + 60_000,
        currentWindow,
        existingReschedule: {
          ...pendingRecord,
          status,
          reviewedAtMs: nowMs + 30_000,
          reviewedBy: "seller-1",
        },
        buyerTier: "verified",
        pointKind: "public",
        publicAndWellLit: true,
        frontGateOptIn: false,
        requestedWindow: { date: "2026-12-10", startTime: "15:00" },
      }).ok,
    ).toBe(false);
  }

  // Seller approval rechecks original start not passed & place rules (e.g. front-gate buyer tier loss).
  expect(
    validateHandoverRescheduleApproval({
      checkoutMs,
      nowMs: currentWindow.startMs,
      currentWindow,
      requestedWindow: first.window,
      buyerTier: "verified",
      pointKind: "public",
      publicAndWellLit: true,
      frontGateOptIn: false,
    }).ok,
  ).toBe(false);

  const pre18Parsed = parseHandoverWindow(
    { date: "2026-12-09", startTime: "15:00" },
    checkoutMs,
    nowMs,
  );
  expect(pre18Parsed.ok).toBe(true);
  if (!pre18Parsed.ok) return;

  expect(
    validateHandoverRescheduleApproval({
      checkoutMs,
      nowMs: nowMs + 60_000,
      currentWindow,
      requestedWindow: pre18Parsed.window,
      buyerTier: "verified", // buyer dropped from trusted -> front gate no longer eligible
      pointKind: "front_gate",
      publicAndWellLit: false,
      frontGateOptIn: true,
    }).ok,
  ).toBe(false);

  expect(
    validateHandoverRescheduleApproval({
      checkoutMs,
      nowMs: nowMs + 60_000,
      currentWindow,
      requestedWindow: first.window,
      buyerTier: "verified",
      pointKind: "public",
      publicAndWellLit: true,
      frontGateOptIn: false,
    }).ok,
  ).toBe(true);
});

test("buyer reschedules once (>12h), chat alone cannot change appointment, seller decline keeps original and approve updates both accounts", async ({
  browser,
}) => {
  const sellerContext = await browser.newContext();
  const buyerContext = await browser.newContext();

  const seller = await signIn(sellerContext, {
    member_tier: "trusted",
    seller_activated: true,
  });
  const buyer = await signIn(buyerContext, {
    member_tier: "verified",
    seller_activated: false,
  });

  const db = seller.db;
  const nowMs = Date.now();
  const nowTs = Timestamp.fromMillis(nowMs);
  const inTwoDays = formatWibDate(nowMs + 48 * 60 * 60 * 1000);
  const inThreeDays = formatWibDate(nowMs + 72 * 60 * 60 * 1000);

  const originalStartMs = Date.parse(`${inTwoDays}T14:00:00+07:00`);
  const originalEndMs = originalStartMs + 30 * 60 * 1000;
  const within12hStartMs = nowMs + 11 * 60 * 60 * 1000;
  const within12hEndMs = within12hStartMs + 30 * 60 * 1000;
  const publicPoint = offsetPoint(HOME_ANCHOR, 90, 0.6);

  await Promise.all([
    db.collection("member_profiles").doc(seller.uid).update({
      public_first_name: "Bima",
      public_last_initial: "S",
      public_location: PUBLIC_MARKER,
    }),
    db.collection("member_profiles").doc(buyer.uid).update({
      public_first_name: "Dina",
      public_last_initial: "B",
    }),
    db.collection("seller_private_profiles").doc(seller.uid).set({
      member_id: seller.uid,
      home_anchor: HOME_ANCHOR,
      home_anchor_address: "Private Home Jl. Rahasia 12",
      home_anchor_landmark: "Private gate",
      payout_provider: "BCA",
      payout_account_holder: "Bima Seller",
      payout_account_last4: "4242",
      updated_at: nowTs,
    }),
  ]);

  const approveOrderId = `order-g4-3-approve-${randomUUID().slice(0, 8)}`;
  const declineOrderId = `order-g4-3-decline-${randomUUID().slice(0, 8)}`;
  const cutoffOrderId = `order-g4-3-cutoff-${randomUUID().slice(0, 8)}`;

  const makeAgreedOrder = (
    title: string,
    date: string,
    startTime: string,
    endTime: string,
    startMs: number,
    endMs: number,
  ) => ({
    listing_id: `listing-${randomUUID().slice(0, 8)}`,
    buyer_id: buyer.uid,
    seller_id: seller.uid,
    listing_snapshot: {
      title,
      photo_data_url: null,
      price_idr: 250_000,
      category: "Books",
      condition: "Good",
    },
    payment_method: "qris",
    escrow_status: "held",
    status: "handover_scheduled",
    handover_point: publicPoint,
    handover_point_source: "osm_directory",
    handover_point_kind: "public",
    handover_point_public_well_lit: true,
    front_gate_opt_in: false,
    handover_address: "Alun-Alun Kopi Braga, Jl. Braga",
    handover_landmark: "Front terrace",
    handover_time: startTime,
    handover_start_ms: startMs,
    handover_end_ms: endMs,
    agreed_schedule: {
      window: {
        id: `${date}_${startTime}`,
        date,
        start_time: startTime,
        end_time: endTime,
        start_ms: startMs,
        end_ms: endMs,
      },
      agreed_at_ms: nowMs,
      agreed_by: "buyer",
      buyer_agreed_at_ms: nowMs,
      seller_approved_at_ms: null,
    },
    reschedule_request: null,
    accepted_at: nowTs,
    completed_at: null,
    buyer_satisfied: false,
    created_at: nowTs,
    updated_at: nowTs,
  });

  const within12hDate = formatWibDate(within12hStartMs);

  await Promise.all([
    db
      .collection("orders")
      .doc(approveOrderId)
      .set(
        makeAgreedOrder(
          "Ceramic Kettle",
          inTwoDays,
          "14:00",
          "14:30",
          originalStartMs,
          originalEndMs,
        ),
      ),
    db
      .collection("orders")
      .doc(declineOrderId)
      .set(
        makeAgreedOrder(
          "Camping Lantern",
          inTwoDays,
          "14:00",
          "14:30",
          originalStartMs,
          originalEndMs,
        ),
      ),
    db
      .collection("orders")
      .doc(cutoffOrderId)
      .set(
        makeAgreedOrder(
          "Soon Handover Item",
          within12hDate,
          "10:00",
          "10:30",
          within12hStartMs,
          within12hEndMs,
        ),
      ),
  ]);

  try {
    const sellerPage = await sellerContext.newPage();
    const buyerPage = await buyerContext.newPage();
    await Promise.all([
      stubExternalMapRequests(sellerPage),
      stubExternalMapRequests(buyerPage),
    ]);

    await openOrders(buyerPage);
    await openOrders(sellerPage);

    // 1. Within 12h cutoff: neither order reschedule nor Predefined Chat adjust-time is available.
    const cutoffCard = buyerPage.locator("li.order-full-card", { hasText: "Soon Handover Item" });
    await expect(cutoffCard).toContainText("Reschedule closed");
    await expect(
      cutoffCard.getByRole("button", { name: /Request Reschedule/ }),
    ).toHaveCount(0);
    await cutoffCard.getByRole("button", { name: "Order chat" }).click();
    await expect(
      cutoffCard.getByRole("button", { name: "Could we adjust the handover time?" }),
    ).toHaveCount(0);

    // 2. Chat alone cannot change the appointment on Ceramic Kettle.
    const buyerApproveCard = buyerPage.locator("li.order-full-card", {
      hasText: "Ceramic Kettle",
    });
    await buyerApproveCard.getByRole("button", { name: "Order chat" }).click();
    await buyerApproveCard
      .getByRole("button", { name: "Could we adjust the handover time?" })
      .click();
    await expect(buyerApproveCard).toContainText(`${inTwoDays} · 14:00–14:30 WIB`);

    // 3. Buyer requests reschedule on Ceramic Kettle (>12h); original stays active while pending.
    await buyerApproveCard.getByRole("button", { name: /Request Reschedule/ }).click();
    const approveDayBtn = buyerApproveCard.locator(`td[data-day="${inThreeDays}"] button`);
    if (!(await approveDayBtn.isVisible().catch(() => false))) {
      await buyerApproveCard.getByRole("button", { name: /Next Month/i }).click();
    }
    await approveDayBtn.click();
    await buyerApproveCard
      .locator(`[data-slot-date="${inThreeDays}"][data-slot-time="21:30"]`)
      .click();
    await buyerApproveCard.getByRole("button", { name: "Submit Reschedule Request" }).click();

    await expect(buyerApproveCard).toContainText("Pending handover reschedule request");
    await expect(buyerApproveCard).toContainText(`${inTwoDays} · 14:00–14:30 WIB`);
    await expect(buyerApproveCard).toContainText(`${inThreeDays} · 21:30–22:00 WIB`);

    // Retrying the exact same submission succeeds idempotently; a different second request fails.
    const retryCheck = await buyerPage.evaluate(
      async ({ targetId, date }) => {
        const ordersMod = "/src/utils/orders.ts";
        const { requestHandoverReschedule } = await import(/* @vite-ignore */ ordersMod);
        const sameRetry = await requestHandoverReschedule({
          data: { orderId: targetId, date, startTime: "21:30" },
        });
        const secondAttempt = await requestHandoverReschedule({
          data: { orderId: targetId, date, startTime: "16:00" },
        });
        return { sameRetry, secondAttempt };
      },
      { targetId: approveOrderId, date: inThreeDays },
    );
    expect(retryCheck.sameRetry.ok).toBe(true);
    expect(retryCheck.secondAttempt.ok).toBe(false);

    // Seller approves reschedule -> both accounts show the exact same new WIB schedule after Refresh.
    await sellerPage.getByRole("button", { name: "Refresh" }).click();
    const sellerApproveCard = sellerPage.locator("li.order-full-card", {
      hasText: "Ceramic Kettle",
    });
    await expect(sellerApproveCard).toContainText("Pending handover reschedule request");
    await sellerApproveCard.getByRole("button", { name: "Approve Reschedule" }).click();
    await expect(sellerApproveCard).toContainText(`${inThreeDays} · 21:30–22:00 WIB`);

    await buyerPage.getByRole("button", { name: "Refresh" }).click();
    await expect(buyerApproveCard).toContainText(`${inThreeDays} · 21:30–22:00 WIB`);
    await expect(buyerApproveCard).toContainText("Reschedule approved");
    await expect(
      buyerApproveCard.getByRole("button", { name: /Request Reschedule/ }),
    ).toHaveCount(0);

    // 4. Buyer requests reschedule on Camping Lantern; seller declines -> original stays active on both.
    const buyerDeclineCard = buyerPage.locator("li.order-full-card", {
      hasText: "Camping Lantern",
    });
    await buyerDeclineCard.getByRole("button", { name: /Request Reschedule/ }).click();
    const declineDayBtn = buyerDeclineCard.locator(`td[data-day="${inThreeDays}"] button`);
    if (!(await declineDayBtn.isVisible().catch(() => false))) {
      await buyerDeclineCard.getByRole("button", { name: /Next Month/i }).click();
    }
    await declineDayBtn.click();
    await buyerDeclineCard
      .locator(`[data-slot-date="${inThreeDays}"][data-slot-time="16:00"]`)
      .click();
    await buyerDeclineCard.getByRole("button", { name: "Submit Reschedule Request" }).click();

    await sellerPage.getByRole("button", { name: "Refresh" }).click();
    const sellerDeclineCard = sellerPage.locator("li.order-full-card", {
      hasText: "Camping Lantern",
    });
    await sellerDeclineCard.getByRole("button", { name: "Decline Reschedule" }).click();
    await expect(sellerDeclineCard).toContainText(`${inTwoDays} · 14:00–14:30 WIB`);
    await expect(sellerDeclineCard).toContainText("was declined");

    await buyerPage.getByRole("button", { name: "Refresh" }).click();
    await expect(buyerDeclineCard).toContainText(`${inTwoDays} · 14:00–14:30 WIB`);
    await expect(buyerDeclineCard).toContainText("was declined");
    await expect(
      buyerDeclineCard.getByRole("button", { name: /Request Reschedule/ }),
    ).toHaveCount(0);
  } finally {
    await Promise.all([
      sellerContext.close(),
      buyerContext.close(),
      db.collection("orders").doc(approveOrderId).delete(),
      db.collection("orders").doc(declineOrderId).delete(),
      db.collection("orders").doc(cutoffOrderId).delete(),
      db.collection("member_profiles").doc(seller.uid).delete(),
      db.collection("member_profiles").doc(buyer.uid).delete(),
      db.collection("seller_private_profiles").doc(seller.uid).delete(),
      getAuth().deleteUser(seller.uid),
      getAuth().deleteUser(buyer.uid),
    ]);
  }
});
