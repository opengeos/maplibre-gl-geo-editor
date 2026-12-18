import type { Feature, GeoJsonProperties } from "geojson";
import * as turf from "@turf/turf";
import type {
  AttributeFieldDefinition,
  AttributeSchema,
  VectorGeometryFamily,
  VectorLayerTarget,
} from "./types";
import { generateFeatureId } from "../utils/geometryUtils";

const INTERNAL_KEYS = new Set(["__gm_id", "_gm_id", "__gm_shape", "shape"]);

export function getGeometryFamily(
  geometryType: string | undefined,
): VectorGeometryFamily | null {
  switch (geometryType) {
    case "Point":
    case "MultiPoint":
      return "point";
    case "LineString":
    case "MultiLineString":
      return "line";
    case "Polygon":
    case "MultiPolygon":
      return "polygon";
    default:
      return null;
  }
}

export function isFeatureCompatibleWithLayer(
  feature: Feature,
  layer: VectorLayerTarget,
): { compatible: boolean; reason?: string } {
  if (layer.locked) {
    return {
      compatible: false,
      reason: `Layer "${layer.name}" is locked`,
    };
  }
  const allowed = layer.geometryTypes;
  if (!allowed || allowed.length === 0 || allowed.includes("any")) {
    return { compatible: true };
  }
  const family = getGeometryFamily(feature.geometry?.type);
  if (!family || !allowed.includes(family)) {
    return {
      compatible: false,
      reason: `Geometry type "${feature.geometry?.type ?? "unknown"}" is not compatible with layer "${layer.name}" (${allowed.join(", ")})`,
    };
  }
  return { compatible: true };
}

function getSchemaFieldsForFeature(
  schema: AttributeSchema,
  geometryType: string | undefined,
): AttributeFieldDefinition[] {
  const family = getGeometryFamily(geometryType);
  const specific =
    family === "polygon"
      ? (schema.polygon ?? [])
      : family === "line"
        ? (schema.line ?? [])
        : family === "point"
          ? (schema.point ?? [])
          : [];
  return [...specific, ...(schema.common ?? [])];
}

function coerceAttributeValue(
  value: unknown,
  field: AttributeFieldDefinition,
): { valid: boolean; coerced?: unknown } {
  if (value === null || value === undefined) {
    return { valid: false };
  }
  switch (field.type) {
    case "number": {
      const n = typeof value === "number" ? value : Number(value);
      return Number.isFinite(n) ? { valid: true, coerced: n } : { valid: false };
    }
    case "boolean": {
      if (typeof value === "boolean") return { valid: true, coerced: value };
      if (value === "true" || value === 1) return { valid: true, coerced: true };
      if (value === "false" || value === 0) return { valid: true, coerced: false };
      return { valid: false };
    }
    case "select": {
      if (!field.options || field.options.length === 0) {
        return { valid: true, coerced: value };
      }
      const match = field.options.find(
        (opt) => opt.value === value || String(opt.value) === String(value),
      );
      return match ? { valid: true, coerced: match.value } : { valid: false };
    }
    default:
      return { valid: true, coerced: String(value) };
  }
}

/**
 * Preserve compatible user attributes when copying or moving a feature into
 * `targetLayer`, stripping internal Geoman metadata and applying target schema
 * filtering/defaults when defined.
 */
export function mapCompatibleAttributes(
  feature: Feature,
  targetLayer?: VectorLayerTarget,
): Record<string, unknown> {
  const rawProps: GeoJsonProperties = feature.properties ?? {};
  const featureIdStr =
    feature.id !== undefined && feature.id !== null ? String(feature.id) : null;
  const gmIdStr =
    rawProps.__gm_id !== undefined && rawProps.__gm_id !== null
      ? String(rawProps.__gm_id)
      : null;

  const cleanSource: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawProps)) {
    if (INTERNAL_KEYS.has(key)) continue;
    if (
      key === "id" &&
      value !== undefined &&
      value !== null &&
      (String(value) === featureIdStr || String(value) === gmIdStr)
    ) {
      continue;
    }
    cleanSource[key] = value;
  }

  let mapped: Record<string, unknown>;

  if (targetLayer?.attributeSchema) {
    const fields = getSchemaFieldsForFeature(
      targetLayer.attributeSchema,
      feature.geometry?.type,
    );
    mapped = {};
    for (const field of fields) {
      if (Object.prototype.hasOwnProperty.call(cleanSource, field.name)) {
        const res = coerceAttributeValue(cleanSource[field.name], field);
        if (res.valid) {
          mapped[field.name] = res.coerced;
        } else if (field.defaultValue !== undefined) {
          mapped[field.name] = field.defaultValue;
        }
      } else if (field.defaultValue !== undefined) {
        mapped[field.name] = field.defaultValue;
      }
    }
    // Also retain explicitly allowed attributes if provided alongside schema.
    if (targetLayer.allowedAttributes) {
      for (const key of targetLayer.allowedAttributes) {
        if (
          !(key in mapped) &&
          Object.prototype.hasOwnProperty.call(cleanSource, key)
        ) {
          mapped[key] = cleanSource[key];
        }
      }
    }
  } else if (targetLayer?.allowedAttributes) {
    mapped = {};
    for (const key of targetLayer.allowedAttributes) {
      if (Object.prototype.hasOwnProperty.call(cleanSource, key)) {
        mapped[key] = cleanSource[key];
      }
    }
  } else {
    mapped = { ...cleanSource };
  }

  if (targetLayer && targetLayer.id !== "default") {
    mapped.__layer_id = targetLayer.id;
  } else {
    delete mapped.__layer_id;
  }

  return mapped;
}

/**
 * Prepare a cloned feature ready to be inserted into `targetLayer` with a fresh
 * feature ID, compatible attributes, and an optional geographic offset (used
 * when pasting onto the same layer; omitted for cross-layer transfers).
 */
export function prepareFeatureForLayer(
  feature: Feature,
  targetLayer?: VectorLayerTarget,
  offset?: [number, number],
): Feature {
  let cloned = turf.clone(feature);
  const newId = generateFeatureId();
  cloned.id = newId;
  cloned.properties = mapCompatibleAttributes(feature, targetLayer);

  if (offset && (offset[0] !== 0 || offset[1] !== 0)) {
    const distance = Math.sqrt(offset[0] ** 2 + offset[1] ** 2) * 111;
    const bearing = (Math.atan2(offset[0], offset[1]) * 180) / Math.PI;
    cloned = turf.transformTranslate(cloned, distance, bearing, {
      units: "kilometers",
    });
    cloned.id = newId;
  }

  return cloned;
}
