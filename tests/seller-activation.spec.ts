import { expect, test } from "@playwright/test";
import type { APIRequestContext, Page } from "@playwright/test";

const AUTH_EMULATOR = "http://127.0.0.1:9099";
const FIRESTORE_DOCUMENTS =
  "http://127.0.0.1:8080/v1/projects/demo-jualokal/databases/(default)/documents";

function uniqueEmail(prefix: string, projectName: string) {
  return `${prefix}-${projectName}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
}

async function createEmulatorUser(request: APIRequestContext, email: string) {
  const response = await request.post(
    `${AUTH_EMULATOR}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-api-key`,
    { data: { email, password: "correct-password", returnSecureToken: true } },
  );
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as { idToken: string; localId: string };
  return { idToken: body.idToken, memberId: body.localId };
}

async function seedProfile(
  request: APIRequestContext,
  memberId: string,
  fields: Record<string, unknown>,
) {
  const res = await request.patch(`${FIRESTORE_DOCUMENTS}/member_profiles/${memberId}`, {
    data: {
      fields: {
        member_id: { stringValue: memberId },
        public_first_name: { stringValue: "Rani" },
        public_last_initial: { stringValue: "W" },
        profile_picture_path: { nullValue: null },
        identity_verification_status: { stringValue: "unverified" },
        identity_verified_at: { nullValue: null },
        verification_provider_reference: { nullValue: null },
        successful_handover_count: { integerValue: "0" },
        transaction_partner_count: { integerValue: "0" },
        member_tier: { stringValue: "basic" },
        seller_activated: { booleanValue: false },
        is_admin: { booleanValue: false },
        is_restricted: { booleanValue: false },
        ...fields,
      },
    },
    headers: { Authorization: "Bearer owner" },
  });
  expect(res.ok()).toBe(true);
}

async function seedPrivateSeller(
  request: APIRequestContext,
  memberId: string,
  fields: Record<string, unknown>,
) {
  const res = await request.patch(
    `${FIRESTORE_DOCUMENTS}/seller_private_profiles/${memberId}`,
    {
      data: {
        fields: {
          member_id: { stringValue: memberId },
          home_anchor: {
            mapValue: {
              fields: {
                lat: { doubleValue: -6.9175 },
                lng: { doubleValue: 107.6191 },
              },
            },
          },
          home_anchor_address: { stringValue: "Jl. Asia Afrika No. 1, Bandung" },
          home_anchor_landmark: { stringValue: "Near Alun-Alun" },
          payout_provider: { stringValue: "BCA" },
          payout_account_number: { stringValue: "1234567890" },
          payout_account_holder: { stringValue: "Rani Wijaya" },
          ...fields,
        },
      },
      headers: { Authorization: "Bearer owner" },
    },
  );
  expect(res.ok()).toBe(true);
}

async function seedOrder(
  request: APIRequestContext,
  orderId: string,
  sellerId: string,
  buyerId: string,
  status: string,
) {
  const res = await request.patch(`${FIRESTORE_DOCUMENTS}/orders/${orderId}`, {
    data: {
      fields: {
        listing_id: { stringValue: `listing-${orderId}` },
        seller_id: { stringValue: sellerId },
        buyer_id: { stringValue: buyerId },
        listing_snapshot: {
          mapValue: {
            fields: {
              title: { stringValue: "Portable Desk Lamp" },
              category: { stringValue: "Portable Household Goods" },
              condition: { stringValue: "Good" },
              price_idr: { integerValue: "75000" },
              photo_data_url: { nullValue: null },
            },
          },
        },
        payment_method: { stringValue: "qris" },
        escrow_status: { stringValue: status === "completed" ? "released" : "held" },
        status: { stringValue: status },
        handover_point: { nullValue: null },
        handover_address: { nullValue: null },
        handover_landmark: { nullValue: null },
        handover_time: { nullValue: null },
        accepted_at: { nullValue: null },
        completed_at: { nullValue: null },
        buyer_satisfied: { booleanValue: status === "completed" },
      },
    },
    headers: { Authorization: "Bearer owner" },
  });
  expect(res.ok()).toBe(true);
}

async function signInOnPage(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 15_000 });
}

test("dashboard navigation stays usable during Seller Activation from Messages", async ({
  page,
  request,
}, testInfo) => {
  const email = uniqueEmail("seller-navigation", testInfo.project.name);
  const { memberId } = await createEmulatorUser(request, email);
  await seedProfile(request, memberId, {});
  await signInOnPage(page, email);

  const navigation = page.getByRole("navigation", {
    name: testInfo.project.name === "phone" ? "Mobile dashboard navigation" : "Marketplace sections",
  });
  await navigation.getByRole("link", { name: /Messages/ }).click();
  await expect(page).toHaveURL(/\/dashboard\?mode=messages$/);
  await expect(page.getByRole("main", { name: "Messages" })).toBeVisible();
  if (testInfo.project.name === "phone") {
    await navigation.getByRole("button", { name: "Open more menu" }).click();
    await page.getByRole("button", { name: "Seller activation", exact: true }).click();
  } else {
    await navigation.getByRole("button", { name: "Seller activation", exact: true }).click();
  }
  const activation = page.getByRole("dialog", { name: "Seller Activation" });
  await expect(activation).toBeVisible();
  if (testInfo.project.name === "phone") {
    await navigation.getByRole("button", { name: "Open more menu" }).click();
    const drawer = page.getByRole("dialog", { name: "More marketplace actions" });
    await drawer.getByRole("button", { name: "Seller activation", exact: true }).click({ timeout: 5_000 });
    await expect(drawer).toHaveCount(0);
    await expect(activation).toBeVisible();
  }
  await navigation.getByRole("link", { name: /Messages/ }).click({ timeout: 5_000 });
  await expect(page).toHaveURL(/\/dashboard\?mode=messages$/);
  await expect(activation).toHaveCount(0);
});

test("Basic Member completes Seller Activation with private Home Anchor and payout destination, and state persists across reloads", async ({
  page,
  request,
}, testInfo) => {
  test.slow();
  const sellerEmail = uniqueEmail("seller-basic", testInfo.project.name);
  const sellerAccount = await createEmulatorUser(request, sellerEmail);
  await seedProfile(request, sellerAccount.memberId, {
    public_first_name: { stringValue: "Rani" },
    public_last_initial: { stringValue: "W" },
  });

  // Deny geolocation to confirm manual pin placement still works cleanly.
  await page.addInitScript(() => {
    Object.defineProperty(navigator.geolocation, "getCurrentPosition", {
      value: (_success: PositionCallback, fail: PositionErrorCallback) => {
        fail({ code: 1 } as GeolocationPositionError);
      },
    });
  });

  await signInOnPage(page, sellerEmail);
  await expect(page.getByRole("heading", { name: "Basic Member" })).toBeVisible();

  await page.getByRole("button", { name: "Activate selling" }).click();
  const dialog = page.getByRole("dialog", { name: "Seller Activation" });
  await expect(dialog).toBeVisible();

  // Verify the wizard uses the dashboard content area alongside the navigation.
  const viewport = page.viewportSize()!;
  const dialogBox = await dialog.boundingBox();
  expect(dialogBox).not.toBeNull();
  if (testInfo.project.name === "phone") {
    const nav = await page.getByRole("navigation", { name: "Mobile dashboard navigation" }).boundingBox();
    expect(dialogBox!.y + dialogBox!.height).toBeLessThanOrEqual(nav!.y);
  } else {
    const rail = await page.getByRole("complementary", { name: "Primary dashboard navigation" }).boundingBox();
    expect(dialogBox!.x).toBeGreaterThanOrEqual(rail!.x + rail!.width);
  }
  expect(dialogBox!.height).toBeGreaterThan(viewport.height * 0.7);

  // Keep buyer-only membership exits without activating.
  await dialog.getByRole("button", { name: "Keep buyer-only membership" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Activate selling" })).toBeVisible();

  // Re-open wizard for full 3-step completion.
  await page.getByRole("button", { name: "Activate selling" }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Step 1 of 3").first()).toBeVisible();
  await expect(dialog.getByLabel("Bank or e-wallet")).toHaveCount(0);
  await expect(dialog.getByRole("checkbox")).toHaveCount(0);

  const mapStageBox = await dialog.locator(".seller-map-stage").boundingBox();
  expect(mapStageBox).not.toBeNull();
  expect(Math.abs(mapStageBox!.width - dialogBox!.width)).toBeLessThanOrEqual(2);
  expect(mapStageBox!.height).toBeGreaterThanOrEqual(dialogBox!.height - 80);

  // Private Home Anchor overlay wrapper passes pointer events through to the map.
  const overlayPointerEvents = await dialog
    .locator(".seller-anchor-overlay-layer")
    .evaluate((el) => getComputedStyle(el).pointerEvents);
  expect(overlayPointerEvents).toBe("none");

  const overlayCard = dialog.getByRole("complementary", { name: "Private Home Anchor details" });
  const continueBtn = dialog.getByRole("button", { name: "Continue" });
  await expect(continueBtn).toBeDisabled();

  // Denied My location still allows manual pin placement.
  await dialog.getByRole("button", { name: "My location" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Device location permission is unavailable");

  await overlayCard.getByRole("button", { name: "Place pin at map center" }).click();
  await overlayCard
    .getByLabel("Location label / address")
    .fill("Jl. Dipatiukur No. 12, Coblong, Bandung");
  await overlayCard.getByLabel("Landmark note (optional)").fill("Near corner coffee shop");
  await expect(overlayCard.getByText("Private Home Anchor ready")).toBeVisible();
  await expect(continueBtn).toBeEnabled();
  await continueBtn.click();

  // Step 2: Private payout destination with branded dropdown selector.
  await expect(dialog.getByText("Step 2 of 3").first()).toBeVisible();
  await expect(dialog.getByLabel("Location label / address")).toHaveCount(0);
  await expect(continueBtn).toBeDisabled();

  const providerTrigger = dialog.getByRole("combobox", { name: "Bank or e-wallet" });
  await providerTrigger.click();
  const providerListbox = dialog.getByRole("listbox", { name: "Bank or e-wallet" });
  await expect(providerListbox).toBeVisible();
  await expect(providerListbox.getByRole("option")).toHaveCount(8);
  await expect(providerListbox.locator("svg").first()).toBeVisible();
  await providerListbox.getByRole("option", { name: /BCA/ }).click();
  await expect(providerTrigger).toContainText("BCA");

  await dialog.getByLabel("Account or e-wallet number").fill("1234567890");
  await dialog.getByLabel("Account holder name").fill("Rani Wijaya");
  await expect(continueBtn).toBeEnabled();

  // Moving Back and Continue preserves entered values, pin, and dropdown selection.
  await dialog.getByRole("button", { name: "Back" }).click();
  await expect(dialog.getByText("Step 1 of 3").first()).toBeVisible();
  await expect(dialog.getByLabel("Location label / address")).toHaveValue(
    "Jl. Dipatiukur No. 12, Coblong, Bandung",
  );
  await expect(dialog.getByLabel("Landmark note (optional)")).toHaveValue(
    "Near corner coffee shop",
  );
  await expect(dialog.getByText("Private pin placed")).toBeVisible();
  await continueBtn.click();
  await expect(dialog.getByRole("combobox", { name: "Bank or e-wallet" })).toContainText("BCA");
  await expect(dialog.getByLabel("Account or e-wallet number")).toHaveValue("1234567890");
  await expect(dialog.getByLabel("Account holder name")).toHaveValue("Rani Wijaya");
  await continueBtn.click();

  // Step 3: Selling and handover rules on its own screen with masked summary and no browser persistence.
  await expect(dialog.getByText("Step 3 of 3").first()).toBeVisible();
  await expect(dialog).toContainText("2 km Seller Convenience Zone");
  await expect(dialog).toContainText("BCA · •••• 7890 · Rani Wijaya");
  await expect(dialog).not.toContainText("1234567890");

  const storedSecrets = await page.evaluate(() => {
    const all = [
      ...Object.values(window.localStorage),
      ...Object.values(window.sessionStorage),
    ].join(" ");
    return all;
  });
  expect(storedSecrets).not.toContain("1234567890");
  expect(storedSecrets).not.toContain("Dipatiukur");

  const completeBtn = dialog.getByRole("button", { name: "Complete Seller Activation" });
  await expect(completeBtn).toBeDisabled();
  await dialog.getByRole("checkbox").check();
  await expect(completeBtn).toBeEnabled();
  await completeBtn.click();

  // Basic Member enters Seller Workspace immediately without manual approval or verification.
  await expect(page.getByRole("navigation", { name: "Seller workspace panels" })).toBeVisible({
    timeout: 15_000,
  });

  await page.getByRole("button", { name: "Home Anchor" }).click();
  await expect(page.getByRole("heading", { name: "Set your Home Anchor" })).toBeVisible();
  const anchorSection = page.getByRole("region", { name: "Home Anchor", exact: true });
  await expect(anchorSection.getByLabel(/Location label \/ address/i)).toHaveValue(
    "Jl. Dipatiukur No. 12, Coblong, Bandung",
  );

  await page.getByRole("button", { name: "Payout Destination" }).click();
  const payoutSection = page.getByRole("region", { name: "Payout Destination" });
  await expect(payoutSection).toContainText("BCA · •••• 7890 · Rani Wijaya");
  await expect(page.locator("body")).not.toContainText("1234567890");

  await page.getByRole("button", { name: /My Listings/ }).click();
  await expect(page.getByRole("region", { name: "My Listings" })).toContainText("0/2 active");

  // Persists across full page reload.
  await page.reload();
  const openSellerBtn = page.getByRole("button", { name: "Open Seller workspace" });
  if (await openSellerBtn.isVisible({ timeout: 2_000 }).catch(() => false)) {
    await openSellerBtn.click();
  }
  await expect(page.getByRole("navigation", { name: "Seller workspace panels" })).toBeVisible({
    timeout: 15_000,
  });
  await expect(async () => {
    const heading = page.getByRole("heading", { name: "Set your Home Anchor" });
    if (!(await heading.isVisible())) {
      await page.getByRole("button", { name: "Home Anchor" }).click();
    }
    await expect(heading).toBeVisible({ timeout: 1_500 });
  }).toPass();
  await expect(
    page.getByRole("region", { name: "Home Anchor", exact: true }).getByLabel(/Location label \/ address/i),
  ).toHaveValue("Jl. Dipatiukur No. 12, Coblong, Bandung");
  await page.getByRole("button", { name: "Payout Destination" }).click();
  await expect(page.getByRole("region", { name: "Payout Destination" })).toContainText(
    "BCA · •••• 7890 · Rani Wijaya",
  );
  await expect(page.locator("body")).not.toContainText("1234567890");

  // Verify private-record separation in Firestore.
  const publicProfileRes = await request.get(
    `${FIRESTORE_DOCUMENTS}/member_profiles/${sellerAccount.memberId}`,
    { headers: { Authorization: "Bearer owner" } },
  );
  expect(publicProfileRes.ok()).toBe(true);
  const publicProfileText = await publicProfileRes.text();
  const publicProfileJson = JSON.parse(publicProfileText) as {
    fields: Record<string, unknown>;
  };
  expect(publicProfileJson.fields.seller_activated).toEqual({ booleanValue: true });
  expect(publicProfileJson.fields.public_location).toBeTruthy();
  expect(publicProfileJson.fields.home_anchor).toBeUndefined();
  expect(publicProfileJson.fields.home_anchor_address).toBeUndefined();
  expect(publicProfileJson.fields.payout_account_number).toBeUndefined();
  expect(publicProfileText).not.toContain("1234567890");

  const privateProfileRes = await request.get(
    `${FIRESTORE_DOCUMENTS}/seller_private_profiles/${sellerAccount.memberId}`,
    { headers: { Authorization: "Bearer owner" } },
  );
  expect(privateProfileRes.ok()).toBe(true);
  const privateProfileJson = (await privateProfileRes.json()) as {
    fields: Record<
      string,
      {
        stringValue?: string;
        timestampValue?: string;
        mapValue?: { fields?: { lat?: { doubleValue?: number }; lng?: { doubleValue?: number } } };
      }
    >;
  };
  const savedAnchor = privateProfileJson.fields.home_anchor?.mapValue?.fields;
  expect(savedAnchor?.lat?.doubleValue).toBeCloseTo(-6.9175, 4);
  expect(savedAnchor?.lng?.doubleValue).toBeCloseTo(107.6191, 4);
  expect(privateProfileJson.fields.rules_accepted_at?.timestampValue).toBeTruthy();
  const publicLoc = (
    publicProfileJson.fields.public_location as {
      mapValue?: { fields?: { lat?: { doubleValue?: number }; lng?: { doubleValue?: number } } };
    }
  )?.mapValue?.fields;
  expect(
    publicLoc?.lat?.doubleValue !== savedAnchor?.lat?.doubleValue ||
      publicLoc?.lng?.doubleValue !== savedAnchor?.lng?.doubleValue,
  ).toBe(true);
  expect(privateProfileJson.fields.home_anchor_address?.stringValue).toBe(
    "Jl. Dipatiukur No. 12, Coblong, Bandung",
  );
  expect(privateProfileJson.fields.payout_provider?.stringValue).toBe("BCA");
  expect(privateProfileJson.fields.payout_account_number?.stringValue).toBe("1234567890");
  expect(privateProfileJson.fields.payout_account_holder?.stringValue).toBe("Rani Wijaya");
});

test("Firestore rules deny all direct client reads and writes to seller_private_profiles", async ({
  request,
}, testInfo) => {
  const seller = await createEmulatorUser(
    request,
    uniqueEmail("private-owner", testInfo.project.name),
  );
  const other = await createEmulatorUser(
    request,
    uniqueEmail("private-other", testInfo.project.name),
  );

  await seedPrivateSeller(request, seller.memberId, {});
  const colUrl = `${FIRESTORE_DOCUMENTS}/seller_private_profiles`;
  const docUrl = `${colUrl}/${seller.memberId}`;

  // Anonymous read, list, and write denied.
  expect((await request.get(docUrl)).status()).toBe(403);
  expect((await request.get(colUrl)).status()).toBe(403);
  expect(
    (
      await request.patch(docUrl, {
        data: { fields: { payout_provider: { stringValue: "Tampered" } } },
      })
    ).status(),
  ).toBe(403);

  // Other signed-in member read, list, and write denied.
  expect(
    (await request.get(docUrl, { headers: { Authorization: `Bearer ${other.idToken}` } })).status(),
  ).toBe(403);
  expect(
    (await request.get(colUrl, { headers: { Authorization: `Bearer ${other.idToken}` } })).status(),
  ).toBe(403);
  expect(
    (
      await request.patch(docUrl, {
        data: { fields: { payout_provider: { stringValue: "Tampered" } } },
        headers: { Authorization: `Bearer ${other.idToken}` },
      })
    ).status(),
  ).toBe(403);

  // Even the owning seller cannot read, list, or write seller_private_profiles directly.
  expect(
    (
      await request.get(docUrl, { headers: { Authorization: `Bearer ${seller.idToken}` } })
    ).status(),
  ).toBe(403);
  expect(
    (
      await request.get(colUrl, { headers: { Authorization: `Bearer ${seller.idToken}` } })
    ).status(),
  ).toBe(403);
  expect(
    (
      await request.patch(docUrl, {
        data: { fields: { payout_provider: { stringValue: "Tampered" } } },
        headers: { Authorization: `Bearer ${seller.idToken}` },
      })
    ).status(),
  ).toBe(403);
});

test("active paid order blocks Home Anchor updates while allowing payout updates anytime, and unlocks after completion", async ({
  page,
  request,
}, testInfo) => {
  test.slow();
  const sellerEmail = uniqueEmail("seller-order-lock", testInfo.project.name);
  const buyerEmail = uniqueEmail("buyer-order-lock", testInfo.project.name);
  const seller = await createEmulatorUser(request, sellerEmail);
  const buyer = await createEmulatorUser(request, buyerEmail);

  await seedProfile(request, seller.memberId, {
    public_first_name: { stringValue: "Rani" },
    public_last_initial: { stringValue: "W" },
    seller_activated: { booleanValue: true },
    public_location: {
      mapValue: {
        fields: {
          lat: { doubleValue: -6.912 },
          lng: { doubleValue: 107.615 },
        },
      },
    },
  });
  await seedPrivateSeller(request, seller.memberId, {
    home_anchor_address: { stringValue: "Jl. Asia Afrika No. 1, Bandung" },
    payout_provider: { stringValue: "BCA" },
    payout_account_number: { stringValue: "1234567890" },
    payout_account_holder: { stringValue: "Rani Wijaya" },
  });

  const orderId = `order-lock-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  await seedOrder(request, orderId, seller.memberId, buyer.memberId, "awaiting_seller");

  await signInOnPage(page, sellerEmail);
  await page.getByRole("button", { name: "Open Seller workspace" }).click();
  await expect(page.getByRole("navigation", { name: "Seller workspace panels" })).toBeVisible({
    timeout: 15_000,
  });

  // 1. Active paid order shows lock notice, disables Change Home Anchor, and blocks save on the server.
  await page.getByRole("button", { name: "Home Anchor" }).click();
  await expect(page.getByRole("heading", { name: "Set your Home Anchor" })).toBeVisible();
  const anchorSection = page.getByRole("region", { name: "Home Anchor", exact: true });
  await expect(anchorSection).toContainText(
    "Home Anchor is locked while you have 1 active paid order",
  );
  await expect(
    anchorSection.getByRole("button", { name: "Change Home Anchor" }),
  ).toBeDisabled();
  await anchorSection
    .getByLabel(/Location label \/ address/i)
    .fill("Jl. Dago No. 99, Bandung");
  await anchorSection.getByRole("button", { name: "Save label & landmark" }).click();
  await expect(anchorSection.getByRole("alert")).toContainText(
    "You cannot update your Home Anchor while you have an active paid order",
  );

  // Confirm server kept original Home Anchor untouched.
  const lockedPrivateRes = await request.get(
    `${FIRESTORE_DOCUMENTS}/seller_private_profiles/${seller.memberId}`,
    { headers: { Authorization: "Bearer owner" } },
  );
  const lockedPrivateJson = (await lockedPrivateRes.json()) as {
    fields: Record<string, { stringValue?: string }>;
  };
  expect(lockedPrivateJson.fields.home_anchor_address?.stringValue).toBe(
    "Jl. Asia Afrika No. 1, Bandung",
  );

  // 2. While active paid order is STILL open, payout destination update succeeds immediately.
  await page.getByRole("button", { name: "Payout Destination" }).click();
  const payoutSection = page.getByRole("region", { name: "Payout Destination" });
  const editPayout = payoutSection.getByRole("button", { name: "Edit payout destination" });
  const accountNumber = payoutSection.getByLabel("Account or e-wallet number");
  await expect(payoutSection).toContainText("••••");
  await expect(accountNumber).toHaveCount(0);
  await editPayout.click();
  await expect(accountNumber).toHaveValue("");
  await accountNumber.fill("1111111111");
  await payoutSection.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(accountNumber).toHaveCount(0);
  await expect(editPayout).toBeFocused();

  await editPayout.click();
  await expect(accountNumber).toHaveValue("");
  await payoutSection.getByLabel("Bank or e-wallet").fill("GoPay");
  await accountNumber.fill("081234569876");
  await payoutSection.getByLabel("Account holder name").fill("Rani W");
  await payoutSection.getByRole("button", { name: "Save payout destination" }).click();

  await expect(payoutSection).toContainText("Payout destination updated");
  await expect(payoutSection).toContainText("GoPay · •••• 9876 · Rani W");
  await expect(accountNumber).toHaveCount(0);
  await expect(editPayout).toBeVisible();
  await expect(page.locator("body")).not.toContainText("081234569876");

  // 3. Complete the order -> Home Anchor update now succeeds.
  await seedOrder(request, orderId, seller.memberId, buyer.memberId, "completed");
  await page.reload();
  const reopenSellerBtn = page.getByRole("button", { name: "Open Seller workspace" });
  if (await reopenSellerBtn.isVisible({ timeout: 2_000 }).catch(() => false)) {
    await reopenSellerBtn.click();
  }
  await expect(page.getByRole("navigation", { name: "Seller workspace panels" })).toBeVisible({
    timeout: 15_000,
  });
  await expect(async () => {
    const heading = page.getByRole("heading", { name: "Set your Home Anchor" });
    if (!(await heading.isVisible())) {
      await page.getByRole("button", { name: "Home Anchor" }).click();
    }
    await expect(heading).toBeVisible({ timeout: 1_500 });
  }).toPass();

  const unlockedAnchorSection = page.getByRole("region", { name: "Home Anchor", exact: true });
  await expect(unlockedAnchorSection).not.toContainText("Home Anchor is locked");
  // Map starts read-only (search hidden) until Change Home Anchor is clicked.
  await expect(page.getByRole("combobox", { name: "Search street, area, or landmark" })).toHaveCount(0);
  await expect(
    unlockedAnchorSection.getByRole("button", { name: "Change Home Anchor" }),
  ).toBeEnabled();

  // Clicking Change Home Anchor activates map picking mode; selecting a location saves instantly.
  await page.route("https://nominatim.openstreetmap.org/search*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([
        {
          place_id: 9091,
          display_name: "Jl. Dago No. 99, Bandung",
          lat: "-6.89012",
          lon: "107.61345",
        },
      ]),
    });
  });
  await unlockedAnchorSection.getByRole("button", { name: "Change Home Anchor" }).click();
  await expect(
    page.getByText(/Click anywhere on the map or search a place to save your new Home Anchor/i),
  ).toBeVisible();
  const searchBox = page.getByRole("combobox", { name: "Search street, area, or landmark" });
  await expect(searchBox).toBeVisible();
  await searchBox.fill("Jl. Dago No. 99");
  await page.getByRole("option", { name: /Jl\. Dago No\. 99, Bandung/ }).click();
  await expect(page.getByText("Home Anchor updated and saved.")).toBeVisible();
  // Map returns to read-only immediately after instant save.
  await expect(page.getByRole("combobox", { name: "Search street, area, or landmark" })).toHaveCount(0);

  // Updated payout destination also persisted across reload.
  await page.getByRole("button", { name: "Payout Destination" }).click();
  await expect(page.getByRole("region", { name: "Payout Destination" })).toContainText(
    "GoPay · •••• 9876 · Rani W",
  );

  const unlockedPrivateRes = await request.get(
    `${FIRESTORE_DOCUMENTS}/seller_private_profiles/${seller.memberId}`,
    { headers: { Authorization: "Bearer owner" } },
  );
  const unlockedPrivateJson = (await unlockedPrivateRes.json()) as {
    fields: Record<string, { stringValue?: string }>;
  };
  expect(unlockedPrivateJson.fields.home_anchor_address?.stringValue).toBe(
    "Jl. Dago No. 99, Bandung",
  );
  expect(unlockedPrivateJson.fields.payout_provider?.stringValue).toBe("GoPay");
  expect(unlockedPrivateJson.fields.payout_account_number?.stringValue).toBe("081234569876");
});
