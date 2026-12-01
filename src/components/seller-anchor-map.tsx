import { useEffect, useRef, useState } from "react";
import { LocateFixed, MapPin, Search } from "lucide-react";
import "maplibre-gl/dist/maplibre-gl.css";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import type {
  GeoJSONSource,
  Map as MapLibreMap,
  Marker as MapLibreMarker,
  StyleSpecification,
} from "maplibre-gl";
import type { FeatureCollection } from "geojson";

import { circleRing, type MapPoint } from "@/map-points";

const DEFAULT_CENTER: MapPoint = { lat: -6.9175, lng: 107.6191 };
const PUBLIC_AREA_SOURCE_ID = "seller-public-area";
const PUBLIC_AREA_FILL_ID = "seller-public-area-fill";
const PUBLIC_AREA_LINE_ID = "seller-public-area-line";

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

function createPublicAreaGeoJson(center: MapPoint | null): FeatureCollection {
  if (!center) {
    return { type: "FeatureCollection", features: [] };
  }
  const ring = circleRing(center, 0.4, 64).map(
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

function createPinElement(kind: "home" | "public") {
  const el = document.createElement("div");
  el.className =
    kind === "home" ? "seller-anchor-pin seller-anchor-pin-home" : "seller-anchor-pin seller-anchor-pin-public";
  el.setAttribute(
    "aria-label",
    kind === "home" ? "Pin Home Anchor privat" : "Area lokasi publik untuk Buyer",
  );
  el.innerHTML =
    kind === "home"
      ? `<span class="seller-anchor-pin-dot"></span><span class="seller-anchor-pin-label">Home Anchor</span>`
      : `<span class="seller-anchor-pin-dot"></span><span class="seller-anchor-pin-label">Area Publik</span>`;
  return el;
}

type SellerAnchorMapProps = {
  homeAnchor: MapPoint | null;
  publicLocation: MapPoint | null;
  onPickLocation: (point: MapPoint) => void;
  onSearchSelect: (point: MapPoint, address: string) => void;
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

export function SellerAnchorMap({
  homeAnchor,
  publicLocation,
  onPickLocation,
  onSearchSelect,
}: SellerAnchorMapProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [resultsOpen, setResultsOpen] = useState(false);
  const searchAbortRef = useRef<AbortController | null>(null);
  const skipNextSearchRef = useRef(false);

  useEffect(() => {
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
        setSearchError("Pencarian alamat gagal. Klik langsung di peta sebagai gantinya.");
        setResultsOpen(true);
      } finally {
        window.clearTimeout(timeout);
        if (searchAbortRef.current === controller) setSearching(false);
      }
    }, SEARCH_DEBOUNCE_MS);

    return () => window.clearTimeout(debounce);
  }, [searchQuery]);

  useEffect(() => () => searchAbortRef.current?.abort(), []);

  function selectSearchResult(result: SearchResult) {
    skipNextSearchRef.current = true;
    setSearchQuery(result.label);
    setSearchResults([]);
    setResultsOpen(false);
    setSearchError(null);
    mapRef.current?.flyTo({ center: [result.point.lng, result.point.lat], zoom: 16 });
    onSearchSelect(result.point, result.label);
  }
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const maplibreRef = useRef<typeof import("maplibre-gl") | null>(null);
  const homeMarkerRef = useRef<MapLibreMarker | null>(null);
  const publicMarkerRef = useRef<MapLibreMarker | null>(null);
  const onPickRef = useRef(onPickLocation);
  onPickRef.current = onPickLocation;

  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);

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

        const initial = homeAnchor ?? DEFAULT_CENTER;
        map = new maplibre.Map({
          container,
          style: OSM_RASTER_STYLE,
          center: [initial.lng, initial.lat],
          zoom: homeAnchor ? 15 : 13,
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
          if (!map.getSource(PUBLIC_AREA_SOURCE_ID)) {
            map.addSource(PUBLIC_AREA_SOURCE_ID, {
              type: "geojson",
              data: createPublicAreaGeoJson(publicLocation),
            });
            map.addLayer({
              id: PUBLIC_AREA_FILL_ID,
              type: "fill",
              source: PUBLIC_AREA_SOURCE_ID,
              paint: {
                "fill-color": "#173c2b",
                "fill-opacity": 0.12,
              },
            });
            map.addLayer({
              id: PUBLIC_AREA_LINE_ID,
              type: "line",
              source: PUBLIC_AREA_SOURCE_ID,
              paint: {
                "line-color": "#173c2b",
                "line-width": 1.5,
                "line-dasharray": [3, 2],
              },
            });
          }
          setMapReady(true);
        });

        map.on("click", (event) => {
          setResultsOpen(false);
          onPickRef.current({
            lat: Number(event.lngLat.lat.toFixed(6)),
            lng: Number(event.lngLat.lng.toFixed(6)),
          });
        });

        resizeObserver = new ResizeObserver(() => {
          map?.resize();
        });
        resizeObserver.observe(container);
      } catch {
        if (!cancelled) {
          setMapError(
            "Peta interaktif tidak dapat dimuat di browser ini. Anda tetap dapat memasukkan koordinat atau alamat manual di panel bawah.",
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
      publicMarkerRef.current?.remove();
      publicMarkerRef.current = null;
      map?.remove();
      mapRef.current = null;
      maplibreRef.current = null;
    };
    // Initialize map once on mount; pin updates sync in separate effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const maplibre = maplibreRef.current;
    if (!map || !maplibre || !mapReady) return;

    if (homeAnchor) {
      if (!homeMarkerRef.current) {
        const marker = new maplibre.Marker({
          element: createPinElement("home"),
          anchor: "bottom",
          draggable: true,
        })
          .setLngLat([homeAnchor.lng, homeAnchor.lat])
          .addTo(map);
        marker.on("dragend", () => {
          const pos = marker.getLngLat();
          onPickRef.current({
            lat: Number(pos.lat.toFixed(6)),
            lng: Number(pos.lng.toFixed(6)),
          });
        });
        homeMarkerRef.current = marker;
      } else {
        homeMarkerRef.current.setLngLat([homeAnchor.lng, homeAnchor.lat]);
      }
    } else if (homeMarkerRef.current) {
      homeMarkerRef.current.remove();
      homeMarkerRef.current = null;
    }

    const areaSource = map.getSource(PUBLIC_AREA_SOURCE_ID) as GeoJSONSource | undefined;
    areaSource?.setData(createPublicAreaGeoJson(publicLocation));

    if (publicLocation) {
      if (!publicMarkerRef.current) {
        publicMarkerRef.current = new maplibre.Marker({
          element: createPinElement("public"),
          anchor: "bottom",
        })
          .setLngLat([publicLocation.lng, publicLocation.lat])
          .addTo(map);
      } else {
        publicMarkerRef.current.setLngLat([publicLocation.lng, publicLocation.lat]);
      }
    } else if (publicMarkerRef.current) {
      publicMarkerRef.current.remove();
      publicMarkerRef.current = null;
    }
  }, [homeAnchor, publicLocation, mapReady]);

  function useCurrentDeviceLocation() {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setMapError("Browser tidak mendukung geolokasi perangkat. Silakan klik langsung di peta.");
      return;
    }
    setLocating(true);
    setMapError(null);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const point: MapPoint = {
          lat: Number(position.coords.latitude.toFixed(6)),
          lng: Number(position.coords.longitude.toFixed(6)),
        };
        mapRef.current?.flyTo({ center: [point.lng, point.lat], zoom: 16 });
        onPickRef.current(point);
        setLocating(false);
      },
      () => {
        setMapError("Izin lokasi perangkat tidak tersedia. Silakan klik langsung pada peta.");
        setLocating(false);
      },
      { enableHighAccuracy: false, timeout: 8000 },
    );
  }

  return (
    <section aria-label="Peta Home Anchor Seller" className="seller-map-section">
      <div className="seller-map-stage">
        <div className="seller-map-canvas" ref={containerRef} />
        <div className="seller-map-overlay-top">
          <div className="seller-map-search" role="search">
            <Search aria-hidden="true" className="seller-map-search-icon" />
            <input
              aria-autocomplete="list"
              aria-controls="seller-map-search-results"
              aria-expanded={resultsOpen && (searchResults.length > 0 || searchError !== null)}
              aria-label="Cari alamat atau tempat"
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
              placeholder="Cari jalan, tempat, atau kelurahan…"
              role="combobox"
              type="search"
              value={searchQuery}
            />
            {searching ? <span className="seller-map-search-status">Mencari…</span> : null}
            {resultsOpen && (searchResults.length > 0 || searchError) ? (
              <ul className="seller-map-search-results" id="seller-map-search-results" role="listbox">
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
          <button
            className="seller-map-locate-btn"
            disabled={locating}
            onClick={useCurrentDeviceLocation}
            type="button"
          >
            <LocateFixed aria-hidden="true" className="seller-map-search-icon" />
            {locating ? "Mencari…" : "Lokasi saya"}
          </button>
        </div>
        <span className="seller-map-hint">
          {homeAnchor
            ? "Klik peta atau geser pin untuk memindahkan Home Anchor"
            : "Cari alamat atau klik peta untuk menaruh pin Home Anchor (privat)"}
        </span>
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
    </section>
  );
}
