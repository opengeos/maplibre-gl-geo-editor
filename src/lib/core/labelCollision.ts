import type { Feature } from "geojson";
import * as turf from "@turf/turf";
import type {
  LabelCollisionOptions,
  LabelPlacement,
  LabelPlacementResult,
  LabelPlacementStatus,
} from "./types";

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export type LabelProjectFn = (lngLat: [number, number]) => { x: number; y: number };
export type LabelMeasureFn = (text: string) => { width: number; height: number };

const DEFAULT_CHAR_WIDTH = 7.2;
const DEFAULT_LINE_HEIGHT = 20;
const DEFAULT_PADDING_X = 16;
const DEFAULT_PADDING_Y = 6;
const DEFAULT_GAP = 4;

let cachedMeasureContext: CanvasRenderingContext2D | null | undefined;

/**
 * Measure rendered label pill dimensions using a Canvas 2D text context matching
 * the overlay font, falling back to a deterministic character estimate when
 * Canvas 2D is unavailable (e.g. headless DOM tests).
 */
export function defaultMeasureLabel(text: string): {
  width: number;
  height: number;
} {
  if (cachedMeasureContext === undefined && typeof document !== "undefined") {
    try {
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.font =
          '500 12px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        cachedMeasureContext = ctx;
      } else {
        cachedMeasureContext = null;
      }
    } catch {
      cachedMeasureContext = null;
    }
  }
  const height = DEFAULT_LINE_HEIGHT + DEFAULT_PADDING_Y;
  if (cachedMeasureContext) {
    const measured = cachedMeasureContext.measureText(text).width;
    if (Number.isFinite(measured) && measured > 0) {
      // Reserve extra room for pill padding and optional status indicator dot
      return {
        width: Math.max(28, Math.ceil(measured + DEFAULT_PADDING_X + 12)),
        height,
      };
    }
  }
  return {
    width: Math.max(
      28,
      Math.round(text.length * DEFAULT_CHAR_WIDTH + DEFAULT_PADDING_X),
    ),
    height,
  };
}

function rectsOverlap(a: Rect, b: Rect, margin: number): boolean {
  return !(
    a.right + margin <= b.left ||
    b.right + margin <= a.left ||
    a.bottom + margin <= b.top ||
    b.bottom + margin <= a.top
  );
}

function makeRect(cx: number, cy: number, width: number, height: number): Rect {
  return {
    left: cx - width / 2,
    top: cy - height / 2,
    right: cx + width / 2,
    bottom: cy + height / 2,
  };
}

function extractLabelText(
  feature: Feature,
  labelPropertyKeys: string[],
): string | null {
  const props = feature.properties as Record<string, unknown> | undefined;
  if (!props) return null;
  for (const key of labelPropertyKeys) {
    const val = props[key];
    if (typeof val === "string" && val.trim().length > 0) {
      return val;
    }
  }
  return null;
}

function extractFeatureId(feature: Feature, fallbackIndex: number): string {
  const props = feature.properties as
    | { __gm_id?: string | number; id?: string | number }
    | undefined;
  const raw = feature.id ?? props?.__gm_id ?? props?.id;
  return raw !== undefined && raw !== null ? String(raw) : `label-${fallbackIndex}`;
}

function extractPriority(feature: Feature): number {
  const props = feature.properties as
    | { labelPriority?: unknown; priority?: unknown }
    | undefined;
  const raw = props?.labelPriority ?? props?.priority;
  return typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
}

function getAnchorCoordinate(feature: Feature): [number, number] | null {
  if (!feature.geometry) return null;
  if (feature.geometry.type === "Point") {
    const c = feature.geometry.coordinates;
    if (Array.isArray(c) && typeof c[0] === "number" && typeof c[1] === "number") {
      return [c[0], c[1]];
    }
    return null;
  }
  try {
    const centroid = turf.centroid(feature);
    const c = centroid.geometry.coordinates;
    if (Array.isArray(c) && typeof c[0] === "number" && typeof c[1] === "number") {
      return [c[0], c[1]];
    }
  } catch {
    return null;
  }
  return null;
}

function buildCandidateOffsets(
  width: number,
  height: number,
  gap: number,
  maxRings: number,
): Array<[number, number]> {
  const offsets: Array<[number, number]> = [[0, 0]];
  const stepX = width + gap;
  const stepY = height + gap;
  for (let ring = 1; ring <= maxRings; ring++) {
    const dx = stepX * ring;
    const dy = stepY * ring;
    const diagX = Math.round(dx * 0.78);
    const diagY = Math.round(dy * 0.78);
    offsets.push(
      [0, -dy],
      [dx, 0],
      [0, dy],
      [-dx, 0],
      [diagX, -diagY],
      [diagX, diagY],
      [-diagX, diagY],
      [-diagX, -diagY],
    );
  }
  return offsets;
}

/**
 * Compute deterministic, non-destructive label placements without altering any
 * source feature geometry or underlying label text.
 *
 * Entries in `manualOffsets` with a `null` value represent an explicit
 * in-memory reset override that takes precedence over feature-level
 * `__label_manual_offset` without mutating feature properties.
 */
export function computeLabelPlacements(
  features: Feature[],
  project: LabelProjectFn,
  options: LabelCollisionOptions = {},
  manualOffsets: ReadonlyMap<string, [number, number] | null> = new Map(),
  measureLabel: LabelMeasureFn = defaultMeasureLabel,
): LabelPlacementResult {
  const enabled = options.enabled ?? false;
  const labelProperties = options.labelProperties ?? [
    "text",
    "label",
    "__gm_text",
  ];
  const padding = options.padding ?? DEFAULT_GAP;
  const maxOffsetRings = options.maxOffsetRings ?? 2;

  interface CandidateItem {
    featureId: string;
    text: string;
    priority: number;
    anchorCoordinate: [number, number];
    anchorPoint: { x: number; y: number };
    width: number;
    height: number;
    manualOffset: [number, number] | null;
    order: number;
  }

  const items: CandidateItem[] = [];
  for (let i = 0; i < features.length; i++) {
    const feature = features[i];
    const text = extractLabelText(feature, labelProperties);
    if (!text) continue;
    const anchorCoordinate = getAnchorCoordinate(feature);
    if (!anchorCoordinate) continue;
    const anchorPoint = project(anchorCoordinate);
    if (!Number.isFinite(anchorPoint.x) || !Number.isFinite(anchorPoint.y)) {
      continue;
    }

    const featureId = extractFeatureId(feature, i);
    const props = feature.properties as
      | { __label_manual_offset?: unknown }
      | undefined;
    let manualOffset: [number, number] | null = null;
    if (manualOffsets.has(featureId)) {
      // Explicit in-memory override (including `null` reset) takes precedence
      manualOffset = manualOffsets.get(featureId) ?? null;
    } else if (
      Array.isArray(props?.__label_manual_offset) &&
      props.__label_manual_offset.length === 2 &&
      typeof props.__label_manual_offset[0] === "number" &&
      typeof props.__label_manual_offset[1] === "number"
    ) {
      manualOffset = [
        props.__label_manual_offset[0],
        props.__label_manual_offset[1],
      ];
    }

    const measured = measureLabel(text);
    const width = Math.max(28, Math.ceil(measured.width));
    const height = Math.max(DEFAULT_LINE_HEIGHT, Math.ceil(measured.height));

    items.push({
      featureId,
      text,
      priority: extractPriority(feature),
      anchorCoordinate,
      anchorPoint,
      width,
      height,
      manualOffset,
      order: i,
    });
  }

  // Deterministic placement priority:
  // 1. Manually placed labels first
  // 2. Higher explicit numeric priority first
  // 3. Stable featureId ascending tie-breaker
  const sorted = [...items].sort((a, b) => {
    const aManual = a.manualOffset ? 1 : 0;
    const bManual = b.manualOffset ? 1 : 0;
    if (aManual !== bManual) return bManual - aManual;
    if (a.priority !== b.priority) return b.priority - a.priority;
    // Locale-independent code-unit comparison keeps ordering identical across hosts
    const idCmp =
      a.featureId < b.featureId ? -1 : a.featureId > b.featureId ? 1 : 0;
    return idCmp !== 0 ? idCmp : a.order - b.order;
  });

  const occupied: Rect[] = [];
  const placements: LabelPlacement[] = [];

  for (const item of sorted) {
    if (item.manualOffset) {
      const [ox, oy] = item.manualOffset;
      const x = item.anchorPoint.x + ox;
      const y = item.anchorPoint.y + oy;
      occupied.push(makeRect(x, y, item.width, item.height));
      placements.push({
        featureId: item.featureId,
        text: item.text,
        priority: item.priority,
        anchorCoordinate: item.anchorCoordinate,
        anchorPoint: { ...item.anchorPoint },
        placedPoint: { x, y },
        offset: [ox, oy],
        width: item.width,
        height: item.height,
        status: "manual",
        manual: true,
        visible: true,
      });
      continue;
    }

    if (!enabled) {
      const x = item.anchorPoint.x;
      const y = item.anchorPoint.y;
      placements.push({
        featureId: item.featureId,
        text: item.text,
        priority: item.priority,
        anchorCoordinate: item.anchorCoordinate,
        anchorPoint: { ...item.anchorPoint },
        placedPoint: { x, y },
        offset: [0, 0],
        width: item.width,
        height: item.height,
        status: "placed",
        manual: false,
        visible: true,
      });
      continue;
    }

    const candidates = buildCandidateOffsets(
      item.width,
      item.height,
      padding,
      maxOffsetRings,
    );
    let chosenOffset: [number, number] | null = null;
    for (const [ox, oy] of candidates) {
      const rect = makeRect(
        item.anchorPoint.x + ox,
        item.anchorPoint.y + oy,
        item.width,
        item.height,
      );
      if (!occupied.some((other) => rectsOverlap(rect, other, padding))) {
        chosenOffset = [ox, oy];
        occupied.push(rect);
        break;
      }
    }

    if (chosenOffset) {
      const [ox, oy] = chosenOffset;
      const status: LabelPlacementStatus =
        ox === 0 && oy === 0 ? "placed" : "moved";
      placements.push({
        featureId: item.featureId,
        text: item.text,
        priority: item.priority,
        anchorCoordinate: item.anchorCoordinate,
        anchorPoint: { ...item.anchorPoint },
        placedPoint: {
          x: item.anchorPoint.x + ox,
          y: item.anchorPoint.y + oy,
        },
        offset: [ox, oy],
        width: item.width,
        height: item.height,
        status,
        manual: false,
        visible: true,
      });
    } else {
      placements.push({
        featureId: item.featureId,
        text: item.text,
        priority: item.priority,
        anchorCoordinate: item.anchorCoordinate,
        anchorPoint: { ...item.anchorPoint },
        placedPoint: { ...item.anchorPoint },
        offset: [0, 0],
        width: item.width,
        height: item.height,
        status: "hidden",
        manual: false,
        visible: false,
      });
    }
  }

  let placedCount = 0;
  let movedCount = 0;
  let hiddenCount = 0;
  let manualCount = 0;
  for (const p of placements) {
    if (p.status === "placed") placedCount++;
    else if (p.status === "moved") movedCount++;
    else if (p.status === "hidden") hiddenCount++;
    else if (p.status === "manual") manualCount++;
  }

  return {
    enabled,
    placements,
    placedCount,
    movedCount,
    hiddenCount,
    manualCount,
  };
}
