import { contactBlockRef } from "./contact-block.server";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { v2 as cloudinary } from "cloudinary";
import sharp from "sharp";
import { getSessionUser } from "./session.server";
import {
  getAdminFirestore,
  marketplaceOrdersCollection,
  memberProfileRef,
} from "./firebase.server";
import { useFirebaseEmulators } from "./firebase-config";
import {
  isPhotoId,
  MAX_PHOTOS,
  MAX_PHOTO_BYTES,
  PHOTO_COUNT_ERROR,
  PHOTO_SIZE_ERROR,
  PHOTO_TYPE_ERROR,
  PHOTO_TYPES,
} from "@/photo-domain";

const directory = process.env.JUALOKAL_PHOTO_DIRECTORY || join(homedir(), ".jualokal", "photos");
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
type Storage = "local" | "cloudinary";

class PhotoError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function sanitize(request: Request) {
  const type = request.headers.get("content-type") ?? "";
  if (!PHOTO_TYPES.includes(type)) throw new PhotoError(415, PHOTO_TYPE_ERROR);
  const reader = request.body?.getReader();
  if (!reader) throw new PhotoError(400, "This photo is empty.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    // Drain the request so the development proxy can deliver the size error.
    if (size <= MAX_PHOTO_BYTES) chunks.push(value);
  }
  if (size > MAX_PHOTO_BYTES) throw new PhotoError(413, PHOTO_SIZE_ERROR);
  try {
    const image = sharp(Buffer.concat(chunks), { limitInputPixels: 64_000_000 });
    const metadata = await image.metadata();
    if (type !== `image/${metadata.format}`) throw new Error();
    return await image
      .autoOrient()
      .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
  } catch {
    throw new PhotoError(415, "This image could not be read. " + PHOTO_TYPE_ERROR);
  }
}

async function savePhoto(storage: Storage, id: string, bytes: Buffer) {
  if (storage === "local") {
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, id + ".webp"), bytes, { flag: "wx" });
    return;
  }
  await new Promise<void>((resolve, reject) => {
    cloudinary.uploader
      .upload_stream(
        { public_id: "jualokal/" + id, asset_folder: "jualokal", type: "authenticated", overwrite: false },
        (error, result) => (error || !result ? reject(new Error("Photo upload failed.")) : resolve()),
      )
      .end(bytes);
  });
}

async function removePhoto(storage: Storage, id: string) {
  if (storage === "local") await rm(join(directory, id + ".webp"), { force: true });
  else await cloudinary.uploader.destroy("jualokal/" + id, { type: "authenticated", invalidate: true });
}

function getPublicOrigin(): string | null {
  const value = process.env.JUALOKAL_PUBLIC_ORIGIN?.trim();
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : null;
  } catch {
    return null;
  }
}

export async function handlePhotoRequest(request: Request): Promise<Response> {
  const user = await getSessionUser();
  if (!user) return new Response("Sign in to manage photos.", { status: 401, headers });
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  const publicOrigin = getPublicOrigin();
  if (request.method !== "GET" && origin && origin !== url.origin && origin !== publicOrigin) {
    return new Response("Invalid origin.", { status: 403, headers });
  }
  const db = getAdminFirestore();
  const photos = db.collection("photos");
  const purpose = url.searchParams.get("purpose") ?? "listing";
  if (purpose !== "listing" && purpose !== "complaint")
    return new Response("Invalid photo purpose.", { status: 400, headers });
  const draftListingId = url.searchParams.get("listing");
  if (draftListingId !== null && (purpose !== "listing" || !/^[a-zA-Z0-9_-]{1,128}$/.test(draftListingId))) {
    return new Response("Invalid listing.", { status: 400, headers });
  }
  const belongsToDraft = (doc: FirebaseFirestore.QueryDocumentSnapshot) =>
    (doc.get("draftListingId") ?? null) === draftListingId;
  const drafts = photos
    .where("owner", "==", user.id)
    .where("purpose", "==", purpose)
    .where("state", "==", "draft");
  try {
    if (request.method === "POST") {
      if (draftListingId) {
        const listing = (await db.collection("listings").doc(draftListingId).get()).data();
        if (listing?.seller_id !== user.id || !["active", "paused"].includes(listing.status) ||
            listing.hold_until_ms > Date.now()) throw new PhotoError(409, "This listing cannot be edited.");
      }
      const bytes = await sanitize(request);
      const storage: Storage = process.env.CLOUDINARY_URL ? "cloudinary" : "local";
      if (storage === "local" && !useFirebaseEmulators)
        throw new PhotoError(503, "Photo storage is not configured.");
      const id = randomUUID();
      await savePhoto(storage, id, bytes);
      try {
        await db.runTransaction(async (tx) => {
          if ((await tx.get(drafts)).docs.filter(belongsToDraft).length >= MAX_PHOTOS)
            throw new PhotoError(409, PHOTO_COUNT_ERROR);
          tx.create(photos.doc(id), {
            owner: user.id,
            purpose,
            draftListingId,
            state: "draft",
            storage,
            created: Date.now(),
          });
        });
      } catch (error) {
        await removePhoto(storage, id);
        throw error;
      }
      return Response.json({ id }, { status: 201, headers });
    }
    const id = url.searchParams.get("id");
    if (request.method === "GET" && id === null) {
      const result = await drafts.get();
      return Response.json(
        result.docs.filter(belongsToDraft)
          .sort(
            (a, b) =>
              (b.get("coverSelectedAt") ?? 0) - (a.get("coverSelectedAt") ?? 0) ||
              a.get("created") - b.get("created"),
          )
          .map((doc) => doc.id),
        { headers },
      );
    }
    if (!isPhotoId(id)) throw new PhotoError(404, "Photo not found.");
    const ref = photos.doc(id);
    if (request.method === "PATCH") {
      await db.runTransaction(async (tx) => {
        const photo = (await tx.get(ref)).data();
        if (!photo || photo.owner !== user.id || photo.state !== "draft" || photo.removing)
          throw new PhotoError(404, "Photo not found.");
        tx.update(ref, { coverSelectedAt: Date.now() });
      });
      return new Response(null, { status: 204, headers });
    }
    if (request.method === "DELETE") {
      const storage = await db.runTransaction(async (tx) => {
        const photo = (await tx.get(ref)).data();
        if (!photo || photo.owner !== user.id) throw new PhotoError(404, "Photo not found.");
        if (photo.state !== "draft") throw new PhotoError(409, "This photo is already in use.");
        tx.update(ref, { removing: true });
        return photo.storage as Storage;
      });
      await removePhoto(storage, id);
      await ref.delete();
      return new Response(null, { status: 204, headers });
    }
    const photo = (await ref.get()).data();
    if (!photo) throw new PhotoError(404, "Photo not found.");
    const blockedListing = photo.state === "listing" && photo.owner !== user.id &&
      (await contactBlockRef(user.id, photo.owner).get()).get("active") === true;
    if (photo.state === "complaint") {
      if (photo.owner !== user.id) {
        const orderSnap =
          typeof photo.orderId === "string" && photo.orderId
            ? await marketplaceOrdersCollection().doc(photo.orderId).get()
            : null;
        const viewerSnap = await memberProfileRef(user.id).get();
        const isAdmin =
          viewerSnap.get("is_admin") === true && viewerSnap.get("is_restricted") !== true;
        const isParticipant =
          Boolean(orderSnap?.exists) &&
          (orderSnap?.get("buyer_id") === user.id || orderSnap?.get("seller_id") === user.id);
        if (!isParticipant && !isAdmin) throw new PhotoError(404, "Photo not found.");
      }
    } else if (photo.state === "detached" || blockedListing) {
      // Order participants retain their original receipt photo.
      const orders = await marketplaceOrdersCollection().where("listing_id", "==", photo.listingId).get();
      const inOwnOrder = orders.docs.some(order =>
        (order.get("seller_id") === user.id || order.get("buyer_id") === user.id) &&
        order.get("listing_snapshot.photo_ids")?.includes(id));
      if (!inOwnOrder) throw new PhotoError(404, "Photo not found.");
    } else if (photo.state !== "listing" && (photo.state !== "draft" || photo.owner !== user.id)) {
      throw new PhotoError(404, "Photo not found.");
    }
    if (photo.storage === "cloudinary") {
      const location = cloudinary.utils.private_download_url("jualokal/" + id, "webp", {
        type: "authenticated",
        expires_at: Math.floor(Date.now() / 1000) + 60,
      });
      return new Response(null, { status: 302, headers: { ...headers, Location: location } });
    }
    const bytes = await readFile(join(directory, id + ".webp"));
    return new Response(new Uint8Array(bytes), {
      headers: { ...headers, "Content-Type": "image/webp" },
    });
  } catch (error) {
    if (error instanceof PhotoError)
      return new Response(error.message, { status: error.status, headers });
    return new Response("Photo storage is unavailable. Please try again.", { status: 503, headers });
  }
}
