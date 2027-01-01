import { entryManagedLock, entryCoherenceIdentity, type MapEntry } from "./backend-contracts";
import type { HassProjection } from "./contracts";
import type { CoherenceMachine, WorkspaceStore } from "./state";
import { liveMapFailed } from "./home-map-status";
import type { WorkspaceConnection, WorkspaceInvalidation, WorkspaceTransport, WorkspaceSnapshot } from "./workspace-transport";
import type { WorkspaceSynchronizationCallbacks } from "./workspace-synchronizer";

type ApplyCatalogProjection = (
  store: WorkspaceStore,
  projectedEntry: MapEntry,
  spatialRecoveryBlocks: (entry: MapEntry) => boolean,
  projection: () => HassProjection | null,
  syncWorkspace: (projection: HassProjection) => void,
) => boolean;

/** Apply a verified snapshot's catalog row without replacing its admitted scene revision. */
const applyCatalogProjection: ApplyCatalogProjection = (
  store, projectedEntry, spatialRecoveryBlocks, getProjection, syncWorkspace,
): boolean => {
  const state = store.value;
  const currentEntry = state.resources.entry;
  if (!currentEntry
    || entryCoherenceIdentity(currentEntry) !== entryCoherenceIdentity(projectedEntry)) return false;
  const admittedEntry = projectedEntry.mapRevision === currentEntry.mapRevision
    ? projectedEntry
    : { ...projectedEntry, mapRevision: currentEntry.mapRevision };
  const catalog = state.resources.catalog;
  const rows = catalog.value?.map((entry) =>
    entry.entryId === admittedEntry.entryId ? admittedEntry : entry);
  const coherent = admittedEntry.mapFloorCoherent && admittedEntry.mapSessionVerified;
  const degraded = admittedEntry.health === "problem" || admittedEntry.health === "limited";
  const recoveryBlocked = spatialRecoveryBlocks(admittedEntry);
  store.dispatch({
    type: "result",
    managedLock: entryManagedLock(admittedEntry),
    coherence: recoveryBlocked
      ? "verifying"
      : coherent ? (degraded || liveMapFailed(state) ? "degraded" : "current") : "verifying",
    map: {
      available: state.resources.scene.value !== null,
      complete: admittedEntry.mapComplete && !admittedEntry.mapTruncated,
      floorCoherent: admittedEntry.mapFloorCoherent,
      sessionVerified: admittedEntry.mapSessionVerified,
      exactPose: coherent && !recoveryBlocked ? state.map.exactPose : false,
    },
    floor: {
      classifiedCount: Math.max(1, admittedEntry.historyFloorCount),
      ...(recoveryBlocked && state.resources.scene.value ? { readOnly: true } : {}),
    },
    resources: {
      entry: admittedEntry,
      ...(rows ? { catalog: { ...catalog, value: rows } } : {}),
    },
  });
  const nextProjection = getProjection();
  if (nextProjection) syncWorkspace(nextProjection);
  return true;
};

type Revision = Pick<WorkspaceInvalidation, "epoch" | "sequence" | "coherence_generation" | "revisions">;

export interface WorkspaceStream {
  readonly transport: WorkspaceTransport;
  readonly entryId: string;
  readonly userKey: string;
  readonly admitted: boolean;
}

interface StreamHost {
  readonly store: WorkspaceStore;
  readonly coherence: CoherenceMachine;
  readonly callbacks: WorkspaceSynchronizationCallbacks;
  readonly current: () => WorkspaceStream | null;
  readonly sync: (projection: HassProjection) => void;
  readonly removed: () => void;
}

const SPATIAL_RESOURCES = ["plans", "areas", "history"] as const;

/** Within a generation revisions can only advance. A missing revision is older than zero. */
function changesSince(previous: Revision, next: Revision): string[] | null {
  if (next.coherence_generation < previous.coherence_generation) return null;
  const changed: string[] = [];
  for (const key of new Set([...Object.keys(previous.revisions), ...Object.keys(next.revisions)])) {
    const before = previous.revisions[key] ?? -1;
    const after = next.revisions[key] ?? -1;
    if (after < before && next.coherence_generation === previous.coherence_generation) return null;
    if (after > before) changed.push(key);
  }
  return changed;
}

/**
 * The catalog row, scene revision and subordinate reads belong to one stream.
 * Its cursor never crosses a robot or user switch, even if a store listener
 * changes the selection while a snapshot is being applied.
 */
export function createStream(Transport: typeof WorkspaceTransport, connection: WorkspaceConnection,
  entryId: string, userKey: string, host: StreamHost): WorkspaceStream {
  const { callbacks, store, coherence } = host;
  let cursor: Revision | null = null;
  const active = () => {
    const projection = callbacks.projection();
    return host.current()?.transport === transport && store.value.pageActive
      && projection?.entryKey === entryId && projection.userKey === userKey
      && projection.host.connected && projection.host.administrator;
  };

  const publish = (update: Revision, names: readonly string[], snapshot: boolean, fresh = false) => {
    const resources = new Set(names);
    const scene = resources.delete("scene");
    if ((snapshot || scene) && update.revisions.scene !== undefined) callbacks.sceneRevision(entryId, update.revisions.scene);
    if (!resources.size || cursor !== update || !active()) return;
    const entry = store.value.resources.entry;
    const stamp = coherence.current();
    if (entry?.entryId === entryId && stamp) callbacks.loadResources(entry, stamp, resources, !fresh);
  };

  const invalidate = (update: WorkspaceInvalidation) => {
    if (!cursor || update.epoch !== cursor.epoch || update.sequence <= cursor.sequence) return;
    const changed = changesSince(cursor, update);
    if (!changed) return transport.requestResync("restart");
    const generationChanged = update.coherence_generation !== cursor.coherence_generation;
    cursor = update;
    if (generationChanged) {
      void callbacks.refreshSpatialBoundary(entryId, update.resources);
    } else if (update.resources.some((key) => changed.includes(key))) {
      publish(update, update.resources, false);
    }
  };

  const apply = (snapshot: WorkspaceSnapshot) => {
    const { identity, payload: { entry: projected } } = snapshot;
    if (snapshot.entry_id !== entryId || identity.entry_id !== entryId) return;
    if (projected && (projected.entryId !== entryId
      || identity.floor_verified !== (projected.mapFloorCoherent && projected.mapSessionVerified))) {
      return transport.requestResync("invalid_message");
    }
    if (snapshot.status.reason === "authorization") {
      cursor = null;
      void callbacks.refreshSpatialBoundary(entryId, SPATIAL_RESOURCES);
      return;
    }

    const previous = cursor;
    const epochChanged = previous !== null && previous.epoch !== snapshot.epoch;
    const changed = !previous ? [] : epochChanged ? SPATIAL_RESOURCES : changesSince(previous, snapshot);
    if (!changed) return transport.requestResync("restart");
    if (previous && !epochChanged) {
      if (snapshot.sequence < previous.sequence) return;
      if (changed.length && snapshot.sequence === previous.sequence) return transport.requestResync("invalid_message");
    }
    const entry = store.value.resources.entry;
    // Retain only version information. A full snapshot also holds the catalog row.
    const { epoch, sequence, coherence_generation, revisions } = snapshot;
    const next = { epoch, sequence, coherence_generation, revisions };
    cursor = next;
    // An empty snapshot can withdraw the floor proof of a retained REST map.
    if (!projected && entry?.entryId === entryId
      && identity.floor_verified !== (entry.mapFloorCoherent && entry.mapSessionVerified)) {
      void callbacks.refreshSpatialBoundary(entryId, SPATIAL_RESOURCES);
      return;
    }
    if (epochChanged || (previous && previous.coherence_generation !== coherence_generation)
      || (projected && entry?.entryId === entryId && entryCoherenceIdentity(entry) !== entryCoherenceIdentity(projected))) {
      void callbacks.refreshSpatialBoundary(entryId, changed);
      return;
    }
    const fresh = projected !== null && entry?.entryId === entryId
      && applyCatalogProjection(store, projected, callbacks.spatialRecoveryBlocks, callbacks.projection, host.sync);
    // A resubscribe can reveal a scene change missed while disconnected.
    if (active() && cursor === next) publish(next, changed, true, fresh);
  };

  const transport: WorkspaceTransport = new Transport(connection, {
    entryId,
    ...(callbacks.readPose ? { poseFallback: {
      read: callbacks.readPose, receive: callbacks.receivePose, store, projection: callbacks.projection,
      userKey, denied: callbacks.accessDenied,
    } } : {}),
    onEvent(event) {
      if (!active()) return;
      switch (event.type) {
        case "pose": return callbacks.receivePose(entryId, event.pose);
        case "snapshot": return apply(event.snapshot);
        case "invalidation": return invalidate(event.invalidation);
        case "resync":
          cursor = null;
          if (event.reason === "entry_removed") return host.removed();
          if (event.accessDenied) return callbacks.accessDenied();
          void callbacks.refreshSpatialBoundary(entryId, SPATIAL_RESOURCES);
      }
    },
  });
  return { transport, entryId, userKey, get admitted() { return cursor !== null; } };
}
