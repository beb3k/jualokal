import { MapPin, Search } from "@/components/ui/animated-icons";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import { COD_HANDOVER_MAX_RADIUS_KM, formatDistanceKm, haversineDistanceKm } from "@/buyer-domain";
import { JualokalMap, type JualokalMapMarker } from "@/components/jualokal-map";
import { isPublicHandoverDistance, publicPlaceSearchBounds, type PublicHandoverPlace } from "@/handover-places";
import type { MapPoint } from "@/map-points";
import { isValidMapPoint } from "@/seller-domain";

type SearchResult = { id: string; label: string; point: MapPoint };

const SEARCH_DEBOUNCE_MS = 600;
const SEARCH_TIMEOUT_MS = 6_000;

function readCoordinate(value: unknown): number {
  if (typeof value === "number") return value;
  return typeof value === "string" && value.trim() ? Number(value) : NaN;
}

async function searchNominatim(query: string, anchor: MapPoint, signal: AbortSignal): Promise<SearchResult[]> {
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("countrycodes", "id");
  url.searchParams.set("limit", "6");
  url.searchParams.set("accept-language", "en,id");
  const { west, north, east, south } = publicPlaceSearchBounds(anchor);
  url.searchParams.set("viewbox", [west, north, east, south].join(","));
  url.searchParams.set("bounded", "1");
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
    const point = { lat: readCoordinate(row.lat), lng: readCoordinate(row.lon) };
    if (!isValidMapPoint(point) || typeof row.display_name !== "string") continue;
    if (!isPublicHandoverDistance(haversineDistanceKm(anchor, point))) continue;
    results.push({
      id: String(row.place_id ?? `${point.lat},${point.lng}`),
      label: row.display_name,
      point,
    });
  }
  return results;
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
      onCenterChange?: (point: MapPoint) => void;
      onPickPoint: (point: MapPoint) => void;
      onSearchSelect: (point: MapPoint, address: string) => void;
      overlay?: ReactNode;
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

  const onPickRef = useRef(isPicker ? props.onPickPoint : undefined);
  onPickRef.current = isPicker ? props.onPickPoint : undefined;

  const onSelectPublicPlaceRef = useRef(isPicker ? props.onSelectPublicPlace : undefined);
  onSelectPublicPlaceRef.current = isPicker ? props.onSelectPublicPlace : undefined;
  const onCenterChange = isPicker ? props.onCenterChange : undefined;
  const overlay = isPicker ? props.overlay : undefined;

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [resultsOpen, setResultsOpen] = useState(false);
  const [flyToTarget, setFlyToTarget] = useState<{
    point: MapPoint;
    zoom?: number;
    seq: number;
  } | null>(null);

  const searchAbortRef = useRef<AbortController | null>(null);
  const skipNextSearchRef = useRef(false);

  useEffect(() => {
    if (!homeAnchor) return;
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

    setSearchResults([]);
    setSearchError(null);
    const debounce = window.setTimeout(async () => {
      searchAbortRef.current?.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;
      const timeout = window.setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS);
      setSearching(true);
      setSearchError(null);
      try {
        const results = await searchNominatim(query, homeAnchor, controller.signal);
        if (searchAbortRef.current !== controller) return;
        setSearchResults(results);
        setResultsOpen(true);
        if (results.length === 0) {
          setSearchError("No places found within 2 km. Try another name or click inside the zone.");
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

    return () => {
      window.clearTimeout(debounce);
      searchAbortRef.current?.abort();
      searchAbortRef.current = null;
    };
  }, [homeAnchor, searchQuery]);

  useEffect(() => {
    if (!isPicker || !selectedPlaceId) return;
    const selected = publicPlaces.find((place) => place.id === selectedPlaceId);
    if (!selected) return;
    setFlyToTarget((prev) => ({ point: selected.point, seq: (prev?.seq ?? 0) + 1 }));
  }, [isPicker, publicPlaces, selectedPlaceId]);

  const markers = useMemo<JualokalMapMarker[]>(() => {
    const list: JualokalMapMarker[] = [];

    if (isPicker && homeAnchor) {
      list.push({
        id: "handover-home-anchor",
        point: homeAnchor,
        kind: "home-anchor",
        label: "Home Anchor (private)",
        ariaLabel: "Home Anchor (private)",
      });
    }

    let selectedPlaceOnMap: PublicHandoverPlace | null = null;
    if (isPicker && publicPlaces.length > 0) {
      for (const place of publicPlaces) {
        const isSelected = place.id === selectedPlaceId;
        if (isSelected) selectedPlaceOnMap = place;
        list.push({
          id: `place-${place.id}`,
          point: place.point,
          kind: "public-place",
          label: isSelected ? `Selected: ${place.name}` : place.name,
          selected: isSelected,
          dataPlaceId: place.id,
          ariaLabel: `Map place: ${place.name} (${place.categoryLabel}, ${formatDistanceKm(place.distanceKm)})`,
          onClick: () => {
            setResultsOpen(false);
            onSelectPublicPlaceRef.current?.(place);
          },
        });
      }
    }

    if (handoverPoint && !selectedPlaceOnMap) {
      list.push({
        id: "handover-point-pin",
        point: handoverPoint,
        kind: isPicker && outOfBounds ? "handover-invalid" : "handover",
        label: isPicker
          ? outOfBounds
            ? `Outside ${COD_HANDOVER_MAX_RADIUS_KM} km limit`
            : "Custom Handover Point"
          : "Handover Point",
        ariaLabel: isPicker
          ? outOfBounds
            ? `Outside ${COD_HANDOVER_MAX_RADIUS_KM} km limit`
            : "Custom Handover Point"
          : "Handover Point",
        draggable: isPicker,
        onDragEnd: isPicker ? (point) => onPickRef.current?.(point) : undefined,
      });
    }

    return list;
  }, [handoverPoint, homeAnchor, isPicker, outOfBounds, publicPlaces, selectedPlaceId]);

  function selectSearchResult(result: SearchResult) {
    if (!isPicker || !isPublicHandoverDistance(haversineDistanceKm(props.homeAnchor, result.point))) return;
    skipNextSearchRef.current = true;
    setSearchQuery(result.label);
    setSearchResults([]);
    setResultsOpen(false);
    setSearchError(null);
    setFlyToTarget((prev) => ({ point: result.point, zoom: 15, seq: (prev?.seq ?? 0) + 1 }));
    props.onSearchSelect(result.point, result.label);
  }

  return (
    <div
      className={
        isPicker ? "handover-map-stage handover-map-picker" : "handover-map-stage handover-map-viewer"
      }
    >
      <JualokalMap
        center={initialCenter}
        flyToTarget={flyToTarget}
        markers={markers}
        onCenterChange={onCenterChange}
        onMapClick={
          isPicker
            ? (point) => {
                setResultsOpen(false);
                onPickRef.current?.(point);
              }
            : undefined
        }
        radiusCircle={
          isPicker && homeAnchor
            ? {
                center: homeAnchor,
                radiusKm: COD_HANDOVER_MAX_RADIUS_KM,
                fillColor: "#173c2b",
                lineColor: "#173c2b",
              }
            : null
        }
        recenterPoint={handoverPoint ?? initialCenter}
        recenterZoom={isPicker ? 13.2 : 15}
        zoom={isPicker ? 13 : 15}
      >
        {isPicker ? (
          <div className="seller-map-overlay-top">
            <div className="seller-map-search" role="search">
              <Search aria-hidden="true" className="seller-map-search-icon" />
              <input
                aria-autocomplete="list"
                aria-controls="handover-map-search-results"
                aria-expanded={resultsOpen && (searchResults.length > 0 || searchError !== null)}
                aria-label="Search nearby handover spot"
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
                placeholder="Search cafe, park, minimarket, or street…"
                role="combobox"
                type="search"
                value={searchQuery}
              />
              {searching ? <span className="seller-map-search-status">Searching…</span> : null}
              {resultsOpen && (searchResults.length > 0 || searchError) ? (
                <ul className="seller-map-search-results" id="handover-map-search-results" role="listbox">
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
        ) : null}

        {isPicker ? (
          <span className="jl-map-hint-top">
            Click a nearby place pin or drop a custom pin within {COD_HANDOVER_MAX_RADIUS_KM} km
          </span>
        ) : null}
      </JualokalMap>

      {overlay ? <div className="seller-anchor-overlay-layer">{overlay}</div> : null}
    </div>
  );
}
