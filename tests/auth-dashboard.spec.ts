import { expect, test } from "@playwright/test";
import type { APIRequestContext, Page } from "@playwright/test";

// These tests run against the Firebase Emulator Suite (`npm test` starts it).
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

async function completePublicIdentitySetup(
  page: Page,
  firstName: string,
  lastName = "",
) {
  await expect(
    page.getByRole("heading", { name: "Set your Public Identity" }),
  ).toBeVisible({ timeout: 15_000 });

  const saveButton = page.getByRole("button", {
    name: "Save Public Identity & enter marketplace",
  });
  await expect(async () => {
    await page.getByLabel("First name").fill("");
    await page.getByLabel("First name").fill(firstName);
    await page.getByLabel("Last name (optional)").fill("");
    if (lastName) {
      await page.getByLabel("Last name (optional)").fill(lastName);
    }
    await page.getByRole("checkbox").setChecked(false);
    await page.getByRole("checkbox").setChecked(true);
    await expect(saveButton).toBeEnabled({ timeout: 1_000 });
  }).toPass();
  await saveButton.click();
}

test("anonymous visitors are redirected away from protected member and admin routes", async ({
  page,
}) => {
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();

  await page.goto("/admin");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
});

test("homepage prioritizes real sign-up and sign-in with Demo Mode as a quiet secondary link", async ({
  page,
}) => {
  await page.goto("/");

  const joinLink = page.getByRole("link", { name: "Join Jualokal", exact: true });
  const loginLink = page.getByRole("main").getByRole("link", { name: "Log in", exact: true });
  const demoButton = page.getByRole("button", { name: "Open the demo" });

  await expect(joinLink).toBeVisible();
  await expect(joinLink).toHaveClass(/button-primary/);
  await expect(loginLink).toBeVisible();
  await expect(loginLink).toHaveClass(/button-outline/);
  await expect(demoButton).toBeVisible();
  await expect(demoButton).toHaveClass(/button-quiet/);

  await joinLink.click();
  await expect(page).toHaveURL(/\/register$/);
  await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();

  await page.goto("/");
  await page.getByRole("main").getByRole("link", { name: "Log in", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
});

test("landing does not host authenticated onboarding", async ({ page }) => {
  await page.goto("/?onboarding=verify");

  await expect(
    page.getByRole("heading", { name: "Set your Public Identity" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Buy and sell secondhand items near you." }),
  ).toBeVisible();
});

test("login rejects invalid credentials without exposing them in the URL", async ({ page }) => {
  await page.goto("/login");

  await page.getByLabel("Email").fill("not-a-member@example.com");
  await page.getByLabel("Password").fill("incorrect-password");
  await page.getByRole("button", { name: "Sign in" }).click();

  // The first Auth emulator round trip on a cold dev server can be slow.
  await expect(page.getByRole("alert")).toHaveText("Email or password is incorrect.", {
    timeout: 15_000,
  });
  await expect(page).toHaveURL(/\/login$/);
  expect(page.url()).not.toContain("not-a-member@example.com");
  expect(page.url()).not.toContain("incorrect-password");
});

test("login offers Google without collecting extra identity evidence", async ({ page }) => {
  await page.goto("/login");

  await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
  await expect(page.locator('input[type="file"], input[type="tel"]')).toHaveCount(0);
});

test("Google login popup cancellation reports cleanly without signing in", async ({ page }) => {
  await page.goto("/login");

  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Continue with Google" }).click();
  const popup = await popupPromise;

  await expect.poll(() => popup.url(), { timeout: 15_000 }).toContain("providerId=google.com");
  await popup.close();
  // Firebase notices a closed popup by polling, which can take several seconds.
  await expect(page.getByRole("alert")).toHaveText("Google sign-in was cancelled.", {
    timeout: 15_000,
  });
});

test("registration collects account credentials but no identity evidence", async ({ page }) => {
  await page.goto("/register");

  const registration = page.getByRole("main");
  await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
  await expect(registration.getByRole("button", { name: "Continue with Google" })).toBeVisible();
  await expect(registration.getByLabel("Email")).toBeVisible();
  await expect(registration.getByLabel("Password", { exact: true })).toBeVisible();
  await expect(registration.getByLabel("Confirm password")).toBeVisible();
  await expect(
    registration.locator('input[type="file"], input[type="tel"]'),
  ).toHaveCount(0);
  await expect(registration).toContainText(
    "Never upload identity documents, selfies, or biometrics here.",
  );
  await expect(registration).toContainText("JUALOKAL MEMBERSHIP");
  await expect(registration).not.toContainText("SELLER REGISTRATION");
  await expect(registration).not.toContainText(/simulated/i);

  await page.goto("/register?mode=sell");
  await expect(registration).toContainText("JUALOKAL MEMBERSHIP");
  await expect(registration).not.toContainText("SELLER REGISTRATION");
  await expect(registration).not.toContainText(/simulated/i);
});

test("registration rejects mismatched passwords without sending credentials", async ({ page }) => {
  await page.goto("/register");

  await page.getByLabel("Email").fill("new-member@example.com");
  await page.getByLabel("Password", { exact: true }).fill("correct-password");
  await page.getByLabel("Confirm password").fill("different-password");
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(page.getByRole("alert")).toHaveText("Passwords do not match.");
  await expect(page).toHaveURL(/\/register$/);
  expect(page.url()).not.toContain("new-member@example.com");
  expect(page.url()).not.toContain("correct-password");
});

test("email sign-up completes Public Identity setup, discards full last name, and enters as Basic Member", async ({
  page,
  request,
}, testInfo) => {
  const email = uniqueEmail("member", testInfo.project.name);

  await page.goto("/register");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill("correct-password");
  await page.getByLabel("Confirm password").fill("correct-password");
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 15_000 });
  expect(page.url()).not.toContain("correct-password");

  await completePublicIdentitySetup(page, "Rani", "Wijaya");

  const main = page.getByRole("main", { name: "Member marketplace dashboard" });
  await expect(main).toBeVisible({ timeout: 15_000 });
  await expect(main.getByRole("heading", { name: "Basic Member" })).toBeVisible();
  await expect(main.getByRole("region", { name: "Public Identity" })).toContainText("Rani W");
  await expect(main.getByRole("region", { name: "Public Identity" })).not.toContainText("Wijaya");

  const trustSummary = main.getByRole("region", { name: "Trust Summary" });
  await expect(trustSummary).toContainText("Not verified");
  await expect(trustSummary).toContainText("0 successful handovers");
  await expect(trustSummary).toContainText("0 different partners");
  await expect(trustSummary).toContainText("Basic Member");

  const tierProgress = main.getByRole("region", { name: "Tier Progress" });
  await expect(tierProgress).toContainText("1 active Purchase Commitment");
  await expect(tierProgress).not.toContainText("active listings");
  await expect(tierProgress).not.toContainText("Checkout Hold");
  await expect(tierProgress).toContainText("0 of 5 different partners");
  await expect(main).not.toContainText("Home Anchor private");
  await expect(main).not.toContainText(/simulated/i);

  // Persists across reload without re-prompting for Public Identity.
  await page.reload();
  await expect(main.getByRole("heading", { name: "Basic Member" })).toBeVisible();
  await expect(main.getByRole("region", { name: "Public Identity" })).toContainText("Rani W");

  // Confirm full last name was discarded and account stays Basic (unverified) in Firestore.
  const lookup = await request.post(
    `${AUTH_EMULATOR}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-api-key`,
    { data: { email, password: "correct-password", returnSecureToken: true } },
  );
  const { localId } = (await lookup.json()) as { localId: string };
  const docResponse = await request.get(`${FIRESTORE_DOCUMENTS}/member_profiles/${localId}`, {
    headers: { Authorization: "Bearer owner" },
  });
  const docText = await docResponse.text();
  expect(docText).toContain('"Rani"');
  expect(docText).toContain('"W"');
  expect(docText).toContain('"unverified"');
  expect(docText).toContain('"basic"');
  expect(docText).not.toContain("Wijaya");

  // Non-admin members cannot open /admin.
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/dashboard$/);

  const signOutButton = page.getByRole("button", { name: "Sign out" });
  await signOutButton.click();
  await expect(page).toHaveURL(/\/login$/);

  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login$/);

  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct-password");
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 15_000 });
  await expect(page.getByRole("region", { name: "Public Identity" })).toContainText("Rani W");
});

test("mononymous member leaves optional last name blank and enters as Basic Member", async ({
  page,
}, testInfo) => {
  const email = uniqueEmail("mono", testInfo.project.name);

  await page.goto("/register");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill("correct-password");
  await page.getByLabel("Confirm password").fill("correct-password");
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 15_000 });
  await completePublicIdentitySetup(page, "Sukarno");

  const publicIdentityCard = page.getByRole("region", { name: "Public Identity" });
  await expect(publicIdentityCard.getByRole("heading", { name: "Sukarno", exact: true })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByRole("heading", { name: "Basic Member" })).toBeVisible();
});

test("first-time Google sign-in completes Public Identity setup and enters as Basic Member", async ({
  page,
}) => {
  await page.goto("/login");

  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Continue with Google" }).click();
  const popup = await popupPromise;

  await popup.getByRole("button", { name: "Add new account" }).click({ timeout: 15_000 });
  await popup.getByRole("button", { name: "Auto-generate user information" }).click();
  await popup.getByRole("button", { name: "Sign in with Google.com" }).click();

  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 20_000 });
  await completePublicIdentitySetup(page, "Dewi", "Kartika");

  const publicIdentityCard = page.getByRole("region", { name: "Public Identity" });
  await expect(publicIdentityCard.getByRole("heading", { name: "Dewi K", exact: true })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByRole("region", { name: "Trust Summary" })).toContainText("Basic Member");
});

test("restricted members stay blocked from the marketplace without exposing enforcement reasons", async ({
  page,
  request,
}, testInfo) => {
  const email = uniqueEmail("restricted", testInfo.project.name);
  const { memberId } = await createEmulatorUser(request, email);

  const seeded = await request.patch(`${FIRESTORE_DOCUMENTS}/member_profiles/${memberId}`, {
    data: {
      fields: {
        member_id: { stringValue: memberId },
        public_first_name: { stringValue: "Siti" },
        public_last_initial: { stringValue: "A" },
        profile_picture_path: { nullValue: null },
        identity_verification_status: { stringValue: "unverified" },
        identity_verified_at: { nullValue: null },
        verification_provider_reference: { nullValue: null },
        successful_handover_count: { integerValue: "0" },
        transaction_partner_count: { integerValue: "0" },
        member_tier: { stringValue: "basic" },
        is_admin: { booleanValue: false },
        is_restricted: { booleanValue: true },
      },
    },
    headers: { Authorization: "Bearer owner" },
  });
  expect(seeded.ok()).toBe(true);

  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct-password");
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 15_000 });
  const restrictedView = page.getByRole("main", { name: "Marketplace unavailable" });
  await expect(restrictedView).toBeVisible();
  await expect(restrictedView).toContainText("This account cannot enter the marketplace.");
  await expect(restrictedView).not.toContainText(/strike|dispute|safety report|fraud/i);
  await expect(page.getByRole("region", { name: "Tier Progress" })).toHaveCount(0);

  await page.goto("/admin");
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(restrictedView).toBeVisible();
});

test("registering through mode=sell automatically opens Seller Activation on the dashboard", async ({
  page,
}, testInfo) => {
  const email = uniqueEmail("seller", testInfo.project.name);

  await page.goto("/register?mode=sell");
  await expect(page.getByRole("main")).toContainText("JUALOKAL MEMBERSHIP");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill("correct-password");
  await page.getByLabel("Confirm password").fill("correct-password");
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(page).toHaveURL(/\/dashboard\?mode=sell$/, { timeout: 15_000 });
  await completePublicIdentitySetup(page, "Budi");

  await expect(page).toHaveURL(/\/dashboard\?mode=sell$/, { timeout: 15_000 });
  await expect(page.getByRole("dialog", { name: "Seller Activation" })).toBeVisible();
});

test("Firestore rules keep member profiles private and block all client writes to protected fields", async ({
  request,
}, testInfo) => {
  const owner = await createEmulatorUser(request, uniqueEmail("owner", testInfo.project.name));
  const other = await createEmulatorUser(request, uniqueEmail("other", testInfo.project.name));
  const profileUrl = `${FIRESTORE_DOCUMENTS}/member_profiles/${owner.memberId}`;
  const otherProfileUrl = `${FIRESTORE_DOCUMENTS}/member_profiles/${other.memberId}`;
  const profile = {
    fields: {
      member_id: { stringValue: owner.memberId },
      identity_verification_status: { stringValue: "unverified" },
      member_tier: { stringValue: "basic" },
      is_admin: { booleanValue: false },
      successful_handover_count: { integerValue: "0" },
      active_strike_count: { integerValue: "0" },
      is_restricted: { booleanValue: false },
    },
  };

  // The emulator's "owner" token bypasses rules, standing in for the Admin SDK.
  const seeded = await request.patch(profileUrl, {
    data: profile,
    headers: { Authorization: "Bearer owner" },
  });
  expect(seeded.ok()).toBe(true);

  const anonymousRead = await request.get(profileUrl);
  expect(anonymousRead.status()).toBe(403);

  const otherMemberRead = await request.get(profileUrl, {
    headers: { Authorization: `Bearer ${other.idToken}` },
  });
  expect(otherMemberRead.status()).toBe(403);

  const ownRead = await request.get(profileUrl, {
    headers: { Authorization: `Bearer ${owner.idToken}` },
  });
  expect(ownRead.status()).toBe(200);

  // Clients must never create a spoofed profile with Admin or Trusted fields.
  const clientCreateSpoof = await request.patch(otherProfileUrl, {
    data: {
      fields: {
        member_id: { stringValue: other.memberId },
        is_admin: { booleanValue: true },
        member_tier: { stringValue: "trusted" },
        identity_verification_status: { stringValue: "verified" },
      },
    },
    headers: { Authorization: `Bearer ${other.idToken}` },
  });
  expect(clientCreateSpoof.status()).toBe(403);

  // Clients must never modify protected account fields on their own profile.
  const protectedMutations: Array<{ field: string; value: Record<string, unknown> }> = [
    { field: "is_admin", value: { booleanValue: true } },
    { field: "member_tier", value: { stringValue: "trusted" } },
    { field: "identity_verification_status", value: { stringValue: "verified" } },
    { field: "successful_handover_count", value: { integerValue: "99" } },
    { field: "active_strike_count", value: { integerValue: "0" } },
    { field: "is_restricted", value: { booleanValue: true } },
  ];

  for (const mutation of protectedMutations) {
    const attempt = await request.patch(
      `${profileUrl}?updateMask.fieldPaths=${mutation.field}`,
      {
        data: { fields: { [mutation.field]: mutation.value } },
        headers: { Authorization: `Bearer ${owner.idToken}` },
      },
    );
    expect(attempt.status()).toBe(403);
  }

  // Clients must never delete profiles or write directly to other collections.
  const deleteAttempt = await request.delete(profileUrl, {
    headers: { Authorization: `Bearer ${owner.idToken}` },
  });
  expect(deleteAttempt.status()).toBe(403);

  const directListingWrite = await request.patch(
    `${FIRESTORE_DOCUMENTS}/listings/client-spoofed-listing`,
    {
      data: { fields: { seller_id: { stringValue: owner.memberId } } },
      headers: { Authorization: `Bearer ${owner.idToken}` },
    },
  );
  expect(directListingWrite.status()).toBe(403);
});
