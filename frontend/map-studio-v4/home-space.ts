import { html, nothing } from "lit";
import { html as staticHtml, unsafeStatic } from "lit/static-html.js";
import type {
  AcknowledgeQueueUncertainAction,
  DateFormat,
  Localize,
  NoticePlaceholders,
  QueueChangeAction,
  WorkspaceState,
} from "./contracts";
import type { CleaningMode, CoverageSetting } from "./backend-contracts";
import { HOME_SPACE_TAG, ROOMS_VIEW_TAG } from "./element-tags";
import { canReadFloorResources } from "./state";
import { canChangeQueue } from "./queue-policy";
import { formatDateTime, translate } from "./localize";
import { roomKey } from "./shell-presentation";
import { SpaceView } from "./space-view";
import { icon, iconChevronRight } from "./icons";
// The Rooms view; Home's other pieces render in the shell.
import "./rooms-view";

// Home's chunk: Rooms, and the pieces of Home the shell renders, which load
// with a shortcut, a clean's queue or Rooms.
export * from "./space-shell";
export { roomTapAnnouncement, roomsSummary } from "./rooms-view";
export { HomeShortcutList } from "./home-shortcuts";

const activeAreaQueue = (heading: string, label: string) => html`<section class="queue" aria-labelledby="queue-heading">
  <h3 class="ms-section-heading" id="queue-heading">${heading}</h3>
  <p class="ms-meta" role="status">${label}</p>
</section>`;

interface QueueControlsOptions {
  state: WorkspaceState;
  roomId: string;
  localize?: Localize | undefined;
  dates?: DateFormat | undefined;
  setRoom: (roomId: string) => void;
  setQueueSettings: (roomId: string, mode: CleaningMode | null, setting: CoverageSetting | null) => void;
  queueMode: CleaningMode | null;
  queueSetting: CoverageSetting | null;
  currentState: () => WorkspaceState;
  dispatch: (action: QueueChangeAction | AcknowledgeQueueUncertainAction) => void;
  retry: (event: Event) => void;
}

export class LiveQueuePanel {
  #clean = "";
  #roomId = "";
  #mode: CleaningMode | null = null;
  #setting: CoverageSetting | null = null;

  constructor(private readonly update: () => void) {}

  render(options: Omit<QueueControlsOptions, "roomId" | "queueMode" | "queueSetting" | "setRoom" | "setQueueSettings">) {
    const { state } = options;
    const clean = JSON.stringify([state.owner, state.selection.entryId, state.selection.floorId,
      state.lastRun?.outcome === "running" ? state.lastRun.runId : null]);
    if (clean !== this.#clean) {
      this.#clean = clean;
      this.#roomId = "";
      this.#mode = null;
      this.#setting = null;
    }
    return queueControls({
      ...options,
      roomId: this.#roomId,
      queueMode: this.#mode,
      queueSetting: this.#setting,
      setRoom: (roomId) => {
        this.#roomId = roomId;
        this.#mode = null;
        this.#setting = null;
        this.update();
      },
      setQueueSettings: (roomId, mode, setting) => {
        this.#roomId = roomId;
        this.#mode = mode;
        this.#setting = setting;
        this.update();
      },
    });
  }
}

export const queueControls = ({
  state, roomId, queueMode, queueSetting, localize, dates, setRoom, setQueueSettings, currentState, dispatch, retry,
}: QueueControlsOptions) => {
  const catalog = state.resources.plans.status === "ready" ? state.resources.plans.value : null;
  const rooms = catalog?.rooms ?? [];
  if (state.activity !== "cleaning") return nothing;
  const t = (key: string, fallback: string, placeholders?: NoticePlaceholders): string =>
    translate(localize, key, fallback, placeholders, dates);
  const heading = t("v4_queue_heading", "Change this clean");
  const currentRun = state.lastRun?.outcome === "running" ? state.lastRun : null;
  const target = currentRun?.target;
  const currentArea = state.currentArea?.trim();
  const areaKey = roomKey(state.currentArea);
  const mappedRoom = areaKey && rooms.find(
    (room) => roomKey(room.name) === areaKey || roomKey(room.roomId) === areaKey,
  );
  if (target?.kind === "area" || (target?.kind !== "room" && currentArea && catalog && !mappedRoom)) {
    const area = target?.kind === "area"
      ? target.name?.trim() || currentArea
      : currentArea;
    return activeAreaQueue(heading, area
      ? t("v4_queue_active_area", "Cleaning custom area: {area}", { area })
      : t("v4_queue_active_area_unknown", "Cleaning a custom area"));
  }
  if (state.smartStop) return nothing;
  const modeLabel = (mode: NonNullable<typeof queue>['rooms'][number]['cleaningMode']): string =>
    mode === "vacuum" ? t("v4_mode_vacuum", "Vacuum")
      : mode === "mop" ? t("v4_mode_mop", "Mop")
        : t("v4_mode_vacuum_mop", "Vacuum and mop");
  const settingLabel = (setting: NonNullable<typeof queue>['rooms'][number]['coverageSetting']): string =>
    setting === "quick" ? t("v4_coverage_quick", "Quick")
      : setting === "standard" ? t("v4_coverage_standard", "Standard")
        : t("v4_coverage_heavy_duty", "Heavy Duty");
  const queue = state.host.administrator && state.host.connected
    && state.resources.queue.value?.entryId === state.selection.entryId
    ? state.resources.queue.value : null;
  if (!catalog) {
    const content = state.resources.plans.status === "error"
      ? html`<div class="problem" role="alert"><p>${t("v4_queue_catalog_failed", "The rooms for this clean couldn't be read. Check the map and reload to try again.")}</p><button class="ms-btn ms-btn--secondary" type="button" data-dialog-launcher="discardDraft" @click=${retry}>${t("v4_retry", "Try again")}</button></div>`
      : canReadFloorResources(state)
        ? html`<p class="loading" role="status">${t("v4_workflow_loading", "Loading…")}</p>`
        : html`<p class="loading" role="status">${t("v4_queue_catalog_held", "Queue changes are unavailable until the current map and room list are ready.")}</p>`;
    return html`<section class="queue" aria-labelledby="queue-heading"><h3 class="ms-section-heading" id="queue-heading">${heading}</h3>${content}</section>`;
  }
  if (rooms.length === 0) return nothing;
  const room = rooms.find((candidate) => candidate.roomId === roomId)
    ?? rooms.find((candidate) => candidate.roomId === target?.id)
    ?? rooms.find((candidate) => candidate.roomId === currentRun?.estimate?.roomId)
    ?? (mappedRoom || undefined)
    ?? rooms[0]!;
  const selectedQueued = queue?.rooms.find((queued) => queued.roomId === room.roomId);
  const addingRoom = queue?.source === "robot" && !selectedQueued;
  const cleaningMode = queueMode ?? selectedQueued?.cleaningMode ?? "";
  const coverageSetting = queueSetting ?? selectedQueued?.coverageSetting ?? "";
  const emptySetting = addingRoom
    ? t("v4_queue_choose_setting", "Choose a setting")
    : t("v4_queue_keep_setting", "Keep current setting");
  const held = !canChangeQueue(state);
  // Capture the scope at render time. A detached button can still receive a
  // click before Lit replaces it after an owner, floor, or catalog change.
  const scope = {
    ownerUserKey: state.owner?.userKey ?? null,
    ownerEntryKey: state.owner?.entryKey ?? null,
    entryId: state.selection.entryId,
    floorId: state.selection.floorId,
    generation: state.generation,
    catalog,
    revision: state.queueScopeRevision,
  };
  const selectedRoomId = room.roomId;
  const selectedRoomName = room.name;
  const button = (change: QueueChangeAction["change"], label: string) => {
    const cleanAgain = change === "clean_room_again";
    const needsSettings = cleanAgain && addingRoom && (!queueMode || !queueSetting);
    return html`<button class="ms-row" type="button" aria-disabled=${held || needsSettings ? "true" : nothing}
      @click=${() => {
        const current = currentState();
        const currentCatalog = current.resources.plans.status === "ready" ? current.resources.plans.value : null;
        const currentRoom = currentCatalog?.rooms.find((candidate) => candidate.roomId === selectedRoomId);
        if (needsSettings || !canChangeQueue(current) || current.generation !== scope.generation
          || (current.owner?.userKey ?? null) !== scope.ownerUserKey || (current.owner?.entryKey ?? null) !== scope.ownerEntryKey
          || current.selection.entryId !== scope.entryId || current.selection.floorId !== scope.floorId
          || currentCatalog !== catalog || !currentRoom || currentRoom.name !== selectedRoomName) return;
        dispatch({ id: "change-queue", change, roomId: currentRoom.roomId, room: currentRoom.name,
          ...(cleanAgain && queueMode ? { cleaningMode: queueMode } : {}),
          ...(cleanAgain && queueSetting ? { coverageSetting: queueSetting } : {}),
          scope });
      }}
    ><span class="ms-row__body">${label}</span></button>`;
  };
  return html`
    <section class="queue" aria-labelledby="queue-heading">
      <h3 class="ms-section-heading" id="queue-heading">${heading}</h3>
      ${queue && queue.rooms.length > 0 ? html`
        <p class="ms-meta">${queue.source === "robot"
          ? t("v4_queue_source_robot", "Robot queue")
          : queue.source === "executor"
            ? t("v4_queue_source_executor", "Plan's remaining rooms")
            : t("v4_queue_source_current", "Current room only")}${queue.observedAt === null
          ? ""
          : ` · ${t("v4_queue_updated", "Updated {time}", { time: formatDateTime(new Date(queue.observedAt * 1000).toISOString(), dates) })}`}</p>
        <ol class="ms-group ms-surface" role="list" aria-label=${t("v4_queue_list", "Current room queue")}>
          ${queue.rooms.map((queued, index) => html`<li class="ms-row" data-queue-source=${queue.source}>
            <span class="ms-row__lead ms-num" aria-hidden="true">${index + 1}</span>
            <span class="ms-row__body"><strong><bdi>${queued.name}</bdi></strong><small>${queued.position === "current"
              ? t("v4_queue_current", "Cleaning now")
              : t("v4_queue_waiting", "Waiting")}${queued.cleaningMode
              ? ` · ${modeLabel(queued.cleaningMode)}` : ""}${queued.coverageSetting
              ? ` · ${settingLabel(queued.coverageSetting)}` : ""}</small></span>
            ${rooms.some((candidate) => candidate.roomId === queued.roomId) ? html`<button class="ms-btn ms-btn--icon" type="button"
              aria-label=${t("v4_queue_actions", "Change {room}", { room: queued.name })}
              @click=${(event: Event) => {
                if (room.roomId !== queued.roomId) setRoom(queued.roomId);
                (event.currentTarget as HTMLElement).closest("section")?.querySelector<HTMLSelectElement>('select[name="queue-room"]')?.focus();
              }}>${icon(iconChevronRight, { directional: true })}</button>` : nothing}
          </li>`)}
        </ol>
      ` : queue?.source === "unavailable"
        ? html`<p class="ms-meta" role="status">${t("v4_queue_unavailable", "The current room queue isn't available yet.")}</p>`
        : nothing}
      <label class="ms-field">${t("v4_queue_room", "Room")}
        <select class="ms-select" name="queue-room" .value=${room.roomId}
          @change=${(event: Event) => setRoom((event.currentTarget as HTMLSelectElement).value)}
        >${rooms.map((candidate) => html`<option value=${candidate.roomId} ?selected=${candidate.roomId === room.roomId}>${candidate.name}</option>`)}</select>
      </label>
      <div class="ms-split">
        <label class="ms-field">${t("v4_queue_cleaning_mode", "Cleaning mode")}
          <select class="ms-select" name="queue-cleaning-mode" .value=${cleaningMode}
            @change=${(event: Event) => {
              const value = (event.currentTarget as HTMLSelectElement).value as CleaningMode | "";
              setQueueSettings(room.roomId, value || null, queueSetting);
            }}>
            <option value="">${emptySetting}</option>
            <option value="vacuum">${t("v4_mode_vacuum", "Vacuum")}</option>
            <option value="mop">${t("v4_mode_mop", "Mop")}</option>
            <option value="vacuum_and_mop">${t("v4_mode_vacuum_mop", "Vacuum and mop")}</option>
          </select>
        </label>
        <label class="ms-field">${t("v4_queue_coverage", "Coverage")}
          <select class="ms-select" name="queue-coverage-setting" .value=${coverageSetting}
            @change=${(event: Event) => {
              const value = (event.currentTarget as HTMLSelectElement).value as CoverageSetting | "";
              setQueueSettings(room.roomId, queueMode, value || null);
            }}>
            <option value="">${emptySetting}</option>
            <option value="quick">${t("v4_coverage_quick", "Quick")}</option>
            <option value="standard">${t("v4_coverage_standard", "Standard")}</option>
            <option value="heavy_duty">${t("v4_coverage_heavy_duty", "Heavy Duty")}</option>
          </select>
        </label>
      </div>
      <p class="ms-meta">${t("v4_queue_room_scope", "All mapped rooms are listed. Skip and Clean next work only for rooms in the robot's current queue.")}</p>
      <div class="ms-group" role="group" aria-label=${t("v4_queue_actions", "Change {room}", { room: room.name })}>
        ${button("skip_room", t("v4_queue_skip", "Skip"))}
        ${button("clean_room_next", t("v4_queue_next", "Clean next"))}
        ${button("clean_room_again", addingRoom ? t("v4_queue_add_room", "Add room") : t("v4_queue_again", "Clean again"))}
      </div>
      ${state.queuePending ? html`<p class="ms-meta" role="status">${t("v4_queue_pending", "Waiting for the robot to confirm…")}</p>` : nothing}
      ${state.queueUncertainToken ? html`<div class="problem" role="alert">
        <p>${t("v4_queue_unconfirmed", "The earlier change may still take effect after you check. Another change could repeat it. Check the queue in the Matic app before continuing.")}</p>
        <button class="ms-btn ms-btn--secondary" type="button" @click=${() => dispatch({
          id: "acknowledge-queue-uncertain", token: state.queueUncertainToken!, scope,
        })}>${t("v4_queue_checked", "I checked the queue")}</button>
      </div>` : nothing}
    </section>
  `;
};

const roomsViewTag = unsafeStatic(ROOMS_VIEW_TAG);

/** Home's workflows the panel's body shows: Rooms. */
export class MaticHomeSpaceV4 extends SpaceView {
  protected override render() {
    if (this.state.workflow !== "rooms") return nothing;
    return this.resource(this.state.resources.plans, staticHtml`<${roomsViewTag}
      .state=${this.state}
      .localize=${this.localize}
    ></${roomsViewTag}>`, "rooms");
  }
}

if (!customElements.get(HOME_SPACE_TAG)) {
  customElements.define(HOME_SPACE_TAG, MaticHomeSpaceV4);
}
