import { expect, test } from "@playwright/test";
import { getAuth } from "firebase-admin/auth";
import { signIn } from "./emulator-member";

test("member workspace tabs and forms stay usable across the noticeboard", async ({ page, context }, info) => {
  const { db, uid } = await signIn(context);
  const phone = info.project.name === "phone";
  const lime = "rgb(217, 243, 108)";
  try {
    await page.goto("/dashboard?mode=buy", { waitUntil: "networkidle" });
    const nav = page.getByRole("navigation", { name: phone ? "Mobile dashboard navigation" : "Marketplace sections" });
    const view = page.getByRole("group", { name: "Discovery view" });
    await view.getByRole("button", { name: "List", exact: true }).click();
    const list = page.getByRole("region", { name: "Nearby listings list view" });
    await expect(list.getByRole("tab", { name: /All/ })).toHaveCSS("background-color", lime);
    await view.getByRole("button", { name: "Map", exact: true }).click();
    await expect(page.getByRole("region", { name: "Nearby sellers map" })).toBeVisible();

    if (phone) {
      await nav.getByRole("button", { name: "Open more menu" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Seller workspace" }).click();
    } else {
      await nav.getByRole("button", { name: "Seller workspace" }).click();
    }
    const panels = page.getByRole("navigation", { name: "Seller workspace panels" });
    const listings = panels.getByRole("button", { name: /My Listings/ });
    await listings.click();
    await expect(listings).toHaveCSS("background-color", lime);
    await page.getByRole("button", { name: "Create listing", exact: true }).click();
    await page.getByLabel("Listing title").fill("Desk lamp");
    await expect(page.getByLabel("Listing title")).toHaveValue("Desk lamp");
    await page.getByRole("button", { name: "Close My Listings panel" }).click();

    await nav.getByRole("button", { name: "Orders", exact: true }).click();
    const purchases = page.getByRole("tab", { name: "My Purchases" });
    await purchases.click();
    await expect(purchases).toHaveCSS("background-color", lime);
    await expect(page.getByText("No orders in this tab yet.")).toBeVisible();

    await nav.getByRole("link", { name: "Messages" }).click();
    const inbox = page.getByRole("complementary", { name: "Messages inbox" });
    const unread = inbox.getByRole("tab", { name: /Unread/ });
    await unread.click();
    await expect(unread).toHaveCSS("background-color", lime);
    const search = inbox.getByRole("searchbox");
    await search.fill("lamp");
    await inbox.getByRole("button", { name: "Clear search" }).click();
    await expect(search).toHaveValue("");
  } finally {
    const cleanup = db.batch();
    cleanup.delete(db.collection("member_profiles").doc(uid));
    cleanup.delete(db.collection("seller_private_profiles").doc(uid));
    await cleanup.commit();
    await getAuth().deleteUser(uid);
  }
});
