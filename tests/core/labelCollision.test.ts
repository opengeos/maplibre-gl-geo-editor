import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Feature } from "geojson";
import type { Map as MapLibreMap } from "maplibre-gl";
import { GeoEditor } from "../../src/lib/core/GeoEditor";
import { computeLabelPlacements } from "../../src/lib/core/labelCollision";
import type { GeomanInstance } from "../../src/lib/core/types";

const project1to1 = ([x, y]: [number, number]) => ({ x, y });

function makeLabelFeature(
  id: string,
  coord: [number, number],
  text: string,
  priority?: number,
): Feature {
  return {
    type: "Feature",
    id,
    properties: {
      __gm_shape: "text_marker",
      text,
      ...(priority !== undefined ? { labelPriority: priority } : {}),
    },
    geometry: {
      type: "Point",
      coordinates: [...coord],
    },
  };
}

describe("computeLabelPlacements (Issue #81)", () => {
  it("uses deterministic placement priority, moves overlapping labels, preserves text, and never alters geometry", () => {
    const f1 = makeLabelFeature("b-low", [100, 100], "Secondary Site", 1);
    const f2 = makeLabelFeature("a-high", [102, 101], "Primary HQ", 10);
    const orig1 = structuredClone(f1.geometry);
    const orig2 = structuredClone(f2.geometry);

    const run1 = computeLabelPlacements([f1, f2], project1to1, { enabled: true });
    // Reverse input order -> deterministic priority produces identical placement order!
    const run2 = computeLabelPlacements([f2, f1], project1to1, { enabled: true });

    expect(run1.placements.map((p) => p.featureId)).toEqual(["a-high", "b-low"]);
    expect(run2.placements.map((p) => p.featureId)).toEqual(["a-high", "b-low"]);

    const primary = run1.placements.find((p) => p.featureId === "a-high")!;
    const secondary = run1.placements.find((p) => p.featureId === "b-low")!;
    expect(primary.status).toBe("placed");
    expect(primary.offset).toEqual([0, 0]);
    expect(secondary.status).toBe("moved");
    expect(secondary.offset).not.toEqual([0, 0]);
    expect(secondary.text).toBe("Secondary Site");
    expect(run1.movedCount).toBe(1);

    // Source geometry must never be mutated
    expect(f1.geometry).toEqual(orig1);
    expect(f2.geometry).toEqual(orig2);
  });

  it("hides labels when no non-overlapping slot is available while preserving original label text", () => {
    // 25 labels stacked on the exact same pixel with maxOffsetRings: 1 (9 slots)
    const stacked: Feature[] = [];
    for (let i = 0; i < 15; i++) {
      stacked.push(
        makeLabelFeature(`lbl-${String(i).padStart(2, "0")}`, [200, 200], `Point Label ${i}`),
      );
    }

    const result = computeLabelPlacements(stacked, project1to1, {
      enabled: true,
      maxOffsetRings: 1,
    });
    expect(result.placedCount).toBe(1);
    expect(result.movedCount).toBeGreaterThan(0);
    expect(result.hiddenCount).toBeGreaterThan(0);

    const hidden = result.placements.filter((p) => p.status === "hidden");
    expect(hidden.every((p) => !p.visible)).toBe(true);
    expect(hidden.every((p) => p.text.startsWith("Point Label "))).toBe(true);
  });

  it("honors manual placement offsets over automatic collision avoidance", () => {
    const f1 = makeLabelFeature("l1", [100, 100], "Station A", 10);
    const f2 = makeLabelFeature("l2", [100, 100], "Station B", 1);
    const manual = new Map<string, [number, number]>([["l2", [60, -40]]]);

    const result = computeLabelPlacements(
      [f1, f2],
      project1to1,
      { enabled: true },
      manual,
    );
    const p2 = result.placements.find((p) => p.featureId === "l2")!;
    expect(p2.status).toBe("manual");
    expect(p2.manual).toBe(true);
    expect(p2.offset).toEqual([60, -40]);
    expect(p2.placedPoint).toEqual({ x: 160, y: 60 });
    expect(result.manualCount).toBe(1);
  });
});

describe("GeoEditor optional label collision handling (Issue #81)", () => {
  let mapContainer: HTMLDivElement;
  let editor: GeoEditor;
  let features: Feature[];

  beforeEach(() => {
    mapContainer = document.createElement("div");
    const canvas = document.createElement("canvas");
    features = [
      makeLabelFeature("a", [300, 300], "North Gate", 5),
      makeLabelFeature("b", [304, 302], "South Gate", 1),
      makeLabelFeature("c", [302, 301], "East Gate", 1),
      makeLabelFeature("d", [301, 300], "West Gate", 1),
      makeLabelFeature("e", [300, 300], "Overflow Label", 0),
    ];

    const mockMap = {
      getCanvas: vi.fn(() => canvas),
      getContainer: vi.fn(() => mapContainer),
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
          features,
        })),
        forEach: vi.fn(),
        delete: vi.fn(),
        importGeoJsonFeature: vi.fn(),
        importGeoJson: vi.fn(),
        get: vi.fn(),
      },
    };

    editor = new GeoEditor({
      labelCollisionAvoidance: false,
      labelCollisionOptions: { maxOffsetRings: 1 },
    });
    editor.onAdd(mockMap as unknown as MapLibreMap);
    editor.setGeoman(mockGeoman as unknown as GeomanInstance);
  });

  it("toggles collision avoidance from toolbar, renders moved/hidden indicators, and supports manual placement", () => {
    expect(editor.isLabelCollisionAvoidanceEnabled()).toBe(false);

    const container = (editor as unknown as { container: HTMLElement }).container;
    const toggleBtn = container.querySelector(
      'button[data-helper="label-collision"]',
    ) as HTMLButtonElement;
    expect(toggleBtn).not.toBeNull();

    // Enable collision avoidance via toolbar button
    toggleBtn.click();
    expect(editor.isLabelCollisionAvoidanceEnabled()).toBe(true);
    expect(toggleBtn.getAttribute("aria-pressed")).toBe("true");

    const layout = editor.getLabelPlacements();
    expect(layout.enabled).toBe(true);
    expect(layout.placedCount).toBe(1);
    expect(layout.movedCount).toBeGreaterThan(0);

    // Overlay renders moved items with data-label-status="moved"
    const movedEls = mapContainer.querySelectorAll('[data-label-status="moved"]');
    expect(movedEls.length).toBe(layout.movedCount);

    // Manual placement works without changing source geometry
    const origGeom = structuredClone(features[1].geometry);
    const updated = editor.setLabelManualOffset("b", [120, -50]);
    const manualPlacement = updated.placements.find((p) => p.featureId === "b")!;
    expect(manualPlacement.status).toBe("manual");
    expect(manualPlacement.offset).toEqual([120, -50]);
    expect(features[1].geometry).toEqual(origGeom);

    // Clear manual placement returns it to automatic handling
    const cleared = editor.clearLabelManualOffset("b");
    expect(cleared.placements.find((p) => p.featureId === "b")!.manual).toBe(
      false,
    );
  });
});
