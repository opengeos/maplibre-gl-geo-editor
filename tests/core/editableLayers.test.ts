import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Feature } from "geojson";
import type { Map as MapLibreMap } from "maplibre-gl";
import { GeoEditor } from "../../src/lib/core/GeoEditor";
import { EditableLayerManager } from "../../src/lib/core/editableLayers";
import { GeoEditorLayerAdapter } from "../../src/lib/adapters/GeoEditorLayerAdapter";
import type { GeomanInstance } from "../../src/lib/core/types";

function createMockMap() {
  const paintProps: Array<{ layerId: string; name: string; value: unknown }> = [];
  const layoutProps: Array<{ layerId: string; name: string; value: unknown }> = [];
  const canvas = document.createElement("canvas");
  const containerEl = document.createElement("div");
  const map = {
    getCanvas: vi.fn(() => canvas),
    getContainer: vi.fn(() => containerEl),
    on: vi.fn(),
    off: vi.fn(),
    getLayer: vi.fn((id: string) => ({ id })),
    getSource: vi.fn(() => undefined),
    addSource: vi.fn(),
    addLayer: vi.fn(),
    removeLayer: vi.fn(),
    removeSource: vi.fn(),
    getStyle: vi.fn(() => ({
      layers: [
        { id: "gm_main-fill", type: "fill", source: "gm_main" },
        { id: "gm_main-line", type: "line", source: "gm_main" },
        { id: "gm_main-circle", type: "circle", source: "gm_main" },
        { id: "gm_main-symbol", type: "symbol", source: "gm_main" },
      ],
    })),
    setPaintProperty: vi.fn((layerId: string, name: string, value: unknown) => {
      paintProps.push({ layerId, name, value });
    }),
    setLayoutProperty: vi.fn((layerId: string, name: string, value: unknown) => {
      layoutProps.push({ layerId, name, value });
    }),
    getLayoutProperty: vi.fn(() => "visible"),
    getPaintProperty: vi.fn(() => 1),
    project: vi.fn(([lng, lat]: [number, number]) => ({ x: lng * 10, y: lat * 10 })),
    boxZoom: { isEnabled: vi.fn(() => true), disable: vi.fn(), enable: vi.fn() },
    dragPan: { isEnabled: vi.fn(() => true), disable: vi.fn(), enable: vi.fn() },
    doubleClickZoom: {
      isEnabled: vi.fn(() => true),
      disable: vi.fn(),
      enable: vi.fn(),
    },
  };
  return { map: map as unknown as MapLibreMap, paintProps, layoutProps };
}

function createMockGeoman(initialFeatures: Feature[] = []) {
  const store = new Map<string, { id: string; feature: Feature }>();
  for (const f of initialFeatures) {
    const id = String(f.id ?? `f-${store.size + 1}`);
    store.set(id, { id, feature: { ...f, id } });
  }
  const geoman = {
    enableDraw: vi.fn(),
    disableDraw: vi.fn(),
    toggleDraw: vi.fn(),
    drawEnabled: vi.fn(() => false),
    enableMode: vi.fn(),
    disableMode: vi.fn(),
    enableGlobalEditMode: vi.fn(),
    disableGlobalEditMode: vi.fn(),
    enableGlobalDragMode: vi.fn(),
    disableGlobalDragMode: vi.fn(),
    enableGlobalRotateMode: vi.fn(),
    disableGlobalRotateMode: vi.fn(),
    enableGlobalCutMode: vi.fn(),
    disableGlobalCutMode: vi.fn(),
    enableGlobalRemovalMode: vi.fn(),
    disableGlobalRemovalMode: vi.fn(),
    disableAllModes: vi.fn(),
    getActiveDrawModes: vi.fn(() => []),
    getActiveEditModes: vi.fn(() => []),
    setGlobalEventsListener: vi.fn(),
    features: {
      getAll: vi.fn(() => ({
        type: "FeatureCollection" as const,
        features: [...store.values()].map((e) => e.feature),
      })),
      forEach: vi.fn((cb: (fd: unknown) => void) => {
        for (const entry of store.values()) {
          cb({
            id: entry.id,
            getGeoJson: () => entry.feature,
            updateGeoJsonProperties: (props: Record<string, unknown>) => {
              entry.feature = {
                ...entry.feature,
                properties: { ...(entry.feature.properties ?? {}), ...props },
              };
            },
            delete: () => {
              store.delete(entry.id);
            },
          });
        }
      }),
      delete: vi.fn((id: string) => {
        store.delete(id);
      }),
      importGeoJsonFeature: vi.fn((f: Feature) => {
        const id = String(f.id ?? `imp-${store.size + 1}`);
        const imported = { ...f, id };
        store.set(id, { id, feature: imported });
        return {
          id,
          getGeoJson: () => imported,
          delete: () => store.delete(id),
        };
      }),
      importGeoJson: vi.fn(),
      get: vi.fn(),
    },
  };
  return { geoman: geoman as unknown as GeomanInstance, store };
}

describe("EditableLayerManager", () => {
  it("creates, saves, promotes, locks, and styles annotation and sketch layers", () => {
    const manager = new EditableLayerManager();
    const sketch = manager.createLayer({
      id: "sketch-1",
      name: "Field Sketch",
      kind: "sketch",
    });
    expect(sketch.kind).toBe("sketch");
    expect(sketch.locked).toBe(false);
    expect(sketch.saved).toBe(false);

    const features: Feature[] = [
      {
        type: "Feature",
        id: "s1",
        properties: { __layer_id: "sketch-1", note: "boundary" },
        geometry: {
          type: "LineString",
          coordinates: [
            [0, 0],
            [1, 1],
          ],
        },
      },
      {
        type: "Feature",
        id: "v1",
        properties: { __layer_id: "default" },
        geometry: { type: "Point", coordinates: [2, 2] },
      },
    ];

    const saved = manager.saveLayer("sketch-1", features, {
      filename: "field-sketch.geojson",
      promoteToVector: true,
    });
    expect(saved).not.toBeNull();
    expect(saved!.count).toBe(1);
    expect(saved!.layer.saved).toBe(true);
    expect(saved!.layer.kind).toBe("vector");
    expect(saved!.featureCollection.features[0].properties?.__layer_kind).toBe(
      "vector",
    );

    // Lock and verify display/style controls still work
    manager.setLocked("sketch-1", true);
    expect(manager.isLocked("sketch-1")).toBe(true);
    expect(manager.setVisibility("sketch-1", false)?.visible).toBe(false);
    expect(manager.setOpacity("sketch-1", 0.5)?.opacity).toBe(0.5);
    expect(manager.setStyle("sketch-1", { lineColor: "#ff0000" })?.style?.lineColor).toBe(
      "#ff0000",
    );
  });
});

describe("GeoEditor editable, saveable, and lockable layers (Issue #71)", () => {
  let map: MapLibreMap;
  let paintProps: Array<{ layerId: string; name: string; value: unknown }>;
  let geoman: GeomanInstance;
  let store: Map<string, { id: string; feature: Feature }>;
  let editor: GeoEditor;

  beforeEach(() => {
    const mockMap = createMockMap();
    map = mockMap.map;
    paintProps = mockMap.paintProps;

    const initial: Feature[] = [
      {
        type: "Feature",
        id: "anno-1",
        properties: {
          __layer_id: "annotations",
          __layer_kind: "annotation",
          text: "Survey point A",
        },
        geometry: { type: "Point", coordinates: [10, 20] },
      },
      {
        type: "Feature",
        id: "sketch-1",
        properties: {
          __layer_id: "sketches",
          __layer_kind: "sketch",
        },
        geometry: {
          type: "LineString",
          coordinates: [
            [0, 0],
            [1, 1],
            [2, 0],
          ],
        },
      },
    ];
    const mockGm = createMockGeoman(initial);
    geoman = mockGm.geoman;
    store = mockGm.store;

    editor = new GeoEditor({
      createPopup: () => {
        const popup = {
          setLngLat: () => popup,
          setDOMContent: () => popup,
          setHTML: () => popup,
          addTo: () => popup,
          remove: () => popup,
        };
        return popup as unknown as ReturnType<
          NonNullable<ConstructorParameters<typeof GeoEditor>[0]["createPopup"]>
        >;
      },
    });
    editor.onAdd(map);
    editor.setGeoman(geoman);
  });

  it("edits and saves annotation and sketch layers through the unified workflow", () => {
    const anno = editor.createAnnotationLayer("Site Annotations", {
      id: "annotations",
    });
    const sketch = editor.createSketchLayer("Field Sketches", {
      id: "sketches",
    });
    expect(anno.kind).toBe("annotation");
    expect(sketch.kind).toBe("sketch");

    // Enter geometry-editing mode on the sketch layer
    expect(editor.editLayer("sketches")).toBe(true);
    expect(editor.getActiveLayerId()).toBe("sketches");
    expect(editor.getState().activeEditMode).toBe("change");

    // Save the annotation layer and promote it to a permanent vector layer
    const onSave = vi.fn();
    editor.on("gm:layersave", onSave);
    const saveResult = editor.saveLayer("annotations", {
      promoteToVector: true,
    });
    expect(saveResult).not.toBeNull();
    expect(saveResult!.count).toBe(1);
    expect(saveResult!.layer.saved).toBe(true);
    expect(saveResult!.layer.kind).toBe("vector");
    expect(store.get("anno-1")?.feature.properties?.__layer_kind).toBe("vector");
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("locks a layer to block geometry edits while keeping display, style, and read-only selection working", () => {
    editor.createSketchLayer("Field Sketches", { id: "sketches" });
    editor.editLayer("sketches");
    expect(editor.getState().activeEditMode).toBe("change");

    const lockEvents: Array<{ layerId: string; locked: boolean }> = [];
    editor.on("gm:layerlockchange", (e) => {
      lockEvents.push({ layerId: e.layerId, locked: e.locked });
    });

    // Lock the active sketch layer
    editor.setLayerLocked(true, "sketches");
    expect(editor.isLayerLocked("sketches")).toBe(true);
    expect(lockEvents).toEqual([{ layerId: "sketches", locked: true }]);

    // Active geometry-mutating edit mode should be exited
    expect(editor.getState().activeEditMode).toBeNull();

    // Draw modes and mutating edit modes are blocked while locked
    editor.enableDrawMode("polygon");
    expect(editor.getState().activeDrawMode).toBeNull();
    editor.enableEditMode("drag");
    expect(editor.getState().activeEditMode).toBeNull();
    editor.enableEditMode("change");
    expect(editor.getState().activeEditMode).toBeNull();
    expect(editor.editLayer("sketches")).toBe(false);

    // Read-only select mode remains available while locked
    editor.enableEditMode("select");
    expect(editor.getState().activeEditMode).toBe("select");

    // Deleting selected features is blocked while locked
    const sketchFeature = store.get("sketch-1")!.feature;
    editor.selectFeatures([sketchFeature]);
    editor.deleteSelectedFeatures();
    expect(store.has("sketch-1")).toBe(true);
    expect(editor.cutSelectedFeatures()).toEqual([]);

    // Toolbar draw/mutating edit buttons are disabled; select & lock buttons stay enabled
    const container = (editor as unknown as { container: HTMLElement }).container;
    const polygonBtn = container.querySelector(
      'button[data-mode="polygon"]',
    ) as HTMLButtonElement;
    const dragBtn = container.querySelector(
      'button[data-mode="drag"]',
    ) as HTMLButtonElement;
    const selectBtn = container.querySelector(
      'button[data-mode="select"]',
    ) as HTMLButtonElement;
    const lockBtn = container.querySelector(
      'button[data-helper="lock"]',
    ) as HTMLButtonElement;
    expect(polygonBtn.disabled).toBe(true);
    expect(dragBtn.disabled).toBe(true);
    expect(selectBtn.disabled).toBe(false);
    expect(lockBtn.disabled).toBe(false);
    expect(lockBtn.getAttribute("aria-pressed")).toBe("true");

    // Display and style controls remain operable while locked
    const styled = editor.setLayerStyle(
      { fillColor: "#22aa88", lineColor: "#114488", lineWidth: 3 },
      "sketches",
    );
    expect(styled?.style?.lineColor).toBe("#114488");
    expect(paintProps.some((p) => p.name === "line-color" && p.value === "#114488")).toBe(
      true,
    );

    const opacityUpdated = editor.setLayerOpacity(0.6, "sketches");
    expect(opacityUpdated?.opacity).toBe(0.6);

    editor.setLayerVisibility(false);
    expect(editor.getEditableLayer("sketches")?.visible).toBe(false);
    editor.setLayerVisibility(true);
    expect(editor.getEditableLayer("sketches")?.visible).toBe(true);

    // Layer adapter exposes lock state without blocking display controls
    const adapter = new GeoEditorLayerAdapter(editor);
    expect(adapter.isLocked()).toBe(true);
    adapter.setLocked(false);
    expect(editor.isLayerLocked("sketches")).toBe(false);
    expect(polygonBtn.disabled).toBe(false);
    expect(dragBtn.disabled).toBe(false);

    // Unlocking restores drawing & editing
    editor.enableDrawMode("polygon");
    expect(editor.getState().activeDrawMode).toBe("polygon");
  });

  it("toggles lock state from the toolbar lock button", () => {
    const container = (editor as unknown as { container: HTMLElement }).container;
    const lockBtn = container.querySelector(
      'button[data-helper="lock"]',
    ) as HTMLButtonElement;
    expect(lockBtn).not.toBeNull();
    expect(editor.isLayerLocked()).toBe(false);

    lockBtn.click();
    expect(editor.isLayerLocked()).toBe(true);
    expect(lockBtn.getAttribute("aria-pressed")).toBe("true");

    lockBtn.click();
    expect(editor.isLayerLocked()).toBe(false);
    expect(lockBtn.getAttribute("aria-pressed")).toBe("false");
  });
});
