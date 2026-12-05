import { expect, test, type Locator, type Page } from "@playwright/test";

async function expectHorizontallyContained(page: Page, locator: Locator) {
  const box = await locator.boundingBox();
  const viewport = page.viewportSize();
  expect(box).not.toBeNull();
  expect(viewport).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(-1);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width + 1);
}

test("public visitors understand Jualokal and reach real registration without seeing listings", async ({
  page,
}) => {
  await page.goto("/");

  await expect(
    page.getByRole("heading", { name: "Buy and sell secondhand items near you." }),
  ).toBeVisible();
  await expect(page.getByText(/^Jualokal is a marketplace for secondhand items\./)).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: /^Secondhand items$/ })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: /^Nearby handover$/ })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: /^Private address$/ })).toBeVisible();

  const marketplacePaths = page.getByRole("region", { name: "Marketplace paths" });
  await expect(marketplacePaths.getByRole("heading", { name: "Buy nearby" })).toBeVisible();
  await expect(
    marketplacePaths.getByRole("link", { name: "Join Jualokal to buy" }),
  ).toBeVisible();
  const sellStage = marketplacePaths.getByRole("button", { name: "Sell", exact: true });
  if (await sellStage.isVisible()) await sellStage.click();
  await expect(marketplacePaths.getByRole("heading", { name: "Sell nearby" })).toBeVisible();
  await expect(
    marketplacePaths.getByRole("link", { name: "Join Jualokal to sell" }),
  ).toBeVisible();

  await expectHorizontallyContained(
    page,
    page.getByRole("region", { name: "Buying and selling nearby" }),
  );
  await expectHorizontallyContained(page, marketplacePaths);
  for (const pathCard of await marketplacePaths.getByRole("article").all()) {
    await expectHorizontallyContained(page, pathCard);
  }

  await expect(page.getByRole("region", { name: "Demo Listing" })).toHaveCount(0);
  await expect(page.getByText(/Rp\s?\d/)).toHaveCount(0);

  await page.getByRole("main").getByRole("link", { name: "Join Jualokal", exact: true }).click();
  await expect(page).toHaveURL(/\/register$/);
  await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
});

test("anonymous visitors cannot open the member dashboard", async ({ page }) => {
  await page.goto("/dashboard");

  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  await expect(page.getByRole("main", { name: "Verified Member marketplace" })).toHaveCount(0);
});

test("Demo Mode persists in the URL and stays clearly fictional after refresh", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Open the demo" }).click();

  await expect(page).toHaveURL(/[?&]demo=1(?:&|$)/);
  const notice = page.getByRole("status", { name: "Demo Mode simulation" });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("Demo - simulation");
  await expect(page.getByRole("region", { name: "Seller discovery map" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Open List panel: 3 seller areas, 25 listings" }),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "Demo Listing" })).toHaveCount(0);

  await page.getByRole("button", { name: "Demo controls" }).click();
  const drawer = page.getByRole("dialog", { name: "Demo controls" });
  await expect(drawer).toContainText(
    "Accounts, listings, location, identity status, and activity are fictional.",
  );
  await expect(drawer.getByRole("combobox", { name: "Selected fictional account" })).toBeVisible();
  await expect(drawer.getByRole("group", { name: "Demo session totals" })).toBeVisible();
  await drawer.getByRole("button", { name: "Close Demo controls" }).click();

  await page.reload();
  await expect(page).toHaveURL(/[?&]demo=1(?:&|$)/);
  await expect(page.getByRole("status", { name: "Demo Mode simulation" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Seller discovery map" })).toBeVisible();

  await page.getByRole("button", { name: /Open List panel:/ }).click();
  await page.getByRole("button", { name: "View item" }).first().click();
  await expect(page.getByRole("region", { name: "Demo Listing" })).toHaveCount(1);
});

test("public, auth, and Demo layouts avoid horizontal clipping", async ({ page }) => {
  for (const path of ["/", "/register", "/login"]) {
    await page.goto(path);
    await expect(page.getByRole("main")).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
  }

  await page.goto("/?demo=1");
  await expect(page.getByRole("region", { name: "Seller discovery map" })).toBeVisible();
  const demoOverflow = await page.evaluate(() => ({
    horizontal: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    vertical: document.documentElement.scrollHeight - document.documentElement.clientHeight,
  }));
  expect(demoOverflow.horizontal).toBeLessThanOrEqual(1);
  expect(demoOverflow.vertical).toBeLessThanOrEqual(1);
});
