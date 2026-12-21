import { html, nothing } from "lit";
import { keyed } from "lit/directives/keyed.js";
import type {
  AcknowledgeQueueUncertainAction,
  DateFormat,
  Localize,
  NoticePlaceholders,
  QueueChangeAction,
  WorkspaceState,
} from "./contracts";
import type { CleaningMode, CoverageSetting, QueueSnapshot, QueueStep } from "./backend-contracts";
import { canReadFloorResources } from "./state";
import { canChangeQueue, queueMotionHeld, queueTargetName } from "./queue-policy";
import { translate } from "./localize";
import { currentRoom, roomKey } from "./shell-presentation";
import { icon, iconChevronDown, iconChevronRight, iconChevronUp } from "./icons";

type TargetKind = QueueChangeAction["kind"];

/** A room or custom area a change to this clean can name. */
interface QueueChoice {
  readonly kind: TargetKind;
  readonly id: string;
  readonly name: string;
  readonly cleaningMode: CleaningMode | null;
  readonly coverageSetting: CoverageSetting | null;
}

const choiceKey = (kind: TargetKind, id: string): string => `${kind}:${id}`;

const activeAreaQueue = (heading: string, label: string) => html`<section class="queue" aria-labelledby="queue-heading">
  <h3 class="ms-section-heading" id="queue-heading">${heading}</h3>
  <p class="ms-meta" role="status">${label}</p>
</section>`;

interface QueueControlsOptions {
  state: WorkspaceState;
  /** The picked room or area, as `kind:id`; empty until one is picked. */
  choice: string;
  localize?: Localize | undefined;
  dates?: DateFormat | undefined;
  setChoice: (choice: string) => void;
  setQueueSettings: (choice: string, mode: CleaningMode | null, setting: CoverageSetting | null) => void;
  queueMode: CleaningMode | null;
  queueSetting: CoverageSetting | null;
  currentState: () => WorkspaceState;
  dispatch: (action: QueueChangeAction | AcknowledgeQueueUncertainAction) => void;
  retry: (event: Event) => void;
  /** Whether "Change this clean" is open: the list stays in view, the change form folds away. */
  open: boolean;
  setOpen: (open: boolean) => void;
}

const stepKey = (step: QueueStep) => JSON.stringify([step.kind, step.id, step.position]);

export class LiveQueuePanel {
  #drafts = new Map<string, { pass: string; mode: CleaningMode | null; setting: CoverageSetting | null }>();
  #settingsFor = "";
  #pass = "";
  #clean = "";
  #choice = "";
  #mode: CleaningMode | null = null;
  #setting: CoverageSetting | null = null;
  #open = false;

  constructor(private readonly update: () => void) {}

  render(options: Omit<QueueControlsOptions, "choice" | "queueMode" | "queueSetting" | "setChoice" | "setQueueSettings" | "open" | "setOpen">) {
    const { state } = options;
    const clean = JSON.stringify([state.owner, state.selection.entryId, state.selection.floorId,
      state.lastRun?.outcome === "running" ? state.lastRun.runId : null]);
    const snapshot = state.resources.queue.value;
    const verified = snapshot?.source === "robot" || snapshot?.source === "executor";
    const steps = snapshot?.steps ?? [];
    const fingerprint = (key: string) => {
      const step = steps.find((item) => stepKey(item) === key);
      return step ? JSON.stringify([key, step.cleaningMode, step.coverageSetting,
        steps.filter((item) => item.kind === step.kind && item.id === step.id).length]) : "";
    };
    if (verified && this.#choice.startsWith("[") && this.#pass !== fingerprint(this.#choice)) this.#choice = "removed";
    if (clean !== this.#clean) {
      this.#drafts.clear();
      this.#clean = clean;
      this.#choice = "";
      this.#open = false;
      this.#mode = null;
      this.#setting = null;
    }
    for (const [key, draft] of this.#drafts) {
      if (verified && draft.pass !== fingerprint(key)) this.#drafts.delete(key);
    }
    if (verified && this.#settingsFor !== fingerprint(this.#choice)) {
      this.#mode = null;
      this.#setting = null;
    }
    return queueControls({
      ...options,
      choice: this.#choice,
      queueMode: this.#mode,
      queueSetting: this.#setting,
      open: this.#open,
      setOpen: (open) => {
        this.#open = open;
        this.update();
      },
      setChoice: (choice) => {
        const step = steps.find((item) => choiceKey(item.kind, item.id) === choice);
        this.#choice = step ? stepKey(step) : choice;
        this.#pass = this.#settingsFor = fingerprint(this.#choice);
        const draft = this.#drafts.get(this.#choice);
        this.#mode = draft?.mode ?? null;
        this.#setting = draft?.setting ?? null;
        this.update();
      },
      setQueueSettings: (choice, mode, setting) => {
        this.#choice = choice;
        this.#pass = this.#settingsFor = fingerprint(choice);
        if (this.#pass) this.#drafts.set(choice, { pass: this.#pass, mode, setting });
        this.#mode = mode;
        this.#setting = setting;
        this.update();
      },
    });
  }
}

/** The run's custom areas, then any area step the list leaves out. */
const queueAreas = (queue: QueueSnapshot | null): QueueChoice[] => {
  const areas: QueueChoice[] = (queue?.areas ?? []).map((area) => ({ kind: "area", ...area }));
  for (const step of queue?.steps ?? []) {
    if (step.kind === "area" && !areas.some((area) => area.id === step.id)) {
      areas.push({ kind: "area", id: step.id, name: step.name,
        cleaningMode: step.cleaningMode, coverageSetting: step.coverageSetting });
    }
  }
  return areas;
};

export const queueControls = ({
  state, choice, queueMode, queueSetting, localize, dates, setChoice, setQueueSettings, currentState, dispatch, retry, open, setOpen,
}: QueueControlsOptions) => {
  const catalog = state.resources.plans.status === "ready" ? state.resources.plans.value : null;
  const rooms = catalog?.rooms ?? [];
  if (state.activity !== "cleaning") return nothing;
  const t = (key: string, fallback: string, placeholders?: NoticePlaceholders): string =>
    translate(localize, key, fallback, placeholders, dates);
  const readOnly = queueMotionHeld(state);
  const heading = t("v4_queue_list", "This clean's queue");
  const currentRun = state.lastRun?.outcome === "running" ? state.lastRun : null;
  const target = currentRun?.target;
  const currentArea = state.currentArea?.trim();
  const areaKey = roomKey(state.currentArea);
  const mappedRoom = areaKey && rooms.find(
    (room) => roomKey(room.name) === areaKey || roomKey(room.roomId) === areaKey,
  );
  const queue = state.host.administrator && state.host.connected
    && state.resources.queue.value?.entryId === state.selection.entryId
    ? state.resources.queue.value : null;
  const steps = queue?.steps ?? [];
  const shownRoom = state.map.available ? currentRoom(state) : undefined;
  const singleCurrent = currentRun?.roomCount === 1 && steps.length === 1 && steps[0]?.position === "current"
    && steps[0].kind === "room" && !!shownRoom && roomKey(shownRoom) === roomKey(steps[0].name);
  const onArea = target?.kind === "area" || (target?.kind !== "room" && currentArea && catalog && !mappedRoom);
  // A custom area is changed only through a plan run's own queue; a Smart
  // Stop finishes the clean after it.
  if (onArea && (state.smartStop || steps.length === 0)) {
    const area = target?.kind === "area"
      ? target.name?.trim() || currentArea
      : currentArea;
    return activeAreaQueue(heading, area
      ? t("v4_queue_active_area", "Cleaning custom area: {area}", { area })
      : t("v4_queue_active_area_unknown", "Cleaning a custom area"));
  }
  if (state.smartStop) return nothing;
  const modeLabel = (mode: CleaningMode): string =>
    mode === "vacuum" ? t("v4_mode_vacuum", "Vacuum")
      : mode === "mop" ? t("v4_mode_mop", "Mop")
        : t("v4_mode_vacuum_mop", "Vacuum and mop");
  const settingLabel = (setting: CoverageSetting): string =>
    setting === "quick" ? t("v4_coverage_quick", "Quick")
      : setting === "standard" ? t("v4_coverage_standard", "Optimal")
        : t("v4_coverage_heavy_duty", "Heavy duty");
  if (!catalog) {
    const content = state.resources.plans.status === "error"
      ? html`<div class="problem" role="alert"><p>${t("v4_queue_catalog_failed", "Couldn’t load rooms for this clean.")}</p><button class="ms-btn ms-btn--secondary" type="button" data-dialog-launcher="discardDraft" @click=${retry}>${t("v4_retry", "Try again")}</button></div>`
      : canReadFloorResources(state)
        ? html`<p class="loading" role="status">${t("v4_workflow_loading", "Loading…")}</p>`
        : html`<p class="loading" role="status">${t("v4_queue_catalog_held", "Queue changes are unavailable until the current map and room list are ready.")}</p>`;
    return html`<section class="queue" aria-labelledby="queue-heading"><h3 class="ms-section-heading" id="queue-heading">${heading}</h3>${content}</section>`;
  }
  const unknown = !queue || queue.source === "current_room" || queue.source === "unavailable" || !steps.length || state.resources.queue.status !== "ready";
  if (unknown && !state.queuePending && !state.queueUncertainToken) {
    return html`<section class="queue" aria-labelledby="queue-heading">
      <h3 class="ms-section-heading" id="queue-heading">${heading}</h3>
      <p class="ms-meta" role="status">${t("v4_queue_unknown", "Home Assistant can't confirm which rooms are next.")}</p>
    </section>`;
  }
  const areas = queueAreas(queue);
  if (rooms.length === 0 && areas.length === 0) return nothing;
  const options: QueueChoice[] = [
    ...rooms.map((room) => ({ kind: "room" as const, id: room.roomId, name: room.name, cleaningMode: null, coverageSetting: null })),
    ...areas,
  ];
  const find = (kind: TargetKind, id: string | undefined) =>
    id === undefined ? undefined : options.find((option) => option.kind === kind && option.id === id);
  const current = steps.find((step) => step.position === "current");
  const chosenStep = steps.find((step) => stepKey(step) === choice);
  const selected = (chosenStep ? find(chosenStep.kind, chosenStep.id) : undefined)
    ?? options.find((option) => choiceKey(option.kind, option.id) === choice)
    ?? (target ? find(target.kind, target.id) : undefined)
    ?? (current ? find(current.kind, current.id) : undefined)
    ?? find("room", currentRun?.estimate?.roomId)
    ?? (mappedRoom ? find("room", mappedRoom.roomId) : undefined)
    ?? options[0]!;
  const selectedKey = choiceKey(selected.kind, selected.id);
  const matching = steps.filter((step) => step.kind === selected.kind && step.id === selected.id);
  const removed = choice === "removed";
  const selectedQueued = removed ? undefined : chosenStep ?? matching[0];
  const selection = selectedQueued ? stepKey(selectedQueued) : selectedKey;
  const repeatedArea = selected.kind === "area" && matching.length > 1;
  if (choice && !chosenStep && choice !== selectedKey) {
    queueMode = null;
    queueSetting = null;
  }
  const selectedCurrent = selectedQueued?.position === "current";
  const addingRoom = selected.kind === "room" && queue?.source === "robot" && !selectedQueued;
  // Robot commands address the first visit by room ID. A later plan leg
  // cannot be moved ahead of the active robot leg.
  const robotSteps = steps.filter(step => step.source === "robot");
  const robotIndex = robotSteps.findIndex(step => step.kind === selected.kind && step.id === selected.id);
  const waitingInPlan = selectedQueued?.source === "executor" && !selectedCurrent;
  const firstWaiting = steps.find(step => step.source === "executor" && step.position === "waiting");
  const canSkip = !addingRoom && !(repeatedArea && !selectedCurrent)
    && !(robotIndex >= 0 && robotSteps.length === 1);
  const canMove = !addingRoom && !selectedCurrent && robotIndex !== 0 && robotIndex !== 1
    && !(waitingInPlan && selectedQueued === firstWaiting);
  const canRepeat = !repeatedArea && !waitingInPlan;
  const cleaningMode = queueMode ?? selectedQueued?.cleaningMode ?? selected.cleaningMode ?? "";
  const coverageSetting = queueSetting ?? selectedQueued?.coverageSetting ?? selected.coverageSetting ?? "";
  const edited = robotIndex >= 0 && ((queueMode && queueMode !== selectedQueued?.cleaningMode)
    || (queueSetting && queueSetting !== selectedQueued?.coverageSetting));
  const emptySetting = addingRoom
    ? t("v4_queue_choose_setting", "Choose a setting")
    : t("v4_queue_keep_setting", "No change");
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
  const { kind: selectedKind, id: selectedId, name: selectedName } = selected;
  const button = (change: QueueChangeAction["change"], label: string) => {
    const cleanAgain = change === "clean_room_again";
    const mode = selectedKind === "area" ? cleaningMode : queueMode;
    const coverage = selectedKind === "area" ? coverageSetting : queueSetting;
    const needsSettings = cleanAgain && addingRoom && (!queueMode || !queueSetting);
    return html`<button class=${cleanAgain && (edited || addingRoom) ? "ms-btn ms-btn--primary" : "ms-btn ms-btn--secondary"} type="button" aria-describedby="queue-effect" aria-disabled=${held || needsSettings ? "true" : nothing}
      @click=${() => {
        const latest = currentState();
        const latestCatalog = latest.resources.plans.status === "ready" ? latest.resources.plans.value : null;
        if (latest.resources.queue.value?.revision !== queue?.revision || needsSettings || !canChangeQueue(latest) || latest.generation !== scope.generation
          || (latest.owner?.userKey ?? null) !== scope.ownerUserKey || (latest.owner?.entryKey ?? null) !== scope.ownerEntryKey
          || latest.selection.entryId !== scope.entryId || latest.selection.floorId !== scope.floorId
          || latestCatalog !== catalog || queueTargetName(latest, selectedKind, selectedId) !== selectedName) return;
        dispatch({ id: "change-queue", change, kind: selectedKind, targetId: selectedId, name: selectedName,
          ...(cleanAgain && mode ? { cleaningMode: mode } : {}),
          ...(cleanAgain && coverage ? { coverageSetting: coverage } : {}),
          scope });
      }}
    >${label}</button>`;
  };
  const planFollows = queue !== null && queue.source !== "executor" && steps.some((step) => step.source === "executor");
  const sourceLabel = (source: QueueSnapshot["source"]): string =>
    source === "robot"
      ? planFollows ? t("v4_queue_source_robot_plan", "Robot queue, then the plan") : t("v4_queue_source_robot", "Robot queue")
      : source === "executor"
        ? t("v4_queue_source_executor", "Rest of the plan")
        : planFollows ? t("v4_queue_source_current_plan", "Current room, then the plan") : t("v4_queue_source_current", "Current room only");
  const stepRow = (step: QueueStep, index: number) => html`<li class="ms-row"
    aria-current=${step.position === "current" ? "step" : nothing}
    ?data-chosen=${step === selectedQueued && !selectedCurrent}
    data-queue-source=${step.source} data-queue-kind=${step.kind}>
    <span class="ms-row__lead ms-num" aria-hidden="true">${index + 1}</span>
    <span class="ms-row__body"><strong><bdi>${step.name}</bdi></strong><small>${step.position === "current"
      ? t("v4_queue_current", "Cleaning now")
      : t("v4_queue_waiting", "Waiting")}${step.kind === "area"
      ? ` · ${t("v4_queue_custom_area", "Custom area")}` : ""}${step.cleaningMode
      ? ` · ${modeLabel(step.cleaningMode)}` : ""}${step.coverageSetting
      ? ` · ${settingLabel(step.coverageSetting)}` : ""}</small></span>
    ${!readOnly && find(step.kind, step.id) ? html`<button class="ms-btn ms-btn--icon" type="button"
      aria-pressed=${String(step === selectedQueued)}
      aria-label=${t("v4_queue_actions", "Change {room}", { room: step.name })}
      @click=${(event: Event) => {
        if (choice !== stepKey(step)) setChoice(stepKey(step));
        // Open the change form at once, so its first field takes focus now.
        const form = (event.currentTarget as HTMLElement).closest("section")?.querySelector<HTMLElement>("#queue-change");
        if (!form) return;
        form.hidden = false;
        if (!open) setOpen(true);
        form.querySelector<HTMLSelectElement>('select[name="queue-room"]')?.focus();
      }}>${icon(iconChevronRight, { directional: true })}</button>` : nothing}
  </li>`;
  const option = (candidate: QueueChoice) => {
    const key = choiceKey(candidate.kind, candidate.id);
    return html`<option value=${key} ?selected=${!removed && key === selectedKey}>${candidate.name}</option>`;
  };
  return html`
    <section class="queue" aria-labelledby="queue-heading">
      <h3 class=${singleCurrent ? "ms-sr-only" : "ms-section-heading"} id="queue-heading">${heading}</h3>
      ${unknown ? html`<p class="ms-meta">${t("v4_queue_unknown", "Home Assistant can't confirm which rooms are next.")}</p>` : nothing}
      ${!unknown && queue && steps.length > 0 && !singleCurrent ? html`
        <p class="ms-meta">${sourceLabel(queue.source)}</p>
        <ol class="ms-group ms-surface" role="list" aria-label=${t("v4_queue_list", "This clean's queue")}>
          ${steps.map(stepRow)}
        </ol>
      ` : queue?.source === "unavailable"
        ? html`<p class="ms-meta" role="status">${t("v4_queue_unavailable", "The cleaning queue is unavailable right now.")}</p>`
        : nothing}
      ${readOnly ? nothing : html`<h4 class="queue-change-heading"><button class="ms-btn ms-btn--secondary" type="button" id="queue-change-toggle"
        aria-expanded=${String(open)} aria-controls="queue-change" @click=${() => setOpen(!open)}
        >${icon(open ? iconChevronUp : iconChevronDown)}<span>${t("v4_queue_heading", "Change this clean")}</span></button></h4>
      <div class="queue-change" id="queue-change" role="region" aria-labelledby="queue-change-toggle" ?hidden=${!open}>
      <label class="ms-field">${areas.length > 0 ? t("v4_queue_room_or_area", "Room or area") : t("v4_queue_room", "Room")}
        <select class="ms-select" name="queue-room" .value=${removed ? "" : selectedKey}
          @change=${(event: Event) => setChoice((event.currentTarget as HTMLSelectElement).value)}
        >${removed ? html`<option value="" disabled selected>${t("v4_queue_room_or_area", "Room or area")}</option>` : nothing}
        ${areas.length > 0
          ? html`<optgroup label=${t("v4_queue_rooms", "Rooms")}>${options.filter((candidate) => candidate.kind === "room").map(option)}</optgroup>
            <optgroup label=${t("v4_queue_areas", "Custom areas")}>${areas.map(option)}</optgroup>`
          : options.map(option)}</select>
      </label>
      ${removed ? nothing : html`${waitingInPlan && !repeatedArea ? nothing : html`<div class="ms-split">
        <label class="ms-field">${t("v4_queue_cleaning_mode", "Cleaning mode")}
          <select class="ms-select" name="queue-cleaning-mode" ?disabled=${repeatedArea} .value=${cleaningMode}
            @change=${(event: Event) => {
              const value = (event.currentTarget as HTMLSelectElement).value as CleaningMode | "";
              setQueueSettings(selection, value || null, queueSetting);
            }}>
            <option value="">${emptySetting}</option>
            <option value="vacuum">${t("v4_mode_vacuum", "Vacuum")}</option>
            <option value="mop">${t("v4_mode_mop", "Mop")}</option>
            <option value="vacuum_and_mop">${t("v4_mode_vacuum_mop", "Vacuum and mop")}</option>
          </select>
        </label>
        <label class="ms-field">${t("v4_queue_coverage", "Coverage")}
          <select class="ms-select" name="queue-coverage-setting" ?disabled=${repeatedArea} .value=${coverageSetting}
            @change=${(event: Event) => {
              const value = (event.currentTarget as HTMLSelectElement).value as CoverageSetting | "";
              setQueueSettings(selection, queueMode, value || null);
            }}>
            <option value="">${emptySetting}</option>
            <option value="quick">${t("v4_coverage_quick", "Quick")}</option>
            <option value="standard">${t("v4_coverage_standard", "Optimal")}</option>
            <option value="heavy_duty">${t("v4_coverage_heavy_duty", "Heavy duty")}</option>
          </select>
        </label>
      </div>`}
      ${queue?.source === "robot" || queue?.source === "executor" ? nothing : html`<p class="ms-meta">${areas.length > 0
        ? t("v4_queue_area_scope", "Skip and Clean next apply only to rooms and areas in the queue.")
        : t("v4_queue_room_scope", "Skip and Clean next apply only to rooms in the queue.")}</p>`}
      ${keyed(JSON.stringify([selection, matching.length, selectedQueued?.cleaningMode, selectedQueued?.coverageSetting]), html`<p class="ms-meta" id="queue-effect">${canMove
        ? t("v4_queue_move_hint", "Clean next moves {room} after the current stop. Skip removes it from this clean.", { room: selectedName })
        : canSkip ? t("v4_queue_skip_hint", "Skip removes {room} from this clean.", { room: selectedName })
        : t("v4_queue_end_hint", "Add {room} to the end of this clean.", { room: selectedName })}</p>
      <div class="queue-actions" role="group" aria-label=${t("v4_queue_actions", "Change {room}", { room: selectedName })}>
        ${!canSkip ? nothing : button("skip_room", t("v4_queue_skip", "Skip"))}
        ${!canMove ? nothing : button("clean_room_next", t("v4_queue_next", "Clean next"))}
        ${!canRepeat ? nothing : button("clean_room_again", addingRoom ? t("v4_queue_add_room", "Add room") : edited
          ? selectedCurrent ? t("v4_queue_restart", "Restart room") : t("v4_queue_apply", "Apply settings")
          : t("v4_queue_again", "Clean again"))}
      </div>`)}`}</div>`}
      ${state.queuePending ? html`<p class="ms-meta" role="status">${state.pendingChange ? html`<strong><bdi>${state.pendingChange.name}</bdi> · ${state.pendingChange.change === "skip_room"
        ? t("v4_queue_skip", "Skip") : state.pendingChange.change === "clean_room_next" ? t("v4_queue_next", "Clean next") : t("v4_queue_updating", "Updating settings")}</strong><br>` : nothing}${t("v4_queue_pending", "Waiting for the robot to confirm…")}</p>` : nothing}
      ${state.queueUncertainToken ? html`<div class="problem" role="alert">
        <p>${t("v4_queue_unconfirmed", "The earlier change may still take effect after you check. Another change could repeat it. Check the queue in the Matic app before continuing.")}</p>
        <button class="ms-btn ms-btn--secondary" type="button" @click=${() => dispatch({
          id: "acknowledge-queue-uncertain", token: state.queueUncertainToken!, scope,
        })}>${t("v4_queue_checked", "I checked the queue")}</button>
      </div>` : nothing}
    </section>
  `;
};
