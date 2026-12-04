import { isPhotoId, photoUrl } from "./photo-domain";
import { APPROVED_DISCOVERY_CATEGORIES, type ApprovedDiscoveryCategory } from "./discovery";
import { offsetPoint, type MapPoint } from "./map-points";

export type SellerTier = "basic" | "verified" | "trusted";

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

export const SELLER_TIER_CONFIG = {
  basic: { label: "Basic Member", maxActiveListings: 2 },
  verified: { label: "Verified Member", maxActiveListings: 5 },
  trusted: { label: "Trusted Member", maxActiveListings: 10 },
} as const;

export type ListingStatus = "active" | "paused" | "reserved" | "hold" | "sold" | "removed";

export const LISTING_SLOT_STATUSES: readonly ListingStatus[] = ["active", "hold", "reserved"];

export type SellerProfileState = {
  sellerActivated: boolean;
  sellerTier: SellerTier;
  satisfiedTransactionsCount: number;
  homeAnchor: MapPoint | null;
  publicLocation: MapPoint | null;
  homeAnchorAddress: string | null;
  homeAnchorLandmark: string | null;
};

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

export function normalizeSellerTier(value: unknown): SellerTier {
  if (value === "verified" || value === "trusted") return value;
  return "basic";
}

export function getSellerListingQuota(tier: SellerTier): number {
  return SELLER_TIER_CONFIG[tier].maxActiveListings;
}

export function getSellerTierLabel(tier: SellerTier): string {
  return SELLER_TIER_CONFIG[tier].label;
}

export function formatQuotaFullMessage(tier: SellerTier): string {
  return `${getSellerTierLabel(tier)} accounts can have ${getSellerListingQuota(tier)} active listings. Pause a listing to make room.`;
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
