import { describe, it, expect, vi } from "vitest";
import type { Feature } from "geojson";
import { GeoEditor } from "../../src/lib/core/GeoEditor";

interface FakeFeatureData {
  id: string;
  geoJson: Feature;
  getGeoJson: () => Feature;
  delete: () => void;
}

function makeFakeGeoman({ asyncImport = false, emitCreateOnImport = false } = {}) {
  const store = new Map<string, FakeFeatureData>();
  let nextId = 100;
  let globalListener: ((event: Record<string, unknown>) => void) | undefined;

  const add = (feature: Feature, id = String(nextId++)): FakeFeatureData => {
    const geoJson: Feature = {
      ...structuredClone(feature),
      id,
    };
    const fd: FakeFeatureData = {
      id,
      geoJson,
      getGeoJson: () => geoJson,
      delete: () => store.delete(id),
    };
    store.set(id, fd);
    return fd;
  };

  const api = {
    forEach: (cb: (fd: FakeFeatureData) => void) =>
      [...store.values()].forEach(cb),
    getAll: () => ({
      type: "FeatureCollection" as const,
      features: [...store.values()].map((fd) => fd.geoJson),
    }),
    delete: (fd: FakeFeatureData) => store.delete(fd.id),
    importGeoJsonFeature: (feature: Feature) => {
      if (asyncImport) {
        return Promise.resolve().then(() => {
          const fd = add(feature);
          if (emitCreateOnImport) {
            globalListener?.({ name: "gm:create", feature: fd });
          }
          return fd;
        });
      }
      const fd = add(feature);
      if (emitCreateOnImport) {
        globalListener?.({ name: "gm:create", feature: fd });
      }
      return fd;
    },
  };

  const geoman = {
    features: api,
    disableAllModes: vi.fn(),
    setGlobalEventsListener: (cb?: (event: Record<string, unknown>) => void) => {
      globalListener = cb;
    },
    removeControls: vi.fn(),
  };

  return { store, add, geoman };
}

function square(x: number, y: number, size: number, name: string): Feature {
  return {
    type: "Feature",
    properties: { name },
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [x, y],
          [x + size, y],
          [x + size, y + size],
          [x, y + size],
          [x, y],
        ],
      ],
    },
  };
}

function makeEditor(opts: { asyncImport?: boolean; emitCreateOnImport?: boolean } = {}) {
  const editor = new GeoEditor({ hideGeomanControl: false });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const anyEditor = editor as any;
  const fake = makeFakeGeoman(opts);
  const events: Array<{ type: string; detail: unknown }> = [];

  anyEditor.container = document.createElement("div");
  anyEditor.map = {
    getCanvas: () => ({ style: {} }),
    getContainer: () => ({
      dispatchEvent: (e: CustomEvent) => {
        events.push({ type: e.type, detail: e.detail });
      },
    }),
  };
  anyEditor.updateSelectionHighlight = vi.fn();
  anyEditor.hideFeaturePropertiesPopup = vi.fn();
  anyEditor.hideAttributePanel = vi.fn();
  anyEditor.logSelectedFeatureCollection = vi.fn();
  anyEditor.updateToolbarState = vi.fn();

  editor.setGeoman(fake.geoman);

  return { editor, anyEditor, fake, events };
}

describe.each([
  ["sync import", { asyncImport: false, emitCreateOnImport: true }],
  ["async import (Geoman 0.10)", { asyncImport: true, emitCreateOnImport: true }],
])("GeoEditor multi-surface union (%s)", (_label, opts) => {
  it("merges 3+ overlapping polygons in one operation and leaves a single undoable edit", async () => {
    const { editor, fake, events } = makeEditor(opts);

    const a = fake.add(square(0, 0, 2, "A"), "a");
    const b = fake.add(square(1, 0, 2, "B"), "b");
    const c = fake.add(square(2, 0, 2, "C"), "c");

    editor.selectFeatures([a.geoJson, b.geoJson, c.geoJson], [a, b, c]);
    editor.enableEditMode("union");

    // Flush async import microtasks.
    await Promise.resolve();
    await Promise.resolve();

    expect(fake.store.size).toBe(1);
    const [merged] = [...fake.store.values()];
    expect(merged.geoJson.geometry.type).toBe("Polygon");

    // Exactly one undoable edit recorded.
    expect(editor.getHistoryState()?.undoCount).toBe(1);
    const unionEvent = events.find((e) => e.type === "gm:union");
    expect(unionEvent).toBeDefined();
    expect((unionEvent?.detail as { success: boolean }).success).toBe(true);

    // Undo restores all three originals and removes the merged feature.
    expect(editor.undo()).toBe(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(fake.store.size).toBe(3);
    const restoredNames = [...fake.store.values()]
      .map((fd) => fd.geoJson.properties?.name)
      .sort();
    expect(restoredNames).toEqual(["A", "B", "C"]);
    expect(editor.canUndo()).toBe(false);
    expect(editor.canRedo()).toBe(true);

    // Redo removes all three originals and restores the merged feature.
    expect(editor.redo()).toBe(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(fake.store.size).toBe(1);
    expect([...fake.store.values()][0].geoJson.geometry.type).toBe("Polygon");
  });

  it("emits a validation error without modifying features when non-polygons are selected", () => {
    const { editor, fake, events } = makeEditor(opts);

    const a = fake.add(square(0, 0, 2, "A"), "a");
    const b = fake.add(square(1, 0, 2, "B"), "b");
    const line = fake.add(
      {
        type: "Feature",
        properties: { name: "L" },
        geometry: {
          type: "LineString",
          coordinates: [
            [0, 0],
            [3, 3],
          ],
        },
      },
      "l",
    );

    editor.selectFeatures([a.geoJson, b.geoJson, line.geoJson], [a, b, line]);
    editor.enableEditMode("union");

    expect(fake.store.size).toBe(3);
    expect(editor.canUndo()).toBe(false);
    const unionEvent = events.find((e) => e.type === "gm:union");
    expect(unionEvent).toBeDefined();
    expect((unionEvent?.detail as { success: boolean; error?: string }).success).toBe(false);
    expect((unionEvent?.detail as { error?: string }).error).toMatch(/Polygon or MultiPolygon/i);
  });
});
