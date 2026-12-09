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
        public_first_name: { stringValue: "Member" },
        public_last_initial: { nullValue: null },
        profile_picture_path: { nullValue: null },
        identity_verification_status: { stringValue: "unverified" },
        identity_verified_at: { nullValue: null },
        verification_provider_reference: { nullValue: null },
        successful_handover_count: { integerValue: "0" },
        transaction_partner_count: { integerValue: "0" },
        member_tier: { stringValue: "basic" },
        is_admin: { booleanValue: false },
        is_restricted: { booleanValue: false },
        ...fields,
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

test("Basic Member submits verification, receives private rejection reason, resubmits, and is upgraded on Admin approval", async ({
  browser,
  page,
  request,
}, testInfo) => {
  test.slow();
  const suffix = Math.random().toString(36).slice(2, 6);
  const memberFirstName = `Nadia${suffix}`;
  const memberEmail = uniqueEmail("verify-member", testInfo.project.name);
  const adminEmail = uniqueEmail("verify-admin", testInfo.project.name);

  const memberAccount = await createEmulatorUser(request, memberEmail);
  const adminAccount = await createEmulatorUser(request, adminEmail);

  await seedProfile(request, memberAccount.memberId, {
    public_first_name: { stringValue: memberFirstName },
    public_last_initial: { stringValue: "P" },
  });
  await seedProfile(request, adminAccount.memberId, {
    public_first_name: { stringValue: "Admin" },
    public_last_initial: { stringValue: "J" },
    identity_verification_status: { stringValue: "verified" },
    member_tier: { stringValue: "verified" },
    is_admin: { booleanValue: true },
  });

  // 1. Basic Member submits lightweight non-sensitive verification request via modal.
  await signInOnPage(page, memberEmail);
  const verifySection = page.getByRole("region", { name: "Identity Verification" });
  await verifySection.getByRole("button", { name: "Open verification" }).click();
  const verifyDialog = page.getByRole("dialog", { name: "Identity Verification" });
  await expect(verifyDialog).toContainText("never upload real government ID cards");
  await expect(verifyDialog.locator('input[type="file"]')).toHaveCount(0);

  await verifyDialog.getByLabel("Name confirmation").fill(`${memberFirstName} Putri`);
  await verifyDialog.getByLabel("Phone number or campus/student email").fill(memberEmail);
  await verifyDialog.getByLabel("Short note (optional)").fill("Bandung member");
  await verifyDialog.getByRole("button", { name: "Submit verification request" }).click();

  await expect(verifyDialog).toContainText("Verification pending review", { timeout: 15_000 });
  await verifyDialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(verifySection).toContainText("Verification pending review");
  // Basic Member keeps full dashboard access while pending, and Trust Summary leaks nothing.
  await expect(page.getByRole("heading", { name: "Basic Member" })).toBeVisible();
  const trustSummary = page.getByRole("region", { name: "Trust Summary" });
  await expect(trustSummary).toContainText("Not verified");
  await expect(trustSummary).not.toContainText(new RegExp(`pending|${memberEmail}`, "i"));

  // Pending status survives page reload.
  await page.reload();
  await expect(verifySection).toContainText("Verification pending review");

  // 2. Admin signs in in an isolated browser context, opens /admin, and rejects with reason.
  const adminContext = await browser.newContext({
    viewport: page.viewportSize() ?? { width: 1280, height: 720 },
  });
  const adminPage = await adminContext.newPage();
  await signInOnPage(adminPage, adminEmail);
  await adminPage.getByRole("link", { name: "Admin Console" }).click();
  await expect(adminPage).toHaveURL(/\/admin$/);

  const requestCard = adminPage.getByRole("article", {
    name: `Verification request from ${memberFirstName} P`,
  });
  await expect(requestCard).toBeVisible();
  await expect(requestCard).toContainText(`${memberFirstName} Putri`);
  await expect(requestCard).toContainText(memberEmail);

  // Rejecting with blank reason is blocked.
  await requestCard.getByRole("button", { name: "Reject" }).click();
  await expect(adminPage.getByRole("alert")).toContainText("rejection reason");

  await requestCard
    .getByLabel("Private rejection reason (required if rejecting)")
    .fill("Please use your active campus email or phone number.");
  await requestCard.getByRole("button", { name: "Reject" }).click();
  await expect(adminPage.getByRole("status")).toContainText(`Rejected ${memberFirstName} P`);
  await expect(requestCard).toHaveCount(0);

  // 3. Member sees private rejection reason (never in Trust Summary), edits, and resubmits.
  await page.reload();
  await expect(verifySection).toContainText("Verification not approved");
  await expect(verifySection).toContainText(
    "Please use your active campus email or phone number.",
  );
  await expect(trustSummary).not.toContainText(/campus email|not approved|rejected/i);

  const updatedContact = `${memberFirstName.toLowerCase()}@itb.ac.id`;
  await verifySection.getByRole("button", { name: "Open resubmission" }).click();
  await verifyDialog
    .getByLabel("Phone number or campus/student email")
    .fill(updatedContact);
  await verifyDialog.getByRole("button", { name: "Resubmit verification request" }).click();
  await expect(verifyDialog).toContainText("Verification pending review", { timeout: 15_000 });
  await verifyDialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(verifySection).toContainText("Verification pending review");

  // 4. Admin refreshes queue and approves the resubmitted request.
  await adminPage.getByRole("button", { name: "Refresh queue" }).click();
  await expect(requestCard).toBeVisible();
  await expect(requestCard).toContainText(updatedContact);
  await requestCard.getByRole("button", { name: "Approve" }).click();
  await expect(adminPage.getByRole("status")).toContainText(
    `Approved ${memberFirstName} P — upgraded to Verified Member.`,
  );
  await adminContext.close();

  // 5. Member immediately sees Verified Member badge and 3-purchase / 5-listing limits.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Verified Member" })).toBeVisible();
  await expect(trustSummary).toContainText("Verified");
  await expect(trustSummary).toContainText("Verified Member");
  const tierProgress = page.getByRole("region", { name: "Tier Progress" });
  await expect(tierProgress).toContainText("3 active Purchase Commitments");
  await expect(tierProgress).not.toContainText("active listings");
});

test("Basic Member with 5 clean partners upgrades straight to Trusted Member upon Admin approval", async ({
  browser,
  page,
  request,
}, testInfo) => {
  const suffix = Math.random().toString(36).slice(2, 6);
  const memberFirstName = `Bima${suffix}`;
  const memberEmail = uniqueEmail("trusted-upgrade", testInfo.project.name);
  const adminEmail = uniqueEmail("trusted-admin", testInfo.project.name);
  const member = await createEmulatorUser(request, memberEmail);
  const admin = await createEmulatorUser(request, adminEmail);

  const partners = ["p1", "p2", "p3", "p4", "p5"].map((id) => ({ stringValue: id }));
  await seedProfile(request, member.memberId, {
    public_first_name: { stringValue: memberFirstName },
    public_last_initial: { stringValue: "S" },
    successful_handover_count: { integerValue: "5" },
    transaction_partner_count: { integerValue: "5" },
    successful_partner_ids: { arrayValue: { values: partners } },
    qualifying_partner_ids: { arrayValue: { values: partners } },
  });
  await seedProfile(request, admin.memberId, {
    public_first_name: { stringValue: "Admin" },
    identity_verification_status: { stringValue: "verified" },
    member_tier: { stringValue: "verified" },
    is_admin: { booleanValue: true },
  });

  await signInOnPage(page, memberEmail);
  // Still Basic Member before verification even with 5 partners.
  await expect(page.getByRole("heading", { name: "Basic Member" })).toBeVisible();
  const verifySection = page.getByRole("region", { name: "Identity Verification" });
  await verifySection.getByRole("button", { name: "Open verification" }).click();
  const verifyDialog = page.getByRole("dialog", { name: "Identity Verification" });
  await verifyDialog.getByLabel("Name confirmation").fill(`${memberFirstName} Santoso`);
  await verifyDialog.getByLabel("Phone number or campus/student email").fill("+62 812-3456-7890");
  await verifyDialog.getByRole("button", { name: "Submit verification request" }).click();
  await expect(verifyDialog).toContainText("Verification pending review", { timeout: 15_000 });
  await verifyDialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(verifySection).toContainText("Verification pending review");

  const adminContext = await browser.newContext({
    viewport: page.viewportSize() ?? { width: 1280, height: 720 },
  });
  const adminPage = await adminContext.newPage();
  await signInOnPage(adminPage, adminEmail);
  await adminPage.goto("/admin");
  const requestCard = adminPage.getByRole("article", {
    name: `Verification request from ${memberFirstName} S`,
  });
  await expect(requestCard).toBeVisible();
  await requestCard.getByRole("button", { name: "Approve" }).click();
  await expect(adminPage.getByRole("status")).toContainText(
    `Approved ${memberFirstName} S — upgraded to Trusted Member.`,
  );
  await adminContext.close();

  await page.reload();
  await expect(page.getByRole("heading", { name: "Trusted Member" })).toBeVisible();
  const tierProgress = page.getByRole("region", { name: "Tier Progress" });
  await expect(tierProgress).toContainText("5 active Purchase Commitments");
  await expect(tierProgress).not.toContainText("active listings");
});

test("non-admins are denied access to Admin review route and direct verification_requests access", async ({
  page,
  request,
}, testInfo) => {
  const memberEmail = uniqueEmail("non-admin", testInfo.project.name);
  const member = await createEmulatorUser(request, memberEmail);
  await seedProfile(request, member.memberId, {
    public_first_name: { stringValue: "Tono" },
    is_admin: { booleanValue: false },
  });

  // Direct Firestore read/write on verification_requests is denied to non-admin clients.
  const requestDocUrl = `${FIRESTORE_DOCUMENTS}/verification_requests/${member.memberId}`;
  const writeAttempt = await request.patch(requestDocUrl, {
    data: {
      fields: {
        member_id: { stringValue: member.memberId },
        status: { stringValue: "approved" },
      },
    },
    headers: { Authorization: `Bearer ${member.idToken}` },
  });
  expect(writeAttempt.status()).toBe(403);

  const readAttempt = await request.get(requestDocUrl, {
    headers: { Authorization: `Bearer ${member.idToken}` },
  });
  expect(readAttempt.status()).toBe(403);

  // Non-admin browser navigation to /admin redirects back to /dashboard with no Admin Console link.
  await signInOnPage(page, memberEmail);
  await expect(page.getByRole("link", { name: "Admin Console" })).toHaveCount(0);
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/dashboard$/);
});
