import type {
  IControl,
  LngLat,
  Map as MapLibreMap,
  MapMouseEvent,
  GeoJSONSource,
} from "maplibre-gl";
import type {
  Feature,
  FeatureCollection,
  Polygon,
  LineString,
  Position,
  GeoJsonProperties,
} from "geojson";
import * as turf from "@turf/turf";
import type {
  GeoEditorOptions,
  GeoEditorPopup,
  GeoEditorOptionsRequired,
  GeoEditorState,
  DrawMode,
  EditMode,
  ToolMode,
  ToolHelpInfo,
  ToolShortcutMap,
  GeomanInstance,
  GeomanFeatureData,
  SplitResult,
  UnionResult,
  DifferenceResult,
  SimplifyResult,
  LassoResult,
  ScaleHandlePosition,
  GeoJsonLoadResult,
  GeoJsonSaveResult,
  Command,
  HistoryAdapter,
  HistoryChangeEvent,
  HistoryState,
  AttributeFieldDefinition,
  AttributeSchema,
  AttributeChangeEvent,
  SnapEvent,
  VectorLayerTarget,
  LayerTransferResult,
  EditableLayer,
  EditableLayerStyle,
  LayerSaveResult,
  LayerLockChangeEvent,
  SnapTargetType,
  SnapTargetConfig,
  SnapMatch,
  DistanceUnit,
  ExactDimensionTool,
  ExactDimensionValues,
  ExactDimensionApplyResult,
  LabelPlacementResult,
  FeatureRevisionSource,
  ObjectHistoryActor,
  FeatureRevision,
  FeatureHistoryRecord,
  FeatureHistoryStoreData,
  ObjectHistoryPermissionPolicy,
  RevertFeatureOptions,
  RevertFeatureResult,
  ObjectHistoryChangeEvent,
} from "./types";
import {
  ObjectHistoryStore,
  LocalStorageObjectHistoryAdapter,
  extractObjectId,
} from "./objectHistory";
import { computeLabelPlacements } from "./labelCollision";
import {
  DIMENSION_TOOL_FIELDS,
  buildExactDimensionFeature,
  deriveDimensionsFromPointer,
  fromMeters,
  getDefaultDimensionValues,
  isExactDimensionTool,
  toMeters,
  validateExactDimensions,
} from "./exactDimensions";
import {
  DEFAULT_SNAP_TARGETS,
  SNAP_TARGET_LABELS,
  findBestSnapTarget,
  attachSelectableSnapTargets,
  applySnapHelperTolerance,
  type SnapHelperLike,
} from "./snapTargets";
import {
  EditableLayerManager,
  GEOMETRY_MUTATING_EDIT_MODES,
  type CreateEditableLayerOptions,
} from "./editableLayers";
import {
  isFeatureCompatibleWithLayer,
  prepareFeatureForLayer,
} from "./layerClipboard";
import { observeSnapping } from "./snapEvents";
import { enhanceLineAndPolygonDrawing } from "./drawClosingAndSnapping";
import {
  TOOL_HELP_CATALOG,
  ToolShortcutManager,
  formatShortcutLabel,
  formatToolHoverTitle,
  shortcutFromKeyboardEvent,
} from "./toolHelpAndShortcuts";
import { HistoryManager } from "./HistoryManager";
import { resolveImportedCount, type GeomanImportResult } from "./importResult";
import {
  isPolygonFeature,
  propagateSharedVertexMoves,
  removePolygonOverlaps,
} from "./topology";
import {
  CreateFeatureCommand,
  EditFeatureCommand,
  DeleteFeatureCommand,
  CompositeCommand,
} from "./commands";
import type { CommandContext } from "./commands";
import {
  DEFAULT_OPTIONS,
  CSS_PREFIX,
  ADVANCED_EDIT_MODES,
  INTERNAL_IDS,
} from "./constants";
import {
  CopyFeature,
  SimplifyFeature,
  UnionFeature,
  DifferenceFeature,
  ScaleFeature,
  RotateFeature,
  LassoFeature,
  SplitFeature,
  FreehandFeature,
  DeleteRingFeature,
} from "../features";
import { getPolygonFeatures } from "../utils/selectionUtils";
import {
  findClosestFeatureAtPoint,
  getLatitudeAdjustedToleranceKm,
  type HitTestCandidate,
  type ScreenPoint,
} from "../utils/selectionHitTest";
import { isPolygon, isLine } from "../utils/geometryUtils";

/**
 * GeoEditor - Advanced geometry editing control for MapLibre GL
 * Extends the free Geoman control with advanced features
 */
export class GeoEditor implements IControl {
  private map!: MapLibreMap;
  private geoman: GeomanInstance | null = null;
  private observedSnappingHelper: unknown = null;
  private detachSnapObserver: (() => void) | null = null;
  private currentSnap: SnapEvent | null = null;
  private snapObserverRemoved = false;
  private container!: HTMLDivElement;
  private options: GeoEditorOptionsRequired;
  private state: GeoEditorState;

  // Feature handlers
  private copyFeature: CopyFeature;
  private simplifyFeature: SimplifyFeature;
  private unionFeature: UnionFeature;
  private differenceFeature: DifferenceFeature;
  private scaleFeature: ScaleFeature;
  private rotateFeature: RotateFeature;
  private lassoFeature: LassoFeature;
  private splitFeature: SplitFeature;
  private freehandFeature: FreehandFeature;
  private deleteRingFeature: DeleteRingFeature;

  // Event listeners
  private boundKeyHandler: ((e: KeyboardEvent) => void) | null = null;
  private boundClickHandler: ((e: MapMouseEvent) => void) | null = null;
  // Finish an in-progress polygon/line draw on double-click or right-click.
  private boundDrawFinishDblClick: ((e: MapMouseEvent) => void) | null = null;
  private boundDrawFinishContextMenu: ((e: MapMouseEvent) => void) | null =
    null;
  private boundScaleMouseDown: ((e: MapMouseEvent) => void) | null = null;
  private boundScaleMouseMove: ((e: MapMouseEvent) => void) | null = null;
  private boundScaleMouseUp: ((e: MapMouseEvent) => void) | null = null;
  // Open the numerical-rotation popup on double-click / right-click in rotate mode.
  private boundRotateDblClick: ((e: MapMouseEvent) => void) | null = null;
  private boundRotateContextMenu: ((e: MapMouseEvent) => void) | null = null;
  private boundFeatureContextMenu: ((e: MapMouseEvent) => void) | null = null;
  private boundContextMenuDismiss: ((e: MouseEvent) => void) | null = null;

  // Cross-layer vector transfer & clipboard state
  private vectorLayers = new Map<string, VectorLayerTarget>();
  private editableLayerManager: EditableLayerManager;
  private activeLayerId: string = "default";
  private clipboardSourceLayerId: string = "default";
  private clipboardMode: "copy" | "cut" = "copy";
  private contextMenuEl: HTMLDivElement | null = null;

  // Selection mode state
  private isSelectMode: boolean = false;
  private selectBoxZoomEnabled: boolean | null = null;
  private layerVisible: boolean = true;

  // Interactive selection mode for union/difference
  private pendingOperation: "union" | "difference" | null = null;

  // Snapping state (independent of other modes)
  private snappingEnabled: boolean = false;
  private snapTargets: SnapTargetConfig = { ...DEFAULT_SNAP_TARGETS };
  private snapTolerance: number = 15;
  private hasCustomSnapConfig: boolean = false;
  private detachSelectableSnap: (() => void) | null = null;
  private patchedSelectableSnapHelper: unknown = null;
  private currentSnapMatch: SnapMatch | null = null;
  private snapFeedbackEl: HTMLDivElement | null = null;
  private snapTargetsPanelEl: HTMLDivElement | null = null;
  private boundSnapPreviewMove: ((e: MapMouseEvent) => void) | null = null;
  private boundSnapPreviewLeave: (() => void) | null = null;

  // Exact dimensions input & live preview state (Issue #79)
  private exactDimensionUnit: DistanceUnit = "m";
  private exactDimensionAnchor: [number, number] | null = null;
  private exactDimensionValues: ExactDimensionValues = {};
  private exactDimensionPreviewFeature: Feature | null = null;
  private dimensionsPanelEl: HTMLDivElement | null = null;
  private boundDimensionsClick: ((e: MapMouseEvent) => void) | null = null;
  private boundDimensionsMove: ((e: MapMouseEvent) => void) | null = null;

  // Optional label collision avoidance state (Issue #81)
  private labelCollisionEnabled: boolean = false;
  private manualLabelOffsets = new Map<string, [number, number] | null>();
  private lastLabelLayout: LabelPlacementResult | null = null;
  private labelOverlayEl: HTMLDivElement | null = null;
  private boundLabelMapMove: (() => void) | null = null;
  private activeLabelDragCleanup: (() => void) | null = null;
  private suppressedNativeLabelLayers = new Map<string, unknown>();

  // Persistent per-object editing history (Issue #78)
  private objectHistoryStore: ObjectHistoryStore;
  private objectHistoryPanelEl: HTMLDivElement | null = null;
  private lastObjectHistoryConflict: {
    objectId: string;
    targetVersion: number;
    reason: string;
    permissionDenied?: boolean;
  } | null = null;
  // The snapping helper change Geoman is still running, and whether snapping
  // was re-applied while it ran (see applyGeomanSnappingMode).
  private snappingModeChange: Promise<void> | null = null;
  private snappingModeChangeQueued: boolean = false;
  // Geoman modes a teardown is still ending, by "type__mode" key, so an
  // overlapping teardown waits for them instead of ending them again (see
  // disableGeomanModes).
  private endingGeomanModes = new Map<string, Promise<void>>();
  // Topology state (boundary reuse + shared-node editing)
  private topologyEnabled: boolean = false;
  // Prevent geometry updates made by topology handling from being reprocessed.
  private applyingTopology: boolean = false;

  // Monotonic token identifying the most recent enableDrawMode() or
  // enableEditMode() request. Each request, and each disableAllModes() call,
  // bumps it so a tool armed after an async teardown can bail if a newer
  // selection has since superseded it or the tools were turned off (see
  // enableDrawMode).
  private toolRequestId: number = 0;

  // Last known feature operations
  private lastCreatedFeature: Feature | null = null;
  private lastEditedFeature: Feature | null = null;
  private lastDeletedFeature: Feature | null = null;
  private lastDeletedFeatureId: string | null = null;

  // Scale mode state
  private isScaling: boolean = false;
  private scaleTargetFeature: Feature | null = null;
  private scaleTargetGeomanData: GeomanFeatureData | null = null;
  private scaleStartFeature: Feature | null = null;
  private scaleDragPanEnabled: boolean | null = null;

  // Multi-drag mode state
  private isMultiDragging: boolean = false;
  private multiDragStartPoint: [number, number] | null = null;
  private multiDragOriginalFeatures: Feature[] = [];
  private multiDragGeomanData: (GeomanFeatureData | null)[] = [];
  private multiDragPanEnabled: boolean | null = null;
  private boundMultiDragMouseDown: ((e: MapMouseEvent) => void) | null = null;
  private boundMultiDragMouseMove: ((e: MapMouseEvent) => void) | null = null;
  private boundMultiDragMouseUp: ((e: MapMouseEvent) => void) | null = null;

  // Toolbar element reference
  private toolbar: HTMLDivElement | null = null;

  // Hidden file input for file dialog
  private fileInput: HTMLInputElement | null = null;

  // Feature properties popup (built by `options.createPopup`)
  private propertiesPopup: GeoEditorPopup | null = null;

  // Numerical-rotation popup (built by `options.createPopup`)
  private rotatePopup: GeoEditorPopup | null = null;

  // History management (undo/redo)
  private historyManager: HistoryManager | null = null;
  private historyAdapter: HistoryAdapter | null = null;
  private unsubscribeHistoryAdapter: (() => void) | null = null;
  private isExecutingExternalHistory: boolean = false;
  private historyRevision: number = 0;
  // Feature geometry as it was when the pointer went down, keyed by Geoman
  // id, and the edits Geoman has started but not finished.
  private editBaseline = new Map<string, Feature>();
  private pendingEdits = new Map<string, Feature>();
  private boundEditBaselineHandler: (() => void) | null = null;
  private isPerformingCompositeOperation: boolean = false;
  private geomanGeneration: number = 0;
  private pendingHistoryImports: number = 0;
  private suppressedCreateSignatures = new Map<string, number>();

  // Attribute editing panel
  private attributePanel: HTMLDivElement | null = null;
  private attributePanelVisible: boolean = false;
  // Tool help & shortcuts manager + panel
  private shortcutManager: ToolShortcutManager;
  private helpPanel: HTMLDivElement | null = null;
  private recordingShortcutFor: ToolMode | null = null;
  private currentEditingFeature: Feature | null = null;
  private currentEditingGeomanData: GeomanFeatureData | null = null;
  private isNewFeature: boolean = false;
  private originalProperties: Record<string, unknown> | null = null;

  // Style data listener for modifying Geoman's vertex markers
  private boundStyleDataHandler: (() => void) | null = null;

  // Event handlers for on()/off() API
  private _eventHandlers: globalThis.Map<
    string,
    Set<(data?: unknown) => void>
  > = new globalThis.Map();

  constructor(options: GeoEditorOptions = {}) {
    this.options = { ...DEFAULT_OPTIONS, ...options };

    this.state = {
      activeDrawMode: null,
      activeEditMode: null,
      selectedFeatures: [],
      isDrawing: false,
      isEditing: false,
      clipboard: [],
      collapsed: this.options.collapsed,
    };

    // Initialize snapping from options
    this.snappingEnabled = this.options.snappingEnabled;
    this.snapTargets = {
      ...DEFAULT_SNAP_TARGETS,
      ...(options.snapTargets ?? {}),
    };
    this.snapTolerance =
      typeof options.snapTolerance === "number" && options.snapTolerance > 0
        ? options.snapTolerance
        : this.options.snapTolerance;
    this.hasCustomSnapConfig =
      options.snapTargets !== undefined || options.snapTolerance !== undefined;
    this.exactDimensionUnit = this.options.exactDimensionUnit || "m";
    this.labelCollisionEnabled = Boolean(this.options.labelCollisionAvoidance);
    this.objectHistoryStore = new ObjectHistoryStore({
      actor: this.options.objectHistoryActor,
      permissionPolicy: this.options.objectHistoryPermissionPolicy,
      storageAdapter:
        this.options.objectHistoryStorageAdapter ??
        (this.options.objectHistoryStorageKey
          ? new LocalStorageObjectHistoryAdapter(
              this.options.objectHistoryStorageKey,
            )
          : undefined),
    });
    this.topologyEnabled = this.options.topologyEnabled;

    // Initialize vector layer targets for cross-layer copy/cut/paste/move
    this.activeLayerId = this.options.activeLayerId || "default";
    this.editableLayerManager = new EditableLayerManager(
      this.options.editableLayers,
    );
    if (!this.editableLayerManager.hasLayer(this.activeLayerId)) {
      this.editableLayerManager.createLayer({
        id: this.activeLayerId,
        name:
          this.activeLayerId === "default"
            ? "Drawn Features"
            : this.activeLayerId,
        kind: "vector",
      });
    }
    if (this.options.locked) {
      this.editableLayerManager.setLocked(this.activeLayerId, true);
    }
    if (this.options.vectorLayers) {
      for (const layer of this.options.vectorLayers) {
        this.vectorLayers.set(layer.id, layer);
        if (!this.editableLayerManager.hasLayer(layer.id)) {
          this.editableLayerManager.createLayer({
            id: layer.id,
            name: layer.name,
            kind: "vector",
            locked: layer.locked ?? false,
          });
        } else if (layer.locked !== undefined) {
          this.editableLayerManager.setLocked(layer.id, layer.locked);
        }
      }
    }

    // Initialize customizable tool shortcuts
    this.shortcutManager = new ToolShortcutManager(
      this.options.toolShortcuts,
      this.options.shortcutStorageKey ?? null,
    );

    // Initialize feature handlers
    this.copyFeature = new CopyFeature();
    this.simplifyFeature = new SimplifyFeature({
      tolerance: this.options.simplifyTolerance,
    });
    this.unionFeature = new UnionFeature();
    this.differenceFeature = new DifferenceFeature();
    this.scaleFeature = new ScaleFeature();
    this.rotateFeature = new RotateFeature();
    this.lassoFeature = new LassoFeature();
    this.splitFeature = new SplitFeature();
    this.freehandFeature = new FreehandFeature();
    this.deleteRingFeature = new DeleteRingFeature();

    // Initialize history management (shared adapter or internal HistoryManager)
    if (this.options.historyAdapter) {
      this.setHistoryAdapter(this.options.historyAdapter);
    } else if (this.options.enableHistory !== false) {
      this.historyManager = new HistoryManager(
        this.options.maxHistorySize,
        (canUndo, canRedo) => {
          this.updateHistoryButtonStates(canUndo, canRedo);
          this.options.onHistoryChange?.(canUndo, canRedo);
        },
      );
    }
  }

  /**
   * Called when the control is added to the map
   */
  onAdd(map: MapLibreMap): HTMLElement {
    this.snapObserverRemoved = false;
    this.map = map;

    // Initialize feature handlers with map
    this.scaleFeature.init(map);
    this.lassoFeature.init(map);
    this.splitFeature.init(map);
    this.freehandFeature.init(map);

    // Create container
    this.container = document.createElement("div");
    this.container.className = `maplibregl-ctrl maplibregl-ctrl-group ${CSS_PREFIX}-control`;

    // Create toolbar
    this.createToolbar();

    // Setup file input for file dialog
    this.setupFileInput();

    // Setup keyboard shortcuts
    this.setupKeyboardShortcuts();

    // Setup selection handler
    this.setupSelectionHandler();
    this.setupScaleHandler();
    this.setupRotateHandler();
    this.setupMultiDragHandler();
    this.setupEditBaselineHandler();
    this.setupDrawFinishHandlers();
    this.setupContextMenuHandler();
    this.setupSnapFeedbackHandler();
    this.setupDimensionsPointerSync();
    this.setupLabelCollisionHandler();

    // Setup styledata listener to modify Geoman's vertex markers when layers change
    this.setupVertexMarkerStyleListener();

    // Setup geoman event listener if geoman is available
    this.setupGeomanEvents();

    // Create attribute editing panel if enabled
    if (this.options.enableAttributeEditing) {
      this.createAttributePanel();
    }

    // Auto-initialize Geoman if not already set
    if (!this.geoman) {
      this._autoInitGeoman();
    }

    return this.container;
  }

  /**
   * Called when the control is removed from the map
   */
  onRemove(): void {
    this.snapObserverRemoved = true;
    this.clearSnapObserver();
    this.clearSelectableSnapPatch();
    this.removeSnapFeedbackHandler();
    this.closeSnapTargetsPanel();
    this.removeDimensionsPointerSync();
    this.closeDimensionsPanel();
    this.clearExactDimensionsPreview();
    this.removeLabelCollisionHandler();
    this.closeObjectHistoryPanel();
    this.unsubscribeHistoryAdapter?.();
    this.unsubscribeHistoryAdapter = null;
    this.removeKeyboardShortcuts();
    this.removeSelectionHandler();
    this.removeScaleHandler();
    this.removeRotateHandler();
    this.removeMultiDragHandler();
    this.removeEditBaselineHandler();
    this.removeDrawFinishHandlers();
    this.removeContextMenuHandler();
    this.closeContextMenu();
    this.removeVertexMarkerStyleListener();
    this.clearSelection();
    this.removeSelectionHighlight();
    this.disableAllModes();

    // Cleanup popup and attribute panel
    this.hideFeaturePropertiesPopup();
    this.closeRotatePopup();
    this.closeHelpPanel();
    this.hideAttributePanel();
    this.removeAttributePanel();

    // Cleanup feature handlers
    this.scaleFeature.destroy();
    this.lassoFeature.destroy();
    this.splitFeature.destroy();
    this.freehandFeature.destroy();

    // Cleanup file input
    if (this.fileInput && this.fileInput.parentNode) {
      this.fileInput.parentNode.removeChild(this.fileInput);
      this.fileInput = null;
    }

    if (this.container.parentNode) {
      this.container.parentNode.removeChild(this.container);
    }

    // @ts-expect-error - cleanup
    this.map = undefined;
  }

  /**
   * Set the Geoman instance for integration
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  setGeoman(geoman: any): void {
    if (this.geoman === geoman) return;
    this.clearSnapObserver();
    this.geoman = geoman;
    // A snapping change or teardown still running on the previous Geoman must
    // not hold this one up.
    this.snappingModeChange = null;
    this.snappingModeChangeQueued = false;
    this.endingGeomanModes = new Map();
    this.geomanGeneration++;
    this.pendingHistoryImports = 0;
    this.suppressedCreateSignatures.clear();
    this.setupGeomanEvents();
    this.applySnappingState();

    // Hide geoman control if option is set
    if (this.options.hideGeomanControl) {
      this.hideGeomanControl();
    }

    // Invalidate cached label layout and recompute against the newly attached feature store
    this.lastLabelLayout = null;
    this.refreshLabelLayoutIfActive();
  }

  /**
   * Auto-initialize Geoman via dynamic import if available.
   * This allows the GeoEditor to work without manual setGeoman() calls
   * as long as @geoman-io/maplibre-geoman-free is installed.
   */
  private _autoInitGeoman(): void {
    import("@geoman-io/maplibre-geoman-free")
      .then(({ Geoman }) => {
        if (this.map && !this.geoman) {
          const geoman = new Geoman(this.map);
          // Prevent Geoman from adding its default controls to the map
          // (GeoEditor provides its own toolbar). The addControls() method
          // is called asynchronously from Geoman's init(), so overriding
          // it before the async chain resolves is safe.
          geoman.addControls = async () => {};
          // Also override removeControls to a no-op since addControls was
          // never called — calling removeControls would try to detach events
          // that were never attached, causing console warnings.
          geoman.removeControls = async () => {};
          this.setGeoman(geoman);
        }
      })
      .catch(() => {
        // @geoman-io/maplibre-geoman-free not available
        // User must call setGeoman() manually
      });
  }

  /**
   * Hide the geoman control toolbar
   */
  private hideGeomanControl(): void {
    // Use geoman's removeControls method if available
    if (this.geoman) {
      try {
        this.geoman.removeControls();
      } catch {
        // Fallback: hide via CSS with multiple possible selectors
        const selectors = [
          ".maplibregl-ctrl.geoman-controls",
          ".gm-control",
          ".maplibregl-ctrl-group.geoman",
          '[class*="geoman"]',
        ];
        selectors.forEach((selector) => {
          const elements = document.querySelectorAll(selector);
          elements.forEach((el) => {
            // Don't hide our own control
            if (!el.classList.contains("geo-editor-control")) {
              (el as HTMLElement).style.display = "none";
            }
          });
        });
      }
    }
  }

  /**
   * Setup click handler for feature selection
   */
  private setupSelectionHandler(): void {
    this.boundClickHandler = (e: MapMouseEvent) => {
      if (this.state.activeEditMode === "delete_ring") {
        this.deleteRingAt(e.lngLat);
        return;
      }
      // Handle both select mode and pending operation mode (union/difference)
      if (!this.isSelectMode && !this.pendingOperation) {
        return;
      }
      if (!this.geoman || !this.layerVisible || this.state.collapsed || this.areGeomanLayersHidden()) {
        return;
      }

      // Find the clicked feature. Screen-space hit testing gives thin lines
      // and points a generous pixel tolerance and prevents enclosing polygons
      // from masking thin lines drawn on top of them.
      const pointHit = this.findFeatureAtPoint(
        e.lngLat.lng,
        e.lngLat.lat,
        e.point,
      );
      const geomanHit = this.findFeatureByMouseEvent(e);
      const isPointOrLine = (f: Feature | undefined): boolean =>
        f?.geometry?.type === "Point" ||
        f?.geometry?.type === "MultiPoint" ||
        f?.geometry?.type === "LineString" ||
        f?.geometry?.type === "MultiLineString";
      const result =
        pointHit && isPointOrLine(pointHit.feature)
          ? pointHit
          : geomanHit || pointHit;

      if (result) {
        const { feature, geomanData } = result;
        // For union/difference mode, always add to selection (multi-select)
        if (this.pendingOperation) {
          // Only add polygons for union/difference
          if (
            feature.geometry.type === "Polygon" ||
            feature.geometry.type === "MultiPolygon"
          ) {
            this.addToSelection(feature, geomanData);
          }
          // Silently ignore non-polygon clicks in union/difference mode
        } else if (e.originalEvent.shiftKey) {
          this.toggleFeatureSelection(feature, geomanData);
        } else {
          this.selectFeatures([feature], [geomanData]);
        }
      } else if (!e.originalEvent.shiftKey && !this.pendingOperation) {
        this.clearSelection();
      }
    };

    this.map.on("click", this.boundClickHandler);
  }

  /**
   * Get the selection hit-test tolerance in pixels.
   */
  getSelectionTolerance(): number {
    return this.options.selectionTolerance;
  }

  /**
   * Update the selection hit-test tolerance in pixels.
   */
  setSelectionTolerance(pixels: number): void {
    if (Number.isFinite(pixels) && pixels > 0) {
      this.options.selectionTolerance = pixels;
    }
  }

  /**
   * Check whether the editor's feature layer is currently visible.
   */
  isLayerVisible(): boolean {
    return this.layerVisible && !this.areGeomanLayersHidden();
  }

  /**
   * Notify GeoEditor when its backing feature layer is shown or hidden.
   * Hiding clears any active selection and deactivates editing modes so
   * hidden features cannot remain selected or editable.
   */
  setLayerVisibility(visible: boolean): void {
    this.layerVisible = visible;
    this.editableLayerManager.setVisibility(this.activeLayerId, visible);
    this.setSelectionHighlightVisibility(visible);
    this.syncLabelOverlayWithLayerVisibility();
    if (!visible) {
      if (this.state.selectedFeatures.length > 0) {
        this.clearSelection();
      }
      if (
        this.state.activeDrawMode ||
        this.state.activeEditMode ||
        this.isSelectMode ||
        this.pendingOperation
      ) {
        void this.disableAllModes();
      }
    }
  }

  /**
   * Inspect MapLibre style layers to detect when all Geoman-managed feature
   * layers have been hidden externally (e.g. via `map.setLayoutProperty`).
   */
  private areGeomanLayersHidden(): boolean {
    if (!this.map || typeof this.map.getStyle !== "function") {
      return false;
    }
    try {
      const style = this.map.getStyle();
      const layers = style?.layers;
      if (!Array.isArray(layers) || layers.length === 0) {
        return false;
      }
      const geomanLayers = layers.filter((layer) => {
        const source = (layer as { source?: unknown }).source;
        return (
          typeof source === "string" &&
          (source.startsWith("geoman") || source.startsWith("gm_")) &&
          !source.includes("temporary") &&
          !source.includes("tmp")
        );
      });
      if (geomanLayers.length === 0) {
        return false;
      }
      return geomanLayers.every((layer) => {
        const layoutVis = (layer as { layout?: { visibility?: string } }).layout
          ?.visibility;
        if (layoutVis === "none") return true;
        if (typeof this.map.getLayoutProperty === "function") {
          try {
            return this.map.getLayoutProperty(layer.id, "visibility") === "none";
          } catch {
            return false;
          }
        }
        return false;
      });
    } catch {
      return false;
    }
  }

  private setSelectionHighlightVisibility(visible: boolean): void {
    if (!this.map || typeof this.map.getLayer !== "function") return;
    const vis = visible ? "visible" : "none";
    for (const layerId of [
      INTERNAL_IDS.SELECTION_FILL_LAYER,
      INTERNAL_IDS.SELECTION_LINE_LAYER,
      INTERNAL_IDS.SELECTION_CIRCLE_LAYER,
    ]) {
      try {
        if (this.map.getLayer(layerId)) {
          this.map.setLayoutProperty(layerId, "visibility", vis);
        }
      } catch {
        // Ignore missing/removed layers
      }
    }
  }

  private removeSelectionHighlight(): void {
    if (!this.map) return;
    for (const layerId of [
      INTERNAL_IDS.SELECTION_CIRCLE_LAYER,
      INTERNAL_IDS.SELECTION_LINE_LAYER,
      INTERNAL_IDS.SELECTION_FILL_LAYER,
    ]) {
      try {
        if (typeof this.map.getLayer === "function" && this.map.getLayer(layerId)) {
          this.map.removeLayer(layerId);
        }
      } catch {
        // Ignore cleanup errors
      }
    }
    try {
      if (
        typeof this.map.getSource === "function" &&
        this.map.getSource(INTERNAL_IDS.SELECTION_SOURCE)
      ) {
        this.map.removeSource(INTERNAL_IDS.SELECTION_SOURCE);
      }
    } catch {
      // Ignore cleanup errors
    }
  }

  private syncSelectionWithLayerVisibility(): void {
    const hidden = !this.layerVisible || this.areGeomanLayersHidden();
    this.setSelectionHighlightVisibility(!hidden);
    this.syncLabelOverlayWithLayerVisibility();
    if (hidden) {
      if (this.state.selectedFeatures.length > 0) {
        this.clearSelection();
      }
      if (
        this.state.activeDrawMode ||
        this.state.activeEditMode ||
        this.isSelectMode ||
        this.pendingOperation
      ) {
        void this.disableAllModes();
      }
    }
  }

  /**
   * Calculate click tolerance in kilometers based on current zoom level and latitude.
   */
  private getClickToleranceKm(lat: number = 0): number {
    const zoom =
      typeof this.map?.getZoom === "function" ? this.map.getZoom() : 12;
    return getLatitudeAdjustedToleranceKm(
      zoom,
      lat,
      this.options.selectionTolerance,
    );
  }

  /**
   * Find a feature at a given point using screen-space pixel tolerance (with
   * latitude-adjusted geographic fallback when map projection is unavailable).
   */
  private findFeatureAtPoint(
    lng: number,
    lat: number,
    clickPoint?: ScreenPoint,
  ): { feature: Feature; geomanData: GeomanFeatureData } | null {
    if (!this.geoman) {
      return null;
    }

    const candidates: HitTestCandidate<GeomanFeatureData>[] = [];

    try {
      this.geoman.features.forEach((fd) => {
        if (!fd || fd.temporary) return;
        const feature = this.getGeomanFeature(fd);
        if (!feature || !feature.geometry) return;
        candidates.push({ feature, data: fd });
      });
    } catch {
      try {
        const fc = this.geoman.features.getAll();
        const features = (fc.features || []).filter((f) => f && f.geometry);
        for (const feature of features) {
          const fd = this.findGeomanDataForFeature(feature);
          if (fd) {
            candidates.push({ feature, data: fd });
          }
        }
      } catch {
        return null;
      }
    }

    if (candidates.length === 0) {
      return null;
    }

    const hasProject = typeof this.map?.project === "function";
    const project = hasProject
      ? (lngLat: [number, number]): ScreenPoint => {
          const projected = this.map.project(lngLat);
          return { x: projected.x, y: projected.y };
        }
      : undefined;
    const clickPointPx =
      clickPoint ?? (project ? project([lng, lat]) : undefined);

    const best = findClosestFeatureAtPoint(candidates, [lng, lat], {
      tolerancePx: this.options.selectionTolerance,
      toleranceKm: this.getClickToleranceKm(lat),
      clickPointPx,
      project,
    });

    return best ? { feature: best.feature, geomanData: best.data } : null;
  }

  /**
   * Find a feature at the mouse event using Geoman's hit test
   */
  private findFeatureByMouseEvent(
    e: MapMouseEvent,
  ): { feature: Feature; geomanData: GeomanFeatureData } | null {
    if (!this.geoman || !e.originalEvent) {
      return null;
    }

    try {
      const geomanData = this.geoman.features.getFeatureByMouseEvent({
        event: e,
      });
      const feature = this.getGeomanFeature(geomanData);

      if (feature && geomanData) {
        return { feature, geomanData };
      }
    } catch {
      // Fall back to turf-based hit testing
    }

    return null;
  }

  /**
   * Find geoman data for a feature by searching
   */
  private findGeomanDataForFeature(
    targetFeature: Feature,
  ): GeomanFeatureData | null {
    if (!this.geoman) return null;

    let foundData: GeomanFeatureData | null = null;
    const targetId = this.getGeomanIdFromFeature(targetFeature);

    try {
      this.geoman.features.forEach((fd) => {
        if (foundData) return;

        const feature = this.getGeomanFeature(fd);
        if (!feature) return;

        // Match by ID or by geometry
        if (
          (targetId && String(feature.id) === targetId) ||
          (targetId && this.getGeomanIdFromFeature(feature) === targetId)
        ) {
          foundData = fd;
        } else if (
          JSON.stringify(feature.geometry) ===
          JSON.stringify(targetFeature.geometry)
        ) {
          foundData = fd;
        }
      });
    } catch {
      // forEach not available
    }

    return foundData;
  }

  private getGeomanIdFromFeature(feature: Feature): string | null {
    const props = feature.properties as
      | { __gm_id?: string | number; id?: string | number }
      | undefined;
    const raw = feature.id ?? props?.__gm_id ?? props?.id;
    return raw !== undefined && raw !== null ? String(raw) : null;
  }

  private getGeomanFeature(
    geomanData?: GeomanFeatureData | null,
  ): Feature | null {
    if (!geomanData) return null;

    if (typeof geomanData.getGeoJson === "function") {
      try {
        return geomanData.getGeoJson();
      } catch {
        return null;
      }
    }

    return geomanData.geoJson ?? null;
  }

  /**
   * Remove selection handler
   */
  private removeSelectionHandler(): void {
    if (this.boundClickHandler) {
      this.map.off("click", this.boundClickHandler);
      this.boundClickHandler = null;
    }
  }

  /**
   * Setup mouse handlers for scale mode
   */
  private setupScaleHandler(): void {
    this.boundScaleMouseDown = (e: MapMouseEvent) => {
      if (this.state.activeEditMode !== "scale") {
        return;
      }

      const handle = this.getScaleHandleFromEvent(e);
      if (!handle || !this.scaleTargetFeature || !this.scaleTargetGeomanData) {
        return;
      }

      e.preventDefault();
      this.isScaling = true;
      this.scaleStartFeature = this.scaleTargetFeature;
      this.disableScaleDragPan();
      this.scaleFeature.startScale(
        this.scaleTargetFeature,
        handle,
        [e.lngLat.lng, e.lngLat.lat],
        (scaled, factor) => {
          this.applyScaledFeature(scaled);
          this.emitEvent("gm:scale", { feature: scaled, scaleFactor: factor });
        },
      );
      this.emitEvent("gm:scalestart", { feature: this.scaleTargetFeature });
    };

    this.boundScaleMouseMove = (e: MapMouseEvent) => {
      if (!this.isScaling) {
        return;
      }

      const scaled = this.scaleFeature.updateScale([
        e.lngLat.lng,
        e.lngLat.lat,
      ]);
      if (scaled) {
        this.applyScaledFeature(scaled);
      }
    };

    this.boundScaleMouseUp = () => {
      if (!this.isScaling) {
        return;
      }

      this.isScaling = false;
      const result = this.scaleFeature.endScale();
      this.restoreScaleDragPan();

      if (result) {
        this.applyScaledFeature(result.feature);
        if (this.scaleStartFeature) {
          this.options.onFeatureEdit?.(result.feature, this.scaleStartFeature);
        }
        this.lastEditedFeature = result.feature;
        this.logSelectedFeatureCollection("edited", result.feature);
        this.scaleFeature.showHandlesForFeature(result.feature);
        this.bringScaleHandlesToFront();
        this.emitEvent("gm:scaleend", {
          feature: result.feature,
          scaleFactor: result.factor,
        });
      }

      this.scaleStartFeature = null;
    };

    this.map.on("mousedown", this.boundScaleMouseDown);
    this.map.on("mousemove", this.boundScaleMouseMove);
    this.map.on("mouseup", this.boundScaleMouseUp);
  }

  /**
   * Remove scale handlers
   */
  private removeScaleHandler(): void {
    if (this.boundScaleMouseDown) {
      this.map.off("mousedown", this.boundScaleMouseDown);
      this.boundScaleMouseDown = null;
    }
    if (this.boundScaleMouseMove) {
      this.map.off("mousemove", this.boundScaleMouseMove);
      this.boundScaleMouseMove = null;
    }
    if (this.boundScaleMouseUp) {
      this.map.off("mouseup", this.boundScaleMouseUp);
      this.boundScaleMouseUp = null;
    }
  }

  // ============================================================================
  // Numerical rotation (precise angle input)
  // ============================================================================

  /**
   * Attach the double-click / right-click listeners that open a numerical
   * rotation popup while the Rotate tool is active.
   *
   * Geoman's rotate mode is drag-only and cannot reproduce an exact angle. This
   * adds a precise option without removing the drag interaction: double-clicking
   * (or right-clicking) a feature opens a small popup near the cursor where the
   * user types an exact angle in degrees and picks a pivot.
   */
  private setupRotateHandler(): void {
    if (!this.map) return;

    const handler = (e: MapMouseEvent): void => {
      if (this.state.activeEditMode !== "rotate") return;

      const found =
        this.findFeatureByMouseEvent(e) ??
        this.findFeatureAtPoint(e.lngLat.lng, e.lngLat.lat);
      if (!found) return;

      // Stop the gesture's default map action (double-click zoom / context menu).
      e.preventDefault();
      this.openRotatePopup(e.lngLat, found.feature, found.geomanData);
    };

    this.boundRotateDblClick = handler;
    this.boundRotateContextMenu = handler;
    this.map.on("dblclick", this.boundRotateDblClick);
    this.map.on("contextmenu", this.boundRotateContextMenu);
  }

  /**
   * Remove the numerical-rotation listeners and close any open popup.
   */
  private removeRotateHandler(): void {
    if (!this.map) return;
    if (this.boundRotateDblClick) {
      this.map.off("dblclick", this.boundRotateDblClick);
      this.boundRotateDblClick = null;
    }
    if (this.boundRotateContextMenu) {
      this.map.off("contextmenu", this.boundRotateContextMenu);
      this.boundRotateContextMenu = null;
    }
    this.closeRotatePopup();
  }

  /**
   * Open the numerical-rotation popup near the cursor for a feature.
   *
   * @param lngLat - Where the popup anchors (the click location).
   * @param feature - The feature to rotate.
   * @param geomanData - The Geoman record backing the feature, used to commit
   *   the rotated geometry.
   */
  private openRotatePopup(
    lngLat: LngLat,
    feature: Feature,
    geomanData: GeomanFeatureData,
  ): void {
    this.closeRotatePopup();

    const pivots = this.rotateFeature.getPivotOptions(feature);

    const form = document.createElement("div");
    form.className = `${CSS_PREFIX}-rotate-popup-form`;

    const title = document.createElement("div");
    title.className = `${CSS_PREFIX}-rotate-popup-title`;
    title.textContent = "Rotate by angle";
    form.appendChild(title);

    // Angle input row
    const angleRow = document.createElement("label");
    angleRow.className = `${CSS_PREFIX}-rotate-popup-row`;
    const angleLabel = document.createElement("span");
    angleLabel.textContent = "Angle (°)";
    const angleInput = document.createElement("input");
    angleInput.type = "number";
    angleInput.step = "any";
    angleInput.value = "0";
    angleInput.className = `${CSS_PREFIX}-rotate-popup-input`;
    angleRow.appendChild(angleLabel);
    angleRow.appendChild(angleInput);
    form.appendChild(angleRow);

    // Pivot selector row
    const pivotRow = document.createElement("label");
    pivotRow.className = `${CSS_PREFIX}-rotate-popup-row`;
    const pivotLabel = document.createElement("span");
    pivotLabel.textContent = "Pivot";
    const pivotSelect = document.createElement("select");
    pivotSelect.className = `${CSS_PREFIX}-rotate-popup-select`;
    for (const pivot of pivots) {
      const opt = document.createElement("option");
      opt.value = pivot.id;
      opt.textContent = pivot.label;
      pivotSelect.appendChild(opt);
    }
    pivotRow.appendChild(pivotLabel);
    pivotRow.appendChild(pivotSelect);
    form.appendChild(pivotRow);

    // Buttons row
    const buttons = document.createElement("div");
    buttons.className = `${CSS_PREFIX}-rotate-popup-buttons`;
    const applyBtn = document.createElement("button");
    applyBtn.type = "button";
    applyBtn.textContent = "Apply";
    applyBtn.className = `${CSS_PREFIX}-rotate-popup-apply`;
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.textContent = "Cancel";
    cancelBtn.className = `${CSS_PREFIX}-rotate-popup-cancel`;
    buttons.appendChild(cancelBtn);
    buttons.appendChild(applyBtn);
    form.appendChild(buttons);

    const apply = (): void => {
      const angle = parseFloat(angleInput.value);
      if (!Number.isFinite(angle)) {
        angleInput.focus();
        return;
      }
      const pivot = pivots.find((p) => p.id === pivotSelect.value);
      this.applyNumericalRotation(
        feature,
        geomanData,
        angle,
        pivot?.coordinates,
      );
      this.closeRotatePopup();
    };

    applyBtn.addEventListener("click", apply);
    cancelBtn.addEventListener("click", () => this.closeRotatePopup());

    // Keep keystrokes inside the form so map keyboard shortcuts don't fire, and
    // wire Enter to apply / Escape to cancel.
    form.addEventListener("keydown", (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        apply();
      } else if (e.key === "Escape") {
        e.preventDefault();
        this.closeRotatePopup();
      }
    });

    this.rotatePopup = this.options
      .createPopup({
        maxWidth: "240px",
        closeButton: false,
        closeOnClick: false,
        className: `${CSS_PREFIX}-rotate-popup`,
      })
      .setLngLat(lngLat)
      .setDOMContent(form)
      .addTo(this.map);

    // Focus and select the angle input for immediate typing.
    angleInput.focus();
    angleInput.select();
  }

  /**
   * Apply a numerical rotation to a feature, commit it to Geoman, and record
   * the edit in history.
   */
  private applyNumericalRotation(
    feature: Feature,
    geomanData: GeomanFeatureData,
    angle: number,
    pivot?: Position,
  ): void {
    if (angle === 0) {
      return;
    }

    const original = this.getGeomanFeature(geomanData) ?? feature;
    const rotated = this.rotateFeature.rotate(original, angle, pivot);

    if (geomanData.updateGeometry) {
      geomanData.updateGeometry(rotated.geometry);
    } else if (geomanData.updateGeoJsonGeometry) {
      geomanData.updateGeoJsonGeometry(rotated.geometry);
    }

    // Keep the selection in sync if the rotated feature is the selected one.
    if (this.state.selectedFeatures.length > 0) {
      const current = this.state.selectedFeatures[0];
      const currentId = this.getGeomanIdFromFeature(current.feature);
      const rotatedId = String(geomanData.id ?? rotated.id ?? currentId ?? "");
      if (!currentId || currentId === rotatedId) {
        this.state.selectedFeatures[0] = {
          ...current,
          id: rotatedId || current.id,
          feature: rotated,
          geomanData,
        };
      }
    }
    this.updateSelectionHighlight();

    this.recordEditOperation(original, rotated);
    this.options.onFeatureEdit?.(rotated, original);
    this.lastEditedFeature = rotated;
    this.emitEvent("gm:rotate", { feature: rotated, angle });
  }

  /**
   * Close and dispose the numerical-rotation popup.
   */
  private closeRotatePopup(): void {
    if (this.rotatePopup) {
      this.rotatePopup.remove();
      this.rotatePopup = null;
    }
  }

  /**
   * Setup mouse handlers for multi-drag when multiple features are selected
   */
  private setupMultiDragHandler(): void {
    this.boundMultiDragMouseDown = (e: MapMouseEvent) => {
      if (this.state.activeEditMode !== "drag") {
        return;
      }
      if (this.state.selectedFeatures.length < 2) {
        return;
      }

      const hit =
        this.findFeatureByMouseEvent(e) ||
        this.findFeatureAtPoint(e.lngLat.lng, e.lngLat.lat);
      if (!hit) {
        return;
      }

      const hitId = this.getGeomanIdFromFeature(hit.feature);
      const isSelected = this.state.selectedFeatures.some(
        (s) => this.getGeomanIdFromFeature(s.feature) === hitId,
      );
      if (!isSelected) {
        return;
      }

      e.preventDefault();
      this.isMultiDragging = true;
      this.multiDragStartPoint = [e.lngLat.lng, e.lngLat.lat];
      this.multiDragOriginalFeatures = this.state.selectedFeatures.map((s) =>
        turf.clone(s.feature),
      );
      this.multiDragGeomanData = this.state.selectedFeatures.map(
        (s) => s.geomanData ?? this.findGeomanDataForFeature(s.feature),
      );

      this.disableMultiDragPan();
    };

    this.boundMultiDragMouseMove = (e: MapMouseEvent) => {
      if (!this.isMultiDragging || !this.multiDragStartPoint) {
        return;
      }

      const start = this.multiDragStartPoint;
      const current: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      const distance = turf.distance(turf.point(start), turf.point(current), {
        units: "kilometers",
      });
      const bearing = turf.bearing(turf.point(start), turf.point(current));

      const updated: Feature[] = [];
      this.multiDragOriginalFeatures.forEach((feature, index) => {
        const moved = turf.transformTranslate(feature, distance, bearing, {
          units: "kilometers",
        });
        const geomanData = this.multiDragGeomanData[index];
        if (geomanData?.updateGeometry) {
          geomanData.updateGeometry(moved.geometry);
        } else if (geomanData?.updateGeoJsonGeometry) {
          geomanData.updateGeoJsonGeometry(moved.geometry);
        }
        updated.push(moved);
      });

      this.state.selectedFeatures = this.state.selectedFeatures.map(
        (s, index) => ({
          ...s,
          feature: updated[index] ?? s.feature,
        }),
      );

      this.updateSelectionHighlight();
    };

    this.boundMultiDragMouseUp = () => {
      if (!this.isMultiDragging) {
        return;
      }

      this.isMultiDragging = false;
      this.restoreMultiDragPan();

      if (this.state.selectedFeatures.length > 0) {
        this.state.selectedFeatures.forEach((featureState, index) => {
          const original = this.multiDragOriginalFeatures[index];
          if (original) {
            this.options.onFeatureEdit?.(featureState.feature, original);
          }
        });
        this.lastEditedFeature =
          this.state.selectedFeatures[this.state.selectedFeatures.length - 1]
            ?.feature ?? null;
        this.logSelectedFeatureCollection("edited", this.lastEditedFeature);
      }

      this.multiDragStartPoint = null;
      this.multiDragOriginalFeatures = [];
      this.multiDragGeomanData = [];
    };

    this.map.on("mousedown", this.boundMultiDragMouseDown);
    this.map.on("mousemove", this.boundMultiDragMouseMove);
    this.map.on("mouseup", this.boundMultiDragMouseUp);
  }

  /**
   * Remember every feature's geometry as the pointer goes down on the map.
   *
   * Geoman delivers its edit events asynchronously: by the time
   * `feature_edit_start` reaches us the feature has already moved, and the cut
   * tool sends no start event at all. The pointer going down is the last
   * moment the geometry is known to be untouched, so undo restores this.
   */
  private setupEditBaselineHandler(): void {
    this.boundEditBaselineHandler = () => {
      const mode = this.state.activeEditMode;
      if (mode && !ADVANCED_EDIT_MODES.includes(mode)) {
        this.captureEditBaseline();
      }
    };
    // Capture phase: this must run before Geoman reacts to the same press.
    this.map
      .getContainer()
      .addEventListener("pointerdown", this.boundEditBaselineHandler, true);
  }

  private removeEditBaselineHandler(): void {
    if (this.boundEditBaselineHandler) {
      this.map
        .getContainer()
        .removeEventListener(
          "pointerdown",
          this.boundEditBaselineHandler,
          true,
        );
      this.boundEditBaselineHandler = null;
    }
    this.editBaseline.clear();
    this.pendingEdits.clear();
  }

  /** Snapshot the current geometry of every Geoman feature. */
  private captureEditBaseline(): void {
    this.editBaseline.clear();
    if (!this.geoman) return;
    try {
      this.geoman.features.forEach((fd) => {
        const feature = this.getGeomanFeature(fd);
        if (!feature?.geometry) return;
        const id = this.getGeomanIdFromFeature(feature) ?? String(fd.id);
        this.editBaseline.set(id, turf.clone(feature));
      });
    } catch {
      // forEach not available: edits fall back to Geoman's start event.
    }
  }

  private removeMultiDragHandler(): void {
    if (this.boundMultiDragMouseDown) {
      this.map.off("mousedown", this.boundMultiDragMouseDown);
      this.boundMultiDragMouseDown = null;
    }
    if (this.boundMultiDragMouseMove) {
      this.map.off("mousemove", this.boundMultiDragMouseMove);
      this.boundMultiDragMouseMove = null;
    }
    if (this.boundMultiDragMouseUp) {
      this.map.off("mouseup", this.boundMultiDragMouseUp);
      this.boundMultiDragMouseUp = null;
    }
  }

  private disableMultiDragPan(): void {
    this.multiDragPanEnabled = this.map.dragPan.isEnabled();
    if (this.multiDragPanEnabled) {
      this.map.dragPan.disable();
    }
  }

  private restoreMultiDragPan(): void {
    if (this.multiDragPanEnabled) {
      this.map.dragPan.enable();
    }
    this.multiDragPanEnabled = null;
  }

  private getScaleHandleFromEvent(
    e: MapMouseEvent,
  ): ScaleHandlePosition | null {
    if (!this.map.getLayer(INTERNAL_IDS.SCALE_HANDLES_LAYER)) {
      return null;
    }

    const hits = this.map.queryRenderedFeatures(e.point, {
      layers: [INTERNAL_IDS.SCALE_HANDLES_LAYER],
    });
    if (!hits.length) {
      return null;
    }

    const position = hits[0].properties?.position;
    if (typeof position === "string") {
      return position as ScaleHandlePosition;
    }

    return null;
  }

  private disableScaleDragPan(): void {
    this.scaleDragPanEnabled = this.map.dragPan.isEnabled();
    if (this.scaleDragPanEnabled) {
      this.map.dragPan.disable();
    }
  }

  private restoreScaleDragPan(): void {
    if (this.scaleDragPanEnabled) {
      this.map.dragPan.enable();
    }
    this.scaleDragPanEnabled = null;
  }

  private applyScaledFeature(feature: Feature): void {
    if (this.scaleTargetGeomanData?.updateGeometry) {
      this.scaleTargetGeomanData.updateGeometry(feature.geometry);
    } else if (this.scaleTargetGeomanData?.updateGeoJsonGeometry) {
      this.scaleTargetGeomanData.updateGeoJsonGeometry(feature.geometry);
    }

    if (this.state.selectedFeatures.length > 0) {
      const current = this.state.selectedFeatures[0];
      this.state.selectedFeatures[0] = {
        ...current,
        id: String(this.scaleTargetGeomanData?.id ?? feature.id ?? current.id),
        feature,
        geomanData: this.scaleTargetGeomanData ?? current.geomanData,
      };
      this.scaleTargetFeature = feature;
    }

    this.updateSelectionHighlight();
    this.bringScaleHandlesToFront();
  }

  private bringScaleHandlesToFront(): void {
    if (!this.map.getLayer(INTERNAL_IDS.SCALE_HANDLES_LAYER)) {
      return;
    }

    try {
      this.map.moveLayer(INTERNAL_IDS.SCALE_HANDLES_LAYER);
    } catch {
      // Ignore move errors
    }
  }

  private logSelectedFeatureCollection(
    action: string,
    feature?: Feature | null,
  ): void {
    const featureId = feature ? this.getGeomanIdFromFeature(feature) : null;
    console.log("GeoEditor", {
      action,
      featureId,
      feature,
      selection: this.getSelectedFeatureCollection(),
    });
  }

  private extractFeatureFromEvent(featureLike: unknown): Feature | null {
    if (!featureLike || typeof featureLike !== "object") {
      return null;
    }

    const candidate = featureLike as {
      getGeoJson?: () => Feature;
      geoJson?: Feature;
      geometry?: Feature["geometry"];
    };
    if (typeof candidate.getGeoJson === "function") {
      try {
        return candidate.getGeoJson();
      } catch {
        return null;
      }
    }

    if (candidate.geoJson) {
      return candidate.geoJson;
    }

    if ("geometry" in candidate) {
      return candidate as Feature;
    }

    return null;
  }

  /**
   * Toggle feature in selection
   */
  private toggleFeatureSelection(
    feature: Feature,
    geomanData?: GeomanFeatureData,
  ): void {
    const resolvedGeomanData =
      geomanData ?? this.findGeomanDataForFeature(feature);
    const featureId = String(resolvedGeomanData?.id ?? feature.id);
    const isSelected = this.state.selectedFeatures.some(
      (s) => s.id === featureId,
    );

    if (isSelected) {
      this.removeFromSelection(featureId);
    } else {
      this.addToSelection(feature, resolvedGeomanData ?? undefined);
    }
  }

  /**
   * Enable select mode
   */
  enableSelectMode(): void {
    this.disableAllModes();
    this.isSelectMode = true;
    // Temporarily disable MapLibre boxZoom while in select mode so Shift+click
    // reaches our click handler for multi-selection.
    if (
      this.selectBoxZoomEnabled === null &&
      this.map?.boxZoom &&
      typeof this.map.boxZoom.isEnabled === "function"
    ) {
      this.selectBoxZoomEnabled = this.map.boxZoom.isEnabled();
      if (this.selectBoxZoomEnabled) {
        this.map.boxZoom.disable();
      }
    }
    this.map.getCanvas().style.cursor = "pointer";
    this.updateToolbarState();
  }

  /**
   * Disable select mode
   */
  disableSelectMode(): void {
    this.isSelectMode = false;
    if (this.selectBoxZoomEnabled !== null && this.map?.boxZoom) {
      if (this.selectBoxZoomEnabled) {
        this.map.boxZoom.enable();
      }
      this.selectBoxZoomEnabled = null;
    }
    if (this.map) {
      this.map.getCanvas().style.cursor = "";
    }
  }

  /**
   * Get the current state
   */
  getState(): GeoEditorState {
    return { ...this.state };
  }

  /**
   * Get selected features
   */
  getSelectedFeatures(): Feature[] {
    return this.state.selectedFeatures.map((s) => s.feature);
  }

  getSelectedFeatureCollection(): FeatureCollection {
    return {
      type: "FeatureCollection",
      features: this.getSelectedFeatures(),
    };
  }

  /**
   * Get all features from the map
   */
  getFeatures(): FeatureCollection {
    if (this.geoman) {
      try {
        return this.geoman.features.getAll();
      } catch {
        // Fallback
        const features: Feature[] = [];
        this.geoman.features.forEach((fd) => {
          const feature = this.getGeomanFeature(fd);
          if (feature) {
            features.push(feature);
          }
        });
        return { type: "FeatureCollection", features };
      }
    }
    return { type: "FeatureCollection", features: [] };
  }

  getAllFeatureCollection(): FeatureCollection {
    return this.getFeatures();
  }

  getLastCreatedFeature(): Feature | null {
    return this.lastCreatedFeature;
  }

  getLastEditedFeature(): Feature | null {
    return this.lastEditedFeature;
  }

  getLastDeletedFeature(): Feature | null {
    return this.lastDeletedFeature;
  }

  getLastDeletedFeatureId(): string | null {
    return this.lastDeletedFeatureId;
  }

  // ============================================================================
  // Mode Management
  // ============================================================================

  /**
   * Enable a draw mode
   */
  enableDrawMode(mode: DrawMode): void {
    if (this.isLayerLocked()) {
      return;
    }
    // Arm the new tool only AFTER geoman's asynchronous teardown from
    // disableAllModes() has settled. Arming synchronously lets the still-in-
    // flight disable land afterwards and swallow the first interaction on the
    // canvas, producing a "dead click" when switching directly from one draw
    // tool to another (the new tool only starts drawing on the second click).
    const teardown = this.disableAllModes();
    // Taken after disableAllModes(), which bumps the token too.
    const requestId = ++this.toolRequestId;

    const activate = (): void => {
      // A later enableDrawMode() or enableEditMode() call has superseded this
      // one while the teardown was in flight, or disableAllModes() has turned
      // the tools off; only the most recent request may arm a tool. A plain
      // mode comparison is not enough here: a fast A -> B -> A reselect would
      // pass it yet still fire this stale enable before B's teardown settled.
      if (this.toolRequestId !== requestId) return;

      // Freehand uses our own implementation (not available in Geoman free) and
      // attaches its own canvas handlers, so it is sequenced after the teardown
      // for the same reason as the Geoman draw modes.
      if (mode === "freehand") {
        this.enableFreehandMode();
      } else if (this.geoman) {
        this.geoman.enableDraw(mode === "massing" ? "polygon" : mode);
        enhanceLineAndPolygonDrawing(this.geoman);
        this.syncSelectableSnapPatch();
        // Apply semi-transparent vertex marker styles after a short delay
        // to allow Geoman to create its drawing layers
        setTimeout(() => this.applyVertexMarkerStyles(), 50);
      }
    };
    teardown.then(activate).catch(activate);

    this.state.activeDrawMode = mode;
    this.state.isDrawing = true;
    if (isExactDimensionTool(mode)) {
      this.exactDimensionValues = getDefaultDimensionValues(
        mode,
        this.exactDimensionUnit,
      );
      if (this.dimensionsPanelEl) {
        this.renderDimensionsPanelContents();
        this.updateExactDimensionsPreviewFromState();
      }
    } else {
      this.clearExactDimensionsPreview();
      if (this.dimensionsPanelEl) {
        this.renderDimensionsPanelContents();
      }
    }
    this.options.onModeChange?.(mode);
    this.updateToolbarState();
  }

  /**
   * Apply semi-transparent styles to Geoman's vertex markers during drawing.
   * Geoman creates circle layers for vertex markers with specific naming patterns.
   */
  private applyVertexMarkerStyles(): void {
    if (!this.map) return;

    const style = this.map.getStyle();
    if (!style || !style.layers) return;

    // Find and modify Geoman's drawing marker layers
    // Geoman typically creates layers with patterns like 'gm-' prefix or containing 'marker', 'vertex', 'handle'
    for (const layer of style.layers) {
      const layerId = layer.id.toLowerCase();

      // Check if this is a Geoman drawing-related circle layer
      if (
        layer.type === "circle" &&
        (layerId.includes("gm-") ||
          layerId.includes("geoman") ||
          layerId.includes("marker") ||
          layerId.includes("vertex") ||
          layerId.includes("handle") ||
          layerId.includes("temp"))
      ) {
        try {
          // Make the circle fill semi-transparent
          if (this.map.getLayer(layer.id)) {
            this.map.setPaintProperty(layer.id, "circle-opacity", 0.5);
            // Also reduce stroke opacity slightly for a softer look
            this.map.setPaintProperty(layer.id, "circle-stroke-opacity", 0.8);
          }
        } catch {
          // Ignore errors for layers that don't support these properties
        }
      }
    }
  }

  /**
   * Setup listener to apply vertex marker styles when map style changes.
   * This ensures Geoman's drawing markers stay semi-transparent.
   */
  private setupVertexMarkerStyleListener(): void {
    if (!this.map) return;

    this.boundStyleDataHandler = () => {
      // Only apply styles when actively drawing
      if (this.state.isDrawing) {
        this.applyVertexMarkerStyles();
      }
      this.syncSelectionWithLayerVisibility();
    };

    this.map.on("styledata", this.boundStyleDataHandler);
  }

  /**
   * Remove the vertex marker style listener
   */
  private removeVertexMarkerStyleListener(): void {
    if (this.map && this.boundStyleDataHandler) {
      this.map.off("styledata", this.boundStyleDataHandler);
      this.boundStyleDataHandler = null;
    }
  }

  /**
   * Enable freehand drawing mode (custom implementation)
   */
  private enableFreehandMode(): void {
    this.freehandFeature.enable((result) => {
      if (this.isLayerLocked()) {
        return;
      }
      if (result.success && result.feature && this.geoman) {
        const activeLayer = this.editableLayerManager.getLayer(
          this.activeLayerId,
        );
        const layerKind =
          activeLayer && activeLayer.kind !== "vector"
            ? activeLayer.kind
            : "sketch";
        result.feature.properties = {
          ...(result.feature.properties ?? {}),
          __layer_id: this.activeLayerId,
          __layer_kind: layerKind,
        };
        // Import the drawn feature into Geoman
        const imported = this.geoman.features.importGeoJsonFeature(
          result.feature,
        );
        if (imported) {
          this.lastCreatedFeature = result.feature;
          this.recordCreateOperation(result.feature);
          // Trigger feature create callback
          this.options.onFeatureCreate?.(result.feature);
          this.emitEvent("gm:create", { feature: result.feature });
        }
      }
      // Keep freehand mode active for continuous drawing
      // User can switch modes via toolbar
    });
  }

  /**
   * Disable freehand drawing mode
   */
  private disableFreehandMode(): void {
    this.freehandFeature.disable();
  }

  /**
   * Enable an edit mode
   */
  enableEditMode(mode: EditMode): void {
    if (this.isLayerLocked() && GEOMETRY_MUTATING_EDIT_MODES.has(mode)) {
      return;
    }
    // Start Geoman's edit tool only after the teardown from disableAllModes()
    // has settled, as enableDrawMode() does for draw tools. Geoman ends any
    // tool it still counts as active before starting a new one, but it stops
    // counting the old tool as soon as the teardown starts ending it. Started
    // at once, the new tool can then start before the old one has ended, and
    // the Delete tool fails with "MarkerPointer: marker is already enabled".
    const teardown = this.disableAllModes();
    // Taken after disableAllModes(), which bumps the token too.
    const requestId = ++this.toolRequestId;
    const startGeomanTool = (start: (geoman: GeomanInstance) => void): void => {
      const activate = (): void => {
        // Only the most recent tool request may start a tool (see enableDrawMode).
        if (this.toolRequestId !== requestId || !this.geoman) return;
        start(this.geoman);
      };
      teardown.then(activate, activate);
    };

    // Check if it's an advanced mode (our implementation)
    if (ADVANCED_EDIT_MODES.includes(mode)) {
      this.enableAdvancedEditMode(mode);
    } else if (this.geoman) {
      // Use Geoman's built-in modes
      switch (mode) {
        case "drag":
          if (this.state.selectedFeatures.length < 2) {
            startGeomanTool((geoman) => geoman.enableGlobalDragMode());
          }
          break;
        case "change":
          startGeomanTool((geoman) => geoman.enableGlobalEditMode());
          break;
        case "rotate":
          startGeomanTool((geoman) => geoman.enableGlobalRotateMode());
          break;
        case "cut":
          startGeomanTool((geoman) => geoman.enableGlobalCutMode());
          break;
        case "delete":
          if (this.state.selectedFeatures.length > 0) {
            this.deleteSelectedFeatures();
            return;
          }
          startGeomanTool((geoman) => geoman.enableGlobalRemovalMode());
          break;
      }
    }

    this.state.activeEditMode = mode;
    this.state.isEditing = true;
    this.options.onModeChange?.(mode);
    this.updateToolbarState();
  }

  /**
   * Disable all modes
   */
  disableAllModes(): Promise<void> {
    // Drop any tool start still waiting on an earlier teardown (see
    // enableDrawMode and enableEditMode). Without this, code that picks a tool
    // and turns the tools off in the same task (enableDrawMode() and then
    // disableAllModes(), say) would still see the tool start once that
    // teardown settled.
    this.toolRequestId++;

    // Ending Geoman's modes is async and also tears down the snapping helper.
    // Keep its promise so the snapping re-enable at the end runs AFTER that
    // teardown settles: re-enabling synchronously lets the still-in-flight
    // disable land afterwards and silently remove snapping, which left it off
    // (until manually toggled off and on) every time a draw/edit tool — each of
    // which starts by calling this method — was selected. The returned promise
    // lets callers (e.g. enableDrawMode) sequence work after that same teardown.
    let geomanDisable: unknown;
    if (this.geoman) {
      geomanDisable = this.disableGeomanModes(this.geoman);
    }

    // Disable advanced modes
    this.scaleFeature.cancelScale();
    this.closeRotatePopup();
    this.lassoFeature.disable();
    this.splitFeature.cancelSplit();
    this.disableFreehandMode();
    this.disableSelectMode();
    this.restoreScaleDragPan();
    this.restoreMultiDragPan();
    this.isMultiDragging = false;
    this.multiDragStartPoint = null;
    this.multiDragOriginalFeatures = [];
    this.multiDragGeomanData = [];
    this.isScaling = false;
    this.scaleTargetFeature = null;
    this.scaleTargetGeomanData = null;
    this.scaleStartFeature = null;

    // Reset pending operation
    this.pendingOperation = null;

    // Reset cursor
    this.map.getCanvas().style.cursor = "";

    this.state.activeDrawMode = null;
    this.state.activeEditMode = null;
    this.updateSnapFeedback(null);
    this.clearExactDimensionsPreview();
    if (this.dimensionsPanelEl) {
      this.renderDimensionsPanelContents();
    }
    if (!this.hasCustomSnapConfig) {
      this.clearSelectableSnapPatch();
    }
    this.state.isDrawing = false;
    this.state.isEditing = false;
    this.updateToolbarState();

    // Note: snapping state is NOT reset here - it's independent.
    if (
      geomanDisable &&
      typeof (geomanDisable as Promise<void>).then === "function"
    ) {
      // Re-apply snapping once geoman's async teardown has settled (see the note
      // where geomanDisable is captured), and hand the same promise back so
      // callers (e.g. enableDrawMode) can sequence after that teardown too.
      const settled = geomanDisable as Promise<void>;
      settled
        .then(() => this.applySnappingState())
        .catch(() => this.applySnappingState());
      return settled;
    }

    // Synchronous teardown (older geoman, or no geoman set): re-apply snapping
    // right now, exactly as before, and give callers an already-resolved promise
    // so the chaining contract is uniform.
    this.applySnappingState();
    return Promise.resolve();
  }

  /**
   * End every active Geoman mode, like geoman.disableAllModes(), but end draw
   * and edit tools before helpers, and end each mode only once.
   *
   * Geoman ends modes in the order they started. The snapping helper is
   * re-enabled after each teardown, so it can start before the next tool, and
   * Geoman would then end it first. The Delete tool resumes snapping as it
   * ends, and without the helper Geoman logs "MarkerPointer: snapping is not
   * available".
   *
   * Teardowns can also overlap: the Select tool runs two in a row
   * (enableEditMode() and enableSelectMode() both call disableAllModes()).
   * Geoman keeps a mode until it has finished ending, so a second
   * disableMode() call ends it again ("resumeSnapping is called before
   * pauseSnapping", "MapEvents: handler not found"). An overlapping teardown
   * waits for the ending already under way instead.
   */
  private disableGeomanModes(geoman: GeomanInstance): unknown {
    const lists = geoman as unknown as {
      getActiveDrawModes?: () => string[];
      getActiveEditModes?: () => string[];
      getActiveHelperModes?: () => string[];
    };
    if (
      typeof lists.getActiveDrawModes !== "function" ||
      typeof lists.getActiveEditModes !== "function" ||
      typeof lists.getActiveHelperModes !== "function"
    ) {
      return geoman.disableAllModes();
    }

    type ModeType = "draw" | "edit" | "helper";
    // Read every list before anything ends, as Geoman does, so a mode that
    // starts while this teardown runs is left alone.
    const active: Array<[ModeType, string[]]> = [
      ["draw", lists.getActiveDrawModes()],
      ["edit", lists.getActiveEditModes()],
      ["helper", lists.getActiveHelperModes()],
    ];

    const endings = this.endingGeomanModes;
    const endMode = (type: ModeType, mode: string): Promise<void> => {
      const key = `${type}__${mode}`;
      const pending = endings.get(key);
      if (pending) return pending;
      const ending: Promise<void> = Promise.resolve(
        geoman.disableMode(type, mode),
      ).finally(() => {
        if (endings.get(key) === ending) endings.delete(key);
      });
      endings.set(key, ending);
      return ending;
    };

    return (async () => {
      for (const [type, modes] of active) {
        for (const mode of modes) await endMode(type, mode);
      }
    })();
  }

  // ============================================================================
  // Finish polygon/line draw on double-click or right-click
  // ============================================================================

  /**
   * Attach map listeners that finish an in-progress polygon or line on a
   * double-click or right-click.
   *
   * Geoman free only completes these shapes when the user clicks the first or
   * last vertex, which is unintuitive: every other drawing tool ends a polygon
   * with a double-click (or right-click). These handlers add that gesture while
   * leaving the click-the-first-vertex behavior intact.
   */
  private setupDrawFinishHandlers(): void {
    if (!this.map) return;

    const handler = (e: MapMouseEvent): void => {
      if (
        this.state.activeDrawMode !== "polygon" &&
        this.state.activeDrawMode !== "massing" &&
        this.state.activeDrawMode !== "line"
      ) {
        return;
      }
      if (this.finishActiveLineOrPolygonDraw()) {
        // Stop the gesture's default map action (double-click zoom / context menu).
        e.preventDefault();
      }
    };

    this.boundDrawFinishDblClick = handler;
    this.boundDrawFinishContextMenu = handler;
    this.map.on("dblclick", this.boundDrawFinishDblClick);
    this.map.on("contextmenu", this.boundDrawFinishContextMenu);
  }

  /**
   * Remove the double-click / right-click draw-finish listeners.
   */
  private removeDrawFinishHandlers(): void {
    if (!this.map) return;
    if (this.boundDrawFinishDblClick) {
      this.map.off("dblclick", this.boundDrawFinishDblClick);
      this.boundDrawFinishDblClick = null;
    }
    if (this.boundDrawFinishContextMenu) {
      this.map.off("contextmenu", this.boundDrawFinishContextMenu);
      this.boundDrawFinishContextMenu = null;
    }
  }

  /**
   * Finish the polygon or line currently being drawn, as if the user had
   * clicked the closing vertex.
   *
   * This drives Geoman's own draw instance so the resulting geometry, cleanup,
   * and `gm:create` event match a normally-finished shape. Geoman's draw
   * internals are not part of the public API, so every access is feature-detected
   * and the method bails (leaving drawing untouched) if the shape cannot be
   * finished — e.g. too few vertices, or an incompatible Geoman build.
   *
   * @returns true when a shape was finished, false otherwise.
   */
  private finishActiveLineOrPolygonDraw(): boolean {
    const mode =
      this.state.activeDrawMode === "massing"
        ? "polygon"
        : this.state.activeDrawMode;
    if (mode !== "polygon" && mode !== "line") return false;
    if (!this.geoman) return false;

    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const instances = (this.geoman as any).actionInstances;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const instance = instances?.[`draw__${mode}`] as any;
      const drawer = instance?.lineDrawer;
      if (!drawer || typeof drawer.getMarkerClickEventData !== "function") {
        return false;
      }

      // The committed vertices placed so far (excludes the cursor-follow point).
      const coords: unknown[] = Array.isArray(drawer.shapeLngLats)
        ? drawer.shapeLngLats
        : [];
      const count = coords.length;
      if (count === 0) return false;

      // A double-click emits two `click` events before `dblclick`, so the final
      // vertex is usually placed twice at the same spot. Detect that trailing
      // duplicate so it can be dropped from the finished geometry. (Right-click
      // adds no vertex, so there is nothing to trim.)
      const hasTrailingDuplicate =
        count >= 2 && this.lngLatsEqual(coords[count - 1], coords[count - 2]);

      if (mode === "line") {
        // `lineFinished` keeps coordinates up to and including `markerIndex`, so
        // point it at the last real vertex to drop the double-click duplicate.
        const endIndex = hasTrailingDuplicate ? count - 2 : count - 1;
        if (endIndex < 1) return false; // need at least two distinct vertices
        const eventData = drawer.getMarkerClickEventData(endIndex);
        if (typeof instance.lineFinished !== "function") return false;
        instance.lineFinished(eventData);
        return true;
      }

      // Polygon: `polygonFinished` reads the event's geoJson directly, so trim
      // the duplicate trailing vertex off that geometry before finishing.
      const eventData = drawer.getMarkerClickEventData(count - 1);
      const ring = eventData?.geoJson?.geometry?.coordinates;
      if (hasTrailingDuplicate && Array.isArray(ring) && ring.length >= 2) {
        ring.pop();
      }
      const ringLength = Array.isArray(ring) ? ring.length : count;
      if (ringLength < 3) return false; // need at least three vertices
      if (typeof instance.polygonFinished !== "function") return false;
      instance.polygonFinished(eventData);
      return true;
    } catch {
      // Any incompatibility with the Geoman build leaves drawing as-is.
      return false;
    }
  }

  /**
   * Compare two Geoman vertices for equality. Geoman stores vertices as either
   * `[lng, lat]` tuples or MapLibre `LngLat` objects, so normalize both forms.
   */
  private lngLatsEqual(a: unknown, b: unknown): boolean {
    const toPair = (p: unknown): [number, number] | null => {
      if (
        Array.isArray(p) &&
        typeof p[0] === "number" &&
        typeof p[1] === "number"
      ) {
        return [p[0], p[1]];
      }
      if (p && typeof p === "object") {
        const o = p as { lng?: unknown; lat?: unknown };
        if (typeof o.lng === "number" && typeof o.lat === "number") {
          return [o.lng, o.lat];
        }
      }
      return null;
    };
    const pa = toPair(a);
    const pb = toPair(b);
    if (!pa || !pb) return false;
    return Math.abs(pa[0] - pb[0]) < 1e-9 && Math.abs(pa[1] - pb[1]) < 1e-9;
  }

  /**
   * Enable an advanced edit mode
   */
  private enableAdvancedEditMode(mode: EditMode): void {
    switch (mode) {
      case "select":
        this.enableSelectMode();
        break;
      case "scale":
        this.enableScaleMode();
        break;
      case "copy":
        this.enableCopyMode();
        break;
      case "split":
        this.enableSplitMode();
        break;
      case "union":
        this.enableUnionMode();
        break;
      case "difference":
        this.enableDifferenceMode();
        break;
      case "simplify":
        this.executeSimplify();
        break;
      case "delete_ring":
        this.enableDeleteRingMode();
        break;
      case "lasso":
        this.enableLassoMode();
        break;
    }
  }

  /**
   * Enable delete-ring mode: each click inside a polygon hole removes it.
   */
  private enableDeleteRingMode(): void {
    this.map.getCanvas().style.cursor = "crosshair";
  }

  /**
   * Remove the interior ring (hole) under a click, if any. The innermost hole
   * containing the click wins; a click just on a hole's edge also counts.
   *
   * @param lngLat - The clicked map position.
   * @returns true when a ring was removed.
   */
  private deleteRingAt(lngLat: { lng: number; lat: number }): boolean {
    if (!this.geoman) return false;

    const point: Position = [lngLat.lng, lngLat.lat];
    const toleranceKm = this.getClickToleranceKm();
    type RingTarget = {
      feature: Feature;
      geomanData: GeomanFeatureData;
      polygonIndex: number;
      ringIndex: number;
      area: number;
    };
    // Typed through `as` so TS does not narrow it to `null` past the closure.
    let hit = null as RingTarget | null;

    try {
      this.geoman.features.forEach((fd) => {
        const feature = fd ? this.getGeomanFeature(fd) : null;
        if (!feature?.geometry) return;
        const ring = this.deleteRingFeature.findRingAt(
          feature,
          point,
          toleranceKm,
        );
        if (ring && (!hit || ring.area < hit.area)) {
          hit = { feature, geomanData: fd, ...ring };
        }
      });
    } catch {
      return false;
    }
    if (!hit) return false;

    const { feature: original, geomanData, polygonIndex, ringIndex } = hit;
    const updated = this.deleteRingFeature.deleteRing(original, {
      polygonIndex,
      ringIndex,
    });
    if (!updated) return false;

    if (geomanData.updateGeometry) {
      geomanData.updateGeometry(updated.geometry);
    } else if (geomanData.updateGeoJsonGeometry) {
      geomanData.updateGeoJsonGeometry(updated.geometry);
    } else {
      return false;
    }

    // Keep a selected copy of this feature in sync with its new geometry.
    const updatedId = this.getGeomanIdFromFeature(original);
    this.state.selectedFeatures = this.state.selectedFeatures.map((sel) =>
      updatedId && this.getGeomanIdFromFeature(sel.feature) === updatedId
        ? { ...sel, feature: updated, geomanData }
        : sel,
    );
    this.updateSelectionHighlight();

    this.recordEditOperation(original, updated);
    this.options.onFeatureEdit?.(updated, original);
    this.lastEditedFeature = updated;
    this.emitEvent("gm:deletering", {
      result: updated,
      original,
      polygonIndex,
      ringIndex,
    });
    return true;
  }

  /**
   * Enable union mode (interactive polygon selection)
   */
  private enableUnionMode(): void {
    const selected = this.getSelectedFeatures();
    const polygons = getPolygonFeatures(selected);
    if (polygons.length >= 2) {
      this.executeUnion();
      return;
    }

    this.pendingOperation = "union";
    this.map.getCanvas().style.cursor = "pointer";
  }

  /**
   * Enable difference mode (interactive polygon selection)
   */
  private enableDifferenceMode(): void {
    const selected = this.getSelectedFeatures();
    const polygons = getPolygonFeatures(selected);
    if (polygons.length >= 2) {
      this.executeDifference();
      return;
    }

    this.pendingOperation = "difference";
    this.map.getCanvas().style.cursor = "pointer";
  }

  /**
   * Execute the pending operation (union/difference)
   */
  executePendingOperation(): void {
    if (!this.pendingOperation) return;

    if (this.pendingOperation === "union") {
      this.executeUnion();
    } else if (this.pendingOperation === "difference") {
      this.executeDifference();
    }

    this.pendingOperation = null;
  }

  /**
   * Cancel pending operation
   */
  cancelPendingOperation(): void {
    this.pendingOperation = null;
    this.clearSelection();
    this.map.getCanvas().style.cursor = "";
    this.updateToolbarState();
  }

  // ============================================================================
  // Selection Management
  // ============================================================================

  /**
   * Setup selection highlight layer
   */
  private setupSelectionHighlight(): void {
    if (!this.map) return;

    // Add source for selection highlights
    if (!this.map.getSource(INTERNAL_IDS.SELECTION_SOURCE)) {
      this.map.addSource(INTERNAL_IDS.SELECTION_SOURCE, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });

      // Add fill layer for polygons - bright yellow fill
      this.map.addLayer({
        id: INTERNAL_IDS.SELECTION_FILL_LAYER,
        type: "fill",
        source: INTERNAL_IDS.SELECTION_SOURCE,
        filter: [
          "match",
          ["geometry-type"],
          ["Polygon", "MultiPolygon"],
          true,
          false,
        ],
        paint: {
          "fill-color": "#ffff00",
          "fill-opacity": 0.3,
        },
      });

      // Add line layer for all geometries - bright yellow/orange dashed outline
      this.map.addLayer({
        id: INTERNAL_IDS.SELECTION_LINE_LAYER,
        type: "line",
        source: INTERNAL_IDS.SELECTION_SOURCE,
        paint: {
          "line-color": "#ff9900",
          "line-width": 5,
          "line-opacity": 1,
          "line-dasharray": [3, 2],
        },
      });

      // Add circle layer for points (markers, circle markers) - bright yellow/orange highlight
      this.map.addLayer({
        id: INTERNAL_IDS.SELECTION_CIRCLE_LAYER,
        type: "circle",
        source: INTERNAL_IDS.SELECTION_SOURCE,
        filter: ["==", ["geometry-type"], "Point"],
        paint: {
          "circle-radius": 12,
          "circle-color": "#ffff00",
          "circle-opacity": 0.5,
          "circle-stroke-color": "#ff9900",
          "circle-stroke-width": 3,
          "circle-stroke-opacity": 1,
        },
      });
    } else {
      // Layers exist, move them to the top to ensure visibility
      try {
        if (this.map.getLayer(INTERNAL_IDS.SELECTION_FILL_LAYER)) {
          this.map.setFilter(INTERNAL_IDS.SELECTION_FILL_LAYER, [
            "match",
            ["geometry-type"],
            ["Polygon", "MultiPolygon"],
            true,
            false,
          ]);
          this.map.moveLayer(INTERNAL_IDS.SELECTION_FILL_LAYER);
        }
        if (this.map.getLayer(INTERNAL_IDS.SELECTION_LINE_LAYER)) {
          this.map.moveLayer(INTERNAL_IDS.SELECTION_LINE_LAYER);
        }
        if (this.map.getLayer(INTERNAL_IDS.SELECTION_CIRCLE_LAYER)) {
          this.map.moveLayer(INTERNAL_IDS.SELECTION_CIRCLE_LAYER);
        }
      } catch {
        // Ignore move errors
      }
    }
  }

  /**
   * Update selection highlight on the map
   */
  private updateSelectionHighlight(): void {
    if (!this.map) return;

    // Ensure layers exist
    this.setupSelectionHighlight();

    const source = this.map.getSource(INTERNAL_IDS.SELECTION_SOURCE) as
      | GeoJSONSource
      | undefined;
    if (source) {
      const features = this.getSelectedFeatures();
      source.setData({
        type: "FeatureCollection",
        features,
      });
    }
  }

  /**
   * Re-read every selected feature from Geoman and redraw the highlight.
   *
   * The selection stores a snapshot of each feature. Geoman's own tools (drag,
   * edit, rotate, cut) change the geometry without going through this class, so
   * without this the highlight, `getSelectedFeatures()` and the attribute panel
   * keep the shape the feature had when it was selected.
   */
  private refreshSelectionFromGeoman(): void {
    if (this.state.selectedFeatures.length === 0) return;

    let changed = false;
    this.state.selectedFeatures = this.state.selectedFeatures.map((sel) => {
      const geomanData =
        sel.geomanData ?? this.findGeomanDataForFeature(sel.feature);
      const live = this.getGeomanFeature(geomanData);
      if (
        !live?.geometry ||
        JSON.stringify(live.geometry) === JSON.stringify(sel.feature.geometry)
      ) {
        return sel;
      }
      changed = true;
      // Keep the attribute panel on the same feature it was editing.
      if (this.currentEditingFeature === sel.feature) {
        this.currentEditingFeature = live;
      }
      return { ...sel, feature: live, geomanData: geomanData ?? undefined };
    });

    if (changed) this.updateSelectionHighlight();
  }

  /**
   * Select features
   */
  selectFeatures(
    features: Feature[],
    geomanDataList?: GeomanFeatureData[],
  ): void {
    const resolvedGeomanData =
      geomanDataList && geomanDataList.length
        ? geomanDataList
        : features.map((feature) => this.findGeomanDataForFeature(feature));
    const fallbackBase = Date.now();

    this.state.selectedFeatures = features.map((f, i) => ({
      id: String(resolvedGeomanData?.[i]?.id ?? f.id ?? `${fallbackBase}-${i}`),
      feature: f,
      layerId: "default",
      geomanData: resolvedGeomanData?.[i] ?? undefined,
    }));
    this.updateSelectionHighlight();
    if (this.objectHistoryPanelEl) {
      this.renderObjectHistoryPanelContents();
    }
    this.options.onSelectionChange?.(features);
    this.logSelectedFeatureCollection("selected");

    // Show popup or attribute panel for single selected feature in select mode
    if (features.length === 1 && this.isSelectMode) {
      if (this.options.enableAttributeEditing) {
        this.showAttributePanel(
          features[0],
          resolvedGeomanData?.[0] ?? undefined,
          false,
        );
      } else if (this.options.showFeatureProperties) {
        this.showFeaturePropertiesPopup(features[0]);
      }
    } else {
      this.hideAttributePanel();
      this.hideFeaturePropertiesPopup();
    }
  }

  /**
   * Add feature to selection
   */
  addToSelection(feature: Feature, geomanData?: GeomanFeatureData): void {
    const resolvedGeomanData =
      geomanData ?? this.findGeomanDataForFeature(feature);
    const rawId =
      resolvedGeomanData?.id ?? this.getGeomanIdFromFeature(feature);
    const featureId =
      rawId !== undefined && rawId !== null
        ? String(rawId)
        : `selected-${Date.now()}-${this.state.selectedFeatures.length}`;
    const exists = this.state.selectedFeatures.some((s) => s.id === featureId);
    if (!exists) {
      this.state.selectedFeatures.push({
        id: featureId,
        feature,
        layerId: "default",
        geomanData: resolvedGeomanData ?? undefined,
      });
      this.updateSelectionHighlight();
      if (this.state.selectedFeatures.length !== 1) {
        this.hideAttributePanel();
        this.hideFeaturePropertiesPopup();
      }
      this.options.onSelectionChange?.(this.getSelectedFeatures());
      this.logSelectedFeatureCollection("selected");
    }
  }

  /**
   * Remove feature from selection
   */
  removeFromSelection(featureId: string): void {
    this.state.selectedFeatures = this.state.selectedFeatures.filter(
      (s) => s.id !== featureId,
    );
    this.updateSelectionHighlight();
    if (this.state.selectedFeatures.length !== 1) {
      this.hideAttributePanel();
      this.hideFeaturePropertiesPopup();
    }
    this.options.onSelectionChange?.(this.getSelectedFeatures());
    this.logSelectedFeatureCollection("selected");
  }

  /**
   * Clear selection
   */
  clearSelection(): void {
    this.state.selectedFeatures = [];
    this.updateSelectionHighlight();
    this.hideFeaturePropertiesPopup();
    this.hideAttributePanel();
    if (this.objectHistoryPanelEl) {
      this.renderObjectHistoryPanelContents();
    }
    this.options.onSelectionChange?.([]);
    this.logSelectedFeatureCollection("selected");
  }

  // ============================================================================
  // Feature Properties Popup
  // ============================================================================

  /**
   * Show popup with feature properties
   */
  private showFeaturePropertiesPopup(feature: Feature): void {
    if (!this.options.showFeatureProperties) return;
    if (!feature.properties || Object.keys(feature.properties).length === 0)
      return;

    // Remove existing popup
    this.hideFeaturePropertiesPopup();

    // Calculate popup position (centroid of the feature)
    const centroid = turf.centroid(feature);
    const coordinates = centroid.geometry.coordinates as [number, number];

    // Format properties as HTML
    const html = this.formatPropertiesHtml(feature.properties);

    // Create popup
    this.propertiesPopup = this.options
      .createPopup({
        maxWidth: "300px",
        closeButton: true,
        closeOnClick: false,
        className: "geo-editor-properties-popup",
      })
      .setLngLat(coordinates)
      .setHTML(html)
      .addTo(this.map);
  }

  /**
   * Hide feature properties popup
   */
  private hideFeaturePropertiesPopup(): void {
    if (this.propertiesPopup) {
      this.propertiesPopup.remove();
      this.propertiesPopup = null;
    }
  }

  /**
   * Format feature properties as HTML table
   */
  private formatPropertiesHtml(properties: Record<string, unknown>): string {
    const entries = Object.entries(properties).filter(
      ([key]) => !key.startsWith("__"), // Filter out internal properties
    );

    if (entries.length === 0) {
      return '<div class="geo-editor-popup-empty">No properties</div>';
    }

    const rows = entries
      .map(([key, value]) => {
        const displayValue =
          value === null || value === undefined
            ? "<em>null</em>"
            : typeof value === "object"
              ? this.escapeHtml(JSON.stringify(value))
              : this.escapeHtml(String(value));
        return `<tr><td class="geo-editor-popup-key">${this.escapeHtml(key)}</td><td class="geo-editor-popup-value">${displayValue}</td></tr>`;
      })
      .join("");

    return `<table class="geo-editor-popup-table"><tbody>${rows}</tbody></table>`;
  }

  /**
   * Escape HTML special characters
   */
  private escapeHtml(text: string): string {
    const div = document.createElement("div");
    div.textContent = text;
    return div.innerHTML;
  }

  // ============================================================================
  // Attribute Editing Panel
  // ============================================================================

  /**
   * Create the attribute editing panel DOM structure
   */
  private createAttributePanel(): void {
    if (this.attributePanel) return;

    const position = this.options.attributePanelPosition;
    const width = this.options.attributePanelWidth;
    const maxHeight = this.options.attributePanelMaxHeight;
    const top = this.options.attributePanelTop;
    const sideOffset = this.options.attributePanelSideOffset;

    this.attributePanel = document.createElement("div");
    this.attributePanel.className = `${CSS_PREFIX}-attribute-panel ${CSS_PREFIX}-attribute-panel--${position} ${CSS_PREFIX}-attribute-panel--hidden`;
    this.attributePanel.style.width = `${width}px`;
    this.attributePanel.style.maxHeight =
      typeof maxHeight === "number" ? `${maxHeight}px` : maxHeight;
    this.attributePanel.style.top = `${top}px`;
    // Apply side offset based on position
    if (position === "right") {
      this.attributePanel.style.right = `${sideOffset}px`;
    } else {
      this.attributePanel.style.left = `${sideOffset}px`;
    }

    // Header
    const header = document.createElement("div");
    header.className = `${CSS_PREFIX}-attribute-panel-header`;

    const title = document.createElement("h3");
    title.className = `${CSS_PREFIX}-attribute-panel-title`;
    title.textContent = this.options.attributePanelTitle;
    header.appendChild(title);

    const closeBtn = document.createElement("button");
    closeBtn.className = `${CSS_PREFIX}-attribute-panel-close`;
    closeBtn.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M1 1l12 12M13 1L1 13"/></svg>';
    closeBtn.title = "Close";
    closeBtn.addEventListener("click", () => this.hideAttributePanel());
    header.appendChild(closeBtn);

    this.attributePanel.appendChild(header);

    // Body
    const body = document.createElement("div");
    body.className = `${CSS_PREFIX}-attribute-panel-body`;
    body.setAttribute("data-panel-body", "true");
    this.attributePanel.appendChild(body);

    // Footer
    const footer = document.createElement("div");
    footer.className = `${CSS_PREFIX}-attribute-panel-footer`;

    const cancelBtn = document.createElement("button");
    cancelBtn.className = `${CSS_PREFIX}-btn ${CSS_PREFIX}-btn--secondary`;
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", () => this.hideAttributePanel());
    footer.appendChild(cancelBtn);

    const saveBtn = document.createElement("button");
    saveBtn.className = `${CSS_PREFIX}-btn ${CSS_PREFIX}-btn--primary`;
    saveBtn.textContent = "Save";
    saveBtn.setAttribute("data-save-btn", "true");
    saveBtn.addEventListener("click", () => this.saveAttributeChanges());
    footer.appendChild(saveBtn);

    this.attributePanel.appendChild(footer);

    // Append to map container
    this.map.getContainer().appendChild(this.attributePanel);
  }

  /**
   * Remove the attribute panel from DOM
   */
  private removeAttributePanel(): void {
    if (this.attributePanel && this.attributePanel.parentNode) {
      this.attributePanel.parentNode.removeChild(this.attributePanel);
      this.attributePanel = null;
    }
  }

  /**
   * Show the attribute panel with feature data
   */
  private showAttributePanel(
    feature: Feature,
    geomanData?: GeomanFeatureData,
    isNew: boolean = false,
  ): void {
    if (!this.attributePanel) return;

    this.currentEditingFeature = feature;
    this.currentEditingGeomanData = geomanData ?? null;
    this.isNewFeature = isNew;
    this.originalProperties = feature.properties
      ? { ...feature.properties }
      : {};

    // Build the form
    this.buildAttributeForm(feature);

    // Show the panel
    this.attributePanel.classList.remove(
      `${CSS_PREFIX}-attribute-panel--hidden`,
    );
    this.attributePanelVisible = true;

    // Hide the properties popup if visible
    this.hideFeaturePropertiesPopup();
  }

  /**
   * Hide the attribute panel
   */
  private hideAttributePanel(): void {
    if (!this.attributePanel) return;

    this.attributePanel.classList.add(`${CSS_PREFIX}-attribute-panel--hidden`);
    this.attributePanelVisible = false;
    this.currentEditingFeature = null;
    this.currentEditingGeomanData = null;
    this.isNewFeature = false;
    this.originalProperties = null;
  }

  /**
   * Toggle attribute panel visibility
   */
  toggleAttributePanel(): void {
    if (this.attributePanelVisible) {
      this.hideAttributePanel();
    } else if (this.currentEditingFeature) {
      this.showAttributePanel(
        this.currentEditingFeature,
        this.currentEditingGeomanData ?? undefined,
        this.isNewFeature,
      );
    }
  }

  /**
   * Get schema fields for a geometry type
   */
  private getSchemaFieldsForGeometry(
    geometryType: string,
  ): AttributeFieldDefinition[] {
    const schema = this.options.attributeSchema;
    if (!schema) return [];

    const fields: AttributeFieldDefinition[] = [];

    // Add geometry-specific fields
    if (geometryType === "Polygon" || geometryType === "MultiPolygon") {
      if (schema.polygon) fields.push(...schema.polygon);
    } else if (
      geometryType === "LineString" ||
      geometryType === "MultiLineString"
    ) {
      if (schema.line) fields.push(...schema.line);
    } else if (geometryType === "Point" || geometryType === "MultiPoint") {
      if (schema.point) fields.push(...schema.point);
    }

    // Add common fields
    if (schema.common) fields.push(...schema.common);

    return fields;
  }

  /**
   * Get properties not defined in schema (extra properties)
   */
  private getExtraProperties(feature: Feature): Record<string, unknown> {
    const properties = feature.properties || {};
    const schemaFields = this.getSchemaFieldsForGeometry(feature.geometry.type);
    const schemaFieldNames = new Set(schemaFields.map((f) => f.name));

    const extra: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(properties)) {
      // Skip internal properties and schema fields
      if (!key.startsWith("__") && !schemaFieldNames.has(key)) {
        extra[key] = value;
      }
    }
    return extra;
  }

  /**
   * Build the attribute form for a feature
   */
  private buildAttributeForm(feature: Feature): void {
    if (!this.attributePanel) return;

    const body = this.attributePanel.querySelector("[data-panel-body]");
    if (!body) return;

    body.innerHTML = "";

    const geometryType = feature.geometry.type;
    const schemaFields = this.getSchemaFieldsForGeometry(geometryType);
    const properties = feature.properties || {};

    // Add geometry type badge to header
    const header = this.attributePanel.querySelector(
      `.${CSS_PREFIX}-attribute-panel-header`,
    );
    if (header) {
      // Remove existing badge
      const existingBadge = header.querySelector(
        `.${CSS_PREFIX}-attribute-geometry-badge`,
      );
      if (existingBadge) existingBadge.remove();

      const badge = document.createElement("span");
      badge.className = `${CSS_PREFIX}-attribute-geometry-badge`;
      badge.textContent = this.getGeometryDisplayName(geometryType);
      const title = header.querySelector(
        `.${CSS_PREFIX}-attribute-panel-title`,
      );
      if (title) title.appendChild(badge);
    }

    // Build schema fields
    if (schemaFields.length > 0) {
      schemaFields.forEach((field) => {
        const value = properties[field.name];
        const formGroup = this.createFormField(field, value);
        body.appendChild(formGroup);
      });
    } else {
      // No schema defined - show empty message or all properties as editable
      const emptyMessage = document.createElement("div");
      emptyMessage.className = `${CSS_PREFIX}-attribute-empty`;
      emptyMessage.textContent = "No attribute schema defined";
      body.appendChild(emptyMessage);
    }

    // Show extra properties (not in schema) as read-only
    const extraProps = this.getExtraProperties(feature);
    const extraKeys = Object.keys(extraProps);
    if (extraKeys.length > 0) {
      const extraSection = document.createElement("div");
      extraSection.className = `${CSS_PREFIX}-attribute-extra-section`;

      const sectionTitle = document.createElement("div");
      sectionTitle.className = `${CSS_PREFIX}-attribute-extra-section-title`;
      sectionTitle.textContent = "Other Properties";
      extraSection.appendChild(sectionTitle);

      extraKeys.forEach((key) => {
        const formGroup = this.createReadOnlyField(key, extraProps[key]);
        extraSection.appendChild(formGroup);
      });

      body.appendChild(extraSection);
    }
  }

  /**
   * Get display name for geometry type
   */
  private getGeometryDisplayName(geometryType: string): string {
    const names: Record<string, string> = {
      Point: "Point",
      MultiPoint: "Multi-Point",
      LineString: "Line",
      MultiLineString: "Multi-Line",
      Polygon: "Polygon",
      MultiPolygon: "Multi-Polygon",
      GeometryCollection: "Collection",
    };
    return names[geometryType] || geometryType;
  }

  /**
   * Create a form field element
   */
  private createFormField(
    field: AttributeFieldDefinition,
    value: unknown,
  ): HTMLDivElement {
    const formGroup = document.createElement("div");
    formGroup.className = `${CSS_PREFIX}-attribute-form-group`;

    // Create label
    const label = document.createElement("label");
    label.className = `${CSS_PREFIX}-attribute-label`;
    if (field.required) {
      label.classList.add(`${CSS_PREFIX}-attribute-label--required`);
    }
    label.textContent = field.label || field.name;
    label.setAttribute("for", `attr-${field.name}`);
    formGroup.appendChild(label);

    // Create input based on type
    const input = this.createInputForFieldType(field, value);
    formGroup.appendChild(input);

    return formGroup;
  }

  /**
   * Create input element for a specific field type
   */
  private createInputForFieldType(
    field: AttributeFieldDefinition,
    value: unknown,
  ): HTMLElement {
    const id = `attr-${field.name}`;

    switch (field.type) {
      case "boolean": {
        const wrapper = document.createElement("div");
        wrapper.className = `${CSS_PREFIX}-attribute-checkbox-wrapper`;

        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.id = id;
        checkbox.name = field.name;
        checkbox.className = `${CSS_PREFIX}-attribute-checkbox`;
        checkbox.checked = value === true || value === "true";
        checkbox.disabled = field.readOnly ?? false;
        wrapper.appendChild(checkbox);

        const checkboxLabel = document.createElement("label");
        checkboxLabel.className = `${CSS_PREFIX}-attribute-checkbox-label`;
        checkboxLabel.setAttribute("for", id);
        checkboxLabel.textContent = field.label || field.name;
        wrapper.appendChild(checkboxLabel);

        return wrapper;
      }

      case "select": {
        const select = document.createElement("select");
        select.id = id;
        select.name = field.name;
        select.className = `${CSS_PREFIX}-attribute-select`;
        select.disabled = field.readOnly ?? false;

        // Add empty option if not required
        if (!field.required) {
          const emptyOption = document.createElement("option");
          emptyOption.value = "";
          emptyOption.textContent = "-- Select --";
          select.appendChild(emptyOption);
        }

        // Add options
        if (field.options) {
          field.options.forEach((opt) => {
            const option = document.createElement("option");
            option.value = String(opt.value);
            option.textContent = opt.label;
            if (String(value) === String(opt.value)) {
              option.selected = true;
            }
            select.appendChild(option);
          });
        }

        return select;
      }

      case "textarea": {
        const textarea = document.createElement("textarea");
        textarea.id = id;
        textarea.name = field.name;
        textarea.className = `${CSS_PREFIX}-attribute-textarea`;
        textarea.value = value != null ? String(value) : "";
        textarea.placeholder = field.placeholder || "";
        textarea.disabled = field.readOnly ?? false;
        return textarea;
      }

      case "number": {
        const input = document.createElement("input");
        input.type = "number";
        input.id = id;
        input.name = field.name;
        input.className = `${CSS_PREFIX}-attribute-input`;
        input.value = value != null ? String(value) : "";
        input.placeholder = field.placeholder || "";
        input.disabled = field.readOnly ?? false;
        if (field.min !== undefined) input.min = String(field.min);
        if (field.max !== undefined) input.max = String(field.max);
        if (field.step !== undefined) input.step = String(field.step);
        return input;
      }

      case "date": {
        const input = document.createElement("input");
        input.type = "date";
        input.id = id;
        input.name = field.name;
        input.className = `${CSS_PREFIX}-attribute-input`;
        input.value = value != null ? String(value) : "";
        input.disabled = field.readOnly ?? false;
        return input;
      }

      case "color": {
        const input = document.createElement("input");
        input.type = "color";
        input.id = id;
        input.name = field.name;
        input.className = `${CSS_PREFIX}-attribute-input`;
        input.value = value != null ? String(value) : "#000000";
        input.disabled = field.readOnly ?? false;
        return input;
      }

      case "string":
      default: {
        const input = document.createElement("input");
        input.type = "text";
        input.id = id;
        input.name = field.name;
        input.className = `${CSS_PREFIX}-attribute-input`;
        input.value = value != null ? String(value) : "";
        input.placeholder = field.placeholder || "";
        input.disabled = field.readOnly ?? false;
        return input;
      }
    }
  }

  /**
   * Create a read-only field for extra properties
   */
  private createReadOnlyField(name: string, value: unknown): HTMLDivElement {
    const formGroup = document.createElement("div");
    formGroup.className = `${CSS_PREFIX}-attribute-form-group`;

    const label = document.createElement("label");
    label.className = `${CSS_PREFIX}-attribute-label`;
    label.textContent = name;
    formGroup.appendChild(label);

    const display = document.createElement("div");
    display.className = `${CSS_PREFIX}-attribute-readonly`;

    if (value === null || value === undefined) {
      display.classList.add(`${CSS_PREFIX}-attribute-readonly-null`);
      display.textContent = "null";
    } else if (typeof value === "object") {
      display.textContent = JSON.stringify(value);
    } else {
      display.textContent = String(value);
    }

    formGroup.appendChild(display);
    return formGroup;
  }

  /**
   * Collect form values from the attribute panel
   */
  private collectFormValues(): Record<string, unknown> {
    if (!this.attributePanel || !this.currentEditingFeature) return {};

    const body = this.attributePanel.querySelector("[data-panel-body]");
    if (!body) return {};

    const values: Record<string, unknown> = {};
    const schemaFields = this.getSchemaFieldsForGeometry(
      this.currentEditingFeature.geometry.type,
    );

    schemaFields.forEach((field) => {
      const element = body.querySelector(`[name="${field.name}"]`) as
        | HTMLInputElement
        | HTMLSelectElement
        | HTMLTextAreaElement
        | null;
      if (!element) return;

      if (field.type === "boolean") {
        values[field.name] = (element as HTMLInputElement).checked;
      } else if (field.type === "number") {
        const numValue = element.value.trim();
        values[field.name] = numValue !== "" ? parseFloat(numValue) : null;
      } else {
        values[field.name] = element.value || null;
      }
    });

    return values;
  }

  /**
   * Validate form values
   */
  private validateFormValues(values: Record<string, unknown>): {
    valid: boolean;
    errors: Record<string, string>;
  } {
    if (!this.currentEditingFeature) return { valid: true, errors: {} };

    const schemaFields = this.getSchemaFieldsForGeometry(
      this.currentEditingFeature.geometry.type,
    );
    const errors: Record<string, string> = {};

    schemaFields.forEach((field) => {
      if (field.required) {
        const value = values[field.name];
        if (value === null || value === undefined || value === "") {
          errors[field.name] = `${field.label || field.name} is required`;
        }
      }
    });

    return { valid: Object.keys(errors).length === 0, errors };
  }

  /**
   * Show validation errors on form fields
   */
  private showValidationErrors(errors: Record<string, string>): void {
    if (!this.attributePanel) return;

    const body = this.attributePanel.querySelector("[data-panel-body]");
    if (!body) return;

    // Clear existing errors
    body
      .querySelectorAll(`.${CSS_PREFIX}-attribute-error`)
      .forEach((el) => el.remove());
    body
      .querySelectorAll(
        `.${CSS_PREFIX}-attribute-input--error, .${CSS_PREFIX}-attribute-select--error, .${CSS_PREFIX}-attribute-textarea--error`,
      )
      .forEach((el) => {
        el.classList.remove(`${CSS_PREFIX}-attribute-input--error`);
        el.classList.remove(`${CSS_PREFIX}-attribute-select--error`);
        el.classList.remove(`${CSS_PREFIX}-attribute-textarea--error`);
      });

    // Show new errors
    Object.entries(errors).forEach(([fieldName, message]) => {
      const element = body.querySelector(`[name="${fieldName}"]`);
      if (element) {
        element.classList.add(`${CSS_PREFIX}-attribute-input--error`);
        const errorDiv = document.createElement("div");
        errorDiv.className = `${CSS_PREFIX}-attribute-error`;
        errorDiv.textContent = message;
        element.parentNode?.appendChild(errorDiv);
      }
    });
  }

  /**
   * Apply default values from schema to a feature
   */
  private applyDefaultValues(feature: Feature): void {
    const schemaFields = this.getSchemaFieldsForGeometry(feature.geometry.type);
    if (schemaFields.length === 0) return;

    if (!feature.properties) {
      feature.properties = {};
    }

    schemaFields.forEach((field) => {
      if (
        field.defaultValue !== undefined &&
        feature.properties![field.name] === undefined
      ) {
        feature.properties![field.name] = field.defaultValue;
      }
    });
  }

  /**
   * Save attribute changes to the feature
   */
  private saveAttributeChanges(): void {
    if (!this.currentEditingFeature) return;

    const values = this.collectFormValues();
    const validation = this.validateFormValues(values);

    if (!validation.valid) {
      this.showValidationErrors(validation.errors);
      return;
    }

    // Merge with existing properties (preserve extra properties)
    const newProperties: GeoJsonProperties = {
      ...this.currentEditingFeature.properties,
      ...values,
    };

    // Update feature properties
    this.currentEditingFeature.properties = newProperties;

    // Update Geoman feature if available
    if (this.currentEditingGeomanData) {
      this.updateFeatureProperties(
        this.currentEditingGeomanData,
        newProperties,
      );
      this.refreshLabelLayoutIfActive();
    }
    if (this.options.persistObjectHistory && this.currentEditingFeature) {
      this.recordFeatureVersion(
        this.currentEditingFeature,
        "Updated attributes",
        "local",
      );
    }

    // Fire callback
    const event: AttributeChangeEvent = {
      feature: this.currentEditingFeature,
      previousProperties: (this.originalProperties ?? {}) as GeoJsonProperties,
      newProperties,
      isNewFeature: this.isNewFeature,
    };
    this.options.onAttributeChange?.(event);

    // Hide the panel
    this.hideAttributePanel();
  }

  /**
   * Update Geoman feature properties
   */
  private updateFeatureProperties(
    geomanData: GeomanFeatureData,
    properties: GeoJsonProperties,
  ): void {
    if (geomanData.updateProperties) {
      geomanData.updateProperties(properties ?? {});
      return;
    }
    // Get the current GeoJSON from Geoman
    const geoJson = geomanData.getGeoJson
      ? geomanData.getGeoJson()
      : geomanData.geoJson;
    if (geoJson) {
      geoJson.properties = properties;
    }
  }

  /**
   * Programmatically open attribute editor for a feature
   */
  openAttributeEditor(feature: Feature): void {
    if (!this.options.enableAttributeEditing) {
      console.warn("Attribute editing is not enabled");
      return;
    }

    const geomanData = this.findGeomanDataForFeature(feature);
    this.showAttributePanel(feature, geomanData ?? undefined, false);
  }

  /**
   * Close attribute editor
   */
  closeAttributeEditor(): void {
    this.hideAttributePanel();
  }

  /**
   * Dynamically set attribute schema
   */
  setAttributeSchema(schema: AttributeSchema): void {
    this.options.attributeSchema = schema;

    // Rebuild form if panel is visible
    if (this.attributePanelVisible && this.currentEditingFeature) {
      this.buildAttributeForm(this.currentEditingFeature);
    }
  }

  /**
   * Get the current attribute schema
   */
  getAttributeSchema(): AttributeSchema | undefined {
    return this.options.attributeSchema;
  }

  // ============================================================================
  // Advanced Edit Mode Implementations
  // ============================================================================

  /**
   * Enable scale mode
   */
  private enableScaleMode(): void {
    this.scaleTargetFeature = null;
    this.scaleTargetGeomanData = null;

    const selected = this.getSelectedFeatures();
    if (selected.length === 0) {
      console.warn("Select a feature to scale");
      return;
    }

    const geomanData = this.findGeomanDataForFeature(selected[0]);
    if (!geomanData) {
      console.warn("Selected feature is not managed by Geoman");
      return;
    }

    this.scaleTargetFeature = selected[0];
    this.scaleTargetGeomanData = geomanData;
    this.scaleFeature.showHandlesForFeature(selected[0]);
    this.bringScaleHandlesToFront();
    if (this.state.selectedFeatures.length > 0) {
      this.state.selectedFeatures[0] = {
        ...this.state.selectedFeatures[0],
        id: String(geomanData.id),
        geomanData,
      };
    }

    // Scale mode is interactive - the actual scaling happens in event handlers
    this.map.getCanvas().style.cursor = "nwse-resize";
  }

  /**
   * Enable copy mode
   */
  private enableCopyMode(): void {
    this.copySelectedFeatures();
  }

  /**
   * Enable split mode
   */
  private enableSplitMode(): void {
    const selected = this.getSelectedFeatures();
    if (selected.length === 0) {
      console.warn("Select a polygon or line to split");
      return;
    }

    const feature = selected[0];
    if (!isPolygon(feature) && !isLine(feature)) {
      console.warn("Can only split polygons and lines");
      return;
    }

    this.splitFeature.startSplit(
      feature as Feature<Polygon | LineString>,
      (result: SplitResult) => {
        this.handleSplitResult(result);
      },
    );
  }

  /**
   * Enable lasso selection mode
   */
  private enableLassoMode(): void {
    this.lassoFeature.enable((result: LassoResult) => {
      this.handleLassoResult(result);
    });
  }

  /**
   * Execute union on selected polygons
   */
  private executeUnion(): void {
    const selectedEntries = this.state.selectedFeatures.map((entry) => {
      // Resolve the live handle in the active Geoman store so retired handles
      // from a replaced Geoman instance are never read or deleted.
      const activeHandle = this.findGeomanDataForFeature(entry.feature);
      const liveFeature =
        this.getGeomanFeature(activeHandle) ?? entry.feature;
      const id =
        activeHandle?.id ??
        this.getGeomanIdFromFeature(liveFeature) ??
        entry.id;
      const featureWithId: Feature =
        liveFeature.id !== undefined ? liveFeature : { ...liveFeature, id };
      return {
        feature: featureWithId,
        inActiveStore: activeHandle !== null,
      };
    });

    if (
      this.geoman &&
      selectedEntries.length > 0 &&
      selectedEntries.some((entry) => !entry.inActiveStore)
    ) {
      const error =
        "Selected features do not belong to the active editor store";
      console.warn(error);
      this.emitEvent("gm:union", {
        result: null,
        originals: [],
        success: false,
        error,
      } satisfies UnionResult);
      return;
    }

    const polygonEntries = selectedEntries.filter((entry) =>
      isPolygon(entry.feature),
    );

    if (selectedEntries.length !== polygonEntries.length) {
      const error =
        "Union requires all selected features to be Polygon or MultiPolygon geometries";
      console.warn(error);
      this.emitEvent("gm:union", {
        result: null,
        originals: [],
        success: false,
        error,
      } satisfies UnionResult);
      return;
    }

    if (polygonEntries.length < 2) {
      const error = "Select at least 2 polygons to merge";
      console.warn(error);
      this.emitEvent("gm:union", {
        result: null,
        originals: polygonEntries.map((e) => e.feature as Feature<Polygon>),
        success: false,
        error,
      } satisfies UnionResult);
      return;
    }

    const polygons = polygonEntries.map((e) => e.feature) as Feature<
      Polygon | import("geojson").MultiPolygon
    >[];
    const result = this.unionFeature.union(polygons);
    this.handleUnionResult(result);
  }

  /**
   * Execute difference on selected polygons
   */
  private executeDifference(): void {
    const selected = this.getSelectedFeatures();
    const polygons = getPolygonFeatures(selected);

    if (polygons.length < 2) {
      console.warn(
        "Select at least 2 polygons (first is base, rest are subtracted)",
      );
      return;
    }

    const [base, ...subtract] = polygons;
    const result = this.differenceFeature.difference(base, subtract);
    this.handleDifferenceResult(result);
  }

  /**
   * Execute simplify on selected features
   */
  private executeSimplify(): void {
    const selected = this.getSelectedFeatures();
    let targets = selected;

    if (targets.length === 0 && this.lastCreatedFeature) {
      targets = [this.lastCreatedFeature];
    }

    if (targets.length === 0) {
      console.warn("Select a feature to simplify");
      return;
    }

    const results = targets
      .map((feature) => this.getSimplifyResult(feature))
      .filter((result): result is SimplifyResult => Boolean(result));
    const shouldBatch = results.length > 1;

    if (results.length === 0) {
      console.warn("Simplify: no vertices removed with current tolerance");
      return;
    }

    results.forEach((result) => {
      this.applySimplifyResult(result, {
        clearSelection: !shouldBatch,
        disableModes: !shouldBatch,
      });
      this.logSelectedFeatureCollection("edited", result.result);
    });

    if (shouldBatch) {
      this.clearSelection();
      this.disableAllModes();
    }
  }

  private getSimplifyResult(feature: Feature): SimplifyResult | null {
    const base = this.simplifyFeature.simplifyWithStats(feature);
    if (base.verticesAfter < base.verticesBefore) {
      return base;
    }

    const tolerances = this.simplifyFeature.getSuggestedTolerances(feature);
    for (const tolerance of tolerances) {
      if (tolerance === this.options.simplifyTolerance) {
        continue;
      }
      const result = this.simplifyFeature.simplifyWithStats(feature, {
        tolerance,
      });
      if (result.verticesAfter < result.verticesBefore) {
        return result;
      }
    }

    return null;
  }

  // ============================================================================
  // Copy/Paste Operations
  // ============================================================================

  /**
   * Copy selected features to clipboard
   */
  // ============================================================================
  // Vector Layer Targets & Cross-Layer Copy / Cut / Paste / Move
  // ============================================================================

  /**
   * Register a vector layer target for cross-layer paste and move operations.
   */
  registerVectorLayer(layer: VectorLayerTarget): void {
    this.vectorLayers.set(layer.id, layer);
  }

  /**
   * Unregister a vector layer target by ID.
   */
  unregisterVectorLayer(layerId: string): void {
    this.vectorLayers.delete(layerId);
  }

  /**
   * Replace all registered vector layer targets.
   */
  setVectorLayers(layers: VectorLayerTarget[]): void {
    this.vectorLayers.clear();
    for (const layer of layers) {
      this.vectorLayers.set(layer.id, layer);
    }
  }

  /**
   * List all registered vector layer targets.
   */
  getVectorLayers(): VectorLayerTarget[] {
    return [...this.vectorLayers.values()];
  }

  /**
   * Set the active vector layer ID used as the default target for paste/draw.
   */
  setActiveLayer(layerId: string): void {
    this.activeLayerId = layerId || "default";
    if (!this.editableLayerManager.hasLayer(this.activeLayerId)) {
      const vec = this.vectorLayers.get(this.activeLayerId);
      this.editableLayerManager.createLayer({
        id: this.activeLayerId,
        name: vec?.name ?? this.activeLayerId,
        kind: "vector",
        locked: vec?.locked ?? false,
      });
    }
    if (this.isLayerLocked()) {
      this.exitMutatingModesIfLocked();
    }
    if (this.container) {
      this.updateToolbarState();
      this.updateHistoryButtonStates(this.canUndo(), this.canRedo());
    }
  }

  /**
   * Get the currently active vector layer ID.
   */
  getActiveLayerId(): string {
    return this.activeLayerId;
  }

  // ============================================================================
  // Editable, Saveable & Lockable Layers (Vector, Annotation, Sketch)
  // ============================================================================

  /**
   * Create a managed editable layer (vector, annotation, or sketch) that shares
   * the same geometry-editing, save, style, and lock workflow.
   */
  createEditableLayer(options: CreateEditableLayerOptions): EditableLayer {
    const layer = this.editableLayerManager.createLayer(options);
    if (!this.vectorLayers.has(layer.id)) {
      this.vectorLayers.set(layer.id, {
        id: layer.id,
        name: layer.name,
        geometryTypes: ["any"],
        locked: layer.locked,
      });
    }
    return layer;
  }

  /**
   * Convenience helper to create an editable annotation layer.
   */
  createAnnotationLayer(
    name: string,
    options: Omit<CreateEditableLayerOptions, "name" | "kind"> = {},
  ): EditableLayer {
    return this.createEditableLayer({ ...options, name, kind: "annotation" });
  }

  /**
   * Convenience helper to create an editable sketch layer.
   */
  createSketchLayer(
    name: string,
    options: Omit<CreateEditableLayerOptions, "name" | "kind"> = {},
  ): EditableLayer {
    return this.createEditableLayer({ ...options, name, kind: "sketch" });
  }

  /**
   * List all managed editable layers (vector, annotation, and sketch).
   */
  getEditableLayers(): EditableLayer[] {
    return this.editableLayerManager.getLayers();
  }

  /**
   * Retrieve a managed editable layer by ID (defaults to the active layer).
   */
  getEditableLayer(layerId?: string): EditableLayer | null {
    return this.editableLayerManager.getLayer(layerId ?? this.activeLayerId);
  }

  /**
   * Select an editable, annotation, or sketch layer and enter geometry-editing
   * mode when unlocked. Returns false if the layer does not exist or is locked.
   */
  editLayer(
    layerId: string,
    options: { enterEditMode?: boolean; editMode?: EditMode } = {},
  ): boolean {
    const layer = this.editableLayerManager.getLayer(layerId);
    if (!layer) return false;
    this.setActiveLayer(layerId);
    if (this.isLayerLocked(layerId)) {
      return false;
    }
    if (options.enterEditMode !== false) {
      this.enableEditMode(options.editMode ?? "change");
    }
    return true;
  }

  /**
   * Save an editable, annotation, or sketch layer's features as permanent GeoJSON,
   * optionally promoting the layer to a permanent vector layer and/or triggering
   * a file download.
   */
  saveLayer(
    layerId?: string,
    options: {
      filename?: string;
      download?: boolean;
      promoteToVector?: boolean;
    } = {},
  ): LayerSaveResult | null {
    const targetId = layerId ?? this.activeLayerId;
    if (!this.editableLayerManager.hasLayer(targetId)) {
      return null;
    }
    const allFeatures = this.getFeatures().features;
    const result = this.editableLayerManager.saveLayer(targetId, allFeatures, {
      filename: options.filename,
      promoteToVector: options.promoteToVector,
    });
    if (!result) return null;

    if (options.promoteToVector && this.geoman) {
      for (const feature of result.featureCollection.features) {
        const geomanData = this.findGeomanDataForFeature(feature);
        if (geomanData) {
          this.updateFeatureProperties(geomanData, {
            ...(feature.properties ?? {}),
            __layer_id: targetId,
            __layer_kind: "vector",
          });
        }
      }
    }

    if (options.download) {
      const saveFilename =
        options.filename ||
        `${result.layer.name.toLowerCase().replace(/\s+/g, "-")}.geojson`;
      const blob = new Blob(
        [JSON.stringify(result.featureCollection, null, 2)],
        { type: "application/geo+json" },
      );
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = saveFilename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      result.filename = saveFilename;
    }

    this.options.onLayerSave?.(result);
    this.emitEvent("gm:layersave", result);
    return result;
  }

  /**
   * Check whether a layer (defaults to the active layer) is locked against
   * geometry modifications.
   */
  isLayerLocked(layerId?: string): boolean {
    const targetId = layerId ?? this.activeLayerId;
    if (this.editableLayerManager.isLocked(targetId)) {
      return true;
    }
    return this.vectorLayers.get(targetId)?.locked === true;
  }

  /**
   * Lock or unlock geometry editing on a layer while retaining display and style
   * controls (visibility, opacity, paint styling, and read-only selection).
   */
  setLayerLocked(locked: boolean, layerId?: string): EditableLayer | null {
    const targetId = layerId ?? this.activeLayerId;
    if (!this.editableLayerManager.hasLayer(targetId)) {
      const vec = this.vectorLayers.get(targetId);
      if (!vec && targetId !== this.activeLayerId) {
        return null;
      }
      this.editableLayerManager.createLayer({
        id: targetId,
        name: vec?.name ?? targetId,
        kind: "vector",
        locked,
      });
    }
    const updated = this.editableLayerManager.setLocked(targetId, locked);
    if (!updated) return null;

    const vec = this.vectorLayers.get(targetId);
    if (vec) {
      vec.locked = locked;
    }

    if (targetId === this.activeLayerId) {
      if (locked) {
        this.exitMutatingModesIfLocked();
      }
      if (this.container) {
        this.updateToolbarState();
        this.updateHistoryButtonStates(this.canUndo(), this.canRedo());
      }
    }

    const event: LayerLockChangeEvent = {
      layerId: targetId,
      locked,
      layer: updated,
    };
    this.options.onLayerLockChange?.(event);
    this.emitEvent("gm:layerlockchange", event);
    return updated;
  }

  /**
   * Toggle lock state on a layer (defaults to the active layer).
   */
  toggleLayerLock(layerId?: string): boolean {
    const targetId = layerId ?? this.activeLayerId;
    const nextLocked = !this.isLayerLocked(targetId);
    this.setLayerLocked(nextLocked, targetId);
    return nextLocked;
  }

  /**
   * Update visual style of a layer. Remains available even when the layer is locked.
   */
  setLayerStyle(
    style: EditableLayerStyle,
    layerId?: string,
  ): EditableLayer | null {
    const targetId = layerId ?? this.activeLayerId;
    const updated = this.editableLayerManager.setStyle(targetId, style);
    if (!updated) return null;
    this.applyLayerPaintStyle(style);
    return updated;
  }

  /**
   * Update layer opacity. Remains available even when the layer is locked.
   */
  setLayerOpacity(opacity: number, layerId?: string): EditableLayer | null {
    const targetId = layerId ?? this.activeLayerId;
    const updated = this.editableLayerManager.setOpacity(targetId, opacity);
    if (!updated) return null;
    this.applyLayerPaintStyle({
      fillOpacity: updated.opacity * 0.4,
      lineOpacity: updated.opacity,
    });
    return updated;
  }

  private exitMutatingModesIfLocked(): void {
    const activeDraw = this.state.activeDrawMode;
    const activeEdit = this.state.activeEditMode;
    const shouldExit =
      Boolean(activeDraw) ||
      Boolean(this.pendingOperation) ||
      (activeEdit !== null && GEOMETRY_MUTATING_EDIT_MODES.has(activeEdit));
    if (shouldExit) {
      void this.disableAllModes();
    }
  }

  private applyLayerPaintStyle(style: EditableLayerStyle): void {
    if (!this.map || typeof this.map.getStyle !== "function") return;
    try {
      const mapStyle = this.map.getStyle();
      const layers = mapStyle?.layers;
      if (!Array.isArray(layers)) return;
      for (const layer of layers) {
        const source = (layer as { source?: unknown }).source;
        if (
          typeof source !== "string" ||
          (!source.startsWith("geoman") && !source.startsWith("gm_")) ||
          source.includes("temporary") ||
          source.includes("tmp")
        ) {
          continue;
        }
        try {
          if (layer.type === "fill") {
            if (style.fillColor !== undefined) {
              this.map.setPaintProperty(layer.id, "fill-color", style.fillColor);
            }
            if (style.fillOpacity !== undefined) {
              this.map.setPaintProperty(
                layer.id,
                "fill-opacity",
                style.fillOpacity,
              );
            }
          } else if (layer.type === "line") {
            if (style.lineColor !== undefined) {
              this.map.setPaintProperty(layer.id, "line-color", style.lineColor);
            }
            if (style.lineWidth !== undefined) {
              this.map.setPaintProperty(layer.id, "line-width", style.lineWidth);
            }
            if (style.lineOpacity !== undefined) {
              this.map.setPaintProperty(
                layer.id,
                "line-opacity",
                style.lineOpacity,
              );
            }
          } else if (layer.type === "circle") {
            if (style.pointColor !== undefined) {
              this.map.setPaintProperty(
                layer.id,
                "circle-color",
                style.pointColor,
              );
            }
            if (style.pointRadius !== undefined) {
              this.map.setPaintProperty(
                layer.id,
                "circle-radius",
                style.pointRadius,
              );
            }
          } else if (layer.type === "symbol") {
            if (style.textColor !== undefined) {
              this.map.setPaintProperty(layer.id, "text-color", style.textColor);
            }
          }
        } catch {
          // Ignore unsupported paint properties on individual layers
        }
      }
    } catch {
      // Ignore if map style is not ready yet
    }
  }

  private getSourceLayerIdForFeature(feature: Feature): string {
    const tagged = (feature.properties as { __layer_id?: unknown } | undefined)
      ?.__layer_id;
    return typeof tagged === "string" && tagged.length > 0
      ? tagged
      : this.activeLayerId;
  }

  /**
   * Copy selected features to clipboard, preserving exact geometry and attributes.
   */
  copySelectedFeatures(): void {
    const selected = this.state.selectedFeatures.map(
      (entry) => this.getGeomanFeature(entry.geomanData) ?? entry.feature,
    );
    if (selected.length === 0) {
      console.warn("No features selected to copy");
      return;
    }

    this.state.clipboard = selected.map((f) => turf.clone(f));
    this.clipboardSourceLayerId = this.getSourceLayerIdForFeature(selected[0]);
    this.clipboardMode = "copy";
    this.emitEvent("gm:copy", {
      features: selected,
      sourceLayerId: this.clipboardSourceLayerId,
    });
  }

  /**
   * Cut selected features to clipboard (Ctrl+X), removing them from the source
   * layer as a single undoable edit.
   */
  cutSelectedFeatures(): Feature[] {
    const selected = this.state.selectedFeatures.map(
      (entry) => this.getGeomanFeature(entry.geomanData) ?? entry.feature,
    );
    if (selected.length === 0) {
      console.warn("No features selected to cut");
      return [];
    }

    const sourceLayerId = this.getSourceLayerIdForFeature(selected[0]);
    const sourceLayer = this.vectorLayers.get(sourceLayerId);
    if (this.isLayerLocked(sourceLayerId)) {
      console.warn(
        `Cannot cut features from locked layer "${sourceLayer?.name ?? sourceLayerId}"`,
      );
      return [];
    }

    this.state.clipboard = selected.map((f) => turf.clone(f));
    this.clipboardSourceLayerId = sourceLayerId;
    this.clipboardMode = "cut";

    this.deleteSelectedFeatures();
    this.emitEvent("gm:cut", { features: selected, sourceLayerId });
    return selected;
  }

  /**
   * Paste features from clipboard into the active (or specified) vector layer,
   * preserving compatible geometry and attributes and integrating with undo/redo.
   */
  pasteFeatures(options?: {
    targetLayerId?: string;
    offset?: [number, number];
  }): LayerTransferResult {
    const targetLayerId = options?.targetLayerId ?? this.activeLayerId;
    if (this.state.clipboard.length === 0) {
      console.warn("Clipboard is empty");
      return {
        success: false,
        operation: "paste",
        sourceLayerId: this.clipboardSourceLayerId,
        targetLayerId,
        transferred: [],
        skipped: [],
        error: "Clipboard is empty",
      };
    }

    const targetLayer = this.vectorLayers.get(targetLayerId);
    if (this.isLayerLocked(targetLayerId)) {
      const failResult: LayerTransferResult = {
        success: false,
        operation: "paste",
        sourceLayerId: this.clipboardSourceLayerId,
        targetLayerId,
        transferred: [],
        skipped: this.state.clipboard.map((feature) => ({
          feature,
          reason: `Target layer "${targetLayer?.name ?? targetLayerId}" is locked`,
        })),
        error: `Target layer "${targetLayer?.name ?? targetLayerId}" is locked`,
      };
      this.options.onLayerTransfer?.(failResult);
      this.emitEvent("gm:layertransfer", failResult);
      return failResult;
    }
    const sameLayer =
      targetLayerId === this.clipboardSourceLayerId &&
      this.clipboardMode === "copy";
    const pasteOffset: [number, number] =
      options?.offset ??
      (sameLayer ? this.copyFeature.getOffset() : [0, 0]);

    const transferred: Feature[] = [];
    const skipped: Array<{ feature: Feature; reason: string }> = [];

    for (const sourceFeature of this.state.clipboard) {
      if (targetLayer) {
        const compat = isFeatureCompatibleWithLayer(sourceFeature, targetLayer);
        if (!compat.compatible) {
          skipped.push({
            feature: sourceFeature,
            reason: compat.reason ?? "Incompatible target layer",
          });
          continue;
        }
      }
      transferred.push(
        prepareFeatureForLayer(sourceFeature, targetLayer, pasteOffset),
      );
    }

    if (transferred.length === 0) {
      const error =
        skipped[0]?.reason ?? "No clipboard features are compatible with the target layer";
      const failResult: LayerTransferResult = {
        success: false,
        operation: "paste",
        sourceLayerId: this.clipboardSourceLayerId,
        targetLayerId,
        transferred: [],
        skipped,
        error,
      };
      this.options.onLayerTransfer?.(failResult);
      this.emitEvent("gm:layertransfer", failResult);
      return failResult;
    }

    const result: LayerTransferResult = {
      success: true,
      operation: "paste",
      sourceLayerId: this.clipboardSourceLayerId,
      targetLayerId,
      transferred,
      skipped,
    };

    // External vector layer callback path
    if (targetLayer?.addFeatures) {
      const targetAdd = targetLayer.addFeatures;
      const targetRemove = targetLayer.removeFeatures;
      const clonedForExternal = transferred.map((f) => turf.clone(f));
      const ids = clonedForExternal.map((f) => String(f.id));

      targetAdd(clonedForExternal);
      this.recordHistoryCommand({
        description: `Paste ${clonedForExternal.length} feature${clonedForExternal.length === 1 ? "" : "s"} to ${targetLayer.name}`,
        type: "create",
        execute: () => {
          targetAdd(clonedForExternal.map((f) => turf.clone(f)));
        },
        undo: () => {
          targetRemove?.(ids);
        },
      });
      this.emitEvent("gm:paste", {
        features: transferred,
        targetLayerId,
        skipped,
      });
      this.options.onLayerTransfer?.(result);
      this.emitEvent("gm:layertransfer", result);
      return result;
    }

    // Default Geoman-backed layer path (with single undoable history entry)
    if (this.geoman) {
      this.stageCompositeReplacements(
        transferred,
        (importedHandles) => {
          transferred.forEach((feature) => {
            this.options.onFeatureCreate?.(feature);
            this.lastCreatedFeature = feature;
          });
          const createCommands = this.recordCompositeOperation(
            [],
            transferred,
            `Paste ${transferred.length} feature${transferred.length === 1 ? "" : "s"}`,
          );
          importedHandles.forEach((fd, index) => {
            createCommands[index]?.setFeatureId(String(fd.id));
          });
          this.emitEvent("gm:paste", {
            features: transferred,
            targetLayerId,
            skipped,
          });
          this.options.onLayerTransfer?.(result);
          this.emitEvent("gm:layertransfer", result);
        },
        (reason) => {
          const failResult: LayerTransferResult = {
            ...result,
            success: false,
            transferred: [],
            error: reason,
          };
          this.options.onLayerTransfer?.(failResult);
          this.emitEvent("gm:layertransfer", failResult);
        },
      );
      return result;
    }

    this.emitEvent("gm:paste", {
      features: transferred,
      targetLayerId,
      skipped,
    });
    this.options.onLayerTransfer?.(result);
    this.emitEvent("gm:layertransfer", result);
    return result;
  }

  /**
   * Move all compatible selected features from their current layer to
   * `targetLayerId` in a single undoable operation, preserving geometry and
   * compatible attributes.
   */
  moveSelectedFeaturesToLayer(targetLayerId: string): LayerTransferResult {
    const selectedEntries = this.state.selectedFeatures.map((entry) => {
      const liveFeature = this.getGeomanFeature(entry.geomanData) ?? entry.feature;
      const id =
        entry.geomanData?.id ??
        this.getGeomanIdFromFeature(liveFeature) ??
        entry.id;
      const featureWithId: Feature =
        liveFeature.id !== undefined ? liveFeature : { ...liveFeature, id };
      return { feature: featureWithId, geomanData: entry.geomanData ?? null };
    });

    const sourceLayerId =
      selectedEntries.length > 0
        ? this.getSourceLayerIdForFeature(selectedEntries[0].feature)
        : this.activeLayerId;

    if (selectedEntries.length === 0) {
      return {
        success: false,
        operation: "move",
        sourceLayerId,
        targetLayerId,
        transferred: [],
        skipped: [],
        error: "No features selected to move",
      };
    }

    const targetLayer = this.vectorLayers.get(targetLayerId);
    if (this.isLayerLocked(targetLayerId)) {
      const failResult: LayerTransferResult = {
        success: false,
        operation: "paste",
        sourceLayerId: this.clipboardSourceLayerId,
        targetLayerId,
        transferred: [],
        skipped: this.state.clipboard.map((feature) => ({
          feature,
          reason: `Target layer "${targetLayer?.name ?? targetLayerId}" is locked`,
        })),
        error: `Target layer "${targetLayer?.name ?? targetLayerId}" is locked`,
      };
      this.options.onLayerTransfer?.(failResult);
      this.emitEvent("gm:layertransfer", failResult);
      return failResult;
    }
    if (!targetLayer) {
      const failResult: LayerTransferResult = {
        success: false,
        operation: "move",
        sourceLayerId,
        targetLayerId,
        transferred: [],
        skipped: selectedEntries.map((e) => ({
          feature: e.feature,
          reason: `Target layer "${targetLayerId}" not found`,
        })),
        error: `Target layer "${targetLayerId}" not found`,
      };
      this.options.onLayerTransfer?.(failResult);
      this.emitEvent("gm:layertransfer", failResult);
      return failResult;
    }

    const sourceLayer = this.vectorLayers.get(sourceLayerId);
    if (sourceLayer?.locked) {
      const failResult: LayerTransferResult = {
        success: false,
        operation: "move",
        sourceLayerId,
        targetLayerId,
        transferred: [],
        skipped: selectedEntries.map((e) => ({
          feature: e.feature,
          reason: `Source layer "${sourceLayer.name}" is locked`,
        })),
        error: `Source layer "${sourceLayer.name}" is locked`,
      };
      this.options.onLayerTransfer?.(failResult);
      this.emitEvent("gm:layertransfer", failResult);
      return failResult;
    }

    const movableOriginals: Feature[] = [];
    const transferred: Feature[] = [];
    const skipped: Array<{ feature: Feature; reason: string }> = [];

    for (const entry of selectedEntries) {
      const compat = isFeatureCompatibleWithLayer(entry.feature, targetLayer);
      if (!compat.compatible) {
        skipped.push({
          feature: entry.feature,
          reason: compat.reason ?? "Incompatible target layer",
        });
        continue;
      }
      movableOriginals.push(turf.clone(entry.feature));
      transferred.push(prepareFeatureForLayer(entry.feature, targetLayer, [0, 0]));
    }

    if (transferred.length === 0) {
      const failResult: LayerTransferResult = {
        success: false,
        operation: "move",
        sourceLayerId,
        targetLayerId,
        transferred: [],
        skipped,
        error:
          skipped[0]?.reason ??
          `No selected features are compatible with "${targetLayer.name}"`,
      };
      this.options.onLayerTransfer?.(failResult);
      this.emitEvent("gm:layertransfer", failResult);
      return failResult;
    }

    const result: LayerTransferResult = {
      success: true,
      operation: "move",
      sourceLayerId,
      targetLayerId,
      transferred,
      skipped,
    };

    const description = `Move ${transferred.length} feature${transferred.length === 1 ? "" : "s"} to ${targetLayer.name}`;

    // External target layer path: delete originals from Geoman + insert into target layer in one undoable command.
    if (targetLayer.addFeatures) {
      const targetAdd = targetLayer.addFeatures;
      const targetRemove = targetLayer.removeFeatures;
      const clonedTarget = transferred.map((f) => turf.clone(f));
      const targetIds = clonedTarget.map((f) => String(f.id));
      const context = this.getCommandContext();

      this.isPerformingCompositeOperation = true;
      try {
        this.deleteGeomanFeatures(movableOriginals);
        this.clearSelection();
        targetAdd(clonedTarget);
      } finally {
        this.isPerformingCompositeOperation = false;
      }

      if (context) {
        const subCommands: Command[] = [
          ...movableOriginals.map(
            (orig) => new DeleteFeatureCommand(orig, context),
          ),
          {
            description: `Add moved features to ${targetLayer.name}`,
            type: "create",
            execute: () => {
              targetAdd(clonedTarget.map((f) => turf.clone(f)));
            },
            undo: () => {
              targetRemove?.(targetIds);
            },
          },
        ];
        this.recordHistoryCommand(new CompositeCommand(subCommands, description));
      }

      this.options.onLayerTransfer?.(result);
      this.emitEvent("gm:layertransfer", result);
      return result;
    }

    // Geoman-backed target layer path: replace originals with layer-tagged features in one undoable edit.
    this.stageCompositeReplacements(
      transferred,
      (importedHandles) => {
        this.isPerformingCompositeOperation = true;
        try {
          this.deleteGeomanFeatures(movableOriginals);
          this.clearGeomanTemporaryFeatures();
          this.clearSelection();
          transferred.forEach((f) => {
            this.options.onFeatureCreate?.(f);
            this.lastCreatedFeature = f;
          });
        } finally {
          this.isPerformingCompositeOperation = false;
        }

        const createCommands = this.recordCompositeOperation(
          movableOriginals,
          transferred,
          description,
        );
        importedHandles.forEach((fd, index) => {
          createCommands[index]?.setFeatureId(String(fd.id));
        });

        this.options.onLayerTransfer?.(result);
        this.emitEvent("gm:layertransfer", result);
      },
      (reason) => {
        const failResult: LayerTransferResult = {
          ...result,
          success: false,
          transferred: [],
          error: reason,
        };
        this.options.onLayerTransfer?.(failResult);
        this.emitEvent("gm:layertransfer", failResult);
      },
    );

    return result;
  }

  /**
   * Setup right-click context menu for Copy, Cut, Paste, and "Move selected features to layer…".
   */
  private setupContextMenuHandler(): void {
    if (!this.map || !this.options.enableContextMenu) return;

    this.boundFeatureContextMenu = (e: MapMouseEvent) => {
      // Do not interfere with drawing finish or rotate right-click gestures.
      if (
        this.state.activeDrawMode === "polygon" ||
        this.state.activeDrawMode === "massing" ||
        this.state.activeDrawMode === "line" ||
        this.state.activeEditMode === "rotate" ||
        this.state.collapsed
      ) {
        return;
      }

      const hasSelection = this.state.selectedFeatures.length > 0;
      const hasClipboard = this.state.clipboard.length > 0;
      if (!hasSelection && !hasClipboard) {
        this.closeContextMenu();
        return;
      }

      e.preventDefault();
      this.openContextMenu(e.point.x, e.point.y);
    };

    this.boundContextMenuDismiss = (e: MouseEvent) => {
      if (
        this.contextMenuEl &&
        e.target instanceof Node &&
        !this.contextMenuEl.contains(e.target)
      ) {
        this.closeContextMenu();
      }
    };

    this.map.on("contextmenu", this.boundFeatureContextMenu);
    document.addEventListener("mousedown", this.boundContextMenuDismiss);
  }

  private removeContextMenuHandler(): void {
    if (this.map && this.boundFeatureContextMenu) {
      this.map.off("contextmenu", this.boundFeatureContextMenu);
      this.boundFeatureContextMenu = null;
    }
    if (this.boundContextMenuDismiss) {
      document.removeEventListener("mousedown", this.boundContextMenuDismiss);
      this.boundContextMenuDismiss = null;
    }
  }

  /**
   * Open the feature transfer context menu at container pixel coordinates (x, y).
   */
  openContextMenu(x: number, y: number): void {
    this.closeContextMenu();
    const container = this.map?.getContainer?.() ?? document.body;

    const menu = document.createElement("div");
    menu.className = `${CSS_PREFIX}-context-menu`;
    menu.setAttribute("role", "menu");
    menu.style.left = `${Math.max(4, x)}px`;
    menu.style.top = `${Math.max(4, y)}px`;

    const selected = this.getSelectedFeatures();
    const hasSelection = selected.length > 0;
    const hasClipboard = this.state.clipboard.length > 0;

    const addItem = (
      label: string,
      onClick: () => void,
      opts: { shortcut?: string; disabled?: boolean; title?: string; dataAction?: string } = {},
    ) => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = `${CSS_PREFIX}-context-menu-item`;
      item.setAttribute("role", "menuitem");
      if (opts.dataAction) item.dataset.contextAction = opts.dataAction;
      if (opts.disabled) item.disabled = true;
      if (opts.title) item.title = opts.title;

      const textSpan = document.createElement("span");
      textSpan.textContent = label;
      item.appendChild(textSpan);

      if (opts.shortcut) {
        const keySpan = document.createElement("span");
        keySpan.className = `${CSS_PREFIX}-context-menu-shortcut`;
        keySpan.textContent = opts.shortcut;
        item.appendChild(keySpan);
      }

      item.addEventListener("click", () => {
        this.closeContextMenu();
        onClick();
      });
      menu.appendChild(item);
    };

    if (hasSelection) {
      addItem("Copy", () => this.copySelectedFeatures(), {
        shortcut: "Ctrl+C",
        dataAction: "copy",
      });
      addItem("Cut", () => this.cutSelectedFeatures(), {
        shortcut: "Ctrl+X",
        dataAction: "cut",
      });
    }

    if (hasClipboard) {
      addItem("Paste", () => this.pasteFeatures(), {
        shortcut: "Ctrl+V",
        dataAction: "paste",
      });
    }

    const otherLayers = this.getVectorLayers().filter(
      (layer) => layer.id !== this.activeLayerId,
    );
    if (hasSelection && otherLayers.length > 0) {
      const divider = document.createElement("div");
      divider.className = `${CSS_PREFIX}-context-menu-divider`;
      menu.appendChild(divider);

      const header = document.createElement("div");
      header.className = `${CSS_PREFIX}-context-menu-label`;
      header.textContent = "Move selected features to layer…";
      menu.appendChild(header);

      for (const layer of otherLayers) {
        const anyCompatible = selected.some(
          (f) => isFeatureCompatibleWithLayer(f, layer).compatible,
        );
        const firstReason = !anyCompatible
          ? isFeatureCompatibleWithLayer(selected[0], layer).reason
          : undefined;
        addItem(layer.name, () => this.moveSelectedFeaturesToLayer(layer.id), {
          disabled: !anyCompatible,
          title: firstReason,
          dataAction: `move:${layer.id}`,
        });
      }
    }

    this.contextMenuEl = menu;
    container.appendChild(menu);
  }

  /**
   * Close the feature transfer context menu if open.
   */
  closeContextMenu(): void {
    if (this.contextMenuEl) {
      this.contextMenuEl.remove();
      this.contextMenuEl = null;
    }
  }

  /**
   * Delete a feature by ID
   */
  private deleteFeatureById(featureId: string): void {
    if (!this.geoman) return;

    try {
      // Try to find and delete the feature
      const toDelete: GeomanFeatureData[] = [];
      this.geoman.features.forEach((fd) => {
        const feature = this.getGeomanFeature(fd);
        const featureProps = feature?.properties as
          | { __gm_id?: string | number }
          | undefined;
        if (
          String(fd.id) === featureId ||
          String(feature?.id) === featureId ||
          String(featureProps?.__gm_id) === featureId
        ) {
          toDelete.push(fd);
        }
      });
      toDelete.forEach((fd) => {
        this.deleteGeomanFeatureData(fd);
      });
    } catch {
      // Silently fail if feature not found
    }
  }

  /**
   * Delete selected features
   */
  deleteSelectedFeatures(): void {
    if (this.isLayerLocked()) {
      return;
    }
    const selected = this.state.selectedFeatures.filter((entry) => {
      const layerId = this.getSourceLayerIdForFeature(entry.feature);
      return !this.isLayerLocked(layerId);
    });
    if (selected.length === 0) {
      return;
    }

    // Resolve each selection's Geoman data once, so the history records the
    // feature as it is now (it may have been moved or edited since it was
    // selected) and the delete below acts on the same data.
    const targets = selected.map((s) => {
      const geomanData =
        s.geomanData ?? this.findGeomanDataForFeature(s.feature);
      return {
        selection: s,
        geomanData,
        current: this.getGeomanFeature(geomanData) ?? s.feature,
      };
    });

    // A programmatic delete does not fire Geoman's feature_removed event, so
    // record it here or Undo skips it and reverts the previous action.
    this.recordSelectionDeleteOperation(targets.map((t) => t.current));

    // Guard against double-recording should Geoman emit feature_removed.
    const wasComposite = this.isPerformingCompositeOperation;
    this.isPerformingCompositeOperation = true;
    try {
      targets.forEach(({ selection: s, geomanData, current }) => {
        this.deleteGeomanFeatureData(geomanData, s.id);
        this.options.onFeatureDelete?.(s.id);
        this.lastDeletedFeature = current;
        this.lastDeletedFeatureId = s.id;
        this.logSelectedFeatureCollection("deleted", current);
      });
    } finally {
      this.isPerformingCompositeOperation = wasComposite;
    }

    this.clearSelection();
    this.refreshLabelLayoutIfActive();
  }

  /**
   * Record the deletion of the selected features as one undoable operation.
   *
   * @param features - The features being deleted.
   */
  private recordSelectionDeleteOperation(features: Feature[]): void {
    if (
      features.length === 0 ||
      !this.historyManager ||
      this.historyManager.isExecutingCommand() ||
      this.isPerformingCompositeOperation
    ) {
      return;
    }

    const context = this.getCommandContext();
    if (!context) {
      return;
    }

    if (features.length === 1) {
      this.historyManager.record(
        new DeleteFeatureCommand(features[0], context),
      );
      return;
    }

    const commands = features.map((f) => new DeleteFeatureCommand(f, context));
    this.historyManager.record(
      new CompositeCommand(commands, `Delete ${features.length} features`),
    );
  }

  private deleteGeomanFeatureData(
    geomanData?: GeomanFeatureData | null,
    fallbackId?: string | null,
  ): void {
    if (!this.geoman) return;

    if (geomanData) {
      try {
        this.geoman.features.delete(geomanData);
        return;
      } catch {
        // Continue with fallback delete
      }
      try {
        geomanData.delete();
        return;
      } catch {
        // Continue with fallback delete
      }
    }

    if (fallbackId) {
      this.deleteFeatureById(fallbackId);
    }
  }

  private deleteGeomanFeatures(features: Feature[]): void {
    features.forEach((feature) => {
      const geomanData = this.findGeomanDataForFeature(feature);
      const fallbackId = this.getGeomanIdFromFeature(feature);
      this.deleteGeomanFeatureData(geomanData, fallbackId ?? undefined);
      if (fallbackId) {
        this.options.onFeatureDelete?.(fallbackId);
      }
      this.lastDeletedFeature = feature;
      this.lastDeletedFeatureId = fallbackId ?? null;
      this.logSelectedFeatureCollection("deleted", feature);
    });
  }

  private clearGeomanTemporaryFeatures(): void {
    if (!this.geoman) return;

    try {
      if (typeof this.geoman.features.tmpForEach === "function") {
        this.geoman.features.tmpForEach((fd) => {
          try {
            fd.delete();
          } catch {
            // Ignore delete errors for temporary features
          }
        });
        return;
      }

      this.geoman.features.forEach((fd) => {
        if (fd.temporary) {
          try {
            fd.delete();
          } catch {
            // Ignore delete errors for temporary features
          }
        }
      });
    } catch {
      // Ignore cleanup errors
    }
  }

  // ============================================================================
  // Result Handlers
  // ============================================================================

  private getFeatureGeometrySignature(feature: Feature): string {
    return JSON.stringify(feature.geometry);
  }

  private addSuppressedCreateSignature(signature: string): void {
    this.suppressedCreateSignatures.set(
      signature,
      (this.suppressedCreateSignatures.get(signature) ?? 0) + 1,
    );
  }

  private releaseSuppressedCreateSignature(signature: string): void {
    const current = this.suppressedCreateSignatures.get(signature) ?? 0;
    if (current <= 1) {
      this.suppressedCreateSignatures.delete(signature);
    } else {
      this.suppressedCreateSignatures.set(signature, current - 1);
    }
  }

  private consumeSuppressedCreateSignature(feature: Feature): boolean {
    const sig = this.getFeatureGeometrySignature(feature);
    const count = this.suppressedCreateSignatures.get(sig) ?? 0;
    if (count > 0) {
      this.releaseSuppressedCreateSignature(sig);
      return true;
    }
    return false;
  }

  private syncHistoryButtonStates(): void {
    const history = this.getActiveHistory();
    if (!history) return;
    this.updateHistoryButtonStates(this.canUndo(), this.canRedo());
  }

  private trackInternalImport(
    imported: GeomanFeatureData | null | Promise<GeomanFeatureData | null>,
    feature: Feature,
    generation: number,
  ): void {
    const sig = this.getFeatureGeometrySignature(feature);
    if (
      imported &&
      typeof (imported as Promise<unknown>).then === "function"
    ) {
      let consumed = false;
      const cleanup = () => {
        if (this.geomanGeneration !== generation) return;
        this.pendingHistoryImports = Math.max(
          0,
          this.pendingHistoryImports - 1,
        );
        if (!consumed) {
          consumed = true;
          // Release any unused suppression token once synchronous event handlers run.
          Promise.resolve().then(() => {
            if (this.geomanGeneration === generation) {
              this.releaseSuppressedCreateSignature(sig);
            }
          });
        }
        this.syncHistoryButtonStates();
      };
      this.pendingHistoryImports++;
      this.syncHistoryButtonStates();
      (imported as Promise<GeomanFeatureData | null>).then(cleanup, cleanup);
    } else {
      // Synchronous import: any gm:create event has already fired.
      if (this.geomanGeneration === generation) {
        this.releaseSuppressedCreateSignature(sig);
      }
    }
  }

  private deleteImportedHandleOn(
    geoman: GeomanInstance,
    fd: GeomanFeatureData,
  ): void {
    try {
      geoman.features.delete(fd);
      return;
    } catch {
      // Fall through to fd.delete()
    }
    try {
      fd.delete();
    } catch {
      // Ignore rollback errors
    }
  }

  /**
   * Stage replacement feature imports before deleting originals or recording
   * history. If any required import fails or resolves to `null`, any already
   * imported replacements are rolled back and `onFailure` runs while leaving
   * originals and history untouched.
   */
  private stageCompositeReplacements(
    replacements: Feature[],
    onCommit: (importedHandles: GeomanFeatureData[]) => void,
    onFailure: (reason: string) => void,
  ): void {
    const geoman = this.geoman;
    const generation = this.geomanGeneration;
    if (!geoman) {
      onFailure("Geoman instance is not available");
      return;
    }

    if (replacements.length === 0) {
      onCommit([]);
      return;
    }

    const rawResults: Array<
      GeomanFeatureData | null | Promise<GeomanFeatureData | null>
    > = [];
    const signatures: string[] = [];
    let hasAsync = false;

    for (const feature of replacements) {
      const sig = this.getFeatureGeometrySignature(feature);
      signatures.push(sig);
      this.addSuppressedCreateSignature(sig);
      try {
        const res = geoman.features.importGeoJsonFeature(feature);
        if (res && typeof (res as Promise<unknown>).then === "function") {
          hasAsync = true;
        }
        rawResults.push(res);
      } catch {
        this.releaseSuppressedCreateSignature(sig);
        rawResults.push(null);
      }
    }

    const rollback = (handles: Array<GeomanFeatureData | null>) => {
      for (const fd of handles) {
        if (fd) this.deleteImportedHandleOn(geoman, fd);
      }
    };

    if (!hasAsync) {
      const handles = rawResults as Array<GeomanFeatureData | null>;
      signatures.forEach((sig) => {
        if (this.geomanGeneration === generation) {
          this.releaseSuppressedCreateSignature(sig);
        }
      });
      if (handles.some((fd) => !fd)) {
        rollback(handles);
        onFailure("Failed to import replacement feature");
        return;
      }
      onCommit(handles as GeomanFeatureData[]);
      return;
    }

    this.pendingHistoryImports++;
    this.syncHistoryButtonStates();

    const settledPromises = rawResults.map((res) =>
      res && typeof (res as Promise<unknown>).then === "function"
        ? (res as Promise<GeomanFeatureData | null>)
        : Promise.resolve(res as GeomanFeatureData | null),
    );

    Promise.allSettled(settledPromises).then((outcomes) => {
      const handles = outcomes.map((o) =>
        o.status === "fulfilled" ? o.value : null,
      );
      const allSucceeded =
        outcomes.every((o) => o.status === "fulfilled" && o.value !== null) &&
        this.geomanGeneration === generation &&
        this.geoman === geoman;

      if (this.geomanGeneration === generation) {
        this.pendingHistoryImports = Math.max(
          0,
          this.pendingHistoryImports - 1,
        );
        Promise.resolve().then(() => {
          if (this.geomanGeneration === generation) {
            signatures.forEach((sig) =>
              this.releaseSuppressedCreateSignature(sig),
            );
          }
        });
        this.syncHistoryButtonStates();
      }

      if (!allSucceeded) {
        rollback(handles);
        if (this.geomanGeneration === generation) {
          onFailure("Failed to import replacement feature");
        }
        return;
      }

      onCommit(handles as GeomanFeatureData[]);
    });
  }

  private handleSplitResult(result: SplitResult): void {
    if (!result.success) {
      console.warn("Split failed:", result.error);
      this.emitEvent("gm:split", result);
      return;
    }

    this.stageCompositeReplacements(
      result.parts,
      (importedHandles) => {
        this.isPerformingCompositeOperation = true;
        try {
          this.deleteGeomanFeatures([result.original]);
          this.clearGeomanTemporaryFeatures();
          this.clearSelection();
          result.parts.forEach((part) => {
            this.options.onFeatureCreate?.(part);
            this.lastCreatedFeature = part;
            this.logSelectedFeatureCollection("created", part);
          });
        } finally {
          this.isPerformingCompositeOperation = false;
        }

        const createCommands = this.recordCompositeOperation(
          [result.original],
          result.parts,
          "Split",
        );
        importedHandles.forEach((fd, index) => {
          createCommands[index]?.setFeatureId(String(fd.id));
        });

        this.emitEvent("gm:split", result);
        this.disableAllModes();
      },
      (reason) => {
        console.warn("Split failed:", reason);
        this.emitEvent("gm:split", {
          ...result,
          parts: [],
          success: false,
          error: reason,
        } satisfies SplitResult);
      },
    );
  }

  private handleUnionResult(result: UnionResult): void {
    if (!result.success || !result.result) {
      console.warn("Union failed:", result.error);
      this.emitEvent("gm:union", result);
      return;
    }

    const mergedFeature = result.result;
    this.stageCompositeReplacements(
      [mergedFeature],
      (importedHandles) => {
        this.isPerformingCompositeOperation = true;
        try {
          this.deleteGeomanFeatures(result.originals);
          this.clearGeomanTemporaryFeatures();
          this.clearSelection();
          this.options.onFeatureCreate?.(mergedFeature);
          this.lastCreatedFeature = mergedFeature;
          this.logSelectedFeatureCollection("created", mergedFeature);
        } finally {
          this.isPerformingCompositeOperation = false;
        }

        const createCommands = this.recordCompositeOperation(
          result.originals,
          [mergedFeature],
          "Union",
        );
        createCommands[0]?.setFeatureId(String(importedHandles[0].id));

        this.emitEvent("gm:union", result);
        this.disableAllModes();
      },
      (reason) => {
        console.warn("Union failed:", reason);
        this.emitEvent("gm:union", {
          ...result,
          result: null,
          success: false,
          error: reason,
        } satisfies UnionResult);
      },
    );
  }

  private handleDifferenceResult(result: DifferenceResult): void {
    if (!result.success) {
      console.warn("Difference failed:", result.error);
      this.emitEvent("gm:difference", result);
      return;
    }

    const deletedFeatures = [result.base, ...result.subtracted];
    const createdFeatures = result.result ? [result.result] : [];

    this.stageCompositeReplacements(
      createdFeatures,
      (importedHandles) => {
        this.isPerformingCompositeOperation = true;
        try {
          this.deleteGeomanFeatures(deletedFeatures);
          this.clearGeomanTemporaryFeatures();
          this.clearSelection();
          if (result.result) {
            this.options.onFeatureCreate?.(result.result);
            this.lastCreatedFeature = result.result;
            this.logSelectedFeatureCollection("created", result.result);
          }
        } finally {
          this.isPerformingCompositeOperation = false;
        }

        const createCommands = this.recordCompositeOperation(
          deletedFeatures,
          createdFeatures,
          "Difference",
        );
        if (importedHandles[0]) {
          createCommands[0]?.setFeatureId(String(importedHandles[0].id));
        }

        this.emitEvent("gm:difference", result);
        this.disableAllModes();
      },
      (reason) => {
        console.warn("Difference failed:", reason);
        this.emitEvent("gm:difference", {
          ...result,
          result: null,
          success: false,
          error: reason,
        } satisfies DifferenceResult);
      },
    );
  }

  private applySimplifyResult(
    result: SimplifyResult,
    options: { clearSelection: boolean; disableModes: boolean },
  ): void {
    result.result.id =
      this.getGeomanIdFromFeature(result.original) ?? result.result.id;

    this.stageCompositeReplacements(
      [result.result],
      (importedHandles) => {
        this.isPerformingCompositeOperation = true;
        try {
          this.deleteGeomanFeatures([result.original]);
          this.clearGeomanTemporaryFeatures();
          this.options.onFeatureEdit?.(result.result, result.original);
          this.lastEditedFeature = result.result;
        } finally {
          this.isPerformingCompositeOperation = false;
        }

        const createCommands = this.recordCompositeOperation(
          [result.original],
          [result.result],
          "Simplify",
        );
        createCommands[0]?.setFeatureId(String(importedHandles[0].id));

        this.emitEvent("gm:simplify", result);

        if (options.clearSelection) {
          this.clearSelection();
        }
        if (options.disableModes) {
          this.disableAllModes();
        }
      },
      (reason) => {
        console.warn("Simplify failed:", reason);
      },
    );
  }

  private handleLassoResult(result: LassoResult): void {
    // Get all features and filter by lasso
    const allFeatures = this.getFeatures().features;
    const selected = this.lassoFeature.selectWithinLasso(
      result.lasso,
      allFeatures,
    );

    this.selectFeatures(selected);
    this.emitEvent("gm:lassoend", { ...result, selected });
    this.disableAllModes();
  }

  // ============================================================================
  // UI Creation
  // ============================================================================

  /**
   * Create the toolbar UI
   */
  private createToolbar(): void {
    this.toolbar = document.createElement("div");
    this.toolbar.className = `${CSS_PREFIX}-toolbar ${CSS_PREFIX}-toolbar--${this.options.toolbarOrientation}`;

    // Add columns class for multi-column layout (only for vertical orientation)
    if (
      this.options.toolbarOrientation === "vertical" &&
      this.options.columns > 1
    ) {
      this.toolbar.classList.add(
        `${CSS_PREFIX}-toolbar--columns-${this.options.columns}`,
      );
    }

    // Add collapsed class if starting collapsed
    if (this.state.collapsed) {
      this.toolbar.classList.add(`${CSS_PREFIX}-toolbar--collapsed`);
    }

    // Collapse/expand button at the top
    const collapseBtn = this.createCollapseButton();
    this.toolbar.appendChild(collapseBtn);

    // Tool groups wrapper (can be hidden when collapsed)
    const toolsWrapper = document.createElement("div");
    toolsWrapper.className = `${CSS_PREFIX}-tools-wrapper`;

    // Draw tools group
    if (this.options.drawModes.length > 0) {
      const drawGroup = this.createToolGroup(
        "Draw",
        this.options.drawModes,
        "draw",
      );
      toolsWrapper.appendChild(drawGroup);
    }

    // Edit tools group (basic)
    const basicEditModes = this.options.editModes.filter(
      (m) => !ADVANCED_EDIT_MODES.includes(m),
    );
    if (basicEditModes.length > 0) {
      const editGroup = this.createToolGroup("Edit", basicEditModes, "edit");
      toolsWrapper.appendChild(editGroup);
    }

    // Advanced edit tools group
    const advancedModes = this.options.editModes.filter((m) =>
      ADVANCED_EDIT_MODES.includes(m),
    );
    if (advancedModes.length > 0) {
      const advancedGroup = this.createToolGroup(
        "Advanced",
        advancedModes,
        "edit",
      );
      toolsWrapper.appendChild(advancedGroup);
    }

    // History tools group (undo/redo)
    if (this.getActiveHistory()) {
      const historyGroup = this.createHistoryToolsGroup();
      toolsWrapper.appendChild(historyGroup);
    }

    // Helper tools group
    if (
      this.options.helperModes.includes("snapping") ||
      this.options.helperModes.includes("topology") ||
      this.options.showLockButton ||
      this.options.showSnapSettings ||
      this.options.showDimensionsButton ||
      this.options.showLabelCollisionButton ||
      this.options.showObjectHistoryButton
    ) {
      const helperGroup = this.createHelperToolsGroup();
      toolsWrapper.appendChild(helperGroup);
    }

    // File tools group (open/save GeoJSON)
    if (this.options.fileModes && this.options.fileModes.length > 0) {
      const fileGroup = this.createFileToolsGroup();
      toolsWrapper.appendChild(fileGroup);
    }

    const resetGroup = this.createResetToolsGroup();
    toolsWrapper.appendChild(resetGroup);

    this.toolbar.appendChild(toolsWrapper);

    // Apply initial collapsed state
    if (this.state.collapsed) {
      toolsWrapper.style.display = "none";
    }

    this.container.appendChild(this.toolbar);
    this.updateToolbarState();
  }

  /**
   * Create the collapse/expand button
   */
  private createCollapseButton(): HTMLElement {
    const btn = document.createElement("button");
    btn.className = `${CSS_PREFIX}-tool-button ${CSS_PREFIX}-collapse-btn`;
    btn.title = this.state.collapsed ? "Expand toolbar" : "Collapse toolbar";
    const editIcon =
      '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z" fill="currentColor"/></svg>';
    const collapseIcon =
      '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" fill="currentColor"/></svg>';
    btn.innerHTML = this.state.collapsed ? editIcon : collapseIcon;

    btn.addEventListener("click", () => {
      this.toggleCollapse();
      // Update button icon and title
      btn.innerHTML = this.state.collapsed ? editIcon : collapseIcon;
      btn.title = this.state.collapsed ? "Expand toolbar" : "Collapse toolbar";
    });

    return btn;
  }

  /**
   * Toggle toolbar collapsed state
   */
  toggleCollapse(): void {
    this.state.collapsed = !this.state.collapsed;

    if (this.toolbar) {
      // Toggle collapsed class on toolbar
      this.toolbar.classList.toggle(
        `${CSS_PREFIX}-toolbar--collapsed`,
        this.state.collapsed,
      );

      const wrapper = this.toolbar.querySelector(
        `.${CSS_PREFIX}-tools-wrapper`,
      ) as HTMLElement;
      if (wrapper) {
        wrapper.style.display = this.state.collapsed ? "none" : "";
      }

      const collapseBtn = this.toolbar.querySelector(
        `.${CSS_PREFIX}-collapse-btn`,
      ) as HTMLButtonElement | null;
      if (collapseBtn) {
        const editIcon =
          '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a.996.996 0 0 0 0-1.41l-2.34-2.34a.996.996 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z" fill="currentColor"/></svg>';
        const collapseIcon =
          '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" fill="currentColor"/></svg>';
        collapseBtn.innerHTML = this.state.collapsed ? editIcon : collapseIcon;
        collapseBtn.title = this.state.collapsed
          ? "Expand toolbar"
          : "Collapse toolbar";
      }
    }

    if (this.state.collapsed) {
      this.closeContextMenu();
      this.closeHelpPanel();
      if (this.state.selectedFeatures.length > 0) {
        this.clearSelection();
      }
      if (
        this.state.activeDrawMode ||
        this.state.activeEditMode ||
        this.isSelectMode ||
        this.pendingOperation
      ) {
        void this.disableAllModes();
      }
    }

    this._emitControlEvent(this.state.collapsed ? "collapse" : "expand");
  }

  /**
   * Check if toolbar is collapsed
   */
  isCollapsed(): boolean {
    return this.state.collapsed;
  }

  /**
   * Set toolbar collapsed state
   */
  setCollapsed(collapsed: boolean): void {
    if (this.state.collapsed !== collapsed) {
      this.toggleCollapse();
    }
  }

  /**
   * Expand the toolbar (show tools)
   */
  expand(): void {
    this.setCollapsed(false);
  }

  /**
   * Collapse the toolbar (hide tools)
   */
  collapse(): void {
    this.setCollapsed(true);
  }

  /**
   * Register an event handler.
   */
  on(event: string, handler: (data?: unknown) => void): void {
    if (!this._eventHandlers.has(event)) {
      this._eventHandlers.set(event, new Set());
    }
    this._eventHandlers.get(event)!.add(handler);
  }

  /**
   * Remove an event handler.
   */
  off(event: string, handler: (data?: unknown) => void): void {
    this._eventHandlers.get(event)?.delete(handler);
  }

  private _emitControlEvent(event: string, data?: unknown): void {
    const handlers = this._eventHandlers.get(event);
    if (handlers) {
      handlers.forEach((handler) => handler(data));
    }
  }

  /**
   * Create helper tools group (snapping toggle)
   */
  private createHelperToolsGroup(): HTMLElement {
    const group = document.createElement("div");
    group.className = `${CSS_PREFIX}-tool-group`;

    if (this.options.showLabels) {
      const groupLabel = document.createElement("div");
      groupLabel.className = `${CSS_PREFIX}-tool-group-label`;
      groupLabel.textContent = "Helper";
      group.appendChild(groupLabel);
    }

    const buttons = document.createElement("div");
    buttons.className = `${CSS_PREFIX}-tool-buttons`;

    // Snapping toggle button
    const snappingBtn = document.createElement("button");
    snappingBtn.className = `${CSS_PREFIX}-tool-button`;
    snappingBtn.dataset.helper = "snapping";
    snappingBtn.title = "Toggle Snapping";
    snappingBtn.innerHTML =
      '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M7 3h4v6H7V3zm6 0h4v6h-4V3zM7 9h4v3a3 3 0 0 0 6 0V9h4v3a7 7 0 0 1-14 0V9z" fill="currentColor"/></svg>';

    // Set initial state from instance property
    if (this.snappingEnabled) {
      snappingBtn.classList.add(`${CSS_PREFIX}-tool-button--active`);
    }

    // Toggle snapping on click (independent of other mode changes)
    snappingBtn.addEventListener("click", (e) => {
      e.stopPropagation(); // Prevent event bubbling
      this.toggleSnapping();
      snappingBtn.classList.toggle(
        `${CSS_PREFIX}-tool-button--active`,
        this.snappingEnabled,
      );
    });

    buttons.appendChild(snappingBtn);

    if (this.options.showSnapSettings) {
      const snapTargetsBtn = document.createElement("button");
      snapTargetsBtn.className = `${CSS_PREFIX}-tool-button`;
      snapTargetsBtn.dataset.helper = "snap-targets";
      snapTargetsBtn.setAttribute("aria-label", "Snap targets settings");
      snapTargetsBtn.title =
        "Snap targets (vertices, edges, midpoints, intersections, centers)";
      snapTargetsBtn.innerHTML =
        '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M12 2v3m0 14v3M2 12h3m14 0h3M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10zm0 3a2 2 0 1 1 0 4 2 2 0 0 1 0-4z" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
      snapTargetsBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.toggleSnapTargetsPanel();
      });
      buttons.appendChild(snapTargetsBtn);
    }

    if (this.options.helperModes.includes("topology")) {
      const topologyBtn = document.createElement("button");
      topologyBtn.className = `${CSS_PREFIX}-tool-button`;
      topologyBtn.dataset.helper = "topology";
      topologyBtn.title =
        "Toggle Topology (shared boundaries and shared-node editing)";
      topologyBtn.innerHTML =
        '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M3 3h8v8H3V3zm10 0h8v8h-8V3zM3 13h8v8H3v-8zm10 0h8v8h-8v-8zM9 9h6v6H9V9z" fill="currentColor"/></svg>';
      topologyBtn.classList.toggle(
        `${CSS_PREFIX}-tool-button--active`,
        this.topologyEnabled,
      );
      topologyBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.setTopology(!this.topologyEnabled);
        topologyBtn.classList.toggle(
          `${CSS_PREFIX}-tool-button--active`,
          this.topologyEnabled,
        );
      });
      buttons.appendChild(topologyBtn);
    }

    if (this.options.showLockButton) {
      const lockBtn = document.createElement("button");
      lockBtn.className = `${CSS_PREFIX}-tool-button`;
      lockBtn.dataset.helper = "lock";
      this.applyLockButtonDomState(lockBtn, this.isLayerLocked());
      lockBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.toggleLayerLock();
      });
      buttons.appendChild(lockBtn);
    }

    if (this.options.showDimensionsButton) {
      const dimBtn = document.createElement("button");
      dimBtn.className = `${CSS_PREFIX}-tool-button`;
      dimBtn.dataset.helper = "dimensions";
      dimBtn.setAttribute("aria-label", "Exact dimensions input");
      dimBtn.title = "Enter exact dimensions for drawing tools";
      dimBtn.innerHTML =
        '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M21 6H3c-1.1 0-2 .9-2 2v8c0 1.1.9 2 2 2h18c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2zm0 10H3V8h2v4h2V8h2v4h2V8h2v4h2V8h2v4h2V8h2v8z" fill="currentColor"/></svg>';
      dimBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.toggleDimensionsPanel();
      });
      buttons.appendChild(dimBtn);
    }

    if (this.options.showLabelCollisionButton) {
      const labelBtn = document.createElement("button");
      labelBtn.className = `${CSS_PREFIX}-tool-button`;
      labelBtn.dataset.helper = "label-collision";
      labelBtn.setAttribute("aria-label", "Toggle label collision avoidance");
      labelBtn.setAttribute(
        "aria-pressed",
        this.labelCollisionEnabled ? "true" : "false",
      );
      labelBtn.title = "Toggle label collision avoidance";
      labelBtn.classList.toggle(
        `${CSS_PREFIX}-tool-button--active`,
        this.labelCollisionEnabled,
      );
      labelBtn.innerHTML =
        '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M17.63 5.84C17.27 5.33 16.67 5 16 5L5 5.01C3.9 5.01 3 5.9 3 7v10c0 1.1.9 1.99 2 1.99L16 19c.67 0 1.27-.33 1.63-.84L22 12l-4.37-6.16zM16 17H5V7h11l3.55 5L16 17z" fill="currentColor"/></svg>';
      labelBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.toggleLabelCollisionAvoidance();
      });
      buttons.appendChild(labelBtn);
    }

    if (this.options.showObjectHistoryButton) {
      const objHistoryBtn = document.createElement("button");
      objHistoryBtn.className = `${CSS_PREFIX}-tool-button`;
      objHistoryBtn.dataset.helper = "object-history";
      objHistoryBtn.setAttribute("aria-label", "Object version history");
      objHistoryBtn.title = "Inspect persistent per-object version history";
      objHistoryBtn.innerHTML =
        '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M13 3a9 9 0 0 0-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42A8.954 8.954 0 0 0 13 21a9 9 0 0 0 0-18zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z" fill="currentColor"/></svg>';
      objHistoryBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.toggleObjectHistoryPanel();
      });
      buttons.appendChild(objHistoryBtn);
    }

    group.appendChild(buttons);
    return group;
  }

  private applyLockButtonDomState(
    lockBtn: HTMLButtonElement,
    locked: boolean,
  ): void {
    lockBtn.setAttribute("aria-pressed", locked ? "true" : "false");
    lockBtn.setAttribute(
      "aria-label",
      locked ? "Unlock layer geometry" : "Lock layer geometry",
    );
    lockBtn.title = locked
      ? "Unlock layer (re-enable geometry editing)"
      : "Lock layer (disable geometry changes while keeping display controls)";
    lockBtn.classList.toggle(`${CSS_PREFIX}-tool-button--active`, locked);
    lockBtn.innerHTML = locked
      ? '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2z" fill="currentColor"/></svg>'
      : '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6h2c0-1.66 1.34-3 3-3s3 1.34 3 3v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm0 12H6V10h12v10zm-6-3c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2z" fill="currentColor"/></svg>';
  }

  private createResetToolsGroup(): HTMLElement {
    const group = document.createElement("div");
    group.className = `${CSS_PREFIX}-tool-group`;

    if (this.options.showLabels) {
      const groupLabel = document.createElement("div");
      groupLabel.className = `${CSS_PREFIX}-tool-group-label`;
      groupLabel.textContent = "Reset";
      group.appendChild(groupLabel);
    }

    const buttons = document.createElement("div");
    buttons.className = `${CSS_PREFIX}-tool-buttons`;

    const resetBtn = document.createElement("button");
    resetBtn.className = `${CSS_PREFIX}-tool-button`;
    resetBtn.title = "Clear selection and disable tools";
    resetBtn.innerHTML =
      '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M12 5a7 7 0 1 1-6.32 4H3l3.5-3.5L10 9H7.74A5 5 0 1 0 12 7v2l3-3-3-3v2z" fill="currentColor"/></svg>';
    resetBtn.addEventListener("click", () => {
      this.disableAllModes();
      this.clearSelection();
      this.updateToolbarState();
    });

    buttons.appendChild(resetBtn);

    if (this.options.showHelpButton) {
      const helpBtn = document.createElement("button");
      helpBtn.className = `${CSS_PREFIX}-tool-button`;
      helpBtn.dataset.helper = "help";
      helpBtn.setAttribute("aria-label", "Tool help and shortcuts");
      helpBtn.title = "Tool help and keyboard shortcuts";
      helpBtn.innerHTML =
        '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M11 18h2v-2h-2v2zm1-16C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8zm0-14c-2.21 0-4 1.79-4 4h2c0-1.1.9-2 2-2s2 .9 2 2c0 2-3 1.75-3 5h2c0-2.25 3-2.5 3-5 0-2.21-1.79-4-4-4z" fill="currentColor"/></svg>';
      helpBtn.addEventListener("click", () => {
        this.toggleHelpPanel();
      });
      buttons.appendChild(helpBtn);
    }

    group.appendChild(buttons);
    return group;
  }

  /**
   * Create file tools group (open/save GeoJSON)
   */
  private createFileToolsGroup(): HTMLElement {
    const group = document.createElement("div");
    group.className = `${CSS_PREFIX}-tool-group`;

    if (this.options.showLabels) {
      const groupLabel = document.createElement("div");
      groupLabel.className = `${CSS_PREFIX}-tool-group-label`;
      groupLabel.textContent = "File";
      group.appendChild(groupLabel);
    }

    const buttons = document.createElement("div");
    buttons.className = `${CSS_PREFIX}-tool-buttons`;

    // Open button
    if (this.options.fileModes.includes("open")) {
      const openBtn = document.createElement("button");
      openBtn.className = `${CSS_PREFIX}-tool-button`;
      openBtn.dataset.file = "open";
      openBtn.title = "Open GeoJSON file";
      openBtn.innerHTML =
        '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M20 6h-8l-2-2H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2zm0 12H4V8h16v10z" fill="currentColor"/></svg>';
      openBtn.addEventListener("click", () => this.openFileDialog());
      buttons.appendChild(openBtn);
    }

    // Save button
    if (this.options.fileModes.includes("save")) {
      const saveBtn = document.createElement("button");
      saveBtn.className = `${CSS_PREFIX}-tool-button`;
      saveBtn.dataset.file = "save";
      saveBtn.title = "Save GeoJSON file";
      saveBtn.innerHTML =
        '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M17 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V7l-4-4zm2 16H5V5h11.17L19 7.83V19zm-7-7c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3zM6 6h9v4H6V6z" fill="currentColor"/></svg>';
      saveBtn.addEventListener("click", () => this.saveGeoJson());
      buttons.appendChild(saveBtn);
    }

    group.appendChild(buttons);
    return group;
  }

  /**
   * Setup hidden file input for file dialog
   */
  private setupFileInput(): void {
    this.fileInput = document.createElement("input");
    this.fileInput.type = "file";
    this.fileInput.accept =
      ".geojson,.json,application/geo+json,application/json";
    this.fileInput.style.display = "none";
    this.fileInput.addEventListener("change", (e) => this.handleFileSelect(e));
    document.body.appendChild(this.fileInput);
  }

  /**
   * Open file dialog to select GeoJSON file
   */
  openFileDialog(): void {
    if (this.fileInput) {
      this.fileInput.click();
    }
  }

  /**
   * Handle file selection from file dialog
   */
  private handleFileSelect(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];

    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (e) => {
      try {
        const content = e.target?.result as string;
        const geoJson = JSON.parse(content);
        await this.loadGeoJson(geoJson, file.name);
      } catch (error) {
        console.error("GeoEditor: Failed to load GeoJSON file:", error);

        const errorInfo = {
          filename: file.name,
          message: error instanceof Error ? error.message : String(error),
          error,
        };

        // Emit an event so applications can provide user-facing error feedback
        this.emitEvent("gm:geojsonloaderror", errorInfo);
      }
    };
    reader.readAsText(file);

    // Reset the input so the same file can be selected again
    input.value = "";
  }

  /**
   * Load GeoJSON data into the editor.
   *
   * Resolves once geoman has finished importing the features. This is `async`
   * because geoman's `deleteAll` and `importGeoJson` are asynchronous in current
   * geoman releases: awaiting them prevents a reload from racing the previous
   * clear, and lets the returned `count` reflect the actual import result rather
   * than a not-yet-resolved promise.
   *
   * @param geoJson - FeatureCollection or Feature to load
   * @param filename - Optional filename for logging
   * @returns Result of the load operation
   */
  async loadGeoJson(
    geoJson: FeatureCollection | Feature,
    filename: string = "loaded.geojson",
  ): Promise<GeoJsonLoadResult> {
    if (!this.geoman) {
      throw new Error("Geoman not initialized");
    }

    // Geoman initializes its feature sources asynchronously; importing before it
    // is ready fails with "Missing source for feature creation" and silently
    // drops the features. Wait for readiness when the running geoman exposes it.
    const geoman = this.geoman as {
      loaded?: boolean;
      waitForGeomanLoaded?: () => Promise<unknown>;
    };
    if (
      geoman.loaded === false &&
      typeof geoman.waitForGeomanLoaded === "function"
    ) {
      try {
        await geoman.waitForGeomanLoaded();
      } catch {
        /* best effort; the import below will surface a real failure */
      }
    }

    // Clear existing features (await so a reload cannot race the new import)
    try {
      await this.geoman.features.deleteAll();
    } catch {
      // Fallback: delete features one by one
      this.geoman.features.forEach((fd) => {
        try {
          fd.delete();
        } catch {
          /* ignore */
        }
      });
    }
    this.clearSelection();

    // Normalize to FeatureCollection
    let featureCollection: FeatureCollection;
    if (geoJson.type === "Feature") {
      featureCollection = {
        type: "FeatureCollection",
        features: [geoJson as Feature],
      };
    } else if (geoJson.type === "FeatureCollection") {
      featureCollection = geoJson as FeatureCollection;
    } else {
      throw new Error("Invalid GeoJSON: expected Feature or FeatureCollection");
    }

    // Import the features and wait for completion before reading the count.
    const importResult = (await this.geoman.features.importGeoJson(
      featureCollection,
    )) as GeomanImportResult;

    // Reconcile persistent per-object version history & detect external edits
    if (this.options.persistObjectHistory) {
      for (const loadedFeature of featureCollection.features) {
        const reconciled = this.objectHistoryStore.reconcileFeature(loadedFeature);
        if (reconciled.objectId && reconciled.revision) {
          const rec = this.objectHistoryStore.getRecord(reconciled.objectId);
          if (rec) {
            this.emitObjectHistoryChange({
              objectId: reconciled.objectId,
              reason: reconciled.externalEditDetected ? "external_edit" : "record",
              revision: reconciled.revision,
              record: rec,
            });
          }
        }
      }
      if (this.objectHistoryPanelEl) {
        this.renderObjectHistoryPanelContents();
      }
    }

    const result: GeoJsonLoadResult = {
      features: featureCollection.features,
      count: resolveImportedCount(
        importResult,
        featureCollection.features.length,
      ),
      filename,
    };

    // Fit bounds to show all features
    if (this.options.fitBoundsOnLoad && featureCollection.features.length > 0) {
      this.fitBoundsToFeatures(featureCollection);
    }

    // Call callback
    this.options.onGeoJsonLoad?.(result);

    // Emit event
    this.emitEvent("gm:geojsonload", result);

    console.log(`GeoEditor: Loaded ${result.count} features from ${filename}`);

    return result;
  }

  /**
   * Fit the map bounds to show all features in a FeatureCollection
   */
  private fitBoundsToFeatures(featureCollection: FeatureCollection): void {
    if (
      !featureCollection.features ||
      featureCollection.features.length === 0
    ) {
      return;
    }

    try {
      // Calculate bounding box using turf.bbox
      const bbox = turf.bbox(featureCollection) as [
        number,
        number,
        number,
        number,
      ];

      // Check if bbox is valid (not infinite or NaN)
      if (!this.isValidBBox(bbox)) {
        console.warn("GeoEditor: Invalid bounding box for loaded features");
        return;
      }

      // Convert to LngLatBoundsLike format: [[west, south], [east, north]]
      const bounds: [[number, number], [number, number]] = [
        [bbox[0], bbox[1]], // southwest
        [bbox[2], bbox[3]], // northeast
      ];

      // Apply fitBounds with configured options
      this.map.fitBounds(bounds, {
        padding: 50,
        maxZoom: 18,
        duration: 500,
      });
    } catch (error) {
      console.warn("GeoEditor: Failed to fit bounds to features:", error);
    }
  }

  /**
   * Check if a bounding box is valid
   */
  private isValidBBox(bbox: [number, number, number, number]): boolean {
    return (
      bbox.every((v) => isFinite(v) && !isNaN(v)) &&
      bbox[0] <= bbox[2] && // west <= east
      bbox[1] <= bbox[3] // south <= north
    );
  }

  /**
   * Fit the map to show all current features
   */
  fitToAllFeatures(): void {
    const featureCollection = this.getFeatures();
    if (featureCollection.features.length === 0) {
      console.warn("GeoEditor: No features to fit bounds to");
      return;
    }
    this.fitBoundsToFeatures(featureCollection);
  }

  /**
   * Save current features as GeoJSON file download
   * @param filename - Optional filename for download
   * @returns Result of the save operation
   */
  saveGeoJson(filename?: string): GeoJsonSaveResult {
    const rawCollection = this.getFeatures();
    const featureCollection: FeatureCollection = this.options.persistObjectHistory
      ? {
          type: "FeatureCollection",
          features: rawCollection.features.map((f) => {
            // Ensure current state is recorded before serializing embedded history
            const id = extractObjectId(f);
            if (id && !this.objectHistoryStore.getRecord(id)) {
              this.objectHistoryStore.recordRevision(f, {
                objectId: id,
                source: "local",
                summary: `Saved ${f.geometry?.type ?? "Feature"}`,
              });
            }
            return this.objectHistoryStore.embedHistoryIntoFeature(f);
          }),
        }
      : rawCollection;
    const saveFilename =
      filename || this.options.saveFilename || "features.geojson";

    // Create blob and download
    const blob = new Blob([JSON.stringify(featureCollection, null, 2)], {
      type: "application/geo+json",
    });

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = saveFilename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    // Mark the active layer as saved as well
    this.editableLayerManager.saveLayer(
      this.activeLayerId,
      featureCollection.features,
      { filename: saveFilename },
    );

    const result: GeoJsonSaveResult = {
      featureCollection,
      count: featureCollection.features.length,
      filename: saveFilename,
    };

    // Call callback
    this.options.onGeoJsonSave?.(result);

    // Emit event
    this.emitEvent("gm:geojsonsave", result);

    console.log(`GeoEditor: Saved ${result.count} features to ${saveFilename}`);

    return result;
  }

  /**
   * Toggle snapping on/off (independent of other modes)
   * Note: Snapping functionality requires Geoman Pro. In the free version,
   * this toggle tracks state but does not enable actual vertex snapping.
   */
  toggleSnapping(): void {
    this.snappingEnabled = !this.snappingEnabled;

    this.applySnappingState();
  }

  /**
   * Check if snapping is enabled
   */
  isSnappingEnabled(): boolean {
    return this.snappingEnabled;
  }

  /**
   * Set snapping state
   */
  setSnapping(enabled: boolean): void {
    this.snappingEnabled = enabled;
    this.applySnappingState();
    this.container
      ?.querySelector<HTMLElement>('[data-helper="snapping"]')
      ?.classList.toggle(
        `${CSS_PREFIX}-tool-button--active`,
        this.snappingEnabled,
      );
  }

  isTopologyEnabled(): boolean {
    return this.topologyEnabled;
  }

  setTopology(enabled: boolean): void {
    this.topologyEnabled = enabled;
    if (enabled && !this.snappingEnabled) {
      this.setSnapping(true);
    }
    this.container
      ?.querySelector<HTMLElement>('[data-helper="topology"]')
      ?.classList.toggle(
        `${CSS_PREFIX}-tool-button--active`,
        this.topologyEnabled,
      );
  }

  private applySnappingState(): void {
    // Snapping off means no snap target can be produced, so stop observing the
    // helper entirely rather than only dropping the current target.
    if (!this.snappingEnabled) {
      this.clearSnapObserver();
      this.clearSelectableSnapPatch();
      this.updateSnapFeedback(null);
    }
    this.applyGeomanSnappingMode();
    // Enabling snapping is what creates the helper, so attach after the toggle.
    if (this.snappingEnabled) {
      this.refreshSnapObserver();
      if (this.state.isDrawing || this.hasCustomSnapConfig) {
        this.syncSelectableSnapPatch();
      }
    }
  }

  // ============================================================================
  // Selectable Snap Targets & Live Visual Snap Feedback (Issue #80)
  // ============================================================================

  /**
   * Return the current user-selectable snap targets configuration.
   */
  getSnapTargets(): SnapTargetConfig {
    return { ...this.snapTargets };
  }

  /**
   * Update which snap targets (vertices, edges, midpoints, intersections, centers)
   * are active. Safe to call while actively drawing.
   */
  setSnapTargets(targets: Partial<SnapTargetConfig>): SnapTargetConfig {
    this.snapTargets = { ...this.snapTargets, ...targets };
    this.hasCustomSnapConfig = true;
    if (this.snappingEnabled) {
      this.syncSelectableSnapPatch();
    }
    this.refreshSnapTargetsPanelInputs();
    this.options.onSnapTargetsChange?.(
      { ...this.snapTargets },
      this.snapTolerance,
    );
    this.emitEvent("gm:snaptargetschange", {
      targets: { ...this.snapTargets },
      tolerance: this.snapTolerance,
    });
    return { ...this.snapTargets };
  }

  /**
   * Toggle a single snap target type on or off. Safe to call while drawing.
   */
  toggleSnapTarget(
    target: SnapTargetType,
    enabled?: boolean,
  ): SnapTargetConfig {
    const nextValue = enabled !== undefined ? enabled : !this.snapTargets[target];
    return this.setSnapTargets({ [target]: nextValue });
  }

  /**
   * Return the configured snap pixel tolerance.
   */
  getSnapTolerance(): number {
    return this.snapTolerance;
  }

  /**
   * Set the snap pixel tolerance. Safe to call while drawing.
   */
  setSnapTolerance(tolerancePx: number): void {
    if (!Number.isFinite(tolerancePx) || tolerancePx <= 0) return;
    this.snapTolerance = tolerancePx;
    this.hasCustomSnapConfig = true;
    const helper = this.getGeomanSnappingHelper();
    if (helper) {
      applySnapHelperTolerance(helper, tolerancePx);
    }
    if (this.snappingEnabled) {
      this.syncSelectableSnapPatch();
    }
    this.refreshSnapTargetsPanelInputs();
    this.options.onSnapTargetsChange?.(
      { ...this.snapTargets },
      this.snapTolerance,
    );
    this.emitEvent("gm:snaptargetschange", {
      targets: { ...this.snapTargets },
      tolerance: this.snapTolerance,
    });
  }

  /**
   * Get the latest resolved snap preview match (including target type and label).
   */
  getCurrentSnapMatch(): SnapMatch | null {
    return this.currentSnapMatch ? structuredClone(this.currentSnapMatch) : null;
  }

  /**
   * Resolve the best snap target at a given geographic/screen point against
   * current features, respecting selected targets and snap tolerance.
   */
  resolveSnapAtPoint(
    lngLat: [number, number],
    pointPx?: { x: number; y: number },
  ): SnapMatch | null {
    if (!this.snappingEnabled || !this.map || typeof this.map.project !== "function") {
      return null;
    }
    const features = this.getFeatures().features;
    const projected = pointPx ?? this.map.project(lngLat);
    return findBestSnapTarget(
      lngLat,
      { x: projected.x, y: projected.y },
      features,
      (coord) => {
        const p = this.map.project(coord);
        return { x: p.x, y: p.y };
      },
      this.snapTargets,
      this.snapTolerance,
    );
  }

  /**
   * Open, close, or toggle the floating snap-targets configuration panel.
   * Opening or changing settings never interrupts an in-progress draw.
   */
  toggleSnapTargetsPanel(force?: boolean): void {
    const shouldOpen =
      force !== undefined ? force : !this.snapTargetsPanelEl;
    if (!shouldOpen) {
      this.closeSnapTargetsPanel();
      return;
    }
    if (!this.container) return;
    if (this.snapTargetsPanelEl) {
      this.refreshSnapTargetsPanelInputs();
      return;
    }

    const panel = document.createElement("div");
    panel.className = `${CSS_PREFIX}-snap-panel`;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Snap targets");
    panel.addEventListener("mousedown", (e) => e.stopPropagation());
    panel.addEventListener("click", (e) => e.stopPropagation());

    const header = document.createElement("div");
    header.className = `${CSS_PREFIX}-snap-panel-header`;
    const title = document.createElement("span");
    title.textContent = "Snap Targets";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = `${CSS_PREFIX}-snap-panel-close`;
    closeBtn.setAttribute("aria-label", "Close snap targets");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", () => this.closeSnapTargetsPanel());
    header.appendChild(title);
    header.appendChild(closeBtn);
    panel.appendChild(header);

    const targetTypes: SnapTargetType[] = [
      "vertex",
      "edge",
      "midpoint",
      "intersection",
      "center",
    ];
    for (const type of targetTypes) {
      const row = document.createElement("label");
      row.className = `${CSS_PREFIX}-snap-target-row`;

      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.dataset.snapTarget = type;
      checkbox.checked = this.snapTargets[type];
      checkbox.addEventListener("change", () => {
        this.toggleSnapTarget(type, checkbox.checked);
      });

      const swatch = document.createElement("span");
      swatch.className = `${CSS_PREFIX}-snap-swatch ${CSS_PREFIX}-snap-swatch--${type}`;

      const labelText = document.createElement("span");
      labelText.textContent = SNAP_TARGET_LABELS[type];

      row.appendChild(checkbox);
      row.appendChild(swatch);
      row.appendChild(labelText);
      panel.appendChild(row);
    }

    const tolRow = document.createElement("div");
    tolRow.className = `${CSS_PREFIX}-snap-tolerance-row`;
    const tolLabel = document.createElement("label");
    tolLabel.textContent = "Tolerance (px)";
    const tolInput = document.createElement("input");
    tolInput.type = "number";
    tolInput.min = "1";
    tolInput.max = "100";
    tolInput.step = "1";
    tolInput.value = String(this.snapTolerance);
    tolInput.dataset.snapTolerance = "true";
    tolInput.className = `${CSS_PREFIX}-snap-tolerance-input`;
    tolInput.addEventListener("change", () => {
      const parsed = Number(tolInput.value);
      if (Number.isFinite(parsed) && parsed > 0) {
        this.setSnapTolerance(parsed);
      } else {
        tolInput.value = String(this.snapTolerance);
      }
    });
    tolRow.appendChild(tolLabel);
    tolRow.appendChild(tolInput);
    panel.appendChild(tolRow);

    this.container.appendChild(panel);
    this.snapTargetsPanelEl = panel;
    this.container
      .querySelector<HTMLElement>('[data-helper="snap-targets"]')
      ?.classList.add(`${CSS_PREFIX}-tool-button--active`);
  }

  closeSnapTargetsPanel(): void {
    if (this.snapTargetsPanelEl) {
      this.snapTargetsPanelEl.remove();
      this.snapTargetsPanelEl = null;
    }
    this.container
      ?.querySelector<HTMLElement>('[data-helper="snap-targets"]')
      ?.classList.remove(`${CSS_PREFIX}-tool-button--active`);
  }

  private refreshSnapTargetsPanelInputs(): void {
    if (!this.snapTargetsPanelEl) return;
    const boxes = this.snapTargetsPanelEl.querySelectorAll<HTMLInputElement>(
      "input[data-snap-target]",
    );
    boxes.forEach((box) => {
      const key = box.dataset.snapTarget as SnapTargetType | undefined;
      if (key && key in this.snapTargets) {
        box.checked = this.snapTargets[key];
      }
    });
    const tolInput = this.snapTargetsPanelEl.querySelector<HTMLInputElement>(
      'input[data-snap-tolerance="true"]',
    );
    if (tolInput) {
      tolInput.value = String(this.snapTolerance);
    }
  }

  private getGeomanSnappingHelper(): SnapHelperLike | null {
    return (
      (
        this.geoman as {
          actionInstances?: { helper__snapping?: SnapHelperLike };
        } | null
      )?.actionInstances?.helper__snapping ?? null
    );
  }

  private syncSelectableSnapPatch(): void {
    if (!this.snappingEnabled || this.snapObserverRemoved) {
      this.clearSelectableSnapPatch();
      return;
    }
    const helper = this.getGeomanSnappingHelper();
    if (!helper) {
      this.clearSelectableSnapPatch();
      return;
    }
    if (helper === this.patchedSelectableSnapHelper && this.detachSelectableSnap) {
      applySnapHelperTolerance(helper, this.snapTolerance);
      return;
    }
    this.clearSelectableSnapPatch();
    const detach = attachSelectableSnapTargets(
      helper,
      (lngLat, point) => {
        let pt: { x: number; y: number } | undefined;
        if (Array.isArray(point) && typeof point[0] === "number" && typeof point[1] === "number") {
          pt = { x: point[0], y: point[1] };
        } else if (
          point &&
          typeof (point as unknown as { x?: unknown }).x === "number" &&
          typeof (point as unknown as { y?: unknown }).y === "number"
        ) {
          pt = {
            x: (point as unknown as { x: number }).x,
            y: (point as unknown as { y: number }).y,
          };
        }
        return this.resolveSnapAtPoint(lngLat, pt);
      },
      () => this.snapTolerance,
      (match) => this.updateSnapFeedback(match),
      () => this.snapTargets.vertex,
      () => Boolean(this.options.snapEventsEnabled && !this.hasCustomSnapConfig),
    );
    if (detach) {
      this.detachSelectableSnap = detach;
      this.patchedSelectableSnapHelper = helper;
    }
  }

  private clearSelectableSnapPatch(): void {
    this.detachSelectableSnap?.();
    this.detachSelectableSnap = null;
    this.patchedSelectableSnapHelper = null;
  }

  private setupSnapFeedbackHandler(): void {
    if (!this.map || typeof this.map.on !== "function") return;
    this.boundSnapPreviewMove = (e: MapMouseEvent) => {
      if (
        !this.options.showSnapFeedback ||
        !this.snappingEnabled ||
        !this.state.isDrawing
      ) {
        if (this.currentSnapMatch) {
          this.updateSnapFeedback(null);
        }
        return;
      }
      const lngLat: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      const match = this.resolveSnapAtPoint(lngLat, {
        x: e.point.x,
        y: e.point.y,
      });
      this.updateSnapFeedback(match);
    };
    this.boundSnapPreviewLeave = () => {
      this.updateSnapFeedback(null);
    };
    this.map.on("mousemove", this.boundSnapPreviewMove);
    const mapContainer = this.map.getContainer?.();
    if (mapContainer && typeof mapContainer.addEventListener === "function") {
      mapContainer.addEventListener("mouseleave", this.boundSnapPreviewLeave);
    }
  }

  private removeSnapFeedbackHandler(): void {
    if (this.map && typeof this.map.off === "function") {
      if (this.boundSnapPreviewMove) {
        this.map.off("mousemove", this.boundSnapPreviewMove);
      }
    }
    const mapContainer = this.map?.getContainer?.();
    if (
      mapContainer &&
      typeof mapContainer.removeEventListener === "function" &&
      this.boundSnapPreviewLeave
    ) {
      mapContainer.removeEventListener(
        "mouseleave",
        this.boundSnapPreviewLeave,
      );
    }
    this.boundSnapPreviewMove = null;
    this.boundSnapPreviewLeave = null;
    if (this.snapFeedbackEl) {
      this.snapFeedbackEl.remove();
      this.snapFeedbackEl = null;
    }
    this.currentSnapMatch = null;
  }

  private updateSnapFeedback(match: SnapMatch | null): void {
    const prevKey = this.currentSnapMatch
      ? `${this.currentSnapMatch.targetType}:${this.currentSnapMatch.coordinate[0]},${this.currentSnapMatch.coordinate[1]}`
      : "";
    const nextKey = match
      ? `${match.targetType}:${match.coordinate[0]},${match.coordinate[1]}`
      : "";
    this.currentSnapMatch = match;

    if (this.options.showSnapFeedback && this.map) {
      if (match && typeof this.map.project === "function") {
        const el = this.ensureSnapFeedbackElement();
        if (el) {
          const px = this.map.project(match.coordinate);
          el.style.left = `${px.x}px`;
          el.style.top = `${px.y}px`;
          el.className = `${CSS_PREFIX}-snap-feedback ${CSS_PREFIX}-snap-feedback--visible ${CSS_PREFIX}-snap-feedback--${match.targetType}`;
          el.dataset.snapTargetType = match.targetType;
          const badge = el.querySelector<HTMLElement>(
            `.${CSS_PREFIX}-snap-badge`,
          );
          if (badge) {
            badge.textContent = match.label;
          }
        }
      } else if (this.snapFeedbackEl) {
        this.snapFeedbackEl.className = `${CSS_PREFIX}-snap-feedback`;
        delete this.snapFeedbackEl.dataset.snapTargetType;
      }
    }

    if (prevKey !== nextKey && typeof this.map?.getContainer === "function") {
      this.emitEvent("gm:snapfeedback", match ? structuredClone(match) : null);
    }
  }

  private ensureSnapFeedbackElement(): HTMLDivElement | null {
    if (this.snapFeedbackEl) return this.snapFeedbackEl;
    const mapContainer = this.map?.getContainer?.();
    if (!mapContainer) return null;
    const el = document.createElement("div");
    el.className = `${CSS_PREFIX}-snap-feedback`;
    el.setAttribute("aria-live", "polite");
    const marker = document.createElement("span");
    marker.className = `${CSS_PREFIX}-snap-marker`;
    const badge = document.createElement("span");
    badge.className = `${CSS_PREFIX}-snap-badge`;
    el.appendChild(marker);
    el.appendChild(badge);
    mapContainer.appendChild(el);
    this.snapFeedbackEl = el;
    return el;
  }

  // ============================================================================
  // Exact Numeric Dimensions Input & Live Preview (Issue #79)
  // ============================================================================

  getExactDimensionUnit(): DistanceUnit {
    return this.exactDimensionUnit;
  }

  setExactDimensionUnit(unit: DistanceUnit): void {
    const prevUnit = this.exactDimensionUnit;
    if (prevUnit === unit) return;
    const tool = this.getActiveDimensionTool();
    if (tool) {
      for (const field of DIMENSION_TOOL_FIELDS[tool]) {
        const val = this.exactDimensionValues[field.key];
        if (field.isDistance && typeof val === "number" && Number.isFinite(val)) {
          this.exactDimensionValues[field.key] = Number(
            fromMeters(toMeters(val, prevUnit), unit).toFixed(3),
          );
        }
      }
    }
    this.exactDimensionUnit = unit;
    this.exactDimensionValues.unit = unit;
    if (this.dimensionsPanelEl) {
      this.renderDimensionsPanelContents();
      this.updateExactDimensionsPreviewFromState();
    }
  }

  setExactDimensionAnchor(lngLat: [number, number]): void {
    this.exactDimensionAnchor = [lngLat[0], lngLat[1]];
    if (this.dimensionsPanelEl) {
      this.updateExactDimensionsPreviewFromState();
    }
  }

  getExactDimensionPreview(): Feature | null {
    return this.exactDimensionPreviewFeature
      ? structuredClone(this.exactDimensionPreviewFeature)
      : null;
  }

  previewExactDimensions(
    tool: ExactDimensionTool,
    values: ExactDimensionValues,
    anchor?: [number, number],
  ): Feature | null {
    const resolvedAnchor = anchor ?? this.resolveDimensionAnchor();
    if (!resolvedAnchor) return null;
    const feature = buildExactDimensionFeature(
      tool,
      resolvedAnchor,
      { ...values, unit: values.unit ?? this.exactDimensionUnit },
      { massingHeightProperty: this.options.massingHeightProperty },
    );
    if (!feature) {
      this.clearExactDimensionsPreview();
      return null;
    }
    this.exactDimensionPreviewFeature = feature;
    this.renderExactDimensionsPreviewLayer(feature);
    return structuredClone(feature);
  }

  clearExactDimensionsPreview(): void {
    this.exactDimensionPreviewFeature = null;
    if (!this.map || typeof this.map.getSource !== "function") return;
    const srcId = `${CSS_PREFIX}-dimensions-preview`;
    try {
      const source = this.map.getSource(srcId) as GeoJSONSource | undefined;
      if (source && typeof source.setData === "function") {
        source.setData({ type: "FeatureCollection", features: [] });
      }
    } catch {
      // Ignore if map style is unavailable
    }
  }

  /**
   * Validate, build, and commit an exact-dimension feature into Geoman and
   * record it in HistoryManager so undo/redo behave identically to pointer edits.
   */
  applyExactDimensions(
    tool: ExactDimensionTool,
    values: ExactDimensionValues,
    anchor?: [number, number],
  ): ExactDimensionApplyResult {
    const resolvedValues: ExactDimensionValues = {
      ...values,
      unit: values.unit ?? this.exactDimensionUnit,
    };
    if (this.isLayerLocked()) {
      return {
        success: false,
        tool,
        values: resolvedValues,
        errors: { layer: "Active layer is locked" },
      };
    }
    const validation = validateExactDimensions(tool, resolvedValues);
    if (!validation.valid) {
      return {
        success: false,
        tool,
        values: resolvedValues,
        errors: validation.errors,
      };
    }

    const resolvedAnchor = anchor ?? this.resolveDimensionAnchor();
    if (!resolvedAnchor) {
      return {
        success: false,
        tool,
        values: resolvedValues,
        errors: { anchor: "No map anchor coordinate available" },
      };
    }

    const feature = buildExactDimensionFeature(
      tool,
      resolvedAnchor,
      resolvedValues,
      { massingHeightProperty: this.options.massingHeightProperty },
    );
    if (!feature) {
      return {
        success: false,
        tool,
        values: resolvedValues,
        errors: { geometry: "Could not build geometry from dimensions" },
      };
    }

    if (this.activeLayerId !== "default") {
      const activeLayer = this.editableLayerManager.getLayer(this.activeLayerId);
      feature.properties = {
        ...(feature.properties ?? {}),
        __layer_id: this.activeLayerId,
        __layer_kind: activeLayer?.kind ?? "vector",
      };
    }

    let importedResult:
      | GeomanFeatureData
      | null
      | Promise<GeomanFeatureData | null>
      | undefined;
    const context = this.getCommandContext();
    if (context) {
      const wasComposite = this.isPerformingCompositeOperation;
      this.isPerformingCompositeOperation = true;
      try {
        importedResult = context.featuresApi.importGeoJsonFeature(feature);
      } finally {
        this.isPerformingCompositeOperation = wasComposite;
      }
      const cmd = new CreateFeatureCommand(feature, context);
      if (importedResult) {
        cmd.trackImported(importedResult);
      }
      this.recordHistoryCommand(cmd);
    } else if (this.geoman) {
      const wasComposite = this.isPerformingCompositeOperation;
      this.isPerformingCompositeOperation = true;
      try {
        this.geoman.features.importGeoJsonFeature(feature);
      } finally {
        this.isPerformingCompositeOperation = wasComposite;
      }
      this.recordCreateOperation(feature);
    } else {
      this.recordCreateOperation(feature);
    }

    this.clearExactDimensionsPreview();
    this.lastCreatedFeature = feature;
    this.options.onFeatureCreate?.(feature);
    this.emitEvent("gm:create", { feature });

    const result: ExactDimensionApplyResult = {
      success: true,
      tool,
      feature,
      values: resolvedValues,
    };
    this.options.onExactDimensionApply?.(result);
    this.emitEvent("gm:exactdimensionapply", result);
    return result;
  }

  toggleDimensionsPanel(force?: boolean): void {
    const shouldOpen =
      force !== undefined ? force : !this.dimensionsPanelEl;
    if (!shouldOpen) {
      this.closeDimensionsPanel();
      return;
    }
    if (!this.container) return;
    if (!this.dimensionsPanelEl) {
      const panel = document.createElement("div");
      panel.className = `${CSS_PREFIX}-dimensions-panel`;
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-label", "Exact dimensions");
      panel.addEventListener("mousedown", (e) => e.stopPropagation());
      panel.addEventListener("click", (e) => e.stopPropagation());
      this.container.appendChild(panel);
      this.dimensionsPanelEl = panel;
    }
    this.container
      .querySelector<HTMLElement>('[data-helper="dimensions"]')
      ?.classList.add(`${CSS_PREFIX}-tool-button--active`);

    const tool = this.getActiveDimensionTool();
    if (tool && Object.keys(this.exactDimensionValues).length === 0) {
      this.exactDimensionValues = getDefaultDimensionValues(
        tool,
        this.exactDimensionUnit,
      );
    }
    this.renderDimensionsPanelContents();
    this.updateExactDimensionsPreviewFromState();
  }

  closeDimensionsPanel(): void {
    if (this.dimensionsPanelEl) {
      this.dimensionsPanelEl.remove();
      this.dimensionsPanelEl = null;
    }
    this.clearExactDimensionsPreview();
    this.container
      ?.querySelector<HTMLElement>('[data-helper="dimensions"]')
      ?.classList.remove(`${CSS_PREFIX}-tool-button--active`);
  }

  private getActiveDimensionTool(): ExactDimensionTool | null {
    return isExactDimensionTool(this.state.activeDrawMode)
      ? this.state.activeDrawMode
      : null;
  }

  private resolveDimensionAnchor(): [number, number] | null {
    if (this.exactDimensionAnchor) return this.exactDimensionAnchor;
    if (this.map && typeof this.map.getCenter === "function") {
      const center = this.map.getCenter();
      return [center.lng, center.lat];
    }
    return [0, 0];
  }

  private renderDimensionsPanelContents(): void {
    const panel = this.dimensionsPanelEl;
    if (!panel) return;
    panel.innerHTML = "";

    const header = document.createElement("div");
    header.className = `${CSS_PREFIX}-dimensions-header`;
    const tool = this.getActiveDimensionTool();
    const title = document.createElement("span");
    title.textContent = tool
      ? `Exact Dimensions: ${this.getModeLabel(tool)}`
      : "Exact Dimensions";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = `${CSS_PREFIX}-dimensions-close`;
    closeBtn.setAttribute("aria-label", "Close exact dimensions");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", () => this.closeDimensionsPanel());
    header.appendChild(title);
    header.appendChild(closeBtn);
    panel.appendChild(header);

    if (!tool) {
      const hint = document.createElement("div");
      hint.className = `${CSS_PREFIX}-dimensions-hint`;
      hint.textContent =
        "Select Circle, Rectangle, Ellipse, Line, Polygon, or Massing to enter exact dimensions.";
      panel.appendChild(hint);
      return;
    }

    // Unit selector
    const unitRow = document.createElement("div");
    unitRow.className = `${CSS_PREFIX}-dimensions-row`;
    const unitLabel = document.createElement("label");
    unitLabel.textContent = "Unit";
    const unitSelect = document.createElement("select");
    unitSelect.className = `${CSS_PREFIX}-dimensions-select`;
    unitSelect.dataset.dimensionUnit = "true";
    for (const u of ["m", "km", "ft", "mi"] as DistanceUnit[]) {
      const opt = document.createElement("option");
      opt.value = u;
      opt.textContent = u;
      opt.selected = u === this.exactDimensionUnit;
      unitSelect.appendChild(opt);
    }
    unitSelect.addEventListener("change", () => {
      this.setExactDimensionUnit(unitSelect.value as DistanceUnit);
    });
    unitRow.appendChild(unitLabel);
    unitRow.appendChild(unitSelect);
    panel.appendChild(unitRow);

    const errorEl = document.createElement("div");
    errorEl.className = `${CSS_PREFIX}-dimensions-error`;
    errorEl.style.display = "none";

    const applyBtn = document.createElement("button");
    applyBtn.type = "button";
    applyBtn.className = `${CSS_PREFIX}-dimensions-apply`;
    applyBtn.dataset.dimensionApply = "true";
    applyBtn.textContent = "Apply";

    const syncValidationAndPreview = (): void => {
      const check = validateExactDimensions(tool, {
        ...this.exactDimensionValues,
        unit: this.exactDimensionUnit,
      });
      applyBtn.disabled = !check.valid || this.isLayerLocked();
      if (!check.valid) {
        errorEl.textContent = Object.values(check.errors)[0] ?? "Invalid input";
        errorEl.style.display = "block";
        this.clearExactDimensionsPreview();
      } else {
        errorEl.textContent = "";
        errorEl.style.display = "none";
        this.updateExactDimensionsPreviewFromState();
      }
      panel
        .querySelectorAll<HTMLInputElement>("input[data-dimension-field]")
        .forEach((inp) => {
          const key = inp.dataset.dimensionField!;
          inp.classList.toggle(
            `${CSS_PREFIX}-dimensions-input--invalid`,
            Boolean(check.errors[key]),
          );
        });
    };

    for (const field of DIMENSION_TOOL_FIELDS[tool]) {
      const row = document.createElement("div");
      row.className = `${CSS_PREFIX}-dimensions-row`;
      const label = document.createElement("label");
      label.textContent = field.isDistance
        ? `${field.label} (${this.exactDimensionUnit})`
        : field.label;
      const input = document.createElement("input");
      input.type = "number";
      input.className = `${CSS_PREFIX}-dimensions-input`;
      input.dataset.dimensionField = field.key;
      if (field.step !== undefined) input.step = String(field.step);
      if (field.min !== undefined) input.min = String(field.min);
      if (field.max !== undefined) input.max = String(field.max);
      const currentVal = this.exactDimensionValues[field.key];
      input.value =
        currentVal !== undefined && Number.isFinite(currentVal)
          ? String(currentVal)
          : String(field.defaultValue);

      input.addEventListener("input", () => {
        const parsed = input.value.trim() === "" ? Number.NaN : Number(input.value);
        this.exactDimensionValues[field.key] = parsed;
        syncValidationAndPreview();
      });
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          if (!applyBtn.disabled) {
            this.applyExactDimensions(tool, {
              ...this.exactDimensionValues,
              unit: this.exactDimensionUnit,
            });
          }
        }
      });

      row.appendChild(label);
      row.appendChild(input);
      panel.appendChild(row);
    }

    panel.appendChild(errorEl);

    const actions = document.createElement("div");
    actions.className = `${CSS_PREFIX}-dimensions-actions`;
    applyBtn.addEventListener("click", () => {
      this.applyExactDimensions(tool, {
        ...this.exactDimensionValues,
        unit: this.exactDimensionUnit,
      });
    });

    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = `${CSS_PREFIX}-dimensions-clear`;
    clearBtn.textContent = "Clear";
    clearBtn.addEventListener("click", () => {
      this.clearExactDimensionsPreview();
    });

    actions.appendChild(applyBtn);
    actions.appendChild(clearBtn);
    panel.appendChild(actions);

    syncValidationAndPreview();
  }

  private updateExactDimensionsPreviewFromState(): void {
    const tool = this.getActiveDimensionTool();
    if (!tool) {
      this.clearExactDimensionsPreview();
      return;
    }
    this.previewExactDimensions(tool, {
      ...this.exactDimensionValues,
      unit: this.exactDimensionUnit,
    });
  }

  private renderExactDimensionsPreviewLayer(feature: Feature): void {
    if (!this.map || typeof this.map.getSource !== "function") return;
    const srcId = `${CSS_PREFIX}-dimensions-preview`;
    const fillId = `${CSS_PREFIX}-dimensions-preview-fill`;
    const lineId = `${CSS_PREFIX}-dimensions-preview-line`;
    const fc: FeatureCollection = { type: "FeatureCollection", features: [feature] };

    try {
      const existing = this.map.getSource(srcId) as GeoJSONSource | undefined;
      if (existing && typeof existing.setData === "function") {
        existing.setData(fc);
        return;
      }
      if (typeof this.map.addSource === "function") {
        this.map.addSource(srcId, { type: "geojson", data: fc });
      }
      if (typeof this.map.addLayer === "function") {
        if (!this.map.getLayer(fillId)) {
          this.map.addLayer({
            id: fillId,
            type: "fill",
            source: srcId,
            filter: ["==", "$type", "Polygon"],
            paint: {
              "fill-color": "#2563eb",
              "fill-opacity": 0.16,
            },
          });
        }
        if (!this.map.getLayer(lineId)) {
          this.map.addLayer({
            id: lineId,
            type: "line",
            source: srcId,
            paint: {
              "line-color": "#2563eb",
              "line-width": 2.5,
              "line-dasharray": [3, 2],
            },
          });
        }
      }
    } catch {
      // Ignore when map style is not loaded yet
    }
  }

  private setupDimensionsPointerSync(): void {
    if (!this.map || typeof this.map.on !== "function") return;
    this.boundDimensionsClick = (e: MapMouseEvent) => {
      if (!this.dimensionsPanelEl) return;
      const tool = this.getActiveDimensionTool();
      if (!tool) return;
      this.exactDimensionAnchor = [e.lngLat.lng, e.lngLat.lat];
      this.updateExactDimensionsPreviewFromState();
    };
    this.boundDimensionsMove = (e: MapMouseEvent) => {
      if (!this.dimensionsPanelEl || !this.exactDimensionAnchor) return;
      const tool = this.getActiveDimensionTool();
      if (!tool) return;
      // Only sync pointer dimensions when user is not actively typing in a panel field
      if (
        document.activeElement &&
        this.dimensionsPanelEl.contains(document.activeElement)
      ) {
        return;
      }
      const synced = deriveDimensionsFromPointer(
        tool,
        this.exactDimensionAnchor,
        [e.lngLat.lng, e.lngLat.lat],
        this.exactDimensionUnit,
        this.exactDimensionValues,
      );
      this.exactDimensionValues = synced;
      this.syncDimensionsPanelInputValues();
      this.previewExactDimensions(tool, synced, this.exactDimensionAnchor);
    };
    this.map.on("click", this.boundDimensionsClick);
    this.map.on("mousemove", this.boundDimensionsMove);
  }

  private removeDimensionsPointerSync(): void {
    if (this.map && typeof this.map.off === "function") {
      if (this.boundDimensionsClick) {
        this.map.off("click", this.boundDimensionsClick);
      }
      if (this.boundDimensionsMove) {
        this.map.off("mousemove", this.boundDimensionsMove);
      }
    }
    this.boundDimensionsClick = null;
    this.boundDimensionsMove = null;
  }

  private syncDimensionsPanelInputValues(): void {
    if (!this.dimensionsPanelEl) return;
    const inputs = this.dimensionsPanelEl.querySelectorAll<HTMLInputElement>(
      "input[data-dimension-field]",
    );
    inputs.forEach((inp) => {
      const key = inp.dataset.dimensionField as keyof Omit<
        ExactDimensionValues,
        "unit"
      >;
      const val = this.exactDimensionValues[key];
      if (typeof val === "number" && Number.isFinite(val)) {
        inp.value = String(val);
      }
    });
  }

  // ============================================================================
  // Optional Label Collision Avoidance (Issue #81)
  // ============================================================================

  isLabelCollisionAvoidanceEnabled(): boolean {
    return this.labelCollisionEnabled;
  }

  setLabelCollisionAvoidance(enabled: boolean): LabelPlacementResult {
    this.labelCollisionEnabled = enabled;
    const btn = this.container?.querySelector<HTMLButtonElement>(
      '[data-helper="label-collision"]',
    );
    if (btn) {
      btn.setAttribute("aria-pressed", enabled ? "true" : "false");
      btn.classList.toggle(`${CSS_PREFIX}-tool-button--active`, enabled);
    }
    return this.refreshLabelLayout();
  }

  toggleLabelCollisionAvoidance(): boolean {
    const next = !this.labelCollisionEnabled;
    this.setLabelCollisionAvoidance(next);
    return next;
  }

  getLabelPlacements(): LabelPlacementResult {
    if (!this.lastLabelLayout) {
      return this.refreshLabelLayout();
    }
    return structuredClone(this.lastLabelLayout);
  }

  /**
   * Manually position a label by pixel offset from its feature anchor.
   * Never modifies the underlying feature geometry.
   */
  setLabelManualOffset(
    featureId: string,
    offset: [number, number],
  ): LabelPlacementResult {
    this.manualLabelOffsets.set(String(featureId), [offset[0], offset[1]]);
    return this.refreshLabelLayout();
  }

  /**
   * Return a manually placed label to automatic placement.
   * Uses an in-memory null override so property-based `__label_manual_offset`
   * values are also reset without mutating source feature properties.
   */
  clearLabelManualOffset(featureId: string): LabelPlacementResult {
    this.manualLabelOffsets.set(String(featureId), null);
    return this.refreshLabelLayout();
  }

  private hasActiveLabelOverlay(): boolean {
    if (this.labelCollisionEnabled) return true;
    for (const offset of this.manualLabelOffsets.values()) {
      if (offset !== null) return true;
    }
    return false;
  }

  private refreshLabelLayoutIfActive(): void {
    if (this.hasActiveLabelOverlay() && this.map) {
      this.refreshLabelLayout();
    }
  }

  private syncLabelOverlayWithLayerVisibility(): void {
    if (!this.isLayerVisible()) {
      if (this.labelOverlayEl) {
        this.labelOverlayEl.innerHTML = "";
        this.labelOverlayEl.style.display = "none";
      }
      this.restoreNativeLabelLayers();
      return;
    }
    if (this.hasActiveLabelOverlay()) {
      this.refreshLabelLayout();
    }
  }

  /**
   * Recompute deterministic label placements and update the overlay indicators.
   */
  refreshLabelLayout(): LabelPlacementResult {
    const features = this.getFeatures().features;
    const project = (lngLat: [number, number]) => {
      if (this.map && typeof this.map.project === "function") {
        const pt = this.map.project(lngLat);
        return { x: pt.x, y: pt.y };
      }
      return { x: lngLat[0], y: lngLat[1] };
    };
    const result = computeLabelPlacements(
      features,
      project,
      {
        ...(this.options.labelCollisionOptions ?? {}),
        enabled: this.labelCollisionEnabled,
      },
      this.manualLabelOffsets,
    );
    this.lastLabelLayout = result;
    this.renderLabelCollisionOverlay(result);
    this.options.onLabelLayoutChange?.(structuredClone(result));
    if (this.map && typeof this.map.getContainer === "function") {
      this.emitEvent("gm:labellayoutchange", structuredClone(result));
    }
    return structuredClone(result);
  }

  private setupLabelCollisionHandler(): void {
    if (!this.map || typeof this.map.on !== "function") return;
    this.boundLabelMapMove = () => {
      if (this.hasActiveLabelOverlay()) {
        this.refreshLabelLayout();
      }
    };
    this.map.on("move", this.boundLabelMapMove);
    this.map.on("zoom", this.boundLabelMapMove);
    if (this.labelCollisionEnabled && this.geoman) {
      this.refreshLabelLayout();
    }
  }

  private removeLabelCollisionHandler(): void {
    this.activeLabelDragCleanup?.();
    this.activeLabelDragCleanup = null;
    this.restoreNativeLabelLayers();
    if (this.map && typeof this.map.off === "function" && this.boundLabelMapMove) {
      this.map.off("move", this.boundLabelMapMove);
      this.map.off("zoom", this.boundLabelMapMove);
    }
    this.boundLabelMapMove = null;
    if (this.labelOverlayEl) {
      this.labelOverlayEl.remove();
      this.labelOverlayEl = null;
    }
  }

  /**
   * Suppress native Geoman symbol-layer label text while the collision overlay
   * owns placement so labels are never rendered twice.
   */
  private suppressNativeLabelLayers(): void {
    if (!this.map || typeof this.map.getStyle !== "function") return;
    try {
      const style = this.map.getStyle();
      const layers = style?.layers;
      if (!Array.isArray(layers)) return;
      for (const layer of layers) {
        if (layer.type !== "symbol") continue;
        const source = (layer as { source?: unknown }).source;
        if (
          typeof source !== "string" ||
          (!source.startsWith("geoman") && !source.startsWith("gm_")) ||
          source.includes("temporary") ||
          source.includes("tmp")
        ) {
          continue;
        }
        if (!this.suppressedNativeLabelLayers.has(layer.id)) {
          let previousOpacity: unknown = 1;
          if (typeof this.map.getPaintProperty === "function") {
            try {
              const current = this.map.getPaintProperty(layer.id, "text-opacity");
              if (current !== undefined) {
                previousOpacity = current;
              }
            } catch {
              previousOpacity = 1;
            }
          }
          this.suppressedNativeLabelLayers.set(layer.id, previousOpacity);
        }
        if (typeof this.map.setPaintProperty === "function") {
          try {
            this.map.setPaintProperty(layer.id, "text-opacity", 0);
          } catch {
            // Ignore layers without text-opacity support
          }
        }
      }
    } catch {
      // Ignore if map style is not ready
    }
  }

  /**
   * Restore native Geoman symbol-layer label text when the overlay releases ownership.
   */
  private restoreNativeLabelLayers(): void {
    if (this.suppressedNativeLabelLayers.size === 0) return;
    if (this.map && typeof this.map.setPaintProperty === "function") {
      for (const [layerId, priorOpacity] of this.suppressedNativeLabelLayers.entries()) {
        try {
          if (typeof this.map.getLayer === "function" && !this.map.getLayer(layerId)) {
            continue;
          }
          this.map.setPaintProperty(
            layerId,
            "text-opacity",
            (priorOpacity ?? 1) as number,
          );
        } catch {
          // Ignore removed or unavailable layers
        }
      }
    }
    this.suppressedNativeLabelLayers.clear();
  }

  private renderLabelCollisionOverlay(result: LabelPlacementResult): void {
    const mapContainer = this.map?.getContainer?.();
    if (!mapContainer) return;

    const shouldShow =
      this.isLayerVisible() &&
      (result.enabled || result.manualCount > 0) &&
      result.placements.length > 0;
    if (!shouldShow) {
      if (this.labelOverlayEl) {
        this.labelOverlayEl.innerHTML = "";
        this.labelOverlayEl.style.display = "none";
      }
      this.restoreNativeLabelLayers();
      return;
    }

    this.suppressNativeLabelLayers();

    if (!this.labelOverlayEl) {
      const overlay = document.createElement("div");
      overlay.className = `${CSS_PREFIX}-label-layer`;
      mapContainer.appendChild(overlay);
      this.labelOverlayEl = overlay;
    }

    const overlay = this.labelOverlayEl;
    overlay.style.display = "block";
    overlay.innerHTML = "";

    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("class", `${CSS_PREFIX}-label-leaders`);
    overlay.appendChild(svg);

    for (const p of result.placements) {
      if (p.status === "hidden") {
        const indicator = document.createElement("div");
        indicator.className = `${CSS_PREFIX}-label-hidden-indicator`;
        indicator.dataset.featureId = p.featureId;
        indicator.dataset.labelStatus = "hidden";
        indicator.dataset.labelText = p.text;
        indicator.style.left = `${p.anchorPoint.x}px`;
        indicator.style.top = `${p.anchorPoint.y}px`;
        indicator.title = `Label hidden due to collision: ${p.text}`;
        indicator.textContent = "+";
        overlay.appendChild(indicator);
        continue;
      }

      if (p.status === "moved" || p.status === "manual") {
        const line = document.createElementNS(svgNS, "line");
        line.setAttribute("x1", String(p.anchorPoint.x));
        line.setAttribute("y1", String(p.anchorPoint.y));
        line.setAttribute("x2", String(p.placedPoint.x));
        line.setAttribute("y2", String(p.placedPoint.y));
        line.setAttribute(
          "stroke",
          p.status === "manual" ? "#059669" : "#2563eb",
        );
        line.setAttribute("stroke-width", "1.5");
        line.setAttribute("stroke-dasharray", "3 2");
        svg.appendChild(line);
      }

      const el = document.createElement("div");
      el.className = `${CSS_PREFIX}-label-item ${CSS_PREFIX}-label-item--${p.status}`;
      el.dataset.featureId = p.featureId;
      el.dataset.labelStatus = p.status;
      el.style.left = `${p.placedPoint.x}px`;
      el.style.top = `${p.placedPoint.y}px`;
      if (p.status === "moved") {
        el.title = `Moved to avoid collision (drag to place manually): ${p.text}`;
      } else if (p.status === "manual") {
        el.title = `Manual label placement (double-click to reset): ${p.text}`;
      } else {
        el.title = `Drag to place label manually: ${p.text}`;
      }

      if (p.status === "moved" || p.status === "manual") {
        const dot = document.createElement("span");
        dot.className = `${CSS_PREFIX}-label-status-dot`;
        el.appendChild(dot);
      }

      const textSpan = document.createElement("span");
      textSpan.textContent = p.text;
      el.appendChild(textSpan);

      // Drag to manually reposition label without changing source geometry
      el.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        e.preventDefault();
        this.activeLabelDragCleanup?.();
        const startX = e.clientX;
        const startY = e.clientY;
        const baseOffset: [number, number] = [p.offset[0], p.offset[1]];
        let cancelled = false;
        const onMove = (moveEvt: MouseEvent) => {
          if (cancelled) return;
          const dx = moveEvt.clientX - startX;
          const dy = moveEvt.clientY - startY;
          el.style.left = `${p.anchorPoint.x + baseOffset[0] + dx}px`;
          el.style.top = `${p.anchorPoint.y + baseOffset[1] + dy}px`;
        };
        const cleanup = () => {
          cancelled = true;
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          if (this.activeLabelDragCleanup === cleanup) {
            this.activeLabelDragCleanup = null;
          }
        };
        const onUp = (upEvt: MouseEvent) => {
          const wasCancelled = cancelled;
          cleanup();
          if (wasCancelled || !this.map) return;
          const dx = upEvt.clientX - startX;
          const dy = upEvt.clientY - startY;
          if (Math.hypot(dx, dy) >= 2) {
            this.setLabelManualOffset(p.featureId, [
              baseOffset[0] + dx,
              baseOffset[1] + dy,
            ]);
          }
        };
        this.activeLabelDragCleanup = cleanup;
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });

      el.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        this.clearLabelManualOffset(p.featureId);
      });

      overlay.appendChild(el);
    }
  }

  // ============================================================================
  // Persistent Per-Object Editing History (Issue #78)
  // ============================================================================

  getFeatureHistory(featureId: string): FeatureHistoryRecord | null {
    return this.objectHistoryStore.getRecord(featureId);
  }

  getAllFeatureHistories(): Record<string, FeatureHistoryRecord> {
    return this.objectHistoryStore.getAllRecords();
  }

  setObjectHistoryActor(actor: ObjectHistoryActor): void {
    this.objectHistoryStore.setActor(actor);
  }

  getObjectHistoryActor(): ObjectHistoryActor {
    return this.objectHistoryStore.getActor();
  }

  setObjectHistoryPermissionPolicy(
    policy: ObjectHistoryPermissionPolicy,
  ): void {
    this.objectHistoryStore.setPermissionPolicy(policy);
  }

  exportObjectHistory(): FeatureHistoryStoreData {
    return this.objectHistoryStore.exportData();
  }

  importObjectHistory(data: FeatureHistoryStoreData): void {
    this.objectHistoryStore.importData(data);
    for (const [objectId, record] of Object.entries(
      this.objectHistoryStore.getAllRecords(),
    )) {
      this.emitObjectHistoryChange({ objectId, reason: "import", record });
    }
    if (this.objectHistoryPanelEl) {
      this.renderObjectHistoryPanelContents();
    }
  }

  /**
   * Explicitly record a version snapshot for a feature in persistent per-object history.
   */
  recordFeatureVersion(
    feature: Feature,
    summary?: string,
    source: FeatureRevisionSource = "local",
    actor?: ObjectHistoryActor,
  ): FeatureRevision | null {
    const objectId = extractObjectId(feature);
    if (!objectId) return null;
    const rev = this.objectHistoryStore.recordRevision(feature, {
      objectId,
      summary,
      source,
      actor,
    });
    if (rev) {
      const record = this.objectHistoryStore.getRecord(objectId);
      if (record) {
        this.emitObjectHistoryChange({
          objectId,
          reason: source === "external" ? "external_edit" : "record",
          revision: rev,
          record,
        });
      }
      if (this.objectHistoryPanelEl) {
        this.renderObjectHistoryPanelContents();
      }
    }
    return rev;
  }

  /**
   * Reconcile an externally modified feature against its recorded per-object history.
   * Appends an "external" revision if its geometry or user properties diverged.
   */
  reconcileFeatureExternalEdit(
    feature: Feature,
    actor?: ObjectHistoryActor,
  ): FeatureRevision | null {
    const res = this.objectHistoryStore.reconcileFeature(feature, actor);
    if (res.objectId && res.revision) {
      const record = this.objectHistoryStore.getRecord(res.objectId);
      if (record) {
        this.emitObjectHistoryChange({
          objectId: res.objectId,
          reason: res.externalEditDetected ? "external_edit" : "record",
          revision: res.revision,
          record,
        });
      }
      if (this.objectHistoryPanelEl) {
        this.renderObjectHistoryPanelContents();
      }
    }
    return res.revision;
  }

  /**
   * Revert a feature to a historical version with external-edit reconciliation,
   * conflict detection/resolution ('abort' | 'force' | 'branch'), and permission enforcement.
   */
  revertFeatureToVersion(
    featureId: string,
    version: number,
    options: RevertFeatureOptions = {},
  ): RevertFeatureResult {
    const id = String(featureId);
    const strategy = options.onConflict ?? "abort";
    if (this.isLayerLocked()) {
      return {
        success: false,
        objectId: id,
        strategy,
        error: "Active layer is locked",
      };
    }

    const found = this.findLiveGeomanFeatureByObjectId(id);
    const liveFeature = found?.feature ?? null;
    const result = this.objectHistoryStore.prepareRevert(
      id,
      version,
      liveFeature,
      options,
    );

    if (!result.success || !result.feature) {
      if (result.conflict || result.permissionDenied) {
        this.lastObjectHistoryConflict = {
          objectId: id,
          targetVersion: version,
          reason: result.error ?? "Conflict detected",
          permissionDenied: result.permissionDenied,
        };
      }
      if (this.objectHistoryPanelEl) {
        this.renderObjectHistoryPanelContents();
      }
      return result;
    }

    this.lastObjectHistoryConflict = null;
    const appliedFeature = result.feature;

    if (this.geoman) {
      const wasComposite = this.isPerformingCompositeOperation;
      this.isPerformingCompositeOperation = true;
      try {
        if (result.strategy === "branch" || !found) {
          const context = this.getCommandContext();
          const imported = context
            ? context.featuresApi.importGeoJsonFeature(appliedFeature)
            : this.geoman.features.importGeoJsonFeature(appliedFeature);
          if (context) {
            const cmd = new CreateFeatureCommand(appliedFeature, context);
            if (imported) cmd.trackImported(imported);
            this.recordHistoryCommand(cmd);
          }
        } else {
          const prevSnapshot = turf.clone(found.feature);
          if (typeof found.geomanData.updateGeometry === "function") {
            found.geomanData.updateGeometry(appliedFeature.geometry);
          } else if (
            typeof found.geomanData.updateGeoJsonGeometry === "function"
          ) {
            found.geomanData.updateGeoJsonGeometry(appliedFeature.geometry);
          } else {
            this.deleteGeomanFeatureData(found.geomanData, id);
            this.geoman.features.importGeoJsonFeature(appliedFeature);
          }
          this.updateFeatureProperties(
            found.geomanData,
            appliedFeature.properties,
          );
          const context = this.getCommandContext();
          if (context) {
            this.recordHistoryCommand(
              new EditFeatureCommand(prevSnapshot, appliedFeature, context),
            );
          }
          this.options.onFeatureEdit?.(appliedFeature, prevSnapshot);
        }
      } finally {
        this.isPerformingCompositeOperation = wasComposite;
      }
    }

    this.refreshSelectionFromGeoman();
    this.refreshLabelLayoutIfActive();

    const record = this.objectHistoryStore.getRecord(result.objectId);
    if (record) {
      this.emitObjectHistoryChange({
        objectId: result.objectId,
        reason: result.strategy === "branch" ? "branch" : "revert",
        revision: result.revision,
        record,
      });
    }
    if (this.objectHistoryPanelEl) {
      this.renderObjectHistoryPanelContents();
    }
    return result;
  }

  toggleObjectHistoryPanel(force?: boolean): void {
    const shouldOpen =
      force !== undefined ? force : !this.objectHistoryPanelEl;
    if (!shouldOpen) {
      this.closeObjectHistoryPanel();
      return;
    }
    if (!this.container) return;
    if (!this.objectHistoryPanelEl) {
      const panel = document.createElement("div");
      panel.className = `${CSS_PREFIX}-object-history-panel`;
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-label", "Object version history");
      panel.addEventListener("mousedown", (e) => e.stopPropagation());
      panel.addEventListener("click", (e) => e.stopPropagation());
      this.container.appendChild(panel);
      this.objectHistoryPanelEl = panel;
    }
    this.container
      .querySelector<HTMLElement>('[data-helper="object-history"]')
      ?.classList.add(`${CSS_PREFIX}-tool-button--active`);
    this.renderObjectHistoryPanelContents();
  }

  closeObjectHistoryPanel(): void {
    if (this.objectHistoryPanelEl) {
      this.objectHistoryPanelEl.remove();
      this.objectHistoryPanelEl = null;
    }
    this.lastObjectHistoryConflict = null;
    this.container
      ?.querySelector<HTMLElement>('[data-helper="object-history"]')
      ?.classList.remove(`${CSS_PREFIX}-tool-button--active`);
  }

  private findLiveGeomanFeatureByObjectId(
    objectId: string,
  ): { geomanData: GeomanFeatureData; feature: Feature } | null {
    if (!this.geoman) return null;
    let match: { geomanData: GeomanFeatureData; feature: Feature } | null = null;
    try {
      this.geoman.features.forEach((fd) => {
        if (match) return;
        const feature = this.getGeomanFeature(fd);
        if (!feature) return;
        const candidateId = extractObjectId(feature);
        if (
          String(fd.id) === objectId ||
          candidateId === objectId ||
          String(feature.id ?? "") === objectId
        ) {
          match = { geomanData: fd, feature };
        }
      });
    } catch {
      return null;
    }
    return match;
  }

  private emitObjectHistoryChange(event: ObjectHistoryChangeEvent): void {
    this.options.onObjectHistoryChange?.(structuredClone(event));
    if (this.map && typeof this.map.getContainer === "function") {
      this.emitEvent("gm:objecthistorychange", structuredClone(event));
    }
  }

  private renderObjectHistoryPanelContents(): void {
    const panel = this.objectHistoryPanelEl;
    if (!panel) return;
    panel.innerHTML = "";

    const header = document.createElement("div");
    header.className = `${CSS_PREFIX}-object-history-header`;
    const title = document.createElement("span");
    title.textContent = "Object Version History";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = `${CSS_PREFIX}-object-history-close`;
    closeBtn.setAttribute("aria-label", "Close object version history");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", () => this.closeObjectHistoryPanel());
    header.appendChild(title);
    header.appendChild(closeBtn);
    panel.appendChild(header);

    const selected = this.state.selectedFeatures[0];
    let targetObjectId: string | null = selected
      ? extractObjectId(selected.feature) ?? selected.id
      : null;

    // Fallback to the first tracked record when nothing is currently selected
    if (!targetObjectId) {
      const allIds = Object.keys(this.objectHistoryStore.getAllRecords());
      if (allIds.length === 1) {
        targetObjectId = allIds[0];
      }
    }

    if (!targetObjectId) {
      const empty = document.createElement("div");
      empty.className = `${CSS_PREFIX}-dimensions-hint`;
      empty.textContent =
        "Select a feature to inspect its persistent version history and revert changes.";
      panel.appendChild(empty);
      return;
    }

    const record = this.objectHistoryStore.getRecord(targetObjectId);
    if (!record || record.revisions.length === 0) {
      const empty = document.createElement("div");
      empty.className = `${CSS_PREFIX}-dimensions-hint`;
      empty.textContent = `No recorded versions yet for "${targetObjectId}".`;
      panel.appendChild(empty);
      return;
    }

    if (
      this.lastObjectHistoryConflict &&
      this.lastObjectHistoryConflict.objectId === targetObjectId
    ) {
      const c = this.lastObjectHistoryConflict;
      const banner = document.createElement("div");
      banner.className = `${CSS_PREFIX}-object-history-conflict`;
      banner.dataset.conflictBanner = "true";
      const msg = document.createElement("div");
      msg.textContent = c.permissionDenied
        ? `Permission denied: ${c.reason}`
        : `Conflict detected: ${c.reason}`;
      banner.appendChild(msg);

      if (!c.permissionDenied) {
        const actions = document.createElement("div");
        actions.className = `${CSS_PREFIX}-object-history-actions`;

        const forceBtn = document.createElement("button");
        forceBtn.type = "button";
        forceBtn.className = `${CSS_PREFIX}-object-history-btn ${CSS_PREFIX}-object-history-btn--warn`;
        forceBtn.dataset.resolveConflict = "force";
        forceBtn.textContent = "Force Revert";
        forceBtn.addEventListener("click", () => {
          this.revertFeatureToVersion(c.objectId, c.targetVersion, {
            onConflict: "force",
          });
        });

        const branchBtn = document.createElement("button");
        branchBtn.type = "button";
        branchBtn.className = `${CSS_PREFIX}-object-history-btn`;
        branchBtn.dataset.resolveConflict = "branch";
        branchBtn.textContent = "Create Branch";
        branchBtn.addEventListener("click", () => {
          this.revertFeatureToVersion(c.objectId, c.targetVersion, {
            onConflict: "branch",
          });
        });

        actions.appendChild(forceBtn);
        actions.appendChild(branchBtn);
        banner.appendChild(actions);
      }

      panel.appendChild(banner);
    }

    const list = document.createElement("div");
    list.className = `${CSS_PREFIX}-object-history-list`;

    // Show newest revision first
    const ordered = [...record.revisions].reverse();
    for (const rev of ordered) {
      const isHead = rev.revisionId === record.headRevisionId;
      const item = document.createElement("div");
      item.className = `${CSS_PREFIX}-object-history-item${rev.source === "external" ? ` ${CSS_PREFIX}-object-history-item--external` : ""}`;
      item.dataset.version = String(rev.version);
      item.dataset.source = rev.source;

      const meta = document.createElement("div");
      meta.className = `${CSS_PREFIX}-object-history-meta`;
      const verLabel = document.createElement("strong");
      verLabel.textContent = isHead ? `v${rev.version} (Current)` : `v${rev.version}`;
      const badge = document.createElement("span");
      badge.className = `${CSS_PREFIX}-object-history-badge ${CSS_PREFIX}-object-history-badge--${rev.source}`;
      badge.textContent = rev.source;
      meta.appendChild(verLabel);
      meta.appendChild(badge);
      item.appendChild(meta);

      const summary = document.createElement("div");
      summary.className = `${CSS_PREFIX}-object-history-summary`;
      summary.textContent = rev.summary;
      item.appendChild(summary);

      const actorEl = document.createElement("div");
      actorEl.className = `${CSS_PREFIX}-object-history-actor`;
      actorEl.textContent = `By ${rev.actor.name || rev.actor.id}${rev.actor.role ? ` (${rev.actor.role})` : ""}`;
      item.appendChild(actorEl);

      if (!isHead) {
        const actions = document.createElement("div");
        actions.className = `${CSS_PREFIX}-object-history-actions`;
        const revertBtn = document.createElement("button");
        revertBtn.type = "button";
        revertBtn.className = `${CSS_PREFIX}-object-history-btn ${CSS_PREFIX}-object-history-btn--primary`;
        revertBtn.dataset.revertVersion = String(rev.version);
        revertBtn.textContent = `Revert to v${rev.version}`;
        revertBtn.addEventListener("click", () => {
          this.revertFeatureToVersion(targetObjectId!, rev.version, {
            onConflict: "abort",
          });
        });
        actions.appendChild(revertBtn);
        item.appendChild(actions);
      }

      list.appendChild(item);
    }

    panel.appendChild(list);
  }

  private applyGeomanSnappingMode(): void {
    if (!this.geoman) {
      return;
    }

    try {
      if (typeof this.geoman.enableMode === "function") {
        // Geoman's enableMode() checks for the snapping helper, awaits, and
        // then throws "Action instance already exists" if a second enable has
        // created the helper in the meantime. Two disableAllModes() calls in a
        // row (the Select tool makes them) each re-apply snapping when Geoman's
        // teardown settles, so their enables overlap. Send one change at a
        // time: while one runs, apply the latest state again once it settles.
        if (this.snappingModeChange) {
          this.snappingModeChangeQueued = true;
          return;
        }
        const change: unknown = this.snappingEnabled
          ? this.geoman.enableMode("helper", "snapping")
          : this.geoman.disableMode("helper", "snapping");
        if (change && typeof (change as Promise<void>).then === "function") {
          const settled: Promise<void> = (change as Promise<void>)
            .catch(() => {
              // Geoman has already logged why the change failed.
            })
            .then(() => {
              if (this.snappingModeChange !== settled) return;
              this.snappingModeChange = null;
              if (this.snappingModeChangeQueued) {
                this.snappingModeChangeQueued = false;
                this.applyGeomanSnappingMode();
              }
            });
          this.snappingModeChange = settled;
        }
        return;
      }

      // Fallback for older APIs
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const gm = this.geoman as any;
      if (typeof gm.setGlobalOptions === "function") {
        gm.setGlobalOptions({ snapping: this.snappingEnabled });
      } else if (
        typeof gm.enableSnapping === "function" &&
        this.snappingEnabled
      ) {
        gm.enableSnapping();
      } else if (
        typeof gm.disableSnapping === "function" &&
        !this.snappingEnabled
      ) {
        gm.disableSnapping();
      }
    } catch {
      console.info(
        "Snapping toggle: Geoman version does not support snapping.",
      );
    }
  }

  /**
   * Create a tool group
   */
  private createToolGroup(
    label: string,
    modes: (DrawMode | EditMode)[],
    type: "draw" | "edit",
  ): HTMLElement {
    const group = document.createElement("div");
    group.className = `${CSS_PREFIX}-tool-group`;

    if (this.options.showLabels) {
      const groupLabel = document.createElement("div");
      groupLabel.className = `${CSS_PREFIX}-tool-group-label`;
      groupLabel.textContent = label;
      group.appendChild(groupLabel);
    }

    const buttons = document.createElement("div");
    buttons.className = `${CSS_PREFIX}-tool-buttons`;

    modes.forEach((mode) => {
      const button = this.createToolButton(mode, type);
      buttons.appendChild(button);
    });

    group.appendChild(buttons);
    return group;
  }

  /**
   * Create a tool button
   */
  private createToolButton(
    mode: DrawMode | EditMode,
    type: "draw" | "edit",
  ): HTMLElement {
    const button = document.createElement("button");
    button.className = `${CSS_PREFIX}-tool-button`;
    button.dataset.mode = mode;
    button.dataset.type = type;
    const info = this.getToolHelp(mode);
    const shortcut = this.options.enableToolShortcuts
      ? this.shortcutManager.get(mode)
      : undefined;
    button.setAttribute("aria-label", info.label);
    button.title = formatToolHoverTitle(info, shortcut);
    button.innerHTML = this.getModeIcon(mode);

    button.addEventListener("click", () => {
      if (type === "draw") {
        this.enableDrawMode(mode as DrawMode);
      } else {
        this.enableEditMode(mode as EditMode);
      }
    });

    return button;
  }

  /**
   * Return concise help metadata (label, inputs/completion gesture, default shortcut)
   * for a draw or edit tool.
   */
  getToolHelp(mode: ToolMode): ToolHelpInfo {
    const entry = TOOL_HELP_CATALOG[mode];
    if (entry) return { ...entry };
    return {
      mode,
      label: this.getModeLabel(mode),
      help: this.getModeLabel(mode),
    };
  }

  /**
   * Return help metadata for all enabled draw and edit tools.
   */
  getAllToolHelp(): ToolHelpInfo[] {
    const modes: ToolMode[] = [
      ...this.options.drawModes,
      ...this.options.editModes,
    ];
    return modes.map((mode) => this.getToolHelp(mode));
  }

  /**
   * Return the current keyboard shortcut assignments keyed by tool mode.
   */
  getToolShortcuts(): Partial<Record<ToolMode, string>> {
    return this.shortcutManager.getAll();
  }

  /**
   * Assign or clear (`null`) a keyboard shortcut for a draw or edit tool.
   */
  setToolShortcut(mode: ToolMode, shortcut: string | null): void {
    this.shortcutManager.set(mode, shortcut);
    this.refreshToolButtonTooltips();
    this.renderHelpPanelContent();
    this.notifyShortcutsChanged();
  }

  /**
   * Batch-update keyboard shortcut assignments for multiple tools.
   */
  setToolShortcuts(shortcuts: ToolShortcutMap): void {
    this.shortcutManager.applyMap(shortcuts);
    this.refreshToolButtonTooltips();
    this.renderHelpPanelContent();
    this.notifyShortcutsChanged();
  }

  /**
   * Restore all tool keyboard shortcuts to their default bindings.
   */
  resetToolShortcuts(): void {
    this.shortcutManager.reset();
    this.refreshToolButtonTooltips();
    this.renderHelpPanelContent();
    this.notifyShortcutsChanged();
  }

  private notifyShortcutsChanged(): void {
    const shortcuts = this.shortcutManager.getAll();
    this.options.onShortcutsChange?.(shortcuts);
    if (this.map) {
      this.emitEvent("gm:shortcutschange", { shortcuts });
    }
  }

  private refreshToolButtonTooltips(): void {
    if (!this.container) return;
    const buttons = this.container.querySelectorAll<HTMLButtonElement>(
      `.${CSS_PREFIX}-tool-button[data-mode]`,
    );
    buttons.forEach((button) => {
      const mode = button.dataset.mode as ToolMode | undefined;
      if (!mode) return;
      const info = this.getToolHelp(mode);
      const shortcut = this.options.enableToolShortcuts
        ? this.shortcutManager.get(mode)
        : undefined;
      button.setAttribute("aria-label", info.label);
      button.title = formatToolHoverTitle(info, shortcut);
    });
  }

  /**
   * Open the interactive Tool Help & Keyboard Shortcuts panel.
   */
  openHelpPanel(): void {
    if (this.helpPanel) {
      this.renderHelpPanelContent();
      return;
    }
    const parent = this.map?.getContainer?.() ?? document.body;
    const panel = document.createElement("div");
    panel.className = `${CSS_PREFIX}-help-panel`;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Drawing tools help and shortcuts");
    this.helpPanel = panel;
    this.renderHelpPanelContent();
    parent.appendChild(panel);
    this.container
      ?.querySelector<HTMLElement>('[data-helper="help"]')
      ?.classList.add(`${CSS_PREFIX}-tool-button--active`);
  }

  /**
   * Close the Tool Help & Keyboard Shortcuts panel.
   */
  closeHelpPanel(): void {
    this.recordingShortcutFor = null;
    if (this.helpPanel) {
      this.helpPanel.remove();
      this.helpPanel = null;
    }
    this.container
      ?.querySelector<HTMLElement>('[data-helper="help"]')
      ?.classList.remove(`${CSS_PREFIX}-tool-button--active`);
  }

  /**
   * Toggle visibility of the Tool Help & Keyboard Shortcuts panel.
   */
  toggleHelpPanel(): void {
    if (this.helpPanel) {
      this.closeHelpPanel();
    } else {
      this.openHelpPanel();
    }
  }

  private renderHelpPanelContent(): void {
    if (!this.helpPanel) return;
    this.helpPanel.innerHTML = "";

    const header = document.createElement("div");
    header.className = `${CSS_PREFIX}-help-header`;

    const title = document.createElement("h3");
    title.className = `${CSS_PREFIX}-help-title`;
    title.textContent = "Tool Help & Shortcuts";
    header.appendChild(title);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = `${CSS_PREFIX}-attribute-panel-close`;
    closeBtn.setAttribute("aria-label", "Close help");
    closeBtn.textContent = "✕";
    closeBtn.addEventListener("click", () => this.closeHelpPanel());
    header.appendChild(closeBtn);
    this.helpPanel.appendChild(header);

    const body = document.createElement("div");
    body.className = `${CSS_PREFIX}-help-body`;

    const renderSection = (sectionLabel: string, modes: ToolMode[]) => {
      if (modes.length === 0) return;
      const heading = document.createElement("div");
      heading.className = `${CSS_PREFIX}-help-section-title`;
      heading.textContent = sectionLabel;
      body.appendChild(heading);

      for (const mode of modes) {
        const info = this.getToolHelp(mode);
        const row = document.createElement("div");
        row.className = `${CSS_PREFIX}-help-row`;
        row.dataset.helpMode = mode;

        const textWrap = document.createElement("div");
        textWrap.className = `${CSS_PREFIX}-help-info`;

        const nameEl = document.createElement("div");
        nameEl.className = `${CSS_PREFIX}-help-name`;
        nameEl.textContent = info.label;
        textWrap.appendChild(nameEl);

        const descEl = document.createElement("div");
        descEl.className = `${CSS_PREFIX}-help-desc`;
        descEl.textContent = info.help;
        textWrap.appendChild(descEl);

        row.appendChild(textWrap);

        const keyBtn = document.createElement("button");
        keyBtn.type = "button";
        keyBtn.className = `${CSS_PREFIX}-shortcut-btn`;
        keyBtn.dataset.shortcutMode = mode;
        const assigned = this.shortcutManager.get(mode);
        if (this.recordingShortcutFor === mode) {
          keyBtn.classList.add(`${CSS_PREFIX}-shortcut-btn--recording`);
          keyBtn.textContent = "Press key...";
        } else if (assigned) {
          keyBtn.textContent = formatShortcutLabel(assigned);
          keyBtn.title = "Click to change shortcut (Backspace clears)";
        } else {
          keyBtn.classList.add(`${CSS_PREFIX}-shortcut-btn--empty`);
          keyBtn.textContent = "None";
          keyBtn.title = "Click to assign shortcut";
        }
        keyBtn.addEventListener("click", () => {
          this.recordingShortcutFor =
            this.recordingShortcutFor === mode ? null : mode;
          this.renderHelpPanelContent();
        });
        row.appendChild(keyBtn);

        body.appendChild(row);
      }
    };

    renderSection("Draw Tools", this.options.drawModes);
    renderSection("Edit Tools", this.options.editModes);
    this.helpPanel.appendChild(body);

    const footer = document.createElement("div");
    footer.className = `${CSS_PREFIX}-help-footer`;

    const hint = document.createElement("span");
    hint.textContent = "Click a shortcut key to rebind; Backspace clears.";
    footer.appendChild(hint);

    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = `${CSS_PREFIX}-help-reset-btn`;
    resetBtn.textContent = "Reset defaults";
    resetBtn.addEventListener("click", () => this.resetToolShortcuts());
    footer.appendChild(resetBtn);

    this.helpPanel.appendChild(footer);
  }

  /**
   * Update toolbar button states
   */
  private updateToolbarState(): void {
    if (!this.container) return;
    const locked = this.isLayerLocked();
    const buttons = this.container.querySelectorAll(
      `.${CSS_PREFIX}-tool-button`,
    );
    buttons.forEach((btn) => {
      const button = btn as HTMLButtonElement;
      const mode = button.dataset.mode;
      const type = button.dataset.type;
      const helper = button.dataset.helper;

      // Update lock button state directly; skip other helper buttons
      if (helper) {
        if (helper === "lock") {
          this.applyLockButtonDomState(button, locked);
        }
        return;
      }

      let isActive = false;
      let isDisabledByLock = false;

      if (type === "draw") {
        isActive = mode === this.state.activeDrawMode;
        isDisabledByLock = locked;
      } else if (type === "edit") {
        // Special handling for select mode
        if (mode === "select") {
          isActive = this.isSelectMode;
        } else if (mode === "union") {
          // Union is active when in pending union mode
          isActive = this.pendingOperation === "union";
        } else if (mode === "difference") {
          // Difference is active when in pending difference mode
          isActive = this.pendingOperation === "difference";
        } else {
          isActive = mode === this.state.activeEditMode;
        }
        if (mode && GEOMETRY_MUTATING_EDIT_MODES.has(mode)) {
          isDisabledByLock = locked;
        }
      }

      if (type === "draw" || type === "edit") {
        button.disabled = isDisabledByLock;
        button.classList.toggle(
          `${CSS_PREFIX}-tool-button--locked`,
          isDisabledByLock,
        );
      }

      button.classList.toggle(`${CSS_PREFIX}-tool-button--active`, isActive);

      // Clear any inline styles that might conflict with CSS - let CSS handle colors
      const svg = button.querySelector("svg");
      if (svg) {
        svg
          .querySelectorAll("path, polygon, rect, circle, ellipse, line, text")
          .forEach((el) => {
            const element = el as SVGElement;
            // Remove inline styles to let CSS take over
            element.style.fill = "";
            element.style.stroke = "";
          });
      }
    });
  }

  /**
   * Get human-readable label for a mode
   */
  private getModeLabel(mode: DrawMode | EditMode): string {
    const labels: Record<string, string> = {
      // Draw modes
      marker: "Marker",
      circle: "Circle",
      circle_marker: "Circle Marker",
      ellipse: "Ellipse",
      text_marker: "Text",
      line: "Line",
      rectangle: "Rectangle",
      polygon: "Polygon",
      massing: "Building massing",
      freehand: "Freehand",
      // Edit modes
      select: "Select (click features)",
      drag: "Drag",
      change: "Edit",
      rotate: "Rotate",
      cut: "Cut",
      delete: "Delete",
      scale: "Scale",
      copy: "Copy",
      split: "Split",
      union: "Union (select 2+ polygons)",
      difference: "Difference (select 2+ polygons)",
      simplify: "Simplify",
      delete_ring: "Delete Ring (click a hole)",
      lasso: "Lasso Select",
    };
    return labels[mode] || mode;
  }

  /**
   * Get SVG icon for a mode
   */
  private getModeIcon(mode: DrawMode | EditMode): string {
    // Simple SVG icons
    const icons: Record<string, string> = {
      polygon:
        '<svg viewBox="0 0 24 24" width="18" height="18"><polygon points="12,2 22,8 18,22 6,22 2,8" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
      massing:
        '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M4 8l8-4 8 4-8 4-8-4zm0 0v8l8 4 8-4V8M12 12v8" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
      line: '<svg viewBox="0 0 24 24" width="18" height="18"><line x1="4" y1="20" x2="20" y2="4" stroke="currentColor" stroke-width="2"/></svg>',
      rectangle:
        '<svg viewBox="0 0 24 24" width="18" height="18"><rect x="3" y="5" width="18" height="14" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
      circle:
        '<svg viewBox="0 0 24 24" width="18" height="18"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
      marker:
        '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
      select:
        '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M4 3l6 14 2-6 6-2L4 3z" fill="currentColor"/><path d="M12.5 13.5l4.5 4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
      drag: '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M10 9h4V6h3l-5-5-5 5h3v3zm-1 1H6V7l-5 5 5 5v-3h3v-4zm14 2l-5-5v3h-3v4h3v3l5-5zm-9 3h-4v3H7l5 5 5-5h-3v-3z" fill="currentColor"/></svg>',
      change:
        '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a.996.996 0 0 0 0-1.41l-2.34-2.34a.996.996 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z" fill="currentColor"/></svg>',
      rotate:
        '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M17.65 6.35A7.958 7.958 0 0 0 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0 1 12 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z" fill="currentColor"/></svg>',
      cut: '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M9.64 7.64c.23-.5.36-1.05.36-1.64 0-2.21-1.79-4-4-4S2 3.79 2 6s1.79 4 4 4c.59 0 1.14-.13 1.64-.36L10 12l-2.36 2.36C7.14 14.13 6.59 14 6 14c-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4c0-.59-.13-1.14-.36-1.64L12 14l7 7h3v-1L9.64 7.64z" fill="currentColor"/></svg>',
      delete:
        '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z" fill="currentColor"/></svg>',
      scale:
        '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M21 15h2v2h-2v-2zm0-4h2v2h-2v-2zm2 8h-2v2c1 0 2-1 2-2zM13 3h2v2h-2V3zm8 4h2v2h-2V7zm0-4v2h2c0-1-1-2-2-2zM1 7h2v2H1V7zm16-4h2v2h-2V3zm0 16h2v2h-2v-2zM3 3C2 3 1 4 1 5h2V3zm6 0h2v2H9V3zM5 3h2v2H5V3zm-4 8v8c0 1.1.9 2 2 2h12V11H1z" fill="currentColor"/></svg>',
      copy: '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z" fill="currentColor"/></svg>',
      split:
        '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M14 4l2.29 2.29-2.88 2.88 1.42 1.42 2.88-2.88L20 10V4h-6zm-4 0H4v6l2.29-2.29 4.71 4.7V20h2v-8.41l-5.29-5.3L10 4z" fill="currentColor"/></svg>',
      union:
        '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M4 4h7v7H4V4zm9 0h7v7h-7V4zm-9 9h7v7H4v-7zm9 0h7v7h-7v-7z" fill="currentColor"/></svg>',
      difference:
        '<svg viewBox="0 0 24 24" width="18" height="18"><rect x="4" y="4" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2"/><rect x="10" y="10" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2"/><path d="M13 7h6v2h-6z" fill="currentColor"/></svg>',
      simplify:
        '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M4 17l5-5 3 3 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M5 6h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
      delete_ring:
        '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M3 3h18v18H3z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 8h8v8H8z" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="2 2"/><path d="M10 10l4 4m0-4l-4 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
      lasso:
        '<svg viewBox="0 0 24 24" width="18" height="18"><ellipse cx="12" cy="10" rx="8" ry="6" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="4 2"/><circle cx="12" cy="18" r="3" fill="currentColor"/></svg>',
      freehand:
        '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25z" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
      circle_marker:
        '<svg viewBox="0 0 24 24" width="18" height="18"><circle cx="12" cy="12" r="4" fill="currentColor"/></svg>',
      ellipse:
        '<svg viewBox="0 0 24 24" width="18" height="18"><ellipse cx="12" cy="12" rx="10" ry="6" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
      text_marker:
        '<svg viewBox="0 0 24 24" width="18" height="18"><text x="12" y="20" text-anchor="middle" font-size="20" fill="currentColor">T</text></svg>',
    };
    return icons[mode] || `<span>${mode[0].toUpperCase()}</span>`;
  }

  // ============================================================================
  // Keyboard Shortcuts
  // ============================================================================

  private setupKeyboardShortcuts(): void {
    this.boundKeyHandler = (e: KeyboardEvent) => {
      // If the help panel is currently capturing a new shortcut key, handle it first.
      if (this.recordingShortcutFor) {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Escape") {
          this.recordingShortcutFor = null;
          this.renderHelpPanelContent();
          return;
        }
        if (e.key === "Backspace" || e.key === "Delete") {
          const mode = this.recordingShortcutFor;
          this.recordingShortcutFor = null;
          this.setToolShortcut(mode, null);
          return;
        }
        const captured = shortcutFromKeyboardEvent(e);
        if (captured) {
          const mode = this.recordingShortcutFor;
          this.recordingShortcutFor = null;
          this.setToolShortcut(mode, captured);
        }
        return;
      }

      // Check whether the event target is an input, textarea, or other editable content.
      // A field inside a shadow root reaches `document` retargeted to its host,
      // so look at the first node of the composed path instead of `e.target`.
      const target = e.composedPath()[0] ?? e.target;
      const isInputField =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable);

      // Text fields keep their own shortcuts (copy, paste, undo, Escape, ...).
      // The listener is on `document`, so without this it would take them away
      // from every text field on the page while the control is on the map.
      if (isInputField) return;

      // Ctrl/Cmd + Z - Undo. Claim the key only when the editor undid
      // something, so a host app can run its own undo when this history is
      // empty.
      if ((e.ctrlKey || e.metaKey) && e.key === "z" && !e.shiftKey) {
        if (this.undo()) e.preventDefault();
        return;
      }
      // Ctrl/Cmd + Y or Ctrl/Cmd + Shift + Z - Redo
      if (
        (e.ctrlKey || e.metaKey) &&
        (e.key === "y" ||
          (e.key === "z" && e.shiftKey) ||
          (e.key === "Z" && e.shiftKey))
      ) {
        if (this.redo()) e.preventDefault();
        return;
      }
      // Ctrl/Cmd + C
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
        this.copySelectedFeatures();
        e.preventDefault();
        return;
      }
      // Ctrl/Cmd + X
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "x") {
        this.cutSelectedFeatures();
        e.preventDefault();
        return;
      }
      // Ctrl/Cmd + V
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v") {
        this.pasteFeatures();
        e.preventDefault();
        return;
      }
      // Delete
      if (
        (e.key === "Delete" || e.key === "Backspace") &&
        !(
          e.target instanceof Element &&
          e.target.closest(`.${CSS_PREFIX}-attribute-panel`)
        )
      ) {
        this.deleteSelectedFeatures();
        e.preventDefault();
      }

      // Enter - execute pending operation (union/difference)
      if (e.key === "Enter" && this.pendingOperation) {
        this.executePendingOperation();
        e.preventDefault();
      }
      // Escape
      if (e.key === "Escape") {
        if (this.contextMenuEl) {
          this.closeContextMenu();
          return;
        }
        if (this.helpPanel) {
          this.closeHelpPanel();
          return;
        }
        if (this.pendingOperation) {
          this.cancelPendingOperation();
        } else {
          this.disableAllModes();
          this.clearSelection();
        }
        return;
      }

      // Customizable draw/edit tool keyboard shortcuts
      if (this.options.enableToolShortcuts && !this.state.collapsed) {
        const matched = this.shortcutManager.matchEvent(
          e,
          this.options.drawModes,
          this.options.editModes,
        );
        if (matched) {
          e.preventDefault();
          if (matched.type === "draw") {
            this.enableDrawMode(matched.mode as DrawMode);
          } else {
            this.enableEditMode(matched.mode as EditMode);
          }
        }
      }
    };

    document.addEventListener("keydown", this.boundKeyHandler);
  }

  private removeKeyboardShortcuts(): void {
    if (this.boundKeyHandler) {
      document.removeEventListener("keydown", this.boundKeyHandler);
      this.boundKeyHandler = null;
    }
  }

  // ============================================================================
  // Geoman Integration
  // ============================================================================

  /**
   * Clip a new polygon to the uncovered area. This turns a roughly overlapping
   * stand boundary into an exact shared boundary with the polygons already in
   * the editor.
   */
  private applyTopologyToCreatedFeature(feature: Feature): Feature | null {
    if (
      !this.topologyEnabled ||
      this.applyingTopology ||
      !isPolygonFeature(feature)
    ) {
      return feature;
    }

    const featureId = this.getGeomanIdFromFeature(feature);
    const existing = this.getFeatures().features.filter((candidate) => {
      if (candidate === feature) return false;
      const candidateId = this.getGeomanIdFromFeature(candidate);
      if (featureId && candidateId === featureId) return false;
      return (
        JSON.stringify(candidate.geometry) !== JSON.stringify(feature.geometry)
      );
    });
    const topological = removePolygonOverlaps(feature, existing);
    const featureData = this.findGeomanDataForFeature(feature);

    this.applyingTopology = true;
    try {
      if (!topological) {
        featureData?.delete();
        return null;
      }
      if (
        JSON.stringify(topological.geometry) !==
        JSON.stringify(feature.geometry)
      ) {
        if (featureData?.updateGeometry) {
          featureData.updateGeometry(topological.geometry);
        } else {
          featureData?.updateGeoJsonGeometry?.(topological.geometry);
        }
      }
      return topological;
    } finally {
      this.applyingTopology = false;
    }
  }

  /**
   * Move matching vertices in adjacent polygons after a shared node is edited.
   */
  private applyTopologyToEditedFeature(
    oldFeature: Feature,
    newFeature: Feature,
  ): Array<{ oldFeature: Feature; newFeature: Feature }> {
    if (
      !this.topologyEnabled ||
      this.applyingTopology ||
      !isPolygonFeature(oldFeature) ||
      !isPolygonFeature(newFeature)
    ) {
      return [];
    }

    const editedId = this.getGeomanIdFromFeature(newFeature);
    const targets = this.getFeatures().features.filter((candidate) => {
      if (candidate === newFeature) return false;
      const candidateId = this.getGeomanIdFromFeature(candidate);
      return !(editedId && candidateId === editedId);
    });
    const changed = propagateSharedVertexMoves(oldFeature, newFeature, targets);

    this.applyingTopology = true;
    const edits: Array<{ oldFeature: Feature; newFeature: Feature }> = [];
    try {
      for (const updated of changed) {
        const featureData = this.findGeomanDataForFeature(updated);
        const original = this.getGeomanFeature(featureData);
        if (!featureData || !original) continue;
        if (featureData.updateGeometry) {
          featureData.updateGeometry(updated.geometry);
        } else {
          featureData.updateGeoJsonGeometry?.(updated.geometry);
        }
        this.options.onFeatureEdit?.(updated, original);
        edits.push({ oldFeature: original, newFeature: updated });
      }
    } finally {
      this.applyingTopology = false;
    }
    return edits;
  }

  /**
   * Record an edit made by one of Geoman's own tools so it can be undone.
   *
   * @param before - The feature before the edit; nothing is recorded without it.
   * @param after - The feature as Geoman left it.
   */
  private recordGeomanEdit(before: Feature | undefined, after: Feature): void {
    // A press that moved nothing is not an edit.
    if (
      !before ||
      JSON.stringify(before.geometry) === JSON.stringify(after.geometry)
    ) {
      return;
    }
    const topologyEdits = this.applyTopologyToEditedFeature(before, after);
    if (topologyEdits.length > 0) {
      this.recordTopologyEditOperation(before, after, topologyEdits);
    } else {
      this.recordEditOperation(before, after);
    }
  }

  private setupGeomanEvents(): void {
    if (!this.geoman) return;

    this.refreshSnapObserver();
    const observedGeoman = this.geoman;

    this.geoman.setGlobalEventsListener((event) => {
      if (this.snapObserverRemoved || this.geoman !== observedGeoman) return;
      this.refreshSnapObserver();
      const eventName =
        (event as { name?: string; type?: string }).name ?? event.type ?? "";
      const eventFeature = this.extractFeatureFromEvent(
        (event as { feature?: unknown }).feature,
      );
      const eventAction = (event as { action?: string }).action ?? "";
      if (eventAction === "mode_end") {
        this.updateSnap(null);
        this.updateSnapFeedback(null);
      }
      if (
        eventAction === "mode_start" ||
        eventAction === "start" ||
        eventAction === "update"
      ) {
        enhanceLineAndPolygonDrawing(this.geoman);
        if (this.state.isDrawing || this.hasCustomSnapConfig) {
          this.syncSelectableSnapPatch();
        }
      }

      // Handle feature creation
      if (
        (eventName === "gm:create" || event.type === "gm:create") &&
        eventFeature
      ) {
        if (
          this.state.activeDrawMode === "massing" &&
          (eventFeature.geometry.type === "Polygon" ||
            eventFeature.geometry.type === "MultiPolygon")
        ) {
          eventFeature.properties = {
            ...eventFeature.properties,
            [this.options.massingHeightProperty]:
              this.options.massingDefaultHeight,
          };
          const geomanData = this.findGeomanDataForFeature(eventFeature);
          if (geomanData) {
            this.updateFeatureProperties(geomanData, eventFeature.properties);
          }
        }
        const activeLayer = this.editableLayerManager.getLayer(
          this.activeLayerId,
        );
        const existingLayerId = (
          eventFeature.properties as { __layer_id?: unknown } | undefined
        )?.__layer_id;
        const existingLayerKind = (
          eventFeature.properties as { __layer_kind?: unknown } | undefined
        )?.__layer_kind;
        const derivedKind =
          typeof existingLayerKind === "string" && existingLayerKind.length > 0
            ? existingLayerKind
            : activeLayer && activeLayer.kind !== "vector"
              ? activeLayer.kind
              : this.state.activeDrawMode === "text_marker"
                ? "annotation"
                : "vector";
        const shouldTagLayer =
          this.activeLayerId !== "default" ||
          derivedKind !== "vector" ||
          (typeof existingLayerId === "string" && existingLayerId.length > 0);
        if (shouldTagLayer) {
          eventFeature.properties = {
            ...(eventFeature.properties ?? {}),
            __layer_id:
              typeof existingLayerId === "string" && existingLayerId.length > 0
                ? existingLayerId
                : this.activeLayerId,
            __layer_kind: derivedKind,
          };
          const createdGeomanData = this.findGeomanDataForFeature(eventFeature);
          if (createdGeomanData) {
            this.updateFeatureProperties(
              createdGeomanData,
              eventFeature.properties,
            );
          }
        }
        const createdFeature = this.applyTopologyToCreatedFeature(eventFeature);
        if (!createdFeature) return;
        this.lastCreatedFeature = createdFeature;
        this.options.onFeatureCreate?.(createdFeature);
        this.logSelectedFeatureCollection("created", createdFeature);
        // Record create operation in history
        this.recordCreateOperation(createdFeature);
        this.refreshLabelLayoutIfActive();

        // Show attribute panel for newly created feature
        if (this.options.enableAttributeEditing) {
          this.applyDefaultValues(createdFeature);
          const geomanData = this.findGeomanDataForFeature(createdFeature);
          this.showAttributePanel(
            createdFeature,
            geomanData ?? undefined,
            true,
          );
        }
      }

      // Handle feature edit start - store pre-edit state
      if (eventAction === "feature_edit_start" && eventFeature) {
        const id = this.getGeomanIdFromFeature(eventFeature);
        if (id) {
          this.pendingEdits.set(
            id,
            this.editBaseline.get(id) ?? turf.clone(eventFeature),
          );
        }
      }

      // Handle feature edit end
      if (eventAction === "feature_edit_end" && eventFeature) {
        const id = this.getGeomanIdFromFeature(eventFeature);
        const before = id ? this.pendingEdits.get(id) : undefined;
        if (id) this.pendingEdits.delete(id);
        this.lastEditedFeature = eventFeature;
        this.logSelectedFeatureCollection("edited", eventFeature);
        this.recordGeomanEdit(before, eventFeature);
      }

      // The cut tool sends no start or end event, only this one.
      if (
        eventAction === "feature_updated" &&
        (event as { mode?: string }).mode === "cut"
      ) {
        const targets =
          (event as { targetFeatures?: unknown[] }).targetFeatures ?? [];
        for (const target of targets) {
          const cut = this.extractFeatureFromEvent(target);
          const id = cut ? this.getGeomanIdFromFeature(cut) : null;
          if (!cut || !id) continue;
          this.lastEditedFeature = cut;
          this.recordGeomanEdit(this.editBaseline.get(id), cut);
          this.editBaseline.set(id, turf.clone(cut));
        }
      }

      // Geoman's own tools moved or reshaped a feature: keep the selection
      // highlight on it. `feature_updated` fires on every step of a drag, edit
      // or rotate and is the only event the cut tool sends.
      if (
        eventAction === "feature_updated" ||
        eventAction === "feature_edit_end"
      ) {
        this.refreshSelectionFromGeoman();
        this.refreshLabelLayoutIfActive();
      }

      // Handle feature removed
      if (eventAction === "feature_removed" && eventFeature) {
        this.lastDeletedFeature = eventFeature;
        this.lastDeletedFeatureId = this.getGeomanIdFromFeature(eventFeature);
        if (
          this.lastDeletedFeatureId &&
          this.state.selectedFeatures.some(
            (s) => s.id === this.lastDeletedFeatureId,
          )
        ) {
          this.removeFromSelection(this.lastDeletedFeatureId);
        }
        this.logSelectedFeatureCollection("deleted", eventFeature);
        // Record delete operation in history
        this.recordDeleteOperation(eventFeature);
        this.refreshLabelLayoutIfActive();
      }

      // Handle mode changes
      if (
        eventName.includes("modetoggled") ||
        event.type?.includes("modetoggled")
      ) {
        this.updateToolbarState();
      }
    });
  }

  // ============================================================================
  // Event Emission
  // ============================================================================

  private emitEvent(type: string, detail: unknown): void {
    const event = new CustomEvent(type, { detail });
    this.map.getContainer().dispatchEvent(event);
    this._emitControlEvent(type, detail);
  }

  /** Latest snap preview, copied for the caller. Not a committed topology edit. */
  getSnapTarget(): SnapEvent | null {
    return this.currentSnap ? structuredClone(this.currentSnap) : null;
  }

  /** Whether the currently active Geoman snapping helper can be observed. */
  isSnapTrackingAvailable(): boolean {
    return this.detachSnapObserver !== null;
  }

  private updateSnap(event: SnapEvent | null): void {
    const previous = this.currentSnap;
    const key = (snap: SnapEvent) => {
      const target = snap.target;
      return target.kind === "custom"
        ? JSON.stringify(["custom", snap.coordinate])
        : JSON.stringify([
            target.kind,
            target.featureId,
            target.temporary,
            target.kind === "vertex"
              ? target.coordinatePath
              : target.segmentPaths,
          ]);
    };
    this.currentSnap = event;
    if (previous && (!event || key(previous) !== key(event))) {
      const detail = structuredClone(previous);
      this.options.onUnsnap?.(detail);
      if (this.map) this.emitEvent("gm:unsnap", detail);
    }
    if (event) {
      const detail = structuredClone(event);
      this.options.onSnap?.(detail);
      if (this.map) this.emitEvent("gm:snap", detail);
    }
  }

  private clearSnapObserver(): void {
    this.detachSnapObserver?.();
    this.detachSnapObserver = null;
    this.observedSnappingHelper = null;
    this.updateSnap(null);
  }

  private refreshSnapObserver(): void {
    if (
      this.snapObserverRemoved ||
      !this.map ||
      !this.options.snapEventsEnabled ||
      !this.snappingEnabled
    ) {
      return;
    }
    const helper =
      (
        this.geoman as unknown as {
          actionInstances?: { helper__snapping?: unknown };
        } | null
      )?.actionInstances?.helper__snapping ?? null;
    if (helper === this.observedSnappingHelper) return;
    this.clearSnapObserver();
    this.observedSnappingHelper = helper;
    this.detachSnapObserver = observeSnapping(helper, (event) =>
      this.updateSnap(event),
    );
  }

  // ============================================================================
  // History Management (Undo/Redo)
  // ============================================================================

  /**
   * Return the active history backend: an external shared adapter if configured,
   * otherwise the internal HistoryManager (or null if history is disabled).
   */
  private getActiveHistory(): HistoryAdapter | null {
    return this.historyAdapter ?? this.historyManager;
  }

  private isExecutingHistory(): boolean {
    return (
      this.isExecutingExternalHistory ||
      (this.historyManager?.isExecutingCommand() ?? false)
    );
  }

  /**
   * Attach or detach an external shared history adapter (for example, a host
   * application's global undo/redo stack). When attached, GeoEditor records
   * commands into the shared adapter, delegates undo/redo to it, and keeps its
   * toolbar buttons synchronized with external history changes.
   */
  setHistoryAdapter(adapter: HistoryAdapter | null): void {
    this.unsubscribeHistoryAdapter?.();
    this.unsubscribeHistoryAdapter = null;
    this.historyAdapter = adapter;

    if (adapter) {
      if (typeof adapter.subscribe === "function") {
        this.unsubscribeHistoryAdapter = adapter.subscribe(() => {
          this.syncHistoryState("external");
        });
      }
      this.syncHistoryState("external");
    } else if (!this.historyManager && this.options.enableHistory !== false) {
      this.historyManager = new HistoryManager(
        this.options.maxHistorySize,
        (canUndo, canRedo) => {
          this.updateHistoryButtonStates(canUndo, canRedo);
          this.options.onHistoryChange?.(canUndo, canRedo);
        },
      );
      this.syncHistoryState("editor");
    } else {
      this.syncHistoryState("editor");
    }
  }

  /**
   * Return the currently attached external history adapter, if any.
   */
  getHistoryAdapter(): HistoryAdapter | null {
    return this.historyAdapter;
  }

  /**
   * Synchronize GeoEditor's toolbar history controls and listeners with the
   * current history state (useful when a host application updates its global
   * undo/redo stack without a `subscribe()` hook).
   */
  syncHistoryState(source: "editor" | "external" = "external"): void {
    const state = this.getHistoryState();
    const canUndo = this.canUndo();
    const canRedo = this.canRedo();
    this.updateHistoryButtonStates(canUndo, canRedo);
    if (source === "external") {
      this.options.onHistoryChange?.(canUndo, canRedo);
    }
    if (state) {
      this.emitHistoryStateChange("sync", source);
    }
  }

  /**
   * Notify GeoEditor that an external action (such as a separate global
   * application undo/redo or layer reset) modified map state outside
   * GeoEditor's internal history. Clears stale internal history entries so
   * GeoEditor undo/redo cannot revert a state its stack no longer represents.
   * No-op when a shared `historyAdapter` is active.
   */
  notifyExternalStateChange(reason?: string): void {
    if (this.historyAdapter || !this.historyManager) {
      return;
    }
    this.historyManager.clear();
    this.emitHistoryStateChange("invalidate", "external", reason ?? null);
  }

  private emitHistoryStateChange(
    action: HistoryChangeEvent["action"],
    source: "editor" | "external",
    description?: string | null,
  ): void {
    const state = this.getHistoryState();
    if (!state) return;
    this.historyRevision++;
    const event: HistoryChangeEvent = {
      action,
      state,
      revision: this.historyRevision,
      description:
        description !== undefined
          ? description
          : (this.getActiveHistory()?.getUndoDescription?.() ?? null),
      source,
    };
    this.options.onHistoryStateChange?.(event);
    if (this.map) {
      this.emitEvent("gm:historychange", event);
    }
  }

  /**
   * Wrap a command before handing it to an external shared history adapter so
   * that host-initiated global undo/redo suppresses recursive re-recording and
   * keeps selection highlights synchronized.
   */
  private wrapCommandForExternalHistory(command: Command): Command {
    return {
      description: command.description,
      type: command.type,
      execute: () => {
        this.isExecutingExternalHistory = true;
        try {
          command.execute();
        } finally {
          this.isExecutingExternalHistory = false;
        }
        this.refreshSelectionFromGeoman();
        this.refreshLabelLayoutIfActive();
      },
      undo: () => {
        this.isExecutingExternalHistory = true;
        try {
          command.undo();
        } finally {
          this.isExecutingExternalHistory = false;
        }
        this.refreshSelectionFromGeoman();
        this.refreshLabelLayoutIfActive();
      },
    };
  }

  private recordHistoryCommand(command: Command): void {
    const history = this.getActiveHistory();
    if (!history || this.isExecutingHistory()) {
      return;
    }
    if (this.historyAdapter) {
      this.historyAdapter.record(this.wrapCommandForExternalHistory(command));
      const canUndo = this.canUndo();
      const canRedo = this.canRedo();
      this.updateHistoryButtonStates(canUndo, canRedo);
      this.options.onHistoryChange?.(canUndo, canRedo);
    } else {
      history.record(command);
    }
    this.emitHistoryStateChange("record", "editor", command.description);
  }

  /**
   * Undo the last operation.
   * @returns true if undo was successful, false if nothing to undo or async imports are in flight
   */
  undo(): boolean {
    if (this.isLayerLocked()) {
      return false;
    }
    const history = this.getActiveHistory();
    if (!history || this.pendingHistoryImports > 0 || this.isExecutingHistory()) {
      return false;
    }
    const description = history.getUndoDescription?.() ?? null;
    let undone: boolean;
    if (this.historyAdapter) {
      this.isExecutingExternalHistory = true;
      try {
        undone = this.historyAdapter.undo();
      } finally {
        this.isExecutingExternalHistory = false;
      }
    } else {
      undone = history.undo();
    }
    if (undone) {
      this.refreshSelectionFromGeoman();
      this.refreshLabelLayoutIfActive();
      if (this.historyAdapter) {
        const canUndo = this.canUndo();
        const canRedo = this.canRedo();
        this.updateHistoryButtonStates(canUndo, canRedo);
        this.options.onHistoryChange?.(canUndo, canRedo);
      }
      this.emitHistoryStateChange("undo", "editor", description);
    }
    return undone;
  }

  /**
   * Redo the last undone operation.
   * @returns true if redo was successful, false if nothing to redo or async imports are in flight
   */
  redo(): boolean {
    if (this.isLayerLocked()) {
      return false;
    }
    const history = this.getActiveHistory();
    if (!history || this.pendingHistoryImports > 0 || this.isExecutingHistory()) {
      return false;
    }
    const description = history.getRedoDescription?.() ?? null;
    let redone: boolean;
    if (this.historyAdapter) {
      this.isExecutingExternalHistory = true;
      try {
        redone = this.historyAdapter.redo();
      } finally {
        this.isExecutingExternalHistory = false;
      }
    } else {
      redone = history.redo();
    }
    if (redone) {
      this.refreshSelectionFromGeoman();
      this.refreshLabelLayoutIfActive();
      if (this.historyAdapter) {
        const canUndo = this.canUndo();
        const canRedo = this.canRedo();
        this.updateHistoryButtonStates(canUndo, canRedo);
        this.options.onHistoryChange?.(canUndo, canRedo);
      }
      this.emitHistoryStateChange("redo", "editor", description);
    }
    return redone;
  }

  /**
   * Check if undo is available.
   */
  canUndo(): boolean {
    if (this.isLayerLocked()) return false;
    if (this.pendingHistoryImports > 0) return false;
    return this.getActiveHistory()?.canUndo() ?? false;
  }

  /**
   * Check if redo is available.
   */
  canRedo(): boolean {
    if (this.isLayerLocked()) return false;
    if (this.pendingHistoryImports > 0) return false;
    return this.getActiveHistory()?.canRedo() ?? false;
  }

  /**
   * Clear all history.
   */
  clearHistory(): void {
    const history = this.getActiveHistory();
    if (!history) return;
    history.clear?.();
    if (this.historyAdapter) {
      const canUndo = this.canUndo();
      const canRedo = this.canRedo();
      this.updateHistoryButtonStates(canUndo, canRedo);
      this.options.onHistoryChange?.(canUndo, canRedo);
    }
    this.emitHistoryStateChange("clear", "editor", null);
  }

  /**
   * Get the current history state.
   * @returns History state with canUndo, canRedo, and counts, or null if history is disabled
   */
  getHistoryState(): HistoryState | null {
    const history = this.getActiveHistory();
    if (!history) return null;
    if (typeof history.getState === "function") {
      return history.getState();
    }
    const canUndo = history.canUndo();
    const canRedo = history.canRedo();
    return {
      canUndo,
      canRedo,
      undoCount: canUndo ? 1 : 0,
      redoCount: canRedo ? 1 : 0,
    };
  }

  /**
   * Get the command context for creating commands.
   */
  private getCommandContext(): CommandContext | null {
    if (!this.geoman) {
      return null;
    }

    const generation = this.geomanGeneration;
    const rawFeaturesApi = this.geoman.features;
    const featuresApi = new Proxy(rawFeaturesApi, {
      get: (target, prop, receiver) => {
        if (prop === "importGeoJsonFeature") {
          return (feature: Feature) => {
            const sig = this.getFeatureGeometrySignature(feature);
            if (this.geomanGeneration === generation) {
              this.addSuppressedCreateSignature(sig);
            }
            const imported = target.importGeoJsonFeature(feature);
            this.trackInternalImport(imported, feature, generation);
            return imported;
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    return {
      featuresApi,
      onFeatureCreate: this.options.onFeatureCreate,
      onFeatureDelete: this.options.onFeatureDelete,
      onFeatureEdit: this.options.onFeatureEdit,
    };
  }

  /**
   * Record a create operation in history.
   */
  private recordCreateOperation(feature: Feature): void {
    if (this.options.persistObjectHistory && !this.isExecutingHistory()) {
      this.recordFeatureVersion(
        feature,
        `Created ${feature.geometry?.type ?? "Feature"}`,
        "local",
      );
    }
    if (
      !this.getActiveHistory() ||
      this.isExecutingHistory() ||
      this.isPerformingCompositeOperation ||
      this.consumeSuppressedCreateSignature(feature)
    ) {
      return;
    }

    const context = this.getCommandContext();
    if (!context) {
      return;
    }

    const command = new CreateFeatureCommand(feature, context);
    this.recordHistoryCommand(command);
  }

  /**
   * Record an edit operation in history.
   */
  private recordEditOperation(oldFeature: Feature, newFeature: Feature): void {
    if (this.options.persistObjectHistory && !this.isExecutingHistory()) {
      const id = extractObjectId(newFeature) ?? extractObjectId(oldFeature);
      if (id && !this.objectHistoryStore.getRecord(id)) {
        this.objectHistoryStore.recordRevision(oldFeature, {
          objectId: id,
          summary: `Initial ${oldFeature.geometry?.type ?? "Feature"}`,
          source: "local",
        });
      }
      this.recordFeatureVersion(
        newFeature,
        `Edited ${newFeature.geometry?.type ?? "Feature"}`,
        "local",
      );
    }
    if (
      !this.getActiveHistory() ||
      this.isExecutingHistory() ||
      this.isPerformingCompositeOperation
    ) {
      return;
    }

    const context = this.getCommandContext();
    if (!context) {
      return;
    }

    const command = new EditFeatureCommand(oldFeature, newFeature, context);
    this.recordHistoryCommand(command);
  }

  /**
   * Record the edited polygon and every adjacent polygon changed through a
   * shared node as one undoable operation.
   */
  private recordTopologyEditOperation(
    oldFeature: Feature,
    newFeature: Feature,
    propagatedEdits: Array<{
      oldFeature: Feature;
      newFeature: Feature;
    }>,
  ): void {
    if (
      !this.getActiveHistory() ||
      this.isExecutingHistory() ||
      this.isPerformingCompositeOperation
    ) {
      return;
    }

    const context = this.getCommandContext();
    if (!context) return;

    const commands = [
      new EditFeatureCommand(oldFeature, newFeature, context),
      ...propagatedEdits.map(
        (edit) =>
          new EditFeatureCommand(edit.oldFeature, edit.newFeature, context),
      ),
    ];
    this.recordHistoryCommand(
      new CompositeCommand(commands, "Edit shared polygon nodes"),
    );
  }

  /**
   * Record a delete operation in history.
   */
  private recordDeleteOperation(feature: Feature): void {
    if (
      !this.getActiveHistory() ||
      this.isExecutingHistory() ||
      this.isPerformingCompositeOperation
    ) {
      return;
    }

    const context = this.getCommandContext();
    if (!context) {
      return;
    }

    const command = new DeleteFeatureCommand(feature, context);
    this.recordHistoryCommand(command);
  }

  /**
   * Record a composite operation (union, difference, split) in history.
   */
  private recordCompositeOperation(
    deletedFeatures: Feature[],
    createdFeatures: Feature[],
    description: string,
  ): CreateFeatureCommand[] {
    if (!this.getActiveHistory() || this.isExecutingHistory()) {
      return [];
    }

    const context = this.getCommandContext();
    if (!context) {
      return [];
    }

    const commands: (DeleteFeatureCommand | CreateFeatureCommand)[] = [];
    const createCommands: CreateFeatureCommand[] = [];

    // Add delete commands for original features
    for (const feature of deletedFeatures) {
      commands.push(new DeleteFeatureCommand(feature, context));
    }

    // Add create commands for new features
    for (const feature of createdFeatures) {
      const cmd = new CreateFeatureCommand(feature, context);
      commands.push(cmd);
      createCommands.push(cmd);
    }

    const composite = new CompositeCommand(commands, description);
    this.recordHistoryCommand(composite);
    return createCommands;
  }

  /**
   * Update history button states (enabled/disabled) and action tooltips.
   */
  private updateHistoryButtonStates(canUndo: boolean, canRedo: boolean): void {
    if (!this.container) return;
    const undoBtn = this.container.querySelector(
      '[data-history="undo"]',
    ) as HTMLButtonElement | null;
    const redoBtn = this.container.querySelector(
      '[data-history="redo"]',
    ) as HTMLButtonElement | null;
    const history = this.getActiveHistory();
    const undoDesc = history?.getUndoDescription?.() ?? null;
    const redoDesc = history?.getRedoDescription?.() ?? null;

    if (undoBtn) {
      undoBtn.disabled = !canUndo;
      undoBtn.title =
        canUndo && undoDesc
          ? `Undo: ${undoDesc} (Ctrl+Z)`
          : "Undo (Ctrl+Z)";
    }
    if (redoBtn) {
      redoBtn.disabled = !canRedo;
      redoBtn.title =
        canRedo && redoDesc
          ? `Redo: ${redoDesc} (Ctrl+Y)`
          : "Redo (Ctrl+Y)";
    }
  }

  /**
   * Create the history tools group (undo/redo buttons).
   */
  private createHistoryToolsGroup(): HTMLElement {
    const group = document.createElement("div");
    group.className = `${CSS_PREFIX}-tool-group`;

    if (this.options.showLabels) {
      const groupLabel = document.createElement("div");
      groupLabel.className = `${CSS_PREFIX}-tool-group-label`;
      groupLabel.textContent = "History";
      group.appendChild(groupLabel);
    }

    const buttons = document.createElement("div");
    buttons.className = `${CSS_PREFIX}-tool-buttons`;

    // Undo button
    const undoBtn = document.createElement("button");
    undoBtn.className = `${CSS_PREFIX}-tool-button`;
    undoBtn.dataset.history = "undo";
    undoBtn.setAttribute("aria-label", "Undo (Ctrl+Z)");
    undoBtn.title = "Undo (Ctrl+Z)";
    undoBtn.disabled = !this.canUndo();
    undoBtn.innerHTML =
      '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M12.5 8c-2.65 0-5.05 1.04-6.93 2.75L2.5 7.69v7.81h7.81l-3.12-3.12c1.36-1.2 3.13-1.88 5.04-1.88 3.31 0 6.13 2.04 7.31 4.94l2.33-.91C20.32 10.93 16.73 8 12.5 8z" fill="currentColor"/></svg>';
    undoBtn.addEventListener("click", () => this.undo());
    buttons.appendChild(undoBtn);

    // Redo button
    const redoBtn = document.createElement("button");
    redoBtn.className = `${CSS_PREFIX}-tool-button`;
    redoBtn.dataset.history = "redo";
    redoBtn.setAttribute("aria-label", "Redo (Ctrl+Y)");
    redoBtn.title = "Redo (Ctrl+Y)";
    redoBtn.disabled = !this.canRedo();
    redoBtn.innerHTML =
      '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M18.43 10.75C16.55 9.04 14.15 8 11.5 8c-4.23 0-7.82 2.93-9.37 6.53l2.33.91c1.18-2.9 4-4.94 7.31-4.94 1.91 0 3.68.68 5.04 1.88l-3.12 3.12h7.81V7.69l-3.07 3.06z" fill="currentColor"/></svg>';
    redoBtn.addEventListener("click", () => this.redo());
    buttons.appendChild(redoBtn);

    group.appendChild(buttons);
    return group;
  }

  getPanelElement(): HTMLElement | null {
    return this.attributePanel ?? null;
  }
}
