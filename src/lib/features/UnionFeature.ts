import type {
  Feature,
  GeoJsonProperties,
  MultiPolygon,
  Polygon,
  Position,
} from 'geojson';
import * as turf from '@turf/turf';
import type { UnionOptions, UnionResult } from '../core/types';
import { generateFeatureId } from '../utils/geometryUtils';

const INTERNAL_PROPERTY_KEYS = new Set(['__gm_id', 'id', '_gm_id', 'shape']);

function isFinitePosition(pos: unknown): pos is Position {
  return (
    Array.isArray(pos) &&
    pos.length >= 2 &&
    typeof pos[0] === 'number' &&
    typeof pos[1] === 'number' &&
    Number.isFinite(pos[0]) &&
    Number.isFinite(pos[1])
  );
}

function samePosition(a: Position, b: Position, epsilon = 1e-12): boolean {
  return Math.abs(a[0] - b[0]) <= epsilon && Math.abs(a[1] - b[1]) <= epsilon;
}

function sanitizeRing(
  ring: unknown,
  label: string,
): { ring?: Position[]; error?: string } {
  if (!Array.isArray(ring) || ring.length < 3) {
    return { error: `${label} must contain at least 3 positions` };
  }

  const cleaned: Position[] = [];
  for (const rawPos of ring) {
    if (!isFinitePosition(rawPos)) {
      return { error: `${label} contains non-finite coordinates` };
    }
    const pos: Position = [rawPos[0], rawPos[1]];
    if (
      cleaned.length === 0 ||
      !samePosition(cleaned[cleaned.length - 1], pos)
    ) {
      cleaned.push(pos);
    }
  }

  if (cleaned.length > 1 && samePosition(cleaned[0], cleaned[cleaned.length - 1])) {
    cleaned.pop();
  }

  if (cleaned.length < 3) {
    return { error: `${label} has fewer than 3 distinct vertices` };
  }

  // Close the ring cleanly with exact first coordinate.
  cleaned.push([cleaned[0][0], cleaned[0][1]]);
  return { ring: cleaned };
}

function validateAndExpandFeature(
  feature: Feature<Polygon | MultiPolygon>,
  index: number,
): { parts?: Feature<Polygon>[]; error?: string } {
  if (!feature || !feature.geometry) {
    return { error: `Feature at index ${index} has no geometry` };
  }

  const { type } = feature.geometry;
  if (type !== 'Polygon' && type !== 'MultiPolygon') {
    return {
      error: `Feature at index ${index} has unsupported geometry type "${type}"; expected Polygon or MultiPolygon`,
    };
  }

  const rawPolygons: Position[][][] =
    type === 'Polygon'
      ? [feature.geometry.coordinates]
      : feature.geometry.coordinates;

  if (!Array.isArray(rawPolygons) || rawPolygons.length === 0) {
    return { error: `Feature at index ${index} has empty polygon coordinates` };
  }

  const parts: Feature<Polygon>[] = [];
  for (let p = 0; p < rawPolygons.length; p++) {
    const rings = rawPolygons[p];
    if (!Array.isArray(rings) || rings.length === 0) {
      return { error: `Feature at index ${index} polygon ${p} has no rings` };
    }

    const sanitizedRings: Position[][] = [];
    for (let r = 0; r < rings.length; r++) {
      const label = `Feature ${index} polygon ${p} ring ${r}`;
      const res = sanitizeRing(rings[r], label);
      if (res.error || !res.ring) {
        return { error: res.error ?? `${label} is invalid` };
      }
      sanitizedRings.push(res.ring);
    }

    let poly: Feature<Polygon> = turf.polygon(sanitizedRings);
    try {
      const cleaned = turf.cleanCoords(poly) as Feature<Polygon>;
      if (
        cleaned.geometry.coordinates[0] &&
        cleaned.geometry.coordinates[0].length >= 4
      ) {
        poly = cleaned;
      }
    } catch {
      // Keep sanitized ring coordinates if cleanCoords rejects a tiny edge.
    }

    try {
      poly = turf.rewind(poly, { reverse: false }) as Feature<Polygon>;
    } catch {
      // Continue with existing winding order.
    }

    // If a simple outer-ring polygon has self-intersections (kinks), split it
    // into valid non-self-intersecting pieces before passing to polyclip.
    if (poly.geometry.coordinates.length === 1) {
      try {
        const kinks = turf.kinks(poly);
        if (kinks.features.length > 0) {
          const unkinked = turf.unkinkPolygon(poly);
          const validPieces = unkinked.features.filter((piece) => {
            try {
              return turf.area(piece) > 0;
            } catch {
              return false;
            }
          });
          if (validPieces.length > 0) {
            parts.push(...validPieces);
            continue;
          }
        }
      } catch {
        // Fall through and attempt union with the rewound polygon directly.
      }
    }

    parts.push(poly);
  }

  return { parts };
}

function roundFeatureCoordinates(
  feature: Feature<Polygon | MultiPolygon>,
  precision: number,
): Feature<Polygon | MultiPolygon> {
  return turf.truncate(turf.clone(feature), {
    precision,
    coordinates: 2,
    mutate: true,
  }) as Feature<Polygon | MultiPolygon>;
}

function isReasonableUnionResult(
  result: Feature<Polygon | MultiPolygon> | null,
  inputParts: Feature<Polygon>[],
): result is Feature<Polygon | MultiPolygon> {
  if (!result || !result.geometry) return false;
  if (
    result.geometry.type !== 'Polygon' &&
    result.geometry.type !== 'MultiPolygon'
  ) {
    return false;
  }

  try {
    const resultArea = turf.area(result);
    if (!Number.isFinite(resultArea)) return false;

    const inputAreas = inputParts.map((part) => {
      try {
        return turf.area(part);
      } catch {
        return 0;
      }
    });
    const maxInputArea = Math.max(0, ...inputAreas);
    const totalInputArea = inputAreas.reduce((sum, a) => sum + a, 0);

    if (maxInputArea > 0) {
      // Union area cannot be smaller than the largest input or larger than the sum of inputs
      // (allowing a small relative tolerance for spherical/planar projection differences).
      const lowerBound = maxInputArea * 0.99;
      const upperBound = totalInputArea * 1.01 + 1e-6;
      if (resultArea < lowerBound || resultArea > upperBound) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function unionPairwise(
  parts: Feature<Polygon>[],
): Feature<Polygon | MultiPolygon> | null {
  let acc: Feature<Polygon | MultiPolygon> = turf.clone(parts[0]);
  for (let i = 1; i < parts.length; i++) {
    const next = parts[i];
    const merged = turf.union(
      turf.featureCollection([acc, next]),
    ) as Feature<Polygon | MultiPolygon> | null;
    if (!merged) {
      return null;
    }
    acc = merged;
  }
  return acc;
}

function stripInternalProperties(
  properties: GeoJsonProperties | undefined,
): Record<string, unknown> {
  if (!properties) return {};
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (!INTERNAL_PROPERTY_KEYS.has(key)) {
      cleaned[key] = value;
    }
  }
  return cleaned;
}

/**
 * Handles polygon union/merge operations
 */
export class UnionFeature {
  /**
   * Merge multiple polygons into one
   */
  union(
    features: Feature<Polygon | MultiPolygon>[],
    options?: UnionOptions,
  ): UnionResult {
    if (features.length === 0) {
      return {
        result: null,
        originals: [],
        success: false,
        error: 'No features provided',
      };
    }

    // Validate and sanitize every input polygon upfront.
    const expandedParts: Feature<Polygon>[] = [];
    for (let i = 0; i < features.length; i++) {
      const validated = validateAndExpandFeature(features[i], i);
      if (validated.error || !validated.parts) {
        return {
          result: null,
          originals: features,
          success: false,
          error: validated.error ?? `Invalid polygon at index ${i}`,
        };
      }
      expandedParts.push(...validated.parts);
    }

    if (features.length === 1) {
      const cloned = turf.clone(features[0]);
      cloned.id = generateFeatureId();
      cloned.properties = {
        ...stripInternalProperties(cloned.properties),
        ...(options?.properties ?? {}),
      };
      return {
        result: cloned,
        originals: features,
        success: true,
      };
    }

    try {
      let result: Feature<Polygon | MultiPolygon> | null = null;
      let lastError: unknown = null;

      // Strategy 1: Batch union of all normalized polygon parts.
      try {
        const candidate = turf.union(
          turf.featureCollection(expandedParts),
        ) as Feature<Polygon | MultiPolygon> | null;
        if (isReasonableUnionResult(candidate, expandedParts)) {
          result = candidate;
        }
      } catch (error) {
        lastError = error;
      }

      // Strategy 2: Iterative pairwise union (largest first for numerical stability).
      if (!result) {
        const sortedParts = [...expandedParts].sort((a, b) => {
          const areaA = turf.area(a);
          const areaB = turf.area(b);
          return areaB - areaA;
        });
        try {
          const candidate = unionPairwise(sortedParts);
          if (isReasonableUnionResult(candidate, expandedParts)) {
            result = candidate;
          }
        } catch (error) {
          lastError = error;
        }
      }

      // Strategy 3: Truncate coordinates to eliminate floating-point slivers/degeneracies
      // that occasionally trip polyclip on 3+ touching/overlapping surfaces.
      if (!result) {
        for (const precision of [9, 7, 6]) {
          try {
            const rounded = expandedParts.map(
              (p) => roundFeatureCoordinates(p, precision) as Feature<Polygon>,
            );
            const candidate = unionPairwise(rounded);
            if (isReasonableUnionResult(candidate, expandedParts)) {
              result = candidate;
              break;
            }
          } catch (error) {
            lastError = error;
          }
        }
      }

      if (!result) {
        return {
          result: null,
          originals: features,
          success: false,
          error: lastError
            ? `Union operation failed: ${lastError instanceof Error ? lastError.message : 'Unknown error'}`
            : 'Union operation could not merge the selected polygons',
        };
      }

      result.id = generateFeatureId();
      result.properties = {
        ...stripInternalProperties(features[0].properties),
        ...(options?.properties ?? {}),
      };

      return {
        result,
        originals: features,
        success: true,
      };
    } catch (error) {
      return {
        result: null,
        originals: features,
        success: false,
        error: `Union operation failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
      };
    }
  }

  /**
   * Check if polygons can be merged
   */
  canMerge(features: Feature<Polygon | MultiPolygon>[]): {
    canMerge: boolean;
    reason?: string;
  } {
    if (features.length < 2) {
      return {
        canMerge: false,
        reason: 'Need at least 2 polygons to merge',
      };
    }

    // Check for valid polygons
    for (let i = 0; i < features.length; i++) {
      const feature = features[i];
      if (
        !feature?.geometry ||
        (feature.geometry.type !== 'Polygon' &&
          feature.geometry.type !== 'MultiPolygon')
      ) {
        return {
          canMerge: false,
          reason: 'All features must be polygons',
        };
      }
      const validated = validateAndExpandFeature(feature, i);
      if (validated.error) {
        return {
          canMerge: false,
          reason: validated.error,
        };
      }
    }

    return { canMerge: true };
  }

  /**
   * Check if any polygons overlap
   */
  hasOverlap(features: Feature<Polygon | MultiPolygon>[]): boolean {
    for (let i = 0; i < features.length; i++) {
      for (let j = i + 1; j < features.length; j++) {
        try {
          if (
            turf.booleanOverlap(features[i], features[j]) ||
            turf.booleanIntersects(features[i], features[j])
          ) {
            return true;
          }
        } catch {
          // Continue checking
        }
      }
    }
    return false;
  }

  /**
   * Get the combined area of all polygons
   */
  getCombinedArea(features: Feature<Polygon | MultiPolygon>[]): number {
    return features.reduce((total, feature) => {
      try {
        return total + turf.area(feature);
      } catch {
        return total;
      }
    }, 0);
  }

  /**
   * Get the area of the union result
   */
  getUnionArea(features: Feature<Polygon | MultiPolygon>[]): number | null {
    const result = this.union(features);
    if (result.success && result.result) {
      try {
        return turf.area(result.result);
      } catch {
        return null;
      }
    }
    return null;
  }
}
