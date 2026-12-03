import { expect, test, type Locator, type Page } from "@playwright/test";

async function openTrustDemo(page: Page) {
  await page.goto("/?demo=1");
  await page.getByRole("button", { name: "Demo controls" }).click({ timeout: 20_000 });
  await page.getByRole("button", { name: "Trust overview" }).click();

  return page.getByRole("region", { name: "Tier Progress" });
}

async function recordSuccess(page: Page, sellerIndex: number) {
  await page.getByRole("combobox", { name: "Qualifying Demo Seller" }).click();
  await page.getByRole("listbox").getByRole("option").nth(sellerIndex).click();
  await page.getByRole("button", { name: "Record successful handover" }).click();
}

async function expectTier(
  progress: Locator,
  tier: "Basic" | "Verified" | "Trusted",
  purchaseCap: 1 | 3 | 5,
  listingCap: 2 | 5 | 10,
) {
  await expect(progress).toContainText(new RegExp(`${tier} Member`, "i"));
  await expect(progress).toContainText(
    new RegExp(`${purchaseCap} active Purchase Commitment`, "i"),
  );
  await expect(progress).toContainText(
    new RegExp(`${listingCap} active listings`, "i"),
  );
}

test("Basic Member handovers credit toward Trusted Member only after verification, and repeat sellers do not advance progress", async ({
  page,
}) => {
  const progress = await openTrustDemo(page);

  await expectTier(progress, "Basic", 1, 2);

  await recordSuccess(page, 0);
  await recordSuccess(page, 0);

  await expect(progress).toContainText(/2 successful handovers/i);
  await expect(progress).toContainText(/1 (?:qualifying )?different (?:Demo )?seller/i);
  await expectTier(progress, "Basic", 1, 2);

  for (const sellerIndex of [1, 2, 3, 4]) {
    await recordSuccess(page, sellerIndex);
  }

  // Unverified Basic Members never skip straight to Trusted Member.
  await expect(progress).toContainText(/5 (?:qualifying )?different (?:Demo )?sellers/i);
  await expectTier(progress, "Basic", 1, 2);

  // Once verified, clean handovers completed while Basic immediately count toward Trusted Member.
  await page.getByRole("button", { name: "Approve Identity Verification" }).click();
  await expectTier(progress, "Trusted", 5, 10);
});

test("custom Seller selector is keyboard-operable and trust cards use the viewport", async ({
  page,
}, testInfo) => {
  await openTrustDemo(page);
  const sellerSelect = page.getByRole("combobox", { name: "Qualifying Demo Seller" });

  await sellerSelect.press("ArrowDown");
  const sellerOptions = page.getByRole("listbox");
  const firstOption = sellerOptions.getByRole("option", { name: /Dimas P./ });
  const secondOption = sellerOptions.getByRole("option", { name: /Sari N./ });
  await expect(firstOption).toBeFocused();
  await firstOption.press("ArrowDown");
  await expect(secondOption).toBeFocused();
  await secondOption.press("Enter");
  await expect(sellerSelect).toContainText("Sari N.");
  await expect(sellerSelect).toBeFocused();

  const boxes = await page.locator(".trust-overview").evaluate((overview) => {
    const progressElement = overview.querySelector('[aria-label="Tier Progress"]');
    const summaryElement = overview.querySelector('[aria-label="Trust Summary preview"]');
    if (!(progressElement instanceof HTMLElement) || !(summaryElement instanceof HTMLElement)) {
      return null;
    }
    const progressBox = progressElement.getBoundingClientRect();
    const summaryBox = summaryElement.getBoundingClientRect();
    return {
      progress: { x: progressBox.x, y: progressBox.y, width: progressBox.width, height: progressBox.height },
      summary: { x: summaryBox.x, y: summaryBox.y },
    };
  });
  if (!boxes) throw new Error("Trust overview layout unavailable");
  if (testInfo.project.name === "desktop") {
    expect(boxes.summary.x).toBeGreaterThan(boxes.progress.x + boxes.progress.width);
    expect(Math.abs(boxes.summary.y - boxes.progress.y)).toBeLessThan(8);
  } else {
    expect(boxes.summary.y).toBeGreaterThan(boxes.progress.y + boxes.progress.height);
  }
});

test("a first strike drops Trusted to Verified (never Basic) and warns, while a second overlapping strike suspends both roles", async ({
  page,
}) => {
  const progress = await openTrustDemo(page);
  await page.getByRole("button", { name: "Approve Identity Verification" }).click();
  for (const sellerIndex of [0, 1, 2, 3, 4]) {
    await recordSuccess(page, sellerIndex);
  }
  await expectTier(progress, "Trusted", 5, 10);

  await page.getByRole("button", { name: "Add Reliability Strike" }).click();

  await expectTier(progress, "Verified", 3, 5);
  await expect(progress).toContainText(/1 active Reliability Strike/i);
  await expect(progress).toContainText(/warning/i);

  const publicSummary = page.getByRole("region", { name: "Trust Summary preview" });
  await expect(publicSummary.getByText(/simulated as verified/i)).toBeVisible();
  await expect(publicSummary.getByText("5 successful handovers", { exact: true })).toBeVisible();
  await expect(publicSummary.getByText("5 different partners", { exact: true })).toBeVisible();
  await expect(publicSummary.getByRole("heading", { name: /Verified Member/i })).toBeVisible();

  const privateText = await progress.innerText();
  expect(privateText).toMatch(/strike/i);
  const publicTextAfterFirstStrike = await publicSummary.innerText();
  expect(publicTextAfterFirstStrike).not.toMatch(
    /blocker|strike|expiry|appeal|suspend|enforcement|reason/i,
  );

  await page.getByRole("button", { name: "Add Reliability Strike" }).click();

  await expect(progress).toContainText(/2 active Reliability Strikes/i);
  await expect(progress).toContainText(
    /buying and selling (?:are )?(?:suspended|unavailable)/i,
  );
  const publicTextAfterSecondStrike = await publicSummary.innerText();
  expect(publicTextAfterSecondStrike).not.toMatch(
    /blocker|strike|expiry|appeal|suspend|enforcement|reason/i,
  );
});

test("a Reliability Strike remains active until its exact 30-day expiry", async ({ page }) => {
  const progress = await openTrustDemo(page);
  await page.getByRole("button", { name: "Approve Identity Verification" }).click();
  for (const sellerIndex of [0, 1, 2, 3, 4]) {
    await recordSuccess(page, sellerIndex);
  }
  await page.getByRole("button", { name: "Add Reliability Strike" }).click();

  await page
    .getByRole("button", { name: "Advance to one millisecond before strike expiry" })
    .click();
  await expect(progress).toContainText(/1 active Reliability Strike/i);
  await expect(progress).toContainText(/warning/i);
  await expectTier(progress, "Verified", 3, 5);

  await page.getByRole("button", { name: "Advance to exact strike expiry" }).click();
  await expect(progress).toContainText(/no active Reliability Strikes/i);
  await expect(progress).toContainText(/0 (?:of|\/) 5/i);
  await expect(progress).not.toContainText(/warning/i);
  await expectTier(progress, "Verified", 3, 5);
});

test("clearing an ordinary issue restarts progress and permits re-earning Trusted Member", async ({ page }) => {
  const progress = await openTrustDemo(page);
  await page.getByRole("button", { name: "Approve Identity Verification" }).click();
  for (const sellerIndex of [0, 1, 2, 3, 4]) {
    await recordSuccess(page, sellerIndex);
  }
  await expectTier(progress, "Trusted", 5, 10);

  await page.getByRole("button", { name: "Add Reliability Strike" }).click();
  await page.getByRole("button", { name: "Clear ordinary issue" }).click();

  await expect(progress).toContainText(/no active (?:issues|Reliability Strikes)/i);
  await expect(progress).toContainText(/0 (?:of|\/) 5/i);
  await expectTier(progress, "Verified", 3, 5);

  for (const sellerIndex of [0, 1, 2, 3, 4]) {
    await recordSuccess(page, sellerIndex);
  }
  await expect(progress).toContainText(/5 (?:qualifying )?different (?:Demo )?sellers/i);
  await expectTier(progress, "Trusted", 5, 10);
});
