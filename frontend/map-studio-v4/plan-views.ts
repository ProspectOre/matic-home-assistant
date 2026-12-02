import { LitElement, css, html, nothing } from "lit";
import type { PropertyValues } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { controls } from "./controls";
import { formControls } from "./form-controls";
import { listStyles } from "./list-styles";
import { RovingFocusController } from "./roving-focus";
import { mopControl } from "./mop-control";
import { icon, iconChevronRight, iconDue, iconMoveDown, iconMoveUp, iconNewArea, iconNoticeWarning, iconPlus } from "./icons";
import { shelfRow } from "./shelf-row";
import { base, tokens } from "./tokens";
import type { CadenceReason, CleaningMode, CoverageSetting, PlanRoom, SavedArea, SavedPlan } from "./backend-contracts";
import { MAX_ROOM_SEQUENCE_SIZE, type Localize, type PlanDraftArea, type WorkspaceIntent, type WorkspaceState } from "./contracts";
import { COVERAGES, MODES, coverageLabel, modeLabel, scheduleBlock } from "./plan-cadence";
import { stepperStyles } from "./stepper";
import { PLAN_VIEWS_TAG } from "./element-tags";
import { MenuController } from "./menu-controller";
import { WORKSPACE_INTENT_EVENT } from "./map-canvas";
import { canEditCoordinates, draftForPlan, hasStoppableWork, initialWorkspaceState } from "./state";
import { actionReason, PLAN_BLOCKERS, PLAN_PREVIEW, roomBlocker, selectPrimaryAction } from "./workflow-actions";
import { formatDuration, formatList, translate } from "./localize";
import {
  draftSteps, dueLines, formatNumber, fromSteps, planAreas, planRowLine2, planRowLine3, roomsAndAreas, withPlanAreas,
} from "./plan-copy";
import { scheduleLine, settingLabel } from "./plan-cadence";
import { homePinSwitch } from "./home-shortcuts";
import { dailyLimitHeldRoomCopy, dailyLimitHeldSummaryCopy } from "./daily-limit-copy";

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

  static override styles = [tokens, base, controls, formControls, listStyles, stepperStyles, css`
:host { display: block; }
.ms-chip--attention { gap: var(--ms-space-1); background: color-mix(in srgb, var(--ms-warning) 14%, var(--ms-surface-sunken)); }
.ms-chip--attention .ms-icon { inline-size: 1rem; block-size: 1rem; color: var(--ms-warning); }
/* Line 3 keeps the text colour; the glyph carries the tone. */
.lines { display: grid; gap: 0.125rem; margin: 0; color: var(--ms-text); font: var(--ms-t-meta); }
.line { display: flex; gap: var(--ms-space-1); align-items: flex-start; margin: 0; color: var(--ms-text); }
.line .ms-icon { inline-size: 1rem; block-size: 1rem; color: var(--ms-resolved-indicator, var(--ms-accent)); }
.line[data-tone="warning"] .ms-icon { color: var(--ms-warning); }
.summary { margin: 0 0 var(--ms-space-2); color: var(--ms-text-quiet); font: var(--ms-t-body); }
.plan-list-row { display: flex; gap: var(--ms-space-2); align-items: center; min-inline-size: 0; padding: var(--ms-space-1) var(--ms-space-2) var(--ms-space-1) var(--ms-space-4); }
.plan-list-row > .plan-open { flex: 1; min-inline-size: 0; padding-inline: 0; }
.plan-list-row > .plan-run { flex: none; min-inline-size: var(--ms-control); min-block-size: var(--ms-control); padding-inline: var(--ms-space-2); }
.plan-run-reason { display: block; margin: 0 var(--ms-space-4) var(--ms-space-2); color: var(--ms-text-quiet); font: var(--ms-t-meta); }
.problem { margin: 0 0 var(--ms-space-2); padding: var(--ms-space-3); border-radius: var(--ms-radius-md); background: color-mix(in srgb, var(--ms-danger) 12%, var(--ms-surface-card)); font: var(--ms-t-meta); }
.areas-row { margin-block-start: var(--ms-space-3); }
/* Edit. */
.edit { display: grid; gap: var(--ms-space-3); }
.edit-group { min-inline-size: 0; }
.edit-group > summary { display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--ms-space-1) var(--ms-space-2); align-items: center; min-block-size: var(--ms-control); padding: var(--ms-space-1) var(--ms-space-2); border-radius: var(--ms-radius-sm); color: var(--ms-text); font-weight: var(--ms-w-medium); cursor: pointer; }
.edit-group > summary:focus-visible { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: 2px; }
.edit-group > summary small { min-inline-size: 0; color: var(--ms-text-quiet); font: var(--ms-t-meta); font-weight: 400; text-align: end; }
.edit-group__body { display: grid; gap: var(--ms-space-3); padding-block-start: var(--ms-space-2); }
.edit-group__body > .order { display: grid; gap: var(--ms-space-1); margin: 0; padding: 0; border: 0; font: var(--ms-t-meta); }
.edit-group__body > .ms-group-title { margin-block: 0; }
.edit-group__body > .edit-group__nested { padding-block-start: var(--ms-space-2); border-block-start: 1px solid var(--ms-line); }
.edit-group__nested > summary { display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--ms-space-1) var(--ms-space-2); align-items: center; min-block-size: var(--ms-control); font-weight: var(--ms-w-medium); cursor: pointer; }
.edit-group__nested > summary:focus-visible { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: 2px; }
.edit-disclosure { flex: 1; display: flex; gap: var(--ms-space-2); align-items: center; min-inline-size: 0; min-block-size: var(--ms-control); padding: var(--ms-space-2) var(--ms-space-1); border: 0; border-radius: var(--ms-radius-sm); color: inherit; background: transparent; font: inherit; text-align: start; cursor: pointer; }
.edit-disclosure:focus-visible { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: -2px; }
.edit-disclosure > .ms-icon { flex: none; transition: rotate var(--ms-d1) var(--ms-ease-out); }
.edit-disclosure[aria-expanded="true"] > .ms-icon { rotate: 90deg; }
.edit-disclosure:dir(rtl) > .ms-icon { scale: -1 1; }
/* scale applies before rotate, so the mirrored chevron turns the other way to point down. */
.edit-disclosure[aria-expanded="true"]:dir(rtl) > .ms-icon { rotate: -90deg; }
.edit-moves { display: flex; }
.relink { display: grid; flex: 1 0 100%; gap: var(--ms-space-1); padding-block-end: var(--ms-space-3); padding-inline-start: var(--ms-space-4); justify-items: start; }
.run-end { display: grid; gap: var(--ms-space-2); }
.run-end > summary { display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--ms-space-2); align-items: center; min-block-size: var(--ms-control); font-weight: var(--ms-w-medium); cursor: pointer; }
.threshold { display: grid; gap: var(--ms-space-1); font: var(--ms-t-body); }
.threshold input { inline-size: 100%; min-block-size: var(--ms-control); accent-color: var(--ms-resolved-indicator, var(--ms-accent)); }
/* The Schedule block: the room card is its only border; groups are separated
   by space and a heading. */
.schedule { display: grid; gap: var(--ms-space-3); min-inline-size: 0; margin-block-start: var(--ms-space-2); }
.schedule-head { display: flex; align-items: center; gap: var(--ms-space-2); }
.schedule-head h3 { flex: 1; margin: 0; font: var(--ms-t-body); font-weight: var(--ms-w-medium); }
/* Each row is a label line, a control line and a status line. */
.sched-body { display: grid; gap: var(--ms-space-1); justify-items: start; min-inline-size: 0; }
/* Row 2's level select (9 rem) leads and the stepper (170 px) follows on the
   same line when the content is at least 326 px wide, else it wraps below. */
.sched-controls { display: flex; flex-wrap: wrap; gap: var(--ms-space-3); align-items: center; }
.sched-level { flex: none; inline-size: 9rem; block-size: var(--ms-control); font: var(--ms-t-body); }
/* Reasons keep the text colour; the glyph carries the tone. */
.sched-reason { display: flex; gap: var(--ms-space-1); align-items: flex-start; color: var(--ms-text); }
.sched-reason .ms-icon { flex: none; inline-size: 1rem; block-size: 1rem; color: var(--ms-warning); }
.sched-off { justify-self: start; }
/* "More for {room}": the plan tools' menu, anchored to the heading's end. */
.room-more { position: relative; }
.room-more .menu { position: absolute; z-index: 18; inset-block-start: calc(100% + var(--ms-space-1)); inset-inline-end: 0; display: grid; min-inline-size: 14rem; padding: var(--ms-space-1); }
.room-more .menu .ms-row { justify-content: flex-start; inline-size: 100%; }
.room-more__reason { padding: var(--ms-space-1) var(--ms-space-3); }
.ms-row--danger { color: var(--ms-resolved-danger-text, var(--ms-danger)); }
.room-more-divider { block-size: 1px; margin: var(--ms-space-1) var(--ms-space-2); background: var(--ms-line); }
/* Advanced: a 44 px disclosure with the ms-* chevron, opened without animation. */
.advanced > summary { display: flex; gap: var(--ms-space-2); align-items: center; min-block-size: var(--ms-control); font-weight: var(--ms-w-medium); list-style: none; cursor: pointer; }
.advanced > summary::-webkit-details-marker { display: none; }
.advanced > summary .ms-icon { inline-size: 1.25rem; block-size: 1.25rem; }
.advanced[open] > summary .ms-icon { rotate: 90deg; }
.advanced > summary:dir(rtl) .ms-icon { scale: -1 1; }
.advanced[open] > summary:dir(rtl) .ms-icon { rotate: -90deg; }
.advanced > summary:focus-visible { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: 2px; border-radius: var(--ms-radius-xs); }
.scope { display: grid; margin: 0 0 var(--ms-space-2); padding: 0; border: 0; }
.scope legend { padding: 0; font: var(--ms-t-meta); font-weight: var(--ms-w-medium); }
.schedule-note { margin: 0; color: var(--ms-text); font: var(--ms-t-meta); }
/* A selected row is Highlight in forced colors; its open settings return to
   the system's own colours so their text stays readable. */
@media (forced-colors: active) { .problem { border: 1px solid CanvasText; } }
`];

  static override properties = {
    state: { attribute: false },
    localize: { attribute: false },
    _moved: { state: true },
  };

  /** The last move, said once in the polite region. */
  protected _moved = "";
  /** The control a move or an area change was made from, focused again once the rows have moved. */
  #refocus: string | null = null;
  /** A vacuum rotation level chosen while the rotation is Off, by room: never a draft change. */
  readonly #offLevels = new Map<string, CoverageSetting>();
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

  #editGroup(id: string, title: string, summary: string, body: unknown) {
    return html`<details class="edit-group" data-plan-edit-group=${id}>
      <summary><span>${title}</span><small>${summary}</small></summary>
      <div class="edit-group__body">${body}</div>
    </details>`;
  }

  #whenFinishedSummary(draft: WorkspaceState["planDraft"]): string {
    const smartStop = this.#smartStopSummaryFor(draft.rooms.filter((room) => room.smartStop).length,
      draft.areas.filter((area) => area.smartStop).length);
    return [
      draft.returnToBase ? this.#t("v4_return_dock_summary", "Back to the dock") : null,
      smartStop,
    ].filter(Boolean).join(" · ") || this.#t("v4_no_finish_rules", "No finish rules");
  }

  #rulesSummary(draft: WorkspaceState["planDraft"]): string {
    const scheduledRooms = draft.rooms.filter((room) => scheduleLine(this.#t, this.state.locale, room.cadence)).length;
    const rules = [
      ...(scheduledRooms ? [scheduledRooms === 1
        ? this.#t("v4_plan_rule_schedules_one", "Room schedules in 1 room")
        : this.#t("v4_plan_rule_schedules", "Room schedules in {count} rooms", { count: this.#count(scheduledRooms) })] : []),
      ...(draft.occupancyAware ? [this.#t("v4_plan_hold_occupied", "Hold occupied rooms")] : []),
      ...(draft.returnToBase || draft.rooms.some((room) => room.smartStop) || draft.areas.some((area) => area.smartStop)
        ? [this.#whenFinishedSummary(draft)] : []),
    ];
    return rules.length
      ? formatList(this.state.locale, rules)
      : this.#t("v4_plan_rules_none", "No rules set");
  }

  #homePinSummary(planId: string): string {
    if (this.state.homePins.status === "ready") {
      const shown = this.state.homePins.pins.some((pin) => pin.kind === "plan" && pin.id === planId);
      return shown
        ? this.#t("v4_plan_home_shown", "Shown on home")
        : this.#t("v4_plan_home_hidden", "Not shown on home");
    }
    return this.state.homePins.status === "error"
      ? this.#t("v4_reason_shortcuts_unavailable", "Can't change this until you choose Try again on the home screen.")
      : this.#t("v4_reason_shortcuts_loading", "Waiting for Home Assistant to load your home shortcuts.");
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
      ? this.#t("v4_smart_stop_room_row", "Smart Stop {percent}%", { percent: this.#count(room.smartStopThreshold ?? 50) })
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
    // The home plan card shares these lines.
    const line2 = planRowLine2(this.#t, this.state.locale, plan);
    const third = planRowLine3(this.#t, this.state.locale, plan);
    // A paused plan shows one status, its chip.
    const line3 = third === null
      ? nothing
      : "blocked" in third
        ? html`<span class="lines"><span class="line" data-tone="warning">${icon(iconNoticeWarning)}<span>${third.blocked}</span></span></span>`
        : this.#lines(third.due);
    const hint = this.#t("v4_plan_default_hint", "Home Assistant's plan button and plan select run this plan.");
    const planState: WorkspaceState = {
      ...this.state,
      workflow: "plan",
      planView: "run",
      selection: { ...this.state.selection, planId: plan.id },
      planDraft: draftForPlan(plan),
    };
    const action = selectPrimaryAction(planState);
    const runAction = "label" in action && action.id === "run-plan" ? action : null;
    const runnable = Boolean(runAction?.enabled);
    const reason = runAction && !runAction.enabled && runAction.reason
      ? actionReason(this.#t, runAction, false, (intent) => this.#intent(intent)) : null;
    const reasonId = `plan-run-reason-${position}`;
    return html`<li class="plan-list-item">
      <div class="plan-list-row">
      <button
        class="ms-row plan-open"
        type="button"
        data-plan-row=${plan.id}
        aria-describedby=${isDefault ? "default-hint" : nothing}
        @click=${() => this.#intent({ type: "select-plan", planId: plan.id })}
      >
        <span class="ms-row__body">
          <span class="ms-row__title"><bdi>${plan.name}</bdi>${isDefault
            ? html`<span class="ms-chip ms-chip--selected" title=${hint}>${this.#t("v4_plan_default", "Default")}</span>`
            : nothing}${plan.enabled ? nothing : html`<span class="ms-chip">${this.#t("v4_paused", "Paused")}</span>`}</span>
          <span class="ms-row__detail"><bdi dir="auto">${line2}</bdi></span>
          ${line3}
        </span>
        <span class="ms-row__trail">${icon(iconChevronRight, { directional: true })}</span>
      </button>
      <button
        class="ms-btn ms-btn--secondary plan-run"
        type="button"
        data-plan-run=${plan.id}
        aria-label=${this.#t("v4_action_run_plan_named", "Run plan {plan}", { plan: plan.name })}
        aria-disabled=${runnable ? nothing : "true"}
        aria-describedby=${reason ? reasonId : nothing}
        @click=${() => {
          if (runnable) this.dispatchEvent(new CustomEvent("matic-plan-run", {
            detail: { planId: plan.id }, bubbles: true, composed: true,
          }));
        }}
      >${this.#t("v4_action_run_plan", "Run plan")}</button>
      </div>
      ${reason ? html`<small class="plan-run-reason" id=${reasonId}>${reason}</small>` : nothing}
      ${isDefault ? html`<span class="ms-sr-only" id="default-hint">${hint}</span>` : nothing}
    </li>`;
  }

  // Plans' root: the plans, then Custom areas.
  #picker() {
    const catalog = this.state.resources.plans.value;
    const create = this.#t("v4_create_plan", "Create a plan");
    const areas = html`<div class="ms-group areas-row">${shelfRow(() => this.#intent({ type: "open-workflow", workflow: "areas" }),
      this.#t("v4_custom_areas", "Custom areas"), iconNewArea, "areas", this.#t("v4_areas_quick_detail", "Draw or choose a custom area"))}</div>`;
    if (!catalog?.plans.length) {
      return html`<div class="ms-empty">
        <p>${this.#t("v4_no_plans_hint", "Save a plan to repeat rooms or custom areas.")}</p>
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
          <small class="ms-meta" id="enabled-hint">${this.#t("v4_plan_can_run_on", "When it's on, this plan can run from here, from automations and from Home Assistant actions.")}</small>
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
      : (blocker && PLAN_BLOCKERS[blocker]) || PLAN_PREVIEW;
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
      ${!paused && preview?.heldRooms?.length ? html`<p class="ms-meta" data-held-rooms>${this.#t("v4_plan_held_rooms", "Held while occupied: {rooms}. They stay first in line for the next run.", {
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
      ${ready && !ordered ? html`<p class="ms-meta">${this.#t("v4_plan_rotation_settings", "Smart Order cleans the rooms and areas that have waited longest first, checking again each time.")}</p>` : nothing}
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
      ${this.#switch()}
      ${end ? html`<p class="ms-meta">${end}</p>` : nothing}
    `;
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("state") && (this.state.workflow !== "plan" || this.state.planView !== "edit")) this._moved = "";
    // The menu belongs to the open room; it closes with it, and while a save holds Edit.
    const previous = changed.get("state") as WorkspaceState | undefined;
    if (previous && (previous.expandedRoom !== this.state.expandedRoom || this.state.planView !== "edit" || this.state.dialog || this.#held())) this.#roomMenu.open = false;
    // A level chosen while Off belongs to this draft: it is forgotten when
    // Edit is left (Cancel, Done), another plan opens, or the workflow changes.
    if (previous && (previous.planDraft.id !== this.state.planDraft.id || previous.workflow !== this.state.workflow || this.state.planView !== "edit")) this.#offLevels.clear();
  }

  // A keyed move re-inserts the row, which drops focus, so the arrow takes it
  // back once the moved draft arrives (not on the announcement's own render).
  // A custom area ticked or unticked moves between the lists: its checkbox
  // there takes focus, else the first checkbox of Edit.
  protected override updated(changed: PropertyValues<this>): void {
    if (!this.#refocus || !changed.has("state")) return;
    (this.renderRoot.querySelector<HTMLElement>(this.#refocus)
      ?? this.renderRoot.querySelector<HTMLElement>(".edit input[type=checkbox]"))?.focus();
    this.#refocus = null;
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
    const moved = area
      ? (position: string) => this.#t("v4_area_moved", "{area} moved to position {position}", { area: name, position })
      : (position: string) => this.#t("v4_room_moved", "{room} moved to position {position}", { room: name, position });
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
  #editRow(roomId: string, name: string, room: PlanRoom | null, index: number, position: number, last: number, ordered: boolean, atLimit: boolean, held: string | null) {
    const missing = room !== null && !this.state.resources.plans.value?.rooms.some((candidate) => candidate.roomId === roomId);
    // A removed room keeps its saved settings until it moves or leaves the plan.
    const open = room !== null && !missing && this.state.expandedRoom === roomId;
    const gate = this.#gate(held);
    const limited = room === null && atLimit;
    const schedule = room ? scheduleLine(this.#t, this.state.locale, room.cadence) : null;
    const smartStop = room ? this.#roomSmartStop(room) : null;
    const blocked = room?.cadenceReasons?.some((reason) => BLOCKING.includes(reason));
    const relink = missing ? this.#relinkTarget(roomId) : null;
    // While the mop schedule is on, the mode stays Vacuum.
    const modeLocked = Boolean(room?.cadence?.mopEveryN);
    return html`<li class="ms-row" data-selected=${room ? "true" : nothing}>
      <label class="ms-check"><input
        type="checkbox"
        .checked=${room !== null}
        aria-label=${this.#t("v4_room_include_named", "Include {room}", { room: name })}
        aria-disabled=${held || limited ? "true" : nothing}
        aria-describedby=${held ?? (limited ? "room-limit" : nothing)}
        @click=${(event: Event) => { if (held || limited) event.preventDefault(); }}
        @change=${() => this.#intent({ type: "toggle-room", roomId })}
      ></label>
      ${room && missing ? html`<span class="ms-row__body" data-room-missing-row=${roomId}>
          <span class="ms-row__title"><bdi>${name}</bdi></span>
          <span class="ms-row__detail">${settingLabel(this.#t, room)}</span>
          <small class="problem" data-room-missing>${this.#missingRoomProblem()}</small>
          ${schedule ? html`<small>${schedule}</small>` : nothing}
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
            <span class="ms-row__detail">${settingLabel(this.#t, room)}</span>
            ${smartStop ? html`<small data-smart-stop>${smartStop}</small>` : nothing}
            ${schedule ? html`<small>${schedule}</small>` : nothing}
            ${this.#overlapsNoGo("room", roomId) ? html`<small data-zone-overlap>${this.#t("v4_zone_overlap", "Overlaps a no-go zone · Matic skips that part")}</small>` : nothing}
            ${blocked ? this.#attention() : nothing}
          </span>
          ${icon(iconChevronRight)}
        </button>` : html`<span class="ms-row__body"><span class="ms-row__title"><bdi>${name}</bdi></span></span>`}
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
        <div class="ms-split">
          <label class="field ms-field">${this.#t("v4_cleaning_system", "Cleaning mode")}
            <select
              class="ms-select"
              aria-label=${this.#t("v4_room_cleaning_system_named", "Cleaning mode for {room}", { room: name })}
              aria-disabled=${gate.disabled}
              aria-describedby=${[held, modeLocked ? "mode-reason" : null].filter(Boolean).join(" ") || nothing}
              .value=${room.cleaningMode}
              @change=${(event: Event) => {
                const select = event.currentTarget as HTMLSelectElement;
                if (held) select.value = room.cleaningMode;
                else this.#patchRoom(index, { cleaningMode: select.value as CleaningMode });
              }}
            >${MODES.map((mode) => html`<option value=${mode} ?selected=${mode === room.cleaningMode} ?disabled=${modeLocked && mode !== "vacuum"}>${modeLabel(this.#t, mode)}</option>`)}</select>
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
        ${this.#endSwitch(`smart-stop-room-${index}`, this.#t("v4_smart_stop", "Smart Stop"), null,
          Boolean(room.smartStop), held, (on) => this.#patchRoom(index, { smartStop: on }),
          this.#t("v4_smart_stop_for_room", "Smart Stop for {room}", { room: name }))}
        ${room.smartStop ? html`<label class="threshold">
          <span id=${`smart-stop-threshold-${index}`}>${this.#t("v4_smart_stop_room_threshold", "Finish the room if it's at least {percent}% done", {
            percent: this.#count(room.smartStopThreshold ?? 50),
          })}</span>
          <input
            type="range"
            min="0"
            max="100"
            step="1"
            aria-labelledby=${`smart-stop-threshold-${index}`}
            aria-valuetext=${`${this.#count(room.smartStopThreshold ?? 50)}%`}
            aria-disabled=${gate.disabled}
            aria-describedby=${gate.described}
            .value=${String(room.smartStopThreshold ?? 50)}
            @input=${(event: Event) => {
              const input = event.currentTarget as HTMLInputElement;
              if (held) input.value = String(room.smartStopThreshold ?? 50);
              else this.#patchRoom(index, { smartStopThreshold: Number(input.value) });
            }}
          >
        </label>` : nothing}
        ${modeLocked ? html`<p class="schedule-note" id="mode-reason"><span>${this.#t("v4_cadence_clear_mop_to_change_normal", "Turn the mopping schedule off to change the cleaning mode.")}</span></p>` : nothing}
        ${mopControl(this.#t, this.state, room.cadence?.mopEveryN ? "vacuum_and_mop" : room.cleaningMode, `plan-room-${index}`)}
        ${scheduleBlock({
          t: this.#t,
          state: this.state,
          intent: (intent) => this.#intent(intent),
          held,
          offLevel: this.#offLevels.get(roomId) ?? null,
          setOffLevel: (level) => {
            if (level) this.#offLevels.set(roomId, level);
            else this.#offLevels.delete(roomId);
            this.requestUpdate();
          },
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

  #overlapsNoGo(kind: "room" | "area", id: string): boolean {
    return (this.state.resources.areas.value?.zones ?? []).some((zone) =>
      zone.kind === "no_go" && (kind === "room" ? zone.roomIds : zone.areaIds).includes(id));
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
          ${this.#overlapsNoGo("area", area.areaId) ? html`<small data-zone-overlap>${this.#t("v4_zone_overlap", "Overlaps a no-go zone · Matic skips that part")}</small>` : nothing}
        </span>
        ${icon(iconChevronRight)}
      </button>
      ${ordered ? html`<span class="edit-moves">
        ${this.#arrow(key, position, name, -1, position === 0, held, true)}
        ${this.#arrow(key, position, name, 1, position === last, held, true)}
      </span>` : nothing}
      ${open ? html`<div class="ms-row--expanded">
        <div class="ms-split">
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
          this.#t("v4_smart_stop_area_hint", "Finish the area first"), area.smartStop, held,
          (on) => this.#patchArea(area.areaId, { smartStop: on }),
          this.#t("v4_smart_stop_for_area", "Smart Stop for {area}", { area: name }))}
        ${mopControl(this.#t, this.state, area.cleaningMode, `plan-area-${position}`)}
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
          ></label>
          <span class="ms-row__body">
            <span class="ms-row__title"><bdi>${area.name}</bdi></span>
            <span class="ms-row__detail">${settingLabel(this.#t, area)}</span>
          </span>
        </li>`)}
      </ul>` : nothing}
    `;
  }

  /** The Edit view. */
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
    const roomSummary = draft.rooms.length || areas
      ? roomsAndAreas(this.#t, state.locale, draft.rooms.length, areas)
      : this.#t("v4_plan_rooms_empty_summary", "No rooms or custom areas selected");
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
    const roomsGroup = this.#editGroup("rooms", this.#t("v4_rooms_heading", "Rooms"), roomSummary, html`
      <h3 class="ms-sr-only" id="edit-rooms">${roomsLabel}</h3>
      ${atLimit ? html`<p class="ms-meta" id="room-limit">${this.#t("v4_plan_room_limit", "Can't add more rooms until you remove one; a plan holds up to {limit}.", {
        limit: this.#count(MAX_ROOM_SEQUENCE_SIZE),
      })}</p>` : nothing}
      <ul class="ms-group" role="list" aria-labelledby="edit-rooms">
        ${repeat(rows, (row) => row.key, (row) => row.area
          ? this.#areaRow(row.area, row.position, last, ordered, held)
          : this.#editRow(row.key, nameOf(row.key), row.room, row.index, row.position, last, ordered, atLimit, held))}
      </ul>
      ${this.#areaChoices(held)}
      <span class="ms-sr-only" role="status">${this._moved}</span>
    `);
    const orderGroup = this.#editGroup("cleaning-order", this.#t("plan_run_behavior", "Cleaning order"), orderSummary, html`
      <div class="order">
        <span id="order-label">${this.#t("plan_run_behavior", "Cleaning order")}</span>
        <div class="ms-cluster ms-segmented" role="radiogroup" aria-labelledby="order-label">
          ${order("intelligent", this.#t("plan_intelligent", "Smart Order"))}
          ${order("ordered", this.#t("plan_ordered", "Saved order"))}
        </div>
        <p class="ms-meta">${ordered
          ? this.#t("v4_plan_order_ordered_hint", "Top to bottom, as listed")
          : this.#t("v4_plan_order_intelligent_hint", "Longest-waiting first")}</p>
        ${areas && !ordered ? html`<p class="ms-meta">${this.#t("v4_plan_areas_rotation_hint", "Smart Order chooses the longest-waiting rooms and areas first. Saved order follows your list.")}</p>` : nothing}
      </div>
    `);
    const rulesGroup = this.#editGroup("rules", this.#t("v4_plan_rules_heading", "Rules"), this.#rulesSummary(draft), html`
      ${this.#endSwitch("hold-occupied", this.#t("v4_plan_hold_occupied", "Hold occupied rooms"),
        this.#t("v4_plan_hold_occupied_hint", "Leave out a room while an occupancy or presence sensor in its Home Assistant area is on. It stays first in line for the next run."),
        draft.occupancyAware, held, (on) => this.#patch({ occupancyAware: on }))}
      <details class="edit-group__nested" data-plan-edit-group="when-finished">
        <summary><span>${this.#t("v4_when_finished", "When finished")}</span><small>${finishedSummary}</small></summary>
        <div class="edit-group__body">
          ${this.#endSwitch("return-dock", this.#t("v4_plan_return_to_dock", "Return to the dock when finished"), null, draft.returnToBase, held,
            (on) => this.#patch({ returnToBase: on }))}
        </div>
      </details>
    `);
    const homeGroup = draft.id !== null && state.homePins.status !== "unavailable"
      ? this.#editGroup("on-home", this.#t("v4_plan_on_home_heading", "On Home"), this.#homePinSummary(draft.id),
        homePinSwitch(this.#t, state, { kind: "plan", id: draft.id }, (intent) => this.#intent(intent)))
      : nothing;
    return html`<div class="edit">
      ${held ? html`<p class="ms-meta" id="edit-held">${this.#planChangeReason()}</p>` : nothing}
      <label class="field ms-field">${this.#t("plan_name", "Plan name")}
        <input
          maxlength="128"
          autocomplete="off"
          ?readonly=${Boolean(held)}
          aria-disabled=${gate.disabled}
          aria-describedby=${gate.described}
          .value=${draft.name}
          @input=${(event: Event) => this.#patch({ name: (event.currentTarget as HTMLInputElement).value })}
        >
      </label>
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
