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

import {
  BUYER_DISCOVERY_RADIUS_KM,
  type NearbyListingItem,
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

function formatCompactPrice(priceIdr: number): string {
  if (priceIdr >= 1_000_000) {
    const jt = priceIdr / 1_000_000;
    return `Rp ${jt % 1 === 0 ? jt.toFixed(0) : jt.toFixed(1).replace(".", ",")}jt`;
  }
  if (priceIdr >= 1_000) {
    return `Rp ${Math.round(priceIdr / 1_000)}rb`;
  }
  return `Rp ${priceIdr}`;
}

function createCenterPinElement() {
  const el = document.createElement("div");
  el.className = "buyer-center-pin";
  el.setAttribute("aria-label", "Pusat pencarian 10 km");
  el.innerHTML = `<span class="buyer-center-pin-dot"></span>`;
  return el;
}

type BuyerDiscoveryMapProps = {
  searchCenter: MapPoint;
  listings: NearbyListingItem[];
  selectedListingId: string | null;
  onChangeCenter: (point: MapPoint, label?: string) => void;
  onSelectListing: (listingId: string) => void;
};

export function BuyerDiscoveryMap({
  searchCenter,
  listings,
  selectedListingId,
  onChangeCenter,
  onSelectListing,
}: BuyerDiscoveryMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const maplibreRef = useRef<typeof import("maplibre-gl") | null>(null);
  const centerMarkerRef = useRef<MapLibreMarker | null>(null);
  const listingMarkersRef = useRef<MapLibreMarker[]>([]);
  const onChangeCenterRef = useRef(onChangeCenter);
  const onSelectListingRef = useRef(onSelectListing);
  onChangeCenterRef.current = onChangeCenter;
  onSelectListingRef.current = onSelectListing;

  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);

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
        setSearchError("Pencarian alamat gagal. Klik langsung di peta untuk geser area.");
        setResultsOpen(true);
      } finally {
        window.clearTimeout(timeout);
        if (searchAbortRef.current === controller) setSearching(false);
      }
    }, SEARCH_DEBOUNCE_MS);

    return () => window.clearTimeout(debounce);
  }, [searchQuery]);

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

        map.on("click", (event) => {
          setResultsOpen(false);
          onChangeCenterRef.current({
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
            "Peta interaktif tidak dapat dimuat di browser ini. Anda tetap dapat melihat daftar barang di panel kanan.",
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
      for (const marker of listingMarkersRef.current) marker.remove();
      listingMarkersRef.current = [];
      map?.remove();
      mapRef.current = null;
      maplibreRef.current = null;
    };
    // Initialize map once; subsequent center & marker changes sync in dedicated effects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const maplibre = maplibreRef.current;
    if (!map || !maplibre || !mapReady) return;

    const radiusSource = map.getSource(RADIUS_SOURCE_ID) as GeoJSONSource | undefined;
    radiusSource?.setData(createRadiusGeoJson(searchCenter));

    if (!centerMarkerRef.current) {
      centerMarkerRef.current = new maplibre.Marker({
        element: createCenterPinElement(),
        anchor: "center",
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

    for (const marker of listingMarkersRef.current) {
      marker.remove();
    }
    listingMarkersRef.current = [];

    for (const item of listings) {
      const button = document.createElement("button");
      button.type = "button";
      button.className =
        item.id === selectedListingId
          ? "buyer-listing-pin is-selected"
          : "buyer-listing-pin";
      button.setAttribute(
        "aria-label",
        `${item.title}, ${formatCompactPrice(item.priceIdr)}, sekitar ${item.distanceKm.toFixed(1)} km`,
      );
      button.textContent = formatCompactPrice(item.priceIdr);
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        setResultsOpen(false);
        onSelectListingRef.current(item.id);
      });

      const marker = new maplibre.Marker({
        element: button,
        anchor: "bottom",
      })
        .setLngLat([item.publicLocation.lng, item.publicLocation.lat])
        .addTo(map);

      listingMarkersRef.current.push(marker);
    }
  }, [listings, selectedListingId, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !selectedListingId) return;
    const target = listings.find((item) => item.id === selectedListingId);
    if (!target) return;
    map.easeTo({
      center: [target.publicLocation.lng, target.publicLocation.lat],
      duration: 380,
    });
  }, [selectedListingId, listings, mapReady]);

  function selectSearchResult(result: SearchResult) {
    skipNextSearchRef.current = true;
    setSearchQuery(result.label);
    setSearchResults([]);
    setResultsOpen(false);
    setSearchError(null);
    mapRef.current?.flyTo({ center: [result.point.lng, result.point.lat], zoom: 12 });
    onChangeCenter(result.point, result.label);
  }

  function useCurrentDeviceLocation() {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setMapError("Browser tidak mendukung deteksi lokasi. Gunakan pencarian alamat atau klik peta.");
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
        mapRef.current?.flyTo({ center: [point.lng, point.lat], zoom: 12 });
        onChangeCenter(point, "Lokasi saat ini");
        setLocating(false);
      },
      () => {
        setMapError("Izin lokasi tidak aktif. Gunakan pencarian alamat atau klik langsung di peta.");
        setLocating(false);
      },
      { enableHighAccuracy: false, timeout: 8000 },
    );
  }

  return (
    <section aria-label="Peta Eksplorasi Buyer 10 km" className="seller-map-section">
      <div className="seller-map-stage">
        <div className="seller-map-canvas" ref={containerRef} />
        <div className="seller-map-overlay-top">
          <div className="seller-map-search" role="search">
            <Search aria-hidden="true" className="seller-map-search-icon" />
            <input
              aria-autocomplete="list"
              aria-controls="buyer-map-search-results"
              aria-expanded={resultsOpen && (searchResults.length > 0 || searchError !== null)}
              aria-label="Cari area atau alamat di sekitar Anda"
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
              placeholder="Cari area, jalan, atau kelurahan…"
              role="combobox"
              type="search"
              value={searchQuery}
            />
            {searching ? <span className="seller-map-search-status">Mencari…</span> : null}
            {resultsOpen && (searchResults.length > 0 || searchError) ? (
              <ul className="seller-map-search-results" id="buyer-map-search-results" role="listbox">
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
          Radius {BUYER_DISCOVERY_RADIUS_KM} km · {listings.length} barang ditemukan · Klik pin atau geser area di peta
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
