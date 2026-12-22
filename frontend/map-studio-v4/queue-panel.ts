import { html, nothing } from "lit";
import { keyed } from "lit/directives/keyed.js";
import { repeat } from "lit/directives/repeat.js";
import { coverageHint } from "./coverage-hint";
import type {
  AcknowledgeQueueUncertainAction,
  DateFormat,
  Localize,
  NoticePlaceholders,
  QueueChangeAction,
  WorkspaceState,
} from "./contracts";
import type { CleaningMode, CoverageSetting, QueuePast, QueueSnapshot, QueueStep } from "./backend-contracts";
import { canReadFloorResources } from "./state";
import { canChangeQueue, queueMotionHeld, queueTargetName } from "./queue-policy";
import { translate } from "./localize";
import { roomKey, showsOnRow } from "./shell-presentation";
import { icon, iconChevronDown, iconChevronUp, iconDone, iconNewArea, iconNoticeWarning } from "./icons";

type TargetKind = QueueChangeAction["kind"];
type Draft = { readonly mode: CleaningMode | null; readonly coverage: CoverageSetting | null };

/** A room or custom area a change to this clean can name, with the settings it last had. */
interface Target {
  readonly kind: TargetKind;
  readonly id: string;
  readonly name: string;
  readonly cleaningMode: CleaningMode | null;
  readonly coverageSetting: CoverageSetting | null;
}

/** One visit in the list. A room can be done and waiting at once, so its place is part of the key. */
interface Row extends Target {
  readonly key: string;
  /** The visit as confirmed. When it changes, a draft or a focused button for it no longer applies. */
  readonly pass: string;
  readonly step: QueueStep | null;
  readonly past: QueuePast | null;
}

const same = (left: { kind: TargetKind; id: string }, right: { kind: TargetKind; id: string }): boolean =>
  left.kind === right.kind && left.id === right.id;

const queueRows = (queue: QueueSnapshot | null): Row[] => {
  const seen = new Map<string, number>();
  const row = (item: QueueStep | QueuePast, place: string): Row => {
    const visit = JSON.stringify([item.kind, item.id, place]);
    const nth = seen.get(visit) ?? 0;
    seen.set(visit, nth + 1);
    const visits = queue!.steps.filter((step) => same(step, item)).length;
    return { kind: item.kind, id: item.id, name: item.name, cleaningMode: item.cleaningMode, coverageSetting: item.coverageSetting,
      key: `${visit}${nth}`, pass: JSON.stringify([visit, nth, item.cleaningMode, item.coverageSetting, visits]),
      step: "position" in item ? item : null, past: "position" in item ? null : item };
  };
  return queue ? [...queue.past.map((item) => row(item, "past")), ...queue.steps.map((step) => row(step, step.position))] : [];
};

/** What a row's menu can do. Robot commands address a room's first visit by ID, so a later visit has none. */
const rowChanges = (row: Row, queue: QueueSnapshot) => {
  const { steps, source } = queue;
  const visits = steps.filter((step) => same(step, row));
  const { step } = row;
  if (!step) return { skip: false, next: false, again: visits.length === 0 && (row.kind === "area" || source === "robot") };
  const repeatedArea = row.kind === "area" && visits.length > 1;
  const current = step.position === "current";
  if (step !== visits[0] && !(repeatedArea && step === visits.find((visit) => visit.position === "waiting"))) {
    return { skip: false, next: false, again: false };
  }
  const robotSteps = steps.filter((item) => item.source === "robot");
  const robotIndex = robotSteps.indexOf(step);
  const waitingInPlan = step.source === "executor" && !current;
  return {
    skip: !(repeatedArea && !current) && !(robotIndex >= 0 && robotSteps.length === 1),
    // A later part of the plan cannot move ahead of the part the robot is on.
    next: !current && robotIndex !== 0 && robotIndex !== 1
      && !(waitingInPlan && step === steps.find((item) => item.source === "executor" && item.position === "waiting")),
    again: !repeatedArea && !waitingInPlan,
  };
};

export interface QueuePanelOptions {
  state: WorkspaceState;
  localize?: Localize | undefined;
  dates?: DateFormat | undefined;
  currentState: () => WorkspaceState;
  dispatch: (action: QueueChangeAction | AcknowledgeQueueUncertainAction) => void;
  retry: (event: Event) => void;
}

const ADD = "add";
const NO_DRAFT: Draft = { mode: null, coverage: null };

/** The running clean as one list: what is done, the current stop, and what follows. Each row's menu changes that row. */
export class LiveQueuePanel {
  readonly #drafts = new Map<string, Draft & { readonly pass: string }>();
  #clean = "";
  /** The row whose menu is open, or `add` for "Add a room". */
  #open = "";
  #adding = "";
  #addDraft: Draft = NO_DRAFT;

  constructor(private readonly update: () => void) {}

  render(options: QueuePanelOptions) {
    const { state, localize, dates, retry, dispatch } = options;
    if (state.activity !== "cleaning" || state.smartStop) return nothing;
    const t = (key: string, fallback: string, placeholders?: NoticePlaceholders): string =>
      translate(localize, key, fallback, placeholders, dates);
    const section = (content: unknown) => html`<section class="queue" aria-labelledby="queue-heading">
      <h3 class="ms-section-heading" id="queue-heading">${t("v4_queue_list", "This clean")}</h3>
      ${content}
    </section>`;
    const catalog = state.resources.plans.status === "ready" ? state.resources.plans.value : null;
    const queue = state.host.administrator && state.host.connected
      && state.resources.queue.value?.entryId === state.selection.entryId
      ? state.resources.queue.value : null;
    const steps = queue?.steps ?? [];
    this.#forget(state, queue);
    const target = state.lastRun?.outcome === "running" ? state.lastRun.target : undefined;
    const currentArea = state.currentArea?.trim();
    const mapped = roomKey(currentArea ?? null);
    const onArea = target?.kind === "area" || (target?.kind !== "room" && currentArea && catalog
      && !catalog.rooms.some((room) => roomKey(room.name) === mapped || roomKey(room.roomId) === mapped));
    // A custom area started outside a plan can't be changed here. The status names it when the run does.
    if (onArea && !steps.length && !queue?.past.length) {
      if (target?.kind === "area" && target.name?.trim()) return nothing;
      return section(html`<p class="ms-meta" role="status">${currentArea
        ? t("v4_queue_active_area", "Cleaning custom area: {area}", { area: currentArea })
        : t("v4_queue_active_area_unknown", "Cleaning a custom area")}</p>`);
    }
    if (!catalog) return section(state.resources.plans.status === "error"
      ? html`<div class="problem" role="alert"><p>${t("v4_queue_catalog_failed", "Couldn’t load rooms for this clean.")}</p><button class="ms-btn ms-btn--secondary" type="button" data-dialog-launcher="discardDraft" @click=${retry}>${t("v4_retry", "Try again")}</button></div>`
      : html`<p class="loading" role="status">${canReadFloorResources(state) ? t("v4_workflow_loading", "Loading…")
        : t("v4_queue_catalog_held", "Queue changes are unavailable until the current map and room list are ready.")}</p>`);
    const rows = queueRows(queue);
    if (!catalog.rooms.length && !rows.length && !queue?.areas.length) return nothing;
    const confirmed = queue !== null && (queue.source === "robot" || queue.source === "executor")
      && steps.length > 0 && state.resources.queue.status === "ready";
    const names = new Map<string, string>([
      ...catalog.rooms.map((room): [string, string] => [`room:${room.roomId}`, room.name]),
      ...[...queue?.areas ?? [], ...steps.filter((step) => step.kind === "area")]
        .map((area): [string, string] => [`area:${area.id}`, area.name]),
    ]);
    const shown = confirmed ? rows : rows.filter((row) => row.past);
    const editable = confirmed && !queueMotionHeld(state);
    const refused = state.notice?.tone === "error" && showsOnRow(state) ? state.notice : null;
    // An area can have two passes: the refused change came from the row whose menu is open.
    const matching = refused?.target ? shown.filter((row) => same(row, refused.target!)) : [];
    const refusedRow = matching.find((row) => row.key === this.#open) ?? matching.at(-1);
    const reason = refused && html`<small class="problem-line">${icon(iconNoticeWarning)}<span>${t(refused.key, refused.fallback, refused.placeholders)}</span></small>`;
    return section(html`
      ${shown.length ? html`<ol class="ms-group ms-surface" role="list" aria-labelledby="queue-heading">
        ${repeat(shown, (row) => row.key, (row, index) => {
          const name = names.get(`${row.kind}:${row.id}`);
          return this.#row(options, t, row, index, name === undefined || !editable ? null : { ...row, name },
            queue!, row === refusedRow ? reason : nothing);
        })}
      </ol>` : nothing}
      ${confirmed ? nothing : html`<p class="ms-meta" role="status">${t("v4_queue_unknown", "Home Assistant can't confirm which rooms are next.")}</p>`}
      ${editable ? this.#add(options, t, queue, names) : nothing}
      ${refused?.target && !refusedRow ? reason : nothing}
      ${state.queuePending ? html`<p class="ms-meta" role="status">${state.pendingChange ? html`<strong><bdi>${state.pendingChange.name}</bdi> · ${state.pendingChange.change === "skip_room"
        ? t("v4_queue_skip", "Skip") : state.pendingChange.change === "clean_room_next" ? t("v4_queue_next", "Clean next") : t("v4_queue_updating", "Updating settings")}</strong><br>` : nothing}${t("v4_queue_pending", "Waiting for the robot to confirm…")}</p>` : nothing}
      ${state.queueUncertainToken ? html`<div class="problem" role="alert">
        <p>${t("v4_queue_unconfirmed", "The earlier change may still take effect after you check. Another change could repeat it. Check the queue in the Matic app before continuing.")}</p>
        <button class="ms-btn ms-btn--secondary" type="button" @click=${() => dispatch({
          id: "acknowledge-queue-uncertain", token: state.queueUncertainToken!, scope: this.#scope(state),
        })}>${t("v4_queue_checked", "I checked the queue")}</button>
      </div>` : nothing}
    `);
  }

  /** Drop drafts of another clean, and of a visit the confirmed queue has moved past or changed. */
  #forget(state: WorkspaceState, queue: QueueSnapshot | null): void {
    const clean = JSON.stringify([state.owner, state.selection.entryId, state.selection.floorId,
      state.lastRun?.outcome === "running" ? state.lastRun.runId : null]);
    if (clean !== this.#clean) {
      this.#clean = clean;
      this.#drafts.clear();
      this.#open = "";
      this.#adding = "";
      this.#addDraft = NO_DRAFT;
    }
    if (queue?.source !== "robot" && queue?.source !== "executor") return;
    const passes = new Map(queueRows(queue).map((row) => [row.key, row.pass]));
    for (const [key, draft] of this.#drafts) if (draft.pass !== passes.get(key)) this.#drafts.delete(key);
    if (this.#open && this.#open !== ADD && !passes.has(this.#open)) this.#open = "";
  }

  #toggle(key: string): void {
    this.#open = this.#open === key ? "" : key;
    this.update();
  }

  #row(options: QueuePanelOptions, t: Text, row: Row, index: number, target: Target | null, queue: QueueSnapshot, reason: unknown) {
    const { step, past } = row;
    const current = step?.position === "current";
    const changes = target ? rowChanges(row, queue) : null;
    const open = this.#open === row.key;
    const body = `queue-row-${index}`;
    const settings = [row.cleaningMode && modeLabel(t, row.cleaningMode), 
      row.coverageSetting && row.cleaningMode !== "mop" && coverageLabel(t, row.coverageSetting)];
    return html`<li class="ms-row" aria-current=${current ? "step" : nothing} data-queue-source=${step?.source ?? nothing}
      data-queue-kind=${row.kind} ?data-done=${past?.confirmed}>
      <span class="ms-row__lead ms-num" aria-hidden="true">${past?.confirmed ? icon(iconDone) : index + 1}</span>
      <span class="ms-row__body"><strong><bdi>${target?.name ?? row.name}</bdi></strong><small>${[
        current ? t("v4_queue_current", "Cleaning now")
          : past ? past.confirmed ? t("v4_queue_done", "Done") : t("v4_queue_checking", "Waiting for its result")
          : settings.some(Boolean) ? "" : t("v4_queue_waiting", "Waiting"),
        row.kind === "area" ? t("v4_queue_custom_area", "Custom area") : "",
        ...(past ? [] : settings),
      ].filter(Boolean).join(" · ")}</small>${reason}</span>
      ${changes && (changes.skip || changes.next || changes.again) ? html`<button class="ms-btn ms-btn--icon" type="button"
          aria-expanded=${String(open)} aria-controls=${body} aria-label=${t("v4_queue_actions", "Change {room}", { room: target!.name })}
          @click=${() => this.#toggle(row.key)}>${icon(open ? iconChevronUp : iconChevronDown)}</button>
        ${open ? html`<div class="ms-row--expanded" id=${body}>${this.#menu(options, t, row, target!, changes)}</div>` : nothing}` : nothing}
    </li>`;
  }

  #menu(options: QueuePanelOptions, t: Text, row: Row, target: Target, { skip, next, again }: ReturnType<typeof rowChanges>) {
    const draft = this.#drafts.get(row.key) ?? NO_DRAFT;
    const mode = draft.mode ?? row.cleaningMode;
    const coverage = draft.coverage ?? row.coverageSetting;
    const robot = row.step?.source === "robot";
    const edited = robot && (mode !== row.cleaningMode || coverage !== row.coverageSetting);
    // The robot keeps its own settings for a room it still holds; anything else needs both sent again.
    const sent = robot ? draft : { mode, coverage };
    const held = !canChangeQueue(options.state) || (!!row.past && !(mode && coverage));
    return html`
      ${again ? settingFields(t, { mode, coverage }, t("v4_queue_keep_setting", "No change"), (patch) => {
        this.#drafts.set(row.key, { mode: draft.mode, coverage: draft.coverage, ...patch, pass: row.pass });
        this.update();
      }) : nothing}
      ${keyed(row.pass, html`<div class="queue-actions" role="group" aria-label=${t("v4_queue_actions", "Change {room}", { room: target.name })}>
        ${skip ? this.#button(options, target, "skip_room", t("v4_queue_skip", "Skip"), held) : nothing}
        ${next ? this.#button(options, target, "clean_room_next", t("v4_queue_next", "Clean next"), held) : nothing}
        ${edited ? this.#button(options, target, "clean_room_again", row.step?.position === "current"
          ? t("v4_queue_restart", "Restart room") : t("v4_queue_apply", "Apply settings"), held, sent, true)
          : again && row.step?.position !== "waiting" ? this.#button(options, target, "clean_room_again", t("v4_queue_again", "Clean again"), held, sent)
          : nothing}
      </div>`)}`;
  }

  /** Rooms the robot's queue can take, and areas of this run, that the list has no row for. */
  #add(options: QueuePanelOptions, t: Text, queue: QueueSnapshot, names: ReadonlyMap<string, string>) {
    const { state } = options;
    const catalog = state.resources.plans.value!;
    const listed = [...queue.steps, ...queue.past];
    const candidates = [...names].flatMap(([key, name]): Target[] => {
      const kind = key.startsWith("room:") ? "room" : "area";
      const id = key.slice(5);
      if ((kind === "room" && queue.source !== "robot") || listed.some((item) => same(item, { kind, id }))) return [];
      const area = kind === "area" ? queue.areas.find((item) => item.id === id) : undefined;
      return [{ kind, id, name, cleaningMode: area?.cleaningMode ?? catalog.cleaningDefaults.cleaningMode,
        coverageSetting: area?.coverageSetting ?? catalog.cleaningDefaults.coverageSetting }];
    });
    if (!candidates.length) return nothing;
    const open = this.#open === ADD;
    const label = candidates.some((item) => item.kind === "area")
      ? t("v4_queue_add_target", "Add a room or area") : t("v4_queue_add", "Add a room");
    const chosen = candidates.find((item) => `${item.kind}:${item.id}` === this.#adding);
    const mode = this.#addDraft.mode ?? chosen?.cleaningMode ?? null;
    const coverage = this.#addDraft.coverage ?? chosen?.coverageSetting ?? null;
    const choose = t("v4_queue_choose", "Choose one");
    return html`<div class="queue-add">
      <button class="ms-btn ms-btn--secondary" type="button" aria-expanded=${String(open)} aria-controls="queue-add"
        @click=${() => this.#toggle(ADD)}>${icon(open ? iconChevronUp : iconNewArea)}<span>${label}</span></button>
      ${open ? html`<div class="queue-change" id="queue-add" role="group" aria-label=${label}>
        <label class="ms-field">${t("v4_queue_room_or_area", "Room or area")}
          <select class="ms-select" name="queue-room" .value=${chosen ? this.#adding : ""} @change=${(event: Event) => {
            this.#adding = (event.currentTarget as HTMLSelectElement).value;
            this.#addDraft = NO_DRAFT;
            this.update();
          }}>
            <option value="" disabled ?selected=${!chosen}>${choose}</option>
            ${candidates.map((item) => html`<option value=${`${item.kind}:${item.id}`} ?selected=${item === chosen}>${item.name}</option>`)}
          </select>
        </label>
        ${chosen ? html`${settingFields(t, { mode, coverage }, choose, (patch) => {
          this.#addDraft = { ...this.#addDraft, ...patch };
          this.update();
        })}
        ${keyed(this.#adding, html`<div class="queue-actions">${this.#button(options, chosen, "clean_room_again",
          t("v4_queue_add_named", "Add {room}", { room: chosen.name }), !canChangeQueue(state), { mode, coverage }, true)}</div>`)}` : nothing}
      </div>` : nothing}
    </div>`;
  }

  #scope(state: WorkspaceState): QueueChangeAction["scope"] {
    return {
      ownerUserKey: state.owner?.userKey ?? null,
      ownerEntryKey: state.owner?.entryKey ?? null,
      entryId: state.selection.entryId,
      floorId: state.selection.floorId,
      generation: state.generation,
      // Nothing that captures a scope renders without a catalog.
      catalog: state.resources.plans.value!,
      revision: state.queueScopeRevision,
    };
  }

  #button({ state, currentState, dispatch }: QueuePanelOptions, { kind, id, name }: Target, change: QueueChangeAction["change"],
    label: string, held: boolean, { mode, coverage }: Draft = NO_DRAFT, primary = false) {
    // Capture the scope at render time. A detached button can still receive a
    // click before Lit replaces it after an owner, floor, or catalog change.
    const scope = this.#scope(state);
    const revision = state.resources.queue.value?.revision;
    return html`<button class=${primary ? "ms-btn ms-btn--primary" : "ms-btn ms-btn--secondary"} type="button" aria-disabled=${held ? "true" : nothing}
      @click=${() => {
        const latest = currentState();
        const now = this.#scope(latest);
        if (held || !canChangeQueue(latest) || latest.resources.queue.value?.revision !== revision
          || now.generation !== scope.generation || now.ownerUserKey !== scope.ownerUserKey || now.ownerEntryKey !== scope.ownerEntryKey
          || now.entryId !== scope.entryId || now.floorId !== scope.floorId || now.catalog !== scope.catalog || latest.resources.plans.status !== "ready"
          || queueTargetName(latest, kind, id) !== name) return;
        dispatch({ id: "change-queue", change, kind, targetId: id, name,
          ...(mode ? { cleaningMode: mode } : {}), ...(coverage ? { coverageSetting: coverage } : {}), scope });
      }}>${label}</button>`;
  }
}

type Text = (key: string, fallback: string, placeholders?: NoticePlaceholders) => string;

const modeLabel = (t: Text, mode: CleaningMode): string =>
  mode === "vacuum" ? t("v4_mode_vacuum", "Vacuum") : mode === "mop" ? t("v4_mode_mop", "Mop") : t("v4_mode_vacuum_mop", "Vacuum and mop");

const coverageLabel = (t: Text, setting: CoverageSetting): string =>
  setting === "quick" ? t("v4_coverage_quick", "Quick") : setting === "standard" ? t("v4_coverage_standard", "Optimal")
    : t("v4_coverage_heavy_duty", "Heavy duty");

const settingFields = (t: Text, { mode, coverage }: Draft, empty: string, change: (patch: Partial<Draft>) => void) => html`<div class="ms-split">
  <label class="ms-field">${t("v4_queue_cleaning_mode", "Cleaning mode")}
    <select class="ms-select" name="queue-cleaning-mode" .value=${mode ?? ""}
      @change=${(event: Event) => change({ mode: ((event.currentTarget as HTMLSelectElement).value || null) as CleaningMode | null })}>
      ${mode ? nothing : html`<option value="" selected>${empty}</option>`}
      ${(["vacuum", "mop", "vacuum_and_mop"] as const).map((value) => html`<option value=${value} ?selected=${value === mode}>${modeLabel(t, value)}</option>`)}
    </select>
  </label>
  ${mode === "mop" ? nothing : html`<label class="ms-field">${t("v4_queue_coverage", "Coverage")}
    <select class="ms-select" name="queue-coverage-setting" .value=${coverage ?? ""}
      @change=${(event: Event) => change({ coverage: ((event.currentTarget as HTMLSelectElement).value || null) as CoverageSetting | null })}>
      ${coverage ? nothing : html`<option value="" selected>${empty}</option>`}
      ${(["quick", "standard", "heavy_duty"] as const).map((value) => html`<option value=${value} ?selected=${value === coverage}>${coverageLabel(t, value)}</option>`)}
    </select>
  </label>`}
</div>${coverageHint(t, mode, coverage)}`;
