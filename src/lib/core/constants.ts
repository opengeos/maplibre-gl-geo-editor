// A named import: MapLibre v6 is ESM-only and has no default export.
import { Popup } from "maplibre-gl";
import type {
  GeoEditorOptionsRequired,
  DrawMode,
  EditMode,
  HelperMode,
  FileMode,
  AttributeSchema,
} from "./types";

/**
 * Default draw modes available in the toolbar
 */
export const DEFAULT_DRAW_MODES: DrawMode[] = [
  "polygon",
  "line",
  "rectangle",
  "circle",
  "marker",
];

/**
 * Default edit modes available in the toolbar
 */
export const DEFAULT_EDIT_MODES: EditMode[] = [
  "select",
  "drag",
  "change",
  "rotate",
  "cut",
  "delete",
  // Advanced modes
  "scale",
  "copy",
  "split",
  "union",
  "difference",
  "simplify",
  "delete_ring",
  "lasso",
];

/**
 * Advanced edit modes (our implementations)
 */
export const ADVANCED_EDIT_MODES: EditMode[] = [
  "select",
  "scale",
  "copy",
  "split",
  "union",
  "difference",
  "simplify",
  "delete_ring",
  "lasso",
];

/**
 * Default helper modes
 */
export const DEFAULT_HELPER_MODES: HelperMode[] = [
  "snapping",
  "topology",
  "measurements",
];

/**
 * Default file modes
 */
export const DEFAULT_FILE_MODES: FileMode[] = ["open", "save"];

/**
 * Default options for GeoEditor
 */
export const DEFAULT_OPTIONS: GeoEditorOptionsRequired = {
  position: "top-left",
  collapsed: false,
  drawModes: DEFAULT_DRAW_MODES,
  editModes: DEFAULT_EDIT_MODES,
  helperModes: DEFAULT_HELPER_MODES,
  fileModes: DEFAULT_FILE_MODES,
  toolbarOrientation: "vertical",
  vectorLayers: undefined,
  activeLayerId: "default",
  enableContextMenu: true,
  onLayerTransfer: undefined,
  editableLayers: undefined,
  locked: false,
  showLockButton: true,
  onLayerLockChange: undefined,
  onLayerSave: undefined,
  showLabels: false,
  enableToolShortcuts: true,
  toolShortcuts: undefined,
  shortcutStorageKey: undefined,
  showHelpButton: true,
  onShortcutsChange: undefined,
  simplifyTolerance: 0.001,
  selectionTolerance: 15,
  snappingEnabled: true,
  snapTargets: undefined,
  snapTolerance: 15,
  showSnapFeedback: true,
  showSnapSettings: true,
  onSnapTargetsChange: undefined,
  exactDimensionUnit: "m",
  showDimensionsButton: true,
  onExactDimensionApply: undefined,
  labelCollisionAvoidance: false,
  labelCollisionOptions: undefined,
  showLabelCollisionButton: true,
  onLabelLayoutChange: undefined,
  persistObjectHistory: true,
  objectHistoryActor: undefined,
  objectHistoryPermissionPolicy: undefined,
  objectHistoryStorageKey: undefined,
  objectHistoryStorageAdapter: undefined,
  showObjectHistoryButton: true,
  onObjectHistoryChange: undefined,
  snapEventsEnabled: false,
  onSnap: () => {},
  onUnsnap: () => {},
  topologyEnabled: false,
  measurementsEnabled: false,
  hideGeomanControl: true,
  massingHeightProperty: "height",
  massingDefaultHeight: 10,
  saveFilename: "features.geojson",
  onFeatureCreate: () => {},
  onFeatureEdit: () => {},
  onFeatureDelete: () => {},
  onSelectionChange: () => {},
  onModeChange: () => {},
  onGeoJsonLoad: () => {},
  onGeoJsonSave: () => {},
  showFeatureProperties: true,
  fitBoundsOnLoad: true,
  columns: 2,
  enableHistory: true,
  maxHistorySize: 50,
  onHistoryChange: () => {},
  onHistoryStateChange: undefined,
  historyAdapter: undefined,
  enableAttributeEditing: false,
  attributeSchema: undefined as AttributeSchema | undefined,
  onAttributeChange: () => {},
  attributePanelPosition: "right" as const,
  attributePanelWidth: 300,
  attributePanelMaxHeight: "80vh",
  attributePanelTop: 10,
  attributePanelSideOffset: 10,
  attributePanelTitle: "Feature Properties",
  createPopup: (options) => new Popup(options),
};

/**
 * CSS class prefix for the plugin
 */
export const CSS_PREFIX = "geo-editor";

/**
 * Source and layer IDs used by the plugin
 */
export const INTERNAL_IDS = {
  LASSO_SOURCE: "geo-editor-lasso-source",
  LASSO_LAYER: "geo-editor-lasso-layer",
  LASSO_LINE_LAYER: "geo-editor-lasso-line-layer",
  SCALE_HANDLES_SOURCE: "geo-editor-scale-handles-source",
  SCALE_HANDLES_LAYER: "geo-editor-scale-handles-layer",
  SPLIT_LINE_SOURCE: "geo-editor-split-line-source",
  SPLIT_LINE_LAYER: "geo-editor-split-line-layer",
  SELECTION_SOURCE: "geo-editor-selection-source",
  SELECTION_FILL_LAYER: "geo-editor-selection-fill-layer",
  SELECTION_LINE_LAYER: "geo-editor-selection-line-layer",
  SELECTION_CIRCLE_LAYER: "geo-editor-selection-circle-layer",
  FREEHAND_SOURCE: "geo-editor-freehand-source",
  FREEHAND_FILL_LAYER: "geo-editor-freehand-fill-layer",
  FREEHAND_LINE_LAYER: "geo-editor-freehand-line-layer",
} as const;

/**
 * Default scale handle options
 */
export const SCALE_HANDLE_DEFAULTS = {
  handleSize: 10,
  handleColor: "#3388ff",
  handleBorderColor: "#ffffff",
  handleBorderWidth: 2,
  minScale: 0.1,
  maxScale: 10,
};

/**
 * Default simplification options
 */
export const SIMPLIFY_DEFAULTS = {
  tolerance: 0.001,
  highQuality: false,
  mutate: false,
};

/**
 * Default copy options
 */
export const COPY_DEFAULTS = {
  offset: [0.0005, 0.0005] as [number, number],
  generateNewIds: true,
};

/**
 * Keyboard shortcuts
 */
export const KEYBOARD_SHORTCUTS = {
  COPY: "c",
  PASTE: "v",
  DELETE: "Delete",
  ESCAPE: "Escape",
  UNDO: "z",
  REDO: "y",
} as const;
