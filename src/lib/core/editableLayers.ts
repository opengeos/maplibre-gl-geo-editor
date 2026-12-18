import type { Feature, FeatureCollection } from "geojson";
import * as turf from "@turf/turf";
import type {
  EditableLayer,
  EditableLayerKind,
  EditableLayerStyle,
  LayerSaveResult,
} from "./types";

export interface CreateEditableLayerOptions {
  id?: string;
  name: string;
  kind?: EditableLayerKind;
  visible?: boolean;
  opacity?: number;
  locked?: boolean;
  saved?: boolean;
  style?: EditableLayerStyle;
}

/**
 * Manages vector, annotation, and sketch layers through one unified editing,
 * persistence, styling, and locking lifecycle.
 */
export class EditableLayerManager {
  private layers = new Map<string, EditableLayer>();
  private counter = 0;

  constructor(initialLayers?: EditableLayer[]) {
    if (initialLayers && initialLayers.length > 0) {
      for (const layer of initialLayers) {
        this.layers.set(layer.id, { ...layer });
      }
    } else {
      this.layers.set("default", {
        id: "default",
        name: "Drawn Features",
        kind: "vector",
        visible: true,
        opacity: 1,
        locked: false,
        saved: false,
      });
    }
  }

  createLayer(options: CreateEditableLayerOptions): EditableLayer {
    const kind: EditableLayerKind = options.kind ?? "vector";
    const id =
      options.id && options.id.trim().length > 0
        ? options.id
        : `${kind}-${++this.counter}-${Date.now()}`;
    const layer: EditableLayer = {
      id,
      name: options.name,
      kind,
      visible: options.visible ?? true,
      opacity: options.opacity ?? 1,
      locked: options.locked ?? false,
      saved: options.saved ?? false,
      style: options.style ? { ...options.style } : undefined,
    };
    this.layers.set(id, layer);
    return { ...layer };
  }

  getLayer(id: string): EditableLayer | null {
    const found = this.layers.get(id);
    return found ? { ...found, style: found.style ? { ...found.style } : undefined } : null;
  }

  getLayers(): EditableLayer[] {
    return [...this.layers.values()].map((l) => ({
      ...l,
      style: l.style ? { ...l.style } : undefined,
    }));
  }

  hasLayer(id: string): boolean {
    return this.layers.has(id);
  }

  removeLayer(id: string): boolean {
    if (id === "default") return false;
    return this.layers.delete(id);
  }

  setLocked(id: string, locked: boolean): EditableLayer | null {
    const layer = this.layers.get(id);
    if (!layer) return null;
    layer.locked = locked;
    return this.getLayer(id);
  }

  isLocked(id: string): boolean {
    return this.layers.get(id)?.locked ?? false;
  }

  /**
   * Display controls remain operable even while a layer is locked.
   */
  setVisibility(id: string, visible: boolean): EditableLayer | null {
    const layer = this.layers.get(id);
    if (!layer) return null;
    layer.visible = visible;
    return this.getLayer(id);
  }

  setOpacity(id: string, opacity: number): EditableLayer | null {
    const layer = this.layers.get(id);
    if (!layer) return null;
    layer.opacity = Math.max(0, Math.min(1, opacity));
    return this.getLayer(id);
  }

  setStyle(id: string, style: EditableLayerStyle): EditableLayer | null {
    const layer = this.layers.get(id);
    if (!layer) return null;
    layer.style = { ...(layer.style ?? {}), ...style };
    return this.getLayer(id);
  }

  /**
   * Save features belonging to a layer as permanent GeoJSON, optionally
   * promoting an annotation or sketch layer to a permanent vector layer.
   */
  saveLayer(
    id: string,
    allFeatures: Feature[],
    options: { filename?: string; promoteToVector?: boolean } = {},
  ): LayerSaveResult | null {
    const layer = this.layers.get(id);
    if (!layer) return null;

    const matching = allFeatures
      .filter((feature) => {
        const tagged = (feature.properties as { __layer_id?: unknown } | undefined)
          ?.__layer_id;
        if (id === "default") {
          return !tagged || tagged === "default";
        }
        return tagged === id;
      })
      .map((feature) => {
        const cloned = turf.clone(feature);
        cloned.properties = {
          ...(cloned.properties ?? {}),
          __layer_id: id,
          __layer_kind: options.promoteToVector ? "vector" : layer.kind,
        };
        return cloned;
      });

    if (options.promoteToVector && layer.kind !== "vector") {
      layer.kind = "vector";
    }
    layer.saved = true;
    layer.lastSavedAt = new Date().toISOString();

    const featureCollection: FeatureCollection = {
      type: "FeatureCollection",
      features: matching,
    };

    return {
      layer: this.getLayer(id)!,
      featureCollection,
      count: matching.length,
      filename: options.filename,
    };
  }
}

/**
 * Edit modes that mutate feature geometry and therefore must be blocked when
 * a layer is locked (read-only inspection modes like 'select' and 'lasso'
 * remain available).
 */
export const GEOMETRY_MUTATING_EDIT_MODES = new Set<string>([
  "drag",
  "change",
  "rotate",
  "cut",
  "delete",
  "scale",
  "copy",
  "split",
  "union",
  "difference",
  "simplify",
  "delete_ring",
]);
