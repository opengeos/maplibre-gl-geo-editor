import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Feature } from "geojson";
import type { Map as MapLibreMap } from "maplibre-gl";
import { GeoEditor } from "../../src/lib/core/GeoEditor";
import {
  DEFAULT_SNAP_TARGETS,
  findBestSnapTarget,
} from "../../src/lib/core/snapTargets";
import type { GeomanInstance } from "../../src/lib/core/types";

const project1to1 = ([x, y]: [number, number]) => ({ x, y });

describe("findBestSnapTarget (Issue #80)", () => {
  const square: Feature = {
    type: "Feature",
    id: "sq",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [100, 0],
          [100, 100],
          [0, 100],
          [0, 0],
        ],
      ],
    },
  };

  const crossLineA: Feature = {
    type: "Feature",
    id: "line-a",
    properties: {},
    geometry: {
      type: "LineString",
      coordinates: [
        [200, 0],
        [300, 100],
      ],
    },
  };

  const crossLineB: Feature = {
    type: "Feature",
    id: "line-b",
    properties: {},
    geometry: {
      type: "LineString",
      coordinates: [
        [200, 100],
        [300, 0],
      ],
    },
  };

  it("snaps to vertices, midpoints, edges, intersections, and feature centers independently", () => {
    // Vertex
    const v = findBestSnapTarget(
      [3, 2],
      { x: 3, y: 2 },
      [square],
      project1to1,
      { ...DEFAULT_SNAP_TARGETS, edge: false, midpoint: false, center: false, intersection: false },
      10,
    );
    expect(v?.targetType).toBe("vertex");
    expect(v?.coordinate).toEqual([0, 0]);
    expect(v?.label).toBe("Vertex");

    // Midpoint
    const m = findBestSnapTarget(
      [51, 2],
      { x: 51, y: 2 },
      [square],
      project1to1,
      { vertex: false, edge: false, midpoint: true, intersection: false, center: false },
      10,
    );
    expect(m?.targetType).toBe("midpoint");
    expect(m?.coordinate).toEqual([50, 0]);
    expect(m?.label).toBe("Midpoint");

    // Edge
    const e = findBestSnapTarget(
      [25, 4],
      { x: 25, y: 4 },
      [square],
      project1to1,
      { vertex: false, edge: true, midpoint: false, intersection: false, center: false },
      10,
    );
    expect(e?.targetType).toBe("edge");
    expect(e?.coordinate).toEqual([25, 0]);
    expect(e?.label).toBe("Edge");

    // Feature center
    const c = findBestSnapTarget(
      [48, 52],
      { x: 48, y: 52 },
      [square],
      project1to1,
      { vertex: false, edge: false, midpoint: false, intersection: false, center: true },
      10,
    );
    expect(c?.targetType).toBe("center");
    expect(c?.coordinate[0]).toBeCloseTo(50, 5);
    expect(c?.coordinate[1]).toBeCloseTo(50, 5);
    expect(c?.label).toBe("Center");

    // Segment intersection at (250, 50)
    const ix = findBestSnapTarget(
      [252, 49],
      { x: 252, y: 49 },
      [crossLineA, crossLineB],
      project1to1,
      { vertex: false, edge: false, midpoint: false, intersection: true, center: false },
      10,
    );
    expect(ix?.targetType).toBe("intersection");
    expect(ix?.coordinate[0]).toBeCloseTo(250, 5);
    expect(ix?.coordinate[1]).toBeCloseTo(50, 5);
    expect(ix?.label).toBe("Intersection");
  });

  it("respects tolerance and prioritizes discrete targets over edge snaps", () => {
    // Outside tolerance of 5px
    const miss = findBestSnapTarget(
      [50, 8],
      { x: 50, y: 8 },
      [square],
      project1to1,
      DEFAULT_SNAP_TARGETS,
      5,
    );
    expect(miss).toBeNull();

    // Near midpoint (50, 0) with both edge and midpoint enabled -> midpoint wins
    const hit = findBestSnapTarget(
      [51, 3],
      { x: 51, y: 3 },
      [square],
      project1to1,
      DEFAULT_SNAP_TARGETS,
      10,
    );
    expect(hit?.targetType).toBe("midpoint");
  });
});

describe("GeoEditor selectable snap targets & visual feedback (Issue #80)", () => {
  let mapContainer: HTMLDivElement;
  let listeners: Record<string, Array<(e: unknown) => void>>;
  let editor: GeoEditor;
  let snapHelper: { tolerance: number; getSnappedLngLat: (ll: [number, number], pt: [number, number]) => [number, number] };

  beforeEach(() => {
    mapContainer = document.createElement("div");
    listeners = {};
    const canvas = document.createElement("canvas");
    const mockMap = {
      getCanvas: vi.fn(() => canvas),
      getContainer: vi.fn(() => mapContainer),
      on: vi.fn((event: string, cb: (e: unknown) => void) => {
        (listeners[event] ??= []).push(cb);
      }),
      off: vi.fn(),
      getLayer: vi.fn(() => undefined),
      getSource: vi.fn(() => undefined),
      addSource: vi.fn(),
      addLayer: vi.fn(),
      removeLayer: vi.fn(),
      removeSource: vi.fn(),
      getStyle: vi.fn(() => ({ layers: [] })),
      project: vi.fn(([x, y]: [number, number]) => ({ x, y })),
      boxZoom: { isEnabled: vi.fn(() => true), disable: vi.fn(), enable: vi.fn() },
      dragPan: { isEnabled: vi.fn(() => true), disable: vi.fn(), enable: vi.fn() },
      doubleClickZoom: { isEnabled: vi.fn(() => true), disable: vi.fn(), enable: vi.fn() },
    };

    const poly: Feature = {
      type: "Feature",
      id: "p1",
      properties: {},
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [100, 0],
            [100, 100],
            [0, 100],
            [0, 0],
          ],
        ],
      },
    };

    snapHelper = {
      tolerance: 15,
      getSnappedLngLat: (ll) => ll,
    };

    const mockGeoman = {
      enableDraw: vi.fn(),
      disableDraw: vi.fn(),
      toggleDraw: vi.fn(),
      drawEnabled: vi.fn(() => false),
      enableMode: vi.fn(),
      disableMode: vi.fn(),
      disableAllModes: vi.fn(),
      getActiveDrawModes: vi.fn(() => []),
      getActiveEditModes: vi.fn(() => []),
      setGlobalEventsListener: vi.fn(),
      actionInstances: {
        helper__snapping: snapHelper,
      },
      features: {
        getAll: vi.fn(() => ({ type: "FeatureCollection" as const, features: [poly] })),
        forEach: vi.fn(),
        delete: vi.fn(),
        importGeoJsonFeature: vi.fn(),
        importGeoJson: vi.fn(),
        get: vi.fn(),
      },
    };

    editor = new GeoEditor({
      snapTolerance: 12,
      snappingEnabled: true,
    });
    editor.onAdd(mockMap as unknown as MapLibreMap);
    editor.setGeoman(mockGeoman as unknown as GeomanInstance);
  });

  it("allows toggling snap targets and tolerance live while drawing and renders visual feedback", () => {
    editor.enableDrawMode("line");
    expect(editor.getState().activeDrawMode).toBe("line");

    // Open snap-targets panel while drawing -> draw mode stays active
    const container = (editor as unknown as { container: HTMLElement }).container;
    const settingsBtn = container.querySelector(
      'button[data-helper="snap-targets"]',
    ) as HTMLButtonElement;
    settingsBtn.click();
    expect(editor.getState().activeDrawMode).toBe("line");

    const panel = container.querySelector(".geo-editor-snap-panel");
    expect(panel).not.toBeNull();

    // Disable vertex and edge via checkboxes while drawing, keeping only center
    for (const key of ["vertex", "edge", "midpoint", "intersection"]) {
      const box = panel!.querySelector(
        `input[data-snap-target="${key}"]`,
      ) as HTMLInputElement;
      box.checked = false;
      box.dispatchEvent(new Event("change"));
    }
    expect(editor.getSnapTargets()).toEqual({
      vertex: false,
      edge: false,
      midpoint: false,
      intersection: false,
      center: true,
    });
    expect(editor.getState().activeDrawMode).toBe("line");

    // Hover near polygon center (50, 50) -> visual feedback shows Center badge
    const moveHandlers = listeners["mousemove"] ?? [];
    for (const fn of moveHandlers) {
      fn({ lngLat: { lng: 52, lat: 49 }, point: { x: 52, y: 49 } });
    }
    const feedbackEl = mapContainer.querySelector(
      ".geo-editor-snap-feedback",
    ) as HTMLDivElement;
    expect(feedbackEl).not.toBeNull();
    expect(feedbackEl.classList.contains("geo-editor-snap-feedback--visible")).toBe(
      true,
    );
    expect(feedbackEl.dataset.snapTargetType).toBe("center");
    expect(feedbackEl.querySelector(".geo-editor-snap-badge")?.textContent).toBe(
      "Center",
    );
    expect(editor.getCurrentSnapMatch()?.targetType).toBe("center");

    // Tighten tolerance to 1px -> same hover no longer snaps
    editor.setSnapTolerance(1);
    expect(editor.getSnapTolerance()).toBe(1);
    for (const fn of moveHandlers) {
      fn({ lngLat: { lng: 52, lat: 49 }, point: { x: 52, y: 49 } });
    }
    expect(feedbackEl.classList.contains("geo-editor-snap-feedback--visible")).toBe(
      false,
    );
    expect(editor.getCurrentSnapMatch()).toBeNull();
  });

  it("preserves native Geoman snap observation when snapEventsEnabled is active without custom overrides", () => {
    const nativeSpy = vi.fn((ll: [number, number]) => [0, 0] as [number, number]);
    const helper = {
      tolerance: 15,
      getSnappedLngLat: nativeSpy,
    };
    const canvas = document.createElement("canvas");
    const containerEl = document.createElement("div");
    const mockMap = {
      getCanvas: vi.fn(() => canvas),
      getContainer: vi.fn(() => containerEl),
      on: vi.fn(),
      off: vi.fn(),
      getLayer: vi.fn(() => undefined),
      getSource: vi.fn(() => undefined),
      addSource: vi.fn(),
      addLayer: vi.fn(),
      removeLayer: vi.fn(),
      removeSource: vi.fn(),
      getStyle: vi.fn(() => ({ layers: [] })),
      project: vi.fn(([x, y]: [number, number]) => ({ x, y })),
      boxZoom: { isEnabled: vi.fn(() => true), disable: vi.fn(), enable: vi.fn() },
      dragPan: { isEnabled: vi.fn(() => true), disable: vi.fn(), enable: vi.fn() },
      doubleClickZoom: { isEnabled: vi.fn(() => true), disable: vi.fn(), enable: vi.fn() },
    };
    const poly: Feature = {
      type: "Feature",
      id: "p-native",
      properties: {},
      geometry: {
        type: "LineString",
        coordinates: [
          [0, 0],
          [100, 0],
        ],
      },
    };
    const gm = {
      enableDraw: vi.fn(),
      disableDraw: vi.fn(),
      toggleDraw: vi.fn(),
      drawEnabled: vi.fn(() => false),
      enableMode: vi.fn(),
      disableMode: vi.fn(),
      disableAllModes: vi.fn(),
      getActiveDrawModes: vi.fn(() => []),
      getActiveEditModes: vi.fn(() => []),
      setGlobalEventsListener: vi.fn(),
      actionInstances: { helper__snapping: helper },
      features: {
        getAll: vi.fn(() => ({ type: "FeatureCollection" as const, features: [poly] })),
        forEach: vi.fn(),
        delete: vi.fn(),
        importGeoJsonFeature: vi.fn(),
        importGeoJson: vi.fn(),
        get: vi.fn(),
      },
    };
    const ed = new GeoEditor({ snapEventsEnabled: true, snappingEnabled: true });
    ed.onAdd(mockMap as unknown as MapLibreMap);
    ed.setGeoman(gm as unknown as GeomanInstance);
    ed.enableDrawMode("line");
    (ed as unknown as { syncSelectableSnapPatch: () => void }).syncSelectableSnapPatch();

    const out = helper.getSnappedLngLat([50, 2], [50, 2]);
    expect(nativeSpy).toHaveBeenCalledOnce();
    expect(out).toEqual([0, 0]);
    expect(ed.getCurrentSnapMatch()?.targetType).toBe("midpoint");
  });
});
