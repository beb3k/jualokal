import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { getAuth } from "firebase-admin/auth";
import { Timestamp } from "firebase-admin/firestore";
import { signIn } from "./emulator-member";

test("Buyer Discovery Map/List toggle, dynamic category tabs, Woodbu preview swap, single-item Buy flow, and dashboard controls", async ({
  page,
  context,
}, info) => {
  const { uid, db } = await signIn(context, { member_tier: "verified", seller_activated: false });
  const profiles = db.collection("member_profiles");
  const listings = db.collection("listings");
  const origin = { lat: info.project.name === "phone" ? 3.5 : 4.5, lng: 92 };
  const cleanup = [profiles.doc(uid)];

  const sellerRef = profiles.doc();
  const farSellerRef = profiles.doc();
  cleanup.push(sellerRef, farSellerRef);
  const batch = db.batch();
  batch.set(sellerRef, {
    public_first_name: "Nadia",
    public_last_initial: "K",
    member_tier: "trusted",
    home_anchor: { lat: origin.lat + 0.005, lng: origin.lng + 0.002 },
    public_location: { lat: origin.lat + 0.004, lng: origin.lng + 0.002 },
  });
  batch.set(farSellerRef, {
    public_first_name: "Far",
    public_last_initial: "S",
    member_tier: "verified",
    home_anchor: { lat: origin.lat + 0.25, lng: origin.lng + 0.002 },
    public_location: { lat: origin.lat + 0.25, lng: origin.lng + 0.002 },
  });

  const makeListing = (
    sellerId: string,
    title: string,
    category: string,
    priceIdr: number,
    publishedMs: number,
    latOffset = 0.005,
  ) => {
    const ref = listings.doc();
    cleanup.push(ref);
    batch.set(ref, {
      seller_id: sellerId,
      title,
      description: `Well kept ${title} ready for local handover.`,
      condition_disclosure: `No major wear on ${title}.`,
      condition: "Very Good",
      category,
      price_idr: priceIdr,
      status: "active",
      public_location: { lat: origin.lat + latOffset, lng: origin.lng + 0.002 },
      created_at: Timestamp.fromMillis(publishedMs),
    });
    return ref;
  };

  const now = Date.now();
  const suffix = randomUUID().slice(0, 6);
  const watchTitle = `Brass field watch ${suffix}`;
  const bagTitle = `Canvas messenger bag ${suffix}`;
  const cameraTitle = `Compact film camera ${suffix}`;
  const farBookTitle = `Out of range novel ${suffix}`;

  makeListing(sellerRef.id, watchTitle, "Accessories", 185000, now - 10_000);
  makeListing(sellerRef.id, bagTitle, "Accessories", 240000, now - 20_000);
  const cameraRef = makeListing(
    sellerRef.id,
    cameraTitle,
    "Small electronics",
    420000,
    now - 30_000,
  );
  // Out of 10 km discovery radius -> must NOT appear in dynamic category tabs
  makeListing(farSellerRef.id, farBookTitle, "Books", 50000, now - 40_000, 0.25);

  await batch.commit();

  try {
    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation({ latitude: origin.lat, longitude: origin.lng });

    // 1. Dashboard overview motion controls
    await page.goto("/dashboard", { waitUntil: "networkidle" });
    const filterGroup = page.getByRole("group", { name: "Filter handover count" });
    await expect(filterGroup).toHaveAttribute("data-active-index", "0");
    await filterGroup.getByRole("button", { name: "Buy" }).click();
    await expect(filterGroup).toHaveAttribute("data-active-index", "1");
    await filterGroup.getByRole("button", { name: "Sell" }).click();
    await expect(filterGroup).toHaveAttribute("data-active-index", "2");

    await page.getByRole("button", { name: "Next card slide" }).click();
    await expect(page.getByRole("region", { name: "Incoming messages" })).toBeVisible();
    await page.getByRole("button", { name: "Previous card slide" }).click();
    await expect(page.getByRole("region", { name: "Trust Summary" })).toBeVisible();

    // 2. Open Nearby Discovery -> defaults to Map view
    await page.getByRole("button", { name: "Browse nearby listings (10 km)" }).click();
    const viewToggle = page.getByRole("group", { name: "Discovery view" });
    await expect(viewToggle.getByRole("button", { name: "Map" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByRole("region", { name: "Nearby sellers map" })).toBeVisible();
    await expect(page.getByLabel("Category filter")).toBeVisible();

    // 3. Switch to List view -> map replaced, header dropdown hidden, dynamic category tabs shown
    await viewToggle.getByRole("button", { name: "List" }).click();
    await expect(viewToggle.getByRole("button", { name: "List" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByRole("region", { name: "Nearby sellers map" })).toHaveCount(0);
    await expect(page.getByLabel("Category filter")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Refresh nearby listings" })).toBeVisible();

    const catTabs = page.getByRole("tablist", {
      name: "Filter nearby listings by available category",
    });
    const tabTexts = await catTabs.getByRole("tab").allInnerTexts();
    const cleanLabels = tabTexts.map((t) => t.replace(/\d+/g, "").trim());
    expect(cleanLabels).toEqual(["All", "Accessories", "Small electronics"]);
    await expect(catTabs.getByRole("tab", { name: /Books/ })).toHaveCount(0);

    // No cart or Add to cart anywhere
    await expect(page.getByRole("button", { name: /add to cart|cart/i })).toHaveCount(0);

    // 4. Rapid thumbnail selection keeps preview title, price, and purchase target in sync
    const preview = page.getByLabel("Selected listing preview");
    const rail = page.getByLabel("Nearby listing thumbnails");
    await rail
      .locator(`button[data-copy="0"][data-listing-id]`, { hasText: bagTitle })
      .click();
    await rail
      .locator(`button[data-copy="0"][data-listing-id]`, { hasText: cameraTitle })
      .click();

    await expect(preview.getByRole("heading", { level: 1 })).toHaveText(cameraTitle);
    await expect(preview).toContainText(/Rp\s?420\.000/);

    // 5. Filtering keeps current selection if it still belongs to the filtered category
    await catTabs.getByRole("tab", { name: /Small electronics/ }).click();
    await expect(preview.getByRole("heading", { level: 1 })).toHaveText(cameraTitle);

    // Switching to Accessories replaces selection cleanly with an Accessories item
    await catTabs.getByRole("tab", { name: /Accessories/ }).click();
    await expect(preview.getByRole("heading", { level: 1 })).toHaveText(watchTitle);

    // Switching back to All preserves the selected Accessories item
    await catTabs.getByRole("tab", { name: /All/ }).click();
    await expect(preview.getByRole("heading", { level: 1 })).toHaveText(watchTitle);

    // 6. Select camera again, open Details & Chat drawer, then start single-item Buy flow
    await rail
      .locator(`button[data-copy="0"][data-listing-id]`, { hasText: cameraTitle })
      .click();
    await expect(preview.getByRole("heading", { level: 1 })).toHaveText(cameraTitle);

    await preview.getByRole("button", { name: "Details & Chat" }).click();
    const detailsDialog = page.getByRole("dialog", { name: "Listing details" });
    await expect(detailsDialog).toBeVisible();
    await expect(detailsDialog).toContainText(`No major wear on ${cameraTitle}.`);
    await detailsDialog.getByRole("button", { name: "Close panel" }).click();
    await expect(detailsDialog).toHaveCount(0);

    // Browsing/selecting never initiated a hold before clicking Buy now
    expect((await cameraRef.get()).get("hold_until_ms")).toBeUndefined();

    // Clicking Buy now starts single-item Checkout Escrow drawer for the selected listing only
    await preview.getByRole("button", { name: "Buy now" }).click();
    const checkoutDialog = page.getByRole("dialog", { name: "Checkout Escrow" });
    await expect(checkoutDialog).toBeVisible();
    await expect(checkoutDialog).toContainText(cameraTitle);
    await expect(checkoutDialog).toContainText(/Rp\s?420\.000/);

    await checkoutDialog.getByRole("button", { name: "Cancel checkout" }).click();
    await expect(checkoutDialog).toHaveCount(0);

    // 7. Empty state via Local test location in List view
    await page.getByText("Local test location", { exact: true }).click();
    await page.getByLabel("Test latitude").fill("0");
    await page.getByLabel("Test longitude").fill("0");
    await page.getByRole("button", { name: "Use test location" }).click();
    await expect(page.getByRole("heading", { name: "No nearby listings yet" })).toBeVisible();
  } finally {
    const cleanupBatch = db.batch();
    for (const ref of cleanup) cleanupBatch.delete(ref);
    await cleanupBatch.commit();
    await getAuth().deleteUser(uid);
  }
});

test("List view respects prefers-reduced-motion with immediate selection swap and no auto-drift", async ({
  page,
  context,
}, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { uid, db } = await signIn(context, { member_tier: "verified", seller_activated: false });
  const profiles = db.collection("member_profiles");
  const listings = db.collection("listings");
  const origin = { lat: info.project.name === "phone" ? 5.5 : 6.5, lng: 93 };
  const cleanup = [profiles.doc(uid)];

  const sellerRef = profiles.doc();
  cleanup.push(sellerRef);
  const batch = db.batch();
  batch.set(sellerRef, {
    public_first_name: "Budi",
    public_last_initial: "T",
    member_tier: "verified",
    home_anchor: { lat: origin.lat + 0.003, lng: origin.lng + 0.001 },
    public_location: { lat: origin.lat + 0.004, lng: origin.lng + 0.002 },
  });

  const now = Date.now();
  const suffix = randomUUID().slice(0, 6);
  const titles = [
    `Item One ${suffix}`,
    `Item Two ${suffix}`,
    `Item Three ${suffix}`,
    `Item Four ${suffix}`,
  ];
  titles.forEach((title, idx) => {
    const ref = listings.doc();
    cleanup.push(ref);
    batch.set(ref, {
      seller_id: sellerRef.id,
      title,
      description: `Description for ${title}.`,
      condition: "Good",
      category: "Accessories",
      price_idr: 50000 + idx * 10000,
      status: "active",
      public_location: { lat: origin.lat + 0.003, lng: origin.lng + 0.001 },
      created_at: Timestamp.fromMillis(now - idx * 5_000),
    });
  });
  await batch.commit();

  try {
    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation({ latitude: origin.lat, longitude: origin.lng });
    await page.goto("/dashboard?mode=buy", { waitUntil: "networkidle" });

    const viewToggle = page.getByRole("group", { name: "Discovery view" });
    await expect(async () => {
      await viewToggle.getByRole("button", { name: "List" }).click();
      await expect(page.getByLabel("Selected listing preview")).toBeVisible({ timeout: 1200 });
    }).toPass();

    const preview = page.getByLabel("Selected listing preview");
    await expect(preview.getByRole("heading", { level: 1 })).toHaveText(titles[0]);

    const rail = page.getByLabel("Nearby listing thumbnails");
    const beforeScroll = await rail.evaluate((el) => ({ top: el.scrollTop, left: el.scrollLeft }));
    await page.waitForTimeout(450);
    const afterScroll = await rail.evaluate((el) => ({ top: el.scrollTop, left: el.scrollLeft }));
    expect(afterScroll).toEqual(beforeScroll);

    // Selection swaps immediately without waiting 380ms
    await rail
      .locator(`button[data-copy="0"][data-listing-id]`, { hasText: titles[2] })
      .click();
    await expect(preview.getByRole("heading", { level: 1 })).toHaveText(titles[2], {
      timeout: 300,
    });
  } finally {
    const cleanupBatch = db.batch();
    for (const ref of cleanup) cleanupBatch.delete(ref);
    await cleanupBatch.commit();
    await getAuth().deleteUser(uid);
  }
});
