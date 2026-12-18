import { describe, it, expect } from 'vitest';
import * as turf from '@turf/turf';
import { UnionFeature } from '../../src/lib/features/UnionFeature';

describe('UnionFeature', () => {
  const unionFeature = new UnionFeature();

  describe('union', () => {
    it('returns null for empty input', () => {
      const result = unionFeature.union([]);
      expect(result.success).toBe(false);
      expect(result.result).toBeNull();
    });

    it('returns cloned feature for single input', () => {
      const poly = turf.polygon([
        [
          [0, 0],
          [0, 2],
          [2, 2],
          [2, 0],
          [0, 0],
        ],
      ]);

      const result = unionFeature.union([poly]);
      expect(result.success).toBe(true);
      expect(result.result).not.toBeNull();
      expect(result.result?.geometry.type).toBe('Polygon');
    });

    it('merges two overlapping polygons', () => {
      const poly1 = turf.polygon([
        [
          [0, 0],
          [0, 2],
          [2, 2],
          [2, 0],
          [0, 0],
        ],
      ]);
      const poly2 = turf.polygon([
        [
          [1, 1],
          [1, 3],
          [3, 3],
          [3, 1],
          [1, 1],
        ],
      ]);

      const result = unionFeature.union([poly1, poly2]);

      expect(result.success).toBe(true);
      expect(result.result).not.toBeNull();
      expect(result.result?.geometry.type).toBe('Polygon');
    });

    it('creates MultiPolygon for non-overlapping polygons', () => {
      const poly1 = turf.polygon([
        [
          [0, 0],
          [0, 1],
          [1, 1],
          [1, 0],
          [0, 0],
        ],
      ]);
      const poly2 = turf.polygon([
        [
          [5, 5],
          [5, 6],
          [6, 6],
          [6, 5],
          [5, 5],
        ],
      ]);

      const result = unionFeature.union([poly1, poly2]);

      expect(result.success).toBe(true);
      expect(result.result?.geometry.type).toBe('MultiPolygon');
    });

    it('assigns new ID to result', () => {
      const poly1 = turf.polygon([
        [
          [0, 0],
          [0, 2],
          [2, 2],
          [2, 0],
          [0, 0],
        ],
      ]);
      poly1.id = 'original-id';

      const result = unionFeature.union([poly1]);

      expect(result.result?.id).not.toBe('original-id');
      expect(typeof result.result?.id).toBe('string');
    });

    it('merges three or more overlapping polygons in one operation', () => {
      const poly1 = turf.polygon([
        [
          [0, 0],
          [0, 2],
          [2, 2],
          [2, 0],
          [0, 0],
        ],
      ]);
      const poly2 = turf.polygon([
        [
          [1, 0],
          [1, 2],
          [3, 2],
          [3, 0],
          [1, 0],
        ],
      ]);
      const poly3 = turf.polygon([
        [
          [2, 0],
          [2, 2],
          [4, 2],
          [4, 0],
          [2, 0],
        ],
      ]);
      const poly4 = turf.polygon([
        [
          [1, 1],
          [1, 3],
          [3, 3],
          [3, 1],
          [1, 1],
        ],
      ]);

      const result = unionFeature.union([poly1, poly2, poly3, poly4]);

      expect(result.success).toBe(true);
      expect(result.result).not.toBeNull();
      expect(result.result?.geometry.type).toBe('Polygon');
      expect(result.originals).toHaveLength(4);
      // Union covers 4x2 (8 sq deg) + top 2x1 (2 sq deg) = 10 sq deg.
      const area = turf.area(result.result!);
      const expected = turf.area(
        turf.polygon([
          [
            [0, 0],
            [4, 0],
            [4, 2],
            [3, 2],
            [3, 3],
            [1, 3],
            [1, 2],
            [0, 2],
            [0, 0],
          ],
        ])
      );
      expect(Math.abs(area - expected) / expected).toBeLessThan(0.01);
    });

    it('merges MultiPolygon and multiple Polygons together', () => {
      const multi = turf.multiPolygon([
        [
          [
            [0, 0],
            [0, 2],
            [2, 2],
            [2, 0],
            [0, 0],
          ],
        ],
        [
          [
            [4, 0],
            [4, 2],
            [6, 2],
            [6, 0],
            [4, 0],
          ],
        ],
      ]);
      const bridge = turf.polygon([
        [
          [1.5, 0.5],
          [1.5, 1.5],
          [4.5, 1.5],
          [4.5, 0.5],
          [1.5, 0.5],
        ],
      ]);
      const cap = turf.polygon([
        [
          [2, 1],
          [2, 3],
          [4, 3],
          [4, 1],
          [2, 1],
        ],
      ]);

      const result = unionFeature.union([multi, bridge, cap]);

      expect(result.success).toBe(true);
      expect(result.result).not.toBeNull();
      expect(result.result?.geometry.type).toBe('Polygon');
    });

    it('normalizes duplicate vertices, unclosed rings, and self-intersecting polygons', () => {
      const bowtie = {
        type: 'Feature' as const,
        properties: { name: 'bowtie', __gm_id: 'old-1', id: 'old-1' },
        geometry: {
          type: 'Polygon' as const,
          coordinates: [
            [
              [0, 0],
              [2, 2],
              [2, 0],
              [0, 2],
              [0, 0],
            ],
          ],
        },
      };
      const dupAndUnclosed = {
        type: 'Feature' as const,
        properties: { name: 'second' },
        geometry: {
          type: 'Polygon' as const,
          coordinates: [
            [
              [1, 0],
              [1, 0],
              [3, 0],
              [3, 2],
              [1, 2],
            ],
          ],
        },
      };
      const third = turf.polygon([
        [
          [2, 1],
          [2, 3],
          [4, 3],
          [4, 1],
          [2, 1],
        ],
      ]);

      const result = unionFeature.union([bowtie, dupAndUnclosed, third]);

      expect(result.success).toBe(true);
      expect(result.result).not.toBeNull();
      // Verify both bowtie lobes are retained (points outside dupAndUnclosed and third).
      expect(turf.booleanPointInPolygon(turf.point([0.2, 0.5]), result.result!)).toBe(true);
      expect(turf.booleanPointInPolygon(turf.point([0.2, 1.5]), result.result!)).toBe(true);
      // Preserves user properties while stripping internal Geoman IDs.
      expect(result.result?.properties?.name).toBe('bowtie');
      expect(result.result?.properties?.__gm_id).toBeUndefined();
      expect(result.result?.properties?.id).toBeUndefined();
    });

    it('preserves user properties.id when distinct from feature.id and strips namespaced Geoman keys', () => {
      const poly = turf.polygon(
        [
          [
            [0, 0],
            [0, 2],
            [2, 2],
            [2, 0],
            [0, 0],
          ],
        ],
        { id: 'parcel-14', __gm_id: 'map-7', __gm_shape: 'polygon', zone: 'A' },
        { id: 'map-7' },
      );

      const single = unionFeature.union([poly]);
      expect(single.success).toBe(true);
      expect(single.result?.properties?.id).toBe('parcel-14');
      expect(single.result?.properties?.zone).toBe('A');
      expect(single.result?.properties?.__gm_id).toBeUndefined();
      expect(single.result?.properties?.__gm_shape).toBeUndefined();
    });

    it('rejects collinear zero-area rings instead of silently dropping them', () => {
      const sq1 = turf.polygon([
        [
          [0, 0],
          [0, 2],
          [2, 2],
          [2, 0],
          [0, 0],
        ],
      ]);
      const sq2 = turf.polygon([
        [
          [1, 0],
          [1, 2],
          [3, 2],
          [3, 0],
          [1, 0],
        ],
      ]);
      const collinear = {
        type: 'Feature' as const,
        properties: {},
        geometry: {
          type: 'Polygon' as const,
          coordinates: [
            [
              [0, 0],
              [1, 1],
              [2, 2],
              [0, 0],
            ],
          ],
        },
      };

      const result = unionFeature.union([sq1, sq2, collinear]);
      expect(result.success).toBe(false);
      expect(result.result).toBeNull();
      expect(result.error).toMatch(/encloses no surface/i);
    });

    it('accepts valid unions with long diagonal edges without geodesic area false-rejections', () => {
      const tri = turf.polygon([
        [
          [0, 0],
          [70, 80],
          [0, 80],
          [0, 0],
        ],
      ]);
      const sq1 = turf.polygon([
        [
          [5, 5],
          [15, 5],
          [15, 15],
          [5, 15],
          [5, 5],
        ],
      ]);
      const sq2 = turf.polygon([
        [
          [6, 6],
          [11, 6],
          [11, 11],
          [6, 11],
          [6, 6],
        ],
      ]);

      const result = unionFeature.union([tri, sq1, sq2]);
      expect(result.success).toBe(true);
      expect(result.result).not.toBeNull();
    });

    it('returns a clear validation error for invalid or non-polygon inputs', () => {
      const valid = turf.polygon([
        [
          [0, 0],
          [0, 1],
          [1, 1],
          [1, 0],
          [0, 0],
        ],
      ]);
      const line = turf.lineString([
        [0, 0],
        [2, 2],
      ]);

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const nonPolyResult = unionFeature.union([valid, line as any]);
      expect(nonPolyResult.success).toBe(false);
      expect(nonPolyResult.result).toBeNull();
      expect(nonPolyResult.error).toMatch(/unsupported geometry type/i);

      const degenerate = {
        type: 'Feature' as const,
        properties: {},
        geometry: {
          type: 'Polygon' as const,
          coordinates: [[[0, 0], [1, 1], [0, 0]]],
        },
      };
      const badPolyResult = unionFeature.union([valid, degenerate]);
      expect(badPolyResult.success).toBe(false);
      expect(badPolyResult.result).toBeNull();
      expect(badPolyResult.error).toMatch(/fewer than 3 distinct vertices/i);
    });
  });

  describe('canMerge', () => {
    it('returns false for less than 2 features', () => {
      const result = unionFeature.canMerge([]);
      expect(result.canMerge).toBe(false);
    });

    it('returns true for 2 or more polygons', () => {
      const poly1 = turf.polygon([
        [
          [0, 0],
          [0, 1],
          [1, 1],
          [1, 0],
          [0, 0],
        ],
      ]);
      const poly2 = turf.polygon([
        [
          [2, 2],
          [2, 3],
          [3, 3],
          [3, 2],
          [2, 2],
        ],
      ]);

      const result = unionFeature.canMerge([poly1, poly2]);
      expect(result.canMerge).toBe(true);
    });
  });

  describe('hasOverlap', () => {
    it('returns true for overlapping polygons', () => {
      const poly1 = turf.polygon([
        [
          [0, 0],
          [0, 2],
          [2, 2],
          [2, 0],
          [0, 0],
        ],
      ]);
      const poly2 = turf.polygon([
        [
          [1, 1],
          [1, 3],
          [3, 3],
          [3, 1],
          [1, 1],
        ],
      ]);

      expect(unionFeature.hasOverlap([poly1, poly2])).toBe(true);
    });

    it('returns false for non-overlapping polygons', () => {
      const poly1 = turf.polygon([
        [
          [0, 0],
          [0, 1],
          [1, 1],
          [1, 0],
          [0, 0],
        ],
      ]);
      const poly2 = turf.polygon([
        [
          [5, 5],
          [5, 6],
          [6, 6],
          [6, 5],
          [5, 5],
        ],
      ]);

      expect(unionFeature.hasOverlap([poly1, poly2])).toBe(false);
    });
  });
});
