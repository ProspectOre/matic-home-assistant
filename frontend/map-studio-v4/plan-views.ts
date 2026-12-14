import { sensorRows } from "./plan-sensors";
import { moveAnnouncement, orderPicker } from "./plan-order";
import { roomModePatch, modeChangeNote } from "./room-mode";
import { LitElement, html, nothing } from "lit";
import type { PropertyValues } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { RovingFocusController } from "./roving-focus";
import { roomSmartStop, roomStopSummary } from "./room-smart-stop";
import { icon, iconChevronDown, iconChevronRight, iconNewArea, iconNoticeWarning } from "./icons";
import { iconDue, iconMoveDown, iconMoveUp, iconPlus } from "./workflow-icons";
import { shelfRow } from "./shelf-row";
import type { CadenceReason, CleaningMode, CoverageSetting, RoomCadencePolicy, PlanRoom, SavedArea, SavedPlan } from "./backend-contracts";
import { MAX_ROOM_SEQUENCE_SIZE, type Localize, type PlanDraftArea, type WorkspaceIntent, type WorkspaceState } from "./contracts";
import { COVERAGES, MODES, coverageLabel, modeLabel, scheduleBlock } from "./plan-cadence";
import { PLAN_VIEWS_TAG } from "./element-tags";
import { MenuController } from "./menu-controller";
import { WORKSPACE_INTENT_EVENT } from "./map-canvas";
import { canEditCoordinates, draftForPlan, hasStoppableWork, initialWorkspaceState } from "./state";
import { actionReason, PLAN_BLOCKERS, roomBlocker, selectPrimaryAction } from "./workflow-actions";
import { formatDuration, formatList, translate } from "./localize";
import {
  draftSteps, dueLines, formatNumber, fromSteps, planAreas, planRowLine2, roomsAndAreas, shortRoomList, withPlanAreas,
} from "./plan-copy";
import { scheduleLine, settingLabel } from "./plan-cadence";
import { homePinSummary, homePinSwitch, savedPlanAction } from "./home-shortcuts";
import { dailyLimitHeldRoomCopy, dailyLimitHeldSummaryCopy } from "./daily-limit-copy";
import { planViewStyles } from "./plan-view-styles";
import { zoneOverlapNotes } from "./zone-style";

// The Run view says what failed and puts Try again right below it; Run plan's
// own reason, shown here and on Home and Plans, says what it waits for.
const PREVIEW_FAILED = { reason: "Home Assistant couldn't check this plan's next run.", reasonKey: "v4_plan_preview_failed" };

/** A plan holds up to 100 custom areas, as many as rooms (`save_plan`). */
const MAX_PLAN_AREAS = MAX_ROOM_SEQUENCE_SIZE;

/** The saved schedule reasons that keep a room's run from starting. */
const BLOCKING: readonly CadenceReason[] = [
  "mop_progress_unverified", "coverage_progress_unverified", "cadence_progress_unverified", "identity_changed",
  "room_not_on_current_map", "shared_schedule_unavailable", "invalid_cadence_policy", "coverage_requires_vacuum",
];

/**
 * The plan picker and a plan's Run view. Their rows and copy
 * load with the workflow views, since only the plan workflows show them.
 */
export class MaticPlanViewsV4 extends LitElement {
  constructor() {
    super();
    new RovingFocusController(this, {
      container: () => this.renderRoot?.querySelector<HTMLElement>(".order .ms-segmented") ?? null,
      items: "[role='radio']",
      orientation: "both",
      selectOnMove: true,
    });
  }

  static override styles = planViewStyles;

  static override properties = {
    state: { attribute: false },
    localize: { attribute: false },
    _moved: { state: true },
    _roomQuery: { state: true },
  };

  /** The last move, said once in the polite region. */
  protected _moved = "";
  protected _roomQuery = "";
  /** The control a move or an area change was made from, focused again once the rows have moved. */
  #refocus: string | null = null;
  /** Restore a toggled interval only within this edit session. */
  readonly #choices = new Map<string, RoomCadencePolicy>();
  readonly #intervals = new Map<string, number>();
  /** The open room's "More for {room}" menu. */
  readonly #roomMenu = new MenuController(this, ".room-more", "> button");

  state: WorkspaceState = initialWorkspaceState();
  localize?: Localize;

  readonly #t = (key: string, fallback: string, placeholders?: Readonly<Record<string, string | number>>): string =>
    translate(this.localize, key, fallback, placeholders);

  #intent(intent: WorkspaceIntent): void {
    this.dispatchEvent(new CustomEvent(WORKSPACE_INTENT_EVENT, { detail: intent, bubbles: true, composed: true }));
  }

  #attention() {
    return html`<span class="ms-chip ms-chip--attention">${icon(iconNoticeWarning)}${this.#t("v4_needs_attention", "Needs attention")}</span>`;
  }

  #count(value: number): string {
    return formatNumber(this.state.locale, value);
  }

  #editGroup(id: string, title: string, summary: string, body: unknown, expanded?: string) {
    return html`<details class="edit-group" data-plan-edit-group=${id}>
      <summary><span>${title}</span><small><bdi dir="auto">${summary}</bdi>${expanded ? html`<bdi dir="auto">${expanded}</bdi>` : nothing}</small>${icon(iconChevronDown)}</summary>
      <div class="edit-group__body">${body}</div>
    </details>`;
  }

  #whenFinishedSummary(draft: WorkspaceState["planDraft"]): string {
    return draft.returnToBase
      ? this.#t("v4_return_dock_summary", "Back to the dock")
      : this.#t("v4_no_finish_rules", "No finish rules");
  }

  #rulesSummary(draft: WorkspaceState["planDraft"]): string {
    const rules = [
      ...(draft.rooms.length && draft.occupancyAware ? [this.#t("v4_plan_hold_occupied", "Skip occupied rooms")] : []),
      ...(draft.returnToBase
        ? [this.#whenFinishedSummary(draft)] : []),
    ];
    return rules.length
      ? rules.join(" · ")
      : this.#t("v4_plan_rules_none", "No rules set");
  }

  #smartStopSummary(plan: SavedPlan): string | null {
    return this.#smartStopSummaryFor(plan.rooms.filter((room) => room.smartStop).length,
      planAreas(plan).filter((area) => area.smartStop).length);
  }

  #smartStopSummaryFor(rooms: number, areas: number): string | null {
    if (!rooms && !areas) return null;
    const parts = [
      ...(rooms ? [rooms === 1 ? this.#t("v4_smart_stop_one_room", "1 room")
        : this.#t("v4_smart_stop_rooms", "{count} rooms", { count: this.#count(rooms) })] : []),
      ...(areas ? [areas === 1 ? this.#t("v4_smart_stop_one_area", "1 custom area")
        : this.#t("v4_smart_stop_areas", "{count} custom areas", { count: this.#count(areas) })] : []),
    ];
    return this.#t("v4_smart_stop_plan_summary", "Smart Stop in {entries}.", {
      entries: new Intl.ListFormat(this.state.locale, { type: "conjunction" }).format(parts),
    });
  }

  #roomSmartStop(room: PlanRoom): string | null {
    return room.smartStop
      ? roomStopSummary(this.#t, this.state.locale, room.smartStopThreshold ?? 50)
      : null;
  }

  #areaSmartStop(area: Pick<PlanDraftArea, "smartStop">): string | null {
    return area.smartStop ? this.#t("v4_smart_stop", "Smart Stop") : null;
  }

  #stepSmartStop(plan: SavedPlan, step: { readonly roomId: string } | { readonly areaId: string }): string | null {
    if ("roomId" in step) {
      const room = plan.rooms.find((candidate) => candidate.roomId === step.roomId);
      return room ? this.#roomSmartStop(room) : null;
    }
    return this.#areaSmartStop(planAreas(plan).find((candidate) => candidate.areaId === step.areaId) ?? { smartStop: false });
  }

  /** The tone lines under a row or a summary: the due work with the due glyph. */
  #lines(lines: readonly string[]) {
    return lines.length
      ? html`<span class="lines">${lines.map((line) => html`<span class="line">${icon(iconDue)}<span>${line}</span></span>`)}</span>`
      : nothing;
  }

  #planRow(plan: SavedPlan, isDefault: boolean, position: number) {
    const hint = this.#t("v4_plan_default_hint", "Home Assistant uses this plan when Run plan doesn't specify one.");
    const action = savedPlanAction(this.state, plan);
    const runAction = "label" in action && action.id === "run-plan" ? action : null;
    const runnable = Boolean(runAction?.enabled);
    const previewUnavailable = runAction?.reasonKey === "v4_reason_run_plan_preview";
    const line2 = previewUnavailable
      ? this.#t("v4_plan_preview_pending", "Next run unavailable")
      : planRowLine2(this.#t, this.state.locale, plan);
    const reason = plan.enabled && runAction && !runAction.enabled && runAction.reason
      ? actionReason(this.#t, runAction, false, (intent) => this.#intent(intent)) : null;
    const reasonId = `plan-run-reason-${position}`;
    return html`<li class="plan-list-item">
      <div class="plan-list-row">
      <button
        class="ms-row plan-open"
        type="button"
        data-plan-row=${plan.id}
        aria-describedby=${[isDefault && "default-hint", reason && reasonId].filter(Boolean).join(" ") || nothing}
        @click=${() => this.#intent({ type: "select-plan", planId: plan.id, edit: true })}
      >
        <span class="ms-row__body">
          <span class="ms-row__title"><bdi>${plan.name}</bdi>${isDefault
            ? html`<span class="ms-chip" title=${hint}>${this.#t("v4_plan_default", "Default")}</span>`
            : nothing}${plan.enabled ? nothing : html`<span class="ms-chip">${this.#t("v4_paused", "Paused")}</span>`}</span>
          <span class="ms-row__detail"><bdi dir="auto">${line2}</bdi></span>
        </span>
        ${runnable ? nothing : html`<span class="ms-row__trail">${icon(iconChevronRight, { directional: true })}</span>`}
      </button>
      ${runnable ? html`<button
        class="ms-btn ms-btn--primary plan-run"
        type="button"
        data-plan-run=${plan.id}
        aria-label=${this.#t("v4_action_run_plan_named", "Run plan {plan}", { plan: plan.name })}
        @click=${() => {
          if (runnable) this.dispatchEvent(new CustomEvent("matic-plan-run", {
            detail: { planId: plan.id }, bubbles: true, composed: true,
          }));
        }}
      >${this.#t("v4_run", "Run")}</button>` : nothing}
      </div>
      ${reason ? html`<small class=${previewUnavailable ? "ms-sr-only" : "plan-run-reason"} id=${reasonId}>${reason}</small>` : nothing}
      ${isDefault ? html`<span class="ms-sr-only" id="default-hint">${hint}</span>` : nothing}
    </li>`;
  }

  // Plans' root: the plans, then Custom areas.
  #picker() {
    const catalog = this.state.resources.plans.value;
    const create = this.#t("v4_create_plan", "Create a plan");
    const areas = html`<div class="ms-group areas-row">${shelfRow(() => this.#intent({ type: "open-workflow", workflow: "areas" }),
      this.#t("v4_custom_areas", "Custom areas"), iconNewArea, "areas")}</div>`;
    if (!catalog?.plans.length) {
      return html`<div class="ms-empty">
        <p>${this.#t("v4_no_plans_hint", "Create a plan to reuse your rooms, areas, and cleaning settings.")}</p>
        <button class="ms-btn ms-btn--primary" type="button" @click=${() => this.#intent({ type: "select-plan", planId: null })}>${create}</button>
      </div>${areas}`;
    }
    // The default plan first, then the catalog's order.
    const plans = [...catalog.plans].sort((a, b) => Number(b.id === catalog.selectedPlan) - Number(a.id === catalog.selectedPlan));
    return html`<ul class="ms-group">
      ${plans.map((plan, position) => this.#planRow(plan, plan.id === catalog.selectedPlan, position))}
      <li><button class="ms-row" type="button" @click=${() => this.#intent({ type: "select-plan", planId: null })}>
        <span class="ms-row__lead">${icon(iconPlus)}</span>
        <span class="ms-row__body"><span class="ms-row__title">${create}</span></span>
      </button></li>
    </ul>${areas}`;
  }

  #planChangeReason(): string {
    return this.state.planWriteBlock
      ? this.#t("v4_reason_plan_change_pending", "Waiting for Home Assistant to confirm the plan change.")
      : this.#t("v4_reason_plan_saving", "Waiting for Home Assistant to save the plan.");
  }

  /** Run's "Plan enabled" switch and why it is held. */
  #switchReason(): string | null {
    const state = this.state;
    if (state.pendingAction === "save-plan" || state.planWriteBlock) return this.#planChangeReason();
    if (state.pendingAction === "run-plan") return this.#t("v4_reason_run_plan_checking", "Waiting for Home Assistant to check the next run.");
    if (hasStoppableWork(state)) return this.#t("v4_reason_plan_switch_busy", "Can't change this until the robot finishes.");
    if (!state.host.connected || !state.host.robotConnected) {
      return this.#t("v4_reason_plan_switch_offline", "Waiting for Home Assistant to reach the robot again.");
    }
    return canEditCoordinates(state) ? null : this.#t("v4_reason_save_plan_map", "Waiting for the map to be ready.");
  }

  #switch() {
    const enabled = this.state.planDraft.enabled;
    const reason = this.#switchReason();
    return html`
      <label class="ms-switch-row">
        <span class="ms-row__body">
          <span id="enabled-label">${this.#t("v4_plan_can_run", "Plan enabled")}</span>
          <small class="ms-meta" id="enabled-hint">${this.#t("v4_plan_can_run_on", "Allow this plan to run here, in automations, and through Home Assistant actions.")}</small>
        </span>
        <button
          class="ms-switch"
          type="button"
          role="switch"
          aria-checked=${String(enabled)}
          aria-labelledby="enabled-label"
          aria-describedby=${reason ? "enabled-hint enabled-reason" : "enabled-hint"}
          aria-disabled=${reason ? "true" : nothing}
          @click=${() => { if (!reason) this.#intent({ type: "set-plan-enabled", enabled: !enabled }); }}
        ></button>
      </label>
      ${reason ? html`<p class="ms-meta" id="enabled-reason">${reason}</p>` : nothing}
    `;
  }

  /** One Run row: the position in Saved order, the name, its setting, and "Needs attention" on the blocking room. */
  #runRow(name: string, setting: string, position: number | null, options: { readonly part?: number; readonly blocked?: boolean; readonly problem?: string | null; readonly smartStop?: string | null } = {}) {
    return html`<li class="ms-row" ?data-break=${options.part !== undefined}>
      ${options.part === undefined ? nothing : html`<span class="ms-sr-only">${this.#t("v4_part_break", "Part {number} starts here; the robot may stop at the dock first", { number: this.#count(options.part) })}</span>`}
      ${position === null ? nothing : html`<span class="ms-chip ms-num" aria-hidden="true">${this.#count(position)}</span>`}
      <span class="ms-row__body">
        <span class="ms-row__title"><bdi>${name}</bdi></span>
        <span class="ms-row__detail">${setting}</span>
        ${options.smartStop ? html`<small data-smart-stop>${options.smartStop}</small>` : nothing}
        ${options.problem ? html`<small class="problem">${options.problem}</small>` : nothing}
        ${options.blocked ? this.#attention() : nothing}
      </span>
    </li>`;
  }

  /** The Run view. */
  #run() {
    const state = this.state;
    const draft = state.planDraft;
    const catalog = state.resources.plans.value;
    const plan = catalog?.plans.find((candidate) => candidate.id === draft.id);
    if (!catalog || !plan) return nothing;
    const preview = plan.nextRunPreview;
    const blocker = preview?.blocker ?? null;
    const paused = !draft.enabled;
    const ready = !paused && Boolean(preview && !blocker && /^[0-9a-f]{64}$/u.test(preview.previewToken ?? ""));
    const ordered = plan.runBehavior === "ordered";
    // The server preview orders every room and area; boundaries count both.
    const steps = ready && preview ? preview.steps : [];
    const areas = ready ? steps.filter((step) => "areaId" in step).length : planAreas(plan).length;
    const blockedRoom = !paused && blocker ? roomBlocker(state, plan)?.jump.roomId ?? null : null;
    // While a save is pending the preview is about to be read again, so it has no problem yet.
    const problem = paused || ready || blockedRoom || state.pendingAction === "save-plan"
      ? null
      : (blocker && PLAN_BLOCKERS[blocker]) || PREVIEW_FAILED;
    const count = ready ? steps.length - areas : plan.rooms.length;
    const seconds = ready ? plan.nextRunEstimateSeconds : null;
    const duration = seconds === null ? "" : formatDuration(state.locale, seconds);
    const rooms = count === 1
      ? this.#t("v4_plan_summary_rooms_one", "1 room")
      : this.#t("v4_plan_summary_rooms", "{count} rooms", { count: this.#count(count) });
    // A plan with a custom area has no estimate: the robot keeps no duration history for one.
    const summary = areas
      ? roomsAndAreas(this.#t, state.locale, count, areas)
      : seconds === null
        ? rooms
        : count === 1
          ? this.#t("v4_plan_summary_rooms_estimate_duration_one", "1 room · about {duration}", { duration })
          : this.#t("v4_plan_summary_rooms_estimate_duration", "{count} rooms · about {duration}", { count: this.#count(count), duration });
    const boundaries = ready && preview ? preview.missionBoundaries : [];
    const rows = ready
      ? steps.map((step, index) => {
        const part = boundaries.indexOf(index);
        return this.#runRow(step.name, settingLabel(this.#t, step), ordered ? index + 1 : null, {
          ...(part < 0 ? {} : { part: part + 2 }), smartStop: this.#stepSmartStop(plan, step),
        });
      })
      : withPlanAreas(plan, draftForPlan(plan).rooms.map((room) => {
        const name = catalog.rooms.find((candidate) => candidate.roomId === room.roomId)?.name;
        return this.#runRow(name ?? this.#missingRoomName(room.roomId), settingLabel(this.#t, room), null, {
          blocked: room.roomId === blockedRoom,
          problem: name === undefined ? this.#missingRoomProblem() : null,
          smartStop: this.#roomSmartStop(room),
        });
      }), (area) => this.#runRow(area.name, settingLabel(this.#t, area), null, {
        problem: problem && blocker === "area_map_changed" ? this.#areaProblem(area.areaId) : null,
        smartStop: this.#areaSmartStop(area),
      }));
    const smartStopSummary = this.#smartStopSummary(plan);
    const end = draft.returnToBase ? this.#t("v4_plan_summary_return", "Returns to the dock when finished") : null;
    return html`
      <p class="summary"><bdi dir="auto">${summary}</bdi></p>
      ${smartStopSummary ? html`<p class="ms-meta" data-smart-stop-summary>${smartStopSummary}</p>` : nothing}
      ${this.#lines(dueLines(this.#t, state.locale, steps))}
      <h3 class="ms-group-title" id="run-heading">${paused
        ? this.#t("v4_plan_rooms_heading", "In this plan")
        : state.resources.entry?.planRunning
          ? this.#t("v4_next_run_after_active", "After this run")
          : this.#t("v4_next_run_preview", "Next run")}</h3>
      ${!paused && preview?.heldRooms?.length ? html`<p class="ms-meta" data-held-rooms>${this.#t("v4_plan_held_rooms", "Skipped if still occupied at the start: {rooms}.", {
        rooms: formatList(state.locale, preview.heldRooms.map((room) => this.#t("v4_plan_held_room", "{room} ({sensor})", { room: room.name, sensor: room.sensor }))),
      })}</p>` : nothing}
      ${!paused && ready && preview?.missingRooms?.length ? html`<p class="ms-meta" data-missing-rooms>${this.#t("v4_plan_missing_rooms", "Not on the map, so this run skips: {rooms}. Edit the plan to update them.", {
        rooms: formatList(state.locale, preview.missingRooms.map((room) => room.name ?? this.#t("v4_plan_room_missing_name", "Room not on the map"))),
      })}</p>` : nothing}
      ${!paused && preview?.dailyLimitHeldRooms?.length ? html`<p class="ms-meta" data-daily-limit-held>${dailyLimitHeldSummaryCopy(
        formatList(state.locale, preview.dailyLimitHeldRooms.map((room) => dailyLimitHeldRoomCopy(
          room, this.#t, (value) => this.#count(value),
        ))),
        this.#t,
      )}</p>` : nothing}
      ${ready && !ordered ? html`<p class="ms-meta">${this.#t("v4_plan_rotation_settings", "Smart Order updates before each run. Rooms and areas that have waited longest go first.")}</p>` : nothing}
      ${boundaries.length ? html`<p class="ms-meta">${this.#t("v4_room_parts", "The robot cleans in {count} parts and may stop at the dock between parts.", {
        count: this.#count(boundaries.length + 1),
      })}</p>` : nothing}
      ${problem ? html`<p class="problem">${this.#t(problem.reasonKey, problem.reason)}</p>
        ${blocker === "area_map_changed"
          ? html`<button class="ms-btn ms-btn--secondary" type="button" @click=${() => this.#intent({ type: "open-workflow", workflow: "areas" })}>${this.#t("v4_your_areas", "Your areas")}</button>`
          : blocker === "room_missing"
            ? html`<button class="ms-btn ms-btn--secondary" type="button" @click=${() => this.#intent({ type: "set-plan-view", view: "edit", roomId: null })}>${this.#t("v4_edit", "Edit")}</button>`
            : html`<button class="ms-btn ms-btn--secondary" type="button" @click=${() => this.#intent({ type: "open-workflow", workflow: "plan" })}>${this.#t("v4_retry", "Try again")}</button>`}` : nothing}
      ${ready && ordered ? html`<ol class="ms-group" role="list" aria-labelledby="run-heading">${rows}</ol>` : html`<ul class="ms-group" role="list" aria-labelledby="run-heading">${rows}</ul>`}
      ${end ? html`<p class="ms-meta">${end}</p>` : nothing}
      <div class="plan-availability">${this.#switch()}</div>
    `;
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("state") && (this.state.workflow !== "plan" || this.state.planView !== "edit")) this._moved = "";
    // The menu belongs to the open room; it closes with it, and while a save holds Edit.
    const previous = changed.get("state") as WorkspaceState | undefined;
    if (previous && (previous.planDraft.id !== this.state.planDraft.id || previous.workflow !== this.state.workflow
      || this.state.planView !== "edit" || previous.generation !== this.state.generation
      || previous.selection.floorId !== this.state.selection.floorId || (this.state.resources.plans.value?.rooms.length ?? 0) < 8)) this._roomQuery = "";
    if (previous && (previous.expandedRoom !== this.state.expandedRoom || this.state.planView !== "edit" || this.state.dialog || this.#held())) this.#roomMenu.open = false;
    if (previous && (previous.planDraft.id !== this.state.planDraft.id || previous.workflow !== this.state.workflow || this.state.planView !== "edit")) { this.#intervals.clear(); this.#choices.clear(); }
  }

  // A keyed move re-inserts the row, which drops focus, so the arrow takes it
  // back once the moved draft arrives (not on the announcement's own render).
  // A custom area moving between lists keeps focus on its checkbox.
  protected override updated(changed: PropertyValues<this>): void {
    if (!changed.has("state")) return;
    const previous = changed.get("state") as WorkspaceState | undefined;
    if (this.state.planView === "edit" && this.state.expandedRoom !== null
      && (previous?.planView !== "edit" || previous.expandedRoom !== this.state.expandedRoom)) {
      const rooms = this.renderRoot.querySelector<HTMLDetailsElement>('[data-plan-edit-group="rooms"]');
      if (rooms) rooms.open = true;
      rooms?.querySelector(".edit-disclosure[aria-expanded=true]")?.closest(".ms-row")?.scrollIntoView({ block: "nearest" });
    }
    if (this.state.planView === "edit" && previous?.expandedRoom === this.state.expandedRoom
      && this.state.expandedRoom && this.state.planDraft.rooms.some(room => room.roomId === this.state.expandedRoom && room.smartStop)
      && !previous.planDraft.rooms.some(room => room.roomId === this.state.expandedRoom && room.smartStop)) {
      this.renderRoot.querySelector(".room-stop")?.closest(".ms-row")?.scrollIntoView({ block: "nearest" });
    }
    if (this.#refocus) {
      (this.renderRoot.querySelector<HTMLElement>(this.#refocus)
        ?? this.renderRoot.querySelector<HTMLElement>(".edit input[type=checkbox]"))?.focus();
      this.#refocus = null;
    }
  }

  /** The id of the shared reason while a save holds every Edit control, else null. */
  #held(): string | null {
    return this.state.pendingAction === "save-plan" || this.state.planWriteBlock ? "edit-held" : null;
  }

  #patch(patch: Partial<WorkspaceState["planDraft"]>): void {
    if (!this.#held()) this.#intent({ type: "patch-plan-draft", patch });
  }

  #patchRoom(index: number, patch: Partial<PlanRoom>): void {
    this.#patch({ rooms: this.state.planDraft.rooms.map((room, at) => at === index ? { ...room, ...patch } : room) });
  }

  #patchArea(areaId: string, patch: Partial<PlanDraftArea>): void {
    this.#patch({ areas: this.state.planDraft.areas.map((area) => area.areaId === areaId ? { ...area, ...patch } : area) });
  }

  /**
   * Ticks a saved custom area into the plan, last in the run, or unticks one.
   * An unticked area keeps its settings until Save, as a room does, so
   * ticking it again restores them.
   */
  #toggleArea(areaId: string, saved?: SavedArea): void {
    const draft = this.state.planDraft;
    const parked = draft.parkedAreas ?? [];
    const others = (list: readonly PlanDraftArea[]) => list.filter((area) => area.areaId !== areaId);
    const area = draft.areas.find((candidate) => candidate.areaId === areaId);
    if (this.#held()) return;
    if (area) {
      this.#refocus = `[data-area-add="${CSS.escape(areaId)}"]`;
      this.#patch({ areas: others(draft.areas), parkedAreas: [...others(parked), area] });
      return;
    }
    if (!saved || draft.areas.length >= MAX_PLAN_AREAS) return;
    const kept = parked.find((candidate) => candidate.areaId === areaId);
    this.#refocus = `[data-area-check="${CSS.escape(areaId)}"]`;
    this.#patch({
      areas: [...draft.areas, {
        areaId,
        name: saved.name,
        cleaningMode: kept?.cleaningMode ?? saved.cleaningMode,
        coverageSetting: kept?.coverageSetting ?? saved.coverageSetting,
        smartStop: kept?.smartStop ?? false,
        slot: draft.rooms.length,
      }],
      parkedAreas: others(parked),
    });
  }

  /**
   * One place earlier or later in the run, rooms and custom areas alike;
   * focus stays on the arrow and the move is said once.
   */
  #move(index: number, delta: number, moved: (position: string) => string, arrow: string): void {
    const draft = this.state.planDraft;
    const steps = draftSteps(draft);
    const next = index + delta;
    if (this.#held() || next < 0 || next >= steps.length) return;
    const [step] = steps.splice(index, 1);
    if (!step) return;
    steps.splice(next, 0, step);
    this.#refocus = `[data-move="${CSS.escape(arrow)}"]`;
    this._moved = moved(this.#count(next + 1));
    const { rooms, areas } = fromSteps(steps);
    this.#intent({ type: "patch-plan-draft", patch: draft.areas.length ? { rooms, areas } : { rooms } });
  }

  /** A form control's hold: aria-disabled and the shared reason while a save runs. */
  #gate(held: string | null) {
    return { disabled: held ? "true" : nothing, described: held ?? nothing };
  }

  /** A move arrow; `key` is the room's ID, or "area:" and the custom area's. */
  #arrow(key: string, index: number, name: string, delta: -1 | 1, end: boolean, held: string | null, area = false) {
    const id = `${key}:${delta < 0 ? "up" : "down"}`;
    const label = area
      ? delta < 0
        ? this.#t("v4_move_area_up", "Move {area} earlier", { area: name })
        : this.#t("v4_move_area_down", "Move {area} later", { area: name })
      : delta < 0
        ? this.#t("move_room_up", "Move {room} earlier", { room: name })
        : this.#t("move_room_down", "Move {room} later", { room: name });
    const at = area
      ? delta < 0
        ? this.#t("v4_area_already_first", "{area} is already first", { area: name })
        : this.#t("v4_area_already_last", "{area} is already last", { area: name })
      : delta < 0
        ? this.#t("v4_room_already_first", "{room} is already first", { room: name })
        : this.#t("v4_room_already_last", "{room} is already last", { room: name });
    const moved = moveAnnouncement(this.#t, name, Boolean(area));
    const reason = end ? `${id}-end` : held;
    return html`<button
        class="ms-btn ms-btn--icon"
        type="button"
        data-move=${id}
        aria-label=${label}
        title=${end ? at : label}
        aria-disabled=${end || held ? "true" : nothing}
        aria-describedby=${reason ?? nothing}
        @click=${() => { if (!end) this.#move(index, delta, moved, id); }}
      >${icon(delta < 0 ? iconMoveUp : iconMoveDown)}</button>
      ${end ? html`<span class="ms-sr-only" id=${`${id}-end`}>${at}</span>` : nothing}`;
  }

  /**
   * One Edit room row. `index` is the room's place
   * in the draft's rooms, `position` its place in the run with the plan's
   * custom areas, and `last` the run's last place.
   */
  #editRow(roomId: string, name: string, room: PlanRoom | null, index: number, position: number, last: number, ordered: boolean, atLimit: boolean, held: string | null, common: boolean) {
    const missing = room !== null && !this.state.resources.plans.value?.rooms.some((candidate) => candidate.roomId === roomId);
    // A removed room keeps its saved settings until it moves or leaves the plan.
    const open = room !== null && !missing && this.state.expandedRoom === roomId;
    const gate = this.#gate(held);
    const limited = room === null && atLimit;
    const schedule = room ? scheduleLine(this.#t, this.state.locale, room.cadence) : null;
    const scope = room?.cadence?.scope === "shared" ? this.#t("v4_count_shared_short", "Shared") : this.#t("v4_count_plan_short", "This plan only");
    const smartStop = room ? this.#roomSmartStop(room) : null;
    const blocked = room?.cadenceReasons?.some((reason) => BLOCKING.includes(reason));
    const relink = missing ? this.#relinkTarget(roomId) : null;
    const modeNote = open && room ? modeChangeNote(room, this.#t) : null;
    return html`<li class="ms-row" data-selected=${room ? "true" : nothing}>
      <label class="ms-check"><input
        type="checkbox"
        .checked=${room !== null}
        aria-label=${this.#t("v4_room_include_named", "Include {room}", { room: name })}
        aria-disabled=${held || limited ? "true" : nothing}
        aria-describedby=${held ?? (limited ? "room-limit" : nothing)}
        @click=${(event: Event) => { if (held || limited) event.preventDefault(); }}
        @change=${() => this.#intent({ type: "toggle-room", roomId })}
      >${room ? nothing : html`<span class="ms-row__body"><span class="ms-row__title"><bdi>${name}</bdi></span></span>`}</label>
      ${room && missing ? html`<span class="ms-row__body" data-room-missing-row=${roomId}>
          <span class="ms-row__title"><bdi>${name}</bdi></span>
          <span class="ms-row__detail">${settingLabel(this.#t, room)}</span>
          <small class="problem" data-room-missing>${this.#missingRoomProblem()}</small>
          ${schedule ? html`<small>${schedule} · ${scope}</small>` : nothing}
        </span>` : room ? html`<button
          class="edit-disclosure"
          type="button"
          data-room-disclosure=${roomId}
          aria-expanded=${String(open)}
          aria-label=${this.#t("v4_room_settings_named", "Settings for {room}", { room: name })}
          aria-disabled=${gate.disabled}
          aria-describedby=${gate.described}
          @click=${() => { if (!held) this.#intent({ type: "set-plan-view", view: "edit", roomId: open ? null : roomId }); }}
        >
          ${ordered ? html`<span class="ms-chip ms-num" aria-hidden="true">${this.#count(position + 1)}</span>` : nothing}
          <span class="ms-row__body">
            <span class="ms-row__title"><bdi>${name}</bdi></span>
            ${open || common ? nothing : html`<span class="ms-row__detail">${settingLabel(this.#t, room)}</span>`}
            ${!open && smartStop ? html`<small data-smart-stop>${smartStop}</small>` : nothing}
            ${!open && schedule ? html`<small>${schedule} · ${scope}</small>` : nothing}
            ${this.#zoneNotes("room", roomId)}
            ${blocked ? this.#attention() : nothing}
          </span>
          ${icon(iconChevronDown)}
        </button>` : nothing}
      ${room && ordered ? html`<span class="edit-moves">
        ${this.#arrow(roomId, position, name, -1, position === 0, held)}
        ${this.#arrow(roomId, position, name, 1, position === last, held)}
      </span>` : nothing}
      ${relink ? html`<div class="relink">
        <button class="ms-btn ms-btn--secondary" type="button" data-room-relink=${roomId}
          aria-disabled=${gate.disabled} aria-describedby=${gate.described}
          @click=${() => { if (!held) this.#intent({ type: "relink-room", roomId, toRoomId: relink.roomId }); }}
        >${this.#t("v4_plan_room_relink", "Use the new {room}", { room: relink.name })}</button>
        <small>${this.#t("v4_plan_room_relink_note", "Keeps its settings and schedule. Schedule progress starts over. If its occupancy sensor comes from an area, map the new room to that area in the vacuum's settings.")}</small>
      </div>` : nothing}
      ${open && room ? html`<div class="ms-row--expanded">
        <div class="ms-split room-mode">
          <label class="field ms-field">${this.#t("v4_cleaning_system", "Cleaning mode")}
            <select
              class="ms-select"
              aria-label=${this.#t("v4_room_cleaning_system_named", "Cleaning mode for {room}", { room: name })}
              aria-disabled=${gate.disabled}
              aria-describedby=${[held, modeNote ? "mode-reason" : null].filter(Boolean).join(" ") || nothing}
              .value=${room.cleaningMode}
              @change=${(event: Event) => {
                const select = event.currentTarget as HTMLSelectElement;
                if (held) select.value = room.cleaningMode;
                else this.#patchRoom(index, roomModePatch(room, select.value as CleaningMode));
              }}
            >${MODES.map((mode) => html`<option value=${mode} ?selected=${mode === room.cleaningMode}>${modeLabel(this.#t, mode)}</option>`)}</select>
          </label>
          ${room.cleaningMode === "mop" ? nothing : html`<label class="field ms-field">${this.#t("vacuum_coverage", "Vacuum coverage")}
            <select
              class="ms-select"
              aria-label=${this.#t("v4_room_vacuum_coverage_named", "Vacuum coverage for {room}", { room: name })}
              aria-disabled=${gate.disabled}
              aria-describedby=${gate.described}
              .value=${room.coverageSetting}
              @change=${(event: Event) => {
                const select = event.currentTarget as HTMLSelectElement;
                if (held) select.value = room.coverageSetting;
                else this.#patchRoom(index, { coverageSetting: select.value as CoverageSetting });
              }}
            >${COVERAGES.map((option) => html`<option value=${option} ?selected=${option === room.coverageSetting}>${coverageLabel(this.#t, option)}</option>`)}</select>
          </label>`}
        </div>
        ${modeNote ? html`<p class="schedule-note" id="mode-reason" role="status">${modeNote}</p>` : nothing}
        ${roomSmartStop(this.#t, this.state.locale, name, room, held, (patch) => this.#patchRoom(index, patch), "plan")}
        ${scheduleBlock({
          t: this.#t,
          state: this.state,
          intent: (intent) => this.#intent(intent),
          held,
          intervals: this.#intervals, choices: this.#choices,
          menu: this.#roomMenu,
        }, room, index, name)}
      </div>` : nothing}
    </li>`;
  }

  /** A run-end switch. */
  #endSwitch(id: string, label: string, hint: string | null, on: boolean, held: string | null, change: (on: boolean) => void, accessibleLabel?: string) {
    const described = [hint ? `${id}-hint` : "", held ?? ""].filter(Boolean).join(" ");
    return html`<label class="ms-switch-row">
      <span class="ms-row__body">
        <span id=${`${id}-label`}>${label}</span>
        ${hint ? html`<small class="ms-meta" id=${`${id}-hint`}>${hint}</small>` : nothing}
      </span>
      <button
        class="ms-switch"
        type="button"
        role="switch"
        aria-checked=${String(on)}
        aria-labelledby=${accessibleLabel ? nothing : `${id}-label`}
        aria-label=${accessibleLabel ?? nothing}
        aria-describedby=${described || nothing}
        aria-disabled=${held ? "true" : nothing}
        @click=${() => { if (!held) change(!on); }}
      ></button>
    </label>`;
  }

  #zoneNotes(kind: "room" | "area", id: string) {
    return zoneOverlapNotes(this.state.resources.areas.value?.zones ?? [],
      (zone) => (kind === "room" ? zone.roomIds : zone.areaIds).includes(id), this.#t)
      .map((note) => html`<small data-zone-overlap>${note}</small>`);
  }

  /** A saved room the robot's map no longer has: a map edit removed it or gave it a new ID. */
  #missingRoomName(roomId?: string): string {
    const known = this.#missingRooms().find((room) => room.roomId === roomId)?.name;
    return known ?? this.#t("v4_plan_room_missing_name", "Room not on the map");
  }

  /** The removed rooms the open plan's preview names, with any same-name room now on the map. */
  #missingRooms() {
    const catalog = this.state.resources.plans.value;
    const id = this.state.planDraft.id ?? this.state.selection.planId;
    return catalog?.plans.find((plan) => plan.id === id)?.nextRunPreview?.missingRooms ?? [];
  }

  /** The room on the map a removed plan room can move to, unless the draft already holds it. */
  #relinkTarget(roomId: string): { readonly roomId: string; readonly name: string } | null {
    const target = this.#missingRooms().find((room) => room.roomId === roomId)?.matchRoomId;
    const draft = this.state.planDraft.rooms;
    const room = this.state.resources.plans.value?.rooms.find((candidate) => candidate.roomId === target);
    return room && !draft.some((candidate) => candidate.roomId === room.roomId) ? { roomId: room.roomId, name: room.name } : null;
  }

  #missingRoomProblem(): string {
    return this.#t("v4_plan_room_missing", "Removed or renumbered in the Matic app · Runs skip it");
  }

  /**
   * What a custom area in the plan needs before it can clean, as Your areas
   * says it: a check after the map changed or a redraw; one the saved areas
   * don't hold is taken out. Null while the saved areas are unknown.
   */
  #areaProblem(areaId: string): string | null {
    const known = this.state.resources.areas.value?.areas;
    const area = known?.find((candidate) => candidate.id === areaId);
    if (!known || area?.status === "current") return null;
    return !area
      ? this.#t("v4_plan_area_missing", "Not found · Remove it from this plan")
      : area.canRebind || area.status === "review"
        ? this.#t("v4_area_row_check", "Map changed · Check it before cleaning")
        : this.#t("v4_area_row_redraw", "Redraw it before cleaning");
  }

  /**
   * One custom area in Edit's run list: as a room row, with its cleaning mode
   * and vacuum coverage and no room schedule, since an area runs every time.
   */
  #areaRow(area: PlanDraftArea, position: number, last: number, ordered: boolean, held: string | null) {
    const key = `area:${area.areaId}`;
    const name = this.state.resources.areas.value?.areas.find((candidate) => candidate.id === area.areaId)?.name ?? area.name;
    const open = this.state.expandedRoom === key;
    const gate = this.#gate(held);
    const problem = this.#areaProblem(area.areaId);
    const smartStop = this.#areaSmartStop(area);
    const problemId = `${key}-problem`;
    const described = [held, problem ? problemId : null].filter(Boolean).join(" ") || nothing;
    return html`<li class="ms-row" data-selected="true" data-plan-area=${area.areaId}>
      <label class="ms-check"><input
        type="checkbox"
        data-area-check=${area.areaId}
        .checked=${true}
        aria-label=${this.#t("v4_area_include_named", "Include {area}", { area: name })}
        aria-disabled=${gate.disabled}
        aria-describedby=${gate.described}
        @click=${(event: Event) => { if (held) event.preventDefault(); }}
        @change=${() => this.#toggleArea(area.areaId)}
      ></label>
      <button
        class="edit-disclosure"
        type="button"
        data-room-disclosure=${key}
        aria-expanded=${String(open)}
        aria-label=${this.#t("v4_area_settings_named", "Settings for {area}", { area: name })}
        aria-disabled=${gate.disabled}
        aria-describedby=${described}
        @click=${() => { if (!held) this.#intent({ type: "set-plan-view", view: "edit", roomId: open ? null : key }); }}
      >
        ${ordered ? html`<span class="ms-chip ms-num" aria-hidden="true">${this.#count(position + 1)}</span>` : nothing}
        <span class="ms-row__body">
          <span class="ms-row__title"><bdi>${name}</bdi></span>
          <span class="ms-row__detail">${settingLabel(this.#t, area)}</span>
          ${smartStop ? html`<small data-smart-stop>${smartStop}</small>` : nothing}
          <small>${this.#t("v4_plan_area_every_run", "Custom area · Every run")}</small>
          ${problem ? html`${this.#attention()}
            <small id=${problemId}>${problem}</small>` : nothing}
          ${this.#zoneNotes("area", area.areaId)}
        </span>
        ${icon(iconChevronDown)}
      </button>
      ${ordered ? html`<span class="edit-moves">
        ${this.#arrow(key, position, name, -1, position === 0, held, true)}
        ${this.#arrow(key, position, name, 1, position === last, held, true)}
      </span>` : nothing}
      ${open ? html`<div class="ms-row--expanded">
        <div class="ms-split room-mode">
          <label class="field ms-field">${this.#t("v4_cleaning_system", "Cleaning mode")}
            <select
              class="ms-select"
              aria-label=${this.#t("v4_area_cleaning_mode_named", "Cleaning mode for {area}", { area: name })}
              aria-disabled=${gate.disabled}
              aria-describedby=${gate.described}
              .value=${area.cleaningMode}
              @change=${(event: Event) => {
                const select = event.currentTarget as HTMLSelectElement;
                if (held) select.value = area.cleaningMode;
                else this.#patchArea(area.areaId, { cleaningMode: select.value as CleaningMode });
              }}
            >${MODES.map((mode) => html`<option value=${mode} ?selected=${mode === area.cleaningMode}>${modeLabel(this.#t, mode)}</option>`)}</select>
          </label>
          ${area.cleaningMode === "mop" ? nothing : html`<label class="field ms-field">${this.#t("vacuum_coverage", "Vacuum coverage")}
            <select
              class="ms-select"
              aria-label=${this.#t("v4_area_vacuum_coverage_named", "Vacuum coverage for {area}", { area: name })}
              aria-disabled=${gate.disabled}
              aria-describedby=${gate.described}
              .value=${area.coverageSetting}
              @change=${(event: Event) => {
                const select = event.currentTarget as HTMLSelectElement;
                if (held) select.value = area.coverageSetting;
                else this.#patchArea(area.areaId, { coverageSetting: select.value as CoverageSetting });
              }}
            >${COVERAGES.map((option) => html`<option value=${option} ?selected=${option === area.coverageSetting}>${coverageLabel(this.#t, option)}</option>`)}</select>
          </label>`}
        </div>
        ${this.#endSwitch(`smart-stop-area-${position}`, this.#t("v4_smart_stop", "Smart Stop"),
          this.#t("v4_smart_stop_area_hint", "Finish this area before docking."), area.smartStop, held,
          (on) => this.#patchArea(area.areaId, { smartStop: on }),
          this.#t("v4_smart_stop_for_area", "Smart Stop for {area}", { area: name }))}
      </div>` : nothing}
    </li>`;
  }

  /**
   * Edit's Custom areas: the saved areas on this map that are ready to clean
   * and not in the plan yet. Ticking one adds it last in the run; it then
   * moves to the run list above, where it is ordered and set like a room.
   */
  #areaChoices(held: string | null) {
    const draft = this.state.planDraft;
    const known = this.state.resources.areas.value?.areas;
    if (!known?.length && !draft.areas.length) return nothing;
    const choices = (known ?? []).filter((area) => area.status === "current"
      && !draft.areas.some((candidate) => candidate.areaId === area.id));
    const atLimit = draft.areas.length >= MAX_PLAN_AREAS;
    return html`
      <h3 class="ms-group-title" id="edit-areas">${this.#t("v4_plan_areas_heading", "Custom areas")}</h3>
      <p class="ms-meta">${choices.length
        ? this.#t("v4_plan_areas_add_hint", "Choose a custom area to clean it every time this plan runs.")
        : this.#t("v4_plan_areas_none", "No other custom areas are ready to add. Draw or redraw one in Your areas.")}</p>
      ${atLimit ? html`<p class="ms-meta" id="area-limit">${this.#t("v4_plan_area_limit", "Can't add more custom areas until you remove one; a plan holds up to {limit}.", {
        limit: this.#count(MAX_PLAN_AREAS),
      })}</p>` : nothing}
      ${choices.length ? html`<ul class="ms-group" role="list" aria-labelledby="edit-areas">
        ${repeat(choices, (area) => area.id, (area) => html`<li class="ms-row">
          <label class="ms-check"><input
            type="checkbox"
            data-area-add=${area.id}
            .checked=${false}
            aria-label=${this.#t("v4_area_include_named", "Include {area}", { area: area.name })}
            aria-disabled=${held || atLimit ? "true" : nothing}
            aria-describedby=${held ?? (atLimit ? "area-limit" : nothing)}
            @click=${(event: Event) => { if (held || atLimit) event.preventDefault(); }}
            @change=${() => this.#toggleArea(area.id, area)}
          ><span class="ms-row__body">
            <span class="ms-row__title"><bdi>${area.name}</bdi></span>
            <span class="ms-row__detail">${settingLabel(this.#t, area)}</span>
          </span></label>
        </li>`)}
      </ul>` : nothing}
    `;
  }

  /** The Edit view. */
  #editorPreview() {
    const { planDraft } = this.state;
    if (planDraft.dirty) return nothing;
    const action = selectPrimaryAction({ ...this.state, planView: "run" });
    const problem = planDraft.enabled && "label" in action && action.id === "run-plan"
      && !action.enabled && action.reason && action.reasonKey
      ? this.#t(action.reasonKey, action.reason) : null;
    return html`<button type="button" class="ms-row" data-plan-preview
      @click=${() => this.#intent({ type: "set-plan-view", view: "run" })}>
      <span class="ms-row__body">
        ${planDraft.enabled ? this.#t("v4_next_run_preview", "Next run") : this.#t("v4_plan_rooms_heading", "In this plan")}
        ${problem ? html`<small class="ms-row__detail">${problem}</small>` : nothing}
      </span>
      ${icon(iconChevronRight, { directional: true })}
    </button>`;
  }

  #edit() {
    const state = this.state;
    const draft = state.planDraft;
    const catalog = state.resources.plans.value;
    if (!catalog) return nothing;
    const held = this.#held();
    const gate = this.#gate(held);
    const ordered = draft.runBehavior === "ordered";
    const atLimit = draft.rooms.length >= MAX_ROOM_SEQUENCE_SIZE;
    const nameOf = (roomId: string): string => catalog.rooms.find((room) => room.roomId === roomId)?.name ?? this.#missingRoomName(roomId);
    // The run in order, rooms and custom areas, then the rooms left out.
    const steps = draftSteps(draft);
    const last = steps.length - 1;
    const rows = [
      ...steps.map(({ room, area }, position) => room
        ? { key: room.roomId, room, area, index: draft.rooms.indexOf(room), position }
        : { key: `area:${area.areaId}`, room: null, area, index: -1, position }),
      ...catalog.rooms
        .filter((room) => !draft.rooms.some((candidate) => candidate.roomId === room.roomId))
        .map((room) => ({ key: room.roomId, room: null, area: undefined, index: -1, position: -1 })),
    ];
    const areas = draft.areas.length;
    const roomSummary = state.planOrigin === "rooms" && !draft.id && !areas && draft.rooms.length
      ? shortRoomList(this.#t, state.locale, draft.rooms.map((room) => nameOf(room.roomId)))
      : draft.rooms.length || areas
      ? roomsAndAreas(this.#t, state.locale, draft.rooms.length, areas)
      : this.#t("v4_plan_rooms_empty_summary", "No rooms or custom areas selected");
    const needsAttention = draft.areas.some((area) => state.resources.areas.value?.areas
      .some((candidate) => candidate.id === area.areaId && candidate.status !== "current"));
    const scheduledRooms = draft.rooms.filter((room) => scheduleLine(this.#t, state.locale, room.cadence)).length;
    const roomsSummary = [
      roomSummary,
      needsAttention ? this.#t("v4_needs_attention", "Needs attention") : null,
      scheduledRooms === 1 ? this.#t("v4_plan_rule_schedules_one", "1 scheduled room")
        : scheduledRooms ? this.#t("v4_plan_rule_schedules", "{count} scheduled rooms", { count: this.#count(scheduledRooms) }) : null,
      this.#smartStopSummaryFor(draft.rooms.filter((room) => room.smartStop).length,
        draft.areas.filter((area) => area.smartStop).length),
    ].filter(Boolean).join(" · ");
    const orderSummary = ordered
      ? this.#t("plan_ordered", "Saved order")
      : this.#t("plan_intelligent", "Smart Order");
    const finishedSummary = this.#whenFinishedSummary(draft);
    const roomsLabel = areas
      ? this.#t("v4_plan_steps_heading", "Rooms and custom areas")
      : this.#t("v4_rooms_heading", "Rooms");
    const order = (value: "intelligent" | "ordered", label: string) => html`<button
      class="ms-btn"
      type="button"
      role="radio"
      aria-checked=${String(draft.runBehavior === value)}
      aria-disabled=${gate.disabled}
      aria-describedby=${gate.described}
      @click=${() => this.#patch({ runBehavior: value })}
    >${label}</button>`;
    const first = draft.rooms[0];
    const common = !areas && first !== undefined && draft.rooms.length > 1 && draft.rooms.every(room =>
      room.cleaningMode === first.cleaningMode && (first.cleaningMode === "mop" || room.coverageSetting === first.coverageSetting));
    const query = this._roomQuery.trim().toLocaleLowerCase(state.locale);
    const visible = query ? rows.filter(row => !row.area && nameOf(row.key).toLocaleLowerCase(state.locale).includes(query)) : rows;
    const selectedSummary = query
      ? this.#t("v4_selected_rooms_count", "Selected ({count})", { count: this.#count(draft.rooms.length) })
      : roomsAndAreas(this.#t, state.locale, draft.rooms.length, 0);
    const search = this.#t("v4_search_rooms", "Find a room");
    const roomsGroup = this.#editGroup("rooms", roomsLabel, roomsSummary, html`
      <h3 class="ms-sr-only" id="edit-rooms">${roomsLabel}</h3>
      ${atLimit ? html`<p class="ms-meta" id="room-limit">${this.#t("v4_plan_room_limit", "Can't add more rooms until you remove one; a plan holds up to {limit}.", {
        limit: this.#count(MAX_ROOM_SEQUENCE_SIZE),
      })}</p>` : nothing}
      ${catalog.rooms.length < 8 ? nothing : html`<label class="ms-field plan-room-search">
        <input type="search" aria-label=${search} placeholder=${search} .value=${this._roomQuery}
          @input=${(event: Event) => { this._roomQuery = (event.currentTarget as HTMLInputElement).value; }}
          @keydown=${(event: KeyboardEvent) => {
            if (event.key !== "Escape" || !this._roomQuery) return;
            event.preventDefault();
            event.stopPropagation();
            this._roomQuery = "";
          }}>
      </label>`}
      ${query && !visible.length ? html`<span class="ms-meta" role="status">${this.#t("v4_room_search_empty", "No matching rooms")}</span>` : nothing}
      <ul class="ms-group" role="list" aria-labelledby="edit-rooms">
        ${repeat(visible, (row) => row.key, (row) => row.area
          ? this.#areaRow(row.area, row.position, last, ordered, held)
          : this.#editRow(row.key, nameOf(row.key), row.room, row.index, row.position, last, ordered && !query, atLimit, held, common))}
      </ul>
      ${query ? nothing : this.#areaChoices(held)}
    `, common ? [selectedSummary, settingLabel(this.#t, first)].join(" · ") : query ? selectedSummary : undefined);
    const orderGroup = this.#editGroup("cleaning-order", this.#t("plan_run_behavior", "Cleaning order"), orderSummary, html`
      <div class="order">
        <span class="ms-sr-only" id="order-label">${this.#t("plan_run_behavior", "Cleaning order")}</span>
        <div class="ms-cluster ms-segmented" role="radiogroup" aria-labelledby="order-label" aria-describedby="order-hint">
          ${order("intelligent", this.#t("plan_intelligent", "Smart Order"))}
          ${order("ordered", this.#t("plan_ordered", "Saved order"))}
        </div>
        <p class="ms-meta" id="order-hint">${ordered
          ? last > 0 ? this.#t("v4_plan_order_ordered_hint", "Drag to reorder or tap a row to choose a position.")
            : this.#t("v4_plan_order_short_hint", "Add at least two rooms or areas to change the order.")
          : areas ? this.#t("v4_plan_areas_rotation_hint", "Each run starts with the rooms and areas that have waited longest.")
            : this.#t("v4_plan_order_intelligent_hint", "Each run starts with the rooms that have waited longest.")}</p>
        ${ordered && last > 0 ? orderPicker(rows.slice(0, steps.length).map(({ key, area }) => ({
          key, area: Boolean(area), name: area ? state.resources.areas.value?.areas.find(a => a.id === area.areaId)?.name ?? area.name : nameOf(key),
        })), this.#t, state.locale, Boolean(held), this.#move.bind(this)) : nothing}
      </div>
    `);
    const rulesGroup = this.#editGroup("rules", this.#t("v4_plan_rules_heading", "Rules"), this.#rulesSummary(draft), html`
      ${draft.rooms.length ? this.#endSwitch("hold-occupied", this.#t("v4_plan_hold_occupied", "Skip occupied rooms"),
        draft.occupancyAware ? this.#t("v4_plan_skip_sensor_hint", "Home Assistant checks once at the start. It skips a room only if a sensor detects someone.")
          : this.#t("v4_plan_hold_occupied_hint", "Home Assistant checks room sensors once, when the run starts."),
        draft.occupancyAware, held, (on) => this.#patch({ occupancyAware: on })) : nothing}
      ${sensorRows(draft, catalog.occupancyChoices, nameOf, this.#t, state.locale, Boolean(held), occupancySensors => this.#patch({ occupancySensors }))}
      <details class="edit-group__nested" data-plan-edit-group="when-finished">
        <summary><span>${this.#t("v4_when_finished", "When finished")}</span><small>${finishedSummary}</small>${icon(iconChevronDown)}</summary>
        <div class="edit-group__body">
          ${this.#endSwitch("return-dock", this.#t("v4_plan_return_to_dock", "Return to the dock when finished"), null, draft.returnToBase, held,
            (on) => this.#patch({ returnToBase: on }))}
        </div>
      </details>
    `);
    const homeGroup = draft.id !== null && state.homePins.status !== "unavailable"
      ? this.#editGroup("on-home", this.#t("v4_plan_on_home_heading", "On Home"), homePinSummary(this.#t, state.homePins, draft.id),
        homePinSwitch(this.#t, state, { kind: "plan", id: draft.id }, (intent) => this.#intent(intent)))
      : nothing;
    return html`<div class="edit">
      <span class="ms-sr-only" role="status">${this._moved}</span>
      ${held ? html`<p class="ms-meta" id="edit-held">${this.#planChangeReason()}</p>` : nothing}
      <label class="field ms-field">${this.#t("plan_name", "Plan name")}
        <input
          maxlength="128"
          placeholder=${draft.id ? nothing : this.#t("v4_plan_name_example", "e.g. Morning clean")}
          enterkeyhint="done"
          autocomplete="off"
          ?readonly=${Boolean(held)}
          aria-disabled=${gate.disabled}
          aria-describedby=${gate.described}
          .value=${draft.name}
          @input=${(event: Event) => this.#patch({ name: (event.currentTarget as HTMLInputElement).value })}
        >
      </label>
      ${state.directPlanEdit && draft.id !== null ? html`
        ${this.#endSwitch("edit-enabled", this.#t("v4_plan_can_run", "Plan enabled"), null,
          draft.enabled, held, (enabled) => this.#patch({ enabled }))}
        ${this.#editorPreview()}
      ` : nothing}
      ${roomsGroup}
      ${orderGroup}
      ${rulesGroup}
      ${homeGroup}
    </div>`;
  }

  protected override render() {
    const { workflow, planView } = this.state;
    return workflow === "plans" ? this.#picker() : workflow !== "plan" ? nothing : planView === "run" ? this.#run() : this.#edit();
  }
}

if (!customElements.get(PLAN_VIEWS_TAG)) customElements.define(PLAN_VIEWS_TAG, MaticPlanViewsV4);
