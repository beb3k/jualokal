import { Crosshair, Minus, Plus } from "@/components/ui/animated-icons";
import "maplibre-gl/dist/maplibre-gl.css";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import type {
  GeoJSONSource,
  Map as MapLibreMap,
  Marker as MapLibreMarker,
} from "maplibre-gl";
import type { FeatureCollection } from "geojson";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";

import {
  applyGranularityToLiveMap,
  applyGranularityToRasterMap,
  createFallbackRasterStyle,
  getRasterTileTemplate,
  lngLatToWorldPx,
  loadSavedMapGranularity,
  loadSavedMapZoom,
  loadTintedVectorStyle,
  saveMapGranularity,
  saveMapZoom,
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
  onCenterChange?: (point: MapPoint) => void;
  zoomStorageKey?: string;
  showGranularityControl?: boolean;
  className?: string;
  children?: ReactNode;
};

const RADIUS_SOURCE_ID = "jl-map-radius-source";
const RADIUS_FILL_ID = "jl-map-radius-fill";
const RADIUS_LINE_ID = "jl-map-radius-line";
const TILE_SIZE = 256;
const RADIUS_RING_SEGMENTS = 720;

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

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function buildRadiusGeoJson(circle: JualokalRadiusCircle | null): FeatureCollection {
  if (!circle) return { type: "FeatureCollection", features: [] };
  const ring = circleRing(circle.center, circle.radiusKm, RADIUS_RING_SEGMENTS).map(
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

type TileLayerSpec = {
  zoom: number;
  granularity: MapGranularity;
};

type RenderedTile = {
  key: string;
  url: string;
  overlayUrl?: string;
  left: number;
  top: number;
  size: number;
  inViewport: boolean;
};

function computeTilesForLayer(
  layer: TileLayerSpec,
  camCenter: MapPoint,
  camZoom: number,
  viewport: { width: number; height: number },
  marginTiles: number,
): RenderedTile[] {
  const { tiles: tileTemplates, overlayTiles, maxZoom: maxTileZoom } = getRasterTileTemplate(
    layer.granularity,
  );
  const fetchZoom = Math.min(layer.zoom, maxTileZoom);
  const renderedTileSize = TILE_SIZE * Math.pow(2, camZoom - fetchZoom);
  const centerWorld = lngLatToWorldPx(camCenter, camZoom);
  const halfW = viewport.width / 2;
  const halfH = viewport.height / 2;

  const visMinX = Math.floor((centerWorld.x - halfW) / renderedTileSize);
  const visMaxX = Math.floor((centerWorld.x + halfW) / renderedTileSize);
  const visMinY = Math.floor((centerWorld.y - halfH) / renderedTileSize);
  const visMaxY = Math.floor((centerWorld.y + halfH) / renderedTileSize);

  const minTileX = visMinX - marginTiles;
  const maxTileX = visMaxX + marginTiles;
  const minTileY = visMinY - marginTiles;
  const maxTileY = visMaxY + marginTiles;
  const maxIndex = Math.pow(2, fetchZoom);

  const list: RenderedTile[] = [];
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
        key: `${layer.granularity}-${fetchZoom}-${tx}-${ty}`,
        url,
        overlayUrl,
        left: tx * renderedTileSize - centerWorld.x + halfW,
        top: ty * renderedTileSize - centerWorld.y + halfH,
        size: renderedTileSize,
        inViewport: tx >= visMinX && tx <= visMaxX && ty >= visMinY && ty <= visMaxY,
      });
    }
  }
  return list;
}

/**
 * Interactive 2D Web Mercator slippy-tile map used automatically when WebGL2 is
 * unavailable. Features smooth eased rAF camera panning/zooming, continuous
 * fractional zoom scaling, and a two-layer retain-until-loaded tile stack so
 * already-loaded tiles stay visible underneath while target tiles crossfade in.
 */
function SlippyFallbackMap({
  center,
  zoom,
  minZoom,
  maxZoom,
  flyToTarget,
  recenterPoint,
  radiusCircle,
  markers,
  onMapClick,
  onCenterChange,
  onZoomChange,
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
  radiusCircle?: JualokalRadiusCircle | null;
  markers: JualokalMapMarker[];
  onMapClick?: (point: MapPoint) => void;
  onCenterChange?: (point: MapPoint) => void;
  onZoomChange?: (zoom: number) => void;
  granularity: MapGranularity;
  onGranularityChange: (next: MapGranularity) => void;
  showGranularityControl: boolean;
  children?: ReactNode;
}) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 640, height: 420 });
  const initialZoom = Math.max(minZoom, Math.min(maxZoom, zoom));
  const [camera, setCamera] = useState<{ center: MapPoint; zoom: number }>({
    center,
    zoom: initialZoom,
  });
  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  const onCenterChangeRef = useRef(onCenterChange);
  onCenterChangeRef.current = onCenterChange;
  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;

  useEffect(() => {
    onCenterChangeRef.current?.({
      lat: Number(camera.center.lat.toFixed(6)),
      lng: Number(camera.center.lng.toFixed(6)),
    });
  }, [camera.center.lat, camera.center.lng]);

  // Target camera tracks the destination of any in-flight animation so rapid
  // +/- clicks or scroll ticks compound smoothly without jumping.
  const targetCameraRef = useRef(camera);
  const animRafRef = useRef<number | null>(null);

  const [targetLayer, setTargetLayer] = useState<TileLayerSpec>({
    zoom: Math.round(initialZoom),
    granularity,
  });
  const [backdropLayer, setBackdropLayer] = useState<TileLayerSpec | null>(null);

  const loadedUrlsRef = useRef<Set<string>>(new Set());
  const [loadedTick, setLoadedTick] = useState(0);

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

  const cancelAnimation = useCallback(() => {
    if (animRafRef.current !== null) {
      window.cancelAnimationFrame(animRafRef.current);
      animRafRef.current = null;
    }
  }, []);

  const promoteTargetLayer = useCallback((nextZoom: number, nextGranularity: MapGranularity) => {
    const roundedZoom = Math.max(minZoom, Math.min(maxZoom, Math.round(nextZoom)));
    setTargetLayer((current) => {
      if (current.zoom === roundedZoom && current.granularity === nextGranularity) {
        return current;
      }
      setBackdropLayer(current);
      return { zoom: roundedZoom, granularity: nextGranularity };
    });
  }, [maxZoom, minZoom]);

  const animateCameraTo = useCallback(
    (nextCenter: MapPoint, nextZoom: number, durationMs: number) => {
      cancelAnimation();
      const clampedZoom = Math.max(minZoom, Math.min(maxZoom, nextZoom));
      if (Math.abs(clampedZoom - targetCameraRef.current.zoom) > 0.001) {
        onZoomChangeRef.current?.(clampedZoom);
      }
      targetCameraRef.current = { center: nextCenter, zoom: clampedZoom };

      // Start fetching destination tiles on frame 1 so they are ready as zoom settles.
      promoteTargetLayer(clampedZoom, granularity);

      const effectiveDuration = prefersReducedMotion() ? 0 : durationMs;
      if (effectiveDuration <= 0) {
        setCamera({ center: nextCenter, zoom: clampedZoom });
        return;
      }

      const start = cameraRef.current;
      const startW0 = lngLatToWorldPx(start.center, 0);
      const endW0 = lngLatToWorldPx(nextCenter, 0);
      const startZoom = start.zoom;
      const deltaZoom = clampedZoom - startZoom;
      const startTime = performance.now();

      const step = (now: number) => {
        const rawT = Math.min(1, (now - startTime) / effectiveDuration);
        const eased = easeOutCubic(rawT);
        const curW0X = startW0.x + (endW0.x - startW0.x) * eased;
        const curW0Y = startW0.y + (endW0.y - startW0.y) * eased;
        const curZoom = startZoom + deltaZoom * eased;

        setCamera({
          center: worldPxToLngLat(curW0X, curW0Y, 0),
          zoom: curZoom,
        });

        if (rawT < 1) {
          animRafRef.current = window.requestAnimationFrame(step);
        } else {
          animRafRef.current = null;
          setCamera({ center: nextCenter, zoom: clampedZoom });
        }
      };

      animRafRef.current = window.requestAnimationFrame(step);
    },
    [cancelAnimation, granularity, maxZoom, minZoom, promoteTargetLayer],
  );

  useEffect(() => () => cancelAnimation(), [cancelAnimation]);

  // Keep granularity in sync with retained backdrop so switching Minimal/Balanced/Detailed crossfades cleanly.
  useEffect(() => {
    promoteTargetLayer(targetCameraRef.current.zoom, granularity);
  }, [granularity, promoteTargetLayer]);

  // Smooth pan when external center prop changes (e.g. location acquired).
  const initialCenterRef = useRef(center);
  useEffect(() => {
    if (
      initialCenterRef.current.lat === center.lat &&
      initialCenterRef.current.lng === center.lng
    ) {
      return;
    }
    initialCenterRef.current = center;
    animateCameraTo(center, targetCameraRef.current.zoom, 520);
  }, [center.lat, center.lng, animateCameraTo]);

  // Smooth flyTo on search selection or seller focus.
  useEffect(() => {
    if (!flyToTarget) return;
    const nextZoom =
      typeof flyToTarget.zoom === "number" ? flyToTarget.zoom : targetCameraRef.current.zoom;
    animateCameraTo(flyToTarget.point, nextZoom, 560);
  }, [
    flyToTarget?.seq,
    flyToTarget?.point.lat,
    flyToTarget?.point.lng,
    flyToTarget?.zoom,
    animateCameraTo,
  ]);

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

  const centerWorld = lngLatToWorldPx(camera.center, camera.zoom);
  const { attribution } = getRasterTileTemplate(granularity);

  // Prefetch 1 extra tile around the viewport so short pans have zero blank edges.
  // Order visible viewport tiles first so the browser downloads them before offscreen margin tiles.
  const targetTiles = useMemo(() => {
    const tiles = computeTilesForLayer(targetLayer, camera.center, camera.zoom, size, 1);
    tiles.sort((a, b) => Number(b.inViewport) - Number(a.inViewport));
    return tiles;
  }, [camera.center, camera.zoom, size, targetLayer]);

  const backdropTiles = useMemo(() => {
    if (
      !backdropLayer ||
      (backdropLayer.zoom === targetLayer.zoom &&
        backdropLayer.granularity === targetLayer.granularity)
    ) {
      return [];
    }
    return computeTilesForLayer(backdropLayer, camera.center, camera.zoom, size, 0);
  }, [backdropLayer, camera.center, camera.zoom, size, targetLayer]);

  // Retire the backdrop layer once every visible tile in the active target layer has loaded.
  useEffect(() => {
    if (!backdropLayer) return;
    const viewportTiles = targetTiles.filter((tile) => tile.inViewport);
    if (viewportTiles.length === 0) return;
    const allLoaded = viewportTiles.every((tile) => loadedUrlsRef.current.has(tile.url));
    if (allLoaded) {
      const timer = window.setTimeout(() => {
        setBackdropLayer(null);
      }, 150);
      return () => window.clearTimeout(timer);
    }
  }, [backdropLayer, loadedTick, targetTiles]);

  const handleTileLoaded = useCallback((url: string) => {
    if (loadedUrlsRef.current.has(url)) return;
    // Cap in-memory loaded URL cache so long sessions stay lean.
    if (loadedUrlsRef.current.size > 900) {
      loadedUrlsRef.current.clear();
    }
    loadedUrlsRef.current.add(url);
    setLoadedTick((n) => n + 1);
  }, []);

  // Prewarm visible viewport tiles for the two inactive granularity levels while idle so
  // clicking Minimal / Balanced / Detailed switches almost instantaneously from cache.
  const prewarmedUrlsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!showGranularityControl) return;
    const viewportLoaded = targetTiles
      .filter((tile) => tile.inViewport)
      .every((tile) => loadedUrlsRef.current.has(tile.url));
    if (!viewportLoaded) return;

    const timer = window.setTimeout(() => {
      const siblingLevels: MapGranularity[] = (
        ["minimal", "balanced", "detailed"] as const
      ).filter((level) => level !== targetLayer.granularity);

      for (const level of siblingLevels) {
        const siblingTiles = computeTilesForLayer(
          { zoom: targetLayer.zoom, granularity: level },
          cameraRef.current.center,
          cameraRef.current.zoom,
          size,
          0,
        );
        for (const tile of siblingTiles) {
          for (const url of tile.overlayUrl ? [tile.url, tile.overlayUrl] : [tile.url]) {
            if (loadedUrlsRef.current.has(url) || prewarmedUrlsRef.current.has(url)) continue;
            if (prewarmedUrlsRef.current.size > 400) {
              prewarmedUrlsRef.current.clear();
            }
            prewarmedUrlsRef.current.add(url);
            const img = new Image();
            img.decoding = "async";
            img.onload = () => handleTileLoaded(url);
            img.onerror = () => handleTileLoaded(url);
            img.src = url;
          }
        }
      }
    }, 320);

    return () => window.clearTimeout(timer);
  }, [
    handleTileLoaded,
    loadedTick,
    showGranularityControl,
    size,
    targetLayer.granularity,
    targetLayer.zoom,
    targetTiles,
  ]);

  const radiusRing = useMemo(
    () => radiusCircle ? circleRing(radiusCircle.center, radiusCircle.radiusKm, RADIUS_RING_SEGMENTS) : [],
    [radiusCircle],
  );
  const radiusPolygonPoints = useMemo(() => {
    if (radiusRing.length === 0) return null;
    const halfW = size.width / 2;
    const halfH = size.height / 2;
    return radiusRing
      .map((pt) => {
        const w = lngLatToWorldPx(pt, camera.zoom);
        return `${(w.x - centerWorld.x + halfW).toFixed(1)},${(w.y - centerWorld.y + halfH).toFixed(1)}`;
      })
      .join(" ");
  }, [camera.zoom, centerWorld.x, centerWorld.y, radiusRing, size.height, size.width]);

  function clientToLngLat(clientX: number, clientY: number): MapPoint | null {
    const el = stageRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const dx = clientX - rect.left - rect.width / 2;
    const dy = clientY - rect.top - rect.height / 2;
    return worldPxToLngLat(centerWorld.x + dx, centerWorld.y + dy, camera.zoom);
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    if (
      (event.target as HTMLElement).closest(
        "button, input, a, .jl-pin--home-anchor, .jl-map-granularity, .jl-map-controls-br, .seller-map-overlay-top, .jl-map-location-prompt",
      )
    ) {
      return;
    }
    cancelAnimation();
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
      const nextCenter = worldPxToLngLat(pan.startWorldX - dx, pan.startWorldY - dy, camera.zoom);
      targetCameraRef.current = { center: nextCenter, zoom: camera.zoom };
      setCamera((current) => ({ ...current, center: nextCenter }));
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

  const handleWheelRef = useRef<(event: WheelEvent) => void>(() => {});
  handleWheelRef.current = (event: WheelEvent) => {
    event.preventDefault();
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const dx = event.clientX - rect.left - rect.width / 2;
    const dy = event.clientY - rect.top - rect.height / 2;

    const step = event.deltaY < 0 ? 0.65 : -0.65;
    const baseTarget = targetCameraRef.current;
    const nextZoom = Math.max(minZoom, Math.min(maxZoom, baseTarget.zoom + step));
    if (Math.abs(nextZoom - baseTarget.zoom) < 0.01) return;

    // Anchor zoom smoothly toward the cursor position.
    const curWorld = lngLatToWorldPx(cameraRef.current.center, cameraRef.current.zoom);
    const cursorGeo = worldPxToLngLat(curWorld.x + dx, curWorld.y + dy, cameraRef.current.zoom);
    const cursorAtNext = lngLatToWorldPx(cursorGeo, nextZoom);
    const nextCenter = worldPxToLngLat(cursorAtNext.x - dx, cursorAtNext.y - dy, nextZoom);

    animateCameraTo(nextCenter, nextZoom, 240);
  };

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const listener = (event: WheelEvent) => handleWheelRef.current(event);
    el.addEventListener("wheel", listener, { passive: false });
    return () => el.removeEventListener("wheel", listener);
  }, []);

  function handleStepZoom(delta: 1 | -1) {
    const baseTarget = targetCameraRef.current;
    const nextZoom = Math.max(
      minZoom,
      Math.min(maxZoom, Math.round(baseTarget.zoom) + delta),
    );
    animateCameraTo(baseTarget.center, nextZoom, 340);
  }

  return (
    <div
      className="jl-slippy-stage"
      data-camera-lat={camera.center.lat.toFixed(5)}
      data-camera-lng={camera.center.lng.toFixed(5)}
      data-camera-zoom={camera.zoom.toFixed(2)}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      ref={stageRef}
    >
      {/* Interactive canvas element kept for click compatibility */}
      <canvas
        aria-hidden="true"
        className="jl-slippy-hit-canvas"
        height={Math.round(size.height)}
        width={Math.round(size.width)}
      />

      {/* Retained backdrop zoom/granularity layer: scales smoothly at 60fps so no blank flash appears */}
      {backdropLayer && backdropTiles.length > 0 ? (
        <div
          aria-hidden="true"
          className={`jl-slippy-tiles jl-slippy-tiles--backdrop jl-slippy-tiles--${backdropLayer.granularity}`}
        >
          {backdropTiles.map((tile) => (
            <img
              alt=""
              className="jl-slippy-tile is-loaded"
              decoding="async"
              draggable={false}
              key={`bg-${tile.key}`}
              src={tile.url}
              style={{
                width: `${tile.size + 0.75}px`,
                height: `${tile.size + 0.75}px`,
                transform: `translate3d(${tile.left}px, ${tile.top}px, 0)`,
              }}
            />
          ))}
        </div>
      ) : null}

      {/* Active target tile layer: tiles crossfade in smoothly as each finishes loading */}
      <div
        aria-hidden="true"
        className={`jl-slippy-tiles jl-slippy-tiles--active jl-slippy-tiles--${targetLayer.granularity}`}
      >
        {targetTiles.map((tile) => {
          const isLoaded = loadedUrlsRef.current.has(tile.url);
          return (
            <img
              alt=""
              className={`jl-slippy-tile${isLoaded ? " is-loaded" : ""}`}
              decoding="async"
              draggable={false}
              fetchPriority={tile.inViewport ? "high" : "low"}
              key={tile.key}
              onError={() => handleTileLoaded(tile.url)}
              onLoad={() => handleTileLoaded(tile.url)}
              ref={(img) => {
                if (img && img.complete && img.naturalWidth > 0) {
                  handleTileLoaded(tile.url);
                }
              }}
              src={tile.url}
              style={{
                width: `${tile.size + 0.75}px`,
                height: `${tile.size + 0.75}px`,
                transform: `translate3d(${tile.left}px, ${tile.top}px, 0)`,
              }}
            />
          );
        })}
        {targetTiles.map((tile) =>
          tile.overlayUrl && tile.inViewport ? (
            <img
              alt=""
              className={`jl-slippy-tile${loadedUrlsRef.current.has(tile.overlayUrl) ? " is-loaded" : ""}`}
              decoding="async"
              draggable={false}
              fetchPriority="high"
              key={`${tile.key}-label`}
              onError={() => handleTileLoaded(tile.overlayUrl!)}
              onLoad={() => handleTileLoaded(tile.overlayUrl!)}
              ref={(img) => {
                if (img && img.complete && img.naturalWidth > 0) {
                  handleTileLoaded(tile.overlayUrl!);
                }
              }}
              src={tile.overlayUrl}
              style={{
                width: `${tile.size + 0.75}px`,
                height: `${tile.size + 0.75}px`,
                transform: `translate3d(${tile.left}px, ${tile.top}px, 0)`,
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
          const world = lngLatToWorldPx(activePoint, camera.zoom);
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
                  cancelAnimation();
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
          animateCameraTo(recenterPoint, targetCameraRef.current.zoom, 600);
        }}
        onZoomIn={() => handleStepZoom(1)}
        onZoomOut={() => handleStepZoom(-1)}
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
  radiusCircle = null,
  markers,
  onMapClick,
  onCenterChange,
  zoomStorageKey,
  showGranularityControl = true,
  className = "",
  children,
}: JualokalMapProps) {
  const [granularity, setGranularity] = useState<MapGranularity>("balanced");
  const [savedZoom, setSavedZoom] = useState<number | null>(null);
  const [engineMode, setEngineMode] = useState<"detecting" | "webgl" | "slippy">("detecting");
  const [mapReady, setMapReady] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const maplibreRef = useRef<typeof import("maplibre-gl") | null>(null);
  const snapshotsRef = useRef<Map<string, VectorLayerSnapshot> | null>(null);
  const granularityRef = useRef<MapGranularity>(granularity);
  granularityRef.current = granularity;
  const savedZoomRef = useRef<number | null>(savedZoom);
  savedZoomRef.current = savedZoom;
  const zoomStorageKeyRef = useRef(zoomStorageKey);
  zoomStorageKeyRef.current = zoomStorageKey;
  const usingVectorRef = useRef(false);
  const mapReadyRef = useRef(false);
  const markersRef = useRef<MapLibreMarker[]>([]);
  const onMapClickRef = useRef(onMapClick);
  onMapClickRef.current = onMapClick;
  const onCenterChangeRef = useRef(onCenterChange);
  onCenterChangeRef.current = onCenterChange;
  const radiusCircleRef = useRef(radiusCircle);
  radiusCircleRef.current = radiusCircle;

  const effectiveRecenterPoint = recenterPoint ?? center;
  const effectiveInitialZoom = savedZoom ?? Math.max(minZoom, Math.min(maxZoom, zoom));

  const persistZoom = useCallback((nextZoom: number) => {
    const key = zoomStorageKeyRef.current;
    if (!key) return;
    saveMapZoom(key, nextZoom);
  }, []);

  function handleGranularityChange(next: MapGranularity) {
    granularityRef.current = next;
    setGranularity(next);
    saveMapGranularity(next);
  }

  useEffect(() => {
    const saved = loadSavedMapGranularity();
    granularityRef.current = saved;
    setGranularity(saved);
    const restoredZoom = zoomStorageKeyRef.current
      ? loadSavedMapZoom(zoomStorageKeyRef.current, minZoom, maxZoom)
      : null;
    savedZoomRef.current = restoredZoom;
    setSavedZoom(restoredZoom);
    setEngineMode(supportsWebGl2() ? "webgl" : "slippy");
  }, [maxZoom, minZoom]);

  useEffect(() => {
    if (engineMode !== "webgl") return;
    const container = containerRef.current;
    if (!container) return;

    let cancelled = false;
    const abortController = new AbortController();
    let map: MapLibreMap | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let zoomChanged = false;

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
        tolerance: 0,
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
        const initialGranularity = granularityRef.current;
        const [maplibre, styleResult] = await Promise.all([
          import("maplibre-gl"),
          loadTintedVectorStyle(initialGranularity, abortController.signal).catch((err) => {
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
          : createFallbackRasterStyle(granularityRef.current);

        const initialZoom =
          savedZoomRef.current ?? Math.max(minZoom, Math.min(maxZoom, zoom));

        map = new maplibre.Map({
          container,
          style: initialStyle,
          center: [center.lng, center.lat],
          zoom: initialZoom,
          minZoom,
          maxZoom,
          fadeDuration: 220,
          maxTileCacheSize: 160,
          dragRotate: false,
          pitchWithRotate: false,
          touchPitch: false,
        });
        map.scrollZoom.setWheelZoomRate(1 / 260);
        map.scrollZoom.setZoomRate(1 / 90);
        mapRef.current = map;

        map.on("style.load", () => {
          if (cancelled || !map) return;
          ensureRadiusLayers(map);
          map.resize();
          mapReadyRef.current = true;
          setMapReady(true);
        });

        map.on("error", (event) => {
          if (cancelled || !map) return;
          if (!mapReadyRef.current && usingVectorRef.current) {
            console.warn("[JualokalMap] Vector style failed before ready, switching to keyless raster:", event.error);
            usingVectorRef.current = false;
            snapshotsRef.current = null;
            map.setStyle(createFallbackRasterStyle(granularityRef.current));
          }
        });

        map.on("click", (event) => {
          const target = event.originalEvent.target;
          if (target instanceof Element && target.closest(".jl-pin--home-anchor")) return;
          onMapClickRef.current?.({
            lat: event.lngLat.lat,
            lng: event.lngLat.wrap().lng,
          });
        });

        map.on("zoom", () => {
          zoomChanged = true;
        });

        map.on("zoomend", () => {
          if (!map || !zoomChanged) return;
          persistZoom(map.getZoom());
        });

        map.on("moveend", () => {
          if (!map) return;
          const c = map.getCenter();
          onCenterChangeRef.current?.({
            lat: Number(c.lat.toFixed(6)),
            lng: Number(c.lng.toFixed(6)),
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
      if (map && zoomChanged) {
        persistZoom(map.getZoom());
      }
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

  // Apply granularity changes live on MapLibre without re-initializing or wiping cached tiles.
  useEffect(() => {
    const map = mapRef.current;
    if (engineMode !== "webgl" || !map || !mapReady) return;
    if (usingVectorRef.current && snapshotsRef.current) {
      applyGranularityToLiveMap(map, snapshotsRef.current, granularity);
    } else {
      applyGranularityToRasterMap(map, granularity);
    }
  }, [engineMode, granularity, mapReady]);

  // Keep center synced smoothly when center prop changes.
  useEffect(() => {
    const map = mapRef.current;
    if (engineMode !== "webgl" || !map || !mapReady) return;
    map.easeTo({
      center: [center.lng, center.lat],
      duration: prefersReducedMotion() ? 0 : 520,
      easing: easeOutCubic,
    });
  }, [engineMode, center.lat, center.lng, mapReady]);

  // Smooth flyTo for explicit search or marker selection.
  useEffect(() => {
    const map = mapRef.current;
    if (engineMode !== "webgl" || !map || !mapReady || !flyToTarget) return;
    map.easeTo({
      center: [flyToTarget.point.lng, flyToTarget.point.lat],
      zoom: flyToTarget.zoom ?? map.getZoom(),
      duration: prefersReducedMotion() ? 0 : 560,
      easing: easeOutCubic,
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
            lat: pos.lat,
            lng: pos.wrap().lng,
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
          onCenterChange={onCenterChange}
          onMapClick={onMapClick}
          onZoomChange={persistZoom}
          radiusCircle={radiusCircle}
          recenterPoint={effectiveRecenterPoint}
          showGranularityControl={showGranularityControl}
          zoom={effectiveInitialZoom}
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
            duration: prefersReducedMotion() ? 0 : 600,
            easing: easeOutCubic,
          });
        }}
        onZoomIn={() =>
          mapRef.current?.zoomIn({
            duration: prefersReducedMotion() ? 0 : 360,
            easing: easeOutCubic,
          })
        }
        onZoomOut={() =>
          mapRef.current?.zoomOut({
            duration: prefersReducedMotion() ? 0 : 360,
            easing: easeOutCubic,
          })
        }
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
