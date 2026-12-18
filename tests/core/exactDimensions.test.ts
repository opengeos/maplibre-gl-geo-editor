import { describe, it, expect, vi, beforeEach } from "vitest";
import * as turf from "@turf/turf";
import type { Feature, LineString, Polygon } from "geojson";
import type { Map as MapLibreMap } from "maplibre-gl";
import { GeoEditor } from "../../src/lib/core/GeoEditor";
import {
  buildExactDimensionFeature,
  deriveDimensionsFromPointer,
  validateExactDimensions,
} from "../../src/lib/core/exactDimensions";
import type { GeomanInstance } from "../../src/lib/core/types";

describe("exactDimensions core geometry and validation (Issue #79)", () => {
  it("validates numeric inputs and rejects non-positive, NaN, or non-integer sides", () => {
    expect(
      validateExactDimensions("circle", { radius: 0, unit: "m" }).valid,
    ).toBe(false);
    expect(
      validateExactDimensions("rectangle", {
        width: -10,
        height: 50,
        unit: "m",
      }).errors.width,
    ).toBeDefined();
    expect(
      validateExactDimensions("polygon", {
        sideLength: 50,
        sides: 2.5,
        unit: "m",
      }).errors.sides,
    ).toBeDefined();
    expect(
      validateExactDimensions("line", {
        length: 250,
        bearing: 45,
        unit: "m",
      }).valid,
    ).toBe(true);
  });

  it("constructs accurate geometries for circle, rectangle, ellipse, line, polygon, and massing", () => {
    const anchor: [number, number] = [0, 0];

    // Line: 500m at bearing 90 deg (due east)
    const line = buildExactDimensionFeature("line", anchor, {
      length: 500,
      bearing: 90,
      unit: "m",
    }) as Feature<LineString>;
    expect(line).not.toBeNull();
    expect(turf.length(line, { units: "meters" })).toBeCloseTo(500, 0);
    expect(
      turf.bearing(
        line.geometry.coordinates[0],
        line.geometry.coordinates[1],
      ),
    ).toBeCloseTo(90, 0);

    // Circle: 0.25 km radius
    const circle = buildExactDimensionFeature("circle", anchor, {
      radius: 0.25,
      unit: "km",
    }) as Feature<Polygon>;
    expect(circle).not.toBeNull();
    const firstVertex = circle.geometry.coordinates[0][0];
    expect(
      turf.distance(anchor, firstVertex, { units: "meters" }),
    ).toBeCloseTo(250, 0);

    // Rectangle: 200m x 100m
    const rect = buildExactDimensionFeature("rectangle", anchor, {
      width: 200,
      height: 100,
      bearing: 0,
      unit: "m",
    }) as Feature<Polygon>;
    const ring = rect.geometry.coordinates[0];
    expect(ring).toHaveLength(5);
    expect(turf.distance(ring[0], ring[1], { units: "meters" })).toBeCloseTo(
      200,
      0,
    );
    expect(turf.distance(ring[1], ring[2], { units: "meters" })).toBeCloseTo(
      100,
      0,
    );

    // Regular hexagon with 100m sides
    const hex = buildExactDimensionFeature("polygon", anchor, {
      sideLength: 100,
      sides: 6,
      bearing: 0,
      unit: "m",
    }) as Feature<Polygon>;
    expect(hex.geometry.coordinates[0]).toHaveLength(7);
    expect(
      turf.distance(
        hex.geometry.coordinates[0][0],
        hex.geometry.coordinates[0][1],
        { units: "meters" },
      ),
    ).toBeCloseTo(100, 0);

    // Ellipse
    const ellipse = buildExactDimensionFeature("ellipse", anchor, {
      semiMajor: 120,
      semiMinor: 60,
      bearing: 30,
      unit: "m",
    }) as Feature<Polygon>;
    expect(ellipse.geometry.type).toBe("Polygon");

    // Massing with custom height property
    const massing = buildExactDimensionFeature(
      "massing",
      anchor,
      { width: 40, depth: 30, elevation: 24, bearing: 0, unit: "m" },
      { massingHeightProperty: "building_height" },
    );
    expect(massing?.properties?.building_height).toBe(24);
  });

  it("derives synchronized dimensions from pointer positions", () => {
    const anchor: [number, number] = [0, 0];
    const eastPoint = turf.destination(anchor, 0.3, 90, { units: "kilometers" })
      .geometry.coordinates as [number, number];
    const synced = deriveDimensionsFromPointer("line", anchor, eastPoint, "m");
    expect(synced.length).toBeCloseTo(300, 0);
    expect(synced.bearing).toBeCloseTo(90, 0);
  });
});

describe("GeoEditor exact dimensions panel & undo/redo integration (Issue #79)", () => {
  let store: Map<string, Feature>;
  let editor: GeoEditor;
  let previewData: unknown;

  beforeEach(() => {
    store = new Map();
    previewData = null;
    const containerEl = document.createElement("div");
    const canvas = document.createElement("canvas");
    const sources = new Map<string, { setData: (d: unknown) => void }>();

    const mockMap = {
      getCanvas: vi.fn(() => canvas),
      getContainer: vi.fn(() => containerEl),
      getCenter: vi.fn(() => ({ lng: 0, lat: 0 })),
      on: vi.fn(),
      off: vi.fn(),
      getLayer: vi.fn(() => undefined),
      getSource: vi.fn((id: string) => sources.get(id)),
      addSource: vi.fn((id: string, spec: { data?: unknown }) => {
        previewData = spec.data;
        sources.set(id, {
          setData: (d: unknown) => {
            previewData = d;
          },
        });
      }),
      addLayer: vi.fn(),
      removeLayer: vi.fn(),
      removeSource: vi.fn(),
      getStyle: vi.fn(() => ({ layers: [] })),
      project: vi.fn(([x, y]: [number, number]) => ({ x, y })),
      boxZoom: { isEnabled: vi.fn(() => true), disable: vi.fn(), enable: vi.fn() },
      dragPan: { isEnabled: vi.fn(() => true), disable: vi.fn(), enable: vi.fn() },
      doubleClickZoom: { isEnabled: vi.fn(() => true), disable: vi.fn(), enable: vi.fn() },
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
      features: {
        getAll: vi.fn(() => ({
          type: "FeatureCollection" as const,
          features: [...store.values()],
        })),
        forEach: vi.fn((cb: (fd: unknown) => void) => {
          for (const [id, f] of store.entries()) {
            cb({
              id,
              getGeoJson: () => f,
              delete: () => store.delete(id),
            });
          }
        }),
        delete: vi.fn((target: string | { id: string }) => {
          const id = typeof target === "string" ? target : target?.id;
          if (id) store.delete(id);
        }),
        importGeoJsonFeature: vi.fn((f: Feature) => {
          const id = String(f.id ?? `f-${store.size + 1}`);
          const saved = { ...f, id };
          store.set(id, saved);
          return {
            id,
            getGeoJson: () => saved,
            delete: () => store.delete(id),
          };
        }),
        importGeoJson: vi.fn(),
        get: vi.fn(),
      },
    };

    editor = new GeoEditor({ enableHistory: true });
    editor.onAdd(mockMap as unknown as MapLibreMap);
    editor.setGeoman(mockGeoman as unknown as GeomanInstance);
  });

  it("validates panel inputs, previews live, applies exact geometry, and supports undo/redo", () => {
    editor.enableDrawMode("rectangle");
    editor.toggleDimensionsPanel(true);

    const container = (editor as unknown as { container: HTMLElement }).container;
    const panel = container.querySelector(
      ".geo-editor-dimensions-panel",
    ) as HTMLDivElement;
    expect(panel).not.toBeNull();

    const widthInput = panel.querySelector(
      'input[data-dimension-field="width"]',
    ) as HTMLInputElement;
    const applyBtn = panel.querySelector(
      'button[data-dimension-apply="true"]',
    ) as HTMLButtonElement;

    // Invalid width disables Apply and clears preview
    widthInput.value = "-5";
    widthInput.dispatchEvent(new Event("input"));
    expect(applyBtn.disabled).toBe(true);
    expect(editor.getExactDimensionPreview()).toBeNull();

    // Valid width re-enables Apply and updates live preview
    widthInput.value = "200";
    widthInput.dispatchEvent(new Event("input"));
    expect(applyBtn.disabled).toBe(false);
    expect(editor.getExactDimensionPreview()?.geometry.type).toBe("Polygon");
    expect(previewData).not.toBeNull();

    // Apply commits feature and records undoable CreateFeatureCommand
    applyBtn.click();
    expect(store.size).toBe(1);
    expect(editor.canUndo()).toBe(true);

    // Undo removes the exact-dimension feature
    expect(editor.undo()).toBe(true);
    expect(store.size).toBe(0);

    // Redo restores it
    expect(editor.redo()).toBe(true);
    expect(store.size).toBe(1);
  });

  it("converts entered dimension values when switching distance units", () => {
    editor.enableDrawMode("circle");
    editor.toggleDimensionsPanel(true);

    const container = (editor as unknown as { container: HTMLElement }).container;
    const panel = container.querySelector(
      ".geo-editor-dimensions-panel",
    ) as HTMLDivElement;
    const radiusInput = panel.querySelector(
      'input[data-dimension-field="radius"]',
    ) as HTMLInputElement;
    radiusInput.value = "1000";
    radiusInput.dispatchEvent(new Event("input"));

    editor.setExactDimensionUnit("km");
    const updatedRadius = panel.querySelector(
      'input[data-dimension-field="radius"]',
    ) as HTMLInputElement;
    expect(Number(updatedRadius.value)).toBeCloseTo(1, 3);
  });
});
