import { useEffect, useState } from "react";
import {
  ArrowRight,
  ImageIcon,
  MapPin,
  MessageCircle,
} from "@/components/ui/animated-icons";

import type { NearbyListingItem } from "@/buyer-domain";
import { Badge } from "@/components/ui/badge";
import { formatRupiah } from "@/format";
import { thumbnailCropObjectPosition } from "@/photo-domain";
import { formatMemberTierLabel } from "@/trust";

type BuyerListingDetailCardProps = {
  listing: NearbyListingItem;
  headingLevel?: "h1" | "h2";
  swapping?: boolean;
  needsOnboarding: boolean;
  submittingOrder: boolean;
  checkoutError?: string | null;
  photoIndex?: number;
  onPhotoIndexChange?: (index: number) => void;
  onOpenProfile: () => void;
  onStartBuy: (listing: NearbyListingItem) => void;
  onOpenDetails?: (listing: NearbyListingItem) => void;
};

export function BuyerListingDetailCard({
  listing,
  headingLevel = "h1",
  swapping = false,
  needsOnboarding,
  submittingOrder,
  checkoutError = null,
  photoIndex: controlledPhotoIndex,
  onPhotoIndexChange,
  onOpenProfile,
  onStartBuy,
  onOpenDetails,
}: BuyerListingDetailCardProps) {
  const [internalPhotoIndex, setInternalPhotoIndex] = useState(0);

  useEffect(() => {
    setInternalPhotoIndex(0);
  }, [listing.id]);

  const activePhotos = listing.photos.length
    ? listing.photos
    : listing.photoDataUrl
      ? [listing.photoDataUrl]
      : [];
  const rawPhotoIndex = controlledPhotoIndex ?? internalPhotoIndex;
  const safePhotoIndex =
    activePhotos.length > 0 ? Math.min(Math.max(0, rawPhotoIndex), activePhotos.length - 1) : 0;
  const heroPhotoSrc = activePhotos[safePhotoIndex] ?? null;

  function selectPhoto(nextIndex: number) {
    if (onPhotoIndexChange) {
      onPhotoIndexChange(nextIndex);
    } else {
      setInternalPhotoIndex(nextIndex);
    }
  }

  const trimmedDisclosure = listing.disclosure.trim();
  const trimmedSpecifications = listing.specifications.trim();
  const Heading = headingLevel;

  return (
    <div
      className={
        swapping
          ? "buyer-woodbu-stage-inner is-swapping"
          : "buyer-woodbu-stage-inner"
      }
    >
      {/* Top headline & category/condition/distance tags */}
      <div className="buyer-woodbu-stage-head">
        <div className="buyer-woodbu-stage-badges">
          <Badge>{listing.category}</Badge>
          <span className="seller-condition-pill">{listing.condition}</span>
          <span className="buyer-distance-pill">
            <MapPin aria-hidden="true" className="seller-inline-icon" />{" "}
            {listing.distanceBand}
          </span>
        </div>
        <Heading>{listing.title}</Heading>
        <p className="buyer-woodbu-stage-sub">
          Sold by <strong>{listing.sellerPublicIdentity}</strong>{" "}
          <span className="buyer-tier-pill">
            {formatMemberTierLabel(listing.sellerMemberTier)}
          </span>
        </p>
      </div>

      {/* Center hero photo (full uncropped framing) + callout metadata */}
      <div className="buyer-woodbu-hero-grid">
        <div className="buyer-woodbu-photo-wrap">
          <div className="buyer-woodbu-photo-frame">
            {heroPhotoSrc ? (
              <img
                alt={`Photo ${safePhotoIndex + 1} · ${listing.title}`}
                src={heroPhotoSrc}
              />
            ) : (
              <div className="buyer-detail-photo-empty">
                <ImageIcon aria-hidden="true" className="size-7" />
                <span>No listing photos</span>
              </div>
            )}
          </div>
          <div aria-hidden="true" className="buyer-woodbu-photo-shadow" />

          {activePhotos.length > 1 ? (
            <div aria-label="Listing photos" className="buyer-woodbu-swatches" role="group">
              {activePhotos.map((src, idx) => {
                const thumbObjectPosition = thumbnailCropObjectPosition(
                  listing.photoThumbnailCrops?.[idx],
                );
                return (
                  <button
                    aria-label={`View photo ${idx + 1} of ${activePhotos.length}`}
                    aria-pressed={idx === safePhotoIndex}
                    className={
                      idx === safePhotoIndex
                        ? "buyer-woodbu-swatch is-active"
                        : "buyer-woodbu-swatch"
                    }
                    key={`${src}-${idx}`}
                    onClick={() => selectPhoto(idx)}
                    type="button"
                  >
                    <img
                      alt=""
                      src={src}
                      style={
                        thumbObjectPosition
                          ? { objectPosition: thumbObjectPosition }
                          : undefined
                      }
                    />
                  </button>
                );
              })}
              <span className="buyer-woodbu-swatch-label">
                Photo {safePhotoIndex + 1} of {activePhotos.length}
              </span>
            </div>
          ) : null}
        </div>

        {/* Editorial callout notes beside the photo */}
        <div className="buyer-woodbu-callouts">
          <div className="buyer-woodbu-callout-item">
            <span className="buyer-woodbu-callout-line" aria-hidden="true" />
            <div>
              <small>Overview</small>
              <p>{listing.description}</p>
            </div>
          </div>

          {trimmedDisclosure ? (
            <div className="buyer-woodbu-callout-item">
              <span className="buyer-woodbu-callout-line" aria-hidden="true" />
              <div>
                <small>Condition disclosure</small>
                <p>{trimmedDisclosure}</p>
              </div>
            </div>
          ) : null}

          {trimmedSpecifications ? (
            <div className="buyer-woodbu-callout-item">
              <span className="buyer-woodbu-callout-line" aria-hidden="true" />
              <div>
                <small>Measurements and specifications</small>
                <p>{trimmedSpecifications}</p>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {/* Bottom price + single-item Buy now action + optional Details & Chat */}
      <div className="buyer-woodbu-stage-footer">
        <div className="buyer-woodbu-price-block">
          <span className="buyer-woodbu-price-label">Price</span>
          <strong className="buyer-woodbu-price-value">
            {formatRupiah(listing.priceIdr)}
          </strong>
        </div>

        <div className="buyer-woodbu-actions">
          <button
            className="buyer-list-buy-btn"
            disabled={submittingOrder || swapping}
            onClick={() =>
              needsOnboarding ? onOpenProfile() : onStartBuy(listing)
            }
            type="button"
          >
            <span aria-hidden="true" className="jl-woodbu-sweep" />
            <span className="buyer-list-buy-label">
              {needsOnboarding ? "Complete profile to buy" : "Buy now"}
            </span>
            <span aria-hidden="true" className="buyer-list-buy-arrow">
              <ArrowRight className="size-4" />
            </span>
          </button>

          {onOpenDetails ? (
            <button
              className="buyer-list-details-btn"
              disabled={swapping}
              onClick={() => onOpenDetails(listing)}
              type="button"
            >
              <MessageCircle aria-hidden="true" className="size-4" />
              <span>Details &amp; Chat</span>
            </button>
          ) : null}
        </div>
      </div>

      {checkoutError ? (
        <p className="seller-feedback-error" role="alert">
          {checkoutError}
        </p>
      ) : null}
    </div>
  );
}
