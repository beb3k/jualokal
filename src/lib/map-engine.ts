import type { Map as MapLibreMap, StyleSpecification } from "maplibre-gl";
import type { MapPoint } from "@/map-points";

export const JAKARTA_CENTER: MapPoint = { lat: -6.2088, lng: 106.8456 };
export const DEFAULT_VECTOR_STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";

export type MapGranularity = "minimal" | "balanced" | "detailed";

const GRANULARITY_STORAGE_KEY = "jualokal:map-granularity";
const STYLE_FETCH_TIMEOUT_MS = 8_000;

export const GOJEK_JUALOKAL_TINT = {
  land: "#f5f3ee",
  landSubtle: "#efece4",
  park: "#dce9dd",
  water: "#cfe2ea",
  waterLine: "#bfd7e2",
  road: "#ffffff",
  roadCasing: "#e2dfd7",
  roadMajor: "#f4dca4",
  roadMajorCasing: "#dfc180",
  building: "#eae6dc",
  buildingOutline: "#ded9cd",
  label: "#173c2b",
  mutedLabel: "#516359",
  labelHalo: "#fffdf8",
} as const;

const NOTABLE_HANDOVER_POI_CLASSES = [
  "cafe",
  "college",
  "community_centre",
  "garden",
  "hospital",
  "library",
  "marketplace",
  "monument",
  "museum",
  "park",
  "place_of_worship",
  "playground",
  "police",
  "post",
  "rail",
  "railway",
  "school",
  "stadium",
  "station",
  "town_hall",
  "university",
] as const;

export function loadSavedMapGranularity(): MapGranularity {
  if (typeof window === "undefined") return "balanced";
  try {
    const raw = window.localStorage.getItem(GRANULARITY_STORAGE_KEY);
    if (raw === "minimal" || raw === "balanced" || raw === "detailed") {
      return raw;
    }
  } catch {
    // Ignore storage access errors in private browsing.
  }
  return "balanced";
}

export function saveMapGranularity(level: MapGranularity): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(GRANULARITY_STORAGE_KEY, level);
  } catch {
    // Ignore storage access errors.
  }
}

export function supportsWebGl2(): boolean {
  if (typeof document === "undefined") return false;
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2", { failIfMajorPerformanceCaveat: false }));
  } catch {
    return false;
  }
}

type MutableStyleLayer = {
  id?: string;
  type?: string;
  "source-layer"?: string;
  filter?: unknown;
  minzoom?: number;
  layout?: Record<string, unknown>;
  paint?: Record<string, unknown>;
};

type LayerGranularityKind =
  | "building"
  | "housenumber"
  | "poi-primary"
  | "poi-secondary"
  | "poi-transit"
  | "minor-road"
  | "service-path"
  | "road-label"
  | "place-label";

export type VectorLayerSnapshot = Readonly<{
  kind: LayerGranularityKind;
  visibility: "visible" | "none";
  filter: unknown;
  paint: Readonly<Record<string, unknown>>;
}>;

const TRACKED_PAINT_KEYS = [
  "line-opacity",
  "fill-opacity",
  "text-opacity",
  "icon-opacity",
  "text-color",
] as const;

type TrackedPaintKey = (typeof TRACKED_PAINT_KEYS)[number];

function classifyLayer(layer: MutableStyleLayer): LayerGranularityKind | null {
  const id = layer.id ?? "";
  const sourceLayer = layer["source-layer"] ?? "";

  if (sourceLayer === "housenumber" || /housenumber/i.test(id)) {
    return "housenumber";
  }
  if (
    sourceLayer === "building" ||
    layer.type === "fill-extrusion" ||
    /^building/i.test(id)
  ) {
    return "building";
  }
  if (sourceLayer === "poi" || /^poi_/i.test(id)) {
    if (/^poi_transit$/i.test(id)) return "poi-transit";
    if (/^poi_r1$/i.test(id)) return "poi-primary";
    return "poi-secondary";
  }
  if (
    /^(?:road|tunnel|bridge)_(?:service_track|path_pedestrian)/i.test(id) ||
    /^road_one_way_arrow/i.test(id) ||
    /^highway-name-path/i.test(id)
  ) {
    return "service-path";
  }
  if (
    /^(?:road_minor|tunnel_minor|bridge_street|road_minor_casing|tunnel_street_casing|bridge_street_casing)$/i.test(
      id,
    )
  ) {
    return "minor-road";
  }
  if (/^highway-name/i.test(id) || sourceLayer === "transportation_name") {
    return "road-label";
  }
  if (sourceLayer === "place" || /^label_/i.test(id)) {
    return "place-label";
  }
  return null;
}

function tintStyleInPlace(style: StyleSpecification): StyleSpecification {
  const layers = (style.layers ?? []) as unknown as MutableStyleLayer[];

  for (const layer of layers) {
    const id = (layer.id ?? "").toLowerCase();
    const sourceLayer = (layer["source-layer"] ?? "").toLowerCase();
    const paint = layer.paint;
    if (!paint) continue;

    if (layer.type === "background") {
      paint["background-color"] = GOJEK_JUALOKAL_TINT.land;
      continue;
    }

    if (layer.type === "fill") {
      if (sourceLayer === "water" || id.includes("water")) {
        paint["fill-color"] = GOJEK_JUALOKAL_TINT.water;
      } else if (
        sourceLayer === "park" ||
        sourceLayer === "landcover" ||
        id.includes("park") ||
        id.includes("grass") ||
        id.includes("wood") ||
        id.includes("forest") ||
        id.includes("green")
      ) {
        paint["fill-color"] = GOJEK_JUALOKAL_TINT.park;
      } else if (sourceLayer === "building" || id.includes("building")) {
        paint["fill-color"] = GOJEK_JUALOKAL_TINT.building;
        if ("fill-outline-color" in paint) {
          paint["fill-outline-color"] = GOJEK_JUALOKAL_TINT.buildingOutline;
        }
      } else if (sourceLayer === "landuse" && "fill-color" in paint) {
        paint["fill-color"] = GOJEK_JUALOKAL_TINT.landSubtle;
      }
      continue;
    }

    if (layer.type === "fill-extrusion") {
      paint["fill-extrusion-color"] = GOJEK_JUALOKAL_TINT.building;
      continue;
    }

    if (layer.type === "line") {
      if (sourceLayer === "waterway" || id.includes("waterway")) {
        paint["line-color"] = GOJEK_JUALOKAL_TINT.waterLine;
      } else if (sourceLayer === "transportation" || id.includes("road") || id.includes("bridge") || id.includes("tunnel")) {
        if (id.includes("casing")) {
          paint["line-color"] =
            id.includes("motorway") || id.includes("trunk") || id.includes("primary")
              ? GOJEK_JUALOKAL_TINT.roadMajorCasing
              : GOJEK_JUALOKAL_TINT.roadCasing;
        } else if (id.includes("motorway") || id.includes("trunk") || id.includes("primary")) {
          paint["line-color"] = GOJEK_JUALOKAL_TINT.roadMajor;
        } else if (!id.includes("rail") && !id.includes("ferry")) {
          paint["line-color"] = GOJEK_JUALOKAL_TINT.road;
        }
      }
      continue;
    }

    if (layer.type === "symbol") {
      if ("text-color" in paint) {
        paint["text-color"] =
          sourceLayer === "place" || id.startsWith("label_")
            ? GOJEK_JUALOKAL_TINT.label
            : GOJEK_JUALOKAL_TINT.mutedLabel;
      }
      if ("text-halo-color" in paint) {
        paint["text-halo-color"] = GOJEK_JUALOKAL_TINT.labelHalo;
      }
    }
  }

  return style;
}

function captureSnapshots(style: StyleSpecification): Map<string, VectorLayerSnapshot> {
  const snapshots = new Map<string, VectorLayerSnapshot>();
  const layers = (style.layers ?? []) as unknown as MutableStyleLayer[];

  for (const layer of layers) {
    if (!layer.id) continue;
    const kind = classifyLayer(layer);
    if (!kind) continue;

    const paint: Record<string, unknown> = {};
    for (const key of TRACKED_PAINT_KEYS) {
      if (layer.paint && key in layer.paint) {
        paint[key] = layer.paint[key];
      }
    }

    snapshots.set(layer.id, {
      kind,
      visibility: layer.layout?.visibility === "none" ? "none" : "visible",
      filter: layer.filter,
      paint,
    });
  }
  return snapshots;
}

function buildHandoverPoiFilter(baseFilter: unknown) {
  const classMatch = [
    "match",
    ["get", "class"],
    [...NOTABLE_HANDOVER_POI_CLASSES],
    true,
    false,
  ];
  return baseFilter ? ["all", baseFilter, classMatch] : classMatch;
}

function resolveLayerRule(base: VectorLayerSnapshot, granularity: MapGranularity) {
  let visibility: "visible" | "none" = base.visibility;
  let filter = base.filter;
  const paint: Partial<Record<TrackedPaintKey, unknown>> = {};

  if (granularity === "detailed") {
    return { visibility, filter, paint: { ...base.paint } };
  }

  const isMinimal = granularity === "minimal";

  switch (base.kind) {
    case "housenumber":
      visibility = "none";
      break;
    case "building":
      if (isMinimal) {
        visibility = "none";
      } else {
        paint["fill-opacity"] = 0.55;
      }
      break;
    case "poi-secondary":
      visibility = "none";
      break;
    case "poi-primary":
      if (isMinimal) {
        visibility = "none";
      } else {
        filter = buildHandoverPoiFilter(base.filter);
        paint["text-opacity"] = 0.9;
        paint["icon-opacity"] = 0.9;
      }
      break;
    case "poi-transit":
      if (isMinimal) {
        visibility = "none";
      } else {
        paint["text-opacity"] = 0.85;
        paint["icon-opacity"] = 0.85;
      }
      break;
    case "service-path":
      visibility = "none";
      break;
    case "minor-road":
      if (isMinimal) {
        paint["line-opacity"] = 0.32;
      } else {
        paint["line-opacity"] = 0.72;
      }
      break;
    case "road-label":
      if (isMinimal) {
        visibility = "none";
      } else {
        paint["text-opacity"] = 0.84;
      }
      break;
    case "place-label":
      paint["text-color"] = GOJEK_JUALOKAL_TINT.label;
      break;
  }

  return { visibility, filter, paint };
}

function applyGranularityToStyleJson(
  style: StyleSpecification,
  snapshots: Map<string, VectorLayerSnapshot>,
  granularity: MapGranularity,
): StyleSpecification {
  const layers = (style.layers ?? []) as unknown as MutableStyleLayer[];
  for (const layer of layers) {
    if (!layer.id) continue;
    const base = snapshots.get(layer.id);
    if (!base) continue;

    const rule = resolveLayerRule(base, granularity);
    layer.layout = { ...(layer.layout ?? {}), visibility: rule.visibility };

    if (base.kind === "poi-primary") {
      if (rule.filter !== undefined) layer.filter = rule.filter;
      else delete layer.filter;
    }

    const nextPaintEntries = Object.entries(rule.paint).filter(([, v]) => v !== undefined);
    if (nextPaintEntries.length > 0) {
      layer.paint = {
        ...(layer.paint ?? {}),
        ...Object.fromEntries(nextPaintEntries),
      };
    }
  }
  return style;
}

export function applyGranularityToLiveMap(
  map: MapLibreMap,
  snapshots: Map<string, VectorLayerSnapshot>,
  granularity: MapGranularity,
): void {
  for (const [layerId, base] of snapshots) {
    if (!map.getLayer(layerId)) continue;
    const rule = resolveLayerRule(base, granularity);
    try {
      map.setLayoutProperty(layerId, "visibility", rule.visibility);
      if (base.kind === "poi-primary") {
        map.setFilter(layerId, (rule.filter ?? null) as never);
      }
      for (const [key, value] of Object.entries(rule.paint)) {
        if (value !== undefined) {
          map.setPaintProperty(layerId, key as TrackedPaintKey, value as never);
        }
      }
    } catch {
      // Skip layers whose paint properties are unsupported by a given layer type.
    }
  }
}

let cachedRawVectorStyle: StyleSpecification | null = null;

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export async function loadTintedVectorStyle(
  granularity: MapGranularity,
  signal?: AbortSignal,
): Promise<{
  style: StyleSpecification;
  snapshots: Map<string, VectorLayerSnapshot>;
}> {
  if (!cachedRawVectorStyle) {
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    const timeout = window.setTimeout(() => controller.abort(), STYLE_FETCH_TIMEOUT_MS);

    try {
      const response = await fetch(DEFAULT_VECTOR_STYLE_URL, {
        signal: controller.signal,
        headers: { Accept: "application/json" },
      });
      if (!response.ok) {
        throw new Error(`Vector style request failed (${response.status})`);
      }
      const parsed = (await response.json()) as StyleSpecification;
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.layers)) {
        throw new Error("Invalid vector style JSON");
      }
      cachedRawVectorStyle = tintStyleInPlace(parsed);
    } finally {
      window.clearTimeout(timeout);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  const cloned = cloneJson(cachedRawVectorStyle);
  const snapshots = captureSnapshots(cloned);
  applyGranularityToStyleJson(cloned, snapshots, granularity);
  return { style: cloned, snapshots };
}

export type RasterTileConfig = {
  tiles: string[];
  overlayTiles?: string[];
  maxZoom: number;
  attribution: string;
};

export function getRasterTileTemplate(granularity: MapGranularity): RasterTileConfig {
  if (granularity === "minimal") {
    return {
      tiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}",
      ],
      overlayTiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
      ],
      maxZoom: 16,
      attribution: "© Esri · © OpenStreetMap contributors",
    };
  }
  if (granularity === "detailed") {
    return {
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      maxZoom: 19,
      attribution: "© OpenStreetMap contributors",
    };
  }
  return {
    tiles: [
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}",
    ],
    maxZoom: 18,
    attribution: "© Esri · © OpenStreetMap contributors",
  };
}

export function createFallbackRasterStyle(granularity: MapGranularity): StyleSpecification {
  const { tiles, overlayTiles, maxZoom, attribution } = getRasterTileTemplate(granularity);
  const sources: StyleSpecification["sources"] = {
    basemap: {
      type: "raster",
      tiles,
      tileSize: 256,
      attribution,
      maxzoom: maxZoom,
    },
  };
  const layers: StyleSpecification["layers"] = [
    {
      id: "basemap-tiles",
      type: "raster",
      source: "basemap",
    },
  ];
  if (overlayTiles && overlayTiles.length > 0) {
    sources["basemap-labels"] = {
      type: "raster",
      tiles: overlayTiles,
      tileSize: 256,
      maxzoom: maxZoom,
    };
    layers.push({
      id: "basemap-label-tiles",
      type: "raster",
      source: "basemap-labels",
    });
  }
  return {
    version: 8,
    sources,
    layers,
  };
}

// Web Mercator projection helpers for the 2D interactive fallback map (no WebGL2 required).
const TILE_SIZE = 256;

export function lngLatToWorldPx(point: MapPoint, zoom: number): { x: number; y: number } {
  const scale = TILE_SIZE * Math.pow(2, zoom);
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, point.lat));
  const sinLat = Math.sin((clampedLat * Math.PI) / 180);
  const x = ((point.lng + 180) / 360) * scale;
  const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale;
  return { x, y };
}

export function worldPxToLngLat(x: number, y: number, zoom: number): MapPoint {
  const scale = TILE_SIZE * Math.pow(2, zoom);
  const lng = (x / scale) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * y) / scale;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return {
    lat: Number(Math.max(-85.05112878, Math.min(85.05112878, lat)).toFixed(6)),
    lng: Number((((lng + 540) % 360) - 180).toFixed(6)),
  };
}
