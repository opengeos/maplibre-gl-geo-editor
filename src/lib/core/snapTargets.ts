import type { Feature, Geometry, Position } from "geojson";
import * as turf from "@turf/turf";
import type {
  SnapMatch,
  SnapTargetConfig,
  SnapTargetType,
} from "./types";

export const DEFAULT_SNAP_TARGETS: SnapTargetConfig = {
  vertex: true,
  edge: true,
  midpoint: true,
  intersection: true,
  center: true,
};

export const SNAP_TARGET_LABELS: Record<SnapTargetType, string> = {
  vertex: "Vertex",
  edge: "Edge",
  midpoint: "Midpoint",
  intersection: "Intersection",
  center: "Center",
};

const TARGET_PRIORITY: Record<SnapTargetType, number> = {
  intersection: 0,
  vertex: 1,
  midpoint: 2,
  center: 3,
  edge: 4,
};

export interface ScreenPoint2D {
  x: number;
  y: number;
}

export type ProjectFn = (lngLat: [number, number]) => ScreenPoint2D;

interface SegmentRecord {
  a: [number, number];
  b: [number, number];
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  featureId?: string | number;
  ringId: number;
  segIndex: number;
}

function isPosition(val: unknown): val is Position {
  return (
    Array.isArray(val) &&
    val.length >= 2 &&
    typeof val[0] === "number" &&
    typeof val[1] === "number" &&
    Number.isFinite(val[0]) &&
    Number.isFinite(val[1])
  );
}

function extractVerticesAndSegments(
  geometry: Geometry,
  featureId: string | number | undefined,
  vertices: Array<{ coord: [number, number]; featureId?: string | number }>,
  segments: SegmentRecord[],
  ringCounter: { value: number },
): void {
  if (geometry.type === "GeometryCollection") {
    for (const part of geometry.geometries) {
      extractVerticesAndSegments(
        part,
        featureId,
        vertices,
        segments,
        ringCounter,
      );
    }
    return;
  }

  const walk = (node: unknown, isPointOnly: boolean): void => {
    if (isPosition(node)) {
      vertices.push({ coord: [node[0], node[1]], featureId });
      return;
    }
    if (!Array.isArray(node)) return;
    if (node.length > 0 && isPosition(node[0])) {
      const ringId = ++ringCounter.value;
      for (let i = 0; i < node.length; i++) {
        const pt = node[i];
        if (!isPosition(pt)) continue;
        const a: [number, number] = [pt[0], pt[1]];
        vertices.push({ coord: a, featureId });
        if (!isPointOnly && i + 1 < node.length && isPosition(node[i + 1])) {
          const next = node[i + 1] as Position;
          const b: [number, number] = [next[0], next[1]];
          if (a[0] !== b[0] || a[1] !== b[1]) {
            segments.push({
              a,
              b,
              minX: Math.min(a[0], b[0]),
              maxX: Math.max(a[0], b[0]),
              minY: Math.min(a[1], b[1]),
              maxY: Math.max(a[1], b[1]),
              featureId,
              ringId,
              segIndex: i,
            });
          }
        }
      }
      return;
    }
    for (const child of node) {
      walk(child, isPointOnly);
    }
  };

  walk(
    geometry.coordinates,
    geometry.type === "Point" || geometry.type === "MultiPoint",
  );
}

function computeSegmentIntersection(
  s1: SegmentRecord,
  s2: SegmentRecord,
): [number, number] | null {
  // Skip adjacent segments in the same ring/line so shared endpoints don't register as intersections
  if (
    s1.ringId === s2.ringId &&
    Math.abs(s1.segIndex - s2.segIndex) <= 1
  ) {
    return null;
  }
  if (
    s1.maxX < s2.minX ||
    s2.maxX < s1.minX ||
    s1.maxY < s2.minY ||
    s2.maxY < s1.minY
  ) {
    return null;
  }
  const [x1, y1] = s1.a;
  const [x2, y2] = s1.b;
  const [x3, y3] = s2.a;
  const [x4, y4] = s2.b;

  const denom = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
  if (Math.abs(denom) < 1e-12) return null;

  const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / denom;
  const u = -((x1 - x2) * (y1 - y3) - (y1 - y2) * (x1 - x3)) / denom;

  // Exclude exact shared endpoints (vertices handle those)
  const eps = 1e-7;
  if (t > eps && t < 1 - eps && u > eps && u < 1 - eps) {
    return [x1 + t * (x2 - x1), y1 + t * (y2 - y1)];
  }
  return null;
}

function distPx(a: ScreenPoint2D, b: ScreenPoint2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Find the best snap target for the pointer among the provided features,
 * respecting user-selectable target types and pixel tolerance.
 */
export function findBestSnapTarget(
  pointerLngLat: [number, number],
  pointerPx: ScreenPoint2D,
  features: Feature[],
  project: ProjectFn,
  config: SnapTargetConfig,
  tolerancePx: number,
): SnapMatch | null {
  if (
    tolerancePx <= 0 ||
    features.length === 0 ||
    (!config.vertex &&
      !config.edge &&
      !config.midpoint &&
      !config.intersection &&
      !config.center)
  ) {
    return null;
  }

  const vertices: Array<{ coord: [number, number]; featureId?: string | number }> = [];
  const segments: SegmentRecord[] = [];
  const ringCounter = { value: 0 };

  for (const feature of features) {
    if (!feature?.geometry) continue;
    extractVerticesAndSegments(
      feature.geometry,
      feature.id,
      vertices,
      segments,
      ringCounter,
    );
  }

  let best: SnapMatch | null = null;
  const consider = (
    targetType: SnapTargetType,
    coordinate: [number, number],
    distancePx: number,
    featureId?: string | number,
  ): void => {
    if (!Number.isFinite(distancePx) || distancePx > tolerancePx) return;
    if (!best) {
      best = {
        coordinate,
        pointerCoordinate: [...pointerLngLat],
        targetType,
        distancePx,
        featureId,
        label: SNAP_TARGET_LABELS[targetType],
      };
      return;
    }

    // Prioritize discrete point targets over continuous edge snaps within tolerance,
    // and break close ties (<= 2px) deterministically by target priority.
    const bestIsEdge = best.targetType === "edge";
    const candIsEdge = targetType === "edge";
    if (bestIsEdge && !candIsEdge) {
      best = {
        coordinate,
        pointerCoordinate: [...pointerLngLat],
        targetType,
        distancePx,
        featureId,
        label: SNAP_TARGET_LABELS[targetType],
      };
      return;
    }
    if (!bestIsEdge && candIsEdge) {
      return;
    }

    const diff = distancePx - best.distancePx;
    if (
      diff < -2 ||
      (Math.abs(diff) <= 2 &&
        TARGET_PRIORITY[targetType] < TARGET_PRIORITY[best.targetType]) ||
      (Math.abs(diff) <= 2 &&
        TARGET_PRIORITY[targetType] === TARGET_PRIORITY[best.targetType] &&
        distancePx < best.distancePx)
    ) {
      best = {
        coordinate,
        pointerCoordinate: [...pointerLngLat],
        targetType,
        distancePx,
        featureId,
        label: SNAP_TARGET_LABELS[targetType],
      };
    }
  };

  if (config.vertex) {
    for (const v of vertices) {
      const pt = project(v.coord);
      consider("vertex", v.coord, distPx(pointerPx, pt), v.featureId);
    }
  }

  if (config.midpoint) {
    for (const seg of segments) {
      const mid: [number, number] = [
        (seg.a[0] + seg.b[0]) / 2,
        (seg.a[1] + seg.b[1]) / 2,
      ];
      const pt = project(mid);
      consider("midpoint", mid, distPx(pointerPx, pt), seg.featureId);
    }
  }

  if (config.intersection && segments.length >= 2) {
    // Cap pairwise scans on huge layers to keep pointer moves responsive
    const maxSegments = Math.min(segments.length, 400);
    for (let i = 0; i < maxSegments; i++) {
      for (let j = i + 1; j < maxSegments; j++) {
        const hit = computeSegmentIntersection(segments[i], segments[j]);
        if (hit) {
          const pt = project(hit);
          consider("intersection", hit, distPx(pointerPx, pt), segments[i].featureId);
        }
      }
    }
  }

  if (config.center) {
    for (const feature of features) {
      if (!feature?.geometry) continue;
      if (
        feature.geometry.type === "Point" ||
        feature.geometry.type === "MultiPoint"
      ) {
        continue;
      }
      try {
        const center = turf.centroid(feature);
        const coords = center.geometry.coordinates;
        if (isPosition(coords)) {
          const coord: [number, number] = [coords[0], coords[1]];
          const pt = project(coord);
          consider("center", coord, distPx(pointerPx, pt), feature.id);
        }
      } catch {
        // Ignore malformed geometry
      }
    }
  }

  if (config.edge) {
    for (const seg of segments) {
      const pa = project(seg.a);
      const pb = project(seg.b);
      const dx = pb.x - pa.x;
      const dy = pb.y - pa.y;
      const lenSq = dx * dx + dy * dy;
      if (lenSq === 0) continue;
      const fraction = Math.max(
        0,
        Math.min(1, ((pointerPx.x - pa.x) * dx + (pointerPx.y - pa.y) * dy) / lenSq),
      );
      const projX = pa.x + fraction * dx;
      const projY = pa.y + fraction * dy;
      const d = Math.hypot(pointerPx.x - projX, pointerPx.y - projY);
      if (d <= tolerancePx) {
        const coord: [number, number] = [
          seg.a[0] + fraction * (seg.b[0] - seg.a[0]),
          seg.a[1] + fraction * (seg.b[1] - seg.a[1]),
        ];
        consider("edge", coord, d, seg.featureId);
      }
    }
  }

  return best;
}

export interface SnapHelperLike {
  tolerance?: number;
  gm?: {
    options?: {
      settings?: {
        snapDistance?: number;
      };
    };
  };
  getSnappedLngLat?: (
    lngLat: [number, number],
    point: [number, number],
  ) => [number, number];
}

export function applySnapHelperTolerance(
  helper: SnapHelperLike | null | undefined,
  tolerance: number,
): void {
  if (!helper || !Number.isFinite(tolerance) || tolerance <= 0) return;
  const settings = helper.gm?.options?.settings;
  if (settings && typeof settings === "object") {
    settings.snapDistance = tolerance;
    return;
  }
  const desc = Object.getOwnPropertyDescriptor(helper, "tolerance");
  if (desc && desc.writable) {
    helper.tolerance = tolerance;
  }
}

/**
 * Patch a Geoman snapping helper so clicks use the user-selected snap targets
 * and tolerance, returning a restorer that leaves no own properties behind.
 */
export function attachSelectableSnapTargets(
  helper: SnapHelperLike | null | undefined,
  resolveSnap: (
    lngLat: [number, number],
    point: [number, number],
  ) => SnapMatch | null,
  getTolerance: () => number,
  onMatch: (match: SnapMatch | null) => void,
  shouldFallbackToGeoman: () => boolean = () => false,
  preserveNativeEvents: () => boolean = () => false,
): (() => void) | null {
  if (!helper || typeof helper.getSnappedLngLat !== "function") {
    return null;
  }

  const original = helper.getSnappedLngLat;
  const hadOwnGet = Object.prototype.hasOwnProperty.call(
    helper,
    "getSnappedLngLat",
  );
  const originalSnapDistance = helper.gm?.options?.settings?.snapDistance;
  const originalOwnTolerance = Object.getOwnPropertyDescriptor(
    helper,
    "tolerance",
  )?.writable
    ? helper.tolerance
    : undefined;

  const replacement = function (
    this: SnapHelperLike,
    lngLat: [number, number],
    point: [number, number],
  ): [number, number] {
    const tol = getTolerance();
    if (typeof tol === "number" && tol > 0) {
      applySnapHelperTolerance(this, tol);
    }
    const match = resolveSnap(lngLat, point);
    // When native Geoman snap observation is enabled without custom target
    // overrides, delegate to Geoman's wrapped handler so gm:snap / gm:unsnap
    // receive exact vertex/segment identity while still showing visual feedback.
    if (preserveNativeEvents()) {
      onMatch(match);
      return original.call(this, lngLat, point);
    }
    if (match) {
      onMatch(match);
      // For vertex/edge snaps, invoke original if native observer is present
      if (
        (match.targetType === "vertex" || match.targetType === "edge") &&
        shouldFallbackToGeoman()
      ) {
        const nativeResult = original.call(this, lngLat, point);
        if (
          nativeResult &&
          (nativeResult[0] !== lngLat[0] || nativeResult[1] !== lngLat[1])
        ) {
          return nativeResult;
        }
      }
      return [...match.coordinate];
    }
    if (shouldFallbackToGeoman()) {
      const nativeResult = original.call(this, lngLat, point);
      if (
        nativeResult &&
        (nativeResult[0] !== lngLat[0] || nativeResult[1] !== lngLat[1])
      ) {
        onMatch({
          coordinate: [nativeResult[0], nativeResult[1]],
          pointerCoordinate: [...lngLat],
          targetType: "vertex",
          distancePx: 0,
          label: SNAP_TARGET_LABELS.vertex,
        });
        return nativeResult;
      }
    }
    onMatch(null);
    return lngLat;
  };

  helper.getSnappedLngLat = replacement;
  const initialTol = getTolerance();
  if (typeof initialTol === "number" && initialTol > 0) {
    applySnapHelperTolerance(helper, initialTol);
  }

  return () => {
    if (helper.getSnappedLngLat === replacement) {
      if (hadOwnGet) {
        helper.getSnappedLngLat = original;
      } else {
        delete helper.getSnappedLngLat;
      }
    }
    if (
      originalSnapDistance !== undefined &&
      helper.gm?.options?.settings
    ) {
      helper.gm.options.settings.snapDistance = originalSnapDistance;
    } else if (originalOwnTolerance !== undefined) {
      applySnapHelperTolerance(helper, originalOwnTolerance);
    }
  };
}
