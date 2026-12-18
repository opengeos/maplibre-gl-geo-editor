import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Feature, FeatureCollection, Polygon } from "geojson";
import type { Map as MapLibreMap } from "maplibre-gl";
import { GeoEditor } from "../../src/lib/core/GeoEditor";
import { ObjectHistoryStore } from "../../src/lib/core/objectHistory";
import type {
  FeatureHistoryStoreData,
  GeomanInstance,
  ObjectHistoryStorageAdapter,
} from "../../src/lib/core/types";

function makePolygon(id: string, xOffset: number, label = "Parcel A"): Feature<Polygon> {
  return {
    type: "Feature",
    id,
    properties: { name: label },
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [xOffset, 0],
          [xOffset + 1, 0],
          [xOffset + 1, 1],
          [xOffset, 1],
          [xOffset, 0],
        ],
      ],
    },
  };
}

function createEditorFixture(options: ConstructorParameters<typeof GeoEditor>[0] = {}) {
  const store = new Map<string, Feature>();
  const containerEl = document.createElement("div");
  const canvas = document.createElement("canvas");
  const mockMap = {
    getCanvas: vi.fn(() => canvas),
    getContainer: vi.fn(() => containerEl),
    on: vi.fn(),
    off: vi.fn(),
    getLayer: vi.fn(() => undefined),
    getSource: vi.fn(() => undefined),
    addSource: vi.fn(),
    addLayer: vi.fn(),
    removeLayer: vi.fn(),
    removeSource: vi.fn(),
    getStyle: vi.fn(() => ({ layers: [] })),
    fitBounds: vi.fn(),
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
        features: [...store.values()],
      })),
      forEach: vi.fn((cb: (fd: unknown) => void) => {
        for (const [id, f] of store.entries()) {
          cb({
            id,
            getGeoJson: () => f,
            updateGeometry: (geom: Feature["geometry"]) => {
              const cur = store.get(id);
              if (cur) store.set(id, { ...cur, geometry: geom });
            },
            updateProperties: (props: Record<string, unknown>) => {
              const cur = store.get(id);
              if (cur) store.set(id, { ...cur, properties: { ...props } });
            },
            delete: () => store.delete(id),
          });
        }
      }),
      delete: vi.fn((target: string | { id: string }) => {
        const id = typeof target === "string" ? target : target?.id;
        if (id) store.delete(id);
      }),
      deleteAll: vi.fn(async () => {
        store.clear();
      }),
      importGeoJsonFeature: vi.fn((f: Feature) => {
        const id = String(f.id ?? `f-${store.size + 1}`);
        const saved = structuredClone({ ...f, id });
        store.set(id, saved);
        return {
          id,
          getGeoJson: () => saved,
          delete: () => store.delete(id),
        };
      }),
      importGeoJson: vi.fn(async (fc: FeatureCollection) => {
        for (const f of fc.features) {
          const id = String(f.id ?? `f-${store.size + 1}`);
          store.set(id, structuredClone({ ...f, id }));
        }
        return { stats: { success: fc.features.length } };
      }),
      get: vi.fn(),
    },
  };

  const editor = new GeoEditor({
    createPopup: () => {
      const popup = {
        setLngLat: () => popup,
        setDOMContent: () => popup,
        setHTML: () => popup,
        addTo: () => popup,
        remove: () => popup,
      };
      return popup as unknown as ReturnType<
        NonNullable<ConstructorParameters<typeof GeoEditor>[0]["createPopup"]>
      >;
    },
    ...options,
  });
  editor.onAdd(mockMap as unknown as MapLibreMap);
  editor.setGeoman(mockGeoman as unknown as GeomanInstance);
  return { editor, store, mockMap, mockGeoman };
}

describe("ObjectHistoryStore core persistence, external edits, conflicts, and permissions (Issue #78)", () => {
  it("persists via storage adapter, detects external edits, and handles abort/force/branch conflict resolution", () => {
    let persisted: FeatureHistoryStoreData | null = null;
    const adapter: ObjectHistoryStorageAdapter = {
      load: () => persisted,
      save: (data) => {
        persisted = structuredClone(data);
      },
    };

    const store1 = new ObjectHistoryStore({
      actor: { id: "alice", name: "Alice", role: "editor" },
      storageAdapter: adapter,
    });
    const v1 = makePolygon("parcel-1", 0, "Original Parcel");
    const v2 = makePolygon("parcel-1", 5, "Alice Updated");
    store1.recordRevision(v1, { summary: "Created parcel" });
    store1.recordRevision(v2, { summary: "Shifted boundary" });
    expect(persisted).not.toBeNull();

    // Reopen in a brand-new session backed by the same storage adapter
    const store2 = new ObjectHistoryStore({
      actor: { id: "alice", name: "Alice", role: "editor" },
      storageAdapter: adapter,
    });
    expect(store2.getRecord("parcel-1")?.revisions).toHaveLength(2);

    // Simulate external collaborator modifying the saved geometry
    const externalEdit = makePolygon("parcel-1", 20, "Bob External Edit");
    const reconciled = store2.reconcileFeature(externalEdit, {
      id: "bob",
      name: "Bob",
      role: "editor",
    });
    expect(reconciled.externalEditDetected).toBe(true);
    expect(reconciled.revision?.source).toBe("external");
    expect(reconciled.revision?.version).toBe(3);

    // Reverting to v1 with default strategy 'abort' detects conflict and does not overwrite
    const aborted = store2.prepareRevert("parcel-1", 1, externalEdit, {
      onConflict: "abort",
    });
    expect(aborted.success).toBe(false);
    expect(aborted.conflict?.detected).toBe(true);
    expect(aborted.conflict?.interveningRevisions).toHaveLength(1);

    // Resolving with 'branch' preserves original and creates a branched v1 copy
    const branched = store2.prepareRevert("parcel-1", 1, externalEdit, {
      onConflict: "branch",
    });
    expect(branched.success).toBe(true);
    expect(branched.feature?.properties?.name).toBe("Original Parcel");
    expect(branched.feature?.properties?.__branched_from).toBe("parcel-1");
    expect(store2.getRecord("parcel-1")?.revisions).toHaveLength(3);

    // Resolving with 'force' appends a non-destructive v4 revert revision
    const forced = store2.prepareRevert("parcel-1", 1, externalEdit, {
      onConflict: "force",
    });
    expect(forced.success).toBe(true);
    expect(forced.revision?.version).toBe(4);
    expect(forced.revision?.source).toBe("revert");
    expect(store2.getRecord("parcel-1")?.revisions).toHaveLength(4);
  });

  it("enforces viewer restrictions, admin-only force revert, and custom permission hooks", () => {
    const store = new ObjectHistoryStore({
      actor: { id: "alice", role: "editor" },
      permissionPolicy: { restrictForceRevertToAdmin: true },
    });
    const v1 = makePolygon("obj-1", 0);
    const bobEdit = makePolygon("obj-1", 10);
    store.recordRevision(v1);
    store.reconcileFeature(bobEdit, { id: "bob", role: "editor" });

    // Viewer cannot revert at all
    const viewerAttempt = store.prepareRevert("obj-1", 1, bobEdit, {
      actor: { id: "carol", role: "viewer" },
      onConflict: "branch",
    });
    expect(viewerAttempt.success).toBe(false);
    expect(viewerAttempt.permissionDenied).toBe(true);

    // Editor cannot force-revert another user's conflict when restrictForceRevertToAdmin is true
    const editorForce = store.prepareRevert("obj-1", 1, bobEdit, {
      actor: { id: "alice", role: "editor" },
      onConflict: "force",
    });
    expect(editorForce.success).toBe(false);
    expect(editorForce.permissionDenied).toBe(true);

    // Admin IS permitted to force-revert
    const adminForce = store.prepareRevert("obj-1", 1, bobEdit, {
      actor: { id: "dana", role: "admin" },
      onConflict: "force",
    });
    expect(adminForce.success).toBe(true);

    // Custom canRevert hook
    store.setPermissionPolicy({
      canRevert: ({ actor }) =>
        actor.id === "special-bot"
          ? { allowed: true }
          : { allowed: false, reason: "Locked to automation" },
    });
    const denied = store.prepareRevert("obj-1", 1, adminForce.feature!, {
      actor: { id: "dana", role: "admin" },
      onConflict: "force",
    });
    expect(denied.permissionDenied).toBe(true);
    expect(denied.error).toContain("Locked to automation");
  });
});

describe("GeoEditor persistent per-object editing history round-trip & UI (Issue #78)", () => {
  beforeEach(() => {
    vi.stubGlobal("URL", {
      createObjectURL: vi.fn(() => "blob:mock"),
      revokeObjectURL: vi.fn(),
    });
  });

  it("survives saveGeoJson -> external modification -> loadGeoJson -> conflict UI -> force revert", async () => {
    // Session 1: create and edit a parcel, then save GeoJSON
    const session1 = createEditorFixture({
      objectHistoryActor: { id: "alice", name: "Alice", role: "editor" },
    });
    const v1 = makePolygon("parcel-42", 0, "Parcel 42 v1");
    const v2 = makePolygon("parcel-42", 3, "Parcel 42 v2");
    session1.store.set("parcel-42", v1);
    session1.editor.recordFeatureVersion(v1, "Initial survey");
    session1.store.set("parcel-42", v2);
    session1.editor.recordFeatureVersion(v2, "Adjusted east edge");

    const saved = session1.editor.saveGeoJson("parcels.geojson");
    expect(saved.count).toBe(1);

    // Simulate another editor modifying the saved file outside GeoEditor
    const externallyModifiedFc = structuredClone(saved.featureCollection);
    (externallyModifiedFc.features[0].geometry as Polygon).coordinates[0][1][0] = 99;
    externallyModifiedFc.features[0].properties!.name = "External Change";

    // Session 2: fresh GeoEditor loads the externally modified GeoJSON
    const session2 = createEditorFixture({
      objectHistoryActor: { id: "alice", name: "Alice", role: "editor" },
    });
    await session2.editor.loadGeoJson(externallyModifiedFc, "parcels.geojson");

    const history = session2.editor.getFeatureHistory("parcel-42");
    expect(history).not.toBeNull();
    expect(history!.revisions).toHaveLength(3);
    expect(history!.revisions[2].source).toBe("external");
    expect(history!.hasExternalEdits).toBe(true);

    // Open Object Version History panel in toolbar UI
    session2.editor.selectFeatures([session2.store.get("parcel-42")!]);
    const container = (session2.editor as unknown as { container: HTMLElement })
      .container;
    const histBtn = container.querySelector(
      'button[data-helper="object-history"]',
    ) as HTMLButtonElement;
    histBtn.click();

    const panel = container.querySelector(
      ".geo-editor-object-history-panel",
    ) as HTMLDivElement;
    expect(panel).not.toBeNull();
    expect(panel.querySelectorAll(".geo-editor-object-history-item")).toHaveLength(
      3,
    );

    // Click Revert to v1 -> triggers conflict banner with Force Revert & Create Branch
    const revertV1Btn = panel.querySelector(
      'button[data-revert-version="1"]',
    ) as HTMLButtonElement;
    revertV1Btn.click();
    const conflictBanner = panel.querySelector('[data-conflict-banner="true"]');
    expect(conflictBanner).not.toBeNull();

    // Click Force Revert -> restores v1 geometry & properties, appends v4 revert revision
    const forceBtn = panel.querySelector(
      'button[data-resolve-conflict="force"]',
    ) as HTMLButtonElement;
    forceBtn.click();

    const restored = session2.store.get("parcel-42") as Feature<Polygon>;
    expect(restored.properties?.name).toBe("Parcel 42 v1");
    expect(restored.geometry.coordinates[0][1][0]).toBe(1);
    expect(session2.editor.getFeatureHistory("parcel-42")?.revisions).toHaveLength(
      4,
    );
  });
});
