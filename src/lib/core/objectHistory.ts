import type { Feature, GeoJsonProperties, Geometry } from "geojson";
import * as turf from "@turf/turf";
import type {
  ConflictResolutionStrategy,
  FeatureHistoryRecord,
  FeatureHistoryStoreData,
  FeatureRevision,
  FeatureRevisionSource,
  ObjectHistoryActor,
  ObjectHistoryPermissionPolicy,
  ObjectHistoryStorageAdapter,
  RevertConflictInfo,
  RevertFeatureOptions,
  RevertFeatureResult,
} from "./types";

export const EMBEDDED_HISTORY_PROPERTY = "__object_history";

const VOLATILE_PROPERTY_KEYS = new Set([
  EMBEDDED_HISTORY_PROPERTY,
  "__gm_id",
  "__gm_shape",
  "__gm_text",
]);

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(",")}}`;
}

/**
 * Deterministic 32-bit FNV-1a hex hash of canonical JSON, sufficient for
 * external-edit divergence detection across save/reload cycles.
 */
function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function sanitizePropertiesForSnapshot(
  properties: GeoJsonProperties | undefined,
): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  if (!properties || typeof properties !== "object") return clean;
  for (const [key, val] of Object.entries(properties)) {
    if (VOLATILE_PROPERTY_KEYS.has(key)) continue;
    clean[key] = structuredClone(val);
  }
  return clean;
}

export function computeFeatureContentHash(feature: Feature): string {
  const payload = {
    geometry: feature.geometry,
    properties: sanitizePropertiesForSnapshot(feature.properties),
  };
  return fnv1aHex(stableStringify(payload));
}

export function extractObjectId(feature: Feature): string | null {
  const props = feature.properties as
    | {
        __object_id?: string | number;
        __gm_id?: string | number;
        id?: string | number;
      }
    | undefined;
  const raw = props?.__object_id ?? feature.id ?? props?.__gm_id ?? props?.id;
  if (raw === undefined || raw === null) return null;
  const str = String(raw).trim();
  return str.length > 0 ? str : null;
}

/**
 * Built-in localStorage persistence adapter for per-object editing history.
 */
export class LocalStorageObjectHistoryAdapter
  implements ObjectHistoryStorageAdapter
{
  private key: string;

  constructor(storageKey: string) {
    this.key = storageKey;
  }

  load(): FeatureHistoryStoreData | null {
    if (typeof window === "undefined" || !window.localStorage) return null;
    try {
      const raw = window.localStorage.getItem(this.key);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as FeatureHistoryStoreData;
      if (parsed && parsed.schemaVersion === 1 && parsed.records) {
        return parsed;
      }
    } catch {
      // Ignore unavailable or malformed localStorage data
    }
    return null;
  }

  save(data: FeatureHistoryStoreData): void {
    if (typeof window === "undefined" || !window.localStorage) return;
    try {
      window.localStorage.setItem(this.key, JSON.stringify(data));
    } catch {
      // Ignore quota or privacy errors
    }
  }
}

export interface ObjectHistoryStoreOptions {
  actor?: ObjectHistoryActor;
  permissionPolicy?: ObjectHistoryPermissionPolicy;
  storageAdapter?: ObjectHistoryStorageAdapter;
  maxRevisionsPerObject?: number;
}

/**
 * Manages persistent per-object versioned change records across save/reopen,
 * external-edit reconciliation, conflict detection/resolution, and permissions.
 */
export class ObjectHistoryStore {
  private records = new Map<string, FeatureHistoryRecord>();
  private actor: ObjectHistoryActor;
  private permissionPolicy: ObjectHistoryPermissionPolicy;
  private storageAdapter: ObjectHistoryStorageAdapter | null;
  private maxRevisionsPerObject: number;
  private revisionCounter = 0;

  constructor(options: ObjectHistoryStoreOptions = {}) {
    this.actor = options.actor ?? { id: "local-user", role: "editor" };
    this.permissionPolicy = options.permissionPolicy ?? {};
    this.storageAdapter = options.storageAdapter ?? null;
    this.maxRevisionsPerObject = options.maxRevisionsPerObject ?? 100;

    if (this.storageAdapter) {
      const loaded = this.storageAdapter.load();
      if (loaded) {
        this.importData(loaded);
      }
    }
  }

  getActor(): ObjectHistoryActor {
    return { ...this.actor };
  }

  setActor(actor: ObjectHistoryActor): void {
    this.actor = { ...actor };
  }

  setPermissionPolicy(policy: ObjectHistoryPermissionPolicy): void {
    this.permissionPolicy = { ...policy };
  }

  getRecord(objectId: string): FeatureHistoryRecord | null {
    const rec = this.records.get(String(objectId));
    return rec ? structuredClone(rec) : null;
  }

  getAllRecords(): Record<string, FeatureHistoryRecord> {
    const out: Record<string, FeatureHistoryRecord> = {};
    for (const [id, rec] of this.records.entries()) {
      out[id] = structuredClone(rec);
    }
    return out;
  }

  exportData(): FeatureHistoryStoreData {
    return {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      records: this.getAllRecords(),
    };
  }

  importData(data: FeatureHistoryStoreData): void {
    if (!data || !data.records || typeof data.records !== "object") return;
    for (const [id, incoming] of Object.entries(data.records)) {
      if (!incoming || !Array.isArray(incoming.revisions)) continue;
      this.mergeIncomingRecord(id, incoming);
    }
    this.persist();
  }

  /**
   * Append a new revision for an object when its geometry or user properties changed.
   */
  recordRevision(
    feature: Feature,
    options: {
      objectId?: string;
      summary?: string;
      source?: FeatureRevisionSource;
      actor?: ObjectHistoryActor;
      force?: boolean;
      parentRevisionId?: string | null;
    } = {},
  ): FeatureRevision | null {
    const objectId = options.objectId ?? extractObjectId(feature);
    if (!objectId || !feature.geometry) return null;

    const hash = computeFeatureContentHash(feature);
    const existing = this.records.get(objectId);
    const head =
      existing && existing.revisions.length > 0
        ? existing.revisions[existing.revisions.length - 1]
        : null;

    if (!options.force && head && head.contentHash === hash) {
      return null;
    }

    const version = (head?.version ?? 0) + 1;
    const revisionId = `rev-${objectId}-v${version}-${++this.revisionCounter}-${Date.now()}`;
    const actor = options.actor ? { ...options.actor } : this.getActor();
    const source: FeatureRevisionSource = options.source ?? "local";
    const summary =
      options.summary ??
      (version === 1
        ? `Created ${feature.geometry.type}`
        : `Updated ${feature.geometry.type}`);

    const revision: FeatureRevision = {
      version,
      revisionId,
      parentRevisionId:
        options.parentRevisionId !== undefined
          ? options.parentRevisionId
          : (head?.revisionId ?? null),
      timestamp: new Date().toISOString(),
      actor,
      source,
      summary,
      contentHash: hash,
      snapshot: {
        geometry: structuredClone(feature.geometry) as Geometry,
        properties: sanitizePropertiesForSnapshot(feature.properties),
      },
    };

    const record: FeatureHistoryRecord = existing ?? {
      objectId,
      revisions: [],
      headRevisionId: null,
      hasExternalEdits: false,
    };
    record.revisions.push(revision);
    if (record.revisions.length > this.maxRevisionsPerObject) {
      record.revisions.splice(
        0,
        record.revisions.length - this.maxRevisionsPerObject,
      );
    }
    record.headRevisionId = revision.revisionId;
    if (source === "external") {
      record.hasExternalEdits = true;
    }

    this.records.set(objectId, record);
    this.persist();
    return structuredClone(revision);
  }

  /**
   * Hydrate any embedded `__object_history` from a loaded feature and detect
   * whether the feature's current geometry/properties were modified externally
   * since its last recorded revision.
   */
  reconcileFeature(
    feature: Feature,
    externalActor: ObjectHistoryActor = {
      id: "external",
      name: "External Editor",
      role: "editor",
    },
  ): {
    objectId: string | null;
    externalEditDetected: boolean;
    revision: FeatureRevision | null;
  } {
    const objectId = extractObjectId(feature);
    if (!objectId || !feature.geometry) {
      return { objectId: null, externalEditDetected: false, revision: null };
    }

    const embedded = (
      feature.properties as Record<string, unknown> | undefined
    )?.[EMBEDDED_HISTORY_PROPERTY] as FeatureHistoryRecord | undefined;
    if (embedded && Array.isArray(embedded.revisions)) {
      this.mergeIncomingRecord(objectId, embedded);
    }

    const existing = this.records.get(objectId);
    const hash = computeFeatureContentHash(feature);
    if (!existing || existing.revisions.length === 0) {
      const initial = this.recordRevision(feature, {
        objectId,
        source: "local",
        summary: `Initial ${feature.geometry.type}`,
      });
      return {
        objectId,
        externalEditDetected: false,
        revision: initial,
      };
    }

    const head = existing.revisions[existing.revisions.length - 1];
    if (head.contentHash !== hash) {
      const extRev = this.recordRevision(feature, {
        objectId,
        source: "external",
        actor: externalActor,
        summary: "External edit detected",
      });
      return {
        objectId,
        externalEditDetected: true,
        revision: extRev,
      };
    }

    return {
      objectId,
      externalEditDetected: false,
      revision: null,
    };
  }

  /**
   * Return a cloned Feature with its persistent per-object history embedded in
   * `properties.__object_history` for round-trip GeoJSON persistence.
   */
  embedHistoryIntoFeature(feature: Feature): Feature {
    const cloned = turf.clone(feature);
    const objectId = extractObjectId(cloned);
    if (!objectId) return cloned;
    const record = this.getRecord(objectId);
    if (!record) return cloned;
    cloned.properties = {
      ...(cloned.properties ?? {}),
      __object_id: objectId,
      [EMBEDDED_HISTORY_PROPERTY]: record,
    };
    return cloned;
  }

  /**
   * Evaluate permissions, reconcile live state, detect conflicts, and build
   * the reverted (or branched) feature for a target historical version.
   */
  prepareRevert(
    objectId: string,
    targetVersion: number,
    liveFeature: Feature | null,
    options: RevertFeatureOptions = {},
  ): RevertFeatureResult {
    const id = String(objectId);
    const actor = options.actor ? { ...options.actor } : this.getActor();
    const strategy: ConflictResolutionStrategy = options.onConflict ?? "abort";

    // Reconcile unsaved live divergence before checking conflicts so external changes are preserved
    if (liveFeature) {
      this.reconcileFeature(liveFeature);
    }

    const record = this.records.get(id);
    if (!record || record.revisions.length === 0) {
      return {
        success: false,
        objectId: id,
        strategy,
        error: `No version history found for object "${id}"`,
      };
    }

    const targetIdx = record.revisions.findIndex(
      (r) => r.version === targetVersion,
    );
    if (targetIdx === -1) {
      return {
        success: false,
        objectId: id,
        strategy,
        error: `Version v${targetVersion} not found for object "${id}"`,
      };
    }

    const targetRevision = record.revisions[targetIdx];
    const head = record.revisions[record.revisions.length - 1];
    const intervening = record.revisions.slice(targetIdx + 1);

    // Detect conflicts:
    // 1. Expected head mismatch (optimistic concurrency check)
    // 2. Intervening external edits or edits authored by another actor
    const reasons: string[] = [];
    if (
      options.expectedHeadRevisionId &&
      options.expectedHeadRevisionId !== head.revisionId
    ) {
      reasons.push(
        `Head revision changed from ${options.expectedHeadRevisionId} to ${head.revisionId}`,
      );
    }
    const conflictingRevisions = intervening.filter(
      (rev) => rev.source === "external" || rev.actor.id !== actor.id,
    );
    if (conflictingRevisions.length > 0) {
      const actors = [
        ...new Set(
          conflictingRevisions.map((r) => r.actor.name || r.actor.id),
        ),
      ].join(", ");
      reasons.push(
        `Object was modified after v${targetVersion} by ${actors} (${conflictingRevisions.length} revision${conflictingRevisions.length === 1 ? "" : "s"})`,
      );
    }

    const hasConflict = reasons.length > 0;
    const conflictInfo: RevertConflictInfo | undefined = hasConflict
      ? {
          detected: true,
          reason: reasons.join("; "),
          currentHeadRevisionId: head.revisionId,
          interveningRevisions: structuredClone(conflictingRevisions),
        }
      : undefined;

    // Permission check (policy hook + built-in role defaults)
    const permCheck = this.checkRevertPermission(
      actor,
      id,
      targetRevision,
      record,
      hasConflict,
      strategy,
    );
    if (!permCheck.allowed) {
      return {
        success: false,
        objectId: id,
        strategy,
        permissionDenied: true,
        conflict: conflictInfo,
        error: permCheck.reason ?? "Permission denied for revert operation",
      };
    }

    if (hasConflict && strategy === "abort") {
      return {
        success: false,
        objectId: id,
        strategy,
        conflict: conflictInfo,
        error: conflictInfo!.reason,
      };
    }

    if (strategy === "branch") {
      const branchId = `${id}-branch-v${targetVersion}-${Date.now()}`;
      const branchedFeature: Feature = {
        type: "Feature",
        id: branchId,
        properties: {
          ...structuredClone(targetRevision.snapshot.properties),
          __object_id: branchId,
          __branched_from: id,
          __branched_version: targetVersion,
        },
        geometry: structuredClone(targetRevision.snapshot.geometry),
      };
      const branchRev = this.recordRevision(branchedFeature, {
        objectId: branchId,
        source: "branch",
        actor,
        parentRevisionId: targetRevision.revisionId,
        summary: `Branched from ${id} v${targetVersion}`,
        force: true,
      });
      return {
        success: true,
        objectId: branchId,
        strategy,
        conflict: conflictInfo,
        feature: branchedFeature,
        revision: branchRev ?? undefined,
      };
    }

    // Standard revert or forced conflict resolution (append-only: never erases history)
    const restoredFeature: Feature = {
      type: "Feature",
      id,
      properties: {
        ...structuredClone(targetRevision.snapshot.properties),
        __object_id: id,
      },
      geometry: structuredClone(targetRevision.snapshot.geometry),
    };
    const revertRev = this.recordRevision(restoredFeature, {
      objectId: id,
      source: "revert",
      actor,
      summary: hasConflict
        ? `Force-reverted to v${targetVersion} (overriding conflict)`
        : `Reverted to v${targetVersion}`,
      force: true,
    });
    return {
      success: true,
      objectId: id,
      strategy,
      conflict: conflictInfo,
      feature: restoredFeature,
      revision: revertRev ?? undefined,
    };
  }

  private checkRevertPermission(
    actor: ObjectHistoryActor,
    featureId: string,
    targetRevision: FeatureRevision,
    record: FeatureHistoryRecord,
    hasConflict: boolean,
    strategy: ConflictResolutionStrategy,
  ): { allowed: boolean; reason?: string } {
    if (this.permissionPolicy.canRevert) {
      const custom = this.permissionPolicy.canRevert({
        actor: { ...actor },
        featureId,
        targetRevision: structuredClone(targetRevision),
        record: structuredClone(record),
        hasConflict,
        strategy,
      });
      if (typeof custom === "boolean") {
        return custom
          ? { allowed: true }
          : { allowed: false, reason: `Actor "${actor.id}" is not permitted to revert "${featureId}"` };
      }
      return custom;
    }

    if (actor.role === "viewer") {
      return {
        allowed: false,
        reason: `Role "viewer" cannot revert object "${featureId}"`,
      };
    }

    if (
      hasConflict &&
      strategy === "force" &&
      this.permissionPolicy.restrictForceRevertToAdmin &&
      actor.role !== "admin" &&
      actor.role !== "owner"
    ) {
      return {
        allowed: false,
        reason: `Only "admin" or "owner" roles may force-revert conflicting edits on "${featureId}"`,
      };
    }

    return { allowed: true };
  }

  private mergeIncomingRecord(
    objectId: string,
    incoming: FeatureHistoryRecord,
  ): void {
    const existing = this.records.get(objectId);
    if (!existing) {
      this.records.set(objectId, {
        objectId,
        revisions: structuredClone(incoming.revisions),
        headRevisionId:
          incoming.revisions[incoming.revisions.length - 1]?.revisionId ?? null,
        hasExternalEdits: Boolean(incoming.hasExternalEdits),
      });
      return;
    }
    const seenIds = new Set(existing.revisions.map((r) => r.revisionId));
    for (const rev of incoming.revisions) {
      if (!seenIds.has(rev.revisionId)) {
        existing.revisions.push(structuredClone(rev));
        seenIds.add(rev.revisionId);
      }
    }
    existing.revisions.sort((a, b) => a.version - b.version);
    existing.headRevisionId =
      existing.revisions[existing.revisions.length - 1]?.revisionId ?? null;
    existing.hasExternalEdits =
      existing.hasExternalEdits || Boolean(incoming.hasExternalEdits);
  }

  private persist(): void {
    if (!this.storageAdapter) return;
    try {
      this.storageAdapter.save(this.exportData());
    } catch {
      // Ignore storage persistence failures
    }
  }
}
