import { LocateFixed, MapPin, Search } from "@/components/ui/animated-icons";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import { JualokalMap, type JualokalMapMarker } from "@/components/jualokal-map";
import { JAKARTA_CENTER } from "@/lib/map-engine";
import type { MapPoint } from "@/map-points";

const PRIVACY_ZONE_RADIUS_KM = 1;

type SellerAnchorMapProps = {
  homeAnchor: MapPoint | null;
  initialCenter?: MapPoint;
  interactive?: boolean;
  hintText?: string;
  onCenterChange?: (point: MapPoint) => void;
  onPickLocation: (point: MapPoint) => void;
  onSearchSelect: (point: MapPoint, address: string) => void;
  overlay?: ReactNode;
  zoomStorageKey?: string;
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
  initialCenter,
  interactive = true,
  hintText,
  onCenterChange,
  onPickLocation,
  onSearchSelect,
  overlay,
  zoomStorageKey,
}: SellerAnchorMapProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [resultsOpen, setResultsOpen] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);
  const [flyToTarget, setFlyToTarget] = useState<{
    point: MapPoint;
    zoom?: number;
    seq: number;
  } | null>(null);

  const searchAbortRef = useRef<AbortController | null>(null);
  const skipNextSearchRef = useRef(false);
  const onPickRef = useRef(onPickLocation);
  onPickRef.current = onPickLocation;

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
        if (results.length === 0) setSearchError("Place not found. Try a different search term.");
      } catch {
        if (searchAbortRef.current !== controller) return;
        setSearchResults([]);
        setSearchError("Location search failed. Click directly on the map instead.");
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
    setFlyToTarget((prev) => ({ point: result.point, zoom: 16, seq: (prev?.seq ?? 0) + 1 }));
    onSearchSelect(result.point, result.label);
  }

  function useCurrentDeviceLocation() {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGeoError("This browser does not support device geolocation. Click directly on the map.");
      return;
    }
    setLocating(true);
    setGeoError(null);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const point: MapPoint = {
          lat: Number(position.coords.latitude.toFixed(6)),
          lng: Number(position.coords.longitude.toFixed(6)),
        };
        setFlyToTarget((prev) => ({ point, zoom: 16, seq: (prev?.seq ?? 0) + 1 }));
        onPickRef.current(point);
        setLocating(false);
      },
      () => {
        setGeoError("Device location permission is unavailable. Click directly on the map.");
        setLocating(false);
      },
      { enableHighAccuracy: false, timeout: 8000 },
    );
  }

  const markers = useMemo<JualokalMapMarker[]>(() => {
    if (!homeAnchor) return [];
    return [
      {
        id: "seller-home-anchor",
        point: homeAnchor,
        kind: "home-anchor",
        label: "Home Anchor",
        ariaLabel: "Private Home Anchor pin",
        draggable: interactive,
        onDragEnd: interactive ? (point) => onPickRef.current(point) : undefined,
      },
    ];
  }, [homeAnchor, interactive]);

  const mapCenter = homeAnchor ?? initialCenter ?? JAKARTA_CENTER;
  const mapZoom = homeAnchor ? 14 : 12.5;

  return (
    <section aria-label="Seller Home Anchor Map" className="seller-map-section">
      <div className="seller-map-stage">
        <JualokalMap
          center={mapCenter}
          flyToTarget={flyToTarget}
          markers={markers}
          onCenterChange={onCenterChange}
          onMapClick={
            interactive
              ? (point) => {
                  setResultsOpen(false);
                  onPickRef.current(point);
                }
              : undefined
          }
          radiusCircle={
            homeAnchor
              ? {
                  center: homeAnchor,
                  radiusKm: PRIVACY_ZONE_RADIUS_KM,
                  fillColor: "#173c2b",
                  lineColor: "#173c2b",
                }
              : null
          }
          recenterPoint={mapCenter}
          recenterZoom={mapZoom}
          zoom={mapZoom}
          zoomStorageKey={zoomStorageKey}
        >
          {interactive ? (
            <div className="seller-map-overlay-top">
              <div className="seller-map-search" role="search">
                <Search aria-hidden="true" className="seller-map-search-icon" />
                <input
                  aria-autocomplete="list"
                  aria-controls="seller-map-search-results"
                  aria-expanded={resultsOpen && (searchResults.length > 0 || searchError !== null)}
                  aria-label="Search street, area, or landmark"
                  autoComplete="off"
                  className="seller-map-search-input"
                  onChange={(event) => setSearchQuery(event.target.value)}
                  onFocus={() => setResultsOpen(true)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setResultsOpen(false);
                    if (event.key === "Enter") {
                      event.preventDefault();
                      if (searchResults[0]) {
                        selectSearchResult(searchResults[0]);
                      }
                    }
                  }}
                  placeholder="Search street, place, or neighborhood…"
                  role="combobox"
                  type="search"
                  value={searchQuery}
                />
                {searching ? <span className="seller-map-search-status">Searching…</span> : null}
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
                {locating ? "Locating…" : "My location"}
              </button>
            </div>
          ) : null}

          <span className="jl-map-hint-top">
            {hintText ??
              (interactive
                ? homeAnchor
                  ? "Click the map or drag the pin to move your private Home Anchor"
                  : "Search a place or click the map to drop your private Home Anchor pin"
                : "Private Home Anchor set · Open Home Anchor to change it")}
          </span>

          {geoError ? (
            <div className="seller-map-error" role="alert">
              {geoError}
            </div>
          ) : null}
        </JualokalMap>

        {overlay ? <div className="seller-anchor-overlay-layer">{overlay}</div> : null}
      </div>
    </section>
  );
}
