import { Crosshair, Minus, Plus } from "lucide-react";
import "maplibre-gl/dist/maplibre-gl.css";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import type {
  GeoJSONSource,
  Map as MapLibreMap,
  Marker as MapLibreMarker,
} from "maplibre-gl";
import type { FeatureCollection } from "geojson";
import { useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode, WheelEvent as ReactWheelEvent } from "react";

import {
  applyGranularityToLiveMap,
  createFallbackRasterStyle,
  getRasterTileTemplate,
  lngLatToWorldPx,
  loadSavedMapGranularity,
  loadTintedVectorStyle,
  saveMapGranularity,
  supportsWebGl2,
  worldPxToLngLat,
  type MapGranularity,
  type VectorLayerSnapshot,
} from "@/lib/map-engine";
import { circleRing, type MapPoint } from "@/map-points";

export type JualokalMapMarker = {
  id: string;
  point: MapPoint;
  kind: "me" | "home-anchor" | "handover" | "handover-invalid" | "public-place" | "seller-area";
  label?: string;
  initials?: string;
  count?: number;
  ariaLabel?: string;
  selected?: boolean;
  draggable?: boolean;
  dataPlaceId?: string;
  onClick?: () => void;
  onDragEnd?: (point: MapPoint) => void;
};

export type JualokalRadiusCircle = {
  center: MapPoint;
  radiusKm: number;
  fillColor?: string;
  lineColor?: string;
};

export type JualokalMapProps = {
  center: MapPoint;
  zoom: number;
  minZoom?: number;
  maxZoom?: number;
  flyToTarget?: { point: MapPoint; zoom?: number; seq: number } | null;
  recenterPoint?: MapPoint;
  recenterZoom?: number;
  radiusCircle?: JualokalRadiusCircle | null;
  markers: JualokalMapMarker[];
  onMapClick?: (point: MapPoint) => void;
  showGranularityControl?: boolean;
  className?: string;
  children?: ReactNode;
};

const RADIUS_SOURCE_ID = "jl-map-radius-source";
const RADIUS_FILL_ID = "jl-map-radius-fill";
const RADIUS_LINE_ID = "jl-map-radius-line";
const TILE_SIZE = 256;

const GRANULARITY_OPTIONS: readonly { id: MapGranularity; label: string }[] = [
  { id: "minimal", label: "Minimal" },
  { id: "balanced", label: "Balanced" },
  { id: "detailed", label: "Detailed" },
];

const PIN_ICON_SVGS = {
  home: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9.5V20h13V9.5"/></svg>`,
  handover: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>`,
  invalid: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 8v5"/><circle cx="12" cy="16.5" r="0.8" fill="currentColor"/></svg>`,
  place: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4" fill="currentColor" stroke="none"/></svg>`,
} as const;

function buildRadiusGeoJson(circle: JualokalRadiusCircle | null): FeatureCollection {
  if (!circle) return { type: "FeatureCollection", features: [] };
  const ring = circleRing(circle.center, circle.radiusKm, 96).map(
    (pt) => [pt.lng, pt.lat] as [number, number],
  );
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {},
        geometry: { type: "Polygon", coordinates: [ring] },
      },
    ],
  };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function buildMarkerInnerHtml(marker: JualokalMapMarker): string {
  if (marker.kind === "me") {
    return `
      <span class="jl-pin-me-pulse" aria-hidden="true"></span>
      <span class="jl-pin-me-dot" aria-hidden="true"></span>
      ${marker.label ? `<span class="jl-pin-me-label">${escapeHtml(marker.label)}</span>` : ""}
    `;
  }

  if (marker.kind === "seller-area") {
    const initials = escapeHtml(marker.initials ?? marker.label?.slice(0, 2).toUpperCase() ?? "S");
    const countBadge =
      typeof marker.count === "number"
        ? `<span class="jl-pin-seller-count" aria-hidden="true">${marker.count}</span>`
        : "";
    const caption = marker.label
      ? `<span class="jl-pin-caption">${escapeHtml(marker.label)}</span>`
      : "";
    return `
      <span class="jl-pin-seller-head">
        <span class="jl-pin-seller-initials">${initials}</span>
        ${countBadge}
      </span>
      <span class="jl-pin-stem" aria-hidden="true"></span>
      <span class="jl-pin-shadow" aria-hidden="true"></span>
      ${caption}
    `;
  }

  if (marker.kind === "public-place") {
    const labelHtml = marker.label
      ? `<span class="jl-pin-place-label">${escapeHtml(marker.label)}</span>`
      : "";
    return `
      <span class="jl-pin-place-head" aria-hidden="true">${PIN_ICON_SVGS.place}</span>
      <span class="jl-pin-stem jl-pin-stem--sm" aria-hidden="true"></span>
      <span class="jl-pin-shadow jl-pin-shadow--sm" aria-hidden="true"></span>
      ${labelHtml}
    `;
  }

  const iconSvg =
    marker.kind === "home-anchor"
      ? PIN_ICON_SVGS.home
      : marker.kind === "handover-invalid"
        ? PIN_ICON_SVGS.invalid
        : PIN_ICON_SVGS.handover;
  const labelHtml = marker.label
    ? `<span class="jl-pin-caption">${escapeHtml(marker.label)}</span>`
    : "";

  return `
    ${labelHtml}
    <span class="jl-pin-head" aria-hidden="true">
      <span class="jl-pin-head-inner">${iconSvg}</span>
    </span>
    <span class="jl-pin-stem" aria-hidden="true"></span>
    <span class="jl-pin-shadow" aria-hidden="true"></span>
  `;
}

function getMarkerClassName(marker: JualokalMapMarker): string {
  const classes = ["jl-pin", `jl-pin--${marker.kind}`];
  if (marker.selected) classes.push("is-selected");
  if (marker.draggable) classes.push("is-draggable");
  if (marker.kind === "public-place") classes.push("handover-place-pin");
  if (marker.kind === "seller-area") classes.push("buyer-seller-pin-v2");
  return classes.join(" ");
}

function createMarkerDomElement(marker: JualokalMapMarker): HTMLElement {
  const isButton = Boolean(marker.onClick);
  const el = document.createElement(isButton ? "button" : "div");
  if (el instanceof HTMLButtonElement) {
    el.type = "button";
  }
  el.className = getMarkerClassName(marker);
  if (marker.ariaLabel) {
    el.setAttribute("aria-label", marker.ariaLabel);
  }
  if (marker.kind === "public-place") {
    el.setAttribute("aria-pressed", String(Boolean(marker.selected)));
  }
  if (marker.dataPlaceId) {
    el.dataset.placeId = marker.dataPlaceId;
  }
  el.innerHTML = buildMarkerInnerHtml(marker);
  if (marker.onClick) {
    el.addEventListener("click", (event) => {
      event.stopPropagation();
      marker.onClick?.();
    });
  }
  return el;
}

function MapOverlayControls({
  granularity,
  onGranularityChange,
  onRecenter,
  onZoomIn,
  onZoomOut,
  showGranularityControl,
}: {
  granularity: MapGranularity;
  onGranularityChange: (next: MapGranularity) => void;
  onRecenter: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  showGranularityControl: boolean;
}) {
  return (
    <>
      {showGranularityControl ? (
        <div
          aria-label="Map detail level"
          className="jl-map-granularity"
          role="group"
        >
          {GRANULARITY_OPTIONS.map((option) => (
            <button
              aria-pressed={granularity === option.id}
              className="jl-map-granularity-btn"
              key={option.id}
              onClick={() => onGranularityChange(option.id)}
              type="button"
            >
              {option.label}
            </button>
          ))}
        </div>
      ) : null}

      <div aria-label="Map camera controls" className="jl-map-controls-br" role="group">
        <button
          aria-label="Zoom in"
          className="jl-map-ctrl-btn"
          onClick={onZoomIn}
          title="Zoom in"
          type="button"
        >
          <Plus aria-hidden="true" className="size-4" />
        </button>
        <button
          aria-label="Zoom out"
          className="jl-map-ctrl-btn"
          onClick={onZoomOut}
          title="Zoom out"
          type="button"
        >
          <Minus aria-hidden="true" className="size-4" />
        </button>
        <button
          aria-label="Recenter map"
          className="jl-map-ctrl-btn jl-map-ctrl-btn--recenter"
          onClick={onRecenter}
          title="Recenter map"
          type="button"
        >
          <Crosshair aria-hidden="true" className="size-4" />
        </button>
      </div>
    </>
  );
}

/**
 * Interactive 2D Web Mercator slippy-tile fallback used automatically when
 * WebGL2 is unavailable (e.g. hardware acceleration disabled or software GPU).
 */
function SlippyFallbackMap({
  center,
  zoom,
  minZoom,
  maxZoom,
  flyToTarget,
  recenterPoint,
  recenterZoom,
  radiusCircle,
  markers,
  onMapClick,
  granularity,
  onGranularityChange,
  showGranularityControl,
  children,
}: {
  center: MapPoint;
  zoom: number;
  minZoom: number;
  maxZoom: number;
  flyToTarget?: { point: MapPoint; zoom?: number; seq: number } | null;
  recenterPoint: MapPoint;
  recenterZoom: number;
  radiusCircle?: JualokalRadiusCircle | null;
  markers: JualokalMapMarker[];
  onMapClick?: (point: MapPoint) => void;
  granularity: MapGranularity;
  onGranularityChange: (next: MapGranularity) => void;
  showGranularityControl: boolean;
  children?: ReactNode;
}) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 640, height: 420 });
  const [camCenter, setCamCenter] = useState<MapPoint>(center);
  const [camZoom, setCamZoom] = useState<number>(Math.round(zoom));
  const [draggingPinId, setDraggingPinId] = useState<string | null>(null);
  const [draggingPinPoint, setDraggingPinPoint] = useState<MapPoint | null>(null);

  const panStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startWorldX: number;
    startWorldY: number;
    moved: boolean;
  } | null>(null);

  useEffect(() => {
    setCamCenter(center);
  }, [center.lat, center.lng]);

  useEffect(() => {
    if (!flyToTarget) return;
    setCamCenter(flyToTarget.point);
    if (typeof flyToTarget.zoom === "number") {
      setCamZoom(Math.max(minZoom, Math.min(maxZoom, Math.round(flyToTarget.zoom))));
    }
  }, [flyToTarget?.seq, flyToTarget?.point.lat, flyToTarget?.point.lng, flyToTarget?.zoom, minZoom, maxZoom]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setSize({ width: rect.width, height: rect.height });
      }
    };
    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const intZoom = Math.max(minZoom, Math.min(maxZoom, Math.round(camZoom)));
  const centerWorld = lngLatToWorldPx(camCenter, intZoom);
  const { tiles: tileTemplates, overlayTiles, maxZoom: maxTileZoom, attribution } =
    getRasterTileTemplate(granularity);

  const visibleTiles = useMemo(() => {
    const fetchZoom = Math.min(intZoom, maxTileZoom);
    const overzoomScale = Math.pow(2, intZoom - fetchZoom);
    const renderedTileSize = TILE_SIZE * overzoomScale;
    const halfW = size.width / 2;
    const halfH = size.height / 2;
    const minTileX = Math.floor((centerWorld.x - halfW) / renderedTileSize) - 1;
    const maxTileX = Math.floor((centerWorld.x + halfW) / renderedTileSize) + 1;
    const minTileY = Math.floor((centerWorld.y - halfH) / renderedTileSize) - 1;
    const maxTileY = Math.floor((centerWorld.y + halfH) / renderedTileSize) + 1;
    const maxIndex = Math.pow(2, fetchZoom);

    const list: {
      key: string;
      url: string;
      overlayUrl?: string;
      left: number;
      top: number;
      size: number;
    }[] = [];
    for (let tx = minTileX; tx <= maxTileX; tx++) {
      for (let ty = minTileY; ty <= maxTileY; ty++) {
        if (ty < 0 || ty >= maxIndex) continue;
        const wrappedX = ((tx % maxIndex) + maxIndex) % maxIndex;
        const tpl = tileTemplates[Math.abs(tx + ty) % tileTemplates.length] ?? tileTemplates[0];
        const url = tpl
          .replace("{z}", String(fetchZoom))
          .replace("{x}", String(wrappedX))
          .replace("{y}", String(ty));
        const overlayTpl = overlayTiles?.[Math.abs(tx + ty) % overlayTiles.length];
        const overlayUrl = overlayTpl
          ? overlayTpl
              .replace("{z}", String(fetchZoom))
              .replace("{x}", String(wrappedX))
              .replace("{y}", String(ty))
          : undefined;
        list.push({
          key: `${granularity}-${fetchZoom}-${tx}-${ty}`,
          url,
          overlayUrl,
          left: tx * renderedTileSize - centerWorld.x + halfW,
          top: ty * renderedTileSize - centerWorld.y + halfH,
          size: renderedTileSize,
        });
      }
    }
    return list;
  }, [
    centerWorld.x,
    centerWorld.y,
    granularity,
    intZoom,
    maxTileZoom,
    overlayTiles,
    size.height,
    size.width,
    tileTemplates,
  ]);

  const radiusPolygonPoints = useMemo(() => {
    if (!radiusCircle) return null;
    const halfW = size.width / 2;
    const halfH = size.height / 2;
    return circleRing(radiusCircle.center, radiusCircle.radiusKm, 72)
      .map((pt) => {
        const w = lngLatToWorldPx(pt, intZoom);
        return `${(w.x - centerWorld.x + halfW).toFixed(1)},${(w.y - centerWorld.y + halfH).toFixed(1)}`;
      })
      .join(" ");
  }, [centerWorld.x, centerWorld.y, intZoom, radiusCircle, size.height, size.width]);

  function clientToLngLat(clientX: number, clientY: number): MapPoint | null {
    const el = stageRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const dx = clientX - rect.left - rect.width / 2;
    const dy = clientY - rect.top - rect.height / 2;
    return worldPxToLngLat(centerWorld.x + dx, centerWorld.y + dy, intZoom);
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest("button, input, a, .jl-map-granularity, .jl-map-controls-br, .seller-map-overlay-top")) {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    panStateRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startWorldX: centerWorld.x,
      startWorldY: centerWorld.y,
      moved: false,
    };
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const pan = panStateRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    const dx = event.clientX - pan.startX;
    const dy = event.clientY - pan.startY;
    if (Math.hypot(dx, dy) > 4) {
      pan.moved = true;
    }
    if (pan.moved) {
      setCamCenter(worldPxToLngLat(pan.startWorldX - dx, pan.startWorldY - dy, intZoom));
    }
  }

  function handlePointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const pan = panStateRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    panStateRef.current = null;
    if (!pan.moved && onMapClick) {
      const point = clientToLngLat(event.clientX, event.clientY);
      if (point) onMapClick(point);
    }
  }

  function handleWheel(event: ReactWheelEvent<HTMLDivElement>) {
    const delta = event.deltaY < 0 ? 1 : -1;
    setCamZoom((current) => Math.max(minZoom, Math.min(maxZoom, current + delta)));
  }

  return (
    <div
      className="jl-slippy-stage"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onWheel={handleWheel}
      ref={stageRef}
    >
      {/* Interactive canvas element kept for click compatibility */}
      <canvas
        aria-hidden="true"
        className="jl-slippy-hit-canvas"
        height={Math.round(size.height)}
        width={Math.round(size.width)}
      />

      <div aria-hidden="true" className={`jl-slippy-tiles jl-slippy-tiles--${granularity}`}>
        {visibleTiles.map((tile) => (
          <img
            alt=""
            className="jl-slippy-tile"
            decoding="async"
            draggable={false}
            key={tile.key}
            src={tile.url}
            style={{
              width: `${tile.size}px`,
              height: `${tile.size}px`,
              transform: `translate3d(${Math.round(tile.left)}px, ${Math.round(tile.top)}px, 0)`,
            }}
          />
        ))}
        {visibleTiles.map((tile) =>
          tile.overlayUrl ? (
            <img
              alt=""
              className="jl-slippy-tile"
              decoding="async"
              draggable={false}
              key={`${tile.key}-label`}
              src={tile.overlayUrl}
              style={{
                width: `${tile.size}px`,
                height: `${tile.size}px`,
                transform: `translate3d(${Math.round(tile.left)}px, ${Math.round(tile.top)}px, 0)`,
              }}
            />
          ) : null,
        )}
      </div>

      {radiusPolygonPoints ? (
        <svg aria-hidden="true" className="jl-slippy-overlay-svg">
          <polygon
            fill={radiusCircle?.fillColor ?? "#173c2b"}
            fillOpacity={0.09}
            points={radiusPolygonPoints}
            stroke={radiusCircle?.lineColor ?? "#173c2b"}
            strokeDasharray="6 4"
            strokeWidth="2"
          />
        </svg>
      ) : null}

      <div className="jl-slippy-markers">
        {markers.map((marker) => {
          const activePoint =
            draggingPinId === marker.id && draggingPinPoint ? draggingPinPoint : marker.point;
          const world = lngLatToWorldPx(activePoint, intZoom);
          const left = world.x - centerWorld.x + size.width / 2;
          const top = world.y - centerWorld.y + size.height / 2;
          const isMe = marker.kind === "me";
          const isDragging = draggingPinId === marker.id;
          const className = `${getMarkerClassName(marker)}${isDragging ? " is-dragging" : ""}`;
          const style = {
            left: `${left}px`,
            top: `${top}px`,
            transform: isMe ? "translate(-50%, -50%)" : "translate(-50%, -100%)",
          };

          const dragHandlers = marker.draggable
            ? {
                onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
                  event.stopPropagation();
                  event.currentTarget.setPointerCapture(event.pointerId);
                  setDraggingPinId(marker.id);
                  setDraggingPinPoint(marker.point);
                },
                onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
                  if (draggingPinId !== marker.id) return;
                  event.stopPropagation();
                  const next = clientToLngLat(event.clientX, event.clientY);
                  if (next) setDraggingPinPoint(next);
                },
                onPointerUp: (event: ReactPointerEvent<HTMLElement>) => {
                  if (draggingPinId !== marker.id) return;
                  event.stopPropagation();
                  const finalPoint =
                    clientToLngLat(event.clientX, event.clientY) ?? draggingPinPoint ?? marker.point;
                  setDraggingPinId(null);
                  setDraggingPinPoint(null);
                  marker.onDragEnd?.(finalPoint);
                },
              }
            : {};

          if (marker.onClick) {
            return (
              <button
                aria-label={marker.ariaLabel}
                aria-pressed={marker.kind === "public-place" ? Boolean(marker.selected) : undefined}
                className={className}
                dangerouslySetInnerHTML={{ __html: buildMarkerInnerHtml(marker) }}
                data-place-id={marker.dataPlaceId}
                key={marker.id}
                onClick={(event) => {
                  event.stopPropagation();
                  marker.onClick?.();
                }}
                style={style}
                type="button"
                {...dragHandlers}
              />
            );
          }

          return (
            <div
              aria-label={marker.ariaLabel}
              className={className}
              dangerouslySetInnerHTML={{ __html: buildMarkerInnerHtml(marker) }}
              key={marker.id}
              style={style}
              {...dragHandlers}
            />
          );
        })}
      </div>

      <span className="jl-slippy-attribution">{attribution}</span>

      <MapOverlayControls
        granularity={granularity}
        onGranularityChange={onGranularityChange}
        onRecenter={() => {
          setCamCenter(recenterPoint);
        }}
        onZoomIn={() => setCamZoom((z) => Math.min(maxZoom, z + 1))}
        onZoomOut={() => setCamZoom((z) => Math.max(minZoom, z - 1))}
        showGranularityControl={showGranularityControl}
      />

      {children}
    </div>
  );
}

export function JualokalMap({
  center,
  zoom,
  minZoom = 5,
  maxZoom = 18,
  flyToTarget = null,
  recenterPoint,
  recenterZoom,
  radiusCircle = null,
  markers,
  onMapClick,
  showGranularityControl = true,
  className = "",
  children,
}: JualokalMapProps) {
  const [granularity, setGranularity] = useState<MapGranularity>(() => loadSavedMapGranularity());
  const [engineMode, setEngineMode] = useState<"detecting" | "webgl" | "slippy">("detecting");
  const [mapReady, setMapReady] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const maplibreRef = useRef<typeof import("maplibre-gl") | null>(null);
  const snapshotsRef = useRef<Map<string, VectorLayerSnapshot> | null>(null);
  const usingVectorRef = useRef(false);
  const mapReadyRef = useRef(false);
  const markersRef = useRef<MapLibreMarker[]>([]);
  const onMapClickRef = useRef(onMapClick);
  onMapClickRef.current = onMapClick;
  const radiusCircleRef = useRef(radiusCircle);
  radiusCircleRef.current = radiusCircle;

  const effectiveRecenterPoint = recenterPoint ?? center;
  const effectiveRecenterZoom = recenterZoom ?? zoom;

  function handleGranularityChange(next: MapGranularity) {
    setGranularity(next);
    saveMapGranularity(next);
  }

  useEffect(() => {
    setEngineMode(supportsWebGl2() ? "webgl" : "slippy");
  }, []);

  useEffect(() => {
    if (engineMode !== "webgl") return;
    const container = containerRef.current;
    if (!container) return;

    let cancelled = false;
    const abortController = new AbortController();
    let map: MapLibreMap | null = null;
    let resizeObserver: ResizeObserver | null = null;

    function ensureRadiusLayers(instance: MapLibreMap) {
      const circle = radiusCircleRef.current;
      const geojson = buildRadiusGeoJson(circle);
      const existing = instance.getSource(RADIUS_SOURCE_ID) as GeoJSONSource | undefined;
      if (existing) {
        existing.setData(geojson);
        return;
      }
      instance.addSource(RADIUS_SOURCE_ID, {
        type: "geojson",
        data: geojson,
      });
      instance.addLayer({
        id: RADIUS_FILL_ID,
        type: "fill",
        source: RADIUS_SOURCE_ID,
        paint: {
          "fill-color": circle?.fillColor ?? "#173c2b",
          "fill-opacity": 0.085,
        },
      });
      instance.addLayer({
        id: RADIUS_LINE_ID,
        type: "line",
        source: RADIUS_SOURCE_ID,
        paint: {
          "line-color": circle?.lineColor ?? "#173c2b",
          "line-width": 1.8,
          "line-dasharray": [4, 3],
        },
      });
    }

    async function initWebGlMap() {
      try {
        const [maplibre, styleResult] = await Promise.all([
          import("maplibre-gl"),
          loadTintedVectorStyle(granularity, abortController.signal).catch((err) => {
            console.warn("[JualokalMap] Vector style unavailable, falling back to keyless raster:", err);
            return null;
          }),
        ]);
        if (cancelled || !container) return;

        maplibreRef.current = maplibre;
        maplibre.setWorkerUrl(maplibreWorkerUrl);

        usingVectorRef.current = Boolean(styleResult);
        snapshotsRef.current = styleResult?.snapshots ?? null;

        const initialStyle = styleResult
          ? styleResult.style
          : createFallbackRasterStyle(granularity);

        map = new maplibre.Map({
          container,
          style: initialStyle,
          center: [center.lng, center.lat],
          zoom,
          minZoom,
          maxZoom,
          dragRotate: false,
          pitchWithRotate: false,
          touchPitch: false,
        });
        mapRef.current = map;

        map.on("style.load", () => {
          if (cancelled || !map) return;
          ensureRadiusLayers(map);
          mapReadyRef.current = true;
          setMapReady(true);
        });

        map.on("error", (event) => {
          if (cancelled || !map) return;
          if (!mapReadyRef.current && usingVectorRef.current) {
            console.warn("[JualokalMap] Vector style failed before ready, switching to keyless raster:", event.error);
            usingVectorRef.current = false;
            snapshotsRef.current = null;
            map.setStyle(createFallbackRasterStyle(granularity));
          }
        });

        map.on("click", (event) => {
          onMapClickRef.current?.({
            lat: Number(event.lngLat.lat.toFixed(6)),
            lng: Number(event.lngLat.lng.toFixed(6)),
          });
        });

        resizeObserver = new ResizeObserver(() => {
          map?.resize();
        });
        resizeObserver.observe(container);
      } catch (err) {
        console.warn("[JualokalMap] WebGL2 map initialization failed, switching to 2D fallback:", err);
        if (!cancelled) {
          setEngineMode("slippy");
        }
      }
    }

    void initWebGlMap();

    return () => {
      cancelled = true;
      abortController.abort();
      resizeObserver?.disconnect();
      for (const marker of markersRef.current) marker.remove();
      markersRef.current = [];
      map?.remove();
      mapRef.current = null;
      maplibreRef.current = null;
      snapshotsRef.current = null;
      mapReadyRef.current = false;
      setMapReady(false);
    };
    // Initialize WebGL map once when engineMode enters "webgl".
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engineMode]);

  // Apply granularity changes live on MapLibre without re-initializing.
  useEffect(() => {
    const map = mapRef.current;
    if (engineMode !== "webgl" || !map || !mapReady) return;
    if (usingVectorRef.current && snapshotsRef.current) {
      applyGranularityToLiveMap(map, snapshotsRef.current, granularity);
    } else {
      map.setStyle(createFallbackRasterStyle(granularity));
    }
  }, [engineMode, granularity, mapReady]);

  // Keep center synced when center prop changes.
  useEffect(() => {
    const map = mapRef.current;
    if (engineMode !== "webgl" || !map || !mapReady) return;
    map.easeTo({ center: [center.lng, center.lat], duration: 320 });
  }, [engineMode, center.lat, center.lng, mapReady]);

  // Smooth flyTo for explicit search or marker selection.
  useEffect(() => {
    const map = mapRef.current;
    if (engineMode !== "webgl" || !map || !mapReady || !flyToTarget) return;
    map.easeTo({
      center: [flyToTarget.point.lng, flyToTarget.point.lat],
      zoom: flyToTarget.zoom ?? map.getZoom(),
      duration: 420,
    });
  }, [engineMode, flyToTarget?.seq, flyToTarget?.point.lat, flyToTarget?.point.lng, flyToTarget?.zoom, mapReady]);

  // Sync radius GeoJSON layer.
  useEffect(() => {
    const map = mapRef.current;
    if (engineMode !== "webgl" || !map || !mapReady) return;
    const source = map.getSource(RADIUS_SOURCE_ID) as GeoJSONSource | undefined;
    source?.setData(buildRadiusGeoJson(radiusCircle));
  }, [engineMode, radiusCircle, mapReady]);

  // Sync Gojek-style physical markers on MapLibre.
  useEffect(() => {
    const map = mapRef.current;
    const maplibre = maplibreRef.current;
    if (engineMode !== "webgl" || !map || !maplibre || !mapReady) return;

    for (const existing of markersRef.current) {
      existing.remove();
    }
    markersRef.current = [];

    for (const item of markers) {
      const el = createMarkerDomElement(item);
      const marker = new maplibre.Marker({
        element: el,
        anchor: item.kind === "me" ? "center" : "bottom",
        draggable: Boolean(item.draggable),
      })
        .setLngLat([item.point.lng, item.point.lat])
        .addTo(map);

      if (item.draggable) {
        marker.on("dragstart", () => {
          el.classList.add("is-dragging");
        });
        marker.on("dragend", () => {
          el.classList.remove("is-dragging");
          const pos = marker.getLngLat();
          item.onDragEnd?.({
            lat: Number(pos.lat.toFixed(6)),
            lng: Number(pos.lng.toFixed(6)),
          });
        });
      }

      markersRef.current.push(marker);
    }
  }, [engineMode, markers, mapReady]);

  if (engineMode === "slippy") {
    return (
      <div className={`jl-map-root ${className}`.trim()}>
        <SlippyFallbackMap
          center={center}
          flyToTarget={flyToTarget}
          granularity={granularity}
          markers={markers}
          maxZoom={maxZoom}
          minZoom={minZoom}
          onGranularityChange={handleGranularityChange}
          onMapClick={onMapClick}
          radiusCircle={radiusCircle}
          recenterPoint={effectiveRecenterPoint}
          recenterZoom={effectiveRecenterZoom}
          showGranularityControl={showGranularityControl}
          zoom={zoom}
        >
          {children}
        </SlippyFallbackMap>
      </div>
    );
  }

  return (
    <div className={`jl-map-root ${className}`.trim()}>
      <div className="seller-map-canvas" ref={containerRef} />

      <MapOverlayControls
        granularity={granularity}
        onGranularityChange={handleGranularityChange}
        onRecenter={() => {
          mapRef.current?.easeTo({
            center: [effectiveRecenterPoint.lng, effectiveRecenterPoint.lat],
            duration: 380,
          });
        }}
        onZoomIn={() => mapRef.current?.zoomIn({ duration: 220 })}
        onZoomOut={() => mapRef.current?.zoomOut({ duration: 220 })}
        showGranularityControl={showGranularityControl}
      />

      {!mapReady ? (
        <div className="seller-map-loading" role="status">
          Loading map…
        </div>
      ) : null}

      {children}
    </div>
  );
}
