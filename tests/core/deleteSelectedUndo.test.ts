import { describe, it, expect, vi } from "vitest";
import type { Feature } from "geojson";
import { GeoEditor } from "../../src/lib/core/GeoEditor";

interface FakeFeatureData {
  id: string;
  geoJson: Feature;
  getGeoJson: () => Feature;
  delete: () => void;
}

/**
 * Build an in-memory stand-in for Geoman's `features` API. Like the real one,
 * a programmatic `delete` does not emit `feature_removed`.
 */
function makeFeaturesApi({ asyncImport = false } = {}) {
  const store = new Map<string, FakeFeatureData>();
  let nextId = 100;

  const add = (feature: Feature, id = String(nextId++)): FakeFeatureData => {
    const geoJson: Feature = { ...feature, id };
    const fd: FakeFeatureData = {
      id,
      geoJson,
      getGeoJson: () => geoJson,
      delete: () => store.delete(id),
    };
    store.set(id, fd);
    return fd;
  };

  return {
    store,
    add,
    api: {
      forEach: (cb: (fd: FakeFeatureData) => void) =>
        [...store.values()].forEach(cb),
      delete: (fd: FakeFeatureData) => store.delete(fd.id),
      // Geoman's real importGeoJsonFeature resolves asynchronously.
      importGeoJsonFeature: (feature: Feature) =>
        asyncImport ? Promise.resolve(add(feature)) : add(feature),
    },
  };
}

const polygon = (name: string, x: number): Feature => ({
  type: "Feature",
  properties: { name },
  geometry: {
    type: "Polygon",
    coordinates: [
      [
        [x, 0],
        [x + 1, 0],
        [x + 1, 1],
        [x, 0],
      ],
    ],
  },
});

/** Create an editor wired to the fake API, with UI side effects stubbed. */
function makeEditor({ asyncImport = false } = {}) {
  const onFeatureDelete = vi.fn();
  const onFeatureCreate = vi.fn();
  const editor = new GeoEditor({ onFeatureDelete, onFeatureCreate });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const anyEditor = editor as any;
  const fake = makeFeaturesApi({ asyncImport });
  anyEditor.geoman = { features: fake.api };
  anyEditor.container = document.createElement("div");
  anyEditor.updateSelectionHighlight = vi.fn();
  anyEditor.hideFeaturePropertiesPopup = vi.fn();
  anyEditor.hideAttributePanel = vi.fn();
  anyEditor.logSelectedFeatureCollection = vi.fn();
  return { editor, anyEditor, fake, onFeatureDelete, onFeatureCreate };
}

const names = (store: Map<string, FakeFeatureData>) =>
  [...store.values()].map((fd) => fd.geoJson.properties?.name).sort();

describe("deleteSelectedFeatures history", () => {
  it("records the delete so Undo restores the feature", () => {
    const { editor, anyEditor, fake } = makeEditor();
    fake.add(polygon("A", 0), "a");
    const b = fake.add(polygon("B", 2), "b");

    anyEditor.state.selectedFeatures = [
      { id: "b", feature: b.geoJson, geomanData: b },
    ];
    editor.deleteSelectedFeatures();

    expect(names(fake.store)).toEqual(["A"]);
    expect(editor.canUndo()).toBe(true);

    expect(editor.undo()).toBe(true);
    expect(names(fake.store)).toEqual(["A", "B"]);

    expect(editor.redo()).toBe(true);
    expect(names(fake.store)).toEqual(["A"]);
  });

  it("does not undo an earlier action in place of the delete", () => {
    const { editor, anyEditor, fake } = makeEditor();
    fake.add(polygon("A", 0), "a");
    const b = fake.add(polygon("B", 2), "b");
    const c = fake.add(polygon("C", 4), "c");
    // C was drawn last: its create is the previous history entry.
    anyEditor.recordCreateOperation(c.geoJson);

    anyEditor.state.selectedFeatures = [
      { id: "b", feature: b.geoJson, geomanData: b },
    ];
    editor.deleteSelectedFeatures();
    expect(names(fake.store)).toEqual(["A", "C"]);

    editor.undo();
    expect(names(fake.store)).toEqual(["A", "B", "C"]);
  });

  it("undoes a multi-feature delete in one step", () => {
    const { editor, anyEditor, fake } = makeEditor();
    const a = fake.add(polygon("A", 0), "a");
    const b = fake.add(polygon("B", 2), "b");

    anyEditor.state.selectedFeatures = [
      { id: "a", feature: a.geoJson, geomanData: a },
      { id: "b", feature: b.geoJson, geomanData: b },
    ];
    editor.deleteSelectedFeatures();
    expect(names(fake.store)).toEqual([]);

    editor.undo();
    expect(names(fake.store)).toEqual(["A", "B"]);
    expect(editor.canUndo()).toBe(false);
  });

  it("redoes the delete after an undo whose import is asynchronous", async () => {
    const { editor, anyEditor, fake } = makeEditor({ asyncImport: true });
    fake.add(polygon("A", 0), "a");
    const b = fake.add(polygon("B", 2), "b");

    anyEditor.state.selectedFeatures = [
      { id: "b", feature: b.geoJson, geomanData: b },
    ];
    editor.deleteSelectedFeatures();
    editor.undo();
    await Promise.resolve();
    expect(names(fake.store)).toEqual(["A", "B"]);

    editor.redo();
    expect(names(fake.store)).toEqual(["A"]);
  });

  it("restores the feature as it is now, not the selection snapshot", () => {
    const { editor, anyEditor, fake } = makeEditor();
    const b = fake.add(polygon("B", 2), "b");
    const snapshot = structuredClone(b.geoJson);
    // The feature was moved after it was selected.
    const moved = polygon("B", 10);
    b.geoJson.geometry = moved.geometry;

    anyEditor.state.selectedFeatures = [
      { id: "b", feature: snapshot, geomanData: b },
    ];
    editor.deleteSelectedFeatures();
    editor.undo();

    const [restored] = [...fake.store.values()];
    expect(restored.geoJson.geometry).toEqual(moved.geometry);
  });

  it("records nothing when history is disabled", () => {
    const editor = new GeoEditor({ enableHistory: false });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const anyEditor = editor as any;
    const fake = makeFeaturesApi();
    anyEditor.geoman = { features: fake.api };
    anyEditor.updateSelectionHighlight = vi.fn();
    anyEditor.hideFeaturePropertiesPopup = vi.fn();
    anyEditor.hideAttributePanel = vi.fn();
    anyEditor.logSelectedFeatureCollection = vi.fn();
    const a = fake.add(polygon("A", 0), "a");

    anyEditor.state.selectedFeatures = [
      { id: "a", feature: a.geoJson, geomanData: a },
    ];
    editor.deleteSelectedFeatures();
    expect(fake.store.size).toBe(0);
    expect(editor.canUndo()).toBe(false);
  });
});
