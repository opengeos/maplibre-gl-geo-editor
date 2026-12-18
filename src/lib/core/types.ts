/* eslint-disable @typescript-eslint/no-unused-vars */
import type {
  Feature,
  Polygon,
  MultiPolygon,
  LineString,
  MultiLineString,
  Point,
  Position,
  FeatureCollection,
  GeoJsonProperties,
  Geometry,
} from "geojson";
import type { GeomanImportResult } from "./importResult";
import type { MapMouseEvent, MapTouchEvent } from "maplibre-gl";

// ============================================================================
// Draw and Edit Mode Types
// ============================================================================

/**
 * Available draw modes.
 * Note: 'freehand' is implemented as a custom feature (not dependent on Geoman Pro).
 */
export type DrawMode =
  | "marker"
  | "circle"
  | "circle_marker"
  | "ellipse"
  | "text_marker"
  | "line"
  | "rectangle"
  | "polygon"
  | "massing"
  | "freehand"; // Custom implementation

export type EditMode =
  | "drag"
  | "change"
  | "rotate"
  | "cut"
  | "delete"
  // Advanced modes (our implementations)
  | "select"
  | "scale"
  | "copy"
  | "split"
  | "union"
  | "difference"
  | "simplify"
  | "delete_ring"
  | "lasso";

export type HelperMode = "snapping" | "topology" | "measurements";

export type ToolMode = DrawMode | EditMode;

export interface ToolHelpInfo {
  mode: ToolMode;
  label: string;
  /** Concise input sequence and completion gesture description */
  help: string;
  /** Default keyboard shortcut (e.g. "p", "l", "r") */
  defaultShortcut?: string;
}

export type ToolShortcutMap = Partial<Record<ToolMode, string | null>>;

export type FileMode = "open" | "save";

export type ToolbarPosition =
  | "top-left"
  | "top-right"
  | "bottom-left"
  | "bottom-right";

export type ToolbarOrientation = "vertical" | "horizontal";

// ============================================================================
// Configuration Options
// ============================================================================

export interface GeoEditorOptions {
  /** Position of the control on the map */
  position?: ToolbarPosition;
  /** Whether the toolbar starts collapsed */
  collapsed?: boolean;
  /** Draw modes to enable */
  drawModes?: DrawMode[];
  /** Edit modes to enable */
  editModes?: EditMode[];
  /** Helper modes to enable */
  helperModes?: HelperMode[];
  /** Toolbar orientation */
  toolbarOrientation?: ToolbarOrientation;
  /** Registered vector layer targets for cross-layer copy/cut/paste/move */
  vectorLayers?: VectorLayerTarget[];
  /** Currently active vector layer ID (default: 'default') */
  activeLayerId?: string;
  /** Enable right-click context menu for copy/cut/paste and move-to-layer actions (default: true) */
  enableContextMenu?: boolean;
  /** Callback fired after cross-layer copy/cut/paste/move operations */
  onLayerTransfer?: (result: LayerTransferResult) => void;
  /** Initial editable layers (vector, annotation, or sketch) */
  editableLayers?: EditableLayer[];
  /** Whether the initial active layer starts locked against geometry edits (default: false) */
  locked?: boolean;
  /** Show the layer lock toggle button in the toolbar (default: true) */
  showLockButton?: boolean;
  /** Callback fired when a layer's lock state changes */
  onLayerLockChange?: (event: LayerLockChangeEvent) => void;
  /** Callback fired when an editable/annotation/sketch layer is saved */
  onLayerSave?: (result: LayerSaveResult) => void;
  /** Show text labels on toolbar buttons */
  showLabels?: boolean;
  /** Enable keyboard shortcuts for selecting draw/edit tools (default: true) */
  enableToolShortcuts?: boolean;
  /** Custom keyboard shortcut overrides keyed by draw/edit mode */
  toolShortcuts?: ToolShortcutMap;
  /** Optional localStorage key for persisting customized tool shortcuts */
  shortcutStorageKey?: string;
  /** Show the tool help & keyboard shortcut customization button in the toolbar (default: true) */
  showHelpButton?: boolean;
  /** Callback fired when tool shortcuts are customized or reset */
  onShortcutsChange?: (shortcuts: Partial<Record<ToolMode, string>>) => void;
  /** Default tolerance for line simplification */
  simplifyTolerance?: number;
  /** Click hit-test tolerance in pixels for selecting thin lines and points (default: 15) */
  selectionTolerance?: number;
  /** Enable snapping by default */
  snappingEnabled?: boolean;
  /** User-selectable snap targets (vertices, edges, midpoints, intersections, centers) */
  snapTargets?: Partial<SnapTargetConfig>;
  /** Snap pixel tolerance (default: 15) */
  snapTolerance?: number;
  /** Show live visual snap indicator and target label before clicking (default: true) */
  showSnapFeedback?: boolean;
  /** Show snap-target settings button in toolbar (default: true) */
  showSnapSettings?: boolean;
  /** Callback fired when snap targets or tolerance change */
  onSnapTargetsChange?: (targets: SnapTargetConfig, tolerance: number) => void;
  /** Default distance unit for exact numeric dimension inputs (default: 'm') */
  exactDimensionUnit?: DistanceUnit;
  /** Show the exact dimensions toolbar toggle button (default: true) */
  showDimensionsButton?: boolean;
  /** Callback fired when exact numeric dimensions are applied */
  onExactDimensionApply?: (result: ExactDimensionApplyResult) => void;
  /** Enable optional collision-avoidance mode for map labels (default: false) */
  labelCollisionAvoidance?: boolean;
  /** Configuration options for label collision handling */
  labelCollisionOptions?: Omit<LabelCollisionOptions, "enabled">;
  /** Show the label collision avoidance toggle button in the toolbar (default: true) */
  showLabelCollisionButton?: boolean;
  /** Callback fired when label collision layout updates */
  onLabelLayoutChange?: (result: LabelPlacementResult) => void;
  /** Enable persistent per-object versioned editing history surviving save/reopen (default: true) */
  persistObjectHistory?: boolean;
  /** Current actor identity for per-object version attribution and permissions */
  objectHistoryActor?: ObjectHistoryActor;
  /** Permission policy controlling who may revert or force-resolve conflicts */
  objectHistoryPermissionPolicy?: ObjectHistoryPermissionPolicy;
  /** Optional localStorage key for automatically persisting per-object editing history */
  objectHistoryStorageKey?: string;
  /** Custom persistence adapter for per-object editing history */
  objectHistoryStorageAdapter?: ObjectHistoryStorageAdapter;
  /** Show the per-object version history inspector button in the toolbar (default: true) */
  showObjectHistoryButton?: boolean;
  /** Callback fired when an object's persistent version history changes */
  onObjectHistoryChange?: (event: ObjectHistoryChangeEvent) => void;
  /** Expose Geoman's selected snap target (opt-in, tested with Geoman Free 0.9.1 and 0.10.10). */
  snapEventsEnabled?: boolean;
  /** Called for each resolved snap preview; this does not mean a vertex was committed. */
  onSnap?: (event: SnapEvent) => void;
  /** Called when the active snap is lost or its target changes. */
  onUnsnap?: (event: SnapEvent) => void;
  /** Reuse polygon boundaries and propagate edits across shared vertices */
  topologyEnabled?: boolean;
  /** Enable measurements by default */
  measurementsEnabled?: boolean;
  /** Hide the geoman control (use GeoEditor toolbar instead) */
  hideGeomanControl?: boolean;
  /** Property written by the massing draw mode (default: 'height') */
  massingHeightProperty?: string;
  /** Initial height written by the massing draw mode (default: 10) */
  massingDefaultHeight?: number;
  /** Callback when a feature is created */
  onFeatureCreate?: (feature: Feature) => void;
  /** Callback when a feature is edited */
  onFeatureEdit?: (feature: Feature, oldFeature: Feature) => void;
  /** Callback when a feature is deleted */
  onFeatureDelete?: (featureId: string) => void;
  /** Callback when selection changes */
  onSelectionChange?: (features: Feature[]) => void;
  /** Callback when mode changes */
  onModeChange?: (mode: DrawMode | EditMode | null) => void;
  /** File modes to enable (default: ['open', 'save']) */
  fileModes?: FileMode[];
  /** Default filename for saving GeoJSON (default: 'features.geojson') */
  saveFilename?: string;
  /** Callback when GeoJSON is loaded */
  onGeoJsonLoad?: (result: GeoJsonLoadResult) => void;
  /** Callback when GeoJSON is saved */
  onGeoJsonSave?: (result: GeoJsonSaveResult) => void;
  /** Show feature properties in a popup when selected (default: false) */
  showFeatureProperties?: boolean;
  /** Auto-fit map bounds when GeoJSON is loaded (default: true) */
  fitBoundsOnLoad?: boolean;
  /** Number of columns for button layout in vertical orientation (default: 1) */
  columns?: number;
  /** Enable history (undo/redo) functionality (default: true) */
  enableHistory?: boolean;
  /** Maximum number of history entries (default: 50) */
  maxHistorySize?: number;
  /** Callback when history state changes */
  onHistoryChange?: (canUndo: boolean, canRedo: boolean) => void;
  /** Rich callback fired on every history record, undo, redo, clear, or sync */
  onHistoryStateChange?: (event: HistoryChangeEvent) => void;
  /**
   * Optional shared history adapter (for example, a host application's global
   * undo/redo manager). When provided, GeoEditor delegates recording, undo,
   * redo, and toolbar button states to this adapter so GeoEditor and global
   * controls stay synchronized on a single coherent edit history.
   */
  historyAdapter?: HistoryAdapter;
  /** Enable attribute editing panel (default: false) */
  enableAttributeEditing?: boolean;
  /** Schema defining attribute fields per geometry type */
  attributeSchema?: AttributeSchema;
  /** Callback when feature attributes change */
  onAttributeChange?: (event: AttributeChangeEvent) => void;
  /** Position of the attribute panel (default: 'right') */
  attributePanelPosition?: "left" | "right";
  /** Width of the attribute panel in pixels (default: 300) */
  attributePanelWidth?: number;
  /** Maximum height of the attribute panel in pixels or CSS value (default: '80vh') */
  attributePanelMaxHeight?: number | string;
  /** Offset from top of map container in pixels (default: 10) */
  attributePanelTop?: number;
  /** Offset from left/right side of map container in pixels (default: 10) */
  attributePanelSideOffset?: number;
  /** Title of the attribute panel (default: 'Feature Properties') */
  attributePanelTitle?: string;
  /**
   * Build the popups the editor anchors to the map: the numerical-rotation
   * form and the read-only feature-properties popup. Defaults to MapLibre's
   * `Popup`. A host running the editor on another Style Spec engine
   * (mapbox-gl) supplies that engine's popup class here, since a MapLibre
   * `Popup` cannot be added to a mapbox-gl map.
   */
  createPopup?: (options: GeoEditorPopupOptions) => GeoEditorPopup;
}

/** The options the editor passes to {@link GeoEditorOptions.createPopup}. */
export interface GeoEditorPopupOptions {
  /** CSS max-width of the popup content. */
  maxWidth: string;
  /** Whether the popup renders its own close button. */
  closeButton: boolean;
  /** Whether a map click closes the popup. */
  closeOnClick: boolean;
  /** Class name added to the popup container. */
  className: string;
}

/**
 * The popup surface the editor drives, a structural subset of MapLibre's
 * (and mapbox-gl's) `Popup` so either engine's class satisfies it as is.
 * `addTo` takes the editor's map as an opaque object rather than a MapLibre
 * `Map`, so a popup typed against another engine's map implements this
 * without a cast.
 */
export interface GeoEditorPopup {
  setLngLat(lngLat: [number, number] | { lng: number; lat: number }): this;
  setDOMContent(node: Node): this;
  setHTML(html: string): this;
  addTo(map: object): this;
  remove(): this;
}

// Make all options required except optional schemas/adapters/overrides/callbacks
export type GeoEditorOptionsRequired = Required<
  Omit<
    GeoEditorOptions,
    | "attributeSchema"
    | "historyAdapter"
    | "onHistoryStateChange"
    | "vectorLayers"
    | "onLayerTransfer"
    | "toolShortcuts"
    | "shortcutStorageKey"
    | "onShortcutsChange"
    | "editableLayers"
    | "onLayerLockChange"
    | "onLayerSave"
    | "snapTargets"
    | "onSnapTargetsChange"
    | "onExactDimensionApply"
    | "labelCollisionOptions"
    | "onLabelLayoutChange"
    | "objectHistoryActor"
    | "objectHistoryPermissionPolicy"
    | "objectHistoryStorageKey"
    | "objectHistoryStorageAdapter"
    | "onObjectHistoryChange"
  >
> & {
  attributeSchema: AttributeSchema | undefined;
  historyAdapter: HistoryAdapter | undefined;
  onHistoryStateChange: ((event: HistoryChangeEvent) => void) | undefined;
  vectorLayers: VectorLayerTarget[] | undefined;
  onLayerTransfer: ((result: LayerTransferResult) => void) | undefined;
  toolShortcuts: ToolShortcutMap | undefined;
  shortcutStorageKey: string | undefined;
  onShortcutsChange:
    | ((shortcuts: Partial<Record<ToolMode, string>>) => void)
    | undefined;
  editableLayers: EditableLayer[] | undefined;
  onLayerLockChange: ((event: LayerLockChangeEvent) => void) | undefined;
  onLayerSave: ((result: LayerSaveResult) => void) | undefined;
  snapTargets: Partial<SnapTargetConfig> | undefined;
  onSnapTargetsChange:
    | ((targets: SnapTargetConfig, tolerance: number) => void)
    | undefined;
  onExactDimensionApply:
    | ((result: ExactDimensionApplyResult) => void)
    | undefined;
  labelCollisionOptions: Omit<LabelCollisionOptions, "enabled"> | undefined;
  onLabelLayoutChange: ((result: LabelPlacementResult) => void) | undefined;
  objectHistoryActor: ObjectHistoryActor | undefined;
  objectHistoryPermissionPolicy: ObjectHistoryPermissionPolicy | undefined;
  objectHistoryStorageKey: string | undefined;
  objectHistoryStorageAdapter: ObjectHistoryStorageAdapter | undefined;
  onObjectHistoryChange:
    | ((event: ObjectHistoryChangeEvent) => void)
    | undefined;
};

// ============================================================================
// State Types
// ============================================================================

export interface SelectedFeature {
  id: string;
  feature: Feature;
  layerId: string;
  /** Reference to geoman feature data for deletion */
  geomanData?: GeomanFeatureData;
}

export interface GeoEditorState {
  /** Currently active draw mode */
  activeDrawMode: DrawMode | null;
  /** Currently active edit mode */
  activeEditMode: EditMode | null;
  /** Currently selected features */
  selectedFeatures: SelectedFeature[];
  /** Whether currently drawing */
  isDrawing: boolean;
  /** Whether currently editing */
  isEditing: boolean;
  /** Features in clipboard for copy/paste */
  clipboard: Feature[];
  /** Whether toolbar is collapsed */
  collapsed: boolean;
}

// ============================================================================
// Feature Operation Options
// ============================================================================

export interface ScaleOptions {
  /** Maintain aspect ratio during scaling */
  maintainAspectRatio?: boolean;
  /** Scale from center of feature */
  scaleFromCenter?: boolean;
  /** Minimum scale factor */
  minScale?: number;
  /** Maximum scale factor */
  maxScale?: number;
}

export interface RotateOptions {
  /** Maximum number of vertex pivots offered in the rotate popup */
  maxPivotVertices?: number;
}

/** A pivot choice offered when rotating a feature by a numerical angle */
export interface RotatePivotOption {
  /** Stable identifier ('centroid' or 'vertex-N') */
  id: string;
  /** Human-readable label shown in the pivot selector */
  label: string;
  /** Coordinate the rotation pivots around */
  coordinates: Position;
}

export interface SimplifyOptions {
  /** Tolerance for simplification (in degrees) */
  tolerance: number;
  /** Use high quality simplification */
  highQuality?: boolean;
  /** Mutate original feature */
  mutate?: boolean;
}

export interface CopyOptions {
  /** Offset in [lng, lat] degrees for pasted features */
  offset?: [number, number];
  /** Generate new IDs for copied features */
  generateNewIds?: boolean;
}

export interface SplitOptions {
  /** Keep the original feature after splitting */
  keepOriginal?: boolean;
}

export interface UnionOptions {
  /** Properties to use for the merged feature */
  properties?: GeoJsonProperties;
}

export interface DifferenceOptions {
  /** Properties to use for the result feature */
  properties?: GeoJsonProperties;
}

export interface LassoOptions {
  /** Selection mode: 'contains' or 'intersects' */
  mode?: "contains" | "intersects";
}

// ============================================================================
// Operation Results
// ============================================================================

export interface SplitResult {
  /** Original feature that was split */
  original: Feature<Polygon | LineString>;
  /** Resulting parts after splitting */
  parts: Feature[];
  /** Whether the operation was successful */
  success: boolean;
  /** Error message if operation failed */
  error?: string;
}

export interface UnionResult {
  /** Resulting merged feature */
  result: Feature<Polygon | MultiPolygon> | null;
  /** Original features that were merged */
  originals: Feature<Polygon | MultiPolygon>[];
  /** Whether the operation was successful */
  success: boolean;
  /** Error message if operation failed */
  error?: string;
}

export interface DifferenceResult {
  /** Resulting feature after subtraction */
  result: Feature<Polygon | MultiPolygon> | null;
  /** Base feature */
  base: Feature<Polygon | MultiPolygon>;
  /** Features that were subtracted */
  subtracted: Feature<Polygon | MultiPolygon>[];
  /** Whether the operation was successful */
  success: boolean;
  /** Error message if operation failed */
  error?: string;
}

export interface DeleteRingResult {
  /** Feature with the ring removed */
  result: Feature;
  /** Feature before the ring was removed */
  original: Feature;
  /** Index of the polygon part the ring belonged to (0 for a Polygon) */
  polygonIndex: number;
  /** Index of the removed ring within its polygon part (always >= 1) */
  ringIndex: number;
}

export interface SimplifyResult {
  /** Simplified feature */
  result: Feature;
  /** Original feature */
  original: Feature;
  /** Number of vertices before */
  verticesBefore: number;
  /** Number of vertices after */
  verticesAfter: number;
  /** Reduction percentage */
  reductionPercent: number;
}

export interface LassoResult {
  /** Features selected by the lasso */
  selected: Feature[];
  /** The lasso polygon used for selection */
  lasso: Feature<Polygon>;
}

export interface GeoJsonLoadResult {
  /** Successfully loaded features */
  features: Feature[];
  /** Number of features loaded */
  count: number;
  /** Original filename */
  filename: string;
}

export interface GeoJsonSaveResult {
  /** The saved FeatureCollection */
  featureCollection: FeatureCollection;
  /** Number of features saved */
  count: number;
  /** Filename used for download */
  filename: string;
}

// ============================================================================
// Scale Handle Types
// ============================================================================

export type ScaleHandlePosition =
  | "nw"
  | "n"
  | "ne"
  | "e"
  | "se"
  | "s"
  | "sw"
  | "w";

export interface ScaleHandle {
  position: ScaleHandlePosition;
  coordinates: [number, number];
}

// ============================================================================
// Event Types
// ============================================================================

/** Paths address the target GeoJSON Feature, e.g. ['geometry', 'coordinates', 2]. */
export type SnapTarget =
  | { kind: "custom" }
  | ({ featureId: string | number; feature: Feature; temporary: boolean } & (
      | { kind: "vertex"; coordinatePath: Array<string | number> }
      | {
          kind: "segment";
          segmentPaths: [Array<string | number>, Array<string | number>];
        }
    ));

export interface SnapEvent {
  coordinate: [number, number];
  pointerCoordinate: [number, number];
  target: SnapTarget;
}

export interface GeoEditorEventMap {
  "gm:snap": SnapEvent;
  "gm:unsnap": SnapEvent;
  "gm:scale": { feature: Feature; scaleFactor: number };
  "gm:scalestart": { feature: Feature };
  "gm:scaleend": { feature: Feature; scaleFactor: number };
  "gm:rotate": { feature: Feature; angle: number };
  "gm:copy": { features: Feature[]; sourceLayerId?: string };
  "gm:cut": { features: Feature[]; sourceLayerId: string };
  "gm:paste": { features: Feature[]; targetLayerId?: string; skipped?: Array<{ feature: Feature; reason: string }> };
  "gm:layertransfer": LayerTransferResult;
  "gm:split": SplitResult;
  "gm:union": UnionResult;
  "gm:difference": DifferenceResult;
  "gm:simplify": SimplifyResult;
  "gm:deletering": DeleteRingResult;
  "gm:lassostart": Record<string, never>;
  "gm:lassoend": LassoResult;
  "gm:selectionchange": { features: Feature[] };
  "gm:modechange": { mode: DrawMode | EditMode | null };
  "gm:geojsonload": GeoJsonLoadResult;
  "gm:geojsonsave": GeoJsonSaveResult;
  "gm:historychange": HistoryChangeEvent;
  "gm:shortcutschange": { shortcuts: Partial<Record<ToolMode, string>> };
  "gm:layerlockchange": LayerLockChangeEvent;
  "gm:layersave": LayerSaveResult;
  "gm:snaptargetschange": { targets: SnapTargetConfig; tolerance: number };
  "gm:snapfeedback": SnapMatch | null;
  "gm:exactdimensionapply": ExactDimensionApplyResult;
  "gm:labellayoutchange": LabelPlacementResult;
  "gm:objecthistorychange": ObjectHistoryChangeEvent;
}

export type GeoEditorEventType = keyof GeoEditorEventMap;

// ============================================================================
// Geoman Types (from @geoman-io/maplibre-geoman-free)
// ============================================================================

export interface GeomanInstance {
  enableDraw: (shape: DrawMode) => void;
  disableDraw: () => void;
  toggleDraw: (shape: DrawMode) => void;
  drawEnabled: (shape: DrawMode) => boolean;
  enableMode: (modeType: "draw" | "edit" | "helper", mode: string) => void;
  disableMode: (modeType: "draw" | "edit" | "helper", mode: string) => void;
  toggleMode: (modeType: "draw" | "edit" | "helper", mode: string) => void;
  isModeEnabled: (
    modeType: "draw" | "edit" | "helper",
    mode: string,
  ) => boolean;
  enableGlobalEditMode: () => void;
  disableGlobalEditMode: () => void;
  toggleGlobalEditMode: () => void;
  globalEditModeEnabled: () => boolean;
  enableGlobalDragMode: () => void;
  disableGlobalDragMode: () => void;
  toggleGlobalDragMode: () => void;
  globalDragModeEnabled: () => boolean;
  enableGlobalRotateMode: () => void;
  disableGlobalRotateMode: () => void;
  toggleGlobalRotateMode: () => void;
  globalRotateModeEnabled: () => boolean;
  enableGlobalCutMode: () => void;
  disableGlobalCutMode: () => void;
  toggleGlobalCutMode: () => void;
  globalCutModeEnabled: () => boolean;
  enableGlobalRemovalMode: () => void;
  disableGlobalRemovalMode: () => void;
  toggleGlobalRemovalMode: () => void;
  globalRemovalModeEnabled: () => boolean;
  disableAllModes: () => void;
  addControls: (controlsElement?: HTMLElement) => Promise<void>;
  removeControls: () => void;
  setGlobalEventsListener: (
    callback?: (parameters: GeomanEventParameters) => void,
  ) => void;
  features: GeomanFeaturesAPI;
}

export interface GeomanFeatureData {
  id: string | number;
  shape: string;
  geoJson?: Feature;
  getGeoJson?: () => Feature;
  updateProperties?: (properties: Record<string, unknown>) => void;
  updateGeometry?: (geometry: Geometry) => void;
  updateGeoJsonGeometry?: (geometry: Geometry) => void;
  temporary?: boolean;
  delete: () => void;
}

export interface GeomanFeaturesAPI {
  getAll: () => FeatureCollection;
  get: (sourceName: string, featureId: string) => GeomanFeatureData | null;
  forEach: (callback: (feature: GeomanFeatureData) => void) => void;
  tmpForEach?: (callback: (feature: GeomanFeatureData) => void) => void;
  has: (sourceName: string, featureId: string) => boolean;
  delete: (featureData: GeomanFeatureData) => void;
  // deleteAll, importGeoJson and importGeoJsonFeature are synchronous in older
  // geoman and async in current geoman; the return types cover both so callers
  // can `await` either.
  deleteAll: () => void | Promise<void>;
  importGeoJson: (
    geoJson: FeatureCollection,
    options?: { overwrite?: boolean },
  ) => GeomanImportResult | Promise<GeomanImportResult>;
  importGeoJsonFeature: (
    feature: Feature,
  ) => GeomanFeatureData | null | Promise<GeomanFeatureData | null>;
  getFeatureByMouseEvent: (options: {
    event: MapMouseEvent | MapTouchEvent;
    sourceNames?: string[];
  }) => GeomanFeatureData | null;
  getFeaturesByScreenBounds: (options: {
    bounds: [[number, number], [number, number]];
    sourceNames?: string[];
  }) => GeomanFeatureData[];
}

export interface GeomanEventParameters {
  type: string;
  feature?: Feature;
  shape?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any;
}

// ============================================================================
// Utility Types
// ============================================================================

export type PolygonFeature = Feature<Polygon | MultiPolygon>;
export type LineFeature = Feature<LineString | MultiLineString>;
export type PointFeature = Feature<Point>;
export type AnyFeature = Feature<Geometry>;

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

// ============================================================================
// History Types (Undo/Redo)
// ============================================================================

export type HistoryOperationType = "create" | "edit" | "delete" | "composite";

export interface Command {
  description: string;
  type: HistoryOperationType;
  execute(): void;
  undo(): void;
}

export interface HistoryState {
  canUndo: boolean;
  canRedo: boolean;
  undoCount: number;
  redoCount: number;
}

/**
 * Shared history interface allowing GeoEditor and a host application's global
 * undo/redo stack to operate on one coherent edit history. `HistoryManager`
 * implements this interface out of the box.
 */
export interface HistoryAdapter {
  record(command: Command): void;
  undo(): boolean;
  redo(): boolean;
  canUndo(): boolean;
  canRedo(): boolean;
  getState?(): HistoryState;
  clear?(): void;
  getUndoDescription?(): string | null;
  getRedoDescription?(): string | null;
  subscribe?(listener: (state: HistoryState) => void): () => void;
}

export interface HistoryChangeEvent {
  action: "record" | "undo" | "redo" | "clear" | "sync" | "invalidate";
  state: HistoryState;
  revision: number;
  description?: string | null;
  source: "editor" | "external";
}

// ============================================================================
// Attribute Editing Types
// ============================================================================

/**
 * Available field types for attribute editing
 */
export type AttributeFieldType =
  | "string"
  | "number"
  | "boolean"
  | "select"
  | "date"
  | "color"
  | "textarea";

/**
 * Definition for a single attribute field
 */
export interface AttributeFieldDefinition {
  /** Property name in the GeoJSON feature */
  name: string;
  /** Display label for the field */
  label?: string;
  /** Field type determining the input control */
  type: AttributeFieldType;
  /** Default value for new features */
  defaultValue?: string | number | boolean;
  /** Whether the field is required */
  required?: boolean;
  /** Placeholder text for the input */
  placeholder?: string;
  /** Options for select fields */
  options?: Array<{ value: string | number; label: string }>;
  /** Minimum value for number fields */
  min?: number;
  /** Maximum value for number fields */
  max?: number;
  /** Step value for number fields */
  step?: number;
  /** Whether the field is read-only */
  readOnly?: boolean;
}

/**
 * Schema defining attribute fields per geometry type
 */
export interface AttributeSchema {
  /** Fields for polygon/multi-polygon features */
  polygon?: AttributeFieldDefinition[];
  /** Fields for line/multi-line features */
  line?: AttributeFieldDefinition[];
  /** Fields for point features */
  point?: AttributeFieldDefinition[];
  /** Common fields for all geometry types */
  common?: AttributeFieldDefinition[];
}

/**
 * Event fired when feature attributes change
 */
export interface AttributeChangeEvent {
  /** The feature with updated properties */
  feature: Feature;
  /** Properties before the change */
  previousProperties: GeoJsonProperties;
  /** Properties after the change */
  newProperties: GeoJsonProperties;
  /** Whether this is a newly created feature */
  isNewFeature: boolean;
}

// ============================================================================
// Cross-Layer Transfer Types
// ============================================================================

export type VectorGeometryFamily = "point" | "line" | "polygon" | "any";

export interface VectorLayerTarget {
  /** Unique layer identifier */
  id: string;
  /** Display name shown in context menus and transfer dialogs */
  name: string;
  /** Compatible geometry families accepted by this layer (defaults to ['any']) */
  geometryTypes?: VectorGeometryFamily[];
  /** Optional attribute schema for preserving compatible attributes on transfer */
  attributeSchema?: AttributeSchema;
  /** Optional explicit list of allowed attribute names */
  allowedAttributes?: string[];
  /** Whether the layer is locked against geometry edits */
  locked?: boolean;
  /** Optional callback for reading features from an external vector layer */
  getFeatures?: () => Feature[];
  /** Optional callback for inserting features into an external vector layer */
  addFeatures?: (features: Feature[]) => void;
  /** Optional callback for removing features by ID from an external vector layer */
  removeFeatures?: (featureIds: string[]) => void;
}

export interface LayerTransferResult {
  success: boolean;
  operation: "copy" | "cut" | "paste" | "move";
  sourceLayerId: string;
  targetLayerId: string;
  transferred: Feature[];
  skipped: Array<{ feature: Feature; reason: string }>;
  error?: string;
}

// ============================================================================
// Editable / Annotation / Sketch Layer Types
// ============================================================================

export type EditableLayerKind = "vector" | "annotation" | "sketch";

export interface EditableLayerStyle {
  fillColor?: string;
  fillOpacity?: number;
  lineColor?: string;
  lineWidth?: number;
  lineOpacity?: number;
  pointColor?: string;
  pointRadius?: number;
  textColor?: string;
}

export interface EditableLayer {
  id: string;
  name: string;
  kind: EditableLayerKind;
  visible: boolean;
  opacity: number;
  locked: boolean;
  saved: boolean;
  style?: EditableLayerStyle;
  lastSavedAt?: string;
}

export interface LayerSaveResult {
  layer: EditableLayer;
  featureCollection: FeatureCollection;
  count: number;
  filename?: string;
}

export interface LayerLockChangeEvent {
  layerId: string;
  locked: boolean;
  layer: EditableLayer;
}

// ============================================================================
// Selectable Snap Targets & Visual Feedback Types
// ============================================================================

export type SnapTargetType =
  | "vertex"
  | "edge"
  | "midpoint"
  | "intersection"
  | "center";

export interface SnapTargetConfig {
  vertex: boolean;
  edge: boolean;
  midpoint: boolean;
  intersection: boolean;
  center: boolean;
}

export interface SnapMatch {
  coordinate: [number, number];
  pointerCoordinate: [number, number];
  targetType: SnapTargetType;
  distancePx: number;
  featureId?: string | number;
  label: string;
}

// ============================================================================
// Exact Dimensions Input Types
// ============================================================================

export type DistanceUnit = "m" | "km" | "ft" | "mi";

export type ExactDimensionTool =
  | "circle"
  | "rectangle"
  | "ellipse"
  | "line"
  | "polygon"
  | "massing";

export interface ExactDimensionValues {
  unit?: DistanceUnit;
  radius?: number;
  width?: number;
  height?: number;
  depth?: number;
  elevation?: number;
  semiMajor?: number;
  semiMinor?: number;
  length?: number;
  bearing?: number;
  sideLength?: number;
  sides?: number;
}

export interface ExactDimensionValidationResult {
  valid: boolean;
  errors: Record<string, string>;
}

export interface ExactDimensionApplyResult {
  success: boolean;
  tool: ExactDimensionTool;
  feature?: Feature;
  values: ExactDimensionValues;
  errors?: Record<string, string>;
}

// ============================================================================
// Label Collision Avoidance Types (Issue #81)
// ============================================================================

export type LabelPlacementStatus = "placed" | "moved" | "hidden" | "manual";

export interface LabelCollisionOptions {
  enabled?: boolean;
  /** Feature property names checked for label text (default: ['text', 'label', '__gm_text']) */
  labelProperties?: string[];
  /** Minimum pixel padding between label boxes (default: 4) */
  padding?: number;
  /** Number of radial offset rings searched before hiding a colliding label (default: 2) */
  maxOffsetRings?: number;
}

export interface LabelPlacement {
  featureId: string;
  /** Preserved underlying label text (never truncated or altered) */
  text: string;
  priority: number;
  /** Original untouched source geometry anchor */
  anchorCoordinate: [number, number];
  anchorPoint: { x: number; y: number };
  placedPoint: { x: number; y: number };
  offset: [number, number];
  width: number;
  height: number;
  status: LabelPlacementStatus;
  manual: boolean;
  visible: boolean;
}

export interface LabelPlacementResult {
  enabled: boolean;
  placements: LabelPlacement[];
  placedCount: number;
  movedCount: number;
  hiddenCount: number;
  manualCount: number;
}

// ============================================================================
// Persistent Per-Object Editing History Types (Issue #78)
// ============================================================================

export type FeatureRevisionSource = "local" | "external" | "revert" | "branch";

export type ConflictResolutionStrategy = "abort" | "force" | "branch";

export interface ObjectHistoryActor {
  id: string;
  name?: string;
  role?: "viewer" | "editor" | "admin" | "owner" | string;
}

export interface FeatureRevision {
  version: number;
  revisionId: string;
  parentRevisionId: string | null;
  timestamp: string;
  actor: ObjectHistoryActor;
  source: FeatureRevisionSource;
  summary: string;
  contentHash: string;
  snapshot: {
    geometry: Geometry;
    properties: Record<string, unknown>;
  };
}

export interface FeatureHistoryRecord {
  objectId: string;
  revisions: FeatureRevision[];
  headRevisionId: string | null;
  hasExternalEdits: boolean;
}

export interface FeatureHistoryStoreData {
  schemaVersion: 1;
  updatedAt: string;
  records: Record<string, FeatureHistoryRecord>;
}

export interface ObjectHistoryStorageAdapter {
  load(): FeatureHistoryStoreData | null;
  save(data: FeatureHistoryStoreData): void;
}

export interface ObjectHistoryPermissionPolicy {
  /** When true, only admin/owner roles may force-revert conflicting external/other-user edits */
  restrictForceRevertToAdmin?: boolean;
  canRevert?: (context: {
    actor: ObjectHistoryActor;
    featureId: string;
    targetRevision: FeatureRevision;
    record: FeatureHistoryRecord;
    hasConflict: boolean;
    strategy: ConflictResolutionStrategy;
  }) => boolean | { allowed: boolean; reason?: string };
}

export interface RevertConflictInfo {
  detected: boolean;
  reason: string;
  currentHeadRevisionId: string;
  interveningRevisions: FeatureRevision[];
}

export interface RevertFeatureOptions {
  /** How to handle conflicts with external or other-user edits (default: 'abort') */
  onConflict?: ConflictResolutionStrategy;
  /** Optional optimistic concurrency head revision check */
  expectedHeadRevisionId?: string;
  /** Override acting user for this revert */
  actor?: ObjectHistoryActor;
}

export interface RevertFeatureResult {
  success: boolean;
  objectId: string;
  strategy: ConflictResolutionStrategy;
  feature?: Feature;
  revision?: FeatureRevision;
  conflict?: RevertConflictInfo;
  permissionDenied?: boolean;
  error?: string;
}

export interface ObjectHistoryChangeEvent {
  objectId: string;
  reason: "record" | "external_edit" | "revert" | "branch" | "import";
  revision?: FeatureRevision;
  record: FeatureHistoryRecord;
}
