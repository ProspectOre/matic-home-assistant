// Loaded only when Rooms needs a preview. Runtime helpers keep shared startup
// modules in their existing chunks instead of creating another import graph.
import type { HassProjection, WorkspaceState, WorkspaceNotice } from "./contracts";
import type { ManualRoomSequencePreview, PlanRoom } from "./backend-contracts";
import type { MaticBackend } from "./backend";
import type { WorkspaceStore } from "./state";
import type { ResourceRequests } from "./resource-requests";

export interface RoomPreviewHelpers {
  readonly notice: typeof import("./contracts").notice;
  readonly entryFloorKey: typeof import("./backend-contracts").entryFloorKey;
  readonly entryMissionKey: typeof import("./backend-contracts").entryMissionKey;
  readonly admittedManualRoomPreview: typeof import("./state").admittedManualRoomPreview;
  readonly manualRoomPreviewKey: typeof import("./state").manualRoomPreviewKey;
  readonly canStartMotion: typeof import("./state").canStartMotion;
  readonly resource: typeof import("./resource-state").resource;
  readonly isAbort: typeof import("./resource-state").isAbort;
  readonly problemCode: typeof import("./resource-state").problemCode;
}

export interface RoomPreviewCallbacks {
  readonly projection: () => HassProjection | null;
  readonly disposed: () => boolean;
  readonly dispatchMotion: (domain: string, service: string, data: Readonly<Record<string, unknown>>) => Promise<void>;
}



interface ManualPreviewCapture {
  readonly key: string;
  readonly generation: number;
  readonly retryRevision: number;
  readonly floorKey: string;
  readonly missionKey: string;
  readonly entryId: string;
  readonly entityId: string;
  readonly entries: readonly { readonly room: string; readonly cleaning_mode: PlanRoom["cleaningMode"]; readonly coverage_setting: PlanRoom["coverageSetting"]; readonly smart_stop: boolean; readonly smart_stop_threshold: number }[];
  readonly overrideRoomSchedule: boolean;
}

const manualPreviewValue = (preview: ManualRoomSequencePreview): string => JSON.stringify({
  ...preview,
  previewToken: undefined,
});

/** Owns room-preview requests and the preflight that admits a room command. */
export class RoomPreviewController {
  readonly #store: WorkspaceStore;
  readonly #backend: Pick<MaticBackend, "previewRoomSequence" | "reviewTransientArea">;
  readonly #requests: ResourceRequests;
  readonly #callbacks: RoomPreviewCallbacks;
  readonly #helpers: RoomPreviewHelpers;
  readonly #notices: Readonly<Record<"roomPreviewBlocked" | "roomPreviewChanged" | "roomPreviewFailed" | "cleanEverythingBlocked", WorkspaceNotice>>;
  #manualPreviewRequestIdentity = "";
  #manualPreviewPreflight = false;
  #areaReviewLease: { controller: AbortController; current: () => boolean } | null = null;
  #observedWorkflow: WorkspaceState["workflow"] | null = null;
  #workflowRevision = 0;

  constructor(store: WorkspaceStore, backend: Pick<MaticBackend, "previewRoomSequence" | "reviewTransientArea">, requests: ResourceRequests, callbacks: RoomPreviewCallbacks, helpers: RoomPreviewHelpers) {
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
    const entries = state.selection.roomIds.map((roomId) => {
      const settings = state.selection.roomSettings.find((room) => room.roomId === roomId);
      return settings ? {
        room: roomId,
        cleaning_mode: settings.cleaningMode,
        coverage_setting: settings.coverageSetting,
        smart_stop: settings.smartStop === true,
        smart_stop_threshold: settings.smartStopThreshold ?? 50,
      } : null;
    });
    if (entries.some((room) => room === null)) return null;
    return {
      key,
      generation: state.generation,
      retryRevision: state.manualRoomPreviewRetry,
      floorKey: this.#helpers.entryFloorKey(entry),
      missionKey: this.#helpers.entryMissionKey(entry),
      entryId: state.selection.entryId,
      entityId,
      entries: entries as ManualPreviewCapture["entries"],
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
        capture.entries,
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
    if (this.#manualPreviewPreflight) return;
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

    this.#manualPreviewPreflight = true;
    const controller = this.#requests.begin("room-preview");
    this.#manualPreviewRequestIdentity = this.#manualPreviewIdentity(capture);
    this.#store.dispatch({ type: "result", manualRoomPreview: this.#helpers.resource("loading", null), notice: null });
    try {
      const latestPreview = await this.#backend.previewRoomSequence(
        capture.entityId,
        capture.entries,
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
        entries: capture.entries,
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
      this.#manualPreviewPreflight = false;
      this.reconcile();
    }
  }

  async cleanAreaOnce(actionCurrent: () => boolean = () => true): Promise<void> {
    const initial = this.#store.value;
    const entry = initial.resources.entry;
    const entityId = this.#callbacks.projection()?.vacuumEntityId;
    const draft = initial.areaDraft;
    const draw = initial.draw;
    if (!entry || !entityId || initial.workflow !== "areaReview" || draft.id !== null
      || !draw.circles.length || initial.dataMode !== "live"
      || initial.coherence !== "current" || !initial.host.connected
      || !initial.host.administrator || !initial.host.robotConnected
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
      const preview = await this.#backend.previewRoomSequence(
        entityId,
        entries,
        false,
        controller.signal,
      );
      if (controller.signal.aborted || !current()) return;
      if (preview.blocker || preview.entries.length !== 1) {
        this.#store.dispatch({ type: "result", notice: this.#notices.roomPreviewBlocked });
        return;
      }
      await this.#callbacks.dispatchMotion("matic_robot", "clean_room_sequence", {
        entries,
        use_room_schedule: false,
        override_room_schedule: false,
        return_to_base: true,
        preview_token: preview.previewToken,
      });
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

  // The given rooms are previewed fresh and started only when the preview
  // admits them and nothing the capture names has changed. It never touches
  // the selection's preview, which belongs to Rooms.
  async #cleanRooms(roomIds: readonly string[]): Promise<void> {
    const helpers = this.#helpers;
    const capture = (state: WorkspaceState): string | null => {
      const entry = state.resources.entry;
      const entityId = this.#callbacks.projection()?.vacuumEntityId;
      return entry && entityId && state.workflow === "none" && state.selection.entryId && helpers.canStartMotion(state)
        ? JSON.stringify([state.generation, state.selection.entryId, entityId, helpers.entryFloorKey(entry), helpers.entryMissionKey(entry)])
        : null;
    };
    const identity = capture(this.#store.value);
    const entityId = this.#callbacks.projection()?.vacuumEntityId;
    const catalog = this.#store.value.resources.plans.value;
    if (!identity || !entityId || !catalog || roomIds.length === 0) return;
    const current = (state: WorkspaceState): boolean => !this.#callbacks.disposed() && capture(state) === identity;
    let active = true;
    let unsubscribe = (): void => {};
    unsubscribe = this.#store.subscribe((state) => {
      if (!current(state)) {
        active = false;
        this.#requests.cancel("clean-everything");
        this.#manualPreviewPreflight = false;
        unsubscribe();
      }
    });
    // Home starts a fresh clean with this robot's defaults. The composer
    // owns its own overrides, which can be retained while it is closed.
    const { cleaningMode, coverageSetting } = catalog.cleaningDefaults;
    const rooms = roomIds.map((room) => ({ room, cleaning_mode: cleaningMode, coverage_setting: coverageSetting }));
    this.#manualPreviewPreflight = true;
    const controller = this.#requests.begin("clean-everything");
    try {
      const preview = await this.#backend.previewRoomSequence(entityId, rooms, false, controller.signal);
      if (!active || controller.signal.aborted || !current(this.#store.value)
        || preview.entryId !== this.#store.value.selection.entryId) return;
      if (preview.blocker || preview.rooms.length === 0) {
        this.#store.dispatch({ type: "result", notice: this.#notices.cleanEverythingBlocked });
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
      if (active && !helpers.isAbort(error) && !controller.signal.aborted && current(this.#store.value)) {
        this.#store.dispatch({ type: "result", notice: this.#notices.roomPreviewFailed });
      }
    } finally {
      unsubscribe();
      this.#requests.release("clean-everything", controller);
      this.#manualPreviewPreflight = false;
    }
  }
}

/** Admits the room preview only after Rooms or a clean action needs it. */
export class RoomPreviewAdmission {
  readonly #store: WorkspaceStore;
  readonly #backend: MaticBackend;
  readonly #requests: ResourceRequests;
  readonly #callbacks: RoomPreviewCallbacks;
  readonly #helpers: RoomPreviewHelpers;
  #controller: RoomPreviewController | null = null;
  #loading: Promise<RoomPreviewController | null> | null = null;
  #failureRevision = -1;

  constructor(options: {
    readonly store: WorkspaceStore;
    readonly backend: MaticBackend;
    readonly requests: ResourceRequests;
    readonly callbacks: RoomPreviewCallbacks;
    readonly helpers: RoomPreviewHelpers;
  }) {
    this.#store = options.store;
    this.#backend = options.backend;
    this.#requests = options.requests;
    this.#callbacks = options.callbacks;
    this.#helpers = options.helpers;
  }

  load(): Promise<RoomPreviewController | null> | null {
    const retry = this.#store.value.manualRoomPreviewRetry;
    if (retry === this.#failureRevision) {
      this.#showFailure();
      return null;
    }
    return this.#loading ??= Promise.resolve().then(() => {
      if (this.#callbacks.disposed()) return null;
      this.#controller ??= new RoomPreviewController(this.#store, this.#backend, this.#requests,
        this.#callbacks, this.#helpers);
      this.#controller.reconcile();
      return this.#controller;
    }).catch(() => {
      this.#loading = null;
      this.#failureRevision = retry;
      this.#showFailure();
      return null;
    });
  }

  observe(state: WorkspaceState): void {
    if (this.#controller) this.#controller.reconcile();
    else if (this.#callbacks.projection() && state.workflow === "rooms") void this.load();
  }

  #showFailure(): void {
    const state = this.#store.value;
    if (!this.#callbacks.disposed() && state.workflow === "rooms" && state.manualRoomPreview.status !== "error") {
      this.#store.dispatch({ type: "result", manualRoomPreview: this.#helpers.resource("error", null, "preview-unavailable") });
    }
  }
}
