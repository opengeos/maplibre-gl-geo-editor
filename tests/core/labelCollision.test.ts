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

  it("handles property-based offsets, Geoman attachment, layer visibility, native label suppression, and drag teardown", () => {
    const paintCalls: Array<{ id: string; prop: string; val: unknown }> = [];
    const customContainer = document.createElement("div");
    const canvas = document.createElement("canvas");
    const featureWithPropOffset: Feature = {
      type: "Feature",
      id: "prop-lbl",
      properties: {
        text: "Anchored",
        __label_manual_offset: [50, -30],
      },
      geometry: { type: "Point", coordinates: [100, 100] },
    };

    const mockMap = {
      getCanvas: vi.fn(() => canvas),
      getContainer: vi.fn(() => customContainer),
      on: vi.fn(),
      off: vi.fn(),
      getLayer: vi.fn((id: string) => ({ id })),
      getSource: vi.fn(() => undefined),
      addSource: vi.fn(),
      addLayer: vi.fn(),
      removeLayer: vi.fn(),
      removeSource: vi.fn(),
      getStyle: vi.fn(() => ({
        layers: [{ id: "gm_main-text", type: "symbol", source: "gm_main" }],
      })),
      getPaintProperty: vi.fn(() => 1),
      setPaintProperty: vi.fn((id: string, prop: string, val: unknown) => {
        paintCalls.push({ id, prop, val });
      }),
      getLayoutProperty: vi.fn(() => "visible"),
      project: vi.fn(([x, y]: [number, number]) => ({ x, y })),
      boxZoom: { isEnabled: vi.fn(() => true), disable: vi.fn(), enable: vi.fn() },
      dragPan: { isEnabled: vi.fn(() => true), disable: vi.fn(), enable: vi.fn() },
      doubleClickZoom: { isEnabled: vi.fn(() => true), disable: vi.fn(), enable: vi.fn() },
    };

    const onLayout = vi.fn();
    const standalone = new GeoEditor({
      helperModes: [],
      showLockButton: false,
      showSnapSettings: false,
      showDimensionsButton: false,
      showLabelCollisionButton: true,
      labelCollisionAvoidance: true,
      onLabelLayoutChange: onLayout,
    });
    standalone.onAdd(mockMap as unknown as MapLibreMap);

    // Button is created even when all other helper gates are disabled
    const ctrlEl = (standalone as unknown as { container: HTMLElement }).container;
    expect(
      ctrlEl.querySelector('button[data-helper="label-collision"]'),
    ).not.toBeNull();

    // Attaching Geoman refreshes initial layout immediately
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
      features: {
        getAll: vi.fn(() => ({
          type: "FeatureCollection" as const,
          features: [featureWithPropOffset],
        })),
        forEach: vi.fn(),
        delete: vi.fn(),
        importGeoJsonFeature: vi.fn(),
        importGeoJson: vi.fn(),
        get: vi.fn(),
      },
    };
    standalone.setGeoman(gm as unknown as GeomanInstance);
    expect(standalone.getLabelPlacements().placements).toHaveLength(1);
    expect(standalone.getLabelPlacements().placements[0].manual).toBe(true);
    // Native symbol layer text-opacity suppressed while overlay owns placement
    expect(
      paintCalls.some(
        (c) => c.id === "gm_main-text" && c.prop === "text-opacity" && c.val === 0,
      ),
    ).toBe(true);

    // Clearing manual offset overrides property-based offset without mutating feature properties
    const reset = standalone.clearLabelManualOffset("prop-lbl");
    expect(reset.placements[0].manual).toBe(false);
    expect(featureWithPropOffset.properties?.__label_manual_offset).toEqual([
      50, -30,
    ]);

    // Hiding backing layer hides overlay and restores native text-opacity
    paintCalls.length = 0;
    standalone.setLayerVisibility(false);
    const overlayEl = customContainer.querySelector(
      ".geo-editor-label-layer",
    ) as HTMLDivElement;
    expect(overlayEl.style.display).toBe("none");
    expect(
      paintCalls.some(
        (c) => c.id === "gm_main-text" && c.prop === "text-opacity" && c.val === 1,
      ),
    ).toBe(true);

    // Re-showing restores overlay, then start drag and teardown before mouseup
    standalone.setLayerVisibility(true);
    const pill = customContainer.querySelector(
      ".geo-editor-label-item",
    ) as HTMLElement;
    expect(pill).not.toBeNull();
    pill.dispatchEvent(
      new MouseEvent("mousedown", { clientX: 10, clientY: 10, bubbles: true }),
    );
    const callsBeforeRemove = onLayout.mock.calls.length;
    standalone.onRemove();
    window.dispatchEvent(
      new MouseEvent("mouseup", { clientX: 80, clientY: 80, bubbles: true }),
    );
    expect(onLayout.mock.calls.length).toBe(callsBeforeRemove);
  });

  it("supports custom label width measurement and locale-independent code-unit ordering", () => {
    const wideA = makeLabelFeature("B", [100, 100], "MMM");
    const wideB = makeLabelFeature("a", [150, 100], "MMM");
    const res = computeLabelPlacements(
      [wideB, wideA],
      project1to1,
      { enabled: true },
      new Map(),
      () => ({ width: 120, height: 24 }),
    );
    // In UTF-16 code units, 'B' (66) < 'a' (97) regardless of host locale
    expect(res.placements.map((p) => p.featureId)).toEqual(["B", "a"]);
    // With measured width 120, centers 50px apart overlap so 'a' must move
    expect(res.placements[1].status).toBe("moved");
  });
});
