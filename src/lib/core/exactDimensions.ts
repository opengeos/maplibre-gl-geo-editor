import type { Feature, Polygon, LineString } from "geojson";
import * as turf from "@turf/turf";
import type {
  DistanceUnit,
  ExactDimensionTool,
  ExactDimensionValues,
  ExactDimensionValidationResult,
  DrawMode,
} from "./types";

export const EXACT_DIMENSION_TOOLS: ReadonlySet<ExactDimensionTool> = new Set([
  "circle",
  "rectangle",
  "ellipse",
  "line",
  "polygon",
  "massing",
]);

export function isExactDimensionTool(
  mode: DrawMode | string | null | undefined,
): mode is ExactDimensionTool {
  return (
    typeof mode === "string" &&
    EXACT_DIMENSION_TOOLS.has(mode as ExactDimensionTool)
  );
}

const METERS_PER_UNIT: Record<DistanceUnit, number> = {
  m: 1,
  km: 1000,
  ft: 0.3048,
  mi: 1609.344,
};

export function toMeters(value: number, unit: DistanceUnit): number {
  return value * METERS_PER_UNIT[unit];
}

export function fromMeters(meters: number, unit: DistanceUnit): number {
  return meters / METERS_PER_UNIT[unit];
}

export function toKilometers(value: number, unit: DistanceUnit): number {
  return toMeters(value, unit) / 1000;
}

export interface DimensionFieldSpec {
  key: keyof Omit<ExactDimensionValues, "unit">;
  label: string;
  isDistance?: boolean;
  isAngle?: boolean;
  isInteger?: boolean;
  min?: number;
  max?: number;
  step?: number;
  defaultValue: number;
}

export const DIMENSION_TOOL_FIELDS: Record<
  ExactDimensionTool,
  DimensionFieldSpec[]
> = {
  circle: [
    { key: "radius", label: "Radius", isDistance: true, min: 0.01, step: 1, defaultValue: 100 },
  ],
  rectangle: [
    { key: "width", label: "Width", isDistance: true, min: 0.01, step: 1, defaultValue: 150 },
    { key: "height", label: "Height", isDistance: true, min: 0.01, step: 1, defaultValue: 100 },
    { key: "bearing", label: "Rotation (deg)", isAngle: true, min: -360, max: 360, step: 1, defaultValue: 0 },
  ],
  ellipse: [
    { key: "semiMajor", label: "Semi-major axis", isDistance: true, min: 0.01, step: 1, defaultValue: 150 },
    { key: "semiMinor", label: "Semi-minor axis", isDistance: true, min: 0.01, step: 1, defaultValue: 80 },
    { key: "bearing", label: "Rotation (deg)", isAngle: true, min: -360, max: 360, step: 1, defaultValue: 0 },
  ],
  line: [
    { key: "length", label: "Length", isDistance: true, min: 0.01, step: 1, defaultValue: 200 },
    { key: "bearing", label: "Bearing (deg)", isAngle: true, min: -360, max: 360, step: 1, defaultValue: 90 },
  ],
  polygon: [
    { key: "sideLength", label: "Side length", isDistance: true, min: 0.01, step: 1, defaultValue: 100 },
    { key: "sides", label: "Sides", isInteger: true, min: 3, max: 64, step: 1, defaultValue: 6 },
    { key: "bearing", label: "Rotation (deg)", isAngle: true, min: -360, max: 360, step: 1, defaultValue: 0 },
  ],
  massing: [
    { key: "width", label: "Width", isDistance: true, min: 0.01, step: 1, defaultValue: 80 },
    { key: "depth", label: "Depth", isDistance: true, min: 0.01, step: 1, defaultValue: 50 },
    { key: "elevation", label: "Height (m)", min: 0.1, step: 1, defaultValue: 15 },
    { key: "bearing", label: "Rotation (deg)", isAngle: true, min: -360, max: 360, step: 1, defaultValue: 0 },
  ],
};

export function getDefaultDimensionValues(
  tool: ExactDimensionTool,
  unit: DistanceUnit = "m",
): ExactDimensionValues {
  const values: ExactDimensionValues = { unit };
  for (const field of DIMENSION_TOOL_FIELDS[tool]) {
    if (field.isDistance && unit !== "m") {
      values[field.key] = Number(fromMeters(field.defaultValue, unit).toFixed(3));
    } else {
      values[field.key] = field.defaultValue;
    }
  }
  return values;
}

/**
 * Validate numeric dimension inputs for a supported drawing tool.
 */
export function validateExactDimensions(
  tool: ExactDimensionTool,
  values: ExactDimensionValues,
): ExactDimensionValidationResult {
  const errors: Record<string, string> = {};
  const unit: DistanceUnit = values.unit ?? "m";
  if (!(unit in METERS_PER_UNIT)) {
    errors.unit = `Unsupported unit "${String(unit)}"`;
  }

  for (const field of DIMENSION_TOOL_FIELDS[tool]) {
    const raw = values[field.key];
    if (field.isAngle && raw === undefined) {
      continue;
    }
    if (typeof raw !== "number" || !Number.isFinite(raw)) {
      errors[field.key] = `${field.label} must be a valid number`;
      continue;
    }
    if (field.isDistance && raw <= 0) {
      errors[field.key] = `${field.label} must be greater than 0`;
      continue;
    }
    if (field.min !== undefined && raw < field.min) {
      errors[field.key] = `${field.label} must be at least ${field.min}`;
      continue;
    }
    if (field.max !== undefined && raw > field.max) {
      errors[field.key] = `${field.label} must be at most ${field.max}`;
      continue;
    }
    if (field.isInteger && !Number.isInteger(raw)) {
      errors[field.key] = `${field.label} must be a whole number`;
    }
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  };
}

function buildCenteredRectangle(
  center: [number, number],
  widthKm: number,
  heightKm: number,
  bearingDeg: number,
): Feature<Polygon> {
  const halfW = widthKm / 2;
  const halfH = heightKm / 2;
  const north = turf.destination(center, halfH, 0, { units: "kilometers" });
  const south = turf.destination(center, halfH, 180, { units: "kilometers" });
  const ne = turf.destination(north, halfW, 90, { units: "kilometers" })
    .geometry.coordinates;
  const nw = turf.destination(north, halfW, -90, { units: "kilometers" })
    .geometry.coordinates;
  const se = turf.destination(south, halfW, 90, { units: "kilometers" })
    .geometry.coordinates;
  const sw = turf.destination(south, halfW, -90, { units: "kilometers" })
    .geometry.coordinates;

  const rect: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [[nw, ne, se, sw, nw]],
    },
  };

  if (bearingDeg !== 0) {
    return turf.transformRotate(rect, bearingDeg, { pivot: center });
  }
  return rect;
}

/**
 * Construct an exact GeoJSON Feature from validated dimension inputs and an anchor coordinate.
 */
export function buildExactDimensionFeature(
  tool: ExactDimensionTool,
  anchor: [number, number],
  values: ExactDimensionValues,
  options: { massingHeightProperty?: string; featureId?: string } = {},
): Feature | null {
  const validation = validateExactDimensions(tool, values);
  if (!validation.valid) return null;

  const unit: DistanceUnit = values.unit ?? "m";
  const bearing = values.bearing ?? 0;
  const id = options.featureId ?? `exact-${tool}-${Date.now()}`;

  switch (tool) {
    case "circle": {
      const radiusKm = toKilometers(values.radius!, unit);
      const circle = turf.circle(anchor, radiusKm, {
        steps: 64,
        units: "kilometers",
      });
      circle.id = id;
      circle.properties = {
        __exact_tool: "circle",
        radius: values.radius,
        unit,
      };
      return circle;
    }

    case "rectangle": {
      const widthKm = toKilometers(values.width!, unit);
      const heightKm = toKilometers(values.height!, unit);
      const rect = buildCenteredRectangle(anchor, widthKm, heightKm, bearing);
      rect.id = id;
      rect.properties = {
        __exact_tool: "rectangle",
        width: values.width,
        height: values.height,
        bearing,
        unit,
      };
      return rect;
    }

    case "ellipse": {
      const semiMajorKm = toKilometers(values.semiMajor!, unit);
      const semiMinorKm = toKilometers(values.semiMinor!, unit);
      const steps = 64;
      const ring: [number, number][] = [];
      for (let i = 0; i <= steps; i++) {
        const theta = (2 * Math.PI * i) / steps;
        const dx = semiMajorKm * Math.cos(theta);
        const dy = semiMinorKm * Math.sin(theta);
        const eastPt =
          dx === 0
            ? anchor
            : (turf.destination(anchor, Math.abs(dx), dx >= 0 ? 90 : -90, {
                units: "kilometers",
              }).geometry.coordinates as [number, number]);
        const finalPt =
          dy === 0
            ? eastPt
            : (turf.destination(eastPt, Math.abs(dy), dy >= 0 ? 0 : 180, {
                units: "kilometers",
              }).geometry.coordinates as [number, number]);
        ring.push(finalPt);
      }
      let ellipse: Feature<Polygon> = {
        type: "Feature",
        id,
        properties: {
          __exact_tool: "ellipse",
          semiMajor: values.semiMajor,
          semiMinor: values.semiMinor,
          bearing,
          unit,
        },
        geometry: {
          type: "Polygon",
          coordinates: [ring],
        },
      };
      if (bearing !== 0) {
        ellipse = turf.transformRotate(ellipse, bearing, { pivot: anchor });
        ellipse.id = id;
      }
      return ellipse;
    }

    case "line": {
      const lengthKm = toKilometers(values.length!, unit);
      const end = turf.destination(anchor, lengthKm, bearing, {
        units: "kilometers",
      }).geometry.coordinates;
      const line: Feature<LineString> = {
        type: "Feature",
        id,
        properties: {
          __exact_tool: "line",
          length: values.length,
          bearing,
          unit,
        },
        geometry: {
          type: "LineString",
          coordinates: [anchor, end],
        },
      };
      return line;
    }

    case "polygon": {
      const sides = Math.round(values.sides!);
      const sideKm = toKilometers(values.sideLength!, unit);
      // Circumradius of a regular N-gon with edge length s: R = s / (2 * sin(pi / N))
      const circumRadiusKm = sideKm / (2 * Math.sin(Math.PI / sides));
      const ring: [number, number][] = [];
      for (let i = 0; i < sides; i++) {
        const angle = bearing + (360 * i) / sides;
        const pt = turf.destination(anchor, circumRadiusKm, angle, {
          units: "kilometers",
        }).geometry.coordinates as [number, number];
        ring.push(pt);
      }
      ring.push(ring[0]);
      return {
        type: "Feature",
        id,
        properties: {
          __exact_tool: "polygon",
          sideLength: values.sideLength,
          sides,
          bearing,
          unit,
        },
        geometry: {
          type: "Polygon",
          coordinates: [ring],
        },
      };
    }

    case "massing": {
      const widthKm = toKilometers(values.width!, unit);
      const depthKm = toKilometers(values.depth!, unit);
      const rect = buildCenteredRectangle(anchor, widthKm, depthKm, bearing);
      const heightProp = options.massingHeightProperty ?? "height";
      rect.id = id;
      rect.properties = {
        __exact_tool: "massing",
        width: values.width,
        depth: values.depth,
        bearing,
        unit,
        [heightProp]: values.elevation!,
      };
      return rect;
    }
  }
}

/**
 * Derive live dimension values from an anchor and a moving pointer coordinate,
 * keeping the numeric inputs synchronized with pointer edits.
 */
export function deriveDimensionsFromPointer(
  tool: ExactDimensionTool,
  anchor: [number, number],
  pointer: [number, number],
  unit: DistanceUnit,
  current?: ExactDimensionValues,
): ExactDimensionValues {
  const distKm = turf.distance(anchor, pointer, { units: "kilometers" });
  const distInUnit = Number(fromMeters(distKm * 1000, unit).toFixed(2));
  const rawBearing = turf.bearing(anchor, pointer);
  const bearing = Number((((rawBearing % 360) + 360) % 360).toFixed(1));

  // Compute east-west and north-south spans from anchor to pointer
  const dxKm = turf.distance(anchor, [pointer[0], anchor[1]], {
    units: "kilometers",
  });
  const dyKm = turf.distance(anchor, [anchor[0], pointer[1]], {
    units: "kilometers",
  });
  const halfW = Number(fromMeters(dxKm * 1000, unit).toFixed(2));
  const halfH = Number(fromMeters(dyKm * 1000, unit).toFixed(2));

  switch (tool) {
    case "circle":
      return {
        unit,
        radius: Math.max(0.01, distInUnit),
      };
    case "rectangle":
      return {
        unit,
        width: Math.max(0.01, Number((halfW * 2).toFixed(2))),
        height: Math.max(0.01, Number((halfH * 2).toFixed(2))),
        bearing: current?.bearing ?? 0,
      };
    case "ellipse":
      return {
        unit,
        semiMajor: Math.max(0.01, halfW),
        semiMinor: Math.max(0.01, halfH),
        bearing: current?.bearing ?? 0,
      };
    case "line":
      return {
        unit,
        length: Math.max(0.01, distInUnit),
        bearing,
      };
    case "polygon": {
      const sides = current?.sides ?? 6;
      const sideMeters = distKm * 1000 * 2 * Math.sin(Math.PI / sides);
      return {
        unit,
        sideLength: Math.max(0.01, Number(fromMeters(sideMeters, unit).toFixed(2))),
        sides,
        bearing,
      };
    }
    case "massing":
      return {
        unit,
        width: Math.max(0.01, Number((halfW * 2).toFixed(2))),
        depth: Math.max(0.01, Number((halfH * 2).toFixed(2))),
        elevation: current?.elevation ?? 15,
        bearing: current?.bearing ?? 0,
      };
  }
}
