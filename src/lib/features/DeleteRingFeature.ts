import type { Feature, MultiPolygon, Polygon, Position } from "geojson";
import * as turf from "@turf/turf";

/**
 * Location of an interior ring (hole) inside a Polygon or MultiPolygon.
 */
export interface RingLocation {
  /** Index of the polygon part (always 0 for a Polygon). */
  polygonIndex: number;
  /** Index of the ring within that part (always >= 1: 0 is the outer ring). */
  ringIndex: number;
  /** Planar area of the ring, used to prefer the innermost match. */
  area: number;
}

/**
 * Removes interior rings (holes) from polygons, like the QGIS
 * "Delete Ring" tool on the Advanced Digitizing toolbar.
 */
export class DeleteRingFeature {
  /**
   * Find the interior ring of a feature that a clicked point targets.
   *
   * A ring is targeted when the point falls inside it (that is, inside the
   * hole, and not on a filled part of the feature such as an island inside
   * that hole) or lies within `toleranceKm` of its boundary. When several rings
   * qualify, the smallest one wins so the innermost hole is picked.
   *
   * @param feature - A Polygon or MultiPolygon feature.
   * @param point - The clicked position as `[lng, lat]`.
   * @param toleranceKm - Distance from a ring's boundary that still counts as
   *   a hit, in kilometers. Defaults to 0 (only clicks inside the hole).
   * @returns The ring's location, or null if no interior ring is targeted.
   */
  findRingAt(
    feature: Feature,
    point: Position,
    toleranceKm = 0,
  ): RingLocation | null {
    const polygons = getPolygonParts(feature);
    if (!polygons) return null;

    const clicked = turf.point([point[0], point[1]]);
    // A click on filled area (e.g. an island part sitting inside another
    // part's hole) must not delete the hole around it, so containment only
    // counts when the point is not on the feature itself.
    let onFill = false;
    try {
      onFill = turf.booleanPointInPolygon(
        clicked,
        feature as Feature<Polygon | MultiPolygon>,
      );
    } catch {
      onFill = false;
    }
    let best: RingLocation | null = null;

    polygons.forEach((rings, polygonIndex) => {
      for (let ringIndex = 1; ringIndex < rings.length; ringIndex++) {
        const ring = rings[ringIndex];
        if (!isValidRing(ring)) continue;

        let hit = false;
        try {
          const hole = turf.polygon([ring]);
          hit = !onFill && turf.booleanPointInPolygon(clicked, hole);
          if (!hit && toleranceKm > 0) {
            const distance = turf.pointToLineDistance(
              clicked,
              turf.lineString(ring),
              { units: "kilometers" },
            );
            hit = distance <= toleranceKm;
          }
        } catch {
          // Skip a malformed ring rather than failing the whole lookup.
          continue;
        }
        if (!hit) continue;

        const area = Math.abs(ringPlanarArea(ring));
        if (!best || area < best.area) {
          best = { polygonIndex, ringIndex, area };
        }
      }
    });

    return best;
  }

  /**
   * Remove one interior ring from a feature.
   *
   * @param feature - A Polygon or MultiPolygon feature.
   * @param location - Which ring to remove, as returned by `findRingAt`.
   * @returns A new feature without that ring (the input is left unchanged),
   *   or null if the location does not point at an interior ring.
   */
  deleteRing(
    feature: Feature,
    location: Pick<RingLocation, "polygonIndex" | "ringIndex">,
  ): Feature | null {
    const polygons = getPolygonParts(feature);
    if (!polygons) return null;

    const { polygonIndex, ringIndex } = location;
    const rings = polygons[polygonIndex];
    if (!rings || ringIndex < 1 || ringIndex >= rings.length) return null;

    const nextPolygons = polygons.map((part, index) =>
      index === polygonIndex
        ? part.filter((_, i) => i !== ringIndex).map(cloneRing)
        : part.map(cloneRing),
    );

    const geometry: Polygon | MultiPolygon =
      feature.geometry.type === "Polygon"
        ? { type: "Polygon", coordinates: nextPolygons[0] }
        : { type: "MultiPolygon", coordinates: nextPolygons };

    return {
      ...feature,
      properties: feature.properties ? { ...feature.properties } : {},
      geometry,
    };
  }

  /**
   * Count the interior rings (holes) of a feature.
   *
   * @param feature - Any feature.
   * @returns The number of holes; 0 for non-polygon geometries.
   */
  countRings(feature: Feature): number {
    const polygons = getPolygonParts(feature);
    if (!polygons) return 0;
    return polygons.reduce(
      (total, rings) => total + Math.max(0, rings.length - 1),
      0,
    );
  }
}

/**
 * Return a feature's polygon parts as a list of ring arrays, or null for any
 * geometry that is not a Polygon or MultiPolygon.
 */
function getPolygonParts(feature: Feature): Position[][][] | null {
  const geometry = feature?.geometry;
  if (!geometry) return null;
  if (geometry.type === "Polygon") return [geometry.coordinates];
  if (geometry.type === "MultiPolygon") return geometry.coordinates;
  return null;
}

/** A closed ring needs at least four positions (three corners + closure). */
function isValidRing(ring: Position[]): boolean {
  return Array.isArray(ring) && ring.length >= 4;
}

/** Copy a ring so the returned geometry shares no arrays with the input. */
function cloneRing(ring: Position[]): Position[] {
  return ring.map((position) => [...position]);
}

/** Shoelace area in coordinate units; only used to compare ring sizes. */
function ringPlanarArea(ring: Position[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    sum += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return sum / 2;
}
