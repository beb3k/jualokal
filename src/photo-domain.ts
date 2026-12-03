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
