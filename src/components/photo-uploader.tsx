import { Crop, Star, Trash2, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { Camera } from "@/components/ui/animated-icons";
import { Button } from "@/components/ui/button";
import {
  DEFAULT_THUMBNAIL_CROP,
  isDefaultThumbnailCrop,
  MAX_PHOTOS,
  MAX_PHOTO_BYTES,
  PHOTO_COUNT_ERROR,
  PHOTO_SIZE_ERROR,
  PHOTO_TYPE_ERROR,
  PHOTO_TYPES,
  photoUrl,
  thumbnailCropObjectPosition,
  type PhotoPurpose,
  type PhotoThumbnailCrops,
  type ThumbnailCrop,
} from "@/photo-domain";

type Props = {
  purpose: PhotoPurpose;
  listing?: {
    id: string;
    photoIds: string[];
    photoThumbnailCrops?: PhotoThumbnailCrops;
    legacyPhoto: string | null;
  } | null;
  ids: string[];
  onChange: (ids: string[]) => void;
  thumbnailCrops?: PhotoThumbnailCrops;
  onThumbnailCropsChange?: (crops: PhotoThumbnailCrops) => void;
  onBusy: (busy: boolean) => void;
  disabled: boolean;
};

async function photoRequest(url: string, options?: RequestInit) {
  const response = await fetch(url, options);
  if (!response.ok) throw new Error((await response.text()) || "Photo request failed.");
  return response;
}

function clampPercent(value: number): number {
  return Math.round(Math.max(0, Math.min(100, value)));
}

type ThumbnailCropEditorProps = {
  src: string;
  index: number;
  crop: ThumbnailCrop;
  onChange: (next: ThumbnailCrop) => void;
  onReset: () => void;
  onClose: () => void;
};

function ThumbnailCropEditor({
  src,
  index,
  crop,
  onChange,
  onReset,
  onClose,
}: ThumbnailCropEditorProps) {
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    width: number;
    height: number;
  } | null>(null);
  const [dragging, setDragging] = useState(false);

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: crop.x,
      originY: crop.y,
      width: rect.width,
      height: rect.height,
    };
    setDragging(true);
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const state = dragRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    const dxPct = ((event.clientX - state.startX) / state.width) * 100;
    const dyPct = ((event.clientY - state.startY) / state.height) * 100;
    onChange({
      x: clampPercent(state.originX - dxPct),
      y: clampPercent(state.originY - dyPct),
    });
  }

  function handlePointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    if (dragRef.current?.pointerId === event.pointerId) {
      dragRef.current = null;
      setDragging(false);
    }
  }

  const isDefault = isDefaultThumbnailCrop(crop);

  return (
    <div
      aria-label={`Thumbnail crop for photo ${index + 1}`}
      className="photo-crop-editor"
      role="group"
    >
      <div
        className={dragging ? "photo-crop-stage is-dragging" : "photo-crop-stage"}
        onPointerCancel={handlePointerUp}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        title="Drag to reposition thumbnail crop"
      >
        <img
          alt={`Thumbnail framing preview for photo ${index + 1}`}
          draggable={false}
          src={src}
          style={{ objectPosition: `${crop.x}% ${crop.y}%` }}
        />
        <span
          aria-hidden="true"
          className="photo-crop-focal"
          style={{ left: `${crop.x}%`, top: `${crop.y}%` }}
        />
      </div>

      <div className="photo-crop-controls">
        <p className="seller-helper-text">
          Drag the thumbnail or use sliders to reposition the crop. The original photo stays
          unchanged.
        </p>

        <label className="photo-crop-slider-label">
          <span>Horizontal position ({Math.round(crop.x)}%)</span>
          <input
            aria-label={`Horizontal crop position for photo ${index + 1}`}
            max={100}
            min={0}
            onChange={(event) =>
              onChange({ x: clampPercent(Number(event.target.value)), y: crop.y })
            }
            step={1}
            type="range"
            value={Math.round(crop.x)}
          />
        </label>

        <label className="photo-crop-slider-label">
          <span>Vertical position ({Math.round(crop.y)}%)</span>
          <input
            aria-label={`Vertical crop position for photo ${index + 1}`}
            max={100}
            min={0}
            onChange={(event) =>
              onChange({ x: crop.x, y: clampPercent(Number(event.target.value)) })
            }
            step={1}
            type="range"
            value={Math.round(crop.y)}
          />
        </label>

        <div className="photo-crop-buttons">
          <Button
            disabled={isDefault}
            onClick={onReset}
            size="sm"
            type="button"
            variant="outline"
          >
            Reset framing
          </Button>
          <Button onClick={onClose} size="sm" type="button" variant="outline">
            Done
          </Button>
        </div>
      </div>
    </div>
  );
}

export function PhotoUploader({
  purpose,
  listing,
  ids,
  onChange,
  thumbnailCrops,
  onThumbnailCropsChange,
  onBusy,
  disabled,
}: Props) {
  const endpoint = `/api/photos?purpose=${purpose}` + (listing ? `&listing=${encodeURIComponent(listing.id)}` : "");
  const inputId = useId();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [croppingId, setCroppingId] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    onBusy(true);
    photoRequest(endpoint)
      .then((response) => response.json())
      .then((saved: string[]) => {
        if (active) {
          onChange([...(listing?.photoIds ?? []), ...saved]);
          setLoading(false);
          setError("");
        }
      })
      .catch(() => {
        if (active) setError("Could not load your photos.");
      })
      .finally(() => {
        if (active) onBusy(false);
      });
    return () => {
      active = false;
    };
  }, [attempt, onChange, onBusy, endpoint, listing]);

  function updateCrop(photoId: string, nextCrop: ThumbnailCrop | null) {
    if (!onThumbnailCropsChange) return;
    const next: PhotoThumbnailCrops = { ...(thumbnailCrops ?? {}) };
    if (!nextCrop || isDefaultThumbnailCrop(nextCrop)) {
      delete next[photoId];
    } else {
      next[photoId] = nextCrop;
    }
    onThumbnailCropsChange(next);
  }

  async function changePhotos(action: () => Promise<void>) {
    setError("");
    setBusy(true);
    onBusy(true);
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update photos.");
    } finally {
      setBusy(false);
      onBusy(false);
    }
  }

  async function add(files: File[]) {
    if (ids.length + files.length > MAX_PHOTOS) throw new Error(PHOTO_COUNT_ERROR);
    for (const file of files) {
      if (!PHOTO_TYPES.includes(file.type)) throw new Error(PHOTO_TYPE_ERROR);
      if (file.size > MAX_PHOTO_BYTES) throw new Error(PHOTO_SIZE_ERROR);
    }
    const next = [...ids];
    for (const file of files) {
      const response = await photoRequest(endpoint, { method: "POST", body: file });
      const { id } = await response.json();
      next.push(id);
      onChange([...next]);
    }
  }

  return (
    <fieldset className="seller-field-group photo-uploader-fieldset" disabled={disabled || busy}>
      <legend className="photo-uploader-legend">Photos</legend>
      <div className="photo-uploader-box">
        <div className="photo-uploader-header">
          <label className="photo-uploader-label" htmlFor={inputId}>
            <Camera aria-hidden="true" className="seller-inline-icon" />
            Add photos
          </label>
          <span className="photo-uploader-count">
            {ids.length} / {MAX_PHOTOS}
          </span>
        </div>
        <input
          className="photo-uploader-input"
          id={inputId}
          type="file"
          multiple
          accept={PHOTO_TYPES.join(",")}
          disabled={loading || ids.length >= MAX_PHOTOS}
          onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = "";
            void changePhotos(() => add(files));
          }}
        />
        <p className="seller-helper-text">
          {purpose === "complaint"
            ? "Choose 0–5 JPEG, PNG, or WebP evidence photos, up to 5 MB each (optional)."
            : "Choose 1–5 JPEG, PNG, or WebP photos, up to 5 MB each."}
        </p>
        {purpose === "listing" && (
          <p className="seller-helper-text">
            We recommend at least 3 photos, including one of the whole item.
          </p>
        )}
      </div>
      {ids.length > MAX_PHOTOS && <p role="alert">This edit includes previously uploaded photos. Remove photos until five or fewer remain.</p>}
      {busy && <p role="status">Updating photos…</p>}
      {error && (
        <p className="seller-feedback-error" role="alert">
          {error}
        </p>
      )}
      {error && loading && (
        <Button type="button" onClick={() => setAttempt(attempt + 1)}>
          Retry
        </Button>
      )}
      {ids.map((id, i) => {
        const src = id === "legacy" ? listing?.legacyPhoto ?? undefined : photoUrl(id);
        const savedCrop = thumbnailCrops?.[id] ?? null;
        const activeCrop = savedCrop ?? DEFAULT_THUMBNAIL_CROP;
        const hasCustomCrop = Boolean(savedCrop && !isDefaultThumbnailCrop(savedCrop));
        const listingPhoto = purpose === "listing";
        const isCropping = listingPhoto && croppingId === id && Boolean(src);
        const coverLabel = `Make photo ${i + 1} the cover`;
        const cropLabel = isCropping
          ? `Close thumbnail crop for photo ${i + 1}`
          : hasCustomCrop
            ? `Edit thumbnail crop for photo ${i + 1}`
            : `Adjust thumbnail for photo ${i + 1}`;
        const removeLabel = `Remove photo ${i + 1}`;
        const objectPosition = thumbnailCropObjectPosition(savedCrop);

        return (
          <div className="seller-photo-item" key={id}>
            <div className="seller-photo-field">
              <div className="seller-photo-preview">
                <img
                  alt={`Photo ${i + 1}`}
                  src={src}
                  style={objectPosition ? { objectPosition } : undefined}
                />
              </div>
              <div className={listingPhoto ? "seller-photo-actions seller-photo-actions--listing" : "seller-photo-actions"}>
                {listingPhoto ? (
                  i === 0 ? (
                    <span>
                      Cover photo{hasCustomCrop ? " · Custom thumbnail framing" : ""}
                    </span>
                  ) : (
                    <Button
                      aria-label={coverLabel}
                      onClick={() =>
                        void changePhotos(async () => {
                          if (!listing) await photoRequest(photoUrl(id), { method: "PATCH" });
                          onChange([id, ...ids.filter((other) => other !== id)]);
                        })
                      }
                      size="icon"
                      title={coverLabel}
                      type="button"
                      variant="outline"
                    >
                      <Star aria-hidden="true" />
                    </Button>
                  )
                ) : (
                  <span>Evidence photo {i + 1}</span>
                )}
                {listingPhoto && onThumbnailCropsChange && src ? (
                  <Button
                    aria-expanded={isCropping}
                    aria-label={cropLabel}
                    onClick={() => setCroppingId(isCropping ? null : id)}
                    size="icon"
                    title={cropLabel}
                    type="button"
                    variant="outline"
                  >
                    {isCropping ? <X aria-hidden="true" /> : <Crop aria-hidden="true" />}
                  </Button>
                ) : null}
                <Button
                  aria-label={listingPhoto ? removeLabel : undefined}
                  onClick={() =>
                    void changePhotos(async () => {
                      if (!listing?.photoIds.includes(id)) await photoRequest(photoUrl(id), { method: "DELETE" });
                      if (croppingId === id) setCroppingId(null);
                      updateCrop(id, null);
                      onChange(ids.filter((other) => other !== id));
                    })
                  }
                  size={listingPhoto ? "icon" : undefined}
                  title={listingPhoto ? removeLabel : undefined}
                  type="button"
                  variant="outline"
                >
                  {listingPhoto ? <Trash2 aria-hidden="true" /> : removeLabel}
                </Button>
              </div>
            </div>
            {isCropping && src ? (
              <ThumbnailCropEditor
                crop={activeCrop}
                index={i}
                onChange={(next) => updateCrop(id, next)}
                onClose={() => setCroppingId(null)}
                onReset={() => updateCrop(id, null)}
                src={src}
              />
            ) : null}
          </div>
        );
      })}
    </fieldset>
  );
}
