import { COD_HANDOVER_MAX_RADIUS_KM, haversineDistanceKm } from "./buyer-domain";
import type { MapPoint } from "./map-points";

export const OVERPASS_API_URL = "https://overpass-api.de/api/interpreter";
export const HANDOVER_PLACES_MAX_RESULTS = 25;
export const HANDOVER_PLACES_TIMEOUT_MS = 18_000;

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

  return {
    lat: Number(rawLat.toFixed(6)),
    lng: Number(rawLng.toFixed(6)),
  };
}

export function buildOverpassPublicPlacesQuery(
  homeAnchor: MapPoint,
  radiusKm = COD_HANDOVER_MAX_RADIUS_KM,
): string {
  const safeRadiusKm = Math.max(0.1, radiusKm);
  const deltaLat = safeRadiusKm / 111.32;
  const cosLat = Math.max(0.01, Math.cos((homeAnchor.lat * Math.PI) / 180));
  const deltaLng = safeRadiusKm / (111.32 * cosLat);

  const south = Math.max(-90, homeAnchor.lat - deltaLat).toFixed(5);
  const north = Math.min(90, homeAnchor.lat + deltaLat).toFixed(5);
  const west = Math.max(-180, homeAnchor.lng - deltaLng).toFixed(5);
  const east = Math.min(180, homeAnchor.lng + deltaLng).toFixed(5);

  return [
    `[out:json][timeout:15][bbox:${south},${west},${north},${east}];`,
    "(",
    '  nw["name"]["amenity"~"^(cafe|restaurant|fast_food|place_of_worship|community_centre|library|marketplace|townhall|post_office|bank|fuel|bus_station)$"];',
    '  nw["name"]["shop"~"^(convenience|supermarket|mall|bakery|coffee)$"];',
    '  nw["name"]["leisure"~"^(park|garden|playground|sports_centre|pitch|stadium)$"];',
    '  nw["name"]["public_transport"="station"];',
    '  nw["name"]["railway"="station"];',
    ");",
    "out center 60;",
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
  const elements = (payload as { elements?: unknown }).elements;
  if (!Array.isArray(elements)) {
    throw new Error("Invalid OpenStreetMap response.");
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
    if (!Number.isFinite(distanceKm) || distanceKm > maxRadiusKm) continue;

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

export async function fetchNearbyPublicPlaces(
  homeAnchor: MapPoint,
  signal?: AbortSignal,
): Promise<PublicHandoverPlace[]> {
  const query = buildOverpassPublicPlacesQuery(homeAnchor, COD_HANDOVER_MAX_RADIUS_KM);
  const response = await fetch(OVERPASS_API_URL, {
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
