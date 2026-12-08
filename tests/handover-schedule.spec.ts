import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { getAuth } from "firebase-admin/auth";
import { Timestamp } from "firebase-admin/firestore";
import { signIn } from "./emulator-member";
import { OVERPASS_API_URLS } from "../src/handover-places";
import {
  formatWibDate,
  HANDOVER_AGREEMENT_DEADLINE_MS,
  HANDOVER_PROPOSAL_DEADLINE_MS,
  parseHandoverWindow,
  validateBuyerAdjustmentWindow,
  validateScheduleProposal,
  windowRequiresWellLitPublicPoint,
} from "../src/handover-schedule";
import { offsetPoint } from "../src/map-points";

const HOME_ANCHOR = { lat: -6.914744, lng: 107.60981 };
const PRIVATE_HOME_ADDRESS = "Private Home Gate Jl. Rahasia No. 88, Bandung";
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
  await page.route("https://nominatim.openstreetmap.org/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ display_name: "Public Square, Bandung" }),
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

test("parseHandoverWindow enforces 07:00-22:00 WIB (including 21:30-22:00), real dates, future start, and 7-day allowance", () => {
  // Checkout at 2026-12-06 10:00 WIB
  const checkoutMs = Date.parse("2026-12-06T10:00:00+07:00");
  const nowMs = Date.parse("2026-12-06T10:30:00+07:00");

  // Final 21:30-22:00 WIB slot succeeds.
  const finalSlot = parseHandoverWindow({ date: "2026-12-07", startTime: "21:30" }, checkoutMs, nowMs);
  expect(finalSlot.ok).toBe(true);
  if (finalSlot.ok) {
    expect(finalSlot.window.id).toBe("2026-12-07_21:30");
    expect(finalSlot.window.startTime).toBe("21:30");
    expect(finalSlot.window.endTime).toBe("22:00");
    expect(finalSlot.window.endMs - finalSlot.window.startMs).toBe(30 * 60 * 1000);
    expect(windowRequiresWellLitPublicPoint(finalSlot.window)).toBe(true);
  }

  // Earliest 07:00-07:30 WIB slot succeeds.
  const earliestSlot = parseHandoverWindow(
    { date: "2026-12-07", startTime: "07:00" },
    checkoutMs,
    nowMs,
  );
  expect(earliestSlot.ok).toBe(true);
  if (earliestSlot.ok) {
    expect(windowRequiresWellLitPublicPoint(earliestSlot.window)).toBe(false);
  }

  // 17:30-18:00 finishes right at 18:00 (pre-18:00); 18:00-18:30 is from 18:00.
  const pre18 = parseHandoverWindow({ date: "2026-12-07", startTime: "17:30" }, checkoutMs, nowMs);
  expect(pre18.ok).toBe(true);
  if (pre18.ok) {
    expect(windowRequiresWellLitPublicPoint(pre18.window)).toBe(false);
  }
  const at18 = parseHandoverWindow({ date: "2026-12-07", startTime: "18:00" }, checkoutMs, nowMs);
  expect(at18.ok).toBe(true);
  if (at18.ok) {
    expect(windowRequiresWellLitPublicPoint(at18.window)).toBe(true);
  }

  // Outside 07:00-22:00 WIB rejected.
  expect(parseHandoverWindow({ date: "2026-12-07", startTime: "06:30" }, checkoutMs, nowMs).ok).toBe(false);
  expect(parseHandoverWindow({ date: "2026-12-07", startTime: "21:31" }, checkoutMs, nowMs).ok).toBe(false);
  expect(parseHandoverWindow({ date: "2026-12-07", startTime: "22:00" }, checkoutMs, nowMs).ok).toBe(false);

  // Impossible calendar date rejected.
  expect(parseHandoverWindow({ date: "2026-02-30", startTime: "10:00" }, checkoutMs, nowMs).ok).toBe(false);

  // Past or current start time rejected.
  expect(parseHandoverWindow({ date: "2026-12-06", startTime: "10:30" }, checkoutMs, nowMs).ok).toBe(false);

  // Exact 7-day handover allowance boundary:
  // checkout is 2026-12-06 10:00 WIB -> allowance ends 2026-12-13 10:00 WIB.
  // 09:30-10:00 fits; 09:31-10:01 and 10:00-10:30 exceed allowance.
  expect(parseHandoverWindow({ date: "2026-12-13", startTime: "09:30" }, checkoutMs, nowMs).ok).toBe(true);
  expect(parseHandoverWindow({ date: "2026-12-13", startTime: "09:31" }, checkoutMs, nowMs).ok).toBe(false);
  expect(parseHandoverWindow({ date: "2026-12-13", startTime: "10:00" }, checkoutMs, nowMs).ok).toBe(false);
});

test("validateScheduleProposal enforces 2+ distinct windows, 4h deadline, from-18:00 well-lit rule, and front-gate opt-in", () => {
  const checkoutMs = Date.parse("2026-12-06T10:00:00+07:00");
  const within4h = checkoutMs + HANDOVER_PROPOSAL_DEADLINE_MS;
  const past4h = checkoutMs + HANDOVER_PROPOSAL_DEADLINE_MS + 1;

  // Rejects fewer than 2 windows and duplicate windows.
  expect(
    validateScheduleProposal({
      checkoutMs,
      nowMs: within4h,
      buyerTier: "verified",
      pointKind: "public",
      publicAndWellLit: false,
      frontGateOptIn: false,
      windows: [{ date: "2026-12-07", startTime: "10:00" }],
    }).ok,
  ).toBe(false);

  expect(
    validateScheduleProposal({
      checkoutMs,
      nowMs: within4h,
      buyerTier: "verified",
      pointKind: "public",
      publicAndWellLit: false,
      frontGateOptIn: false,
      windows: [
        { date: "2026-12-07", startTime: "10:00" },
        { date: "2026-12-07", startTime: "10:00" },
      ],
    }).ok,
  ).toBe(false);

  // Rejects past 4-hour proposal deadline.
  const lateProposal = validateScheduleProposal({
    checkoutMs,
    nowMs: past4h,
    buyerTier: "verified",
    pointKind: "public",
    publicAndWellLit: true,
    frontGateOptIn: false,
    windows: [
      { date: "2026-12-07", startTime: "10:00" },
      { date: "2026-12-07", startTime: "15:00" },
    ],
  });
  expect(lateProposal.ok).toBe(false);
  if (!lateProposal.ok) {
    expect(lateProposal.message).toContain("4-hour proposal deadline");
  }

  // Final 21:30-22:00 slot requires public, well-lit confirmation.
  const eveningWithoutConfirm = validateScheduleProposal({
    checkoutMs,
    nowMs: within4h,
    buyerTier: "trusted",
    pointKind: "public",
    publicAndWellLit: false,
    frontGateOptIn: false,
    windows: [
      { date: "2026-12-07", startTime: "16:00" },
      { date: "2026-12-07", startTime: "21:30" },
    ],
  });
  expect(eveningWithoutConfirm.ok).toBe(false);

  const eveningWithConfirm = validateScheduleProposal({
    checkoutMs,
    nowMs: within4h,
    buyerTier: "trusted",
    pointKind: "public",
    publicAndWellLit: true,
    frontGateOptIn: false,
    windows: [
      { date: "2026-12-07", startTime: "16:00" },
      { date: "2026-12-07", startTime: "21:30" },
    ],
  });
  expect(eveningWithConfirm.ok).toBe(true);

  // Front gate requires explicit opt-in, Trusted buyer, and pre-18:00 for ALL windows.
  expect(
    validateScheduleProposal({
      checkoutMs,
      nowMs: within4h,
      buyerTier: "trusted",
      pointKind: "front_gate",
      publicAndWellLit: false,
      frontGateOptIn: false,
      windows: [
        { date: "2026-12-07", startTime: "10:00" },
        { date: "2026-12-07", startTime: "17:30" },
      ],
    }).ok,
  ).toBe(false);

  expect(
    validateScheduleProposal({
      checkoutMs,
      nowMs: within4h,
      buyerTier: "verified",
      pointKind: "front_gate",
      publicAndWellLit: false,
      frontGateOptIn: true,
      windows: [
        { date: "2026-12-07", startTime: "10:00" },
        { date: "2026-12-07", startTime: "17:30" },
      ],
    }).ok,
  ).toBe(false);

  expect(
    validateScheduleProposal({
      checkoutMs,
      nowMs: within4h,
      buyerTier: "trusted",
      pointKind: "front_gate",
      publicAndWellLit: false,
      frontGateOptIn: true,
      windows: [
        { date: "2026-12-07", startTime: "10:00" },
        { date: "2026-12-07", startTime: "18:00" },
      ],
    }).ok,
  ).toBe(false);

  expect(
    validateScheduleProposal({
      checkoutMs,
      nowMs: within4h,
      buyerTier: "trusted",
      pointKind: "front_gate",
      publicAndWellLit: false,
      frontGateOptIn: true,
      windows: [
        { date: "2026-12-07", startTime: "10:00" },
        { date: "2026-12-07", startTime: "17:30" },
      ],
    }).ok,
  ).toBe(true);
});

test("validateBuyerAdjustmentWindow enforces 24h agreement deadline, evening rules, and front-gate pre-18:00 limit", () => {
  const checkoutMs = Date.parse("2026-12-06T10:00:00+07:00");
  const within24h = checkoutMs + HANDOVER_AGREEMENT_DEADLINE_MS;
  const past24h = checkoutMs + HANDOVER_AGREEMENT_DEADLINE_MS + 1;

  const frontGateProposal = validateScheduleProposal({
    checkoutMs,
    nowMs: checkoutMs + 10_000,
    buyerTier: "trusted",
    pointKind: "front_gate",
    publicAndWellLit: false,
    frontGateOptIn: true,
    windows: [
      { date: "2026-12-07", startTime: "10:00" },
      { date: "2026-12-07", startTime: "14:00" },
    ],
  });
  expect(frontGateProposal.ok).toBe(true);
  if (!frontGateProposal.ok) return;

  const proposalRecord = {
    pointKind: "front_gate" as const,
    publicAndWellLit: false,
    frontGateOptIn: true,
    windows: frontGateProposal.windows,
    proposedAtMs: checkoutMs + 10_000,
    proposedBy: "seller-1",
  };

  // Duplicate of already-offered window rejected.
  expect(
    validateBuyerAdjustmentWindow({
      checkoutMs,
      nowMs: within24h,
      proposal: proposalRecord,
      window: { date: "2026-12-07", startTime: "10:00" },
    }).ok,
  ).toBe(false);

  // Evening adjustment on a front-gate proposal rejected.
  expect(
    validateBuyerAdjustmentWindow({
      checkoutMs,
      nowMs: within24h,
      proposal: proposalRecord,
      window: { date: "2026-12-07", startTime: "18:00" },
    }).ok,
  ).toBe(false);

  // Pre-18:00 adjustment within 24h accepted.
  expect(
    validateBuyerAdjustmentWindow({
      checkoutMs,
      nowMs: within24h,
      proposal: proposalRecord,
      window: { date: "2026-12-07", startTime: "17:30" },
    }).ok,
  ).toBe(true);

  // Past 24h agreement deadline rejected.
  const pastDeadline = validateBuyerAdjustmentWindow({
    checkoutMs,
    nowMs: past24h,
    proposal: proposalRecord,
    window: { date: "2026-12-07", startTime: "17:30" },
  });
  expect(pastDeadline.ok).toBe(false);
  if (!pastDeadline.ok) {
    expect(pastDeadline.message).toContain("24-hour agreement deadline");
  }
});

test("seller proposes 2+ windows (including 21:30-22:00), buyer accepts or adjusts with seller approval, deadlines & roles enforced, and legacy orders stay readable", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const sellerContext = await browser.newContext();
  const buyerContext = await browser.newContext();
  const outsiderContext = await browser.newContext();

  const seller = await signIn(sellerContext, {
    member_tier: "trusted",
    seller_activated: true,
  });
  const buyer = await signIn(buyerContext, {
    member_tier: "trusted",
    seller_activated: false,
  });
  const outsider = await signIn(outsiderContext, {
    member_tier: "verified",
    seller_activated: false,
  });

  const db = seller.db;
  const nowMs = Date.now();
  const nowTs = Timestamp.fromMillis(nowMs);
  const tomorrow = formatWibDate(nowMs + 24 * 60 * 60 * 1000);
  const dayAfter = formatWibDate(nowMs + 48 * 60 * 60 * 1000);

  await Promise.all([
    db.collection("member_profiles").doc(seller.uid).update({
      public_first_name: "Raka",
      public_last_initial: "S",
      public_location: PUBLIC_MARKER,
    }),
    db.collection("member_profiles").doc(buyer.uid).update({
      public_first_name: "Nadia",
      public_last_initial: "B",
      identity_verification_status: "verified",
      successful_handover_count: 5,
      transaction_partner_count: 5,
      qualifying_partner_ids: ["p1", "p2", "p3", "p4", "p5"],
      member_tier: "trusted",
    }),
    db.collection("member_profiles").doc(outsider.uid).update({
      public_first_name: "Tamu",
      public_last_initial: "X",
    }),
    db.collection("seller_private_profiles").doc(seller.uid).set({
      member_id: seller.uid,
      home_anchor: HOME_ANCHOR,
      home_anchor_address: PRIVATE_HOME_ADDRESS,
      home_anchor_landmark: "Private gate",
      payout_provider: "BCA",
      payout_account_holder: "Raka Seller",
      payout_account_last4: "4242",
      updated_at: nowTs,
    }),
  ]);

  const directAcceptOrderId = `order-g4-2-accept-${randomUUID().slice(0, 8)}`;
  const adjustOrderId = `order-g4-2-adjust-${randomUUID().slice(0, 8)}`;
  const expiredProposalOrderId = `order-g4-2-exp-prop-${randomUUID().slice(0, 8)}`;
  const expiredAgreementOrderId = `order-g4-2-exp-agr-${randomUUID().slice(0, 8)}`;
  const legacyOrderId = `order-g4-2-legacy-${randomUUID().slice(0, 8)}`;

  const baseOrder = (title: string) => ({
    listing_id: `listing-${randomUUID().slice(0, 8)}`,
    buyer_id: buyer.uid,
    seller_id: seller.uid,
    listing_snapshot: {
      title,
      photo_data_url: null,
      price_idr: 300_000,
      category: "Electronics",
      condition: "Good",
    },
    payment_method: "qris",
    escrow_status: "held",
    status: "awaiting_seller",
    handover_point: null,
    handover_address: null,
    handover_landmark: null,
    handover_time: null,
    accepted_at: null,
    completed_at: null,
    buyer_satisfied: false,
    created_at: nowTs,
    updated_at: nowTs,
  });

  const publicPlacePoint = offsetPoint(HOME_ANCHOR, 90, 0.8);
  const legacyStartMs = Date.parse(`${tomorrow}T15:00:00+07:00`);

  await Promise.all([
    db.collection("orders").doc(directAcceptOrderId).set(baseOrder("Bluetooth Speaker")),
    db.collection("orders").doc(adjustOrderId).set(baseOrder("Desk Lamp")),
    db.collection("orders").doc(expiredProposalOrderId).set({
      ...baseOrder("Late Proposal Order"),
      created_at: Timestamp.fromMillis(nowMs - HANDOVER_PROPOSAL_DEADLINE_MS - 60_000),
    }),
    // Legacy seller-entered appointment (no schedule_proposal, no agreed_schedule)
    db.collection("orders").doc(legacyOrderId).set({
      ...baseOrder("Legacy Espresso Tamper"),
      status: "handover_scheduled",
      handover_point: publicPlacePoint,
      handover_address: "Taman Balai Kota Bandung",
      handover_landmark: "South entrance",
      handover_time: "15:00",
      handover_start_ms: legacyStartMs,
      accepted_at: nowTs,
    }),
  ]);

  try {
    const sellerPage = await sellerContext.newPage();
    const buyerPage = await buyerContext.newPage();
    const outsiderPage = await outsiderContext.newPage();

    await Promise.all([
      stubExternalMapRequests(sellerPage),
      stubExternalMapRequests(buyerPage),
      stubExternalMapRequests(outsiderPage),
    ]);

    for (const endpoint of OVERPASS_API_URLS) {
      await sellerPage.route(endpoint, (route) =>
        route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({
            elements: [
              {
                type: "node",
                id: 7801,
                lat: publicPlacePoint.lat,
                lon: publicPlacePoint.lng,
                tags: {
                  name: "Kopi Terang Braga",
                  amenity: "cafe",
                  "addr:street": "Jl. Braga",
                },
              },
            ],
          }),
        }),
      );
    }

    // 1. Trusted buyer tier alone must NEVER disclose a front gate before seller opts in.
    await openOrders(buyerPage);
    const buyerBeforeProposal = (await buyerPage.evaluate(async () => {
      const buyerMod = "/src/utils/buyer.ts";
      const { getMyOrders } = await import(/* @vite-ignore */ buyerMod);
      return getMyOrders();
    })) as Array<{
      id: string;
      handoverPoint: unknown;
      frontGateOptIn?: boolean;
      legacySellerEnteredSchedule?: boolean;
      agreedSchedule?: unknown;
    }>;
    const beforeDirect = buyerBeforeProposal.find((o) => o.id === directAcceptOrderId);
    expect(beforeDirect?.handoverPoint).toBeNull();
    expect(beforeDirect?.frontGateOptIn).toBe(false);
    expect(JSON.stringify(beforeDirect)).not.toContain(PRIVATE_HOME_ADDRESS);

    // Legacy seller-entered appointment is readable without fabricating buyer agreement.
    const legacyCard = buyerPage.locator("li.order-full-card", {
      hasText: "Legacy Espresso Tamper",
    });
    await expect(legacyCard).toContainText("Taman Balai Kota Bandung");
    await expect(legacyCard).toContainText("15:00 WIB");
    await expect(legacyCard).toContainText("legacy seller-entered appointment");
    const legacyOrder = buyerBeforeProposal.find((o) => o.id === legacyOrderId);
    expect(legacyOrder?.legacySellerEnteredSchedule).toBe(true);
    expect(legacyOrder?.agreedSchedule).toBeNull();

    // 2. Seller proposes a public, well-lit point with 2 windows including final 21:30-22:00 slot.
    await openOrders(sellerPage);
    const speakerCard = sellerPage.locator("li.order-full-card", {
      hasText: "Bluetooth Speaker",
    });
    await speakerCard
      .getByRole("button", { name: "Choose Handover Point & Propose Schedule" })
      .click();

    const wizard = sellerPage.getByRole("dialog", { name: "Propose Handover Schedule" });
    await expect(wizard).toBeVisible();

    // Front gate checkbox is available for Trusted buyer, but MUST start unchecked.
    await expect(wizard.locator("#cod-front-gate-opt-in")).not.toBeChecked();

    await wizard
      .getByRole("region", { name: "Nearby public places" })
      .getByRole("button", { name: /Kopi Terang Braga/ })
      .click();
    await wizard.locator("#cod-landmark").fill("Bright front terrace table");
    await wizard.getByRole("button", { name: "Continue" }).click();

    // Step 2: replace default slots with 16:00 and final 21:30-22:00 slot via unified time picker.
    const removeChips = wizard.locator(".handover-time-chip-remove");
    while ((await removeChips.count()) > 0) {
      await removeChips.first().click();
    }
    const dayCellTomorrow = wizard.locator(`td[data-day="${tomorrow}"] button`);
    if (!(await dayCellTomorrow.isVisible().catch(() => false))) {
      await wizard.getByRole("button", { name: /Next Month/i }).click();
    }
    await dayCellTomorrow.click();
    await wizard.locator(`[data-slot-date="${tomorrow}"][data-slot-time="16:00"]`).click();
    await wizard.locator(`[data-slot-date="${tomorrow}"][data-slot-time="21:30"]`).click();

    // Continuing with 21:30-22:00 without well-lit confirmation is blocked until checked.
    await expect(wizard.getByRole("button", { name: "Continue" })).toBeDisabled();
    await wizard.locator("#cod-public-well-lit").check();
    await expect(wizard.getByRole("button", { name: "Continue" })).toBeEnabled();
    await wizard.getByRole("button", { name: "Continue" }).click();

    // Step 3: Review & Propose.
    await expect(wizard).toContainText("Review & send proposal");
    await expect(wizard).toContainText("21:30–22:00 WIB");
    await wizard.getByRole("button", { name: "Propose Handover Schedule" }).click();

    await expect(sellerPage.getByRole("status").first()).toContainText(
      'Handover Schedule proposed for "Bluetooth Speaker"',
    );
    await expect(speakerCard).toContainText("Schedule Proposed");
    await expect(speakerCard).toContainText("21:30–22:00 WIB");
    // Seller must NOT see an Accept button on their own proposal.
    await expect(speakerCard.getByRole("button", { name: "Accept window" })).toHaveCount(0);

    // Role & deadline checks on server:
    // - Seller cannot accept their own offered window
    // - Expired 4-hour proposal is rejected
    const sellerRoleAndDeadline = await sellerPage.evaluate(
      async ({ directId, expPropId, date, pt }) => {
        const ordersMod = "/src/utils/orders.ts";
        const { acceptProposedHandoverWindow, proposeHandoverSchedule } = await import(
          /* @vite-ignore */ ordersMod
        );
        const selfAccept = await acceptProposedHandoverWindow({
          data: { orderId: directId, windowId: `${date}_21:30` },
        });
        const latePropose = await proposeHandoverSchedule({
          data: {
            orderId: expPropId,
            handoverPoint: pt,
            handoverPointSource: "custom_pin",
            handoverAddress: "Public Square",
            handoverLandmark: "Main gate",
            publicAndWellLit: true,
            frontGateOptIn: false,
            windows: [
              { date, startTime: "10:00" },
              { date, startTime: "15:00" },
            ],
          },
        });
        return { selfAccept, latePropose };
      },
      {
        directId: directAcceptOrderId,
        expPropId: expiredProposalOrderId,
        date: tomorrow,
        pt: publicPlacePoint,
      },
    );
    expect(sellerRoleAndDeadline.selfAccept.ok).toBe(false);
    expect(sellerRoleAndDeadline.latePropose.ok).toBe(false);

    // 3. Unrelated account cannot read or accept the proposed schedule.
    await openOrders(outsiderPage);
    const outsiderCheck = await outsiderPage.evaluate(
      async ({ directId, date }) => {
        const buyerMod = "/src/utils/buyer.ts";
        const ordersMod = "/src/utils/orders.ts";
        const { getMyOrders } = await import(/* @vite-ignore */ buyerMod);
        const { acceptProposedHandoverWindow } = await import(
          /* @vite-ignore */ ordersMod
        );
        const orders = await getMyOrders();
        const attempt = await acceptProposedHandoverWindow({
          data: { orderId: directId, windowId: `${date}_21:30` },
        });
        return { count: orders.length, attempt };
      },
      { directId: directAcceptOrderId, date: tomorrow },
    );
    expect(outsiderCheck.count).toBe(0);
    expect(outsiderCheck.attempt.ok).toBe(false);

    // 4. Buyer accepts the final 21:30-22:00 window, repeats safely, and expired 24h order fails.
    await buyerPage.getByRole("button", { name: "Refresh" }).click();
    const buyerSpeakerCard = buyerPage.locator("li.order-full-card", {
      hasText: "Bluetooth Speaker",
    });
    await expect(buyerSpeakerCard).toContainText("21:30–22:00 WIB");
    await buyerSpeakerCard
      .locator("li.schedule-offered-item", { hasText: "21:30–22:00 WIB" })
      .getByRole("button", { name: "Accept window" })
      .click();

    await expect(buyerPage.getByRole("status").first()).toContainText(
      "Handover Schedule agreed",
    );
    await expect(buyerSpeakerCard).toContainText("Handover Scheduled");
    await expect(buyerSpeakerCard).toContainText("21:30–22:00 WIB");

    const buyerRepeatAndDeadline = await buyerPage.evaluate(
      async ({ directId, date }) => {
        const ordersMod = "/src/utils/orders.ts";
        const { acceptProposedHandoverWindow } = await import(
          /* @vite-ignore */ ordersMod
        );
        const repeatSame = await acceptProposedHandoverWindow({
          data: { orderId: directId, windowId: `${date}_21:30` },
        });
        const switchOther = await acceptProposedHandoverWindow({
          data: { orderId: directId, windowId: `${date}_16:00` },
        });
        return { repeatSame, switchOther };
      },
      { directId: directAcceptOrderId, date: tomorrow },
    );
    expect(buyerRepeatAndDeadline.repeatSame.ok).toBe(true);
    expect(buyerRepeatAndDeadline.switchOther.ok).toBe(false);

    // 5. Front gate opt-in + Buyer adjustment -> Seller approval flow on adjustOrderId.
    const lampCard = sellerPage.locator("li.order-full-card", { hasText: "Desk Lamp" });
    await lampCard
      .getByRole("button", { name: "Choose Handover Point & Propose Schedule" })
      .click();
    const lampWizard = sellerPage.getByRole("dialog", { name: "Propose Handover Schedule" });
    await lampWizard.locator("#cod-front-gate-opt-in").check();
    await lampWizard.locator("#cod-landmark").fill("Outside the dark green front gate");
    await lampWizard.getByRole("button", { name: "Continue" }).click();

    const lampRemoveChips = lampWizard.locator(".handover-time-chip-remove");
    while ((await lampRemoveChips.count()) > 0) {
      await lampRemoveChips.first().click();
    }
    const lampTomorrowBtn = lampWizard.locator(`td[data-day="${tomorrow}"] button`);
    if (!(await lampTomorrowBtn.isVisible().catch(() => false))) {
      await lampWizard.getByRole("button", { name: /Next Month/i }).click();
    }
    await lampTomorrowBtn.click();
    await lampWizard.locator(`[data-slot-date="${tomorrow}"][data-slot-time="10:00"]`).click();
    await lampWizard.locator(`[data-slot-date="${tomorrow}"][data-slot-time="17:30"]`).click();
    await lampWizard.getByRole("button", { name: "Continue" }).click();
    await lampWizard.getByRole("button", { name: "Propose Handover Schedule" }).click();
    await expect(lampCard).toContainText("Schedule Proposed");

    // Buyer requests a pre-18:00 adjustment on dayAfter; cannot self-approve.
    await buyerPage.getByRole("button", { name: "Refresh" }).click();
    const buyerLampCard = buyerPage.locator("li.order-full-card", { hasText: "Desk Lamp" });
    await buyerLampCard.getByRole("button", { name: "Request a different time" }).click();
    const adjustDayBtn = buyerLampCard.locator(`td[data-day="${dayAfter}"] button`);
    if (!(await adjustDayBtn.isVisible().catch(() => false))) {
      await buyerLampCard.getByRole("button", { name: /Next Month/i }).click();
    }
    await adjustDayBtn.click();
    await buyerLampCard.locator(`[data-slot-date="${dayAfter}"][data-slot-time="14:00"]`).click();
    await buyerLampCard.getByRole("button", { name: "Request Adjustment" }).click();
    await expect(buyerLampCard).toContainText("Pending buyer adjustment request");
    await expect(buyerLampCard).toContainText("14:00–14:30 WIB");

    const buyerSelfApprove = await buyerPage.evaluate(async (targetId) => {
      const ordersMod = "/src/utils/orders.ts";
      const { reviewHandoverScheduleAdjustment } = await import(
        /* @vite-ignore */ ordersMod
      );
      return reviewHandoverScheduleAdjustment({
        data: { orderId: targetId, decision: "approve" },
      });
    }, adjustOrderId);
    expect(buyerSelfApprove.ok).toBe(false);

    // Seller approves buyer adjustment -> becomes Handover Scheduled.
    await sellerPage.evaluate(() => window.scrollTo(0, 0));
    await sellerPage.getByRole("button", { name: "Refresh" }).click();
    await expect(lampCard).toContainText("Pending buyer adjustment request");
    await lampCard.getByRole("button", { name: "Approve Adjustment" }).click();
    await expect(lampCard).toContainText("Handover Scheduled");
    await expect(lampCard).toContainText("14:00–14:30 WIB");
    await expect(lampCard).toContainText("Seller approved the buyer's requested time adjustment");

    // 6. Expired 24-hour agreement deadline is rejected on server.
    await db.collection("orders").doc(expiredAgreementOrderId).set({
      ...baseOrder("Late Agreement Order"),
      status: "schedule_proposed",
      handover_point: publicPlacePoint,
      handover_point_kind: "public",
      handover_point_public_well_lit: true,
      handover_address: "Alun-Alun Bandung",
      handover_landmark: "North bench",
      schedule_proposal: {
        point_kind: "public",
        public_and_well_lit: true,
        front_gate_opt_in: false,
        windows: [
          {
            id: `${tomorrow}_10:00`,
            date: tomorrow,
            start_time: "10:00",
            end_time: "10:30",
            start_ms: Date.parse(`${tomorrow}T10:00:00+07:00`),
            end_ms: Date.parse(`${tomorrow}T10:30:00+07:00`),
          },
          {
            id: `${tomorrow}_15:00`,
            date: tomorrow,
            start_time: "15:00",
            end_time: "15:30",
            start_ms: Date.parse(`${tomorrow}T15:00:00+07:00`),
            end_ms: Date.parse(`${tomorrow}T15:30:00+07:00`),
          },
        ],
        proposed_at_ms: nowMs - HANDOVER_AGREEMENT_DEADLINE_MS + 60_000,
        proposed_by: seller.uid,
      },
      created_at: Timestamp.fromMillis(nowMs - HANDOVER_AGREEMENT_DEADLINE_MS - 60_000),
    });
    const expiredAccept = await buyerPage.evaluate(
      async ({ expAgrId, date }) => {
        const ordersMod = "/src/utils/orders.ts";
        const { acceptProposedHandoverWindow } = await import(
          /* @vite-ignore */ ordersMod
        );
        return acceptProposedHandoverWindow({
          data: { orderId: expAgrId, windowId: `${date}_10:00` },
        });
      },
      { expAgrId: expiredAgreementOrderId, date: tomorrow },
    );
    expect(expiredAccept.ok).toBe(false);
  } finally {
    await Promise.all([
      sellerContext.close(),
      buyerContext.close(),
      outsiderContext.close(),
      db.collection("orders").doc(directAcceptOrderId).delete(),
      db.collection("orders").doc(adjustOrderId).delete(),
      db.collection("orders").doc(expiredProposalOrderId).delete(),
      db.collection("orders").doc(expiredAgreementOrderId).delete(),
      db.collection("orders").doc(legacyOrderId).delete(),
      db.collection("member_profiles").doc(seller.uid).delete(),
      db.collection("member_profiles").doc(buyer.uid).delete(),
      db.collection("member_profiles").doc(outsider.uid).delete(),
      db.collection("seller_private_profiles").doc(seller.uid).delete(),
      getAuth().deleteUser(seller.uid),
      getAuth().deleteUser(buyer.uid),
      getAuth().deleteUser(outsider.uid),
    ]);
  }
});
