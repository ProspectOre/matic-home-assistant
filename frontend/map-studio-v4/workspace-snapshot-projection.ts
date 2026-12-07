import { entryManagedLock, entryCoherenceIdentity, type MapEntry } from "./backend-contracts";
import type { HassProjection } from "./contracts";
import type { WorkspaceStore } from "./state";
import { liveMapFailed } from "./home-map-status";
import type { ResourceStamp } from "./contracts";
import type { WorkspaceInvalidation, WorkspaceTransport } from "./workspace-transport";

export interface WorkspaceFence {
  readonly entryId: string;
  readonly epoch: string;
  readonly sequence: number;
  readonly coherenceGeneration: number;
  readonly revisions: Readonly<Record<string, number>>;
}

interface InvalidationCallbacks {
  readonly refreshSpatialBoundary: (entryId: string, invalidated?: readonly string[]) => void | Promise<void>;
  readonly loadResources: (
    entry: MapEntry,
    stamp: ResourceStamp,
    resources: ReadonlySet<string>,
    refreshCatalogProjection?: boolean,
  ) => void;
  readonly sceneRevision: (entryId: string, revision: number) => void;
}

export type ApplyCatalogProjection = (
  store: WorkspaceStore,
  projectedEntry: MapEntry,
  spatialRecoveryBlocks: (entry: MapEntry) => boolean,
  projection: () => HassProjection | null,
  syncWorkspace: (projection: HassProjection) => void,
) => boolean;

/** Apply a verified snapshot's catalog row without replacing its admitted scene revision. */
export const applyCatalogProjection: ApplyCatalogProjection = (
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

/** Admit a revision fence and fan out only the resources that changed. */
export function acceptWorkspaceInvalidation(
  invalidation: WorkspaceInvalidation,
  entryId: string,
  transport: WorkspaceTransport,
  fence: WorkspaceFence | null,
  setFence: (fence: WorkspaceFence) => void,
  currentTransport: () => WorkspaceTransport | null,
  store: WorkspaceStore,
  coherence: { current: () => ResourceStamp | null },
  callbacks: InvalidationCallbacks,
  catalogProjectionFresh = false,
): void {
  if (!fence || fence.entryId !== entryId || currentTransport() !== transport
    || invalidation.epoch !== fence.epoch || invalidation.sequence <= fence.sequence) return;
  const generationChanged = invalidation.coherence_generation !== fence.coherenceGeneration;
  const revisionNames = new Set([...Object.keys(fence.revisions), ...Object.keys(invalidation.revisions)]);
  const revisionsRegressed = [...revisionNames].some((resource) =>
    (invalidation.revisions[resource] ?? -1) < (fence.revisions[resource] ?? -1));
  if (invalidation.coherence_generation < fence.coherenceGeneration
    || (!generationChanged && revisionsRegressed)) {
    transport.requestResync("restart");
    return;
  }
  const resources = new Set(invalidation.resources);
  const changed = [...resources].some((resource) =>
    (invalidation.revisions[resource] ?? -1) > (fence.revisions[resource] ?? -1));
  const nextFence = { ...fence, sequence: invalidation.sequence,
    coherenceGeneration: invalidation.coherence_generation, revisions: invalidation.revisions };
  setFence(nextFence);
  if (!changed && !generationChanged) return;
  if (generationChanged) {
    callbacks.refreshSpatialBoundary(entryId, invalidation.resources);
    return;
  }
  const sceneRevision = invalidation.revisions.scene;
  if (resources.delete("scene") && sceneRevision !== undefined) {
    callbacks.sceneRevision(entryId, sceneRevision);
  }
  const entry = store.value.resources.entry;
  const stamp = coherence.current();
  if (!entry || entry.entryId !== entryId || !stamp) return;
  if (resources.size) callbacks.loadResources(entry, stamp, resources, !catalogProjectionFresh);
}
