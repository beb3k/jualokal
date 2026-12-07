import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { Timestamp } from "firebase-admin/firestore";
import sharp from "sharp";
import { classifySnapVerificationTiming, buildSnapMethodInstruction } from "../src/payment-domain";
import { signIn } from "./emulator-member";

const AUTH_EMULATOR = "http://127.0.0.1:9099";
const FIRESTORE_DOCUMENTS =
  "http://127.0.0.1:8080/v1/projects/demo-jualokal/databases/(default)/documents";

async function callServer<T = unknown>(
  page: Page,
  moduleName: "payments" | "orders" | "safety" | "buyer",
  fnName: string,
  data?: unknown,
): Promise<T> {
  return page.evaluate(
    async ({ moduleName, fnName, data }) => {
      const path = `/src/utils/${moduleName}.ts`;
      const api = await import(/* @vite-ignore */ path);
      return data === undefined ? api[fnName]() : api[fnName]({ data });
    },
    { moduleName, fnName, data },
  );
}

async function createSamplePng() {
  return sharp({ create: { width: 32, height: 32, channels: 3, background: "teal" } })
    .png()
    .toBuffer();
}

async function createAdminAccount(
  request: APIRequestContext,
  label: string,
): Promise<{ email: string; memberId: string; idToken: string }> {
  const email = `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@example.com`;
  const signup = await request.post(
    `${AUTH_EMULATOR}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-api-key`,
    { data: { email, password: "correct-password", returnSecureToken: true } },
  );
  expect(signup.ok()).toBe(true);
  const { idToken, localId } = (await signup.json()) as { idToken: string; localId: string };
  const patchRes = await request.patch(`${FIRESTORE_DOCUMENTS}/member_profiles/${localId}`, {
    data: {
      fields: {
        member_id: { stringValue: localId },
        public_first_name: { stringValue: "Admin" },
        public_last_initial: { stringValue: label.slice(0, 1).toUpperCase() },
        identity_verification_status: { stringValue: "verified" },
        member_tier: { stringValue: "verified" },
        is_admin: { booleanValue: true },
        is_restricted: { booleanValue: false },
        successful_handover_count: { integerValue: "0" },
        transaction_partner_count: { integerValue: "0" },
      },
    },
    headers: { Authorization: "Bearer owner" },
  });
  expect(patchRes.ok()).toBe(true);
  return { email, memberId: localId, idToken };
}

async function signInAdminPage(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 15_000 });
}

test("leaving checkout keeps the original hold while payment is pending", async ({
  browser,
  context,
  page,
  baseURL,
}) => {
  const buyer = await signIn(context);
  const otherContext = await browser.newContext({ baseURL });
  try {
    await signIn(otherContext);
    const seller = await browser.newContext();
    let sellerId: string;
    try {
      sellerId = (await signIn(seller)).uid;
    } finally {
      await seller.close();
    }
    const listing = buyer.db.collection("listings").doc();
    await listing.set({
      seller_id: sellerId,
      title: "Pending checkout hold",
      price_idr: 90000,
      revision: 0,
      status: "active",
    });
    const target = { listingId: listing.id, revision: 0 };
    const otherPage = await otherContext.newPage();
    await Promise.all([page.goto("/dashboard"), otherPage.goto("/dashboard")]);

    // A buyer can still leave an unpaid checkout before starting a payment.
    const unusedHold = await callServer<number>(otherPage, "buyer", "startListingHold", target);
    await callServer(otherPage, "buyer", "cancelListingHold", { listingId: listing.id, until: unusedHold });

    const until = await callServer<number>(page, "buyer", "startListingHold", target);
    const beginPayment = (paymentMethod: string) =>
      callServer<{ ok: boolean; session: { paymentId: string; paymentMethod: string } }>(
        page, "payments", "createSnapPaymentSession",
        { listingId: listing.id, paymentMethod, holdUntil: until },
      );
    const [payment, concurrent] = await Promise.all([beginPayment("qris"), beginPayment("qris")]);
    expect(payment.ok).toBe(true);
    expect(concurrent.session.paymentId).toBe(payment.session.paymentId);
    await callServer(page, "payments", "recordSnapBrowserReturn", {
      paymentId: payment.session.paymentId, reportedStatus: "settlement",
    });
    // Orders navigation calls this server action when checkout unmounts.
    await callServer(page, "buyer", "cancelListingHold", { listingId: listing.id, until });
    await expect(callServer(otherPage, "buyer", "startListingHold", target)).rejects.toThrow(
      "Another buyer is checking out.",
    );
    expect(await callServer(page, "buyer", "startListingHold", target)).toBe(until);
    expect((await beginPayment("virtual_account")).session).toMatchObject({
      paymentId: payment.session.paymentId, paymentMethod: "qris",
    });

    // Older revisions could create more than one pending attempt for the same hold.
    const sessions = buyer.db.collection("payment_sessions");
    const original = await sessions.doc(payment.session.paymentId).get();
    const legacy = sessions.doc();
    await legacy.set({ ...original.data(), payment_id: legacy.id });
    await callServer(page, "payments", "verifySnapPayment", {
      paymentId: legacy.id, simulatedOutcome: "expire",
    });
    await expect(callServer(otherPage, "buyer", "startListingHold", target)).rejects.toThrow(
      "Another buyer is checking out.",
    );

    await callServer(page, "payments", "verifySnapPayment", {
      paymentId: payment.session.paymentId, simulatedOutcome: "expire",
    });
    expect(await callServer<number>(otherPage, "buyer", "startListingHold", target)).toBeGreaterThan(Date.now());
  } finally {
    await otherContext.close();
  }
});

test("payment-domain classifies on-time, exact boundary, late, expired, denied, and cancelled Snap outcomes", () => {
  expect(
    classifySnapVerificationTiming({
      expiresAtMs: 10_000,
      verifiedAtMs: 10_000,
      outcome: "settlement",
    }),
  ).toEqual({ kind: "on_time", nextStatus: "paid" });

  expect(
    classifySnapVerificationTiming({
      expiresAtMs: 10_000,
      verifiedAtMs: 10_001,
      outcome: "settlement",
    }),
  ).toEqual({ kind: "late", nextStatus: "late_settlement" });

  expect(
    classifySnapVerificationTiming({
      expiresAtMs: 10_000,
      verifiedAtMs: 9_000,
      outcome: "expire",
    }),
  ).toEqual({ kind: "expired", nextStatus: "expired" });

  expect(
    classifySnapVerificationTiming({
      expiresAtMs: 10_000,
      verifiedAtMs: 9_000,
      outcome: "deny",
    }),
  ).toEqual({ kind: "failed", nextStatus: "failed" });

  expect(
    classifySnapVerificationTiming({
      expiresAtMs: 10_000,
      verifiedAtMs: 9_000,
      outcome: "cancel",
    }),
  ).toEqual({ kind: "cancelled", nextStatus: "cancelled" });

  expect(buildSnapMethodInstruction("qris", "JLK-SNAP-123").channel).toContain("QRIS");
  expect(buildSnapMethodInstruction("virtual_account", "JLK-SNAP-123").referenceCode).toMatch(
    /^8800\d+$/,
  );
  expect(buildSnapMethodInstruction("e_wallet", "JLK-SNAP-123").channel).toContain("E-Wallet");
});

test("G3-1 & G3-2: Midtrans Snap Sandbox enforces server-side verification across QRIS/VA/E-Wallet, rejects browser return as paid, and handles expiry & late settlement", async ({
  browser,
  context,
  page,
}) => {
  test.slow();
  const seller = await signIn(context, { member_tier: "trusted" });
  const listingTitle = `Snap Sandbox Camera ${randomUUID().slice(0, 8)}`;
  const listingRef = seller.db.collection("listings").doc();
  const point = { lat: -6.9175, lng: 107.6191 };
  await listingRef.set({
    seller_id: seller.uid,
    title: listingTitle,
    category: "Small electronics",
    condition: "Very Good",
    description: "Working digital camera for Snap Sandbox test.",
    condition_disclosure: "No known defects.",
    specifications: "16 MP",
    price_idr: 250000,
    public_location: { lat: point.lat + 0.003, lng: point.lng + 0.003 },
    status: "active",
    revision: 0,
    created_at: Timestamp.now(),
    updated_at: Timestamp.now(),
  });

  const buyerCtx = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    viewport: page.viewportSize() ?? { width: 1280, height: 720 },
    permissions: ["geolocation"],
    geolocation: { latitude: point.lat, longitude: point.lng },
  });

  try {
    const buyer = await signIn(buyerCtx, { member_tier: "verified", seller_activated: false });
    const buyerPage = await buyerCtx.newPage();
    await buyerPage.goto("/dashboard?mode=buy");

    await buyerPage.getByRole("button").filter({ hasText: listingTitle }).click();
    await buyerPage.getByRole("button", { name: "Buy now" }).click();
    await expect(buyerPage.getByRole("region", { name: "Checkout Escrow" })).toBeVisible();

    // 1. Virtual Account session -> simulate browser return -> MUST stay pending and NOT create order.
    await buyerPage.getByLabel(/Virtual Account/).check();
    await buyerPage.getByRole("button", { name: "Bayar via Midtrans Snap Sandbox" }).click();
    const snapSection = buyerPage.getByRole("region", { name: "Midtrans Snap Sandbox" });
    await expect(snapSection).toContainText("Virtual Account Midtrans Snap Sandbox");
    await expect(snapSection).toContainText("Paid server-side: Belum");

    await buyerPage
      .getByRole("button", { name: "Simulasi Browser Return (Tidak Menandai Paid)" })
      .click();
    await expect(snapSection).toContainText("browser_return_observed");
    await expect(snapSection).toContainText("Paid server-side: Belum");
    await expect(snapSection).toContainText("Menunggu Verifikasi Server-Side");

    const orderId = await snapSection.getByText(/^JLK-SNAP-/).innerText();
    await buyerPage.getByRole("button", { name: /^Orders/ }).click();
    await buyerPage.getByRole("button", { name: "Riwayat Snap" }).click();
    await expect(buyerPage.getByRole("region", { name: "Midtrans Snap Settlement History" })).toContainText(orderId);
    await buyerPage.goto("/dashboard?mode=buy");
    await buyerPage.getByRole("button").filter({ hasText: listingTitle }).click();
    await buyerPage.getByRole("button", { name: "Buy now" }).click();
    await buyerPage.getByRole("button", { name: "Bayar via Midtrans Snap Sandbox" }).click();
    await expect(snapSection).toContainText(orderId);
    await expect(buyerPage.getByLabel(/Virtual Account/)).toBeChecked();

    // 2. Simulate expiry -> hold is released, no order created.
    await buyerPage
      .getByText("Simulasi Edge Case Midtrans Sandbox (Late / Expiry)")
      .click();
    await buyerPage.getByRole("button", { name: "Simulasi Pembayaran Expired" }).click();
    const checkoutAlert = buyerPage.getByRole("region", { name: "Checkout Escrow" }).getByRole("alert");
    await expect(checkoutAlert).toContainText("kedaluwarsa");
    await expect(
      (await seller.db.collection("orders").where("listing_id", "==", listingRef.id).get()).empty,
    ).toBe(true);

    // 3. Start fresh hold & E-Wallet session -> simulate late settlement -> rejected without creating order.
    await buyerPage.getByRole("button", { name: "Cancel checkout" }).click();
    await buyerPage.getByRole("button", { name: "Buy now" }).click();
    await buyerPage.getByLabel(/E-Wallet/).check();
    await buyerPage.getByRole("button", { name: "Bayar via Midtrans Snap Sandbox" }).click();
    await expect(snapSection).toContainText("E-Wallet Midtrans Snap Sandbox");
    await buyerPage
      .getByText("Simulasi Edge Case Midtrans Sandbox (Late / Expiry)")
      .click();
    await buyerPage
      .getByRole("button", { name: "Simulasi Late Settlement (Setelah Expiry)" })
      .click();
    await expect(checkoutAlert).toContainText("terlambat");
    await expect(
      (await seller.db.collection("orders").where("listing_id", "==", listingRef.id).get()).empty,
    ).toBe(true);

    // 4. Start fresh hold & QRIS session -> verify on-time server-side -> order created with settlement history!
    await buyerPage.getByRole("button", { name: "Cancel checkout" }).click();
    await buyerPage.getByRole("button", { name: "Buy now" }).click();
    await buyerPage.getByLabel(/QRIS/).check();
    await buyerPage.getByRole("button", { name: "Bayar via Midtrans Snap Sandbox" }).click();
    await expect(snapSection).toContainText("QRIS Midtrans Snap Sandbox");

    // Direct Firestore client read/write to payment_sessions must be denied.
    const directRead = await buyerCtx.request.get(
      `${FIRESTORE_DOCUMENTS}/payment_sessions`,
      { headers: { Authorization: `Bearer ${buyer.idToken}` } },
    );
    expect(directRead.status()).toBe(403);

    await buyerPage
      .getByRole("button", { name: "Verifikasi Pembayaran On-Time (Server)" })
      .click();
    await expect(buyerPage.getByRole("region", { name: "Konfirmasi Pesanan" })).toBeVisible();
    await expect(buyerPage.getByRole("region", { name: "Konfirmasi Pesanan" })).toContainText(
      "JLK-SNAP-",
    );

    // Inspect settlement history & Snap history in Orders.
    await buyerPage.getByRole("button", { name: "Lihat Daftar Orders" }).click();
    await expect(buyerPage.getByText(listingTitle)).toBeVisible();
    await buyerPage.getByRole("button", { name: "Riwayat Snap" }).click();
    const snapHistory = buyerPage.getByRole("region", {
      name: "Midtrans Snap Settlement History",
    });
    await expect(snapHistory).toContainText("Kedaluwarsa (Expired)");
    await expect(snapHistory).toContainText("Terlambat Setelah Expiry (Ditolak)");
    await expect(snapHistory).toContainText("Terverifikasi Server (Paid · Escrow Held)");
  } finally {
    await buyerCtx.close();
  }
});

test("G3-3 & G3-4: Material Mismatch accepts 0-5 privacy-safe photos and Admin resolves disputes with refund_buyer or release_seller + reason", async ({
  browser,
  context,
  page,
  request,
}) => {
  test.slow();
  const seller = await signIn(context, { member_tier: "trusted" });
  const point = { lat: -6.9175, lng: 107.6191 };
  const admin1 = await createAdminAccount(request, "adminone");

  const buyerCtx = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    viewport: page.viewportSize() ?? { width: 1280, height: 720 },
  });
  const bystanderCtx = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
  });
  const adminCtx = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    viewport: page.viewportSize() ?? { width: 1280, height: 720 },
  });

  try {
    const buyer = await signIn(buyerCtx, { member_tier: "verified", seller_activated: false });
    await signIn(bystanderCtx);
    const buyerPage = await buyerCtx.newPage();
    await buyerPage.goto("/dashboard");
    const adminPage = await adminCtx.newPage();
    await signInAdminPage(adminPage, admin1.email);

    // Seed two scheduled handover orders (Order A -> 2 photos + refund_buyer; Order B -> 0 photos + release_seller).
    const orderARef = seller.db.collection("orders").doc();
    const orderBRef = seller.db.collection("orders").doc();
    const listingARef = seller.db.collection("listings").doc();
    const listingBRef = seller.db.collection("listings").doc();
    const titleA = `Mismatch Lamp ${randomUUID().slice(0, 6)}`;
    const titleB = `Mismatch Kettle ${randomUUID().slice(0, 6)}`;

    await Promise.all([
      listingARef.set({
        seller_id: seller.uid,
        title: titleA,
        category: "Portable household goods",
        condition: "Good",
        description: "Desk lamp",
        price_idr: 90000,
        status: "reserved",
        public_location: { lat: point.lat + 0.002, lng: point.lng + 0.002 },
        created_at: Timestamp.now(),
        updated_at: Timestamp.now(),
      }),
      listingBRef.set({
        seller_id: seller.uid,
        title: titleB,
        category: "Portable household goods",
        condition: "Like New",
        description: "Electric kettle",
        price_idr: 140000,
        status: "reserved",
        public_location: { lat: point.lat + 0.002, lng: point.lng + 0.002 },
        created_at: Timestamp.now(),
        updated_at: Timestamp.now(),
      }),
      orderARef.set({
        listing_id: listingARef.id,
        buyer_id: buyer.uid,
        seller_id: seller.uid,
        listing_snapshot: {
          title: titleA,
          category: "Portable household goods",
          condition: "Good",
          price_idr: 90000,
          photo_data_url: null,
        },
        payment_method: "qris",
        escrow_status: "held",
        status: "handover_scheduled",
        handover_point: point,
        handover_address: "Taman Kota Bandung",
        handover_time: "15:00",
        buyer_satisfied: false,
        created_at: Timestamp.now(),
        updated_at: Timestamp.now(),
      }),
      orderBRef.set({
        listing_id: listingBRef.id,
        buyer_id: buyer.uid,
        seller_id: seller.uid,
        listing_snapshot: {
          title: titleB,
          category: "Portable household goods",
          condition: "Like New",
          price_idr: 140000,
          photo_data_url: null,
        },
        payment_method: "virtual_account",
        escrow_status: "held",
        status: "handover_scheduled",
        handover_point: point,
        handover_address: "Alun-Alun Bandung",
        handover_time: "16:00",
        buyer_satisfied: false,
        created_at: Timestamp.now(),
        updated_at: Timestamp.now(),
      }),
    ]);

    // Upload 2 complaint photos via /api/photos?purpose=complaint.
    const png = await createSamplePng();
    const photoIds: string[] = [];
    for (let i = 0; i < 2; i++) {
      const uploadRes = await buyerCtx.request.post("/api/photos?purpose=complaint", {
        headers: { "Content-Type": "image/png" },
        data: png,
      });
      expect(uploadRes.status()).toBe(201);
      photoIds.push(((await uploadRes.json()) as { id: string }).id);
    }

    // Excluded non-mismatch reason must be rejected server-side.
    await expect(
      callServer(buyerPage, "orders", "submitMaterialMismatch", {
        orderId: orderARef.id,
        reason: "changed-mind",
        note: "I just changed my mind about buying this.",
        photoIds: [],
      }),
    ).rejects.toThrow(/Material Mismatch/);

    // Non-admin cannot resolve dispute.
    const nonAdminRes = await callServer<{ ok: boolean; message?: string }>(
      buyerPage,
      "orders",
      "adminResolveDispute",
      {
        orderId: orderARef.id,
        decision: "refund_buyer",
        reason: "Unauthorized attempt",
      },
    );
    expect(nonAdminRes.ok).toBe(false);

    // Buyer submits Material Mismatch on Order A with 2 photos, and on Order B with 0 photos.
    const mismatchA = await callServer<{ ok: boolean; order: { disputePhotoUrls: string[] } }>(
      buyerPage,
      "orders",
      "submitMaterialMismatch",
      {
        orderId: orderARef.id,
        reason: "Cacat tidak disebutkan",
        note: "Lampu retak di bagian kap belakang yang tidak tertulis di deskripsi.",
        photoIds,
      },
    );
    expect(mismatchA.ok).toBe(true);
    expect(mismatchA.order.disputePhotoUrls).toHaveLength(2);

    const mismatchB = await callServer<{ ok: boolean; order: { disputePhotoUrls: string[] } }>(
      buyerPage,
      "orders",
      "submitMaterialMismatch",
      {
        orderId: orderBRef.id,
        reason: "Ukuran atau kelengkapan tidak sesuai",
        note: "Tutup teko listrik tidak ada saat serah-terima.",
        photoIds: [],
      },
    );
    expect(mismatchB.ok).toBe(true);
    expect(mismatchB.order.disputePhotoUrls).toHaveLength(0);

    // Privacy check on complaint photo: Buyer, Seller, and Admin can read; bystander gets 404.
    expect((await buyerCtx.request.get(`/api/photos?id=${photoIds[0]}`)).status()).toBe(200);
    expect((await context.request.get(`/api/photos?id=${photoIds[0]}`)).status()).toBe(200);
    expect((await adminCtx.request.get(`/api/photos?id=${photoIds[0]}`)).status()).toBe(200);
    expect((await bystanderCtx.request.get(`/api/photos?id=${photoIds[0]}`)).status()).toBe(404);

    // Seller escalates Order B to Admin mediation.
    await page.goto("/dashboard");
    const escalateRes = await callServer<{ ok: boolean; order: { status: string } }>(
      page,
      "orders",
      "escalateOrderDispute",
      { orderId: orderBRef.id },
    );
    expect(escalateRes.ok).toBe(true);
    expect(escalateRes.order.status).toBe("under_review");

    // Admin opens /admin and resolves Order A (refund_buyer) and Order B (release_seller) with reasons.
    await adminPage.getByRole("link", { name: "Admin Console" }).click();
    await expect(adminPage).toHaveURL(/\/admin$/);

    const cardA = adminPage.getByRole("article", { name: `Dispute for ${titleA}` });
    await expect(cardA).toBeVisible();
    await expect(cardA.locator("img")).toHaveCount(2);
    await expect(cardA.getByRole("button", { name: "Refund Buyer" })).toBeEnabled();
    await cardA
      .getByLabel("Admin resolution reason (required)")
      .fill("Foto bukti menunjukkan retak signifikan yang tidak diungkapkan Seller.");
    await cardA.getByRole("button", { name: "Refund Buyer" }).click();
    await expect(adminPage.getByRole("status")).toContainText("Refunded Buyer", {
      timeout: 15_000,
    });

    const cardB = adminPage.getByRole("article", { name: `Dispute for ${titleB}` });
    await expect(cardB).toBeVisible();
    await expect(cardB).toContainText("No evidence photos attached");
    await expect(cardB.getByRole("button", { name: "Release to Seller" })).toBeEnabled();
    await cardB
      .getByLabel("Admin resolution reason (required)")
      .fill("Kelengkapan sesuai deskripsi iklan dan disepakati kedua pihak.");
    await cardB.getByRole("button", { name: "Release to Seller" }).click();
    await expect(adminPage.getByRole("status")).toContainText("Released Escrow to Seller", {
      timeout: 15_000,
    });

    // Verify Firestore outcomes for both orders and listings.
    const [finalA, finalB, finalListA, finalListB] = await Promise.all([
      orderARef.get(),
      orderBRef.get(),
      listingARef.get(),
      listingBRef.get(),
    ]);
    expect(finalA.get("status")).toBe("refunded");
    expect(finalA.get("escrow_status")).toBe("refunded");
    expect(finalA.get("dispute_resolution_decision")).toBe("refund_buyer");
    expect(finalListA.get("status")).toBe("active");

    expect(finalB.get("status")).toBe("completed");
    expect(finalB.get("escrow_status")).toBe("released");
    expect(finalB.get("dispute_resolution_decision")).toBe("release_seller");
    expect(finalListB.get("status")).toBe("sold");
  } finally {
    await buyerCtx.close();
    await bystanderCtx.close();
    await adminCtx.close();
  }
});

test("G3-5 & G3-6: immediate-danger Safety Report holds Escrow & blocks contact, confirmed finding restricts account, and different Admin resolves Safety Appeal", async ({
  browser,
  context,
  page,
  request,
}) => {
  test.slow();
  const seller = await signIn(context, { member_tier: "trusted" });
  const point = { lat: -6.9175, lng: 107.6191 };
  const admin1 = await createAdminAccount(request, "adminfirst");
  const admin2 = await createAdminAccount(request, "adminsecond");

  const buyerCtx = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    viewport: page.viewportSize() ?? { width: 1280, height: 720 },
  });
  const admin1Ctx = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    viewport: page.viewportSize() ?? { width: 1280, height: 720 },
  });
  const admin2Ctx = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    viewport: page.viewportSize() ?? { width: 1280, height: 720 },
  });

  try {
    const buyer = await signIn(buyerCtx, { member_tier: "verified", seller_activated: false });
    const buyerPage = await buyerCtx.newPage();
    const admin1Page = await admin1Ctx.newPage();
    const admin2Page = await admin2Ctx.newPage();
    await signInAdminPage(admin1Page, admin1.email);
    await signInAdminPage(admin2Page, admin2.email);

    const listingRef = seller.db.collection("listings").doc();
    const orderRef = seller.db.collection("orders").doc();
    const title = `Safety Item ${randomUUID().slice(0, 6)}`;
    await Promise.all([
      listingRef.set({
        seller_id: seller.uid,
        title,
        category: "Books",
        condition: "Good",
        description: "Test book",
        price_idr: 55000,
        status: "reserved",
        public_location: { lat: point.lat + 0.002, lng: point.lng + 0.002 },
        created_at: Timestamp.now(),
        updated_at: Timestamp.now(),
      }),
      orderRef.set({
        listing_id: listingRef.id,
        buyer_id: buyer.uid,
        seller_id: seller.uid,
        listing_snapshot: {
          title,
          category: "Books",
          condition: "Good",
          price_idr: 55000,
          photo_data_url: null,
        },
        payment_method: "qris",
        escrow_status: "held",
        status: "handover_scheduled",
        handover_point: point,
        handover_address: "Balai Kota Bandung",
        handover_time: "14:00",
        buyer_satisfied: false,
        created_at: Timestamp.now(),
        updated_at: Timestamp.now(),
      }),
    ]);

    // 1. Buyer files immediate-danger Safety Report from Orders UI.
    await buyerPage.goto("/dashboard", { waitUntil: "networkidle" });
    await buyerPage.getByRole("button", { name: /^Orders/ }).click();
    await expect(buyerPage.getByRole("main", { name: "Orders", exact: true })).toBeVisible({
      timeout: 10_000,
    });
    await expect(buyerPage.getByText(title)).toBeVisible();
    await buyerPage.getByRole("button", { name: "Laporkan Bahaya / Safety Report" }).click();
    const secretIncidentText = "Seller mengancam secara fisik di titik temu.";
    await buyerPage.getByLabel("Deskripsi Kejadian").fill(secretIncidentText);
    await buyerPage.getByLabel("Label Bukti (opsional)").fill("Catatan saksi pribadi");
    await buyerPage.getByRole("button", { name: "Kirim Safety Report" }).click();

    await expect(buyerPage.getByText("Safety Hold Active · Completion Clock Paused")).toBeVisible();

    // Verify Safety Hold on order & Escrow held, and handover confirmation is blocked.
    const heldOrder = await orderRef.get();
    expect(heldOrder.get("safety_hold")).toBe(true);
    expect(heldOrder.get("safety_hold_active")).toBe(true);
    expect(heldOrder.get("completion_pause_intervals")).toContainEqual(
      expect.objectContaining({ kind: "safety_hold", ended_at_ms: null }),
    );
    expect(heldOrder.get("escrow_status")).toBe("held");
    const reportId = heldOrder.get("safety_report_id") as string;
    expect(reportId).toBeTruthy();

    await page.goto("/dashboard");
    const confirmWhileHold = await callServer<{ ok: boolean; message?: string }>(
      buyerPage,
      "orders",
      "confirmOrderReceivedAndSatisfied",
      { orderId: orderRef.id },
    );
    expect(confirmWhileHold.ok).toBe(false);
    expect(confirmWhileHold.message).toContain("Safety Hold");

    // Reported seller is NOT restricted before review and NEVER sees reporter's private details.
    await page.reload();
    await expect(page.getByRole("heading", { name: "Trusted Member" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Open Seller workspace" })).toBeVisible();
    const sellerFindings = await callServer<unknown[]>(page, "safety", "getMySafetyFindings");
    expect(sellerFindings).toEqual([]);

    // Direct client access to safety_reports must be denied by Firestore rules.
    const rulesRes = await request.get(`${FIRESTORE_DOCUMENTS}/safety_reports/${reportId}`, {
      headers: { Authorization: `Bearer ${seller.idToken}` },
    });
    expect(rulesRes.status()).toBe(403);

    // 2. Admin 1 confirms safety finding with a redacted explanation.
    await admin1Page.goto("/admin");
    const reportCard1 = admin1Page.getByRole("article", {
      name: `Safety report ${reportId}`,
    });
    await expect(reportCard1).toBeVisible();
    await expect(reportCard1.getByRole("button", { name: "Confirm Finding" })).toBeEnabled();
    await reportCard1
      .getByLabel(/Redacted explanation/)
      .fill("Laporan bahaya fisik dikonfirmasi; akses marketplace dibatasi sementara.");
    await reportCard1.getByRole("button", { name: "Confirm Finding" }).click();
    await expect(admin1Page.getByRole("status")).toContainText("Confirmed safety finding", {
      timeout: 15_000,
    });

    // Held order is refunded and seller account is restricted.
    const settledOrder = await orderRef.get();
    expect(settledOrder.get("escrow_status")).toBe("refunded");
    expect(settledOrder.get("status")).toBe("refunded");
    expect(settledOrder.get("safety_hold_active")).toBe(false);
    expect(settledOrder.get("completion_pause_intervals")).toContainEqual(
      expect.objectContaining({ kind: "safety_hold", ended_at_ms: expect.any(Number) }),
    );

    // 3. Restricted seller opens /dashboard: sees redacted finding (NOT reporter secret text) and submits Safety Appeal.
    await page.goto("/dashboard");
    await expect(page.getByText("This account cannot enter the marketplace.")).toBeVisible();
    const appealSection = page.getByRole("region", { name: "Safety finding and appeal" });
    await expect(appealSection).toContainText(
      "Laporan bahaya fisik dikonfirmasi; akses marketplace dibatasi sementara.",
    );
    await expect(page.locator("body")).not.toContainText(secretIncidentText);
    await expect(page.locator("body")).not.toContainText("Catatan saksi pribadi");

    await appealSection
      .getByLabel("Submit one Safety Appeal (within 7 days)")
      .fill("Saya tidak berada di lokasi tersebut dan terjadi kesalahpahaman.");
    await appealSection.getByRole("button", { name: "Submit Safety Appeal" }).click();
    await expect(appealSection).toContainText("Appeal status: pending");

    // 4. Admin 1 (initial reviewer) cannot resolve the appeal.
    await admin1Page.getByRole("button", { name: "Refresh queue" }).click();
    await expect(reportCard1).toContainText(
      "A different Admin account must resolve this appeal.",
    );
    const sameReviewerAttempt = await callServer<{ ok: boolean; message?: string }>(
      admin1Page,
      "safety",
      "adminResolveSafetyAppeal",
      {
        reportId,
        outcome: "overturned",
        writtenOutcome: "Same reviewer attempt",
      },
    );
    expect(sameReviewerAttempt.ok).toBe(false);

    // 5. Admin 2 (different reviewer) overturns the finding -> seller access restored!
    await admin2Page.goto("/admin");
    const reportCard2 = admin2Page.getByRole("article", {
      name: `Safety report ${reportId}`,
    });
    await expect(reportCard2).toBeVisible();
    await expect(reportCard2.getByRole("button", { name: "Overturn Finding" })).toBeEnabled();
    await reportCard2
      .getByLabel("Written appeal decision")
      .fill("Setelah peninjauan ulang oleh Admin kedua, pembatasan akun dicabut.");
    await reportCard2.getByRole("button", { name: "Overturn Finding" }).click();
    await expect(admin2Page.getByRole("status")).toContainText("Appeal overturned", {
      timeout: 15_000,
    });

    await page.reload();
    await expect(page.getByRole("heading", { name: "Verified Member" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Open Seller workspace" })).toBeVisible();
  } finally {
    await buyerCtx.close();
    await admin1Ctx.close();
    await admin2Ctx.close();
  }
});
