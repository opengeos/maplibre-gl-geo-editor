import { describe, it, expect, vi, afterEach } from "vitest";
import type { Feature } from "geojson";
import { GeoEditor } from "../../src/lib/core/GeoEditor";
import type { VectorLayerTarget } from "../../src/lib/core/types";
import {
  isFeatureCompatibleWithLayer,
  mapCompatibleAttributes,
} from "../../src/lib/core/layerClipboard";

interface FakeFeatureData {
  id: string;
  geoJson: Feature;
  getGeoJson: () => Feature;
  delete: () => void;
}

function makePoly(id: string, x: number, props: Record<string, unknown> = {}): Feature {
  return {
    type: "Feature",
    id,
    properties: { name: id, height: 12, extra_only_source: "keep?", ...props },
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

function makeLine(id: string): Feature {
  return {
    type: "Feature",
    id,
    properties: { name: id },
    geometry: {
      type: "LineString",
      coordinates: [
        [0, 0],
        [2, 2],
      ],
    },
  };
}

function makeEditor(vectorLayers: VectorLayerTarget[] = []) {
  const store = new Map<string, FakeFeatureData>();
  let nextId = 100;
  const hostEl = document.createElement("div");
  document.body.appendChild(hostEl);
  const events: Array<{ type: string; detail: unknown }> = [];
  const origDispatch = hostEl.dispatchEvent.bind(hostEl);
  hostEl.dispatchEvent = (e: Event) => {
    events.push({ type: e.type, detail: (e as CustomEvent).detail });
    return origDispatch(e);
  };

  const add = (feature: Feature, id = `f-${nextId++}`): FakeFeatureData => {
    const geoJson: Feature = { ...structuredClone(feature), id };
    const fd: FakeFeatureData = {
      id,
      geoJson,
      getGeoJson: () => geoJson,
      delete: () => store.delete(id),
    };
    store.set(id, fd);
    return fd;
  };

  const editor = new GeoEditor({
    hideGeomanControl: false,
    vectorLayers,
    activeLayerId: "parcels",
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const anyEditor = editor as any;
  anyEditor.container = document.createElement("div");
  anyEditor.map = {
    getCanvas: () => ({ style: { cursor: "" } }),
    getContainer: () => hostEl,
    on: vi.fn(),
    off: vi.fn(),
  };
  anyEditor.updateSelectionHighlight = vi.fn();
  anyEditor.hideFeaturePropertiesPopup = vi.fn();
  anyEditor.hideAttributePanel = vi.fn();
  anyEditor.logSelectedFeatureCollection = vi.fn();
  anyEditor.geoman = {
    features: {
      forEach: (cb: (fd: FakeFeatureData) => void) =>
        [...store.values()].forEach(cb),
      getAll: () => ({
        type: "FeatureCollection",
        features: [...store.values()].map((fd) => fd.geoJson),
      }),
      delete: (fd: FakeFeatureData) => store.delete(fd.id),
      importGeoJsonFeature: (feature: Feature) => add(feature),
    },
    disableAllModes: vi.fn(),
    setGlobalEventsListener: vi.fn(),
    removeControls: vi.fn(),
  };
  anyEditor.setupKeyboardShortcuts();

  return { editor, anyEditor, store, add, hostEl, events };
}

let active: ReturnType<typeof makeEditor> | null = null;

afterEach(() => {
  if (active) {
    active.editor.closeContextMenu();
    active.anyEditor.removeKeyboardShortcuts();
    active = null;
  }
  document.body.innerHTML = "";
});

describe("layerClipboard helpers (#72)", () => {
  it("validates geometry compatibility and layer lock state", () => {
    const lineLayer: VectorLayerTarget = {
      id: "roads",
      name: "Roads",
      geometryTypes: ["line"],
    };
    const lockedLayer: VectorLayerTarget = {
      id: "protected",
      name: "Protected",
      locked: true,
    };

    expect(isFeatureCompatibleWithLayer(makeLine("r1"), lineLayer).compatible).toBe(true);
    expect(isFeatureCompatibleWithLayer(makePoly("p1", 0), lineLayer).compatible).toBe(false);
    expect(isFeatureCompatibleWithLayer(makePoly("p1", 0), lockedLayer).compatible).toBe(false);
  });

  it("preserves compatible attributes and applies target schema defaults", () => {
    const targetLayer: VectorLayerTarget = {
      id: "buildings",
      name: "Buildings",
      geometryTypes: ["polygon"],
      attributeSchema: {
        polygon: [
          { name: "name", type: "string" },
          { name: "height", type: "number" },
          { name: "status", type: "string", defaultValue: "active" },
        ],
      },
    };

    const mapped = mapCompatibleAttributes(
      makePoly("p1", 0, { name: "Hall", height: "24", unrelated: "drop-me", __gm_id: "p1" }),
      targetLayer,
    );
    expect(mapped).toEqual({
      name: "Hall",
      height: 24,
      status: "active",
      __layer_id: "buildings",
    });
  });
});

describe("GeoEditor cross-layer copy, cut, paste, move, and context menu (#72)", () => {
  it("supports Ctrl+X cut and Ctrl+V paste into a compatible external vector layer with full undo/redo", () => {
    const targetFeatures: Feature[] = [];
    const targetLayer: VectorLayerTarget = {
      id: "buildings",
      name: "Buildings",
      geometryTypes: ["polygon"],
      attributeSchema: {
        polygon: [
          { name: "name", type: "string" },
          { name: "height", type: "number" },
        ],
      },
      addFeatures: (features) => targetFeatures.push(...features),
      removeFeatures: (ids) => {
        for (let i = targetFeatures.length - 1; i >= 0; i--) {
          if (ids.includes(String(targetFeatures[i].id))) {
            targetFeatures.splice(i, 1);
          }
        }
      },
    };

    active = makeEditor([
      { id: "parcels", name: "Parcels", geometryTypes: ["polygon"] },
      targetLayer,
    ]);
    const { editor, store, add } = active;
    const p1 = add(makePoly("p1", 0, { name: "Block A", height: 15, extra: "drop" }), "p1");
    editor.selectFeatures([p1.geoJson], [p1]);

    // Ctrl+X cuts selected feature from source layer.
    const cutEv = new KeyboardEvent("keydown", {
      key: "x",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(cutEv);
    expect(cutEv.defaultPrevented).toBe(true);
    expect(store.size).toBe(0);

    // Switch active layer to "buildings" and press Ctrl+V to paste.
    editor.setActiveLayer("buildings");
    const pasteEv = new KeyboardEvent("keydown", {
      key: "v",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(pasteEv);
    expect(pasteEv.defaultPrevented).toBe(true);
    expect(targetFeatures).toHaveLength(1);
    // Exact geometry preserved (no offset when pasting across layers) + compatible attributes preserved.
    expect(targetFeatures[0].geometry).toEqual(p1.geoJson.geometry);
    expect(targetFeatures[0].properties).toEqual({
      name: "Block A",
      height: 15,
      __layer_id: "buildings",
    });

    // Undo paste removes from target layer; undo cut restores original to source layer.
    expect(editor.undo()).toBe(true);
    expect(targetFeatures).toHaveLength(0);
    expect(editor.undo()).toBe(true);
    expect(store.size).toBe(1);

    // Redo cut + redo paste restores moved state cleanly.
    expect(editor.redo()).toBe(true);
    expect(store.size).toBe(0);
    expect(editor.redo()).toBe(true);
    expect(targetFeatures).toHaveLength(1);
  });

  it("moves selected features to another compatible layer via context menu in a single undoable step", () => {
    const movedStore: Feature[] = [];
    const targetLayer: VectorLayerTarget = {
      id: "zones",
      name: "Zoning",
      geometryTypes: ["polygon"],
      addFeatures: (fs) => movedStore.push(...fs),
      removeFeatures: (ids) => {
        for (let i = movedStore.length - 1; i >= 0; i--) {
          if (ids.includes(String(movedStore[i].id))) movedStore.splice(i, 1);
        }
      },
    };
    const roadsLayer: VectorLayerTarget = {
      id: "roads",
      name: "Roads",
      geometryTypes: ["line"],
    };

    active = makeEditor([
      { id: "parcels", name: "Parcels", geometryTypes: ["polygon"] },
      targetLayer,
      roadsLayer,
    ]);
    const { editor, store, add, hostEl } = active;
    const p1 = add(makePoly("p1", 0, { name: "Zone 1" }), "p1");
    editor.selectFeatures([p1.geoJson], [p1]);

    // Open context menu and verify "Move selected features to layer…" items.
    editor.openContextMenu(200, 150);
    const menu = hostEl.querySelector(".geo-editor-context-menu");
    expect(menu).not.toBeNull();
    expect(menu?.textContent).toContain("Move selected features to layer…");

    // Incompatible layer ("Roads") is disabled; compatible layer ("Zoning") is enabled.
    const roadsItem = menu?.querySelector('[data-context-action="move:roads"]') as HTMLButtonElement;
    const zonesItem = menu?.querySelector('[data-context-action="move:zones"]') as HTMLButtonElement;
    expect(roadsItem.disabled).toBe(true);
    expect(zonesItem.disabled).toBe(false);

    // Click "Zoning" to move feature in one undoable operation.
    zonesItem.click();
    expect(store.size).toBe(0);
    expect(movedStore).toHaveLength(1);
    expect(editor.getHistoryState()?.undoCount).toBe(1);

    // One single Undo reverts the move completely!
    expect(editor.undo()).toBe(true);
    expect(movedStore).toHaveLength(0);
    expect(store.size).toBe(1);
  });
});
