import { describe, it, expect, vi } from "vitest";
import type { Position } from "geojson";
import { enhanceLineAndPolygonDrawing } from "../../src/lib/core/drawClosingAndSnapping";
import { GeoEditor } from "../../src/lib/core/GeoEditor";

function makeFakeLineGeoman(coords: Position[]) {
  let createdCoords: Position[] | null = null;
  const setSnapping = vi.fn();

  const lineDrawer = {
    drawOptions: { snappingMarkers: "first" as "none" | "first" | "last" | "all" },
    shapeLngLats: [...coords],
    drawerEventHandlers: {
      firstMarkerClick: null as ((e: unknown) => unknown) | null,
      lastMarkerClick: null as ((e: unknown) => unknown) | null,
      nMarkerClick: null as ((e: unknown) => unknown) | null,
    },
    setSnapping,
  };

  const drawLine = {
    lineDrawer,
    lineFinished(eventData: { markerIndex: number; shapeCoordinates: Position[] }) {
      let result = eventData.shapeCoordinates;
      if (eventData.markerIndex > 0) {
        result = result.slice(0, eventData.markerIndex + 1);
      }
      createdCoords = result;
      return createdCoords;
    },
  };

  // Mimic Geoman's default binding in draw__line.onStartAction().
  lineDrawer.drawerEventHandlers.nMarkerClick = drawLine.lineFinished.bind(drawLine);

  const polygonDrawer = {
    drawOptions: { snappingMarkers: "first" as "none" | "first" | "last" | "all" },
    shapeLngLats: [[0, 0], [1, 0]],
    setSnapping: vi.fn(),
  };

  return {
    geoman: {
      actionInstances: {
        draw__line: drawLine,
        draw__polygon: { lineDrawer: polygonDrawer },
      },
    },
    drawLine,
    lineDrawer,
    polygonDrawer,
    setSnapping,
    getCreatedCoords: () => createdCoords,
  };
}

describe("enhanceLineAndPolygonDrawing (#73)", () => {
  it("switches snappingMarkers from 'first' to 'all' and refreshes snapping on active line and polygon drawers", () => {
    const fake = makeFakeLineGeoman([
      [0, 0],
      [1, 0],
      [1, 1],
    ]);

    expect(enhanceLineAndPolygonDrawing(fake.geoman)).toBe(true);
    expect(fake.lineDrawer.drawOptions.snappingMarkers).toBe("all");
    expect(fake.polygonDrawer.drawOptions.snappingMarkers).toBe("all");
    expect(fake.setSnapping).toHaveBeenCalledTimes(1);
    expect(fake.polygonDrawer.setSnapping).toHaveBeenCalledTimes(1);
  });

  it("closes a line without losing the closing segment when clicking the starting vertex", () => {
    const coords: Position[] = [
      [0, 0],
      [2, 0],
      [2, 2],
      [0, 2],
    ];
    const fake = makeFakeLineGeoman(coords);
    enhanceLineAndPolygonDrawing(fake.geoman);

    // Click the starting vertex (markerIndex === 0) via firstMarkerClick.
    expect(fake.lineDrawer.drawerEventHandlers.firstMarkerClick).toBeTypeOf("function");
    expect(fake.lineDrawer.drawerEventHandlers.nMarkerClick).toBeNull();

    fake.lineDrawer.drawerEventHandlers.firstMarkerClick?.({
      markerIndex: 0,
      shapeCoordinates: coords,
    });

    expect(fake.getCreatedCoords()).toEqual([
      [0, 0],
      [2, 0],
      [2, 2],
      [0, 2],
      [0, 0],
    ]);
  });

  it("does not duplicate the closing vertex if the line is already closed", () => {
    const coords: Position[] = [
      [0, 0],
      [2, 0],
      [2, 2],
      [0, 0],
    ];
    const fake = makeFakeLineGeoman(coords);
    enhanceLineAndPolygonDrawing(fake.geoman);

    fake.lineDrawer.drawerEventHandlers.firstMarkerClick?.({
      markerIndex: 0,
      shapeCoordinates: coords,
    });

    expect(fake.getCreatedCoords()).toEqual(coords);
  });

  it("keeps open-line completion working when clicking the last vertex", () => {
    const coords: Position[] = [
      [0, 0],
      [2, 0],
      [2, 2],
    ];
    const fake = makeFakeLineGeoman(coords);
    enhanceLineAndPolygonDrawing(fake.geoman);

    fake.lineDrawer.drawerEventHandlers.lastMarkerClick?.({
      markerIndex: 2,
      shapeCoordinates: coords,
    });

    expect(fake.getCreatedCoords()).toEqual([
      [0, 0],
      [2, 0],
      [2, 2],
    ]);
  });

  it("does not wrap lineFinished twice when called on repeated draw updates", () => {
    const coords: Position[] = [
      [0, 0],
      [2, 0],
      [2, 2],
    ];
    const fake = makeFakeLineGeoman(coords);
    enhanceLineAndPolygonDrawing(fake.geoman);
    enhanceLineAndPolygonDrawing(fake.geoman);

    fake.lineDrawer.drawerEventHandlers.firstMarkerClick?.({
      markerIndex: 0,
      shapeCoordinates: coords,
    });

    expect(fake.getCreatedCoords()).toEqual([
      [0, 0],
      [2, 0],
      [2, 2],
      [0, 0],
    ]);
  });

  it("applies enhancement automatically on Geoman draw start/update events", () => {
    const editor = new GeoEditor({ hideGeomanControl: false });
    const fake = makeFakeLineGeoman([
      [0, 0],
      [1, 0],
    ]);
    let listener: ((event: Record<string, unknown>) => void) | undefined;
    const geoman = {
      ...fake.geoman,
      setGlobalEventsListener: (cb?: (event: Record<string, unknown>) => void) => {
        listener = cb;
      },
      features: { forEach: vi.fn(), getAll: () => ({ type: "FeatureCollection", features: [] }) },
    };

    editor.setGeoman(geoman);
    listener?.({ action: "start", mode: "line" });

    expect(fake.lineDrawer.drawOptions.snappingMarkers).toBe("all");
    expect(fake.lineDrawer.drawerEventHandlers.nMarkerClick).toBeNull();
  });

  it("degrades safely when Geoman actionInstances are absent", () => {
    expect(enhanceLineAndPolygonDrawing(null)).toBe(false);
    expect(enhanceLineAndPolygonDrawing({})).toBe(false);
  });
});
