import { describe, it, expect, vi } from "vitest";
import type { Feature } from "geojson";
import { GeoEditor } from "../../src/lib/core/GeoEditor";
import { GeoEditorLayerAdapter } from "../../src/lib/adapters/GeoEditorLayerAdapter";
import {
  findClosestFeatureAtPoint,
  pointToSegmentDistancePx,
} from "../../src/lib/utils/selectionHitTest";

function makeLine(id: string, coords: [number, number][]): Feature {
  return {
    type: "Feature",
    id,
    properties: { name: id },
    geometry: { type: "LineString", coordinates: coords },
  };
}

function makeMultiLine(id: string, lines: [number, number][][]): Feature {
  return {
    type: "Feature",
    id,
    properties: { name: id },
    geometry: { type: "MultiLineString", coordinates: lines },
  };
}

function makeSquare(id: string, x: number, y: number, size: number): Feature {
  return {
    type: "Feature",
    id,
    properties: { name: id },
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

function makeMockMap() {
  const listeners = new Map<string, Set<(e: unknown) => void>>();
  const layers = new Map<
    string,
    { id: string; source: string; type: string; layout: Record<string, unknown> }
  >([
    [
      "gm_main-line",
      { id: "gm_main-line", source: "gm_main", type: "line", layout: { visibility: "visible" } },
    ],
    [
      "gm_main-fill",
      { id: "gm_main-fill", source: "gm_main", type: "fill", layout: { visibility: "visible" } },
    ],
  ]);
  const sources = new Map<string, { setData: ReturnType<typeof vi.fn> }>();
  let boxZoomEnabled = true;

  const map = {
    getCanvas: () => ({ style: { cursor: "" } }),
    getContainer: () => document.createElement("div"),
    getZoom: () => 14,
    // 1 degree = 1000 pixels for deterministic screen-space math.
    project: ([lng, lat]: [number, number]) => ({ x: lng * 1000, y: -lat * 1000 }),
    boxZoom: {
      isEnabled: () => boxZoomEnabled,
      disable: vi.fn(() => {
        boxZoomEnabled = false;
      }),
      enable: vi.fn(() => {
        boxZoomEnabled = true;
      }),
    },
    on: (event: string, cb: (e: unknown) => void) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(cb);
    },
    off: (event: string, cb: (e: unknown) => void) => {
      listeners.get(event)?.delete(cb);
    },
    emit: (event: string, payload?: unknown) => {
      listeners.get(event)?.forEach((cb) => cb(payload));
    },
    getStyle: () => ({ layers: [...layers.values()] }),
    getLayer: (id: string) => layers.get(id),
    addLayer: (layer: { id: string; source: string; type: string }) => {
      layers.set(layer.id, { ...layer, layout: { visibility: "visible" } });
    },
    removeLayer: (id: string) => {
      layers.delete(id);
    },
    moveLayer: vi.fn(),
    setFilter: vi.fn(),
    setLayoutProperty: (id: string, prop: string, value: unknown) => {
      const layer = layers.get(id);
      if (layer) layer.layout[prop] = value;
    },
    getLayoutProperty: (id: string, prop: string) => layers.get(id)?.layout[prop],
    getSource: (id: string) => sources.get(id),
    addSource: (id: string) => {
      sources.set(id, { setData: vi.fn() });
    },
    removeSource: (id: string) => {
      sources.delete(id);
    },
  };

  return { map, layers, sources };
}

describe("selectionHitTest", () => {
  it("computes accurate pixel distance to a line segment", () => {
    expect(pointToSegmentDistancePx({ x: 50, y: 10 }, { x: 0, y: 0 }, { x: 100, y: 0 })).toBe(10);
    expect(pointToSegmentDistancePx({ x: 110, y: 0 }, { x: 0, y: 0 }, { x: 100, y: 0 })).toBe(10);
  });

  it("selects a thin LineString and MultiLineString within pixel tolerance without pixel-perfect clicking", () => {
    const line = makeLine("thin-line", [
      [0, 0],
      [1, 0],
    ]);
    const multiLine = makeMultiLine("multi-line", [
      [
        [0, 0.2],
        [1, 0.2],
      ],
      [
        [0, 0.5],
        [1, 0.5],
      ],
    ]);
    const project = ([lng, lat]: [number, number]) => ({
      x: lng * 1000,
      y: -lat * 1000,
    });

    // 10px away from thin-line (y = 0 -> screen y = 0; click at y = 10px)
    const hitLine = findClosestFeatureAtPoint(
      [
        { feature: line, data: "thin-line" },
        { feature: multiLine, data: "multi-line" },
      ],
      [0.5, -0.01],
      { tolerancePx: 15, clickPointPx: { x: 500, y: 10 }, project },
    );
    expect(hitLine?.data).toBe("thin-line");

    // 12px away from second part of multi-line (lat = 0.5 -> screen y = -500)
    const hitMulti = findClosestFeatureAtPoint(
      [
        { feature: line, data: "thin-line" },
        { feature: multiLine, data: "multi-line" },
      ],
      [0.5, 0.512],
      { tolerancePx: 15, clickPointPx: { x: 500, y: -512 }, project },
    );
    expect(hitMulti?.data).toBe("multi-line");

    // 25px away misses with 15px tolerance
    const miss = findClosestFeatureAtPoint(
      [{ feature: line, data: "thin-line" }],
      [0.5, -0.025],
      { tolerancePx: 15, clickPointPx: { x: 500, y: 25 }, project },
    );
    expect(miss).toBeNull();
  });

  it("prefers a thin line over an enclosing polygon when clicking near the line", () => {
    const poly = makeSquare("bg-poly", 0, 0, 1);
    const line = makeLine("overlay-line", [
      [0.1, 0.5],
      [0.9, 0.5],
    ]);
    const project = ([lng, lat]: [number, number]) => ({
      x: lng * 1000,
      y: -lat * 1000,
    });

    // Click inside polygon and 8px away from the line.
    const hit = findClosestFeatureAtPoint(
      [
        { feature: poly, data: "bg-poly" },
        { feature: line, data: "overlay-line" },
      ],
      [0.5, 0.508],
      { tolerancePx: 15, clickPointPx: { x: 500, y: -508 }, project },
    );
    expect(hit?.data).toBe("overlay-line");
  });

  it("handles MultiLineString in geographic fallback when projection is unavailable", () => {
    const multiLine = makeMultiLine("multi-geo", [
      [
        [0, 0],
        [1, 0],
      ],
      [
        [0, 0.1],
        [1, 0.1],
      ],
    ]);
    const hit = findClosestFeatureAtPoint(
      [{ feature: multiLine, data: "multi-geo" }],
      [0.5, 0.1001],
      { tolerancePx: 15, toleranceKm: 0.5 },
    );
    expect(hit?.data).toBe("multi-geo");
  });
});

describe("GeoEditor selection tolerance and lifecycle (#74)", () => {
  function setupEditor(features: Feature[]) {
    const { map, layers, sources } = makeMockMap();
    const onSelectionChange = vi.fn();
    const popupRemove = vi.fn();
    const editor = new GeoEditor({
      hideGeomanControl: false,
      selectionTolerance: 15,
      onSelectionChange,
      createPopup: () => {
        const popup = {
          setLngLat: () => popup,
          setDOMContent: () => popup,
          setHTML: () => popup,
          addTo: () => popup,
          remove: () => {
            popupRemove();
            return popup;
          },
        };
        return popup;
      },
    });

    const fds = features.map((f) => ({
      id: String(f.id),
      shape: f.geometry.type.toLowerCase(),
      geoJson: f,
      getGeoJson: () => f,
      delete: vi.fn(),
    }));
    let globalListener: ((e: unknown) => void) | undefined;
    const geoman = {
      features: {
        forEach: (cb: (fd: unknown) => void) => fds.forEach(cb),
        getAll: () => ({ type: "FeatureCollection", features }),
        getFeatureByMouseEvent: vi.fn(() => null),
      },
      disableAllModes: vi.fn(),
      setGlobalEventsListener: (cb?: (e: unknown) => void) => {
        globalListener = cb;
      },
      removeControls: vi.fn(),
    };

    editor.setGeoman(geoman);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    editor.onAdd(map as any);

    return {
      editor,
      map,
      layers,
      sources,
      fds,
      geoman,
      onSelectionChange,
      fireGeoman: (event: unknown) => globalListener?.(event),
    };
  }

  it("selects a thin line when clicking within selectionTolerance pixels", () => {
    const line = makeLine("thin-line", [
      [0, 0],
      [1, 0],
    ]);
    const { editor, map } = setupEditor([line]);

    editor.enableSelectMode();
    // Click 10 pixels away from the line; Geoman's strict hit test returns null.
    map.emit("click", {
      lngLat: { lng: 0.5, lat: -0.01 },
      point: { x: 500, y: 10 },
      originalEvent: { shiftKey: false },
    });

    expect(editor.getSelectedFeatures()).toHaveLength(1);
    expect(editor.getSelectedFeatures()[0].id).toBe("thin-line");
  });

  it("clears selection and blocks clicks when the layer is hidden via GeoEditorLayerAdapter or style changes", () => {
    const line = makeLine("thin-line", [
      [0, 0],
      [1, 0],
    ]);
    const { editor, map, fds } = setupEditor([line]);
    const adapter = new GeoEditorLayerAdapter(editor);

    editor.enableSelectMode();
    editor.selectFeatures([line], [fds[0]]);
    expect(editor.getSelectedFeatures()).toHaveLength(1);

    // Hide layer via adapter.
    adapter.setVisibility("geo-editor-features", false);
    expect(editor.getSelectedFeatures()).toHaveLength(0);
    expect(editor.isLayerVisible()).toBe(false);

    // Clicking while hidden must not re-select the hidden feature.
    map.emit("click", {
      lngLat: { lng: 0.5, lat: 0 },
      point: { x: 500, y: 0 },
      originalEvent: { shiftKey: false },
    });
    expect(editor.getSelectedFeatures()).toHaveLength(0);

    // Show layer again, re-select, then hide externally via map.setLayoutProperty + styledata.
    adapter.setVisibility("geo-editor-features", true);
    editor.enableSelectMode();
    editor.selectFeatures([line], [fds[0]]);
    expect(editor.getSelectedFeatures()).toHaveLength(1);

    map.setLayoutProperty("gm_main-line", "visibility", "none");
    map.setLayoutProperty("gm_main-fill", "visibility", "none");
    map.emit("styledata");
    expect(editor.getSelectedFeatures()).toHaveLength(0);
  });

  it("clears selection and disables active modes when the GeoEditor toolbox is collapsed or removed", () => {
    const poly = makeSquare("p1", 0, 0, 1);
    const { editor, fds, map, layers, sources } = setupEditor([poly]);

    editor.enableSelectMode();
    editor.selectFeatures([poly], [fds[0]]);
    expect(editor.getSelectedFeatures()).toHaveLength(1);

    // Collapsing the toolbox clears selection and exits select mode.
    editor.collapse();
    expect(editor.isCollapsed()).toBe(true);
    expect(editor.getSelectedFeatures()).toHaveLength(0);
    expect(editor.getState().activeEditMode).toBeNull();

    // Expanding, selecting again, and removing the control clears selection and removes highlight layers.
    editor.expand();
    editor.enableSelectMode();
    editor.selectFeatures([poly], [fds[0]]);
    expect(layers.has("geo-editor-selection-fill-layer")).toBe(true);
    expect(sources.has("geo-editor-selection-source")).toBe(true);

    editor.onRemove();
    expect(editor.getSelectedFeatures()).toHaveLength(0);
    expect(layers.has("geo-editor-selection-fill-layer")).toBe(false);
    expect(sources.has("geo-editor-selection-source")).toBe(false);
    expect(map.boxZoom.enable).toHaveBeenCalled();
  });

  it("removes a feature from selection when it is deleted externally via Geoman", () => {
    const poly = makeSquare("p1", 0, 0, 1);
    const { editor, fds, fireGeoman } = setupEditor([poly]);

    editor.selectFeatures([poly], [fds[0]]);
    expect(editor.getSelectedFeatures()).toHaveLength(1);

    fireGeoman({ action: "feature_removed", feature: fds[0] });
    expect(editor.getSelectedFeatures()).toHaveLength(0);
  });

  it("temporarily disables MapLibre boxZoom in select mode so Shift+click reaches selection", () => {
    const poly = makeSquare("p1", 0, 0, 1);
    const { editor, map } = setupEditor([poly]);

    editor.enableSelectMode();
    expect(map.boxZoom.disable).toHaveBeenCalledTimes(1);

    editor.disableSelectMode();
    expect(map.boxZoom.enable).toHaveBeenCalledTimes(1);
  });
});
