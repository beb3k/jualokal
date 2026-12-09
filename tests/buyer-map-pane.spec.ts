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
  const sizes = [[1200, 300], [960, 540], [600, 600], [600, 900], [80, 50]];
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
    const gallery = summary.locator(".buyer-map-detail-hero");
    const controls = summary.getByRole("group", { name: "Listing summary photos" });
    const next = controls.getByRole("button", { name: "Next listing photo" });
    const previous = controls.getByRole("button", { name: "Previous listing photo" });
    const geometry = () => Promise.all([
      summary, gallery, previous, next, summary.locator(".buyer-map-detail-sections"),
      summary.getByRole("button", { name: "View Full Listing" }), summary.getByRole("button", { name: "Buy now" }),
    ].map(element => element.boundingBox()));
    async function checkPhoto(index: number) {
      const image = gallery.getByRole("img", { name: "Photo " + (index + 1) + " · " + title });
      await expect.poll(() => image.evaluate(el => {
        const { naturalWidth, naturalHeight } = el as HTMLImageElement;
        return [naturalWidth, naturalHeight];
      })).toEqual(sizes[index]);
      await expect(image).toHaveCSS("object-fit", "scale-down");
      await expect(image).toHaveCSS("object-position", "50% 50%");
      const imageBox = (await image.boundingBox())!;
      const frame = (await gallery.boundingBox())!;
      for (const axis of ["x", "y", "width", "height"] as const) {
        expect(Math.abs(imageBox[axis] - frame[axis])).toBeLessThanOrEqual(2);
      }
    }
    await checkPhoto(0);
    const opening = await geometry();
    const openingGallery = opening[1]!;
    expect(Math.abs(openingGallery.height - openingGallery.width / 4)).toBeLessThanOrEqual(2);
    expect(opening[4]!.y - openingGallery.y - openingGallery.height).toBeLessThanOrEqual(16);
    expect(opening[6]!.y + opening[6]!.height).toBeLessThanOrEqual(opening[0]!.y + opening[0]!.height);
    for (const direction of [1, -1]) {
      for (let step = 1; step <= sizes.length; step++) {
        await (direction === 1 ? next : previous).click();
        await checkPhoto((sizes.length + direction * step) % sizes.length);
        expect(await geometry()).toEqual(opening);
      }
    }
    await next.click();
    const viewport = page.viewportSize()!;
    await page.setViewportSize({ width: viewport.width + (phone ? 50 : -180), height: viewport.height });
    await expect.poll(async () => Math.abs((await gallery.boundingBox())!.width - openingGallery.width)).toBeGreaterThan(4);
    await checkPhoto(1);
    const resized = await geometry();
    expect(Math.abs(resized[1]!.height - resized[1]!.width / 4)).toBeLessThanOrEqual(2);
    await previous.click();
    await checkPhoto(0);
    expect(await geometry()).toEqual(resized);
    await page.setViewportSize(viewport);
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
        ...(index === 0 ? { photo_ids: [photos[3], photos[0]] } : {}),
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
    await list.getByRole("button", { name: /Desk 0/ }).click();
    await expect(gallery.getByRole("img", { name: "Photo 1 · Desk 0" })).toBeVisible();
    await expect.poll(async () => (await gallery.boundingBox())!.height).toBeGreaterThan(openingGallery.height + 8);
    const portrait = await geometry();
    expect(portrait[0]!.height).toBeLessThanOrEqual(mapBox.height - (phone ? 20 : 28) + 2);
    expect(portrait[6]!.y + portrait[6]!.height).toBeLessThanOrEqual(portrait[0]!.y + portrait[0]!.height);
    await next.click();
    await expect(gallery.getByRole("img", { name: "Photo 2 · Desk 0" })).toBeVisible();
    expect(await geometry()).toEqual(portrait);
  } finally {
    const cleanup = db.batch();
    for (const ref of [listing, seller, ...extraListings, db.collection("member_profiles").doc(uid), db.collection("seller_private_profiles").doc(uid)]) {
      cleanup.delete(ref);
    }
    await cleanup.commit();
    await getAuth().deleteUser(uid);
  }
});
