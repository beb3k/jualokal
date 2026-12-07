import { useEffect, useRef, useState } from "react";
import "maplibre-gl/dist/maplibre-gl.css";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import type {
  GeoJSONSource,
  Map as MapLibreMap,
  Marker as MapLibreMarker,
  StyleSpecification,
} from "maplibre-gl";
import type { FeatureCollection } from "geojson";

import {
  BUYER_DISCOVERY_RADIUS_KM,
  type SellerMapGroup,
} from "@/buyer-domain";
import { circleRing, type MapPoint } from "@/map-points";

const RADIUS_SOURCE_ID = "buyer-discovery-radius";
const RADIUS_FILL_ID = "buyer-discovery-radius-fill";
const RADIUS_LINE_ID = "buyer-discovery-radius-line";

const OSM_RASTER_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    osm: {
      type: "raster",
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      attribution: "© OpenStreetMap contributors",
      maxzoom: 19,
    },
  },
  layers: [
    {
      id: "osm-tiles",
      type: "raster",
      source: "osm",
    },
  ],
};

function createRadiusGeoJson(center: MapPoint): FeatureCollection {
  const ring = circleRing(center, BUYER_DISCOVERY_RADIUS_KM, 96).map(
    (point) => [point.lng, point.lat] as [number, number],
  );
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {},
        geometry: {
          type: "Polygon",
          coordinates: [ring],
        },
      },
    ],
  };
}

function createCenterPinElement() {
  const el = document.createElement("div");
  el.className = "buyer-center-pin";
  el.setAttribute("aria-label", "Browsing location (Me)");
  el.innerHTML = `<span class="buyer-center-pin-dot"></span><span class="buyer-center-pin-label">Me</span>`;
  return el;
}

type BuyerDiscoveryMapProps = {
  searchCenter: MapPoint;
  sellerGroups: SellerMapGroup[];
  totalListingsCount: number;
  selectedSellerId: string | null;
  onSelectSeller: (sellerId: string) => void;
};

export function BuyerDiscoveryMap({
  searchCenter,
  sellerGroups,
  totalListingsCount,
  selectedSellerId,
  onSelectSeller,
}: BuyerDiscoveryMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const maplibreRef = useRef<typeof import("maplibre-gl") | null>(null);
  const centerMarkerRef = useRef<MapLibreMarker | null>(null);
  const sellerMarkersRef = useRef<MapLibreMarker[]>([]);
  const onSelectSellerRef = useRef(onSelectSeller);
  onSelectSellerRef.current = onSelectSeller;

  const [mapReady, setMapReady] = useState(false);
  const [mapAttempt, setMapAttempt] = useState(0);
  const [mapError, setMapError] = useState<string | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let cancelled = false;
    let map: MapLibreMap | null = null;
    let resizeObserver: ResizeObserver | null = null;

    async function initMap() {
      try {
        const maplibre = await import("maplibre-gl");
        if (cancelled || !container) return;
        maplibreRef.current = maplibre;
        maplibre.setWorkerUrl(maplibreWorkerUrl);

        map = new maplibre.Map({
          container,
          style: OSM_RASTER_STYLE,
          center: [searchCenter.lng, searchCenter.lat],
          zoom: 11.4,
          minZoom: 5,
          maxZoom: 18,
          dragRotate: false,
          pitchWithRotate: false,
          touchPitch: false,
        });
        mapRef.current = map;

        map.addControl(
          new maplibre.NavigationControl({ showCompass: false }),
          "top-right",
        );

        map.on("load", () => {
          if (cancelled || !map) return;
          if (!map.getSource(RADIUS_SOURCE_ID)) {
            map.addSource(RADIUS_SOURCE_ID, {
              type: "geojson",
              data: createRadiusGeoJson(searchCenter),
            });
            map.addLayer({
              id: RADIUS_FILL_ID,
              type: "fill",
              source: RADIUS_SOURCE_ID,
              paint: {
                "fill-color": "#173c2b",
                "fill-opacity": 0.08,
              },
            });
            map.addLayer({
              id: RADIUS_LINE_ID,
              type: "line",
              source: RADIUS_SOURCE_ID,
              paint: {
                "line-color": "#173c2b",
                "line-width": 1.75,
                "line-dasharray": [4, 3],
              },
            });
          }
          setMapReady(true);
        });

        resizeObserver = new ResizeObserver(() => {
          map?.resize();
        });
        resizeObserver.observe(container);
      } catch {
        if (!cancelled) {
          setMapError(
            "The map could not load. You can still browse the list.",
          );
        }
      }
    }

    void initMap();

    return () => {
      cancelled = true;
      resizeObserver?.disconnect();
      centerMarkerRef.current?.remove();
      centerMarkerRef.current = null;
      for (const marker of sellerMarkersRef.current) marker.remove();
      sellerMarkersRef.current = [];
      map?.remove();
      mapRef.current = null;
      maplibreRef.current = null;
    };
    // Keep the map instance across filter and location changes. Only retry creates a new instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapAttempt]);

  useEffect(() => {
    const map = mapRef.current;
    const maplibre = maplibreRef.current;
    if (!map || !maplibre || !mapReady) return;

    const radiusSource = map.getSource(RADIUS_SOURCE_ID) as GeoJSONSource | undefined;
    map.jumpTo({ center: [searchCenter.lng, searchCenter.lat] });
    radiusSource?.setData(createRadiusGeoJson(searchCenter));

    if (!centerMarkerRef.current) {
      centerMarkerRef.current = new maplibre.Marker({
        element: createCenterPinElement(),
        anchor: "bottom",
      })
        .setLngLat([searchCenter.lng, searchCenter.lat])
        .addTo(map);
    } else {
      centerMarkerRef.current.setLngLat([searchCenter.lng, searchCenter.lat]);
    }
  }, [searchCenter, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    const maplibre = maplibreRef.current;
    if (!map || !maplibre || !mapReady) return;

    for (const marker of sellerMarkersRef.current) {
      marker.remove();
    }
    sellerMarkersRef.current = [];

    for (const group of sellerGroups) {
      const button = document.createElement("button");
      button.type = "button";
      button.className =
        group.sellerId === selectedSellerId
          ? "buyer-seller-pin is-selected"
          : "buyer-seller-pin";
      button.setAttribute(
        "aria-label",
        `Seller ${group.sellerPublicIdentity}, ${group.listings.length} active listings, ${group.distanceBand}`,
      );
      button.textContent = group.sellerPublicIdentity;
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        onSelectSellerRef.current(group.sellerId);
      });

      const marker = new maplibre.Marker({
        element: button,
        anchor: "bottom",
      })
        .setLngLat([group.publicLocation.lng, group.publicLocation.lat])
        .addTo(map);

      sellerMarkersRef.current.push(marker);
    }
  }, [sellerGroups, selectedSellerId, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !selectedSellerId) return;
    const target = sellerGroups.find((group) => group.sellerId === selectedSellerId);
    if (!target) return;
    map.easeTo({
      center: [target.publicLocation.lng, target.publicLocation.lat],
      duration: 380,
    });
  }, [selectedSellerId, sellerGroups, mapReady]);

  return (
    <section aria-label="Nearby sellers map" className="seller-map-section">
      <div className="seller-map-stage">
        <div className="seller-map-canvas" ref={containerRef} />
        <span className="seller-map-hint">
          Within {BUYER_DISCOVERY_RADIUS_KM} km · {sellerGroups.length} sellers · {totalListingsCount} listings
        </span>

        {!mapReady && !mapError ? (
          <div className="seller-map-loading" role="status">
            Loading map…
          </div>
        ) : null}
        {mapError ? (
          <div className="seller-map-error" role="alert">
            {mapError}
            <button className="button button-outline" type="button" onClick={() => {
              setMapError(null);
              setMapReady(false);
              setMapAttempt(attempt => attempt + 1);
            }}>Retry map</button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
