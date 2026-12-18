import * as turf from '@turf/turf';
import type {
  Feature,
  LineString,
  MultiLineString,
  MultiPoint,
  MultiPolygon,
  Point,
  Polygon,
  Position,
} from 'geojson';

export interface ScreenPoint {
  x: number;
  y: number;
}

export interface HitTestCandidate<T = unknown> {
  feature: Feature;
  data: T;
}

export interface HitTestOptions {
  /** Pixel tolerance used for screen-space point, line, and polygon-edge hit tests. */
  tolerancePx: number;
  /** Optional geographic tolerance (in km) used when map projection is unavailable. */
  toleranceKm?: number;
  /** Screen coordinates of the click (pixels). */
  clickPointPx?: ScreenPoint;
  /** Map projection function converting `[lng, lat]` to screen pixels. */
  project?: (lngLat: [number, number]) => ScreenPoint;
}

/**
 * Shortest Euclidean distance in pixels from point `p` to segment `[a, b]`.
 */
export function pointToSegmentDistancePx(
  p: ScreenPoint,
  a: ScreenPoint,
  b: ScreenPoint,
): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    return Math.hypot(p.x - a.x, p.y - a.y);
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  return Math.hypot(p.x - projX, p.y - projY);
}

/**
 * Shortest distance in pixels from `p` to a polyline of `[lng, lat]` positions.
 */
function distanceToPolylinePx(
  p: ScreenPoint,
  coords: Position[],
  project: (lngLat: [number, number]) => ScreenPoint,
): number {
  if (coords.length === 0) return Infinity;
  if (coords.length === 1) {
    const pt = project([coords[0][0], coords[0][1]]);
    return Math.hypot(p.x - pt.x, p.y - pt.y);
  }

  let best = Infinity;
  let prev = project([coords[0][0], coords[0][1]]);
  for (let i = 1; i < coords.length; i++) {
    const curr = project([coords[i][0], coords[i][1]]);
    const d = pointToSegmentDistancePx(p, prev, curr);
    if (d < best) best = d;
    prev = curr;
  }
  return best;
}

/**
 * Compute latitude-adjusted km-per-pixel click tolerance for fallback tests
 * when screen-space projection is not available.
 */
export function getLatitudeAdjustedToleranceKm(
  zoom: number,
  lat: number,
  tolerancePx: number,
): number {
  const worldWidthKm = 40075;
  const tileSize = 512;
  const clampedLat = Math.max(-85, Math.min(85, lat));
  const cosLat = Math.cos((clampedLat * Math.PI) / 180);
  const pixelsAtZoom = tileSize * Math.pow(2, zoom);
  const kmPerPixel = (worldWidthKm * cosLat) / pixelsAtZoom;
  return kmPerPixel * tolerancePx;
}

interface HitScore<T> {
  candidate: HitTestCandidate<T>;
  /** Lower rank wins: 0 = Point/MultiPoint, 1 = LineString/MultiLineString, 2 = Polygon/MultiPolygon */
  rank: number;
  distance: number;
}

function measureFeatureHit<T>(
  candidate: HitTestCandidate<T>,
  clickLngLat: [number, number],
  options: HitTestOptions,
): HitScore<T> | null {
  const { feature } = candidate;
  if (!feature || !feature.geometry) return null;

  const { tolerancePx, clickPointPx, project } = options;
  const useScreenSpace = Boolean(project && clickPointPx);
  const toleranceKm = options.toleranceKm ?? 0;
  const clickTurfPoint = turf.point(clickLngLat);

  try {
    const geom = feature.geometry;

    if (geom.type === 'Point') {
      const coords = (geom as Point).coordinates;
      if (useScreenSpace && project && clickPointPx) {
        const pt = project([coords[0], coords[1]]);
        const dist = Math.hypot(clickPointPx.x - pt.x, clickPointPx.y - pt.y);
        return dist <= tolerancePx ? { candidate, rank: 0, distance: dist } : null;
      }
      const distKm = turf.distance(clickTurfPoint, turf.point(coords), {
        units: 'kilometers',
      });
      return distKm <= toleranceKm ? { candidate, rank: 0, distance: distKm } : null;
    }

    if (geom.type === 'MultiPoint') {
      const coordsList = (geom as MultiPoint).coordinates;
      let best = Infinity;
      for (const coords of coordsList) {
        if (useScreenSpace && project && clickPointPx) {
          const pt = project([coords[0], coords[1]]);
          const d = Math.hypot(clickPointPx.x - pt.x, clickPointPx.y - pt.y);
          if (d < best) best = d;
        } else {
          const d = turf.distance(clickTurfPoint, turf.point(coords), {
            units: 'kilometers',
          });
          if (d < best) best = d;
        }
      }
      const limit = useScreenSpace ? tolerancePx : toleranceKm;
      return best <= limit ? { candidate, rank: 0, distance: best } : null;
    }

    if (geom.type === 'LineString' || geom.type === 'MultiLineString') {
      const lines: Position[][] =
        geom.type === 'LineString'
          ? [(geom as LineString).coordinates]
          : (geom as MultiLineString).coordinates;
      let best = Infinity;
      for (const lineCoords of lines) {
        if (lineCoords.length === 0) continue;
        if (useScreenSpace && project && clickPointPx) {
          const d = distanceToPolylinePx(clickPointPx, lineCoords, project);
          if (d < best) best = d;
        } else if (lineCoords.length >= 2) {
          const nearest = turf.nearestPointOnLine(
            turf.lineString(lineCoords),
            clickTurfPoint,
            { units: 'kilometers' },
          );
          const d = nearest.properties.dist;
          if (typeof d === 'number' && d < best) best = d;
        }
      }
      const limit = useScreenSpace ? tolerancePx : toleranceKm;
      return best <= limit ? { candidate, rank: 1, distance: best } : null;
    }

    if (geom.type === 'Polygon' || geom.type === 'MultiPolygon') {
      const inside = turf.booleanPointInPolygon(
        clickTurfPoint,
        feature as Feature<Polygon | MultiPolygon>,
      );
      if (inside) {
        return { candidate, rank: 2, distance: 0 };
      }
      // Also allow hitting thin polygon outlines within tolerance.
      const rings: Position[][] =
        geom.type === 'Polygon'
          ? (geom as Polygon).coordinates
          : (geom as MultiPolygon).coordinates.flat();
      let best = Infinity;
      for (const ring of rings) {
        if (ring.length < 2) continue;
        if (useScreenSpace && project && clickPointPx) {
          const d = distanceToPolylinePx(clickPointPx, ring, project);
          if (d < best) best = d;
        } else {
          const nearest = turf.nearestPointOnLine(
            turf.lineString(ring),
            clickTurfPoint,
            { units: 'kilometers' },
          );
          const d = nearest.properties.dist;
          if (typeof d === 'number' && d < best) best = d;
        }
      }
      const limit = useScreenSpace ? tolerancePx : toleranceKm;
      return best <= limit ? { candidate, rank: 2, distance: best } : null;
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * Find the best feature hit at a click location, preferring points and lines
 * within pixel tolerance over enclosing polygons, and choosing the nearest match.
 */
export function findClosestFeatureAtPoint<T>(
  candidates: HitTestCandidate<T>[],
  clickLngLat: [number, number],
  options: HitTestOptions,
): HitTestCandidate<T> | null {
  let best: HitScore<T> | null = null;

  for (const candidate of candidates) {
    const score = measureFeatureHit(candidate, clickLngLat, options);
    if (!score) continue;
    if (
      !best ||
      score.rank < best.rank ||
      (score.rank === best.rank && score.distance < best.distance)
    ) {
      best = score;
    }
  }

  return best ? best.candidate : null;
}
