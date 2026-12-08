import { useEffect, useId, useState } from "react";
import { Camera } from "@/components/ui/animated-icons";
import { Button } from "@/components/ui/button";
import {
  MAX_PHOTOS,
  MAX_PHOTO_BYTES,
  PHOTO_COUNT_ERROR,
  PHOTO_SIZE_ERROR,
  PHOTO_TYPE_ERROR,
  PHOTO_TYPES,
  photoUrl,
  type PhotoPurpose,
} from "@/photo-domain";

type Props = {
  purpose: PhotoPurpose;
  listing?: { id: string; photoIds: string[]; legacyPhoto: string | null } | null;
  ids: string[];
  onChange: (ids: string[]) => void;
  onBusy: (busy: boolean) => void;
  disabled: boolean;
};

async function photoRequest(url: string, options?: RequestInit) {
  const response = await fetch(url, options);
  if (!response.ok) throw new Error((await response.text()) || "Photo request failed.");
  return response;
}

export function PhotoUploader({ purpose, listing, ids, onChange, onBusy, disabled }: Props) {
  const endpoint = `/api/photos?purpose=${purpose}` + (listing ? `&listing=${encodeURIComponent(listing.id)}` : "");
  const inputId = useId();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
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
      {ids.map((id, i) => (
        <div className="seller-photo-field" key={id}>
          <div className="seller-photo-preview">
            <img src={id === "legacy" ? listing?.legacyPhoto ?? undefined : photoUrl(id)} alt={`Photo ${i + 1}`} />
          </div>
          <div className="seller-photo-actions">
            {purpose === "listing" ? (
              i === 0 ? (
                <span>Cover photo</span>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    void changePhotos(async () => {
                      if (!listing) await photoRequest(photoUrl(id), { method: "PATCH" });
                      onChange([id, ...ids.filter((other) => other !== id)]);
                    })
                  }
                >
                  Make photo {i + 1} the cover
                </Button>
              )
            ) : (
              <span>Evidence photo {i + 1}</span>
            )}
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                void changePhotos(async () => {
                  if (!listing?.photoIds.includes(id)) await photoRequest(photoUrl(id), { method: "DELETE" });
                  onChange(ids.filter((other) => other !== id));
                })
              }
            >
              Remove photo {i + 1}
            </Button>
          </div>
        </div>
      ))}
    </fieldset>
  );
}
