import { useEffect, useRef, useState } from "react";
import { MapPin, Search } from "lucide-react";
import "maplibre-gl/dist/maplibre-gl.css";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import type {
  GeoJSONSource,
  Map as MapLibreMap,
  Marker as MapLibreMarker,
  StyleSpecification,
} from "maplibre-gl";
import type { FeatureCollection } from "geojson";

import { COD_HANDOVER_MAX_RADIUS_KM, formatDistanceKm } from "@/buyer-domain";
import type { PublicHandoverPlace } from "@/handover-places";
import { circleRing, type MapPoint } from "@/map-points";

const COD_RADIUS_SOURCE_ID = "seller-cod-radius-2km";
const COD_RADIUS_FILL_ID = "seller-cod-radius-2km-fill";
const COD_RADIUS_LINE_ID = "seller-cod-radius-2km-line";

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

type SearchResult = { id: string; label: string; point: MapPoint };

const SEARCH_DEBOUNCE_MS = 600;
const SEARCH_TIMEOUT_MS = 6_000;

async function searchNominatim(query: string, signal: AbortSignal): Promise<SearchResult[]> {
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("countrycodes", "id");
  url.searchParams.set("limit", "6");
  url.searchParams.set("accept-language", "en,id");
  url.searchParams.set("q", query);

  const response = await fetch(url.toString(), {
    signal,
    headers: { Accept: "application/json" },
  });
  if (!response.ok) throw new Error(`Search failed (${response.status})`);
  const payload = (await response.json()) as unknown;
  if (!Array.isArray(payload)) return [];

  const results: SearchResult[] = [];
  for (const entry of payload) {
    if (typeof entry !== "object" || entry === null) continue;
    const row = entry as Record<string, unknown>;
    const lat = Number(row.lat);
    const lng = Number(row.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || typeof row.display_name !== "string") {
      continue;
    }
    results.push({
      id: String(row.place_id ?? `${lat},${lng}`),
      label: row.display_name,
      point: { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) },
    });
  }
  return results;
}

function createCodRadiusGeoJson(center: MapPoint | null): FeatureCollection {
  if (!center) return { type: "FeatureCollection", features: [] };
  const ring = circleRing(center, COD_HANDOVER_MAX_RADIUS_KM, 96).map(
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

function createPinElement(kind: "home" | "cod-valid" | "cod-invalid" | "cod-readonly") {
  const el = document.createElement("div");
  const dot = document.createElement("span");
  dot.className = "seller-anchor-pin-dot";
  const label = document.createElement("span");

  if (kind === "home") {
    el.className = "seller-anchor-pin seller-anchor-pin-public";
    label.textContent = "Home Anchor (private)";
  } else if (kind === "cod-invalid") {
    el.className = "seller-anchor-pin handover-pin-invalid";
    label.textContent = `Outside ${COD_HANDOVER_MAX_RADIUS_KM} km limit`;
  } else if (kind === "cod-valid") {
    el.className = "seller-anchor-pin seller-anchor-pin-home";
    label.textContent = "Custom Handover Point";
  } else {
    el.className = "seller-anchor-pin seller-anchor-pin-home";
    label.textContent = "Handover Point";
  }

  el.append(dot, label);
  return el;
}

function createPublicPlaceMarkerElement(
  place: PublicHandoverPlace,
  isSelected: boolean,
  onSelect: () => void,
) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = isSelected ? "handover-place-pin is-selected" : "handover-place-pin";
  button.dataset.placeId = place.id;
  button.setAttribute("aria-pressed", String(isSelected));
  button.setAttribute(
    "aria-label",
    `Map place: ${place.name} (${place.categoryLabel}, ${formatDistanceKm(place.distanceKm)})`,
  );

  const dot = document.createElement("span");
  dot.className = "handover-place-pin-dot";

  const label = document.createElement("span");
  label.className = "handover-place-pin-label";
  label.textContent = isSelected ? `Selected: ${place.name}` : place.name;

  button.append(dot, label);
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    onSelect();
  });
  return button;
}

type HandoverLocationMapProps =
  | {
      mode: "seller-picker";
      homeAnchor: MapPoint;
      handoverPoint: MapPoint | null;
      outOfBounds: boolean;
      publicPlaces?: PublicHandoverPlace[];
      selectedPlaceId?: string | null;
      onSelectPublicPlace?: (place: PublicHandoverPlace) => void;
      onPickPoint: (point: MapPoint) => void;
      onSearchSelect: (point: MapPoint, address: string) => void;
    }
  | {
      mode: "buyer-view";
      handoverPoint: MapPoint;
    };

export function HandoverLocationMap(props: HandoverLocationMapProps) {
  const isPicker = props.mode === "seller-picker";
  const initialCenter = isPicker ? props.homeAnchor : props.handoverPoint;
  const homeAnchor = isPicker ? props.homeAnchor : null;
  const handoverPoint = props.handoverPoint;
  const outOfBounds = isPicker ? props.outOfBounds : false;
  const publicPlaces = isPicker ? (props.publicPlaces ?? []) : [];
  const selectedPlaceId = isPicker ? (props.selectedPlaceId ?? null) : null;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const maplibreRef = useRef<typeof import("maplibre-gl") | null>(null);
  const homeMarkerRef = useRef<MapLibreMarker | null>(null);
  const codMarkerRef = useRef<MapLibreMarker | null>(null);
  const placeMarkersRef = useRef<MapLibreMarker[]>([]);

  const onPickRef = useRef(isPicker ? props.onPickPoint : undefined);
  onPickRef.current = isPicker ? props.onPickPoint : undefined;

  const onSelectPublicPlaceRef = useRef(isPicker ? props.onSelectPublicPlace : undefined);
  onSelectPublicPlaceRef.current = isPicker ? props.onSelectPublicPlace : undefined;

  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [resultsOpen, setResultsOpen] = useState(false);
  const searchAbortRef = useRef<AbortController | null>(null);
  const skipNextSearchRef = useRef(false);

  useEffect(() => {
    if (!isPicker) return;
    if (skipNextSearchRef.current) {
      skipNextSearchRef.current = false;
      return;
    }
    const query = searchQuery.trim();
    if (query.length < 3) {
      searchAbortRef.current?.abort();
      setSearchResults([]);
      setSearching(false);
      setSearchError(null);
      return;
    }

    const debounce = window.setTimeout(async () => {
      searchAbortRef.current?.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;
      const timeout = window.setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS);
      setSearching(true);
      setSearchError(null);
      try {
        const results = await searchNominatim(query, controller.signal);
        if (searchAbortRef.current !== controller) return;
        setSearchResults(results);
        setResultsOpen(true);
        if (results.length === 0) {
          setSearchError("No places found. Try a different search term or click on the map.");
        }
      } catch {
        if (searchAbortRef.current !== controller) return;
        setSearchResults([]);
        setSearchError("Place search failed. Click directly on the map to place a custom pin.");
        setResultsOpen(true);
      } finally {
        window.clearTimeout(timeout);
        if (searchAbortRef.current === controller) setSearching(false);
      }
    }, SEARCH_DEBOUNCE_MS);

    return () => window.clearTimeout(debounce);
  }, [isPicker, searchQuery]);

  useEffect(() => () => searchAbortRef.current?.abort(), []);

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
          center: [initialCenter.lng, initialCenter.lat],
          zoom: isPicker ? 12.8 : 15,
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
          if (isPicker && homeAnchor && !map.getSource(COD_RADIUS_SOURCE_ID)) {
            map.addSource(COD_RADIUS_SOURCE_ID, {
              type: "geojson",
              data: createCodRadiusGeoJson(homeAnchor),
            });
            map.addLayer({
              id: COD_RADIUS_FILL_ID,
              type: "fill",
              source: COD_RADIUS_SOURCE_ID,
              paint: {
                "fill-color": "#173c2b",
                "fill-opacity": 0.1,
              },
            });
            map.addLayer({
              id: COD_RADIUS_LINE_ID,
              type: "line",
              source: COD_RADIUS_SOURCE_ID,
              paint: {
                "line-color": "#173c2b",
                "line-width": 2,
                "line-dasharray": [4, 2],
              },
            });
          }
          setMapReady(true);
        });

        if (isPicker) {
          map.on("click", (event) => {
            setResultsOpen(false);
            onPickRef.current?.({
              lat: Number(event.lngLat.lat.toFixed(6)),
              lng: Number(event.lngLat.lng.toFixed(6)),
            });
          });
        }

        resizeObserver = new ResizeObserver(() => {
          map?.resize();
        });
        resizeObserver.observe(container);
      } catch {
        if (!cancelled) {
          setMapError(
            "Interactive map could not load in this browser. You can still select a nearby public place or drop a custom pin in the panel.",
          );
        }
      }
    }

    void initMap();

    return () => {
      cancelled = true;
      resizeObserver?.disconnect();
      homeMarkerRef.current?.remove();
      homeMarkerRef.current = null;
      codMarkerRef.current?.remove();
      codMarkerRef.current = null;
      for (const marker of placeMarkersRef.current) marker.remove();
      placeMarkersRef.current = [];
      map?.remove();
      mapRef.current = null;
      maplibreRef.current = null;
    };
    // Initialize map once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const maplibre = maplibreRef.current;
    if (!map || !maplibre || !mapReady) return;

    if (isPicker && homeAnchor) {
      const source = map.getSource(COD_RADIUS_SOURCE_ID) as GeoJSONSource | undefined;
      source?.setData(createCodRadiusGeoJson(homeAnchor));
      if (!homeMarkerRef.current) {
        homeMarkerRef.current = new maplibre.Marker({
          element: createPinElement("home"),
          anchor: "bottom",
        })
          .setLngLat([homeAnchor.lng, homeAnchor.lat])
          .addTo(map);
      } else {
        homeMarkerRef.current.setLngLat([homeAnchor.lng, homeAnchor.lat]);
      }
    }

    for (const marker of placeMarkersRef.current) marker.remove();
    placeMarkersRef.current = [];

    let selectedPlaceOnMap: PublicHandoverPlace | null = null;
    if (isPicker && publicPlaces.length > 0) {
      for (const place of publicPlaces) {
        const isSelected = place.id === selectedPlaceId;
        if (isSelected) selectedPlaceOnMap = place;
        const element = createPublicPlaceMarkerElement(place, isSelected, () => {
          setResultsOpen(false);
          onSelectPublicPlaceRef.current?.(place);
        });
        const marker = new maplibre.Marker({
          element,
          anchor: "bottom",
        })
          .setLngLat([place.point.lng, place.point.lat])
          .addTo(map);
        placeMarkersRef.current.push(marker);
      }
    }

    codMarkerRef.current?.remove();
    codMarkerRef.current = null;

    if (handoverPoint && !selectedPlaceOnMap) {
      const pinKind = isPicker
        ? outOfBounds
          ? "cod-invalid"
          : "cod-valid"
        : "cod-readonly";
      const marker = new maplibre.Marker({
        element: createPinElement(pinKind),
        anchor: "bottom",
        draggable: isPicker,
      })
        .setLngLat([handoverPoint.lng, handoverPoint.lat])
        .addTo(map);

      if (isPicker) {
        marker.on("dragend", () => {
          const pos = marker.getLngLat();
          onPickRef.current?.({
            lat: Number(pos.lat.toFixed(6)),
            lng: Number(pos.lng.toFixed(6)),
          });
        });
      }
      codMarkerRef.current = marker;
    }

    if (isPicker && selectedPlaceOnMap) {
      const target: [number, number] = [selectedPlaceOnMap.point.lng, selectedPlaceOnMap.point.lat];
      if (!map.getBounds().contains(target)) {
        map.easeTo({ center: target, duration: 0 });
      }
    }
  }, [isPicker, homeAnchor, handoverPoint, outOfBounds, publicPlaces, selectedPlaceId, mapReady]);

  function selectSearchResult(result: SearchResult) {
    if (!isPicker) return;
    skipNextSearchRef.current = true;
    setSearchQuery(result.label);
    setSearchResults([]);
    setResultsOpen(false);
    setSearchError(null);
    mapRef.current?.flyTo({ center: [result.point.lng, result.point.lat], zoom: 15 });
    props.onSearchSelect(result.point, result.label);
  }

  return (
    <div
      className={
        isPicker ? "handover-map-stage handover-map-picker" : "handover-map-stage handover-map-viewer"
      }
    >
      <div className="seller-map-canvas" ref={containerRef} />

      {isPicker ? (
        <>
          <div className="seller-map-overlay-top">
            <div className="seller-map-search" role="search">
              <Search aria-hidden="true" className="seller-map-search-icon" />
              <input
                aria-autocomplete="list"
                aria-controls="cod-map-search-results"
                aria-expanded={resultsOpen && (searchResults.length > 0 || searchError !== null)}
                aria-label="Search public Handover Point"
                autoComplete="off"
                className="seller-map-search-input"
                onChange={(event) => setSearchQuery(event.target.value)}
                onFocus={() => setResultsOpen(true)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") setResultsOpen(false);
                  if (event.key === "Enter" && searchResults[0]) {
                    event.preventDefault();
                    selectSearchResult(searchResults[0]);
                  }
                }}
                placeholder="Search cafe, park, convenience store, or landmark…"
                role="combobox"
                type="search"
                value={searchQuery}
              />
              {searching ? <span className="seller-map-search-status">Searching…</span> : null}
              {resultsOpen && (searchResults.length > 0 || searchError) ? (
                <ul className="seller-map-search-results" id="cod-map-search-results" role="listbox">
                  {searchResults.map((result) => (
                    <li aria-selected="false" key={result.id} role="option">
                      <button onClick={() => selectSearchResult(result)} type="button">
                        <MapPin aria-hidden="true" className="seller-map-search-result-icon" />
                        <span>{result.label}</span>
                      </button>
                    </li>
                  ))}
                  {searchError ? <li className="seller-map-search-empty">{searchError}</li> : null}
                </ul>
              ) : null}
            </div>
          </div>

          <span className="seller-map-hint">
            {COD_HANDOVER_MAX_RADIUS_KM} km Seller Convenience Zone · Select a public place or click
            the map for a custom pin
          </span>
        </>
      ) : (
        <span className="seller-map-hint">Scheduled Handover Point</span>
      )}

      {!mapReady && !mapError ? (
        <div className="seller-map-loading" role="status">
          Loading OpenStreetMap…
        </div>
      ) : null}
      {mapError ? (
        <div className="seller-map-error" role="alert">
          {mapError}
        </div>
      ) : null}
    </div>
  );
}
