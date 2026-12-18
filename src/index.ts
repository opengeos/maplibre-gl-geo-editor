// Core exports
export { GeoEditor } from "./lib/core/GeoEditor";
export { HistoryManager } from "./lib/core/HistoryManager";

// Adapter export
export { GeoEditorLayerAdapter } from "./lib/adapters/GeoEditorLayerAdapter";
export type {
  GeoEditorOptions,
  GeoEditorPopup,
  GeoEditorPopupOptions,
  GeoEditorState,
  DrawMode,
  EditMode,
  ToolMode,
  ToolHelpInfo,
  ToolShortcutMap,
  HelperMode,
  FileMode,
  ToolbarPosition,
  ToolbarOrientation,
  SelectedFeature,
  ScaleOptions,
  SimplifyOptions,
  CopyOptions,
  SplitOptions,
  UnionOptions,
  DifferenceOptions,
  LassoOptions,
  SplitResult,
  UnionResult,
  DifferenceResult,
  SimplifyResult,
  DeleteRingResult,
  LassoResult,
  GeoJsonLoadResult,
  GeoJsonSaveResult,
  ScaleHandle,
  ScaleHandlePosition,
  GeomanInstance,
  GeomanFeaturesAPI,
  GeoEditorEventMap,
  GeoEditorEventType,
  SnapEvent,
  SnapTarget,
  // History types
  HistoryOperationType,
  Command,
  HistoryState,
  HistoryAdapter,
  HistoryChangeEvent,
  // Attribute editing types
  AttributeFieldType,
  AttributeFieldDefinition,
  AttributeSchema,
  AttributeChangeEvent,
  // Cross-layer transfer types
  VectorGeometryFamily,
  VectorLayerTarget,
  LayerTransferResult,
  // Editable / annotation / sketch layer types
  EditableLayerKind,
  EditableLayerStyle,
  EditableLayer,
  LayerSaveResult,
  LayerLockChangeEvent,
  // Selectable snap target types
  SnapTargetType,
  SnapTargetConfig,
  SnapMatch,
  // Exact dimensions types
  DistanceUnit,
  ExactDimensionTool,
  ExactDimensionValues,
  ExactDimensionValidationResult,
  ExactDimensionApplyResult,
  // Label collision handling types
  LabelPlacementStatus,
  LabelCollisionOptions,
  LabelPlacement,
  LabelPlacementResult,
  // Persistent per-object editing history types
  FeatureRevisionSource,
  ConflictResolutionStrategy,
  ObjectHistoryActor,
  FeatureRevision,
  FeatureHistoryRecord,
  FeatureHistoryStoreData,
  ObjectHistoryStorageAdapter,
  ObjectHistoryPermissionPolicy,
  RevertConflictInfo,
  RevertFeatureOptions,
  RevertFeatureResult,
  ObjectHistoryChangeEvent,
} from "./lib/core/types";
export {
  ObjectHistoryStore,
  LocalStorageObjectHistoryAdapter,
} from "./lib/core/objectHistory";

// Feature exports
export type { RingLocation } from "./lib/features/DeleteRingFeature";
export {
  CopyFeature,
  SimplifyFeature,
  UnionFeature,
  DifferenceFeature,
  ScaleFeature,
  LassoFeature,
  SplitFeature,
  DeleteRingFeature,
} from "./lib/features";

// Utility exports
export * from "./lib/utils";

// Constants
export {
  DEFAULT_DRAW_MODES,
  DEFAULT_EDIT_MODES,
  ADVANCED_EDIT_MODES,
  DEFAULT_FILE_MODES,
  DEFAULT_OPTIONS,
  CSS_PREFIX,
} from "./lib/core/constants";

// Import CSS (for bundlers that support it)
import "./lib/styles/geo-editor.css";
