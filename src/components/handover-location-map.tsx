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

import { COD_HANDOVER_MAX_RADIUS_KM } from "@/buyer-domain";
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
  url.searchParams.set("accept-language", "id,en");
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
  if (kind === "home") {
    el.className = "seller-anchor-pin seller-anchor-pin-public";
    el.innerHTML = `<span class="seller-anchor-pin-dot"></span><span>Home Anchor (Anda)</span>`;
    return el;
  }
  if (kind === "cod-invalid") {
    el.className = "seller-anchor-pin handover-pin-invalid";
    el.innerHTML = `<span class="seller-anchor-pin-dot"></span><span>Di luar ${COD_HANDOVER_MAX_RADIUS_KM} km</span>`;
    return el;
  }
  el.className = "seller-anchor-pin seller-anchor-pin-home";
  el.innerHTML = `<span class="seller-anchor-pin-dot"></span><span>Titik COD</span>`;
  return el;
}

type HandoverLocationMapProps =
  | {
      mode: "seller-picker";
      homeAnchor: MapPoint;
      handoverPoint: MapPoint | null;
      outOfBounds: boolean;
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

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const maplibreRef = useRef<typeof import("maplibre-gl") | null>(null);
  const homeMarkerRef = useRef<MapLibreMarker | null>(null);
  const codMarkerRef = useRef<MapLibreMarker | null>(null);

  const onPickRef = useRef(isPicker ? props.onPickPoint : undefined);
  onPickRef.current = isPicker ? props.onPickPoint : undefined;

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
        if (results.length === 0) setSearchError("Tempat tidak ditemukan. Coba kata kunci lain.");
      } catch {
        if (searchAbortRef.current !== controller) return;
        setSearchResults([]);
        setSearchError("Pencarian alamat gagal. Klik langsung di peta untuk memilih titik COD.");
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
          zoom: isPicker ? 13.5 : 15,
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
          setMapError("Peta titik COD tidak dapat dimuat di browser ini.");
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

    codMarkerRef.current?.remove();
    codMarkerRef.current = null;

    if (handoverPoint) {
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
  }, [isPicker, homeAnchor, handoverPoint, outOfBounds, mapReady]);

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
                aria-label="Cari titik pertemuan COD"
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
                placeholder="Cari kafe, minimarket, atau titik COD…"
                role="combobox"
                type="search"
                value={searchQuery}
              />
              {searching ? <span className="seller-map-search-status">Mencari…</span> : null}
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
            Batas COD maks {COD_HANDOVER_MAX_RADIUS_KM} km dari Home Anchor · Klik peta atau cari tempat publik
          </span>
        </>
      ) : (
        <span className="seller-map-hint">Lokasi Titik COD yang dijadwalkan Seller</span>
      )}

      {!mapReady && !mapError ? (
        <div className="seller-map-loading" role="status">
          Memuat peta OpenStreetMap…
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
