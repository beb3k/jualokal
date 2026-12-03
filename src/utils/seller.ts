import { parsePhotoIds, photoUrl } from "@/photo-domain";
import { createServerFn } from "@tanstack/react-start";
import { deleteCookie, getCookie } from "@tanstack/react-start/server";
import { FieldValue } from "firebase-admin/firestore";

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
    sellerTier: normalizeSellerTier(profile.seller_tier),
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
};

function parseSaveHomeAnchorInput(input: unknown): SaveHomeAnchorInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Lokasi Home Anchor tidak valid.");
  }
  const data = input as Record<string, unknown>;
  if (!isValidMapPoint(data.homeAnchor)) {
    throw new Error("Koordinat peta tidak valid.");
  }
  const address = typeof data.address === "string" ? data.address.trim() : "";
  if (address.length === 0 || address.length > 400) {
    throw new Error("Alamat lokasi wajib diisi.");
  }
  const landmarkRaw = typeof data.landmark === "string" ? data.landmark.trim() : "";
  if (landmarkRaw.length > 200) {
    throw new Error("Catatan patokan maksimal 200 karakter.");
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

function parseCreateSellerListingInput(input: unknown): CreateSellerListingInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Data barang tidak valid.");
  }
  const data = input as Record<string, unknown>;
  const title = typeof data.title === "string" ? data.title.trim() : "";
  if (title.length < 3 || title.length > 100) {
    throw new Error("Nama barang minimal 3 karakter (maksimal 100 karakter).");
  }

  const category = data.category;
  if (
    typeof category !== "string" ||
    !(SELLER_LISTING_CATEGORIES as readonly string[]).includes(category)
  ) {
    throw new Error("Pilih kategori barang yang tersedia.");
  }

  const condition = data.condition;
  if (
    typeof condition !== "string" ||
    !(SELLER_LISTING_CONDITIONS as readonly string[]).includes(condition)
  ) {
    throw new Error("Pilih kondisi barang yang sesuai.");
  }

  const description = typeof data.description === "string" ? data.description.trim() : "";
  if (description.length < 5 || description.length > 1000) {
    throw new Error("Deskripsi atau catatan kondisi minimal 5 karakter.");
  }

  const priceIdr =
    typeof data.priceIdr === "number" ? Math.round(data.priceIdr) : Number.NaN;
  if (!Number.isFinite(priceIdr) || priceIdr < 1000 || priceIdr > 500_000_000) {
    throw new Error("Masukkan harga yang valid (minimal Rp 1.000).");
  }

  return {
    title,
    category: category as SellerListingCategory,
    condition: condition as SellerListingCondition,
    description,
    priceIdr,
    photoIds: parsePhotoIds(data.photoIds),
  };
}

export const completeSellerActivation = createServerFn({ method: "POST" }).handler(
  async (): Promise<
    { ok: true; seller: SellerProfileState } | { ok: false; message: string }
  > => {
    const user = await getSessionUser();
    if (user === null) {
      return { ok: false, message: "Sesi login berakhir. Silakan masuk kembali." };
    }

    const ref = memberProfileRef(user.id);
    try {
      await getAdminFirestore().runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        const profile = snapshot.data() as MemberProfile | undefined;
        if (!profile || profile.identity_verification_status !== "simulated_verified") {
          throw new Error("Verifikasi identitas diperlukan sebelum mengaktifkan Seller.");
        }
        if (profile.is_restricted) {
          throw new Error("Akun sedang dibatasi.");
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
        return { ok: false, message: "Profil Seller tidak ditemukan." };
      }
      return { ok: true, seller: toSellerProfileState(updated) };
    } catch (error) {
      return {
        ok: false,
        message:
          error instanceof Error
            ? error.message
            : "Aktivasi Seller gagal disimpan. Coba lagi.",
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
        return { ok: false, message: "Sesi login berakhir. Silakan masuk kembali." };
      }

      const ref = memberProfileRef(user.id);
      const listingsCol = sellerListingsCollection();

      try {
        await getAdminFirestore().runTransaction(async (transaction) => {
          const snapshot = await transaction.get(ref);
          const profile = snapshot.data() as MemberProfile | undefined;
          if (!profile || profile.identity_verification_status !== "simulated_verified") {
            throw new Error("Akun belum terverifikasi.");
          }
          if (!profile.seller_activated) {
            throw new Error("Aktifkan akun Seller terlebih dahulu.");
          }
          if (profile.is_restricted) {
            throw new Error("Akun sedang dibatasi.");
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
          return { ok: false, message: "Profil Seller tidak ditemukan." };
        }
        return { ok: true, seller: toSellerProfileState(updated) };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Lokasi Home Anchor gagal disimpan. Coba lagi.",
        };
      }
    },
  );

export const getSellerListings = createServerFn({ method: "GET" }).handler(
  async (): Promise<SellerListingItem[]> => {
    const user = await getSessionUser();
    if (user === null) return [];

    const snapshot = await sellerListingsCollection()
      .where("seller_id", "==", user.id)
      .where("status", "==", "active")
      .get();

    const listings: SellerListingItem[] = [];
    for (const doc of snapshot.docs) {
      const raw = doc.data() as Partial<SellerListingDocument>;
      if (
        typeof raw.title !== "string" ||
        typeof raw.category !== "string" ||
        typeof raw.condition !== "string" ||
        typeof raw.description !== "string" ||
        typeof raw.price_idr !== "number" ||
        !isValidMapPoint(raw.public_location)
      ) {
        continue;
      }
      listings.push({
        id: doc.id,
        sellerId: user.id,
        title: raw.title,
        category: raw.category as SellerListingCategory,
        condition: raw.condition as SellerListingCondition,
        description: raw.description,
        priceIdr: raw.price_idr,
        photoDataUrl: listingPhotos(raw)[0] ?? null,
        publicLocation: raw.public_location,
        status: "active",
        createdAtMs: raw.created_at?.toMillis?.() ?? Date.now(),
      });
    }

    listings.sort((a, b) => b.createdAtMs - a.createdAtMs);
    return listings;
  },
);

export const createSellerListing = createServerFn({ method: "POST" })
  .validator(parseCreateSellerListingInput)
  .handler(
    async ({
      data,
    }): Promise<
      { ok: true; listing: SellerListingItem } | { ok: false; message: string }
    > => {
      const user = await getSessionUser();
      if (user === null) {
        return { ok: false, message: "Sesi login berakhir. Silakan masuk kembali." };
      }

      const profileRef = memberProfileRef(user.id);
      const listingsCol = sellerListingsCollection();

      try {
        const created = await getAdminFirestore().runTransaction(async (transaction) => {
          const profileSnap = await transaction.get(profileRef);
          const profile = profileSnap.data() as MemberProfile | undefined;
          if (!profile || profile.identity_verification_status !== "simulated_verified") {
            throw new Error("Akun belum terverifikasi.");
          }
          if (!profile.seller_activated) {
            throw new Error("Aktifkan Seller terlebih dahulu.");
          }
          if (profile.is_restricted) {
            throw new Error("Akun sedang dibatasi.");
          }
          if (!isValidMapPoint(profile.public_location)) {
            throw new Error(
              "Taruh pin Home Anchor dan klik Simpan Lokasi terlebih dahulu sebelum menambahkan barang.",
            );
          }

          const tier = normalizeSellerTier(profile.seller_tier);
          const maxQuota = getSellerListingQuota(tier);

          const activeQuery = listingsCol
            .where("seller_id", "==", user.id)
            .where("status", "==", "active");
          const activeSnap = await transaction.get(activeQuery);
          if (activeSnap.size >= maxQuota) {
            throw new Error(formatQuotaFullMessage(tier));
          }

          const photos = data.photoIds.map(id => getAdminFirestore().collection("photos").doc(id));
          const snapshots = await transaction.getAll(...photos);
          if (snapshots.some(photo => photo.get("owner") !== user.id || photo.get("state") !== "draft" || photo.get("purpose") !== "listing" || photo.get("removing"))) {
            throw new Error("Choose photos from your own draft.");
          }
          const listingRef = listingsCol.doc();
          for (const photo of photos) transaction.update(photo, { state: "listing", listingId: listingRef.id });
          const nowMs = Date.now();
          transaction.create(listingRef, {
            seller_id: user.id,
            title: data.title,
            category: data.category,
            condition: data.condition,
            description: data.description,
            price_idr: data.priceIdr,
            photo_ids: data.photoIds,
            public_location: profile.public_location,
            status: "active",
            created_at: FieldValue.serverTimestamp(),
            updated_at: FieldValue.serverTimestamp(),
          });

          const item: SellerListingItem = {
            id: listingRef.id,
            sellerId: user.id,
            title: data.title,
            category: data.category,
            condition: data.condition,
            description: data.description,
            priceIdr: data.priceIdr,
            photoDataUrl: photoUrl(data.photoIds[0]),
            publicLocation: profile.public_location,
            status: "active",
            createdAtMs: nowMs,
          };
          return item;
        });

        return { ok: true, listing: created };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Gagal menyimpan barang baru. Coba lagi.",
        };
      }
    },
  );
