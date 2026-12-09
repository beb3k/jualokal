import { execFileSync } from "node:child_process";
import path from "node:path";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const FIRESTORE_DOCUMENTS =
  "http://127.0.0.1:8080/v1/projects/demo-jualokal/databases/(default)/documents";
const SEED_SCRIPT = path.resolve(process.cwd(), "scripts", "seed-local.mjs");
const LOCAL_PASSWORD = "jualokal-local-123";

function runLocalSeed() {
  return execFileSync(process.execPath, [SEED_SCRIPT], {
    encoding: "utf8",
    env: {
      ...process.env,
      VITE_FIREBASE_PROJECT_ID: "demo-jualokal",
      VITE_FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
      VITE_FIREBASE_FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
    },
  });
}

async function signInStarter(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(LOCAL_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 15_000 });
}

async function signOutStarter(page: Page) {
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/, { timeout: 15_000 });
}

test.describe.configure({ mode: "serial" });

test("seed:local is idempotent, preserves existing emulator data, and separates private seller data", async ({
  request,
}) => {
  // Seed an unrelated pre-existing member profile to verify seed:local does not wipe it.
  const bystanderId = `bystander${Date.now()}`;
  const seedBystanderRes = await request.patch(
    `${FIRESTORE_DOCUMENTS}/member_profiles/${bystanderId}`,
    {
      data: {
        fields: {
          member_id: { stringValue: bystanderId },
          public_first_name: { stringValue: "Bystander" },
          member_tier: { stringValue: "basic" },
          is_restricted: { booleanValue: false },
        },
      },
      headers: { Authorization: "Bearer owner" },
    },
  );
  expect(seedBystanderRes.ok()).toBe(true);

  const firstRun = runLocalSeed();
  expect(firstRun).toContain("Seeded 4 local starter accounts");

  const listAfterFirst = (await (
    await request.get(`${FIRESTORE_DOCUMENTS}/member_profiles?pageSize=200`, {
      headers: { Authorization: "Bearer owner" },
    })
  ).json()) as { documents?: unknown[] };
  const countAfterFirst = listAfterFirst.documents?.length ?? 0;

  const secondRun = runLocalSeed();
  expect(secondRun).toContain("Seeded 4 local starter accounts");
  expect(secondRun).toContain("updated");

  const listAfterSecond = (await (
    await request.get(`${FIRESTORE_DOCUMENTS}/member_profiles?pageSize=200`, {
      headers: { Authorization: "Bearer owner" },
    })
  ).json()) as { documents?: unknown[] };
  expect(listAfterSecond.documents?.length ?? 0).toBe(countAfterFirst);

  // Pre-existing emulator profile remains intact.
  const bystanderRes = await request.get(
    `${FIRESTORE_DOCUMENTS}/member_profiles/${bystanderId}`,
    { headers: { Authorization: "Bearer owner" } },
  );
  expect(bystanderRes.ok()).toBe(true);

  // Trusted Seller profile keeps exact Home Anchor & full payout ONLY in seller_private_profiles.
  const trustedProfileRes = await request.get(
    `${FIRESTORE_DOCUMENTS}/member_profiles/starterTrustedSeller`,
    { headers: { Authorization: "Bearer owner" } },
  );
  expect(trustedProfileRes.ok()).toBe(true);
  const trustedProfileText = await trustedProfileRes.text();
  const trustedProfile = JSON.parse(trustedProfileText) as {
    fields: Record<string, unknown>;
  };
  expect(trustedProfile.fields.member_tier).toEqual({ stringValue: "trusted" });
  expect(trustedProfile.fields.seller_activated).toEqual({ booleanValue: true });
  expect(trustedProfile.fields.home_anchor).toBeUndefined();
  expect(trustedProfile.fields.home_anchor_address).toBeUndefined();
  expect(trustedProfile.fields.payout_account_number).toBeUndefined();
  expect(trustedProfileText).not.toContain("0000004242");

  const trustedPrivateRes = await request.get(
    `${FIRESTORE_DOCUMENTS}/seller_private_profiles/starterTrustedSeller`,
    { headers: { Authorization: "Bearer owner" } },
  );
  expect(trustedPrivateRes.ok()).toBe(true);
  const trustedPrivate = (await trustedPrivateRes.json()) as {
    fields: Record<string, { stringValue?: string }>;
  };
  expect(trustedPrivate.fields.home_anchor_address?.stringValue).toBe(
    "Fictional Sample Street No. 10, Example District",
  );
  expect(trustedPrivate.fields.payout_provider?.stringValue).toBe("BCA");
  expect(trustedPrivate.fields.payout_account_number?.stringValue).toBe("0000004242");

  // Guardrail: refuses to run against a non-demo / production project ID.
  let stderrOutput = "";
  try {
    execFileSync(process.execPath, [SEED_SCRIPT], {
      encoding: "utf8",
      stdio: "pipe",
      env: {
        ...process.env,
        VITE_FIREBASE_PROJECT_ID: "prod-jualokal",
        VITE_FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
        VITE_FIREBASE_FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
      },
    });
  } catch (error) {
    stderrOutput = String((error as { stderr?: unknown }).stderr ?? "");
  }
  expect(stderrOutput).toContain("Refusing to run local starter seed against non-demo project");
});

test("all four seeded starter accounts sign in via /login into their exact tier, Seller, or Admin views", async ({
  page,
}) => {
  test.slow();
  runLocalSeed();

  // 1. Basic Member
  await signInStarter(page, "basic@jualokal.test");
  await expect(page.getByRole("heading", { name: "Basic Member" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Public Identity" })).toContainText("Budi S");
  await expect(page.getByRole("region", { name: "Tier Progress" })).toContainText(
    "1 active Purchase Commitment",
  );
  await expect(page.getByRole("region", { name: "Tier Progress" })).not.toContainText(
    "active listings",
  );
  await expect(page.getByRole("button", { name: "Activate selling" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Admin Console" })).toHaveCount(0);
  await signOutStarter(page);

  // 2. Verified Member
  await signInStarter(page, "verified@jualokal.test");
  await expect(page.getByRole("heading", { name: "Verified Member" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Public Identity" })).toContainText("Sari P");
  await expect(page.getByRole("region", { name: "Tier Progress" })).toContainText(
    "3 active Purchase Commitments",
  );
  await expect(page.getByRole("region", { name: "Tier Progress" })).not.toContainText(
    "active listings",
  );
  await expect(page.getByRole("region", { name: "Trust Summary" })).toContainText("Verified");
  await expect(page.getByRole("button", { name: "Activate selling" })).toBeVisible();
  await signOutStarter(page);

  // 3. Trusted Member with active Seller Workspace, fictional Home Anchor, and masked payout
  await signInStarter(page, "trusted-seller@jualokal.test");
  await expect(page.getByRole("heading", { name: "Trusted Member" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Public Identity" })).toContainText("Dimas R");
  await expect(page.getByRole("region", { name: "Tier Progress" })).toContainText(
    "5 active Purchase Commitments",
  );
  await expect(page.getByRole("region", { name: "Tier Progress" })).toContainText(
    "10 active listings",
  );
  await page.getByRole("button", { name: "Open Seller workspace" }).click();
  await expect(page.getByRole("navigation", { name: "Seller workspace panels" })).toBeVisible({
    timeout: 15_000,
  });
  await page.getByRole("button", { name: "Home Anchor" }).click();
  await expect(page.getByRole("heading", { name: "Set your Home Anchor" })).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "Home Anchor", exact: true })
      .getByLabel(/Location label \/ address/i),
  ).toHaveValue("Fictional Sample Street No. 10, Example District");
  await page.getByRole("button", { name: "Payout Destination" }).click();
  await expect(page.getByRole("region", { name: "Payout Destination" })).toContainText(
    "BCA · •••• 4242 · Dimas R (Local Test)",
  );
  await expect(page.locator("body")).not.toContainText("0000004242");
  await page.getByRole("button", { name: /My Listings/ }).click();
  await expect(page.getByRole("region", { name: "My Listings" })).toContainText("0/10 active");
  await page.getByRole("button", { name: "Close My Listings panel" }).click();
  await signOutStarter(page);

  // 4. Admin
  await signInStarter(page, "admin@jualokal.test");
  await expect(page.getByRole("link", { name: "Admin Console" })).toBeVisible();
  await page.getByRole("link", { name: "Admin Console" }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole("heading", { name: "Verification Review Queue" })).toBeVisible();
});
