import { COD_HANDOVER_MAX_RADIUS_KM, haversineDistanceKm } from "./buyer-domain";
import type { MapPoint } from "./map-points";

export const OVERPASS_API_URL = "https://overpass-api.de/api/interpreter";
export const OVERPASS_API_URLS = [
  OVERPASS_API_URL,
  "https://overpass.openstreetmap.fr/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
] as const;
export const HANDOVER_PLACES_MAX_RESULTS = 25;
export const HANDOVER_PLACES_TIMEOUT_MS = 25_000;
export const OVERPASS_HEDGE_DELAY_MS = 3_500;

export type HandoverPointSource = "osm_directory" | "custom_pin" | "front_gate";

export type PublicHandoverPlace = {
  id: string;
  name: string;
  categoryLabel: string;
  address: string;
  point: MapPoint;
  distanceKm: number;
};

type OverpassElement = {
  type?: unknown;
  id?: unknown;
  lat?: unknown;
  lon?: unknown;
  center?: { lat?: unknown; lon?: unknown } | null;
  tags?: Record<string, unknown> | null;
};

const AMENITY_LABELS: Record<string, string> = {
  cafe: "Cafe",
  restaurant: "Restaurant",
  fast_food: "Fast food",
  place_of_worship: "Place of worship",
  community_centre: "Community centre",
  library: "Library",
  marketplace: "Public market",
  townhall: "Civic hall",
  post_office: "Post office",
  bank: "Bank",
  fuel: "Fuel station",
  bus_station: "Bus station",
};

const SHOP_LABELS: Record<string, string> = {
  convenience: "Convenience store",
  supermarket: "Supermarket",
  mall: "Shopping mall",
  bakery: "Bakery",
  coffee: "Coffee shop",
};

const LEISURE_LABELS: Record<string, string> = {
  park: "Park",
  garden: "Public garden",
  playground: "Playground",
  sports_centre: "Sports centre",
  pitch: "Sports field",
  stadium: "Stadium",
};

function readTag(tags: Record<string, unknown>, key: string): string {
  const value = tags[key];
  return typeof value === "string" ? value.trim() : "";
}

function resolveCategoryLabel(tags: Record<string, unknown>): string {
  const amenity = readTag(tags, "amenity");
  if (amenity && AMENITY_LABELS[amenity]) return AMENITY_LABELS[amenity];
  const leisure = readTag(tags, "leisure");
  if (leisure && LEISURE_LABELS[leisure]) return LEISURE_LABELS[leisure];
  const shop = readTag(tags, "shop");
  if (shop && SHOP_LABELS[shop]) return SHOP_LABELS[shop];
  if (readTag(tags, "public_transport") === "station" || readTag(tags, "railway") === "station") {
    return "Station";
  }
  return "Public place";
}

function buildPlaceAddress(name: string, tags: Record<string, unknown>): string {
  const street = readTag(tags, "addr:street");
  const houseNumber = readTag(tags, "addr:housenumber");
  const streetLine = street ? (houseNumber ? `${street} No. ${houseNumber}` : street) : "";
  const area =
    readTag(tags, "addr:suburb") ||
    readTag(tags, "addr:village") ||
    readTag(tags, "addr:city_district") ||
    readTag(tags, "addr:city");

  const parts = [name, streetLine, area].filter((part, index, list) => {
    if (!part) return false;
    return list.findIndex((candidate) => candidate.toLowerCase() === part.toLowerCase()) === index;
  });
  return parts.join(", ");
}

function extractElementPoint(element: OverpassElement): MapPoint | null {
  const rawLat =
    typeof element.lat === "number"
      ? element.lat
      : typeof element.center?.lat === "number"
        ? element.center.lat
        : Number.NaN;
  const rawLng =
    typeof element.lon === "number"
      ? element.lon
      : typeof element.center?.lon === "number"
        ? element.center.lon
        : Number.NaN;

  if (
    !Number.isFinite(rawLat) ||
    !Number.isFinite(rawLng) ||
    rawLat < -90 ||
    rawLat > 90 ||
    rawLng < -180 ||
    rawLng > 180
  ) {
    return null;
  }

  return { lat: rawLat, lng: rawLng };
}

export function isPublicHandoverDistance(distanceKm: number, radiusKm = COD_HANDOVER_MAX_RADIUS_KM) {
  return distanceKm > 0 && distanceKm <= radiusKm;
}

// Send a coarse search area to the provider. Apply the exact private radius locally.
export function publicPlaceSearchBounds(homeAnchor: MapPoint, radiusKm = COD_HANDOVER_MAX_RADIUS_KM) {
  const deltaLat = radiusKm / 110;
  const outerLatitude = Math.min(90, Math.abs(homeAnchor.lat) + deltaLat);
  const deltaLng = deltaLat / Math.cos((outerLatitude * Math.PI) / 180);
  const lower = (value: number, min: number) => Math.max(min, Math.floor(value * 100) / 100);
  const upper = (value: number, max: number) => Math.min(max, Math.ceil(value * 100) / 100);
  return {
    south: lower(homeAnchor.lat - deltaLat, -90),
    north: upper(homeAnchor.lat + deltaLat, 90),
    west: lower(homeAnchor.lng - deltaLng, -180),
    east: upper(homeAnchor.lng + deltaLng, 180),
  };
}

export function buildOverpassPublicPlacesQuery(
  homeAnchor: MapPoint,
  radiusKm = COD_HANDOVER_MAX_RADIUS_KM,
): string {
  const { south, north, west, east } = publicPlaceSearchBounds(homeAnchor, radiusKm);

  return [
    `[out:json][timeout:12][bbox:${south},${west},${north},${east}];`,
    "(",
    '  nw["amenity"~"^(cafe|restaurant|fast_food|place_of_worship|community_centre|library|marketplace|townhall|post_office|bank|fuel|bus_station)$"]["name"];',
    '  nw["shop"~"^(convenience|supermarket|mall|bakery|coffee)$"]["name"];',
    '  nw["leisure"~"^(park|garden|playground|sports_centre|pitch|stadium)$"]["name"];',
    '  nw["public_transport"="station"]["name"];',
    '  nw["railway"="station"]["name"];',
    ");",
    "out center qt;",
  ].join("\n");
}

export function parseOverpassPublicPlaces(
  payload: unknown,
  homeAnchor: MapPoint,
  maxRadiusKm = COD_HANDOVER_MAX_RADIUS_KM,
): PublicHandoverPlace[] {
  if (typeof payload !== "object" || payload === null) {
    throw new Error("Invalid OpenStreetMap response.");
  }
  const record = payload as { elements?: unknown; remark?: unknown };
  const elements = record.elements;
  if (!Array.isArray(elements)) {
    throw new Error("Invalid OpenStreetMap response.");
  }
  if (
    elements.length === 0 &&
    typeof record.remark === "string" &&
    /runtime error|timed out|out of memory|too busy/i.test(record.remark)
  ) {
    throw new Error(`OpenStreetMap Overpass error: ${record.remark}`);
  }

  const candidates: PublicHandoverPlace[] = [];
  for (const raw of elements) {
    if (typeof raw !== "object" || raw === null) continue;
    const element = raw as OverpassElement;
    if (typeof element.tags !== "object" || element.tags === null) continue;

    const tags = element.tags;
    const name = readTag(tags, "name");
    if (!name) continue;
    // Exclude private-access venues if explicitly tagged as private.
    if (readTag(tags, "access").toLowerCase() === "private") continue;

    const point = extractElementPoint(element);
    if (!point) continue;

    const distanceKm = haversineDistanceKm(homeAnchor, point);
    if (!isPublicHandoverDistance(distanceKm, maxRadiusKm)) continue;

    const osmType = typeof element.type === "string" ? element.type : "node";
    const osmId =
      typeof element.id === "number" || typeof element.id === "string"
        ? String(element.id)
        : `${point.lat},${point.lng}`;

    candidates.push({
      id: `osm-${osmType}-${osmId}`,
      name,
      categoryLabel: resolveCategoryLabel(tags),
      address: buildPlaceAddress(name, tags),
      point,
      distanceKm,
    });
  }

  candidates.sort((a, b) => a.distanceKm - b.distanceKm || a.name.localeCompare(b.name));

  const deduped: PublicHandoverPlace[] = [];
  for (const place of candidates) {
    const normalized = place.name.toLowerCase();
    const isDuplicate = deduped.some(
      (existing) =>
        existing.name.toLowerCase() === normalized &&
        haversineDistanceKm(existing.point, place.point) < 0.05,
    );
    if (isDuplicate) continue;
    deduped.push(place);
    if (deduped.length >= HANDOVER_PLACES_MAX_RESULTS) break;
  }

  return deduped;
}

export type FetchNearbyPublicPlacesOptions = {
  endpoints?: readonly string[];
  hedgeDelayMs?: number;
};

async function fetchFromOverpassEndpoint(
  endpointUrl: string,
  query: string,
  homeAnchor: MapPoint,
  signal: AbortSignal,
): Promise<PublicHandoverPlace[]> {
  const response = await fetch(endpointUrl, {
    method: "POST",
    signal,
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
    },
    body: `data=${encodeURIComponent(query)}`,
  });

  if (!response.ok) {
    throw new Error(`OpenStreetMap lookup failed (${response.status}).`);
  }

  const payload = (await response.json()) as unknown;
  return parseOverpassPublicPlaces(payload, homeAnchor, COD_HANDOVER_MAX_RADIUS_KM);
}

export async function fetchNearbyPublicPlaces(
  homeAnchor: MapPoint,
  signal?: AbortSignal,
  options?: FetchNearbyPublicPlacesOptions,
): Promise<PublicHandoverPlace[]> {
  const endpoints = options?.endpoints?.length ? options.endpoints : OVERPASS_API_URLS;
  const hedgeDelayMs = Math.max(0, options?.hedgeDelayMs ?? OVERPASS_HEDGE_DELAY_MS);
  const query = buildOverpassPublicPlacesQuery(homeAnchor, COD_HANDOVER_MAX_RADIUS_KM);

  if (signal?.aborted) {
    throw signal.reason ?? new DOMException("Aborted", "AbortError");
  }

  return new Promise<PublicHandoverPlace[]>((resolve, reject) => {
    const controllers = new Set<AbortController>();
    let settled = false;
    let nextIndex = 0;
    let failedCount = 0;
    let lastError: unknown = new Error("OpenStreetMap lookup failed.");
    let hedgeTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (hedgeTimer !== null) {
        clearTimeout(hedgeTimer);
        hedgeTimer = null;
      }
      signal?.removeEventListener("abort", onParentAbort);
      for (const controller of controllers) {
        controller.abort();
      }
      controllers.clear();
    };

    const finishResolve = (places: PublicHandoverPlace[]) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(places);
    };

    const finishReject = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const onParentAbort = () => {
      finishReject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };

    signal?.addEventListener("abort", onParentAbort, { once: true });

    const scheduleNext = () => {
      if (settled || nextIndex >= endpoints.length) return;
      if (hedgeTimer !== null) {
        clearTimeout(hedgeTimer);
      }
      hedgeTimer = setTimeout(() => {
        hedgeTimer = null;
        launchNext();
      }, hedgeDelayMs);
    };

    const launchNext = () => {
      if (settled || nextIndex >= endpoints.length) return;
      const endpointUrl = endpoints[nextIndex++]!;
      const controller = new AbortController();
      controllers.add(controller);

      if (nextIndex < endpoints.length) {
        scheduleNext();
      }

      fetchFromOverpassEndpoint(endpointUrl, query, homeAnchor, controller.signal).then(
        (places) => {
          controllers.delete(controller);
          finishResolve(places);
        },
        (error: unknown) => {
          controllers.delete(controller);
          if (settled) return;
          lastError = error;
          failedCount += 1;
          if (failedCount >= endpoints.length) {
            finishReject(lastError);
            return;
          }
          if (nextIndex < endpoints.length) {
            if (hedgeTimer !== null) {
              clearTimeout(hedgeTimer);
              hedgeTimer = null;
            }
            launchNext();
          }
        },
      );
    };

    launchNext();
  });
}
