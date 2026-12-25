import { admittedManualRoomPreview, manualRoomPreviewKey } from "./manual-preview-key";
// Loaded when a room or area clean needs a preview.
import { notice, type HassProjection, type WorkspaceState, type WorkspaceNotice } from "./contracts";
import { entryFloorKey, entryMissionKey, type ManualRoomSequencePreview, type PlanRoom } from "./backend-contracts";
import type { MaticBackend } from "./backend";
import { canCleanFloor, canStartMotion, type WorkspaceStore } from "./state";
import { isAbort, problemCode, resource } from "./resource-state";
import type { ResourceRequests } from "./resource-requests";

export interface RoomPreviewHelpers {
  readonly notice: typeof import("./contracts").notice;
  readonly entryFloorKey: typeof import("./backend-contracts").entryFloorKey;
  readonly entryMissionKey: typeof import("./backend-contracts").entryMissionKey;
  readonly admittedManualRoomPreview: typeof import("./manual-preview-key").admittedManualRoomPreview;
  readonly manualRoomPreviewKey: typeof import("./manual-preview-key").manualRoomPreviewKey;
  readonly canStartMotion: typeof import("./state").canStartMotion;
  readonly canCleanFloor: typeof import("./state").canCleanFloor;
  readonly resource: typeof import("./resource-state").resource;
  readonly isAbort: typeof import("./resource-state").isAbort;
  readonly problemCode: typeof import("./resource-state").problemCode;
}

const previewHelpers: RoomPreviewHelpers = {
  notice, entryFloorKey, entryMissionKey, admittedManualRoomPreview, manualRoomPreviewKey,
  canStartMotion, canCleanFloor, resource, isAbort, problemCode,
};

interface RoomPreviewCallbacks {
  readonly projection: () => HassProjection | null;
  readonly disposed: () => boolean;
  readonly dispatchMotion: (domain: string, service: string, data: Readonly<Record<string, unknown>>) => Promise<void | boolean>;
}



interface ManualPreviewCapture {
  readonly key: string;
  readonly generation: number;
  readonly retryRevision: number;
  readonly floorKey: string;
  readonly missionKey: string;
  readonly entryId: string;
  readonly entityId: string;
  readonly rooms: readonly { readonly room: string; readonly cleaning_mode: PlanRoom["cleaningMode"]; readonly coverage_setting: PlanRoom["coverageSetting"]; readonly smart_stop: boolean; readonly smart_stop_threshold: number }[];
  readonly overrideRoomSchedule: boolean;
}

const manualPreviewValue = (preview: ManualRoomSequencePreview): string => JSON.stringify({
  ...preview,
  previewToken: undefined,
});

/** Owns room-preview requests and the preflight that admits a room command. */
export class RoomPreviewController {
  readonly #store: WorkspaceStore;
  readonly #backend: Pick<MaticBackend, "plans" | "previewRoomSequence" | "reviewTransientArea">;
  readonly #requests: ResourceRequests;
  readonly #callbacks: RoomPreviewCallbacks;
  readonly #helpers: RoomPreviewHelpers;
  readonly #notices: Readonly<Record<"roomPreviewBlocked" | "roomPreviewChanged" | "roomPreviewFailed" | "cleanEverythingBlocked" | "cleanFloorBlocked" | "allRoomsLimited", WorkspaceNotice>>;
  #manualPreviewRequestIdentity = "";
  #pendingClean: AbortController | null = null;
  #areaReviewLease: { controller: AbortController; current: () => boolean } | null = null;
  #observedWorkflow: WorkspaceState["workflow"] | null = null;
  #workflowRevision = 0;

  constructor(store: WorkspaceStore, backend: Pick<MaticBackend, "plans" | "previewRoomSequence" | "reviewTransientArea">, requests: ResourceRequests, callbacks: RoomPreviewCallbacks, helpers = previewHelpers) {
    this.#store = store;
    this.#backend = backend;
    this.#requests = requests;
    this.#callbacks = callbacks;
    this.#helpers = helpers;
    const { notice } = helpers;
    this.#notices = {
      roomPreviewBlocked: notice("warning", "v4_notice_room_preview_blocked", "A room can't use these settings, so check the note above the rooms."),
      roomPreviewChanged: notice("info", "v4_notice_room_preview_changed", "The room settings changed, so check them and start again."),
      roomPreviewFailed: notice("warning", "v4_notice_room_preview_failed", "Home Assistant couldn't check the room settings, so try starting again."),
      cleanEverythingBlocked: notice("warning", "v4_notice_clean_everything_blocked", "A room can't be cleaned right now, so open Choose rooms to see why."),
      cleanFloorBlocked: notice("warning", "v4_notice_clean_floor_blocked", "A room can't be cleaned right now. When the map is back, open Choose rooms to see why."),
      allRoomsLimited: notice("info", "v4_plan_all_limited", "Daily limit reached · Resets at midnight"),
    };
  }

  #manualPreviewCapture(state: WorkspaceState): ManualPreviewCapture | null {
    const key = this.#helpers.manualRoomPreviewKey(state);
    const entry = state.resources.entry;
    const entityId = this.#callbacks.projection()?.vacuumEntityId;
    if (!key || !entry || !entityId || !state.selection.entryId || state.workflow !== "rooms"
      || state.dataMode !== "live" || state.floor.readOnly || state.coherence !== "current"
      || !state.host.connected || !state.host.administrator || !state.host.robotConnected
      || state.command !== "idle" || state.resources.plans.status !== "ready") return null;
    const rooms = state.selection.roomIds.map((roomId) => {
      const settings = state.selection.roomSettings.find((room) => room.roomId === roomId);
      return settings ? {
        room: roomId,
        cleaning_mode: settings.cleaningMode,
        coverage_setting: settings.coverageSetting,
        smart_stop: settings.smartStop === true,
        smart_stop_threshold: settings.smartStopThreshold ?? 50,
      } : null;
    });
    if (rooms.some((room) => room === null)) return null;
    return {
      key,
      generation: state.generation,
      retryRevision: state.manualRoomPreviewRetry,
      floorKey: this.#helpers.entryFloorKey(entry),
      missionKey: this.#helpers.entryMissionKey(entry),
      entryId: state.selection.entryId,
      entityId,
      rooms: rooms as ManualPreviewCapture["rooms"],
      overrideRoomSchedule: !state.selection.useRoomSchedule,
    };
  }

  #manualPreviewIdentity(capture: ManualPreviewCapture): string {
    return JSON.stringify([capture.key, capture.generation, capture.retryRevision, capture.floorKey, capture.missionKey, capture.entryId, capture.entityId]);
  }

  #manualPreviewCaptureCurrent(capture: ManualPreviewCapture, workflowRevision: number): boolean {
    const current = this.#manualPreviewCapture(this.#store.value);
    return !this.#callbacks.disposed() && this.#workflowRevision === workflowRevision && current !== null
      && this.#manualPreviewIdentity(current) === this.#manualPreviewIdentity(capture);
  }

  reconcile(): void {
    if (this.#callbacks.disposed()) return;
    const state = this.#store.value;
    if (state.workflow !== this.#observedWorkflow) {
      this.#observedWorkflow = state.workflow;
      this.#workflowRevision += 1;
    }
    // The store listener fires in the constructor, before sync supplies the
    // owning HA projection. Preserve seeded gallery state until that boundary.
    if (!this.#callbacks.projection()) return;
    const areaReviewLease = this.#areaReviewLease;
    if (areaReviewLease && !areaReviewLease.current()) {
      this.#requests.cancel("area-review");
      if (this.#areaReviewLease === areaReviewLease) this.#areaReviewLease = null;
    }
    const capture = this.#manualPreviewCapture(state);
    if (!capture) {
      this.#requests.cancel("room-preview");
      this.#manualPreviewRequestIdentity = "";
      if (state.manualRoomPreview.status !== "idle" || state.manualRoomPreview.value !== null) {
        this.#store.dispatch({ type: "result", manualRoomPreview: this.#helpers.resource("idle", null) });
      }
      return;
    }
    const identity = this.#manualPreviewIdentity(capture);
    const admitted = this.#helpers.admittedManualRoomPreview(state);
    if (admitted && admitted.key === capture.key && admitted.generation === capture.generation
      && admitted.floorKey === capture.floorKey && admitted.missionKey === capture.missionKey
      && admitted.preview.entryId === capture.entryId) {
      this.#manualPreviewRequestIdentity = identity;
      return;
    }
    if (this.#manualPreviewRequestIdentity === identity) return;
    this.#requests.current("room-preview")?.abort();
    this.#manualPreviewRequestIdentity = identity;
    const controller = this.#requests.begin("room-preview");
    this.#store.dispatch({ type: "result", manualRoomPreview: this.#helpers.resource("loading", null) });
    void this.#loadManualRoomPreview(capture, controller, this.#workflowRevision);
  }

  async #loadManualRoomPreview(capture: ManualPreviewCapture, controller: AbortController, workflowRevision: number): Promise<ManualRoomSequencePreview | null> {
    try {
      const preview = await this.#backend.previewRoomSequence(
        capture.entityId,
        capture.rooms,
        capture.overrideRoomSchedule,
        controller.signal,
      );
      if (!this.#manualPreviewCaptureCurrent(capture, workflowRevision) || controller.signal.aborted
        || preview.entryId !== capture.entryId) return null;
      this.#store.dispatch({ type: "result", manualRoomPreview: this.#helpers.resource("ready", {
        key: capture.key,
        generation: capture.generation,
        floorKey: capture.floorKey,
        missionKey: capture.missionKey,
        preview,
      }) });
      return preview;
    } catch (error) {
      if (this.#helpers.isAbort(error) || controller.signal.aborted || !this.#manualPreviewCaptureCurrent(capture, workflowRevision)) return null;
      this.#store.dispatch({ type: "result", manualRoomPreview: this.#helpers.resource("error", null, this.#helpers.problemCode(error, "preview-unavailable")) });
      return null;
    } finally {
      this.#requests.release("room-preview", controller);
    }
  }

  /**
   * Starts the admitted selection, or with `rooms` those room ids (Clean
   * everything on Home). Each room takes the whole-clean setting, as a room
   * added in Rooms does, and its room schedule adjusts it when due.
   */
  async clean(rooms?: readonly string[]): Promise<void> {
    if (this.#pendingClean && !this.#pendingClean.signal.aborted) return;
    if (rooms) return this.#cleanRooms(rooms);
    const initial = this.#store.value;
    const capture = this.#manualPreviewCapture(initial);
    const workflowRevision = this.#workflowRevision;
    const admitted = this.#helpers.admittedManualRoomPreview(initial);
    if (!capture || !admitted
      || admitted.key !== capture.key || admitted.generation !== capture.generation
      || admitted.floorKey !== capture.floorKey || admitted.missionKey !== capture.missionKey
      || admitted.preview.entryId !== capture.entryId || admitted.preview.blocker
      || admitted.preview.rooms.length === 0) return;

    const controller = this.#requests.begin("room-preview");
    this.#pendingClean = controller;
    this.#manualPreviewRequestIdentity = this.#manualPreviewIdentity(capture);
    this.#store.dispatch({ type: "result", manualRoomPreview: this.#helpers.resource("loading", null), notice: null });
    try {
      const latestPreview = await this.#backend.previewRoomSequence(
        capture.entityId,
        capture.rooms,
        capture.overrideRoomSchedule,
        controller.signal,
      );
      if (controller.signal.aborted || !this.#manualPreviewCaptureCurrent(capture, workflowRevision)
        || latestPreview.entryId !== capture.entryId) return;
      const latestAdmission = {
        key: capture.key,
        generation: capture.generation,
        floorKey: capture.floorKey,
        missionKey: capture.missionKey,
        preview: latestPreview,
      } as const;
      if (latestPreview.blocker || latestPreview.rooms.length === 0) {
        this.#store.dispatch({
          type: "result",
          manualRoomPreview: this.#helpers.resource("ready", latestAdmission),
          notice: this.#notices.roomPreviewBlocked,
        });
        return;
      }
      if (manualPreviewValue(admitted.preview) !== manualPreviewValue(latestPreview)) {
        this.#store.dispatch({
          type: "result",
          manualRoomPreview: this.#helpers.resource("ready", latestAdmission),
          notice: this.#notices.roomPreviewChanged,
        });
        return;
      }
      this.#store.dispatch({ type: "result", manualRoomPreview: this.#helpers.resource("ready", latestAdmission), notice: null });
      if (!this.#manualPreviewCaptureCurrent(capture, workflowRevision) || !this.#helpers.canStartMotion(this.#store.value)) return;
      await this.#callbacks.dispatchMotion("matic_robot", "clean_room_sequence", {
        entries: capture.rooms,
        use_room_schedule: true,
        override_room_schedule: capture.overrideRoomSchedule,
        return_to_base: true,
        preview_token: latestPreview.previewToken,
      });
    } catch (error) {
      if (!this.#helpers.isAbort(error) && !controller.signal.aborted && this.#manualPreviewCaptureCurrent(capture, workflowRevision)) {
        this.#store.dispatch({
          type: "result",
          manualRoomPreview: this.#helpers.resource("error", null, this.#helpers.problemCode(error, "preview-unavailable")),
          notice: this.#notices.roomPreviewFailed,
        });
      }
    } finally {
      this.#requests.release("room-preview", controller);
      if (this.#pendingClean === controller) this.#pendingClean = null;
      this.reconcile();
    }
  }

  async cleanAreaOnce(actionCurrent: () => boolean = () => true): Promise<void> {
    const initial = this.#store.value;
    const entry = initial.resources.entry;
    const entityId = this.#callbacks.projection()?.vacuumEntityId;
    const draft = initial.areaDraft;
    const draw = initial.draw;
    const floorToken = initial.areaDraftFloorToken;
    const currentFloorToken = initial.resources.areas.value?.floorToken;
    if (!entry || !entityId || initial.workflow !== "areaReview" || draft.id !== null
      || !draw.circles.length || initial.dataMode !== "live"
      || initial.coherence !== "current" || !initial.host.connected
      || !initial.host.administrator || !initial.host.robotConnected
      || !floorToken || floorToken !== currentFloorToken
      || !this.#helpers.canStartMotion(initial) || !actionCurrent()) return;
    const existingLease = this.#areaReviewLease;
    if (existingLease?.current()) return;
    if (existingLease) {
      this.#requests.cancel("area-review");
      if (this.#areaReviewLease === existingLease) this.#areaReviewLease = null;
    }
    const generation = initial.generation;
    const workflowRevision = this.#workflowRevision;
    const floorKey = this.#helpers.entryFloorKey(entry);
    const missionKey = this.#helpers.entryMissionKey(entry);
    const current = (): boolean => {
      const state = this.#store.value;
      const activeEntry = state.resources.entry;
      return !this.#callbacks.disposed() && actionCurrent() && state.workflow === "areaReview"
        && this.#workflowRevision === workflowRevision
        && state.generation === generation
        && state.areaDraft === draft && state.draw === draw
        && state.selection.entryId === entry.entryId
        && activeEntry?.entryId === entry.entryId
        && state.areaDraftFloorToken === floorToken
        && state.resources.areas.value?.floorToken === floorToken
        && this.#helpers.entryFloorKey(activeEntry) === floorKey
        && this.#helpers.entryMissionKey(activeEntry) === missionKey
        && state.dataMode === "live" && state.coherence === "current"
        && state.command === "idle" && this.#helpers.canStartMotion(state)
        && this.#callbacks.projection()?.vacuumEntityId === entityId;
    };
    // The Rooms reconciler owns `room-preview` and cancels it on every Home
    // state update. Transient area reviews need their own request lease.
    const controller = this.#requests.begin("area-review");
    const lease = { controller, current };
    this.#areaReviewLease = lease;
    this.#store.dispatch({ type: "result", notice: null });
    try {
      const reviewed = await this.#backend.reviewTransientArea(entry.areasUrl, {
        floorToken,
        name: draft.name.trim() || "One-time area",
        circles: draw.circles,
        ...(draw.outline === undefined ? {} : { outline: draw.outline }),
        cleaningMode: draft.cleaningMode,
        coverageSetting: draft.coverageSetting,
      }, controller.signal);
      if (controller.signal.aborted || !current()) return;
      const entries = [{
        area_ref: reviewed.areaRef,
        name: reviewed.name,
        cleaning_mode: draft.cleaningMode,
        coverage_setting: draft.coverageSetting,
        smart_stop: draft.smartStop,
      }] as const;
      const useRoomSchedule = false;
      const preview = await this.#backend.previewRoomSequence(
        entityId,
        entries,
        false,
        controller.signal,
        { useRoomSchedule },
      );
      if (controller.signal.aborted || !current()) return;
      if (preview.blocker || preview.entries.length !== 1) {
        this.#store.dispatch({ type: "result", notice: this.#notices.roomPreviewBlocked });
        return;
      }
      // The request lease protects review and preflight. Once the command is
      // submitted, its own state transition makes the preflight no longer
      // current; retire the lease so that transition cannot cancel cleanup.
      this.#requests.release("area-review", controller);
      if (this.#areaReviewLease === lease) this.#areaReviewLease = null;
      const accepted = await this.#callbacks.dispatchMotion("matic_robot", "clean_room_sequence", {
        entries,
        use_room_schedule: useRoomSchedule,
        override_room_schedule: false,
        return_to_base: true,
        preview_token: preview.previewToken,
      });
      if (accepted !== true) return;
      const completed = this.#store.value;
      if (completed.workflow === "areaReview"
        && completed.areaOrigin === "home" && completed.areaDraft === draft && completed.draw === draw
        && completed.generation === generation) {
        this.#store.dispatch({ type: "discard-draft" });
        this.#store.dispatch({ type: "open-workflow", workflow: "none" });
      }
    } catch (error) {
      if (!this.#helpers.isAbort(error) && !controller.signal.aborted && current()) {
        this.#store.dispatch({ type: "result", notice: this.#notices.roomPreviewFailed });
      }
    } finally {
      this.#requests.release("area-review", controller);
      if (this.#areaReviewLease === lease) this.#areaReviewLease = null;
    }
  }

  async cleanInspectedRoom(roomId: string): Promise<void> {
    const state = this.#store.value;
    if (state.workflow !== "none" || !this.#helpers.canStartMotion(state) || state.dataMode !== "live" || state.floor.readOnly
      || !state.map.available || state.coherence !== "current" || !state.host.robotConnected
      || !state.resources.plans.value?.rooms.some((room) => room.roomId === roomId)) return;
    await this.#cleanRooms([roomId]);
  }

  /**
   * Clean everything while this page has no current map: Home Assistant names
   * the rooms on the floor it confirmed, and routines and daily limits apply.
   */
  async cleanFloor(): Promise<void> {
    if (this.#pendingClean && !this.#pendingClean.signal.aborted) return;
    await this.#cleanRooms(null);
  }

  // The given rooms are previewed fresh and started only when the preview
  // admits them and nothing the capture names has changed. It never touches
  // the selection's preview, which belongs to Rooms.
  async #cleanRooms(roomIds: readonly string[] | null): Promise<void> {
    const helpers = this.#helpers;
    const admitted = roomIds ? helpers.canStartMotion : helpers.canCleanFloor;
    const capture = (state: WorkspaceState): string | null => {
      const entry = state.resources.entry;
      const entityId = this.#callbacks.projection()?.vacuumEntityId;
      return entry && entityId && state.workflow === "none" && state.selection.entryId && admitted(state)
        ? JSON.stringify([state.generation, state.selection.entryId, entityId, helpers.entryFloorKey(entry), helpers.entryMissionKey(entry)])
        : null;
    };
    const identity = capture(this.#store.value);
    const entityId = this.#callbacks.projection()?.vacuumEntityId;
    const { entry, plans } = this.#store.value.resources;
    if (!identity || !entityId || !entry || (roomIds && (!plans.value || roomIds.length === 0))) return;
    const current = (state: WorkspaceState): boolean => !this.#callbacks.disposed() && capture(state) === identity;
    const controller = this.#requests.begin("clean-everything");
    this.#pendingClean = controller;
    const unsubscribe = this.#store.subscribe((state) => {
      if (!controller.signal.aborted && !current(state)) controller.abort();
    });
    try {
      // The held catalog belongs to a current map, so without one it is read again and not kept.
      const catalog = roomIds ? plans.value : await this.#backend.plans(entry.plansUrl, controller.signal);
      if (!catalog || controller.signal.aborted) return;
      // Home starts a fresh clean with this robot's defaults. The composer
      // owns its own overrides, which can be retained while it is closed.
      const { cleaningMode, coverageSetting } = catalog.cleaningDefaults;
      const rooms = (roomIds ?? catalog.rooms.map(({ roomId }) => roomId))
        .map((room) => ({ room, cleaning_mode: cleaningMode, coverage_setting: coverageSetting }));
      const preview = await this.#backend.previewRoomSequence(entityId, rooms, false, controller.signal);
      if (controller.signal.aborted || !current(this.#store.value)
        || preview.entryId !== this.#store.value.selection.entryId) return;
      if (preview.blocker || preview.rooms.length === 0) {
        this.#store.dispatch({ type: "result", notice: preview.blocker === "daily_limit_reached" ? this.#notices.allRoomsLimited
          : roomIds ? this.#notices.cleanEverythingBlocked : this.#notices.cleanFloorBlocked });
        return;
      }
      await this.#callbacks.dispatchMotion("matic_robot", "clean_room_sequence", {
        rooms,
        use_room_schedule: true,
        override_room_schedule: false,
        return_to_base: true,
        preview_token: preview.previewToken,
      });
    } catch (error) {
      if (!helpers.isAbort(error) && !controller.signal.aborted && current(this.#store.value)) {
        this.#store.dispatch({ type: "result", notice: this.#notices.roomPreviewFailed });
      }
    } finally {
      unsubscribe();
      this.#requests.release("clean-everything", controller);
      if (this.#pendingClean === controller) this.#pendingClean = null;
    }
  }
}
