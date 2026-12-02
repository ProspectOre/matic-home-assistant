import { taskPresentation } from "./task-presentation";
import type { ResourceStamp, WorkspaceIntent, WorkspaceState } from "./contracts";
import { readWorkspaceNotice } from "./contracts";
import type { WorkspaceResult } from "./workspace-result";
import { clearManualRoomSelection, deleteSubject, initialWorkspaceState, sharedCadenceDeleteRequestIsCurrent } from "./workspace-values";
import { canFollowRobot, followWaitsForPose } from "./workspace-capabilities";
import { reduceWorkspace } from "./workspace-reducer";

export class WorkspaceStore {
  readonly #listeners = new Set<(state: WorkspaceState) => void>();
  #state: WorkspaceState;
  #navigationRevision = 0;

  constructor(initialState: WorkspaceState = initialWorkspaceState()) {
    this.#state = initialState;
  }

  get value(): WorkspaceState {
    return this.#state;
  }

  get navigationRevision(): number {
    return this.#navigationRevision;
  }

  dispatch(intent: WorkspaceIntent | WorkspaceResult): WorkspaceState {
    return this.replace(reduceWorkspace(this.#state, intent));
  }

  // The one place a notice is validated. Every notice committed in place of
  // another is its own frozen object, so a repeated notice toasts and
  // announces again; an invalid one is ignored and the
  // current notice stays. A delete dialog stands only while the catalog holds
  // the saved item it names. A reload, failed or
  // not, keeps the last catalog (effects.ts loadPlans, loadAreas), so only a
  // ready read without the item, or a reset that empties the catalog, closes
  // it; a dialog left with nothing to name would block the workspace unseen.
  // Every way out of the plan workflow, an effect's included, resets its view
  // to Run with no open row. A pending action names only a
  // pending command, so every way a command settles or is cancelled clears it.
  replace(next: WorkspaceState): WorkspaceState {
    if (next === this.#state) return next;
    if (this.#state.workflow === "rooms" && next.workflow === "none") next = clearManualRoomSelection(next);
    const settled = next.pendingAction && next.command !== "pending" ? { ...next, pendingAction: null } : next;
    const left = settled.workflow !== "plan"
      && (settled.planView !== "run" || settled.expandedRoom !== null || settled.planOrigin !== "plans")
      ? { ...settled, planView: "run" as const, planOrigin: "plans" as const, expandedRoom: null }
      : settled;
    const noticed = left.notice && left.notice !== this.#state.notice
      ? { ...left, notice: readWorkspaceNotice(left.notice) ?? this.#state.notice }
      : left;
    const missingSubject = noticed.dialog === "confirmDeleteSchedule"
      ? !noticed.scheduleDeleteRequest || !sharedCadenceDeleteRequestIsCurrent(noticed, noticed.scheduleDeleteRequest)
      : noticed.dialog?.startsWith("confirmDelete") && !deleteSubject(noticed);
    const presented = taskPresentation(this.#state, missingSubject ? { ...noticed, dialog: null, scheduleDeleteRequest: null } : noticed);
    const committed = presented.followMode !== "off" && !canFollowRobot(presented, presented.followMode)
      && !followWaitsForPose(this.#state, presented) ? { ...presented, followMode: "off" as const } : presented;
    const previous = this.#state;
    if (previous.workflow !== committed.workflow || previous.generation !== committed.generation
      || previous.selection.entryId !== committed.selection.entryId
      || previous.owner?.userKey !== committed.owner?.userKey || previous.owner?.entryKey !== committed.owner?.entryKey
      || (committed.workflow === "plan" && previous.selection.planId !== committed.selection.planId)
      || (committed.workflow === "areaReview" && previous.selection.areaId !== committed.selection.areaId)) {
      this.#navigationRevision++;
    }
    this.#state = committed;
    this.#publish();
    return committed;
  }

  #publish(): void {
    const state = this.#state;
    for (const listener of this.#listeners) {
      listener(state);
      // A listener may commit a new state reentrantly. Its nested publication
      // already reached every subscriber, so do not deliver this stale snapshot
      // to the remaining subscribers.
      if (state !== this.#state) return;
    }
  }

  subscribe(listener: (state: WorkspaceState) => void): () => void {
    this.#listeners.add(listener);
    listener(this.#state);
    return () => this.#listeners.delete(listener);
  }
}

export class CoherenceMachine {
  #stamp: ResourceStamp | null = null;
  #generation: number;

  constructor(initialGeneration = 0) {
    this.#generation = Number.isSafeInteger(initialGeneration) && initialGeneration >= 0 ? initialGeneration : 0;
  }

  get generation(): number {
    return this.#generation;
  }

  begin(entryKey: string, floorKey: string, missionKey: string, revision: number): ResourceStamp {
    this.#generation += 1;
    this.#stamp = { entryKey, generation: this.#generation, floorKey, missionKey, revision };
    return this.#stamp;
  }

  current(): ResourceStamp | null {
    return this.#stamp;
  }

  accepts(candidate: ResourceStamp): boolean {
    const current = this.#stamp;
    return Boolean(
      current
      && candidate.entryKey === current.entryKey
      && candidate.generation === current.generation
      && candidate.floorKey === current.floorKey
      && candidate.missionKey === current.missionKey
      && candidate.revision === current.revision,
    );
  }

  advance(candidate: ResourceStamp, revision: number): ResourceStamp | null {
    if (!this.accepts(candidate)
      || !Number.isSafeInteger(revision)
      || revision <= candidate.revision) return null;
    this.#stamp = { ...candidate, revision };
    return this.#stamp;
  }

  invalidate(): number {
    this.#generation += 1;
    this.#stamp = null;
    return this.#generation;
  }
}
