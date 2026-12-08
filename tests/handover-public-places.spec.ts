import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { getAuth } from "firebase-admin/auth";
import { Timestamp } from "firebase-admin/firestore";

import { COD_HANDOVER_MAX_RADIUS_KM, haversineDistanceKm } from "../src/buyer-domain";
import {
  fetchNearbyPublicPlaces,
  OVERPASS_API_URL,
  OVERPASS_API_URLS,
  parseOverpassPublicPlaces,
} from "../src/handover-places";
import { offsetPoint } from "../src/map-points";
import { signIn } from "./emulator-member";

const HOME_ANCHOR = { lat: -6.9175, lng: 107.6191 };
const PRIVATE_HOME_ADDRESS = "Private Secret Home Lane No. 42, Bandung";
const TOMORROW_DATE = new Date(Date.now() + 24 * 60 * 60_000 + 7 * 60 * 60_000)
  .toISOString()
  .slice(0, 10);

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
  "base64",
);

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
    await expect(page.getByRole("heading", { name: /^Orders/ })).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
}

async function stubMapTilesAndGeocoder(page: Page) {
  await page.route("https://tile.openstreetmap.org/**", (route) =>
    route.fulfill({ contentType: "image/png", body: ONE_PIXEL_PNG }),
  );
  await page.route("https://server.arcgisonline.com/**", (route) =>
    route.fulfill({ contentType: "image/png", body: ONE_PIXEL_PNG }),
  );
  await page.route("https://nominatim.openstreetmap.org/reverse**", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ display_name: "Jl. Asia Afrika, Bandung" }),
    }),
  );
}

test("parseOverpassPublicPlaces filters strictly inside 2 km, deduplicates, and sorts by distance", () => {
  const insideNear = offsetPoint(HOME_ANCHOR, 90, 0.45);
  const insideBoundary = offsetPoint(HOME_ANCHOR, 180, 1.99);
  const outside = offsetPoint(HOME_ANCHOR, 0, 2.05);

  const places = parseOverpassPublicPlaces(
    {
      elements: [
        {
          type: "node",
          id: 101,
          lat: outside.lat,
          lon: outside.lng,
          tags: { name: "Outside Plaza", amenity: "cafe" },
        },
        {
          type: "way",
          id: 102,
          center: { lat: insideBoundary.lat, lon: insideBoundary.lng },
          tags: {
            name: "Taman Batas 2km",
            leisure: "park",
            "addr:street": "Jl. Peta",
          },
        },
        {
          type: "node",
          id: 103,
          lat: insideNear.lat,
          lon: insideNear.lng,
          tags: {
            name: "Kopi Alun-Alun",
            amenity: "cafe",
            "addr:street": "Jl. Asia Afrika",
          },
        },
        {
          type: "node",
          id: 104,
          lat: insideNear.lat + 0.00005,
          lon: insideNear.lng,
          tags: { name: "Kopi Alun-Alun", amenity: "cafe" },
        },
        {
          type: "node",
          id: 105,
          lat: insideNear.lat,
          lon: insideNear.lng,
          tags: { name: "Private Club", amenity: "cafe", access: "private" },
        },
        {
          type: "node",
          id: 106,
          lat: insideNear.lat,
          lon: insideNear.lng,
          tags: { amenity: "cafe" },
        },
      ],
    },
    HOME_ANCHOR,
    COD_HANDOVER_MAX_RADIUS_KM,
  );

  expect(places.map((place) => place.name)).toEqual(["Kopi Alun-Alun", "Taman Batas 2km"]);
  expect(places[0]?.categoryLabel).toBe("Cafe");
  expect(places[0]?.address).toBe("Kopi Alun-Alun, Jl. Asia Afrika");
  expect(places[1]?.categoryLabel).toBe("Park");
  expect(places.every((place) => place.distanceKm <= COD_HANDOVER_MAX_RADIUS_KM)).toBe(true);
});

test("parseOverpassPublicPlaces throws on Overpass runtime error remarks", () => {
  expect(() =>
    parseOverpassPublicPlaces(
      {
        elements: [],
        remark: 'runtime error: Query timed out in "query" at line 2 after 12 seconds.',
      },
      HOME_ANCHOR,
      COD_HANDOVER_MAX_RADIUS_KM,
    ),
  ).toThrow(/OpenStreetMap Overpass error/);
});

test("fetchNearbyPublicPlaces fails over across mirrors on 502, HTML errors, and hanging primary", async () => {
  const realFetch = globalThis.fetch;
  const nearPlace = offsetPoint(HOME_ANCHOR, 45, 0.4);
  const calledUrls: string[] = [];
  let primaryAborted = false;

  try {
    // 1. Fast failover: primary returns 502, second returns HTTP 200 HTML error, third succeeds.
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calledUrls.push(url);
      if (url === "https://primary.test/api/interpreter") {
        return new Response("502 Bad Gateway", { status: 502 });
      }
      if (url === "https://broken-html.test/api/interpreter") {
        return new Response("<html><body>Error: runtime error</body></html>", {
          status: 200,
          headers: { "Content-Type": "text/html" },
        });
      }
      return new Response(
        JSON.stringify({
          elements: [
            {
              type: "node",
              id: 77,
              lat: nearPlace.lat,
              lon: nearPlace.lng,
              tags: { name: "Kopi Mirror", amenity: "cafe" },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const places = await fetchNearbyPublicPlaces(HOME_ANCHOR, undefined, {
      endpoints: [
        "https://primary.test/api/interpreter",
        "https://broken-html.test/api/interpreter",
        "https://healthy.test/api/interpreter",
      ],
      hedgeDelayMs: 5_000,
    });

    expect(places.map((place) => place.name)).toEqual(["Kopi Mirror"]);
    expect(calledUrls).toEqual([
      "https://primary.test/api/interpreter",
      "https://broken-html.test/api/interpreter",
      "https://healthy.test/api/interpreter",
    ]);

    // 2. Hedged failover: hanging primary triggers mirror after hedgeDelayMs and aborts the hang.
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://hanging.test/api/interpreter") {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            primaryAborted = true;
            reject(new DOMException("Aborted", "AbortError"));
          });
        });
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            elements: [
              {
                type: "node",
                id: 88,
                lat: nearPlace.lat,
                lon: nearPlace.lng,
                tags: { name: "Taman Hedge", leisure: "park" },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }) as typeof fetch;

    const hedged = await fetchNearbyPublicPlaces(HOME_ANCHOR, undefined, {
      endpoints: [
        "https://hanging.test/api/interpreter",
        "https://fast-mirror.test/api/interpreter",
      ],
      hedgeDelayMs: 30,
    });

    expect(hedged.map((place) => place.name)).toEqual(["Taman Hedge"]);
    expect(primaryAborted).toBe(true);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("seller sees real OSM public places on map & list, enforces 2 km limit, and preserves buyer/unrelated privacy", async ({
  browser,
}) => {
  const sellerContext = await browser.newContext();
  const buyerContext = await browser.newContext();
  const outsiderContext = await browser.newContext();

  const seller = await signIn(sellerContext, { member_tier: "verified", seller_activated: true });
  const buyer = await signIn(buyerContext, { member_tier: "verified", seller_activated: false });
  const outsider = await signIn(outsiderContext, {
    member_tier: "verified",
    seller_activated: false,
  });

  const db = seller.db;
  const orderId = `g41-order-${randomUUID()}`;
  const listingId = `g41-listing-${randomUUID()}`;
  const boundaryOrderId = `g41-boundary-${randomUUID()}`;

  await db.collection("seller_private_profiles").doc(seller.uid).set(
    {
      member_id: seller.uid,
      home_anchor: HOME_ANCHOR,
      home_anchor_address: PRIVATE_HOME_ADDRESS,
      home_anchor_landmark: "Private home gate (must never leak)",
      payout_provider: "BCA",
      payout_account_number: "0000001234",
      payout_account_holder: "Photo S",
    },
    { merge: true },
  );

  const now = Timestamp.now();
  await db.collection("orders").doc(orderId).set({
    listing_id: listingId,
    buyer_id: buyer.uid,
    seller_id: seller.uid,
    listing_snapshot: {
      title: "Vintage Film Camera",
      photo_data_url: null,
      price_idr: 350000,
      category: "Hobby equipment",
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
    created_at: now,
    updated_at: now,
  });

  await db.collection("orders").doc(boundaryOrderId).set({
    listing_id: `${listingId}-2`,
    buyer_id: buyer.uid,
    seller_id: seller.uid,
    listing_snapshot: {
      title: "Brass Desk Lamp",
      photo_data_url: null,
      price_idr: 180000,
      category: "Portable household goods",
      condition: "Very good",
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
    created_at: now,
    updated_at: now,
  });

  const placeOnePoint = offsetPoint(HOME_ANCHOR, 35, 0.5);
  const placeTwoPoint = offsetPoint(HOME_ANCHOR, 140, 1.15);
  const outsidePoint = offsetPoint(HOME_ANCHOR, 0, 2.05);
  const exactBoundaryPoint = offsetPoint(HOME_ANCHOR, 90, 2.0);
  expect(haversineDistanceKm(HOME_ANCHOR, exactBoundaryPoint)).toBeLessThanOrEqual(
    COD_HANDOVER_MAX_RADIUS_KM,
  );
  expect(haversineDistanceKm(HOME_ANCHOR, outsidePoint)).toBeGreaterThan(
    COD_HANDOVER_MAX_RADIUS_KM,
  );

  try {
    const sellerPage = await sellerContext.newPage();
    await stubMapTilesAndGeocoder(sellerPage);
    await sellerPage.route(OVERPASS_API_URL, (route) =>
      route.fulfill({ status: 502, body: "502 Bad Gateway: server at capacity" }),
    );
    for (const fallbackEndpoint of OVERPASS_API_URLS.slice(1)) {
      await sellerPage.route(fallbackEndpoint, (route) =>
        route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({
            elements: [
              {
                type: "node",
                id: 1,
                lat: placeOnePoint.lat,
                lon: placeOnePoint.lng,
                tags: {
                  name: "Taman Balai Kota Bandung",
                  leisure: "park",
                  "addr:street": "Jl. Wastukencana",
                },
              },
              {
                type: "node",
                id: 2,
                lat: placeTwoPoint.lat,
                lon: placeTwoPoint.lng,
                tags: {
                  name: "Alun-Alun Kopi Braga",
                  amenity: "cafe",
                  "addr:street": "Jl. Braga",
                },
              },
              {
                type: "node",
                id: 3,
                lat: outsidePoint.lat,
                lon: outsidePoint.lng,
                tags: {
                  name: "Far Outside Mall",
                  shop: "mall",
                },
              },
            ],
          }),
        }),
      );
    }

    await openOrders(sellerPage);

    const cameraCard = sellerPage.locator("li.order-full-card", {
      hasText: "Vintage Film Camera",
    });
    await cameraCard
      .getByRole("button", { name: "Choose Handover Point & Propose Schedule" })
      .click();

    const placesRegion = sellerPage.getByRole("region", { name: "Nearby public places" });
    await expect(placesRegion).toContainText("Taman Balai Kota Bandung");
    await expect(placesRegion).toContainText("Alun-Alun Kopi Braga");
    await expect(placesRegion).not.toContainText("Far Outside Mall");

    // Select first place from list and verify selection syncs with map (when WebGL is available).
    const wizard = sellerPage.getByRole("dialog", { name: "Propose Handover Schedule" });
    const firstListBtn = placesRegion.getByRole("button", {
      name: /Taman Balai Kota Bandung/,
    });
    await firstListBtn.click();
    await expect(firstListBtn).toHaveAttribute("aria-pressed", "true");
    await expect(wizard).toContainText("Taman Balai Kota Bandung");
    await expect(wizard).toContainText("Jl. Wastukencana");

    const supportsWebgl = await sellerPage.evaluate(
      () => !!document.createElement("canvas").getContext("webgl2"),
    );
    if (supportsWebgl) {
      const mapPlaceOne = sellerPage.getByRole("button", {
        name: /Map place: Taman Balai Kota Bandung/,
      });
      await expect(mapPlaceOne).toHaveAttribute("aria-pressed", "true");

      // Click second place directly on the map and verify list reflects the exact same pin.
      const mapPlaceTwo = sellerPage.getByRole("button", {
        name: /Map place: Alun-Alun Kopi Braga/,
      });
      await mapPlaceTwo.click();
      await expect(mapPlaceTwo).toHaveAttribute("aria-pressed", "true");
      await expect(
        placesRegion.getByRole("button", { name: /Alun-Alun Kopi Braga/ }),
      ).toHaveAttribute("aria-pressed", "true");
      await expect(wizard).toContainText("Alun-Alun Kopi Braga");
    } else {
      await placesRegion.getByRole("button", { name: /Alun-Alun Kopi Braga/ }).click();
    }

    await wizard.locator("#cod-landmark").fill("Outside the main coffee terrace");
    await wizard.getByRole("button", { name: "Continue" }).click();

    // Step 2: choose 15:00 and 16:30 on TOMORROW_DATE via unified time picker.
    const removeChips = wizard.locator(".handover-time-chip-remove");
    while ((await removeChips.count()) > 0) {
      await removeChips.first().click();
    }
    const dayBtn = wizard.locator(`td[data-day="${TOMORROW_DATE}"] button`);
    if (!(await dayBtn.isVisible().catch(() => false))) {
      await wizard.getByRole("button", { name: /Next Month/i }).click();
    }
    await dayBtn.click();
    await wizard.locator(`[data-slot-date="${TOMORROW_DATE}"][data-slot-time="15:00"]`).click();
    await wizard.locator(`[data-slot-date="${TOMORROW_DATE}"][data-slot-time="16:30"]`).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Propose Handover Schedule" }).click();

    await expect(sellerPage.getByRole("status").first()).toContainText(
      'Handover Schedule proposed for "Vintage Film Camera"',
    );

    // Server-side 2 km boundary check: just outside 2 km is rejected; exact 2.0 km is accepted.
    const boundaryResults = await sellerPage.evaluate(
      async ({ orderId: targetOrderId, outside, exact, date }) => {
        const path = "/src/utils/orders.ts";
        const { proposeHandoverSchedule } = await import(/* @vite-ignore */ path);
        const windows = [
          { date, startTime: "14:00" },
          { date, startTime: "15:00" },
        ];
        const rejected = await proposeHandoverSchedule({
          data: {
            orderId: targetOrderId,
            handoverPoint: outside,
            handoverPointSource: "custom_pin",
            handoverAddress: "Outside Public Square",
            handoverLandmark: "North entrance gate",
            publicAndWellLit: true,
            frontGateOptIn: false,
            windows,
          },
        });
        const accepted = await proposeHandoverSchedule({
          data: {
            orderId: targetOrderId,
            handoverPoint: exact,
            handoverPointSource: "custom_pin",
            handoverAddress: "Boundary Park 2 km",
            handoverLandmark: "East park entrance",
            publicAndWellLit: true,
            frontGateOptIn: false,
            windows,
          },
        });
        return { rejected, accepted };
      },
      {
        orderId: boundaryOrderId,
        outside: outsidePoint,
        exact: exactBoundaryPoint,
        date: TOMORROW_DATE,
      },
    );

    expect(boundaryResults.rejected.ok).toBe(false);
    if (!boundaryResults.rejected.ok) {
      expect(boundaryResults.rejected.message).toContain("maximum 2 km");
    }
    expect(boundaryResults.accepted.ok).toBe(true);

    // Paid buyer receives ONLY the chosen pin and landmark; no Home Anchor, circle, directory, or home address.
    const buyerPage = await buyerContext.newPage();
    await stubMapTilesAndGeocoder(buyerPage);
    await openOrders(buyerPage);

    const buyerCameraCard = buyerPage.locator("li.order-full-card", {
      hasText: "Vintage Film Camera",
    });
    await expect(buyerCameraCard).toContainText("Alun-Alun Kopi Braga, Jl. Braga");
    await expect(buyerCameraCard).toContainText("Outside the main coffee terrace");
    await expect(buyerCameraCard).toContainText("15:00–15:30 WIB");
    await expect(buyerPage.locator("body")).not.toContainText(PRIVATE_HOME_ADDRESS);
    await expect(buyerPage.locator("body")).not.toContainText("Home Anchor (private)");
    await expect(buyerPage.locator("body")).not.toContainText("Taman Balai Kota Bandung");
    await expect(buyerPage.locator("body")).not.toContainText("Seller Convenience Zone");

    const buyerOrdersPayload = await buyerPage.evaluate(async () => {
      const path = "/src/utils/buyer.ts";
      const { getMyOrders } = await import(/* @vite-ignore */ path);
      return getMyOrders();
    });
    const serializedBuyerOrders = JSON.stringify(buyerOrdersPayload);
    expect(serializedBuyerOrders).toContain("Alun-Alun Kopi Braga, Jl. Braga");
    expect(serializedBuyerOrders).toContain("Outside the main coffee terrace");
    expect(serializedBuyerOrders).not.toContain(PRIVATE_HOME_ADDRESS);
    expect(serializedBuyerOrders).not.toContain(String(HOME_ANCHOR.lat));
    expect(serializedBuyerOrders).not.toContain(String(HOME_ANCHOR.lng));
    expect(serializedBuyerOrders).not.toContain("Taman Balai Kota Bandung");

    // Unrelated signed-in account cannot read the order or handover point.
    const outsiderPage = await outsiderContext.newPage();
    await outsiderPage.goto("/dashboard");
    const outsiderChecks = await outsiderPage.evaluate(
      async ({ targetOrderId, point, date }) => {
        const buyerMod = "/src/utils/buyer.ts";
        const ordersMod = "/src/utils/orders.ts";
        const { getMyOrders } = await import(/* @vite-ignore */ buyerMod);
        const { proposeHandoverSchedule } = await import(/* @vite-ignore */ ordersMod);
        const orders = await getMyOrders();
        const mutateAttempt = await proposeHandoverSchedule({
          data: {
            orderId: targetOrderId,
            handoverPoint: point,
            handoverPointSource: "custom_pin",
            handoverAddress: "Spoofed",
            handoverLandmark: "Spoofed landmark",
            publicAndWellLit: true,
            frontGateOptIn: false,
            windows: [
              { date, startTime: "15:00" },
              { date, startTime: "16:00" },
            ],
          },
        });
        return { orders, mutateAttempt };
      },
      { targetOrderId: orderId, point: placeOnePoint, date: TOMORROW_DATE },
    );

    expect(outsiderChecks.orders).toEqual([]);
    expect(outsiderChecks.mutateAttempt.ok).toBe(false);
  } finally {
    await sellerContext.close().catch(() => {});
    await buyerContext.close().catch(() => {});
    await outsiderContext.close().catch(() => {});
    await Promise.all([
      db.collection("orders").doc(orderId).delete(),
      db.collection("orders").doc(boundaryOrderId).delete(),
      db.collection("member_profiles").doc(seller.uid).delete(),
      db.collection("seller_private_profiles").doc(seller.uid).delete(),
      db.collection("member_profiles").doc(buyer.uid).delete(),
      db.collection("seller_private_profiles").doc(buyer.uid).delete(),
      db.collection("member_profiles").doc(outsider.uid).delete(),
      db.collection("seller_private_profiles").doc(outsider.uid).delete(),
      getAuth().deleteUser(seller.uid),
      getAuth().deleteUser(buyer.uid),
      getAuth().deleteUser(outsider.uid),
    ]);
  }
});

test("empty results and lookup failure open the custom pin picker, require a landmark, and retry without losing a draft", async ({
  page,
  context,
}) => {
  const seller = await signIn(context, { member_tier: "verified", seller_activated: true });
  const db = seller.db;
  const orderId = `g41-fallback-${randomUUID()}`;

  await db.collection("seller_private_profiles").doc(seller.uid).set(
    {
      member_id: seller.uid,
      home_anchor: HOME_ANCHOR,
      home_anchor_address: PRIVATE_HOME_ADDRESS,
      home_anchor_landmark: null,
      payout_provider: "BCA",
      payout_account_number: "0000001234",
      payout_account_holder: "Photo S",
    },
    { merge: true },
  );

  const now = Timestamp.now();
  await db.collection("orders").doc(orderId).set({
    listing_id: `listing-${randomUUID()}`,
    buyer_id: "buyerFallback123",
    seller_id: seller.uid,
    listing_snapshot: {
      title: "Mechanical Keyboard",
      photo_data_url: null,
      price_idr: 420000,
      category: "Small electronics",
      condition: "Like new",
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
    created_at: now,
    updated_at: now,
  });

  const retryPlacePoint = offsetPoint(HOME_ANCHOR, 210, 0.7);
  let overpassLookupRound = 0;

  try {
    await stubMapTilesAndGeocoder(page);
    for (const endpoint of OVERPASS_API_URLS) {
      await page.route(endpoint, (route) => {
        if (endpoint === OVERPASS_API_URL) {
          overpassLookupRound += 1;
        }
        if (overpassLookupRound === 1) {
          // 1st lookup: empty results
          return route.fulfill({
            contentType: "application/json",
            body: JSON.stringify({ elements: [] }),
          });
        }
        if (overpassLookupRound === 2) {
          // 2nd lookup: every Overpass mirror fails (HTTP 503)
          return route.fulfill({ status: 503, body: "Service Unavailable" });
        }
        // 3rd lookup: retry succeeds
        return route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({
            elements: [
              {
                type: "node",
                id: 55,
                lat: retryPlacePoint.lat,
                lon: retryPlacePoint.lng,
                tags: {
                  name: "Perpustakaan Daerah",
                  amenity: "library",
                  "addr:street": "Jl. Kawaluyaan",
                },
              },
            ],
          }),
        });
      });
    }

    await openOrders(page);
    await page.getByRole("button", { name: "Choose Handover Point & Propose Schedule" }).click();

    const wizard = page.getByRole("dialog", { name: "Propose Handover Schedule" });
    // 1. Empty results automatically open custom public pin picker and offer retry.
    await expect(
      wizard.getByText(/No OpenStreetMap public places were found within 2 km/),
    ).toBeVisible();
    await expect(wizard.getByRole("region", { name: "Custom public pin picker" })).toBeVisible();

    // Place a custom pin and verify landmark is required before continuing.
    await wizard.getByRole("button", { name: "Place custom pin inside 2 km zone" }).click();
    await expect(wizard.getByRole("button", { name: "Continue" })).toBeDisabled();
    await expect(wizard).toContainText("Add landmark note");

    // Fill draft landmark, then retry into a lookup failure: draft must remain intact!
    await wizard.locator("#cod-landmark").fill("Front fountain gate near security post");
    await expect(wizard.getByRole("button", { name: "Continue" })).toBeEnabled();
    await wizard.getByRole("button", { name: "Retry lookup" }).click();

    await expect(
      wizard.getByRole("alert").filter({ hasText: /Could not load nearby OpenStreetMap public places/ }),
    ).toBeVisible();
    await expect(wizard.getByRole("region", { name: "Custom public pin picker" })).toBeVisible();
    await expect(wizard.locator("#cod-landmark")).toHaveValue("Front fountain gate near security post");

    // Retry again -> succeeds, draft is STILL preserved, and real OSM place now appears on Nearby tab!
    await wizard.getByRole("button", { name: "Retry lookup" }).click();
    await expect(wizard.getByRole("tab", { name: /Nearby places \(1\)/ })).toBeVisible();
    await wizard.getByRole("tab", { name: /Nearby places \(1\)/ }).click();
    const placesRegion = wizard.getByRole("region", { name: "Nearby public places" });
    await expect(placesRegion).toContainText("Perpustakaan Daerah");
    await expect(wizard.locator("#cod-landmark")).toHaveValue("Front fountain gate near security post");

    // Seller can still continue with their custom public pin (switch back to Custom pin tab) and submit!
    await wizard.getByRole("tab", { name: "Custom public pin" }).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    const removeChips = wizard.locator(".handover-time-chip-remove");
    while ((await removeChips.count()) > 0) {
      await removeChips.first().click();
    }
    const dayBtn = wizard.locator(`td[data-day="${TOMORROW_DATE}"] button`);
    if (!(await dayBtn.isVisible().catch(() => false))) {
      await wizard.getByRole("button", { name: /Next Month/i }).click();
    }
    await dayBtn.click();
    await wizard.locator(`[data-slot-date="${TOMORROW_DATE}"][data-slot-time="14:30"]`).click();
    await wizard.locator(`[data-slot-date="${TOMORROW_DATE}"][data-slot-time="16:00"]`).click();
    await wizard.getByRole("button", { name: "Continue" }).click();
    await wizard.getByRole("button", { name: "Propose Handover Schedule" }).click();
    await expect(page.getByRole("status").first()).toContainText(
      'Handover Schedule proposed for "Mechanical Keyboard"',
    );
  } finally {
    await Promise.all([
      db.collection("orders").doc(orderId).delete(),
      db.collection("member_profiles").doc(seller.uid).delete(),
      db.collection("seller_private_profiles").doc(seller.uid).delete(),
      getAuth().deleteUser(seller.uid),
    ]);
  }
});
