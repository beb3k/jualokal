import { randomUUID } from "node:crypto";
import { Timestamp } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";
import { signIn } from "./emulator-member";
import { expect, test } from "@playwright/test";
import { nearbyDistanceBand, compareNearbyListings } from "../src/buyer-domain";

test("real discovery uses four distance bands and the original publication time", () => {
  expect([0, 0.999, 1, 2.999, 3, 4.999, 5, 10, 10.001].map(nearbyDistanceBand)).toEqual([
    "Under 1 km",
    "Under 1 km",
    "1-3 km",
    "1-3 km",
    "3-5 km",
    "3-5 km",
    "5-10 km",
    "5-10 km",
    null,
  ]);
  const items = [
    { distanceBand: "3-5 km", createdAtMs: 9 },
    { distanceBand: "1-3 km", createdAtMs: 1 },
    { distanceBand: "1-3 km", createdAtMs: 8 },
  ] as const;
  expect([...items].sort(compareNearbyListings)).toEqual([items[2], items[1], items[0]]);
});

test("Basic Members discover listings by private anchor with one location request", async ({
  page,
  context,
}, info) => {
  const { uid, db } = await signIn(context, { member_tier: "basic", seller_activated: false });
  const profiles = db.collection("member_profiles");
  const listings = db.collection("listings");
  const origin = { lat: info.project.name === "phone" ? 1 : 2, lng: 90 };
  const cleanup = [profiles.doc(uid)];
  const privateAddress = "private-" + randomUUID();
  const homeLatitudes: number[] = [];
  const batch = db.batch();
  batch.update(profiles.doc(uid), {
    identity_verification_status: "unverified",
    home_anchor: origin,
    public_location: { lat: origin.lat + 0.003, lng: origin.lng },
  });
  function seller(offset: number, markerOffset: number) {
    const ref = profiles.doc();
    const anchor = { lat: origin.lat + offset, lng: origin.lng + 0.00012345 };
    homeLatitudes.push(anchor.lat);
    batch.set(ref, {
      public_first_name: "Nearby",
      public_last_initial: "S",
      home_anchor: anchor,
      home_anchor_address: privateAddress,
      public_location: { lat: origin.lat + markerOffset, lng: origin.lng + 0.001 },
    });
    cleanup.push(ref);
    return ref.id;
  }
  function item(
    sellerId: string,
    title: string,
    published: number,
    category = "Books",
    status = "active",
  ) {
    const ref = listings.doc();
    batch.set(ref, {
      seller_id: sellerId,
      title,
      description: "Test item",
      condition: "Good",
      category,
      price_idr: 20000,
      status,
      created_at: Timestamp.fromMillis(published),
    });
    cleanup.push(ref);
  }
  const closest = seller(0.002137, 0.004);
  item(closest, "First band", 1);
  item(closest, "Paused item", 12, "Books", "paused");
  item(uid, "Own listing", 13);
  item(seller(0.011137, 0.015), "Older but closer", 2);
  item(seller(0.022137, 0.02), "Newer in same band", 3);
  item(seller(0.040137, 0.041), "Third band", 8, "Small electronics");
  // The farthest eligible marker is outside the circle, and the ineligible marker is inside it.
  item(seller(0.088137, 0.095), "Fourth band", 9);
  item(seller(0.091137, 0.085), "Outside radius", 20);
  item(closest, "Other item from same seller", 0);
  await batch.commit();
  try {
    await page.addInitScript((point) => {
      let calls = 0;
      Object.defineProperty(navigator.geolocation, "getCurrentPosition", {
        value: (success: PositionCallback, fail: PositionErrorCallback) => {
          document.documentElement.dataset.gpsCalls = String(++calls);
          if (calls === 1) fail({ code: 1 } as GeolocationPositionError);
          else
            success({
              coords: { latitude: point.lat, longitude: point.lng },
            } as GeolocationPosition);
        },
      });
    }, origin);
    await page.route("https://tile.openstreetmap.org/**", (route) =>
      route.fulfill({
        contentType: "image/png",
        body: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
          "base64",
        ),
      }),
    );
    await page.goto("/dashboard");
    await page.getByRole("button", { name: "Browse nearby listings (10 km)" }).click();
    await expect(
      page.getByRole("alert").filter({ hasText: "Location permission was denied" }),
    ).toBeVisible();
    const cards = page.locator(".buyer-listing-card-btn");
    await expect(cards).toHaveCount(0);
    await page.getByRole("button", { name: "Refresh nearby listings" }).click();
    const titles = [
      "First band",
      "Other item from same seller",
      "Newer in same band",
      "Older but closer",
      "Third band",
      "Fourth band",
    ];
    await expect(cards.locator("h3")).toHaveText(titles);
    await expect(cards.locator(".buyer-listing-meta > span:first-child")).toHaveText([
      "Under 1 km",
      "Under 1 km",
      "1-3 km",
      "1-3 km",
      "3-5 km",
      "5-10 km",
    ]);
    const items = await page.evaluate(async (point) => {
      const path = "/src/utils/buyer.ts";
      const { getNearbyActiveListings } = await import(/* @vite-ignore */ path);
      return getNearbyActiveListings({ data: { ...point, category: "All" } });
    }, origin);
    expect(items.map((item: { title: string }) => item.title)).toEqual(titles);
    for (const item of items) {
      expect(Object.keys(item).sort()).toEqual(
        [
          "id",
          "sellerId",
          "sellerPublicIdentity",
          "sellerTier",
          "title",
          "category",
          "condition",
          "description",
          "disclosure",
          "specifications",
          "revision",
          "priceIdr",
          "photos",
          "photoDataUrl",
          "publicLocation",
          "distanceBand",
          "createdAtMs",
        ].sort(),
      );
      expect(Object.keys(item.publicLocation).sort()).toEqual(["lat", "lng"]);
    }
    const payload = JSON.stringify(items);
    for (const value of [...homeLatitudes, privateAddress, origin.lng + 0.00012345])
      expect(payload).not.toContain(String(value));
    const map = page.getByRole("region", { name: "Nearby sellers map" });
    const pin = map.getByRole("button", { name: "Seller Nearby S, 2 active listings, Under 1 km" });
    const supportsMap = await page.evaluate(
      () => !!document.createElement("canvas").getContext("webgl2"),
    );
    if (supportsMap) {
      await expect(pin).toBeVisible();
      await map.locator("canvas").click({ position: { x: 15, y: 15 } });
      await pin.click();
    } else {
      await expect(map.getByRole("button", { name: "Retry map" })).toBeVisible();
      await cards.first().click();
      await page.getByRole("button", { name: "Nearby S", exact: true }).click();
    }
    await expect(page.getByRole("region", { name: "Seller listings" }).locator("h3")).toHaveText(
      titles.slice(0, 2),
    );
    await expect(page.getByRole("region", { name: "Seller listings" })).toContainText("Under 1 km");
    await page.getByRole("button", { name: "All nearby listings" }).click();
    await page.getByLabel("Category filter").selectOption("Small electronics");
    await expect(cards.locator("h3")).toHaveText(["Third band"]);
    await cards.first().click();
    await expect(page.getByRole("region", { name: "Listing details" })).toContainText("3-5 km");
    await expect(page.getByRole("button", { name: "Complete profile to buy" })).toBeVisible();
    expect(await page.locator("body").innerText()).not.toMatch(/\d+[.,]\d+ km/);
    await page.getByRole("button", { name: "Back to nearby listings" }).click();
    await page.getByText("Local test location", { exact: true }).click();
    await page.getByLabel("Test latitude").fill("0");
    await page.getByLabel("Test longitude").fill("0");
    await page.getByRole("button", { name: "Use test location" }).click();
    await expect(page.getByText("No nearby listings in Small electronics.")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-gps-calls", "2");
  } finally {
    const cleanupBatch = db.batch();
    for (const ref of cleanup) cleanupBatch.delete(ref);
    await cleanupBatch.commit();
    await getAuth().deleteUser(uid);
  }
});
