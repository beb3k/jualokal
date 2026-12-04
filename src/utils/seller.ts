import { parsePhotoIds } from "@/photo-domain";
import { createServerFn } from "@tanstack/react-start";
import { deleteCookie, getCookie } from "@tanstack/react-start/server";
import { FieldValue, Timestamp } from "firebase-admin/firestore";

import {
  getAdminAuth,
  getAdminFirestore,
  memberProfileRef,
  sellerListingsCollection,
  type MemberProfile,
  type SellerListingDocument,
} from "./firebase.server";
import type { MapPoint } from "@/map-points";
import {
  computePublicLocationOffset,
  formatQuotaFullMessage,
  getSellerListingQuota,
  LISTING_SLOT_STATUSES,
  listingPhotos,
  isValidMapPoint,
  normalizeSellerTier,
  SELLER_LISTING_CATEGORIES,
  SELLER_LISTING_CONDITIONS,
  type SellerListingCategory,
  type SellerListingCondition,
  type SellerListingItem,
  type SellerProfileState,
} from "@/seller-domain";

const SESSION_COOKIE = "__session";

async function getSessionUser() {
  const sessionCookie = getCookie(SESSION_COOKIE);
  if (!sessionCookie) return null;

  try {
    const decoded = await getAdminAuth().verifySessionCookie(sessionCookie, true);
    return { id: decoded.uid, email: decoded.email ?? "" };
  } catch {
    deleteCookie(SESSION_COOKIE, { path: "/" });
    return null;
  }
}

function toSellerProfileState(profile: MemberProfile): SellerProfileState {
  return {
    sellerActivated: Boolean(profile.seller_activated),
    sellerTier: normalizeSellerTier(profile.member_tier),
    satisfiedTransactionsCount:
      typeof profile.satisfied_transactions_count === "number" &&
      Number.isFinite(profile.satisfied_transactions_count)
        ? profile.satisfied_transactions_count
        : 0,
    homeAnchor: isValidMapPoint(profile.home_anchor) ? profile.home_anchor : null,
    publicLocation: isValidMapPoint(profile.public_location) ? profile.public_location : null,
    homeAnchorAddress:
      typeof profile.home_anchor_address === "string" ? profile.home_anchor_address : null,
    homeAnchorLandmark:
      typeof profile.home_anchor_landmark === "string" ? profile.home_anchor_landmark : null,
  };
}

type SaveHomeAnchorInput = {
  homeAnchor: MapPoint;
  address: string;
  landmark: string | null;
};

type CreateSellerListingInput = {
  title: string;
  category: SellerListingCategory;
  condition: SellerListingCondition;
  description: string;
  priceIdr: number;
  photoIds: string[];
  disclosure: string;
  specifications: string;
};

function parseSaveHomeAnchorInput(input: unknown): SaveHomeAnchorInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Invalid Home Anchor.");
  }
  const data = input as Record<string, unknown>;
  if (!isValidMapPoint(data.homeAnchor)) {
    throw new Error("Invalid map coordinates.");
  }
  const address = typeof data.address === "string" ? data.address.trim() : "";
  if (address.length === 0 || address.length > 400) {
    throw new Error("Enter an address of up to 400 characters.");
  }
  const landmarkRaw = typeof data.landmark === "string" ? data.landmark.trim() : "";
  if (landmarkRaw.length > 200) {
    throw new Error("Use up to 200 characters for the landmark.");
  }

  return {
    homeAnchor: {
      lat: Number(data.homeAnchor.lat.toFixed(6)),
      lng: Number(data.homeAnchor.lng.toFixed(6)),
    },
    address,
    landmark: landmarkRaw.length > 0 ? landmarkRaw : null,
  };
}

function parseCreateSellerListingInput(input: unknown, allowLegacy = false): CreateSellerListingInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Invalid listing.");
  }
  const data = input as Record<string, unknown>;
  const title = typeof data.title === "string" ? data.title.trim() : "";
  if (title.length < 3 || title.length > 100) {
    throw new Error("Enter a title of 3 to 100 characters.");
  }

  const category = data.category;
  if (
    typeof category !== "string" ||
    !(SELLER_LISTING_CATEGORIES as readonly string[]).includes(category)
  ) {
    throw new Error("Choose an approved category.");
  }

  const condition = data.condition;
  if (
    typeof condition !== "string" ||
    !(SELLER_LISTING_CONDITIONS as readonly string[]).includes(condition)
  ) {
    throw new Error("Choose a condition grade.");
  }

  const description = typeof data.description === "string" ? data.description.trim() : "";
  if (description.length < 5 || description.length > 1000) {
    throw new Error("Enter a description of 5 to 1,000 characters.");
  }

  const disclosure = typeof data.disclosure === "string" ? data.disclosure.trim() : "";
  if (!disclosure || disclosure.length > 1000) throw new Error("Describe known defects, or state that there are none (up to 1,000 characters).");
  const specifications = data.specifications ?? "";
  if (typeof specifications !== "string" || specifications.length > 1000) throw new Error("Specifications must be text of up to 1,000 characters.");
  const priceIdr = data.priceIdr;
  if (typeof priceIdr !== "number" || !Number.isSafeInteger(priceIdr) || priceIdr < 1000 || priceIdr > 500_000_000) {
    throw new Error("Enter a whole Rupiah price from Rp 1,000 to Rp 500,000,000.");
  }

  return {
    title,
    category: category as SellerListingCategory,
    condition: condition as SellerListingCondition,
    description,
    priceIdr,
    photoIds: parsePhotoIds(data.photoIds, allowLegacy),
    disclosure,
    specifications: specifications.trim(),
  };
}

export const completeSellerActivation = createServerFn({ method: "POST" }).handler(
  async (): Promise<
    { ok: true; seller: SellerProfileState } | { ok: false; message: string }
  > => {
    const user = await getSessionUser();
    if (user === null) {
      return { ok: false, message: "Your session expired. Sign in again." };
    }

    const ref = memberProfileRef(user.id);
    try {
      await getAdminFirestore().runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        const profile = snapshot.data() as MemberProfile | undefined;
        if (!profile || profile.identity_verification_status !== "simulated_verified") {
          throw new Error("Complete identity verification before Seller Activation.");
        }
        if (profile.is_restricted) {
          throw new Error("This account is restricted.");
        }

        transaction.update(ref, {
          seller_activated: true,
          seller_tier: normalizeSellerTier(profile.seller_tier),
          satisfied_transactions_count:
            typeof profile.satisfied_transactions_count === "number"
              ? profile.satisfied_transactions_count
              : 0,
          updated_at: FieldValue.serverTimestamp(),
        });
      });

      const updatedSnapshot = await ref.get();
      const updated = updatedSnapshot.data() as MemberProfile | undefined;
      if (!updated) {
        return { ok: false, message: "Seller profile unavailable." };
      }
      return { ok: true, seller: toSellerProfileState(updated) };
    } catch (error) {
      return {
        ok: false,
        message:
          error instanceof Error
            ? error.message
            : "Could not activate selling. Try again.",
      };
    }
  },
);

export const saveSellerHomeAnchor = createServerFn({ method: "POST" })
  .validator(parseSaveHomeAnchorInput)
  .handler(
    async ({
      data,
    }): Promise<
      { ok: true; seller: SellerProfileState } | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (user === null) {
        return { ok: false, message: "Your session expired. Sign in again." };
      }

      const ref = memberProfileRef(user.id);
      const listingsCol = sellerListingsCollection();

      try {
        await getAdminFirestore().runTransaction(async (transaction) => {
          const snapshot = await transaction.get(ref);
          const profile = snapshot.data() as MemberProfile | undefined;
          if (!profile || profile.identity_verification_status !== "simulated_verified") {
            throw new Error("Complete identity verification first.");
          }
          if (!profile.seller_activated) {
            throw new Error("Complete Seller Activation first.");
          }
          if (profile.is_restricted) {
            throw new Error("This account is restricted.");
          }

          const existingAnchor = isValidMapPoint(profile.home_anchor)
            ? profile.home_anchor
            : null;
          const anchorUnchanged =
            existingAnchor !== null &&
            existingAnchor.lat === data.homeAnchor.lat &&
            existingAnchor.lng === data.homeAnchor.lng;

          // Keep the previously generated public_location locked unless the Seller
          // actually moves their Home Anchor (prevents triangulation across saves).
          const nextPublicLocation =
            anchorUnchanged && isValidMapPoint(profile.public_location)
              ? profile.public_location
              : computePublicLocationOffset(data.homeAnchor);

          const activeListingsQuery = listingsCol
            .where("seller_id", "==", user.id)
            .where("status", "==", "active");
          const activeListingsSnap = !anchorUnchanged
            ? await transaction.get(activeListingsQuery)
            : null;

          transaction.update(ref, {
            home_anchor: data.homeAnchor,
            public_location: nextPublicLocation,
            home_anchor_address: data.address,
            home_anchor_landmark: data.landmark,
            updated_at: FieldValue.serverTimestamp(),
          });

          if (activeListingsSnap) {
            for (const doc of activeListingsSnap.docs) {
              transaction.update(doc.ref, {
                public_location: nextPublicLocation,
                updated_at: FieldValue.serverTimestamp(),
              });
            }
          }
        });

        const updatedSnapshot = await ref.get();
        const updated = updatedSnapshot.data() as MemberProfile | undefined;
        if (!updated) {
          return { ok: false, message: "Seller profile unavailable." };
        }
        return { ok: true, seller: toSellerProfileState(updated) };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Could not save the Home Anchor. Try again.",
        };
      }
    },
  );

export const getSellerListings = createServerFn({ method: "GET" }).handler(
  async (): Promise<SellerListingItem[]> => {
    const user = await getSessionUser();
    if (user === null) return [];

    const snapshot = await sellerListingsCollection().where("seller_id", "==", user.id).get();
    const listings: SellerListingItem[] = [];
    for (const doc of snapshot.docs) {
      const raw = doc.data() as SellerListingDocument;
      if (raw.status !== "removed" && typeof raw.title === "string" && isValidMapPoint(raw.public_location)) {
        listings.push(toListingItem(doc.id, raw));
      }
    }
    listings.sort((a, b) => b.createdAtMs - a.createdAtMs);
    return listings;
  },
);

type ListingResult = { ok: true; listing: SellerListingItem } | { ok: false; message: string };

function toListingItem(id: string, raw: SellerListingDocument): SellerListingItem {
  const photos = listingPhotos(raw);
  return {
    id, sellerId: raw.seller_id, title: raw.title, category: raw.category, condition: raw.condition,
    priceIdr: raw.price_idr, description: raw.description, disclosure: raw.condition_disclosure ?? "",
    specifications: raw.specifications ?? "", publicLocation: raw.public_location, status: raw.status,
    photoDataUrl: photos[0] ?? null, photoIds: raw.photo_ids ?? (photos.length ? ["legacy"] : []),
    legacyPhoto: raw.photo_data_url ?? null, revision: raw.revision ?? 0,
    holdUntil: raw.hold_until_ms ?? 0, createdAtMs: raw.created_at.toMillis(),
  };
}

function parseListingTarget(input: unknown) {
  const data = input as { listingId?: unknown; revision?: unknown } | null;
  if (!data || typeof data.listingId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(data.listingId) ||
      typeof data.revision !== "number" || !Number.isSafeInteger(data.revision) || data.revision < 0) {
    throw new Error("Invalid listing reference.");
  }
  return { listingId: data.listingId, revision: data.revision };
}

type ListingChange =
  | { action: "create"; fields: CreateSellerListingInput }
  | ({ action: "edit"; fields: CreateSellerListingInput } & ReturnType<typeof parseListingTarget>)
  | ({ action: "pause" | "reactivate" | "delete" } & ReturnType<typeof parseListingTarget>);

async function changeListing(change: ListingChange): Promise<ListingResult> {
  const user = await getSessionUser();
  if (!user) return { ok: false, message: "Sign in to manage your listings." };
  const db = getAdminFirestore();
  const profileRef = memberProfileRef(user.id);
  const listings = sellerListingsCollection();
  const ref = change.action === "create" ? listings.doc() : listings.doc(change.listingId);
  try {
    const listing = await db.runTransaction(async tx => {
      const profile = (await tx.get(profileRef)).data() as MemberProfile | undefined;
      if (!profile?.seller_activated || profile.identity_verification_status !== "simulated_verified") {
        throw new Error("Complete Seller Activation before publishing a listing.");
      }
      if (profile.is_restricted) throw new Error("This account is restricted.");
      if ((profile.trade_suspended_until_ms ?? 0) > Date.now() && ["create", "reactivate"].includes(change.action)) throw new Error("Selling is temporarily suspended.");
      const previous = change.action === "create" ? undefined : (await tx.get(ref)).data() as SellerListingDocument | undefined;
      if (change.action !== "create") {
        if (!previous || previous.seller_id !== user.id || previous.status === "removed") throw new Error("Listing unavailable.");
        if (!["active", "paused"].includes(previous.status) || (previous.hold_until_ms ?? 0) > Date.now()) {
          throw new Error("Checkout has locked this listing.");
        }
        if ((previous.revision ?? 0) !== change.revision) throw new Error("This listing changed. Reload and try again.");
      }
      const status = change.action === "delete" ? "removed" : change.action === "pause" ? "paused" :
        change.action === "reactivate" ? "active" : previous?.status ?? "active";
      if ((change.action === "pause" || change.action === "reactivate") && previous?.status === status) {
        throw new Error("This listing already has that status.");
      }
      const location = profile.public_location ?? previous?.public_location;
      if (!isValidMapPoint(location)) throw new Error("Save your Home Anchor before publishing.");
      const takesSlot = change.action === "create" || change.action === "reactivate";
      if (takesSlot) {
        const tier = normalizeSellerTier(profile.member_tier);
        const active = await tx.get(listings.where("seller_id", "==", user.id).where("status", "in", LISTING_SLOT_STATUSES).select());
        if (active.size >= getSellerListingQuota(tier)) throw new Error(formatQuotaFullMessage(tier));
      }
      const now = Timestamp.now();
      const updates = { status, revision: (previous?.revision ?? 0) + 1, updated_at: now, public_location: location };
      let record: SellerListingDocument;
      if ("fields" in change) {
        const fields = change.fields;
        const photoRefs = fields.photoIds.filter(id => id !== "legacy").map(id => db.collection("photos").doc(id));
        const photos = photoRefs.length ? await tx.getAll(...photoRefs) : [];
        if (fields.photoIds.includes("legacy") && !previous?.photo_data_url) throw new Error("Invalid original photo.");
        for (const photo of photos) {
          const savedHere = previous && photo.get("state") === "listing" && photo.get("listingId") === ref.id &&
            previous.photo_ids?.includes(photo.id);
          if (photo.get("owner") !== user.id || photo.get("purpose") !== "listing" || photo.get("removing") ||
              (!savedHere && (photo.get("state") !== "draft" || (photo.get("draftListingId") ?? null) !== (previous ? ref.id : null)))) {
            throw new Error("Choose photos from this listing or its draft.");
          }
        }
        for (const photo of photos) tx.update(photo.ref, { state: "listing", listingId: ref.id, draftListingId: FieldValue.delete() });
        record = { ...previous, ...updates, seller_id: user.id, created_at: previous?.created_at ?? now,
          title: fields.title, category: fields.category, condition: fields.condition, price_idr: fields.priceIdr,
          description: fields.description, condition_disclosure: fields.disclosure, specifications: fields.specifications,
          photo_ids: fields.photoIds, photo_data_url: fields.photoIds.includes("legacy") ? previous!.photo_data_url : null,
        };
      } else {
        record = { ...previous!, ...updates };
      }
      for (const id of previous?.photo_ids ?? []) {
        if (id !== "legacy" && (status === "removed" || !record.photo_ids?.includes(id))) {
          tx.update(db.collection("photos").doc(id), { state: "detached" });
        }
      }
      if (takesSlot) tx.update(profileRef, { listing_capacity_updated_at: now });
      tx.set(ref, record);
      return toListingItem(ref.id, record);
    });
    return { ok: true, listing };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Could not save the listing." };
  }
}

export const createSellerListing = createServerFn({ method: "POST" })
  .validator((input: unknown) => parseCreateSellerListingInput(input))
  .handler(({ data }) => changeListing({ action: "create", fields: data }));

export const editSellerListing = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ ...parseListingTarget(input), fields: parseCreateSellerListingInput(input, true) }))
  .handler(({ data }) => changeListing({ action: "edit", ...data }));

export const changeSellerListingStatus = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const target = parseListingTarget(input);
    const action = (input as { action?: unknown }).action;
    if (action !== "pause" && action !== "reactivate" && action !== "delete") throw new Error("Invalid listing action.");
    return { ...target, action } as typeof target & { action: "pause" | "reactivate" | "delete" };
  })
  .handler(({ data }) => changeListing(data));
