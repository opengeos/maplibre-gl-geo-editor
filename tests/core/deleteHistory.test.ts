import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { Feature } from "geojson";
import { GeoEditor } from "../../src/lib/core/GeoEditor";

interface FakeFeatureData {
  id: string;
  shape: string;
  getGeoJson: () => Feature;
  delete: () => Promise<void>;
}

/**
 * A stand-in for Geoman's `features` API that behaves like the real one where
 * history depends on it: `importGeoJsonFeature` keeps the GeoJSON `id` and
 * resolves asynchronously (Geoman 0.9+) or returns at once (older Geoman),
 * `delete` removes the feature immediately, and neither fires a Geoman event.
 */
function makeFeaturesApi({ asyncImport }: { asyncImport: boolean }) {
  const store = new Map<string, FakeFeatureData>();
  let nextId = 1;

  const add = (geoJson: Feature): FakeFeatureData => {
    const id = String(geoJson.id ?? `feature-${nextId++}`);
    const stored: Feature = { ...geoJson, id };
    const data: FakeFeatureData = {
      id,
      shape: "line",
      getGeoJson: () => stored,
      delete: async () => {
        store.delete(id);
      },
    };
    store.set(id, data);
    return data;
  };

  const features = {
    forEach: (callback: (data: FakeFeatureData) => void) =>
      Array.from(store.values()).forEach(callback),
    delete: (data: FakeFeatureData) => {
      store.delete(String(data.id));
      return Promise.resolve();
    },
    importGeoJsonFeature: (geoJson: Feature) => {
      // Geoman refuses an id it already holds.
      const data =
        geoJson.id !== undefined && store.has(String(geoJson.id))
          ? null
          : add(geoJson);
      return asyncImport ? Promise.resolve(data) : data;
    },
  };

  return { features, add, ids: () => Array.from(store.keys()).sort() };
}

function line(id: string): Feature {
  return {
    type: "Feature",
    id,
    properties: { shape: "line" },
    geometry: {
      type: "LineString",
      coordinates: [
        [0, 0],
        [1, 1],
      ],
    },
  };
}

/** Let any pending Geoman import settle, as it would between two clicks. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe.each([
  { asyncImport: true, label: "Geoman 0.9+ (async import)" },
  { asyncImport: false, label: "older Geoman (sync import)" },
])("deleting selected features with $label", ({ asyncImport }) => {
  let geoman: ReturnType<typeof makeFeaturesApi>;
  let editor: GeoEditor;

  /** Add a feature the way a finished drawing does, history entry included. */
  const draw = (id: string): FakeFeatureData => {
    const data = geoman.add(line(id));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (editor as any).recordCreateOperation(data.getGeoJson());
    return data;
  };

  const select = (...selected: FakeFeatureData[]) =>
    editor.selectFeatures(
      selected.map((data) => data.getGeoJson()),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      selected as any,
    );

  beforeEach(() => {
    // The editor logs every selection change.
    vi.spyOn(console, "log").mockImplementation(() => {});
    geoman = makeFeaturesApi({ asyncImport });
    editor = new GeoEditor();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const internal = editor as any;
    internal.geoman = { features: geoman.features };
    // The history callback updates the toolbar's undo/redo buttons.
    internal.container = document.createElement("div");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("undo restores the deleted feature and leaves the others", async () => {
    draw("A");
    const b = draw("B");
    draw("C");

    select(b);
    editor.deleteSelectedFeatures();
    expect(geoman.ids()).toEqual(["A", "C"]);

    expect(editor.undo()).toBe(true);
    await settle();
    expect(geoman.ids()).toEqual(["A", "B", "C"]);

    expect(editor.redo()).toBe(true);
    await settle();
    expect(geoman.ids()).toEqual(["A", "C"]);

    expect(editor.undo()).toBe(true);
    await settle();
    expect(geoman.ids()).toEqual(["A", "B", "C"]);
  });

  it("deletes and restores a multi-selection as one step", async () => {
    const a = draw("A");
    draw("B");
    const c = draw("C");

    select(a, c);
    editor.deleteSelectedFeatures();
    expect(geoman.ids()).toEqual(["B"]);

    expect(editor.undo()).toBe(true);
    await settle();
    expect(geoman.ids()).toEqual(["A", "B", "C"]);

    expect(editor.redo()).toBe(true);
    await settle();
    expect(geoman.ids()).toEqual(["B"]);
  });

  it("undo removes a feature again after its creation is redone", async () => {
    draw("A");

    expect(editor.undo()).toBe(true);
    await settle();
    expect(geoman.ids()).toEqual([]);

    expect(editor.redo()).toBe(true);
    await settle();
    expect(geoman.ids()).toEqual(["A"]);

    expect(editor.undo()).toBe(true);
    await settle();
    expect(geoman.ids()).toEqual([]);
  });
});
