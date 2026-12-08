import { describe, it, expect } from "vitest";
import type { Feature, Geometry } from "geojson";
import { EditFeatureCommand } from "../../src/lib/core/commands/EditFeatureCommand";
import type { GeomanFeaturesAPI } from "../../src/lib/core/types";

const line = (x: number, id?: string): Feature => ({
  type: "Feature",
  ...(id ? { id } : {}),
  properties: {},
  geometry: {
    type: "LineString",
    coordinates: [
      [x, 0],
      [x + 1, 1],
    ],
  },
});

/**
 * A stand-in for Geoman's features API whose `forEach` can be made to throw,
 * which sends EditFeatureCommand down its delete-and-reimport fallback. The
 * re-imported feature gets a fresh id, as it does when Geoman assigns one.
 */
function makeFeaturesApi(asyncImport: boolean) {
  const updates: Array<{ id: string; geometry: Geometry }> = [];
  const store = new Map<string, { id: string; geoJson: Feature }>();
  let nextId = 200;
  const state = { forEachThrows: true };

  const add = (feature: Feature) => {
    const id = String(nextId++);
    const fd = {
      id,
      geoJson: { ...feature, id: undefined },
      updateGeometry: (geometry: Geometry) => updates.push({ id, geometry }),
    };
    store.set(id, fd);
    return fd;
  };

  const api = {
    forEach: (cb: (fd: unknown) => void) => {
      if (state.forEachThrows) throw new Error("forEach failed");
      [...store.values()].forEach(cb);
    },
    delete: (fd: { id: string }) => store.delete(fd.id),
    importGeoJsonFeature: (feature: Feature) =>
      asyncImport ? Promise.resolve(add(feature)) : add(feature),
  } as unknown as GeomanFeaturesAPI;

  return { api, state, store, updates };
}

describe.each([
  ["async (Geoman 0.9+)", true],
  ["sync (older Geoman)", false],
])("EditFeatureCommand re-import fallback, %s import", (_label, asyncImport) => {
  it("tracks the re-imported feature so a later undo reaches it", async () => {
    const fake = makeFeaturesApi(asyncImport);
    const oldFeature = line(0, "1");
    const newFeature = line(5, "1");
    const command = new EditFeatureCommand(oldFeature, newFeature, {
      featuresApi: fake.api,
    });

    // forEach throws, so the command deletes and re-imports the feature.
    command.execute();
    await Promise.resolve();
    expect([...fake.store.keys()]).toEqual(["200"]);

    // With forEach working again, undo must find the re-imported feature by
    // the id Geoman gave it.
    fake.state.forEachThrows = false;
    command.undo();

    expect(fake.updates).toEqual([{ id: "200", geometry: oldFeature.geometry }]);
  });
});
