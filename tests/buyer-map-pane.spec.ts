import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { getAuth } from "firebase-admin/auth";
import sharp from "sharp";
import { signIn } from "./emulator-member";

test("nearby pane fits the map and opens a compact listing summary", async ({ context, page }, info) => {
  const phone = info.project.name === "phone";
  const { db, uid } = await signIn(context);
  const seller = db.collection("member_profiles").doc();
  const listing = db.collection("listings").doc();
  const extraListings = Array.from({ length: 16 }, () => db.collection("listings").doc());
  const point = { lat: phone ? 12 : 13, lng: 102 };
  const sizes = [[1200, 300], [960, 540], [600, 600], [600, 900]];
  const photos = sizes.map(() => randomUUID());
  const title = "Teak reading chair";
  await seller.set({
    public_first_name: "Ayu", public_last_initial: "T", home_anchor: point,
    public_location: { ...point, lng: point.lng + .002 },
  });
  try {
    await listing.set({
      seller_id: seller.id, title, description: "A solid teak chair for reading.",
      price_idr: 175000, condition: "Good", category: "Portable household goods",
      condition_disclosure: "Wear on the left arm.", specifications: "Seat height 45 cm.",
      photo_ids: photos, status: "active",
    });
    for (const [index, [width, height]] of sizes.entries()) {
      const body = await sharp({ create: { width, height, channels: 3, background: "#63845b" } }).png().toBuffer();
      await page.route("**/api/photos?id=" + photos[index], route => route.fulfill({ contentType: "image/png", body }));
    }
    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation({ latitude: point.lat, longitude: point.lng });
    await page.emulateMedia({ reducedMotion: phone ? "reduce" : "no-preference" });
    await page.goto("/dashboard?mode=buy");
    const map = page.locator(".buyer-discovery-map-stage");
    const list = page.getByRole("region", { name: "Nearby listings within 10 km" });
    if (phone) await page.getByRole("button", { name: /Nearby listings/ }).first().click();
    const row = list.getByRole("button", { name: new RegExp(title) });
    await expect(row).toBeVisible();
    const mapBox = (await map.boundingBox())!;
    const listBox = (await list.boundingBox())!;
    if (phone) {
      expect(listBox.height).toBeLessThan(mapBox.height - 100);
    } else {
      expect(Math.abs(listBox.height - (mapBox.height - 28))).toBeLessThanOrEqual(3);
      expect(await list.locator(".buyer-overlay-scroll").evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    }
    const entryMotion = page.evaluate(() => new Promise<boolean>((resolve) => {
      const observer = new MutationObserver(() => {
        const cover = document.querySelector(".buyer-map-summary-cover");
        if (cover) {
          observer.disconnect();
          resolve(cover.getAnimations().length > 0);
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    }));
    await row.click();
    expect(await entryMotion).toBe(!phone);
    const summary = page.getByRole("region", { name: "Listing details" });
    await expect(summary.getByRole("heading", { name: title })).toBeVisible();
    await expect(summary.getByRole("button", { name: /Ask the seller/ })).toBeVisible();
    await expect(summary.getByRole("button", { name: "Buy now" })).toBeVisible();
    await expect(summary).not.toContainText("Wear on the left arm.");
    await expect(summary).not.toContainText("Seat height 45 cm.");
    const panelHeights: number[] = [];
    for (const [index, [width, height]] of sizes.entries()) {
      if (index) await summary.getByRole("button", { name: "Next listing photo" }).click();
      const image = summary.getByRole("img", { name: new RegExp("Photo " + (index + 1)) });
      await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalHeight)).toBe(height);
      await expect(image).toHaveCSS("object-fit", "contain");
      const frame = (await image.boundingBox())!;
      const panel = (await summary.boundingBox())!;
      const details = (await summary.locator(".buyer-map-detail-sections").boundingBox())!;
      const actions = (await summary.locator(".buyer-map-detail-actions").boundingBox())!;
      const gallery = (await summary.locator(".buyer-map-detail-hero").boundingBox())!;
      expect(frame.y + frame.height).toBeLessThanOrEqual(gallery.y + gallery.height + 1);
      const availableHeight = mapBox.height - (phone ? 20 : 28);
      expect(panel.height).toBeLessThanOrEqual(availableHeight + 2);
      const reservedHeight = panel.height - frame.height;
      const expectedPhotoHeight = Math.min(frame.width * height / width, availableHeight - reservedHeight);
      expect(Math.abs(frame.height - expectedPhotoHeight)).toBeLessThanOrEqual(2);
      expect(frame.height).toBeGreaterThan(55);
      expect(frame.height).toBeLessThanOrEqual(frame.width * height / width + 2);
      expect(details.y - frame.y - frame.height).toBeGreaterThanOrEqual(0);
      expect(details.y - frame.y - frame.height).toBeLessThanOrEqual(16);
      expect(actions.y - details.y - details.height).toBeLessThan(18);
      expect(actions.y + actions.height).toBeLessThanOrEqual(panel.y + panel.height);
      expect(await summary.locator(".buyer-map-detail-body").evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
      panelHeights.push(panel.height);
    }
    expect(panelHeights[2]).toBeGreaterThan(panelHeights[0] + 8);
    expect(panelHeights[3]).toBeGreaterThanOrEqual(panelHeights[2] - 1);
    await summary.getByRole("button", { name: "Next listing photo" }).click();
    await expect.poll(async () => (await summary.boundingBox())!.height).toBeCloseTo(panelHeights[0], 0);
    await expect(summary.locator(".buyer-map-summary-cover")).toHaveCSS("opacity", "0");
    await summary.getByRole("button", { name: "View Full Listing" }).click();
    const full = page.getByRole("dialog", { name: "Full listing details" });
    await expect(full.locator(".buyer-woodbu-photo-frame img")).toHaveCSS("object-fit", "contain");
    await expect(full).toContainText("Wear on the left arm.");
    await expect(full).toContainText("Seat height 45 cm.");
    await full.getByRole("button", { name: "Close full listing" }).click();
    await summary.getByRole("button", { name: "Back to nearby listings" }).click();
    await expect(row).toBeVisible();

    const batch = db.batch();
    for (const [index, extra] of extraListings.entries()) {
      batch.set(extra, {
        seller_id: seller.id, title: "Desk " + index, description: "Wooden desk.",
        price_idr: 95000, condition: "Good", category: "Portable household goods", status: "active",
      });
    }
    await batch.commit();
    await list.getByRole("button", { name: "Refresh nearby listings" }).click();
    const rows = list.locator(".buyer-listing-card-btn");
    await expect(rows).toHaveCount(extraListings.length + 1);
    const scroll = list.locator(".buyer-overlay-scroll");
    expect(await scroll.evaluate(el => getComputedStyle(el, "::-webkit-scrollbar-thumb").backgroundColor)).toBe("rgb(80, 109, 86)");
    expect(await scroll.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
    await rows.last().scrollIntoViewIfNeeded();
    expect(await scroll.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    await rows.last().click();
    await expect(summary).toBeVisible();
  } finally {
    const cleanup = db.batch();
    for (const ref of [listing, seller, ...extraListings, db.collection("member_profiles").doc(uid), db.collection("seller_private_profiles").doc(uid)]) {
      cleanup.delete(ref);
    }
    await cleanup.commit();
    await getAuth().deleteUser(uid);
  }
});
