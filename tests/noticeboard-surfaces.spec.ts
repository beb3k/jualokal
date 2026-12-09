import { expect, test, type Locator } from "@playwright/test";
import { getAuth } from "firebase-admin/auth";
import { signIn } from "./emulator-member";

async function expectPaper(surface: Locator) {
  await expect(surface).toBeVisible();
  await expect(surface).toHaveCSS("background-color", "rgb(255, 254, 245)");
  await expect(surface).toHaveCSS("border-top-left-radius", "4px");
}

test("standalone forms and demo dialogs use paper surfaces and exclude the landing page", async ({ page }) => {
  await page.goto("/");
  const login = page.locator(".public-shell header").getByRole("link", { name: /Log in/ });
  await expect(login).toBeVisible();
  const landingRadius = await login.evaluate(el => getComputedStyle(el).borderRadius);
  expect(await login.evaluate(el => getComputedStyle(el).getPropertyValue("--board-corner"))).toBe("");
  for (const url of ["/login", "/register"]) {
    await page.goto(url);
    await expectPaper(page.locator('[data-slot="card"]').first());
  }

  await page.goto("/?demo=1", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Demo controls", exact: true }).click();
  const controls = page.getByRole("dialog", { name: "Demo controls" });
  await expectPaper(controls);
  await controls.getByRole("button", { name: "Close Demo controls" }).click();
  await expect(controls).toHaveCount(0);
  await page.goto("/");
  await expect(login).toHaveCSS("border-radius", landingRadius);
});

test("identity dialog, map panes and admin cards use the shared noticeboard treatment", async ({ page, context }) => {
  const { uid, db } = await signIn(context, { member_tier: "basic" });
  const profile = db.collection("member_profiles").doc(uid);
  try {
    await profile.update({ is_admin: true });
    await page.goto("/dashboard", { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Verify identity", exact: true }).first().click();
    const dialog = page.getByRole("dialog", { name: "Identity Verification" });
    await expectPaper(dialog);
    const close = dialog.getByRole("button", { name: "Close Identity Verification" });
    await expect(close).toHaveCSS("border-radius", "3px");
    await close.click();
    await expect(dialog).toHaveCount(0);

    await page.goto("/dashboard?mode=buy", { waitUntil: "networkidle" });
    const chip = page.locator(".buyer-overlay-chip");
    if (await chip.isVisible()) await chip.click();
    const nearby = page.getByRole("region", { name: "Nearby listings within 10 km" });
    await expectPaper(nearby);
    await nearby.getByRole("button", { name: "Collapse nearby listings" }).click();
    await expect(chip).toHaveCSS("border-radius", "3px");

    await page.goto("/dashboard?mode=sell", { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Home Anchor", exact: true }).click();
    const anchor = page.getByLabel("Home Anchor", { exact: true }).filter({ has: page.getByRole("heading", { name: "Set your Home Anchor" }) });
    await expectPaper(anchor);
    await expect(anchor.locator(".status-pill")).toHaveCSS("border-radius", "3px");
    await anchor.getByRole("button", { name: "Close Home Anchor panel" }).click();
    await page.goto("/admin", { waitUntil: "networkidle" });
    await expectPaper(page.getByRole("main", { name: "Admin console" }).locator('[data-slot="card"]').first());
  } finally {
    const cleanup = db.batch();
    cleanup.delete(profile);
    cleanup.delete(db.collection("seller_private_profiles").doc(uid));
    await cleanup.commit();
    await getAuth().deleteUser(uid);
  }
});
