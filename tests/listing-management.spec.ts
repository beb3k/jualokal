import { expect, test, type Page } from "@playwright/test";
import { getSellerListingQuota, SELLER_LISTING_CONDITIONS } from "../src/seller-domain";

import { randomUUID } from "node:crypto";
import { Timestamp } from "firebase-admin/firestore";
import sharp from "sharp";
import { signIn } from "./emulator-member";

test("member tiers allow 2, 5 and 10 active listings and all five condition grades", () => {
  expect([
    getSellerListingQuota("basic"),
    getSellerListingQuota("verified"),
    getSellerListingQuota("trusted"),
  ]).toEqual([2, 5, 10]);
  expect(SELLER_LISTING_CONDITIONS).toEqual(["Like New", "Very Good", "Good", "Fair", "Needs Repair"]);
});

async function call(page: Page, action: string, data: object, domain = "seller") {
  return page.evaluate(
    async ({ action, data, domain }) => {
      const path = "/src/utils/" + domain + ".ts";
      const api = await import(/* @vite-ignore */ path);
      return api[action]({ data });
    },
    { action, data, domain },
  );
}

const fields = {
  title: "Test book",
  category: "Books",
  condition: "Very Good",
  description: "Hardback book.",
  disclosure: "Small mark on the cover.",
  specifications: "200 pages",
  priceIdr: 14501,
};

test("only the activated owner can manage a listing, subject to the current tier cap", async ({
  page,
  context,
  browser,
}) => {
  const { uid, db } = await signIn(context, { member_tier: "basic", seller_activated: false });
  await page.goto("/dashboard?mode=buy");
  await expect(async () => {
    await page.getByRole("button", { name: "Publish a listing" }).click();
    await expect(page.getByRole("dialog", { name: "Seller Activation" })).toBeVisible({ timeout: 1200 });
  }).toPass();
  const png = await sharp({ create: { width: 12, height: 12, channels: 3, background: "red" } })
    .png()
    .toBuffer();
  async function upload() {
    const result = await context.request.post("/api/photos", {
      headers: { "Content-Type": "image/png" },
      data: png,
    });
    expect(result.status()).toBe(201);
    return (await result.json()).id as string;
  }
  const first = { ...fields, title: "Book " + randomUUID(), photoIds: [await upload()] };
  expect(await call(page, "createSellerListing", first)).toMatchObject({
    ok: false,
    message: /Activation/,
  });
  const profile = db.collection("member_profiles").doc(uid);
  await profile.update({ seller_activated: true, seller_tier: "trusted" });
  await expect(call(page, "createSellerListing", { ...first, disclosure: " " })).rejects.toThrow();
  const published = await call(page, "createSellerListing", first);
  expect(published).toMatchObject({
    ok: true,
    listing: {
      disclosure: fields.disclosure,
      specifications: fields.specifications,
      condition: "Very Good",
    },
  });
  const { id, revision, createdAtMs } = published.listing;
  const target = { listingId: id, revision };
  const other = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    permissions: ["geolocation"],
    geolocation: { latitude: -6.9, longitude: 107.61 },
  });
  try {
    const outsider = await signIn(other);
    const stranger = await other.newPage();
    await stranger.goto("/dashboard");
    for (const action of ["pause", "delete"])
      expect(await call(stranger, "changeSellerListingStatus", { ...target, action })).toMatchObject({
        ok: false,
      });
    expect(
      await call(stranger, "editSellerListing", { ...target, ...first, title: "Changed title" }),
    ).toMatchObject({ ok: false });
    const rules = await context.request.patch(
      `http://127.0.0.1:8080/v1/projects/demo-jualokal/databases/(default)/documents/listings/${id}?updateMask.fieldPaths=title`,
      {
        headers: { Authorization: "Bearer " + outsider.idToken },
        data: { fields: { title: { stringValue: "Direct write" } } },
      },
    );
    expect(rules.status()).toBe(403);
    await stranger.getByRole("button", { name: "Browse nearby listings (10 km)" }).click();
    await stranger.getByRole("button").filter({ hasText: first.title }).click();
    await stranger.getByRole("button", { name: "Buy now" }).click();
    await expect(stranger.getByRole("button", { name: "Cancel checkout" })).toBeVisible();
    const doc = db.collection("listings").doc(id);
    const deadline = (await doc.get()).get("hold_until_ms");
    expect(deadline - Date.now()).toBeGreaterThan(4 * 60_000);
    expect(deadline - Date.now()).toBeLessThanOrEqual(5 * 60_000);
    for (const action of ["pause", "delete"])
      expect(await call(page, "changeSellerListingStatus", { ...target, action })).toMatchObject({
        ok: false,
        message: /locked/,
      });
    expect(await call(page, "editSellerListing", { ...first, ...target })).toMatchObject({
      ok: false,
      message: /locked/,
    });
    await stranger.getByRole("button", { name: "Cancel checkout" }).click();
    await expect.poll(async () => (await doc.get()).get("hold_until_ms")).toBeUndefined();

    const extra = await Promise.all([upload(), upload()]);
    const race = await Promise.all(
      extra.map((photo) => call(page, "createSellerListing", { ...fields, photoIds: [photo] })),
    );
    expect(race.filter((r) => r.ok)).toHaveLength(1);
    expect(race.find((r) => !r.ok).message).toContain("2 active listings");
    const third = { ...fields, photoIds: [extra[race.findIndex((r) => !r.ok)]] };
    const paused = await call(page, "changeSellerListingStatus", { ...target, action: "pause" });
    expect(paused.listing).toMatchObject({ status: "paused", createdAtMs });
    expect(await call(page, "createSellerListing", third)).toMatchObject({ ok: true });
    expect(
      await call(page, "changeSellerListingStatus", {
        listingId: id,
        revision: paused.listing.revision,
        action: "reactivate",
      }),
    ).toMatchObject({ ok: false, message: /2 active/ });
    await profile.update({ identity_verification_status: "verified", member_tier: "verified" });
    const active = await call(page, "changeSellerListingStatus", {
      listingId: id,
      revision: paused.listing.revision,
      action: "reactivate",
    });
    expect(active.listing).toMatchObject({ status: "active", createdAtMs });
    const holdUntil = await call(
      stranger,
      "startListingHold",
      { listingId: id, revision: active.listing.revision },
      "buyer",
    );
    expect(
      await call(
        stranger,
        "createBuyerOrder",
        { listingId: id, paymentMethod: "qris", holdUntil: deadline },
        "buyer",
      ),
    ).toMatchObject({ ok: false });
    expect(
      await call(
        stranger,
        "createBuyerOrder",
        { listingId: id, paymentMethod: "qris", holdUntil },
        "buyer",
      ),
    ).toMatchObject({ ok: true });
    expect(
      await call(page, "editSellerListing", {
        ...first,
        listingId: id,
        revision: active.listing.revision,
      }),
    ).toMatchObject({ ok: false, message: /locked/ });
    for (const action of ["delete", "pause"])
      expect(
        await call(page, "changeSellerListingStatus", {
          listingId: id,
          revision: active.listing.revision,
          action,
        }),
      ).toMatchObject({ ok: false, message: /locked/ });
  } finally {
    await other.close();
  }
});

test("seller edits an older listing, keeps its original cover and publication time, then pauses, reactivates and deletes it", async ({
  context,
  page,
}) => {
  const { uid, db } = await signIn(context);
  const title = "Camera " + randomUUID();
  const ref = db.collection("listings").doc();
  const published = Timestamp.fromMillis(1710000000000);
  const jpeg = await sharp({ create: { width: 16, height: 16, channels: 3, background: "navy" } })
    .jpeg()
    .toBuffer();
  const legacy = "data:image/jpeg;base64," + jpeg.toString("base64");
  await ref.set({
    seller_id: uid,
    title,
    category: "Small electronics",
    condition: "Good",
    description: "A working camera.",
    price_idr: 20000,
    photo_data_url: legacy,
    created_at: published,
    updated_at: published,
    status: "active",
    public_location: { lat: -6.9, lng: 107.6 },
  });
  await page.goto("/dashboard?mode=sell");
  const card = page.locator(".seller-listing-card").filter({ hasText: title });
  await expect(async () => {
    if (!(await page.getByRole("region", { name: "My Listings" }).isVisible())) {
      await page.getByRole("button", { name: /My Listings/ }).click();
    }
    await expect(card).toBeVisible({ timeout: 1200 });
    await card.getByRole("button", { name: "Edit" }).click();
    await expect(page.getByLabel("Condition disclosure")).toBeVisible({ timeout: 1200 });
  }).toPass();
  await expect(page.getByRole("img", { name: "Photo 1", exact: true })).toHaveAttribute("src", legacy);
  await page.getByLabel("Condition grade").selectOption("Very Good");
  await page.getByLabel("Condition disclosure").fill("Small scratch on the grip.");
  await page.getByLabel("Measurements and specifications (optional)").fill("35 mm lens");
  await page
    .getByLabel("Add photos")
    .setInputFiles({ name: "lens.jpg", mimeType: "image/jpeg", buffer: jpeg });
  await page.getByRole("button", { name: "Make photo 2 the cover" }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Listing updated.", { exact: true })).toBeVisible();
  await expect(card.getByText("Very Good")).toBeVisible();
  const updated = (await ref.get()).data()!;
  expect(updated.created_at.toMillis()).toBe(published.toMillis());
  expect(updated.photo_ids[1]).toBe("legacy");
  expect(updated.photo_data_url).toBe(legacy);
  await card.getByRole("button", { name: "Pause" }).click();
  await expect(card.getByText("Paused", { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "Reactivate" }).click();
  await expect(card.getByText("Active", { exact: true })).toBeVisible();
  await expect(card.locator("time")).toHaveAttribute("datetime", published.toDate().toISOString());
  page.once("dialog", (dialog) => dialog.accept());
  await card.getByRole("button", { name: "Delete" }).click();
  await expect(card).toHaveCount(0);
  await page.reload();
  await expect(async () => {
    if (!(await page.getByRole("heading", { name: "My Listings" }).isVisible())) {
      await page.getByRole("button", { name: /My Listings/ }).click();
    }
    await expect(page.getByRole("heading", { name: "My Listings" })).toBeVisible({ timeout: 1200 });
  }).toPass();
  await expect(card).toHaveCount(0);
});

for (const [tier, cap] of [
  ["verified", 5],
  ["trusted", 10],
] as const) {
  test(`${tier} member can reactivate only up to ${cap} active listings`, async ({ context, page }) => {
    const { uid, db } = await signIn(context, { member_tier: tier });
    const listings = db.collection("listings");
    const batch = db.batch();
    const base = {
      seller_id: uid,
      title: "Capacity test",
      description: "Test item",
      category: "Books",
      condition: "Good",
      price_idr: 15000,
      public_location: { lat: -6.9, lng: 107.6 },
      created_at: Timestamp.now(),
    };
    for (let i = 0; i < cap - 1; i++) batch.set(listings.doc(), { ...base, status: "active" });
    const paused = [listings.doc(), listings.doc()];
    for (const ref of paused) batch.set(ref, { ...base, status: "paused" });
    await batch.commit();
    await page.goto("/dashboard?mode=sell");
    const act = (index: number) =>
      call(page, "changeSellerListingStatus", {
        listingId: paused[index].id,
        revision: 0,
        action: "reactivate",
      });
    expect(await act(0)).toMatchObject({ ok: true });
    expect(await act(1)).toMatchObject({
      ok: false,
      message: expect.stringContaining(`${cap} active listings`),
    });
  });
}
