import { describe, it, expect, vi } from "vitest";
import type { Feature } from "geojson";
import { GeoEditor } from "../../src/lib/core/GeoEditor";
import { HistoryManager } from "../../src/lib/core/HistoryManager";
import type { HistoryChangeEvent } from "../../src/lib/core/types";

interface FakeFeatureData {
  id: string;
  geoJson: Feature;
  getGeoJson: () => Feature;
  updateGeometry: (geom: Feature["geometry"]) => void;
  delete: () => void;
}

function makeFakeStore() {
  const store = new Map<string, FakeFeatureData>();
  let nextId = 1;
  let listener: ((event: Record<string, unknown>) => void) | undefined;

  const add = (feature: Feature, id = `f-${nextId++}`): FakeFeatureData => {
    const geoJson: Feature = { ...structuredClone(feature), id };
    const fd: FakeFeatureData = {
      id,
      geoJson,
      getGeoJson: () => geoJson,
      updateGeometry: (geometry) => {
        fd.geoJson = { ...fd.geoJson, geometry };
      },
      delete: () => store.delete(id),
    };
    store.set(id, fd);
    return fd;
  };

  const geoman = {
    features: {
      forEach: (cb: (fd: FakeFeatureData) => void) =>
        [...store.values()].forEach(cb),
      getAll: () => ({
        type: "FeatureCollection" as const,
        features: [...store.values()].map((fd) => fd.geoJson),
      }),
      delete: (fd: FakeFeatureData) => store.delete(fd.id),
      importGeoJsonFeature: (feature: Feature) => add(feature),
    },
    disableAllModes: vi.fn(),
    setGlobalEventsListener: (cb?: (event: Record<string, unknown>) => void) => {
      listener = cb;
    },
    removeControls: vi.fn(),
  };

  return {
    store,
    add,
    geoman,
    fire: (event: Record<string, unknown>) => listener?.(event),
  };
}

function makeSquare(x: number, name: string): Feature {
  return {
    type: "Feature",
    properties: { name },
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [x, 0],
          [x + 1, 0],
          [x + 1, 1],
          [x, 1],
          [x, 0],
        ],
      ],
    },
  };
}

describe("Global undo/redo synchronization with GeoEditor (#77)", () => {
  it("keeps global HistoryManager and GeoEditor toolbar buttons synchronized across alternating undo/redo steps", () => {
    const appHistory = new HistoryManager();
    const stateEvents: HistoryChangeEvent[] = [];
    const editor = new GeoEditor({
      hideGeomanControl: false,
      historyAdapter: appHistory,
      onHistoryStateChange: (e) => stateEvents.push(e),
    });

    // Build a minimal toolbar container with undo/redo buttons.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const anyEditor = editor as any;
    anyEditor.container = document.createElement("div");
    anyEditor.container.appendChild(anyEditor.createHistoryToolsGroup());
    anyEditor.updateSelectionHighlight = vi.fn();
    anyEditor.hideFeaturePropertiesPopup = vi.fn();
    anyEditor.hideAttributePanel = vi.fn();
    anyEditor.logSelectedFeatureCollection = vi.fn();

    const fake = makeFakeStore();
    editor.setGeoman(fake.geoman);

    const undoBtn = anyEditor.container.querySelector('[data-history="undo"]') as HTMLButtonElement;
    const redoBtn = anyEditor.container.querySelector('[data-history="redo"]') as HTMLButtonElement;
    expect(undoBtn.disabled).toBe(true);
    expect(redoBtn.disabled).toBe(true);

    // Step 1: Create feature A inside GeoEditor -> recorded into shared appHistory.
    const a = fake.add(makeSquare(0, "A"), "a");
    fake.fire({ name: "gm:create", feature: a });

    expect(appHistory.getState().undoCount).toBe(1);
    expect(editor.getHistoryState()?.undoCount).toBe(1);
    expect(undoBtn.disabled).toBe(false);
    expect(undoBtn.title).toContain("Create Polygon");

    // Step 2: Interleave a host application command on the SAME global stack.
    let appLabel = "initial";
    appHistory.record({
      description: "Rename map layer",
      type: "edit",
      execute: () => {
        appLabel = "renamed";
      },
      undo: () => {
        appLabel = "initial";
      },
    });
    appLabel = "renamed";

    expect(editor.getHistoryState()?.undoCount).toBe(2);
    expect(undoBtn.title).toContain("Rename map layer");

    // Step 3: Undo via GeoEditor undoes the global app command first (one coherent timeline).
    expect(editor.undo()).toBe(true);
    expect(appLabel).toBe("initial");
    expect(appHistory.getState()).toEqual({
      canUndo: true,
      canRedo: true,
      undoCount: 1,
      redoCount: 1,
    });
    expect(redoBtn.disabled).toBe(false);

    // Step 4: Undo via GLOBAL application control undoes the GeoEditor feature creation cleanly!
    expect(appHistory.undo()).toBe(true);
    expect(fake.store.size).toBe(0);
    // GeoEditor toolbar buttons stay automatically in sync via subscribe().
    expect(undoBtn.disabled).toBe(true);
    expect(redoBtn.disabled).toBe(false);
    expect(editor.canUndo()).toBe(false);
    expect(editor.canRedo()).toBe(true);

    // Step 5: Redo via GLOBAL application control restores the feature without re-recording duplicates.
    expect(appHistory.redo()).toBe(true);
    expect(fake.store.size).toBe(1);
    expect(appHistory.getState().undoCount).toBe(1);
    expect(appHistory.getState().redoCount).toBe(1);

    // Step 6: Redo via GeoEditor re-applies the global app command.
    expect(editor.redo()).toBe(true);
    expect(appLabel).toBe("renamed");
    expect(editor.canRedo()).toBe(false);
    expect(redoBtn.disabled).toBe(true);
    expect(stateEvents.length).toBeGreaterThan(0);
  });

  it("supports attaching a shared HistoryAdapter at runtime via setHistoryAdapter()", () => {
    const editor = new GeoEditor({ hideGeomanControl: false });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const anyEditor = editor as any;
    anyEditor.container = document.createElement("div");
    anyEditor.container.appendChild(anyEditor.createHistoryToolsGroup());
    anyEditor.updateSelectionHighlight = vi.fn();
    anyEditor.logSelectedFeatureCollection = vi.fn();

    const appHistory = new HistoryManager();
    appHistory.record({
      description: "Host edit",
      type: "edit",
      execute: () => {},
      undo: () => {},
    });

    editor.setHistoryAdapter(appHistory);
    expect(editor.getHistoryAdapter()).toBe(appHistory);
    expect(editor.canUndo()).toBe(true);

    const undoBtn = anyEditor.container.querySelector('[data-history="undo"]') as HTMLButtonElement;
    expect(undoBtn.disabled).toBe(false);
    expect(undoBtn.title).toContain("Host edit");
  });

  it("invalidates stale internal history when notifyExternalStateChange() signals an out-of-band global revert", () => {
    const events: HistoryChangeEvent[] = [];
    const editor = new GeoEditor({
      hideGeomanControl: false,
      onHistoryStateChange: (e) => events.push(e),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const anyEditor = editor as any;
    anyEditor.container = document.createElement("div");
    anyEditor.container.appendChild(anyEditor.createHistoryToolsGroup());
    anyEditor.updateSelectionHighlight = vi.fn();
    anyEditor.logSelectedFeatureCollection = vi.fn();

    const fake = makeFakeStore();
    editor.setGeoman(fake.geoman);

    const a = fake.add(makeSquare(0, "A"), "a");
    fake.fire({ name: "gm:create", feature: a });
    expect(editor.canUndo()).toBe(true);

    // Host performs a separate global undo/revert outside GeoEditor.
    editor.notifyExternalStateChange("Global undo reverted layer");

    expect(editor.canUndo()).toBe(false);
    expect(editor.canRedo()).toBe(false);
    expect(editor.undo()).toBe(false);
    expect(events.some((e) => e.action === "invalidate")).toBe(true);
  });

  it("restores the command stack cleanly if a command throws during undo/redo", () => {
    const history = new HistoryManager();
    history.record({
      description: "Failing command",
      type: "edit",
      execute: () => {},
      undo: () => {
        throw new Error("boom");
      },
    });

    expect(() => history.undo()).toThrow("boom");
    expect(history.canUndo()).toBe(true);
    expect(history.canRedo()).toBe(false);
  });
});
