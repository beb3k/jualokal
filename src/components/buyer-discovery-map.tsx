import { LocateFixed } from "@/components/ui/animated-icons";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import {
  BUYER_DISCOVERY_RADIUS_KM,
  type SellerMapGroup,
} from "@/buyer-domain";
import { JualokalMap, type JualokalMapMarker } from "@/components/jualokal-map";
import { BUYER_MAP_ZOOM_STORAGE_KEY, JAKARTA_CENTER } from "@/lib/map-engine";
import type { MapPoint } from "@/map-points";

type BuyerDiscoveryMapProps = {
  searchCenter: MapPoint | null;
  sellerGroups: SellerMapGroup[];
  totalListingsCount: number;
  selectedSellerId: string | null;
  locating?: boolean;
  onRequestLocation?: () => void;
  onSelectSeller: (sellerId: string) => void;
  overlay?: ReactNode;
  overlayFullHeight?: boolean;
};

function getInitials(name: string): string {
  return (
    name
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0])
      .join("")
      .toUpperCase() || "S"
  );
}

export function BuyerDiscoveryMap({
  searchCenter,
  sellerGroups,
  totalListingsCount,
  selectedSellerId,
  locating = false,
  onRequestLocation,
  onSelectSeller,
  overlay,
  overlayFullHeight = false,
}: BuyerDiscoveryMapProps) {
  const onSelectSellerRef = useRef(onSelectSeller);
  onSelectSellerRef.current = onSelectSeller;

  const [flyToTarget, setFlyToTarget] = useState<{
    point: MapPoint;
    zoom?: number;
    seq: number;
  } | null>(null);

  useEffect(() => {
    if (!selectedSellerId) return;
    const target = sellerGroups.find((group) => group.sellerId === selectedSellerId);
    if (!target) return;
    setFlyToTarget((prev) => ({
      point: target.publicLocation,
      seq: (prev?.seq ?? 0) + 1,
    }));
  }, [selectedSellerId, sellerGroups]);

  const markers = useMemo<JualokalMapMarker[]>(() => {
    if (!searchCenter) return [];

    const list: JualokalMapMarker[] = [
      {
        id: "me-center",
        point: searchCenter,
        kind: "me",
        label: "Me",
        ariaLabel: "Browsing location (Me)",
      },
    ];

    for (const group of sellerGroups) {
      list.push({
        id: `seller-${group.sellerId}`,
        point: group.publicLocation,
        kind: "seller-area",
        initials: getInitials(group.sellerPublicIdentity),
        count: group.listings.length,
        label: group.sellerPublicIdentity,
        selected: group.sellerId === selectedSellerId,
        ariaLabel: `Seller ${group.sellerPublicIdentity}, ${group.listings.length} active listings, ${group.distanceBand}`,
        onClick: () => onSelectSellerRef.current(group.sellerId),
      });
    }

    return list;
  }, [searchCenter, sellerGroups, selectedSellerId]);

  const mapCenter = searchCenter ?? JAKARTA_CENTER;
  const mapZoom = searchCenter ? 11.6 : 11;

  return (
    <section
      aria-label="Nearby sellers map"
      className="seller-map-section buyer-discovery-map-section"
    >
      <div
        className={
          overlayFullHeight
            ? "seller-map-stage buyer-discovery-map-stage buyer-discovery-map-stage--detail-open"
            : "seller-map-stage buyer-discovery-map-stage"
        }
      >
        <JualokalMap
          center={mapCenter}
          flyToTarget={flyToTarget}
          markers={markers}
          radiusCircle={
            searchCenter
              ? {
                  center: searchCenter,
                  radiusKm: BUYER_DISCOVERY_RADIUS_KM,
                  fillColor: "#173c2b",
                  lineColor: "#173c2b",
                }
              : null
          }
          recenterPoint={mapCenter}
          recenterZoom={mapZoom}
          zoom={mapZoom}
          zoomStorageKey={BUYER_MAP_ZOOM_STORAGE_KEY}
        >
          {searchCenter ? (
            <span className="jl-map-top-pill">
              Within {BUYER_DISCOVERY_RADIUS_KM} km · {sellerGroups.length} sellers ·{" "}
              {totalListingsCount} listings
            </span>
          ) : (
            <div className="jl-map-location-prompt" role="status">
              <p>
                <strong>Allow location to browse within {BUYER_DISCOVERY_RADIUS_KM} km</strong>
                <span>Preview centered on Jakarta. No nearby listings load until location is shared.</span>
              </p>
              {onRequestLocation ? (
                <button
                  className="jl-map-prompt-btn"
                  disabled={locating}
                  onClick={onRequestLocation}
                  type="button"
                >
                  <LocateFixed aria-hidden="true" className="size-4" />
                  <span>{locating ? "Locating…" : "Use my location"}</span>
                </button>
              ) : null}
            </div>
          )}
        </JualokalMap>

        {overlay ? (
          <div
            className={
              overlayFullHeight
                ? "buyer-map-overlay-layer buyer-map-overlay-layer--full-height"
                : "buyer-map-overlay-layer"
            }
          >
            {overlay}
          </div>
        ) : null}
      </div>
    </section>
  );
}
