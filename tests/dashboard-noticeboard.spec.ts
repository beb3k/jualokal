import { expect, test } from "@playwright/test";
import { getAuth } from "firebase-admin/auth";
import { signIn } from "./emulator-member";

test("member noticeboard keeps the active destination and overview actions accessible", async ({ page, context }, info) => {
  const { db, uid } = await signIn(context);
  const phone = info.project.name === "phone";
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/dashboard", { waitUntil: "networkidle" });
    const board = page.getByRole("main", { name: "Member marketplace dashboard" });
    await expect(board.getByRole("heading", { name: /Hi, Photo/ })).toBeVisible();
    await expect(board.getByText("Your neighborhood noticeboard")).toBeVisible();
    const nav = page.getByRole("navigation", { name: phone ? "Mobile dashboard navigation" : "Marketplace sections" });
    await expect(nav.locator(".jl-nav-label")).toHaveText(["Overview", "Buy", "Orders", "Messages", phone ? "More" : "Sell"]);
    const overview = nav.getByRole("button", { name: "Overview" });
    await expect(overview).toHaveAttribute("aria-current", "page");
    expect(await overview.evaluate(el => getComputedStyle(el, "::before").transitionDuration)).toMatch(/^0s(, 0s)*$/);
    const photo = board.locator(".jl-board-photo img");
    await expect.poll(() => photo.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await board.getByRole("button", { name: "Buy", exact: true }).click();
    await expect(board.getByRole("button", { name: "Buy", exact: true })).toHaveAttribute("aria-pressed", "true");
    if (phone) {
      await page.setViewportSize({ width: 320, height: 680 });
      await expect(nav.getByText("Messages", { exact: true })).toBeInViewport();
      const clipped = await board.locator("button:visible").evaluateAll(buttons => buttons.filter(button => {
        const rect = button.getBoundingClientRect();
        return rect.left < -1 || rect.right > window.innerWidth + 1;
      }).map(button => button.textContent?.trim()));
      expect(clipped).toEqual([]);
      await nav.getByRole("button", { name: "Open more menu" }).click();
      const more = page.getByRole("dialog", { name: "More marketplace actions" });
      await expect(more.getByRole("button", { name: "Seller workspace", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
    }
    await nav.getByRole("button", { name: "Orders" }).click();
    await expect(nav.getByRole("button", { name: "Orders" })).toHaveAttribute("aria-current", "page");
    await overview.click();
    await expect(board).toBeVisible();
  } finally {
    const batch = db.batch();
    batch.delete(db.collection("member_profiles").doc(uid));
    batch.delete(db.collection("seller_private_profiles").doc(uid));
    await batch.commit();
    await getAuth().deleteUser(uid);
  }
});
