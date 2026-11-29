import { describe, it, expect } from "vitest";
import type { Feature, MultiPolygon, Polygon, Position } from "geojson";
import { DeleteRingFeature } from "../../src/lib/features/DeleteRingFeature";

const box = (x0: number, y0: number, x1: number, y1: number): Position[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
  [x0, y0],
];

/** A 10x10 square with two holes: a large one and a small one. */
const polygonWithHoles = (): Feature<Polygon> => ({
  type: "Feature",
  id: "poly-1",
  properties: { name: "parcel" },
  geometry: {
    type: "Polygon",
    coordinates: [box(0, 0, 10, 10), box(1, 1, 4, 4), box(6, 6, 7, 7)],
  },
});

describe("DeleteRingFeature", () => {
  const tool = new DeleteRingFeature();

  describe("findRingAt", () => {
    it("finds the hole that contains the point", () => {
      expect(tool.findRingAt(polygonWithHoles(), [2, 2])).toMatchObject({
        polygonIndex: 0,
        ringIndex: 1,
      });
      expect(tool.findRingAt(polygonWithHoles(), [6.5, 6.5])).toMatchObject({
        polygonIndex: 0,
        ringIndex: 2,
      });
    });

    it("ignores clicks on the filled area or outside the polygon", () => {
      expect(tool.findRingAt(polygonWithHoles(), [5, 5])).toBeNull();
      expect(tool.findRingAt(polygonWithHoles(), [20, 20])).toBeNull();
    });

    it("counts a click near a hole's edge within the tolerance", () => {
      // 0.05 degrees outside the large hole's right edge (x = 4): ~5.5 km.
      expect(tool.findRingAt(polygonWithHoles(), [4.05, 2])).toBeNull();
      expect(tool.findRingAt(polygonWithHoles(), [4.05, 2], 10)).toMatchObject({
        ringIndex: 1,
      });
    });

    it("finds holes in any part of a MultiPolygon", () => {
      const multi: Feature<MultiPolygon> = {
        type: "Feature",
        properties: {},
        geometry: {
          type: "MultiPolygon",
          coordinates: [
            [box(0, 0, 3, 3)],
            [box(10, 10, 20, 20), box(12, 12, 14, 14)],
          ],
        },
      };
      expect(tool.findRingAt(multi, [13, 13])).toMatchObject({
        polygonIndex: 1,
        ringIndex: 1,
      });
      expect(tool.findRingAt(multi, [1, 1])).toBeNull();
    });

    it("prefers the smallest hole when several match", () => {
      const multi: Feature<MultiPolygon> = {
        type: "Feature",
        properties: {},
        geometry: {
          type: "MultiPolygon",
          coordinates: [
            [box(0, 0, 20, 20), box(2, 2, 18, 18)],
            // An island inside the first part's hole, with its own hole.
            [box(5, 5, 15, 15), box(9, 9, 11, 11)],
          ],
        },
      };
      expect(tool.findRingAt(multi, [10, 10])).toMatchObject({
        polygonIndex: 1,
        ringIndex: 1,
      });
    });

    it("does not target a hole when the click is on a filled island in it", () => {
      const multi: Feature<MultiPolygon> = {
        type: "Feature",
        properties: {},
        geometry: {
          type: "MultiPolygon",
          coordinates: [
            [box(0, 0, 20, 20), box(2, 2, 18, 18)],
            [box(5, 5, 15, 15), box(9, 9, 11, 11)],
          ],
        },
      };
      // [6, 6] is on the island's fill, inside the first part's hole.
      expect(tool.findRingAt(multi, [6, 6])).toBeNull();
      // [3, 3] is in the first part's hole but off the island.
      expect(tool.findRingAt(multi, [3, 3])).toMatchObject({
        polygonIndex: 0,
        ringIndex: 1,
      });
    });

    it("returns null for geometries without holes", () => {
      const line: Feature = {
        type: "Feature",
        properties: {},
        geometry: {
          type: "LineString",
          coordinates: [
            [0, 0],
            [1, 1],
          ],
        },
      };
      const solid: Feature<Polygon> = {
        type: "Feature",
        properties: {},
        geometry: { type: "Polygon", coordinates: [box(0, 0, 1, 1)] },
      };
      expect(tool.findRingAt(line, [0.5, 0.5])).toBeNull();
      expect(tool.findRingAt(solid, [0.5, 0.5])).toBeNull();
    });
  });

  describe("deleteRing", () => {
    it("removes only the targeted hole and keeps id and properties", () => {
      const original = polygonWithHoles();
      const result = tool.deleteRing(original, {
        polygonIndex: 0,
        ringIndex: 1,
      });
      expect(result).not.toBeNull();
      expect(result!.id).toBe("poly-1");
      expect(result!.properties).toEqual({ name: "parcel" });
      expect((result!.geometry as Polygon).coordinates).toEqual([
        box(0, 0, 10, 10),
        box(6, 6, 7, 7),
      ]);
      // The input is untouched.
      expect(original.geometry.coordinates).toHaveLength(3);
    });

    it("keeps a MultiPolygon a MultiPolygon", () => {
      const multi: Feature<MultiPolygon> = {
        type: "Feature",
        properties: {},
        geometry: {
          type: "MultiPolygon",
          coordinates: [
            [box(0, 0, 3, 3)],
            [box(10, 10, 20, 20), box(12, 12, 14, 14)],
          ],
        },
      };
      const result = tool.deleteRing(multi, { polygonIndex: 1, ringIndex: 1 });
      expect(result!.geometry).toEqual({
        type: "MultiPolygon",
        coordinates: [[box(0, 0, 3, 3)], [box(10, 10, 20, 20)]],
      });
    });

    it("refuses to remove an outer ring or a missing ring", () => {
      const original = polygonWithHoles();
      expect(
        tool.deleteRing(original, { polygonIndex: 0, ringIndex: 0 }),
      ).toBeNull();
      expect(
        tool.deleteRing(original, { polygonIndex: 0, ringIndex: 5 }),
      ).toBeNull();
      expect(
        tool.deleteRing(original, { polygonIndex: 3, ringIndex: 1 }),
      ).toBeNull();
    });
  });

  it("countRings counts holes across parts", () => {
    expect(tool.countRings(polygonWithHoles())).toBe(2);
  });
});
