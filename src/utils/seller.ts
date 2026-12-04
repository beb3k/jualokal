import { createServerFn } from "@tanstack/react-start";
import { deleteCookie, getCookie } from "@tanstack/react-start/server";
import { FieldValue } from "firebase-admin/firestore";

import {
  getAdminAuth,
  getAdminFirestore,
  isMemberSuspended,
  marketplaceOrdersCollection,
  memberProfileRef,
  resolveMemberTier,
  sellerListingsCollection,
  sellerPrivateProfileRef,
  type MarketplaceOrderDocument,
  type MemberProfile,
  type SellerListingDocument,
  type SellerPrivateProfileDocument,
} from "./firebase.server";
import { isActiveOrderStatus, normalizeOrderStatus } from "@/buyer-domain";
import type { MapPoint } from "@/map-points";
import {
  computePublicLocationOffset,
  formatQuotaFullMessage,
  getSellerListingQuota,
  isValidListingPhotoDataUrl,
  isValidMapPoint,
  maskPayoutAccountNumber,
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

function toSellerProfileState(
  profile: MemberProfile,
  privateSeller: Partial<SellerPrivateProfileDocument> | undefined,
): SellerProfileState {
  const payoutSummary =
    typeof privateSeller?.payout_provider === "string" &&
    typeof privateSeller?.payout_account_number === "string" &&
    typeof privateSeller?.payout_account_holder === "string"
      ? {
          provider: privateSeller.payout_provider,
          maskedAccountNumber: maskPayoutAccountNumber(privateSeller.payout_account_number),
          accountHolderName: privateSeller.payout_account_holder,
        }
      : null;

  return {
    sellerActivated: Boolean(profile.seller_activated),
    homeAnchor: isValidMapPoint(privateSeller?.home_anchor) ? privateSeller.home_anchor : null,
    publicLocation: isValidMapPoint(profile.public_location) ? profile.public_location : null,
    homeAnchorAddress:
      typeof privateSeller?.home_anchor_address === "string"
        ? privateSeller.home_anchor_address
        : null,
    homeAnchorLandmark:
      typeof privateSeller?.home_anchor_landmark === "string"
        ? privateSeller.home_anchor_landmark
        : null,
    payoutSummary,
  };
}

type PayoutDestinationInput = {
  provider: string;
  accountNumber: string;
  accountHolderName: string;
};

type SaveHomeAnchorInput = {
  homeAnchor: MapPoint;
  address: string;
  landmark: string | null;
};

type CompleteSellerActivationInput = SaveHomeAnchorInput &
  PayoutDestinationInput & {
    rulesAccepted: boolean;
  };

type CreateSellerListingInput = {
  title: string;
  category: SellerListingCategory;
  condition: SellerListingCondition;
  description: string;
  priceIdr: number;
  photoDataUrl: string | null;
};

function parsePayoutDestinationInput(input: unknown): PayoutDestinationInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Payout destination details are required.");
  }
  const data = input as Record<string, unknown>;
  const provider = typeof data.provider === "string" ? data.provider.trim() : "";
  if (provider.length < 2 || provider.length > 60) {
    throw new Error("Enter a valid bank or e-wallet name (2 to 60 characters).");
  }

  const accountNumberRaw =
    typeof data.accountNumber === "string" ? data.accountNumber.trim() : "";
  const accountNumber = accountNumberRaw.replace(/\s+/g, "");
  if (accountNumber.length < 6 || accountNumber.length > 32) {
    throw new Error("Enter a valid account or e-wallet number (6 to 32 characters).");
  }

  const accountHolderName =
    typeof data.accountHolderName === "string" ? data.accountHolderName.trim() : "";
  if (accountHolderName.length < 2 || accountHolderName.length > 100) {
    throw new Error("Enter the account holder name (2 to 100 characters).");
  }

  return { provider, accountNumber, accountHolderName };
}

function parseSaveHomeAnchorInput(input: unknown): SaveHomeAnchorInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Home Anchor location is invalid.");
  }
  const data = input as Record<string, unknown>;
  if (!isValidMapPoint(data.homeAnchor)) {
    throw new Error("Pick a valid Home Anchor pin on the map.");
  }
  const address = typeof data.address === "string" ? data.address.trim() : "";
  if (address.length === 0 || address.length > 400) {
    throw new Error("Enter a location label or address for your Home Anchor.");
  }
  const landmarkRaw = typeof data.landmark === "string" ? data.landmark.trim() : "";
  if (landmarkRaw.length > 200) {
    throw new Error("Landmark note must be 200 characters or fewer.");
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

function parseCompleteSellerActivationInput(input: unknown): CompleteSellerActivationInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Seller Activation details are required.");
  }
  const data = input as Record<string, unknown>;
  if (data.rulesAccepted !== true) {
    throw new Error("Accept Jualokal's listing and handover rules to activate selling.");
  }

  const anchor = parseSaveHomeAnchorInput(data);
  const payout = parsePayoutDestinationInput({
    provider: data.payoutProvider,
    accountNumber: data.payoutAccountNumber,
    accountHolderName: data.payoutAccountHolder,
  });

  return {
    ...anchor,
    ...payout,
    rulesAccepted: true,
  };
}

function parseCreateSellerListingInput(input: unknown): CreateSellerListingInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Listing details are invalid.");
  }
  const data = input as Record<string, unknown>;
  const title = typeof data.title === "string" ? data.title.trim() : "";
  if (title.length < 3 || title.length > 100) {
    throw new Error("Item title must be between 3 and 100 characters.");
  }

  const category = data.category;
  if (
    typeof category !== "string" ||
    !(SELLER_LISTING_CATEGORIES as readonly string[]).includes(category)
  ) {
    throw new Error("Choose an approved item category.");
  }

  const condition = data.condition;
  if (
    typeof condition !== "string" ||
    !(SELLER_LISTING_CONDITIONS as readonly string[]).includes(condition)
  ) {
    throw new Error("Choose a valid condition grade.");
  }

  const description = typeof data.description === "string" ? data.description.trim() : "";
  if (description.length < 5 || description.length > 1000) {
    throw new Error("Description and defect disclosure must be at least 5 characters.");
  }

  const priceIdr =
    typeof data.priceIdr === "number" ? Math.round(data.priceIdr) : Number.NaN;
  if (!Number.isFinite(priceIdr) || priceIdr < 1000 || priceIdr > 500_000_000) {
    throw new Error("Enter a valid price (minimum Rp 1,000).");
  }

  let photoDataUrl: string | null = null;
  if (data.photoDataUrl !== undefined && data.photoDataUrl !== null) {
    if (!isValidListingPhotoDataUrl(data.photoDataUrl)) {
      throw new Error("Listing photo is invalid or too large. Choose another image.");
    }
    photoDataUrl = data.photoDataUrl;
  }

  return {
    title,
    category: category as SellerListingCategory,
    condition: condition as SellerListingCondition,
    description,
    priceIdr,
    photoDataUrl,
  };
}

export const completeSellerActivation = createServerFn({ method: "POST" })
  .validator(parseCompleteSellerActivationInput)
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

      const profileRef = memberProfileRef(user.id);
      const privateRef = sellerPrivateProfileRef(user.id);

      try {
        await getAdminFirestore().runTransaction(async (transaction) => {
          const profileSnap = await transaction.get(profileRef);
          const profile = profileSnap.data() as MemberProfile | undefined;
          if (!profile || !profile.public_first_name) {
            throw new Error("Complete your Public Identity before activating selling.");
          }
          if (profile.seller_activated) {
            throw new Error(
              "Seller Activation is already complete. Manage your Home Anchor and payout destination in Seller Workspace.",
            );
          }
          if (profile.is_restricted || isMemberSuspended(profile)) {
            throw new Error("This account cannot activate selling right now.");
          }

          const nextPublicLocation = computePublicLocationOffset(data.homeAnchor);

          // Store exact Home Anchor and full payout details ONLY in the
          // server-only `seller_private_profiles` record (denied to all client reads/writes).
          transaction.set(privateRef, {
            member_id: user.id,
            home_anchor: data.homeAnchor,
            home_anchor_address: data.address,
            home_anchor_landmark: data.landmark,
            payout_provider: data.provider,
            payout_account_number: data.accountNumber,
            payout_account_holder: data.accountHolderName,
            rules_accepted_at: FieldValue.serverTimestamp(),
            activated_at: FieldValue.serverTimestamp(),
            updated_at: FieldValue.serverTimestamp(),
          });

          transaction.update(profileRef, {
            seller_activated: true,
            public_location: nextPublicLocation,
            updated_at: FieldValue.serverTimestamp(),
          });
        });

        const [updatedProfileSnap, updatedPrivateSnap] = await Promise.all([
          profileRef.get(),
          privateRef.get(),
        ]);
        const updatedProfile = updatedProfileSnap.data() as MemberProfile | undefined;
        const updatedPrivate = updatedPrivateSnap.data() as
          | Partial<SellerPrivateProfileDocument>
          | undefined;
        if (!updatedProfile) {
          return { ok: false, message: "Seller profile not found." };
        }
        return { ok: true, seller: toSellerProfileState(updatedProfile, updatedPrivate) };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Seller Activation could not be saved. Try again.",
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

      const profileRef = memberProfileRef(user.id);
      const privateRef = sellerPrivateProfileRef(user.id);
      const listingsCol = sellerListingsCollection();
      const ordersCol = marketplaceOrdersCollection();

      try {
        await getAdminFirestore().runTransaction(async (transaction) => {
          const [profileSnap, privateSnap, sellerOrdersSnap] = await Promise.all([
            transaction.get(profileRef),
            transaction.get(privateRef),
            transaction.get(ordersCol.where("seller_id", "==", user.id)),
          ]);
          const profile = profileSnap.data() as MemberProfile | undefined;
          if (!profile || !profile.public_first_name) {
            throw new Error("Public Identity is incomplete.");
          }
          if (!profile.seller_activated) {
            throw new Error("Complete Seller Activation first.");
          }
          if (profile.is_restricted || isMemberSuspended(profile)) {
            throw new Error("This account cannot update Seller settings right now.");
          }

          const hasActivePaidOrder = sellerOrdersSnap.docs.some((doc) => {
            const rawOrder = doc.data() as Partial<MarketplaceOrderDocument>;
            return isActiveOrderStatus(normalizeOrderStatus(rawOrder.status));
          });
          if (hasActivePaidOrder) {
            throw new Error(
              "You cannot update your Home Anchor while you have an active paid order. Complete or resolve active orders first.",
            );
          }

          const existingPrivate = privateSnap.data() as
            | Partial<SellerPrivateProfileDocument>
            | undefined;
          const existingAnchor = isValidMapPoint(existingPrivate?.home_anchor)
            ? existingPrivate.home_anchor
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

          transaction.set(
            privateRef,
            {
              member_id: user.id,
              home_anchor: data.homeAnchor,
              home_anchor_address: data.address,
              home_anchor_landmark: data.landmark,
              updated_at: FieldValue.serverTimestamp(),
            },
            { merge: true },
          );

          transaction.update(profileRef, {
            public_location: nextPublicLocation,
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

        const [updatedProfileSnap, updatedPrivateSnap] = await Promise.all([
          profileRef.get(),
          privateRef.get(),
        ]);
        const updatedProfile = updatedProfileSnap.data() as MemberProfile | undefined;
        const updatedPrivate = updatedPrivateSnap.data() as
          | Partial<SellerPrivateProfileDocument>
          | undefined;
        if (!updatedProfile) {
          return { ok: false, message: "Seller profile not found." };
        }
        return { ok: true, seller: toSellerProfileState(updatedProfile, updatedPrivate) };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Could not save Home Anchor. Try again.",
        };
      }
    },
  );

export const updateSellerPayoutDestination = createServerFn({ method: "POST" })
  .validator(parsePayoutDestinationInput)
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

      const profileRef = memberProfileRef(user.id);
      const privateRef = sellerPrivateProfileRef(user.id);

      try {
        await getAdminFirestore().runTransaction(async (transaction) => {
          const profileSnap = await transaction.get(profileRef);
          const profile = profileSnap.data() as MemberProfile | undefined;
          if (!profile || !profile.public_first_name) {
            throw new Error("Public Identity is incomplete.");
          }
          if (!profile.seller_activated) {
            throw new Error("Complete Seller Activation first.");
          }
          if (profile.is_restricted || isMemberSuspended(profile)) {
            throw new Error("This account cannot update payout settings right now.");
          }

          // Sellers may update their payout destination anytime (even with active orders).
          transaction.set(
            privateRef,
            {
              member_id: user.id,
              payout_provider: data.provider,
              payout_account_number: data.accountNumber,
              payout_account_holder: data.accountHolderName,
              updated_at: FieldValue.serverTimestamp(),
            },
            { merge: true },
          );
        });

        const [updatedProfileSnap, updatedPrivateSnap] = await Promise.all([
          profileRef.get(),
          privateRef.get(),
        ]);
        const updatedProfile = updatedProfileSnap.data() as MemberProfile | undefined;
        const updatedPrivate = updatedPrivateSnap.data() as
          | Partial<SellerPrivateProfileDocument>
          | undefined;
        if (!updatedProfile) {
          return { ok: false, message: "Seller profile not found." };
        }
        return { ok: true, seller: toSellerProfileState(updatedProfile, updatedPrivate) };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Could not update payout destination. Try again.",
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
        photoDataUrl: isValidListingPhotoDataUrl(raw.photo_data_url) ? raw.photo_data_url : null,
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
        return { ok: false, message: "Your session expired. Sign in again." };
      }

      const profileRef = memberProfileRef(user.id);
      const listingsCol = sellerListingsCollection();

      try {
        const created = await getAdminFirestore().runTransaction(async (transaction) => {
          const profileSnap = await transaction.get(profileRef);
          const profile = profileSnap.data() as MemberProfile | undefined;
          if (!profile || !profile.public_first_name) {
            throw new Error("Public Identity is incomplete.");
          }
          if (!profile.seller_activated) {
            throw new Error("Complete Seller Activation first.");
          }
          if (profile.is_restricted || isMemberSuspended(profile)) {
            throw new Error("This account cannot publish listings right now.");
          }
          if (!isValidMapPoint(profile.public_location)) {
            throw new Error(
              "Set your Home Anchor pin and save your location before adding a listing.",
            );
          }

          const tier = resolveMemberTier(profile);
          const maxQuota = getSellerListingQuota(tier);

          const activeQuery = listingsCol
            .where("seller_id", "==", user.id)
            .where("status", "==", "active");
          const activeSnap = await transaction.get(activeQuery);
          if (activeSnap.size >= maxQuota) {
            throw new Error(formatQuotaFullMessage(tier));
          }

          const listingRef = listingsCol.doc();
          const nowMs = Date.now();
          transaction.create(listingRef, {
            seller_id: user.id,
            title: data.title,
            category: data.category,
            condition: data.condition,
            description: data.description,
            price_idr: data.priceIdr,
            photo_data_url: data.photoDataUrl,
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
            photoDataUrl: data.photoDataUrl,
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
              : "Could not publish listing. Try again.",
        };
      }
    },
  );
