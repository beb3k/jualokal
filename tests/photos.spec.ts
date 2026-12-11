import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import sharp from "sharp";
import { signIn } from "./emulator-member";

function sample() {
  return sharp({ create: { width: 1800, height: 48, channels: 3, background: "navy" } });
}

test("signed-out members cannot upload photographs", async ({ request }) => {
  const response = await request.post("/api/photos", {
    headers: { "Content-Type": "image/jpeg" },
    data: await sample().jpeg().toBuffer(),
  });
  expect(response.status()).toBe(401);
});

test("server rejects invalid photos and only the owner can read or remove a draft", async ({
  browser,
  context,
}) => {
  await signIn(context);
  const request = context.request;
  const post = (type: string, data: Buffer) =>
    request.post("/api/photos", { headers: { "Content-Type": type }, data });
  expect((await post("image/gif", await sample().gif().toBuffer())).status()).toBe(415);
  expect((await post("image/png", await sample().gif().toBuffer())).status()).toBe(415);
  expect((await post("image/jpeg", Buffer.alloc(5 * 1024 * 1024 + 1))).status()).toBe(413);
  const png = await sample().png().toBuffer();
  const response = await post("image/png", png);
  expect(response.status()).toBe(201);
  const { id } = await response.json();
  const path = `/api/photos?id=${id}`;
  const other = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  try {
    await signIn(other);
    expect((await other.request.get(path)).status()).toBe(404);
    expect((await other.request.delete(path)).status()).toBe(404);
    expect((await request.get(path)).status()).toBe(200);
    const proof = await request.post("/api/photos?purpose=complaint", {
      headers: { "Content-Type": "image/png" },
      data: png,
    });
    expect(proof.status()).toBe(201);
    const proofId = (await proof.json()).id;
    expect(await (await request.get("/api/photos")).json()).toEqual([id]);
    expect(await (await request.get("/api/photos?purpose=complaint")).json()).toEqual([proofId]);
    expect((await request.delete(`/api/photos?id=${proofId}`)).status()).toBe(204);
    for (let i = 1; i < 5; i++) expect((await post("image/png", png)).status()).toBe(201);
    expect((await post("image/png", png)).status()).toBe(409);
  } finally {
    for (const draft of await (await request.get("/api/photos")).json()) {
      expect((await request.delete(`/api/photos?id=${draft}`)).status()).toBe(204);
    }
    await other.close();
  }
  expect((await request.get(path)).status()).toBe(404);
});

test("seller previews clean photos, selects a cover, removes a photo and publishes", async ({
  context,
  page,
}, testInfo) => {
  await signIn(context);
  await page.goto("/dashboard?mode=sell");
  await expect(async () => {
    if (!(await page.getByRole("region", { name: "My Listings" }).isVisible())) {
      await page.getByRole("button", { name: /My Listings/ }).click();
    }
    const open = page.getByRole("button", { name: "Create listing" });
    if (await open.isVisible()) await open.click();
    await expect(page.getByLabel("Add photos")).toBeVisible({ timeout: 1000 });
  }).toPass();
  const input = page.getByLabel("Add photos");
  const save = page.getByRole("button", { name: "Publish listing" });
  await expect(save).toBeDisabled();
  const jpeg = await sample()
    .jpeg()
    .withExif({
      IFD0: { Model: "Photo test camera" },
      IFD3: {
        GPSLatitudeRef: "N",
        GPSLatitude: "6/1 30/1 0/1",
        GPSLongitudeRef: "E",
        GPSLongitude: "107/1 0/1 0/1",
      },
    })
    .toBuffer();
  expect((await sharp(jpeg).metadata()).exif?.includes(Buffer.from("Photo test camera"))).toBe(true);
  await input.setInputFiles({
    name: "large.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.alloc(5 * 1024 * 1024 + 1),
  });
  await expect(page.getByRole("group", { name: "Photos" }).getByRole("alert")).toHaveText(
    "Each photo must be 5 MB or smaller.",
  );
  await input.setInputFiles([
    { name: "camera.jpg", mimeType: "image/jpeg", buffer: jpeg },
    { name: "second.png", mimeType: "image/png", buffer: await sample().png().toBuffer() },
    { name: "third.webp", mimeType: "image/webp", buffer: await sample().webp().toBuffer() },
  ]);
  const preview = (n: number) => page.getByRole("img", { name: `Photo ${n}`, exact: true });
  await expect(preview(3)).toHaveJSProperty("naturalWidth", 1600);
  const original = (await preview(1).getAttribute("src"))!;
  const second = (await preview(2).getAttribute("src"))!;
  const third = (await preview(3).getAttribute("src"))!;
  const saved = await page.request.get(original);
  expect(saved.status()).toBe(200);
  const metadata = await sharp(await saved.body()).metadata();
  expect(metadata.format).toBe("webp");
  expect(metadata.width).toBe(1600);
  expect(metadata.exif).toBeUndefined();
  expect(metadata.xmp).toBeUndefined();
  const makeCover = page.getByRole("button", { name: "Make photo 2 the cover" });
  const adjustCrop = page.getByRole("button", { name: "Adjust thumbnail for photo 1" });
  const removePhoto = page.getByRole("button", { name: "Remove photo 1" });
  await expect(makeCover).toHaveText("");
  await expect(adjustCrop).toHaveText("");
  await expect(removePhoto).toHaveText("");
  await adjustCrop.click();
  const crop = page.getByRole("group", { name: "Thumbnail crop for photo 1" });
  await expect(crop).toBeVisible();
  await page.getByRole("button", { name: "Close thumbnail crop for photo 1" }).click();
  await expect(crop).toHaveCount(0);

  await makeCover.click();
  await expect(preview(1)).toHaveAttribute("src", second);
  await removePhoto.click();
  await expect(preview(1)).toHaveAttribute("src", original);
  expect((await page.request.get(second)).status()).toBe(404);
  await makeCover.click();
  await expect(preview(1)).toHaveAttribute("src", third);
  await page.getByRole("button", { name: "Close form" }).click();
  await page.getByRole("button", { name: "Create listing" }).click();
  await expect(input).toBeEnabled();
  await expect(preview(1)).toHaveAttribute("src", third);
  const title = `Photo test book ${randomUUID()}`;
  await page.getByLabel("Listing title").fill(title);
  await page.getByLabel("Price (Rp)").fill("12000");
  await page.getByLabel("Description").fill("Clean test copy");
  await page.getByLabel("Condition disclosure").fill("No known defects.");
  await save.click();
  await expect(page.getByRole("img", { name: `Photo of ${title}` })).toHaveAttribute("src", third);
  await page.reload();
  await expect(async () => {
    if (!(await page.getByRole("region", { name: "My Listings" }).isVisible())) {
      await page.getByRole("button", { name: /My Listings/ }).click();
    }
    await expect(page.getByRole("img", { name: `Photo of ${title}` })).toBeVisible({ timeout: 1000 });
  }).toPass();
  await expect(page.getByRole("img", { name: `Photo of ${title}` })).toHaveAttribute("src", third);
  await expect(page.getByRole("img", { name: `Photo of ${title}` })).toHaveJSProperty("naturalWidth", 1600);
  expect((await page.request.delete(third)).status()).toBe(409);
  expect(await (await page.request.get("/api/photos")).json()).toEqual([]);
  // A seller's own listings are excluded from buyer discovery.
  await signIn(context, { seller_activated: false });
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: -6.9, longitude: 107.61 });
  await page.goto("/dashboard?mode=buy");
  if (testInfo.project.name === "phone") {
    await page.getByRole("button", { name: /^Nearby listings \d+$/ }).click();
  }
  const nearby = page.getByRole("region", { name: "Nearby listings within 10 km" });
  await nearby.getByRole("button").filter({ hasText: title }).click();
  const details = page.getByRole("region", { name: "Listing details" });
  await expect(details.getByRole("img", { name: `Photo 1 · ${title}` })).toHaveAttribute("src", third);
  await details.getByRole("button", { name: "Next listing photo" }).click();
  await expect(details.getByRole("img", { name: `Photo 2 · ${title}` })).toHaveAttribute("src", original);
});
