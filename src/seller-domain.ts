import {
  isDefaultThumbnailCrop,
  isPhotoId,
  normalizeThumbnailCrop,
  photoUrl,
  type PhotoThumbnailCrops,
  type ThumbnailCrop,
} from "./photo-domain";
import { APPROVED_DISCOVERY_CATEGORIES, type ApprovedDiscoveryCategory } from "./discovery";
import { offsetPoint, type MapPoint } from "./map-points";
import { formatMemberTierLabel, MEMBER_TIER_LIMITS, type MemberTier } from "./trust";

export const SELLER_LISTING_CONDITIONS = [
  "Like New",
  "Very Good",
  "Good",
  "Fair",
  "Needs Repair",
] as const;

export type SellerListingCondition = (typeof SELLER_LISTING_CONDITIONS)[number];

export type SellerListingCategory = ApprovedDiscoveryCategory;

export const SELLER_LISTING_CATEGORIES = APPROVED_DISCOVERY_CATEGORIES;

export type ListingStatus = "active" | "paused" | "reserved" | "hold" | "sold" | "removed";

export const LISTING_SLOT_STATUSES: readonly ListingStatus[] = ["active", "hold", "reserved"];

export const PAYOUT_PROVIDERS = [
  "BCA",
  "Mandiri",
  "BNI",
  "BRI",
  "GoPay",
  "OVO",
  "DANA",
  "ShopeePay",
] as const;

export type SellerPayoutSummary = {
  provider: string;
  maskedAccountNumber: string;
  accountHolderName: string;
};

export type SellerProfileState = {
  sellerActivated: boolean;
  homeAnchor: MapPoint | null;
  publicLocation: MapPoint | null;
  homeAnchorAddress: string | null;
  homeAnchorLandmark: string | null;
  payoutSummary: SellerPayoutSummary | null;
};

export function maskPayoutAccountNumber(accountNumber: string): string {
  const compact = accountNumber.replace(/\s+/g, "");
  if (compact.length <= 4) return "••••";
  return `•••• ${compact.slice(-4)}`;
}

export type SellerListingItem = {
  id: string;
  sellerId: string;
  title: string;
  category: SellerListingCategory;
  condition: SellerListingCondition;
  description: string;
  priceIdr: number;
  photoDataUrl: string | null;
  publicLocation: MapPoint;
  status: ListingStatus;
  disclosure: string;
  specifications: string;
  photoIds: string[];
  photoThumbnailCrops?: PhotoThumbnailCrops;
  legacyPhoto: string | null;
  revision: number;
  holdUntil: number;
  createdAtMs: number;
};

// Firestore documents are capped at 1 MiB; an 800px compressed photo stays far below this.
export const MAX_LISTING_PHOTO_DATA_URL_LENGTH = 700_000;

export function isValidListingPhotoDataUrl(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_LISTING_PHOTO_DATA_URL_LENGTH &&
    /^data:image\/(jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)
  );
}

// Older listing and order documents contain a single inline cover.
export function listingPhotos(record: { photo_ids?: string[]; photo_data_url?: string | null }): string[] {
  const legacy = isValidListingPhotoDataUrl(record.photo_data_url) ? record.photo_data_url : null;
  if (!record.photo_ids?.length) return legacy ? [legacy] : [];
  return record.photo_ids.flatMap(id => id === "legacy" && legacy ? [legacy] : isPhotoId(id) ? [photoUrl(id)] : []);
}

export function listingPhotoThumbnailCrops(record: {
  photo_ids?: string[];
  photo_data_url?: string | null;
  photo_thumbnail_crops?: Record<string, unknown>;
}): Array<ThumbnailCrop | null> {
  const legacy = isValidListingPhotoDataUrl(record.photo_data_url) ? record.photo_data_url : null;
  const rawCrops = record.photo_thumbnail_crops;
  const readCrop = (id: string): ThumbnailCrop | null => {
    const normalized = normalizeThumbnailCrop(rawCrops?.[id]);
    return normalized && !isDefaultThumbnailCrop(normalized) ? normalized : null;
  };
  if (!record.photo_ids?.length) return legacy ? [readCrop("legacy")] : [];
  return record.photo_ids.flatMap((id) =>
    (id === "legacy" && legacy) || isPhotoId(id) ? [readCrop(id)] : [],
  );
}

export function normalizeSellerTier(value: unknown): MemberTier {
  if (value === "verified" || value === "trusted") return value;
  return "basic";
}

export function getSellerTierLabel(tier: MemberTier): string {
  return formatMemberTierLabel(tier);
}

export function getSellerListingQuota(tier: MemberTier): number {
  return MEMBER_TIER_LIMITS[tier].activeListings;
}

export function formatQuotaFullMessage(tier: MemberTier): string {
  if (tier === "basic") {
    return "Basic Member active listing limit (2 active listings) reached. Pause a listing to make room or complete Identity Verification to become a Verified Member (up to 5 active listings).";
  }
  if (tier === "verified") {
    return "Verified Member active listing limit (5 active listings) reached. Pause a listing to make room or complete 5 clean handovers with 5 different partners to become a Trusted Member (up to 10 active listings).";
  }
  return "Trusted Member active listing limit (10 active listings) reached. Pause a listing to make room.";
}

/**
 * Computes a randomized public coordinate 200–950 meters (<= 1 km) away from the
 * seller's private Home Anchor at a random 0–360° bearing so the exact home
 * address is never exposed to buyers.
 */
export function computePublicLocationOffset(homeAnchor: MapPoint): MapPoint {
  const minKm = 0.2;
  const maxKm = 0.95;
  const distanceKm = minKm + Math.random() * (maxKm - minKm);
  const bearingDegrees = Math.random() * 360;
  const shifted = offsetPoint(homeAnchor, bearingDegrees, distanceKm);
  return {
    lat: Number(shifted.lat.toFixed(6)),
    lng: Number(shifted.lng.toFixed(6)),
  };
}

export function isValidMapPoint(value: unknown): value is MapPoint {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.lat === "number" &&
    typeof candidate.lng === "number" &&
    Number.isFinite(candidate.lat) &&
    Number.isFinite(candidate.lng) &&
    candidate.lat >= -90 &&
    candidate.lat <= 90 &&
    candidate.lng >= -180 &&
    candidate.lng <= 180
  );
}
