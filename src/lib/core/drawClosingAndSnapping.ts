import type { Position } from "geojson";

interface GeomanMarkerClickEvent {
  markerIndex: number;
  shapeCoordinates: Position[];
  geoJson?: unknown;
  bounds?: unknown;
}

interface GeomanLineDrawer {
  drawOptions?: {
    snappingMarkers?: "none" | "first" | "last" | "all";
  };
  shapeLngLats?: unknown[];
  drawerEventHandlers?: {
    firstMarkerClick?: ((event: GeomanMarkerClickEvent) => unknown) | null;
    lastMarkerClick?: ((event: GeomanMarkerClickEvent) => unknown) | null;
    nMarkerClick?: ((event: GeomanMarkerClickEvent) => unknown) | null;
  };
  setSnapping?: () => void;
}

interface GeomanLineDrawInstance {
  lineDrawer?: GeomanLineDrawer;
  lineFinished?: (event: GeomanMarkerClickEvent) => unknown;
}

interface GeomanWithActionInstances {
  actionInstances?: {
    draw__line?: GeomanLineDrawInstance;
    draw__polygon?: GeomanLineDrawInstance;
  };
}

const wrappedLineInstances = new WeakSet<object>();

function positionsEqual(a: unknown, b: unknown, epsilon = 1e-9): boolean {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  if (typeof a[0] !== "number" || typeof a[1] !== "number") return false;
  if (typeof b[0] !== "number" || typeof b[1] !== "number") return false;
  return (
    Math.abs(a[0] - b[0]) < epsilon && Math.abs(a[1] - b[1]) < epsilon
  );
}

/**
 * Enable snapping to every already-created vertex in the active line or polygon
 * draw session, and ensure clicking the starting vertex while drawing a line
 * closes the geometry without losing the closing segment.
 *
 * All Geoman internal properties are feature-detected so incompatible builds
 * degrade cleanly without throwing.
 */
export function enhanceLineAndPolygonDrawing(geoman: unknown): boolean {
  const gm = geoman as GeomanWithActionInstances | null | undefined;
  const instances = gm?.actionInstances;
  if (!instances) return false;

  let enhanced = false;

  for (const mode of ["draw__line", "draw__polygon"] as const) {
    const instance = instances[mode];
    const drawer = instance?.lineDrawer;
    if (!instance || !drawer) continue;

    // Expose every placed vertex of the active geometry to Geoman's snapping
    // helper instead of only the starting vertex ("first").
    if (drawer.drawOptions && drawer.drawOptions.snappingMarkers !== "all") {
      drawer.drawOptions.snappingMarkers = "all";
      enhanced = true;
    }

    if (
      Array.isArray(drawer.shapeLngLats) &&
      drawer.shapeLngLats.length > 0 &&
      typeof drawer.setSnapping === "function"
    ) {
      try {
        drawer.setSnapping();
        enhanced = true;
      } catch {
        // Ignore if snapping helper is not currently attached.
      }
    }

    if (mode === "draw__line") {
      enhanced = enhanceLineClosing(instance, drawer) || enhanced;
    }
  }

  return enhanced;
}

function enhanceLineClosing(
  instance: GeomanLineDrawInstance,
  drawer: GeomanLineDrawer,
): boolean {
  let changed = false;

  if (
    typeof instance.lineFinished === "function" &&
    !wrappedLineInstances.has(instance)
  ) {
    const originalLineFinished = instance.lineFinished.bind(instance);
    instance.lineFinished = (eventData: GeomanMarkerClickEvent) => {
      if (
        eventData &&
        eventData.markerIndex === 0 &&
        Array.isArray(eventData.shapeCoordinates) &&
        eventData.shapeCoordinates.length >= 2
      ) {
        const coords = eventData.shapeCoordinates;
        const first = coords[0];
        const last = coords[coords.length - 1];
        const closedCoordinates = positionsEqual(first, last)
          ? coords
          : [...coords, [first[0], first[1]]];
        return originalLineFinished({
          ...eventData,
          shapeCoordinates: closedCoordinates,
        });
      }
      return originalLineFinished(eventData);
    };
    wrappedLineInstances.add(instance);
    changed = true;
  }

  // Geoman binds `draw__line` to `nMarkerClick`, which terminates and slices
  // the line whenever *any* intermediate vertex is clicked or snapped to.
  // Route closing to `firstMarkerClick` and open-line completion to
  // `lastMarkerClick` so snapping to intermediate vertices continues drawing.
  const handlers = drawer.drawerEventHandlers;
  if (handlers && handlers.nMarkerClick) {
    const lineHandler = (eventData: GeomanMarkerClickEvent) =>
      instance.lineFinished?.(eventData);
    handlers.firstMarkerClick = lineHandler;
    handlers.lastMarkerClick = lineHandler;
    handlers.nMarkerClick = null;
    changed = true;
  }

  return changed;
}
