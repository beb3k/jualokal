import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { getAuth } from "firebase-admin/auth";
import { Timestamp } from "firebase-admin/firestore";

import { formatWibDate, parseHandoverWindow } from "../src/handover-schedule";
import { offsetPoint } from "../src/map-points";
import { signIn } from "./emulator-member";

const HOME_ANCHOR = { lat: -6.914744, lng: 107.60981 };
const PUBLIC_POINT = offsetPoint(HOME_ANCHOR, 90, 0.5);

async function stubMapTiles(page: Page) {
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

test("Advance to handover time demo toggle shifts and restores agreed window and locks after confirmation, and Messages page renders iPhone Liquid Glass UI", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const runId = randomUUID().slice(0, 8);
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
  const sellerPage = await sellerContext.newPage();
  const buyerPage = await buyerContext.newPage();

  const orderId = `order-demo-time-${runId}`;
  const listingId = `listing-demo-time-${runId}`;

  try {
    await Promise.all([stubMapTiles(sellerPage), stubMapTiles(buyerPage)]);

    const nowMs = Date.now();
    const nowTs = Timestamp.fromMillis(nowMs);
    const tomorrow = formatWibDate(nowMs + 24 * 60 * 60 * 1000);
    const parsedWindow = parseHandoverWindow(
      { date: tomorrow, startTime: "15:00" },
      nowMs,
      nowMs,
    );
    expect(parsedWindow.ok).toBe(true);
    if (!parsedWindow.ok) return;
    const win = parsedWindow.window;

    await Promise.all([
      db.collection("member_profiles").doc(seller.uid).update({
        public_first_name: "Raka",
        public_last_initial: "P",
        identity_verification_status: "simulated_verified",
      }),
      db.collection("member_profiles").doc(buyer.uid).update({
        public_first_name: "Nadia",
        public_last_initial: "K",
        identity_verification_status: "simulated_verified",
      }),
      db.collection("seller_private_profiles").doc(seller.uid).set({
        member_id: seller.uid,
        home_anchor: HOME_ANCHOR,
        home_anchor_address: "Jl. Braga No. 10, Bandung",
        home_anchor_landmark: "Near town square",
        payout_provider: "BCA",
        payout_account_holder: "Raka Pratama",
        payout_account_last4: "7890",
        updated_at: nowTs,
      }),
      db.collection("orders").doc(orderId).set({
        listing_id: listingId,
        buyer_id: buyer.uid,
        seller_id: seller.uid,
        listing_snapshot: {
          title: "Portable Pour-Over Kettle",
          photo_data_url: null,
          price_idr: 320_000,
          category: "Home",
          condition: "Like New",
        },
        payment_method: "qris",
        escrow_status: "held",
        status: "handover_scheduled",
        handover_point: PUBLIC_POINT,
        handover_point_source: "osm_directory",
        handover_point_kind: "public",
        handover_point_public_well_lit: true,
        front_gate_opt_in: false,
        handover_address: "Taman Balai Kota Bandung",
        handover_landmark: "Main south entrance",
        handover_time: win.startTime,
        handover_start_ms: win.startMs,
        handover_end_ms: win.endMs,
        agreed_schedule: {
          window: {
            id: win.id,
            date: win.date,
            start_time: win.startTime,
            end_time: win.endTime,
            start_ms: win.startMs,
            end_ms: win.endMs,
          },
          agreed_at_ms: nowMs,
          agreed_by: "buyer",
          buyer_agreed_at_ms: nowMs,
          seller_approved_at_ms: null,
        },
        accepted_at: nowTs,
        completed_at: null,
        buyer_satisfied: false,
        created_at: nowTs,
        updated_at: nowTs,
      }),
    ]);

    // 1. Open Orders as Buyer: handover window is in the future, presence button disabled.
    await openOrders(buyerPage);
    const buyerCard = buyerPage.locator("li.order-full-card", {
      hasText: "Portable Pour-Over Kettle",
    });
    await expect(buyerCard).toContainText("Before handover window");
    const buyerSwitch = buyerCard.getByRole("switch", {
      name: "Advance to handover time",
    });
    await expect(buyerSwitch).toHaveAttribute("aria-checked", "false");
    await expect(
      buyerCard.getByRole("button", { name: "Run Classroom Presence Check" }),
    ).toBeDisabled();

    // 2. Toggle ON: window shifts to active now, badge appears, presence check unlocks.
    await buyerSwitch.click();
    await expect(buyerSwitch).toHaveAttribute("aria-checked", "true");
    await expect(buyerCard).toContainText("Demo time active");
    await expect(buyerCard).toContainText("Handover window open");
    await expect(
      buyerCard.getByRole("button", { name: "Run Classroom Presence Check" }),
    ).toBeEnabled();

    // 3. Run buyer classroom presence check, then toggle OFF to verify restore + presence clear.
    await buyerCard.getByRole("button", { name: "Run Classroom Presence Check" }).click();
    await expect(buyerCard).toContainText("Buyer presence: Verified within 10 m");

    await buyerSwitch.click();
    await expect(buyerSwitch).toHaveAttribute("aria-checked", "false");
    await expect(buyerCard).toContainText("Before handover window");
    await expect(buyerCard).toContainText("Buyer presence: Not checked yet");

    // 4. Toggle ON again, verify both Buyer and Seller can verify presence & confirm,
    // and switch locks once first declaration is submitted.
    await buyerSwitch.click();
    await expect(buyerSwitch).toHaveAttribute("aria-checked", "true");
    await buyerCard.getByRole("button", { name: "Run Classroom Presence Check" }).click();
    await expect(buyerCard).toContainText("Buyer presence: Verified within 10 m");

    await openOrders(sellerPage);
    const sellerCard = sellerPage.locator("li.order-full-card", {
      hasText: "Portable Pour-Over Kettle",
    });
    await expect(sellerCard).toContainText("Demo time active");
    await expect(sellerCard).toContainText("Handover window open");
    await sellerCard.getByRole("button", { name: "Run Classroom Presence Check" }).click();
    await expect(sellerCard).toContainText("Seller presence: Verified within 10 m");

    // Seller confirms item transfer -> switch must become disabled/locked!
    await sellerCard
      .getByRole("button", { name: "Confirm Item Transfer" })
      .click();
    await expect(
      sellerCard.getByRole("switch", { name: "Advance to handover time" }),
    ).toBeDisabled();

    // 5. Messages page UI: Buyer sends quick prompt from Messages page, Seller replies via pill composer.
    await buyerPage.goto("/dashboard?mode=messages", { waitUntil: "load" });
    const buyerInbox = buyerPage.locator('aside[aria-label="Messages inbox"]');
    await expect(buyerInbox).toBeVisible({ timeout: 15_000 });
    await buyerInbox.getByRole("button", { name: /Portable Pour-Over Kettle/ }).click();
    await expect(
      buyerPage.getByRole("button", { name: "I have arrived at the handover point." }),
    ).toBeVisible();
    await buyerPage
      .getByRole("button", { name: "I have arrived at the handover point." })
      .click();
    await expect(
      buyerPage.locator('[data-slot="glass-message-content"]', {
        hasText: "I have arrived at the handover point.",
      }),
    ).toBeVisible();

    await sellerPage.goto("/dashboard?mode=messages", { waitUntil: "load" });
    const sellerInbox = sellerPage.locator('aside[aria-label="Messages inbox"]');
    await expect(sellerInbox).toBeVisible({ timeout: 15_000 });
    await sellerInbox.getByRole("button", { name: /Portable Pour-Over Kettle/ }).click();
    await expect(
      sellerPage.locator('[data-slot="glass-message-content"]', {
        hasText: "I have arrived at the handover point.",
      }),
    ).toBeVisible();

    // Safety menu opens cleanly from the frosted header button.
    await sellerPage.getByRole("button", { name: "Conversation safety actions" }).click();
    await expect(sellerPage.getByRole("menuitem", { name: "Block contact" })).toBeVisible();
    await expect(sellerPage.getByRole("menuitem", { name: "Safety Report" })).toBeVisible();
    await sellerPage.getByRole("button", { name: "Conversation safety actions" }).click();

    // Seller replies via the iPhone-style pill composer.
    await sellerPage.getByLabel("Seller reply").fill("See you at the south gate!");
    await sellerPage.getByRole("button", { name: "Send reply" }).click();
    await expect(
      sellerPage.locator('[data-slot="glass-message-content"]', {
        hasText: "See you at the south gate!",
      }),
    ).toBeVisible();
  } finally {
    await Promise.all([
      sellerContext.close(),
      buyerContext.close(),
      db.collection("orders").doc(orderId).delete(),
      db.collection("chat_threads").doc(`order_${orderId}`).delete(),
      db.collection("member_profiles").doc(seller.uid).delete(),
      db.collection("member_profiles").doc(buyer.uid).delete(),
      db.collection("seller_private_profiles").doc(seller.uid).delete(),
      getAuth().deleteUser(seller.uid),
      getAuth().deleteUser(buyer.uid),
    ]);
  }
});
