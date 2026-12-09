export type PhotoPurpose = "listing" | "complaint";

export const MAX_PHOTOS = 5;
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];
export const PHOTO_TYPE_ERROR = "Choose a JPEG, PNG, or WebP photo.";
export const PHOTO_SIZE_ERROR = "Each photo must be 5 MB or smaller.";
export const PHOTO_COUNT_ERROR = "Choose 1 to 5 photos.";

export function isPhotoId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
}

export function photoUrl(id: string) {
  return `/api/photos?id=${id}`;
}

export function parsePhotoIds(value: unknown, allowLegacy = false): string[] {
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.length > MAX_PHOTOS ||
    !value.every(id => isPhotoId(id) || (allowLegacy && id === "legacy")) ||
    new Set(value).size !== value.length
  ) {
    throw new Error(PHOTO_COUNT_ERROR);
  }
  return value;
}

export type ThumbnailCrop = {
  x: number;
  y: number;
};

export type PhotoThumbnailCrops = Record<string, ThumbnailCrop>;

export const DEFAULT_THUMBNAIL_CROP: ThumbnailCrop = { x: 50, y: 50 };

function clampCropPercent(value: number): number {
  return Math.round(Math.max(0, Math.min(100, value)) * 10) / 10;
}

export function isDefaultThumbnailCrop(crop: ThumbnailCrop | null | undefined): boolean {
  if (!crop) return true;
  return crop.x === DEFAULT_THUMBNAIL_CROP.x && crop.y === DEFAULT_THUMBNAIL_CROP.y;
}

export function normalizeThumbnailCrop(value: unknown): ThumbnailCrop | null {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.x !== "number" ||
    typeof candidate.y !== "number" ||
    !Number.isFinite(candidate.x) ||
    !Number.isFinite(candidate.y)
  ) {
    return null;
  }
  return {
    x: clampCropPercent(candidate.x),
    y: clampCropPercent(candidate.y),
  };
}

export function parsePhotoThumbnailCrops(
  value: unknown,
  allowedPhotoIds: readonly string[],
): PhotoThumbnailCrops {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid thumbnail crop settings.");
  }
  const allowed = new Set(allowedPhotoIds);
  const parsed: PhotoThumbnailCrops = {};
  for (const [photoId, rawCrop] of Object.entries(value as Record<string, unknown>)) {
    if (!allowed.has(photoId)) continue;
    const crop = normalizeThumbnailCrop(rawCrop);
    if (!crop) throw new Error("Invalid thumbnail crop coordinates.");
    if (!isDefaultThumbnailCrop(crop)) {
      parsed[photoId] = crop;
    }
  }
  return parsed;
}

export function thumbnailCropObjectPosition(
  crop: ThumbnailCrop | null | undefined,
): string | undefined {
  if (!crop || isDefaultThumbnailCrop(crop)) return undefined;
  return `${crop.x}% ${crop.y}%`;
}
