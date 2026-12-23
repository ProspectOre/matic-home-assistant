import { AsyncDirective, directive } from "lit/async-directive.js";
import { html, nothing } from "lit";
import type { SavedArea, SavedPlan } from "./backend-contracts";
import type { HomePin, PrimaryAction, WorkspaceIntent, WorkspaceState } from "./contracts";
import { icon, iconChevronRight, iconNoticeWarning } from "./icons";
import { settingLabel } from "./plan-cadence";
import { dailyLimitSummary, planSummary, type Translate } from "./plan-copy";
import { areaSelection, draftForPlan } from "./state";
import { actionReason, motionBlockReason, selectPrimaryAction } from "./workflow-actions";

/**
 * A saved plan or custom area as one row, the same on Home and in Plans: the
 * row opens it, and its button runs it. Run is gated exactly as its own
 * screen's primary is: the row asks `selectPrimaryAction` what that screen
 * would offer, so it runs only when Run plan or Clean this area would, and
 * otherwise shows that button's reason. The tap goes through the same action,
 * never a new command.
 */
export interface SavedRowHost {
  readonly state: WorkspaceState;
  readonly t: Translate;
  /** Home is held (busy, locating, map not ready): every row says why through the home reason. */
  readonly held: boolean;
  readonly run: (pin: HomePin) => void;
  readonly open: (pin: HomePin) => void;
  readonly emit: (intent: WorkspaceIntent) => void;
}

/** The one line over a list of saved plans while a clean holds every Run, as Home says it; null otherwise. */
export const cleanUnderWay = (state: WorkspaceState, t: Translate): string | null =>
  motionBlockReason(state).reasonKey !== "v4_reason_stop_clean_first" ? null
    : state.activity === "paused" ? t("v4_home_paused_detail", "Resume or stop this clean before starting a new one.")
      : t("v4_home_busy_detail", "You can start a new clean when it's done.");

/** What the plan's Run view would offer now (a list being reread or that failed holds it there too). */
export const savedPlanAction = (state: WorkspaceState, plan: SavedPlan) => selectPrimaryAction({
  ...state,
  workflow: "plan",
  planView: "run",
  selection: { ...state.selection, planId: plan.id },
  planDraft: draftForPlan(plan),
});

/** What the saved area's screen would offer now. */
const savedAreaAction = (state: WorkspaceState, area: SavedArea) => selectPrimaryAction({
  ...state,
  ...areaSelection(state, area.id),
  workflow: "areaReview",
});

// An area that needs checking offers Save area on its screen, not Clean, so
// the row says what to do instead.
const CHECK_AREA = { label: "", kind: "primary", enabled: false, id: "check-area", reason: "Can't clean this area until you check it.", reasonKey: "v4_reason_check_area" } as const;

// When a refresh replaces Check again, keep keyboard focus on the same
// plan. Never transfer it to the newly available Run button.
const retryFocus = directive(class extends AsyncDirective {
  #button: HTMLButtonElement | null = null;

  render() {
    return (event: FocusEvent) => { this.#button = event.currentTarget as HTMLButtonElement; };
  }

  protected override disconnected() {
    const button = this.#button;
    if (button?.matches(":focus")) {
      button.parentElement?.querySelector<HTMLElement>(".saved-row__open")?.focus({ preventScroll: true });
    }
    this.#button = null;
  }
});

interface SavedRow {
  readonly pin: HomePin;
  readonly name: string;
  readonly chips?: unknown;
  /** The id of the text inside `chips` that explains them. */
  readonly chipsHint?: string | undefined;
  /** What it cleans, on one line. */
  readonly detail: string;
  readonly action: PrimaryAction | null;
  readonly paused?: boolean;
  readonly capped?: string | null;
  readonly position: number;
}

const savedRow = (host: SavedRowHost, row: SavedRow) => {
  const { t, held, emit } = host;
  const { pin, action, paused = false, capped = null } = row;
  const key = `${pin.kind}:${pin.id}`;
  const reasonId = `saved-reason-${pin.kind}-${row.position}`;
  const enabled = !held && action?.enabled === true && action.id === (pin.kind === "plan" ? "run-plan" : "run-area");
  const review = action?.reasonKey === "v4_reason_plan_room_progress" || action?.reasonKey === "v4_plan_progress_reset_needed";
  const occupied = action?.reasonKey === "v4_plan_all_occupied";
  const recheck = occupied || action?.reasonKey === "v4_plan_count_unverified";
  const check = pin.kind === "plan" && !held && !paused
    && (recheck || action?.reasonKey === "v4_reason_run_plan_preview" || action?.id === "plans-unavailable");
  const checking = check && host.state.resources.plans.status === "loading";
  const open = () => host.open(pin);
  const openRoom = () => {
    open();
    if (action?.jump) emit({ type: "set-plan-view", view: "edit", roomId: action.jump.roomId });
  };
  // One line says what it cleans or, in its place, why it can't run yet.
  const instead = capped ?? (review && action.reason ? actionReason(t, action, false, emit)
    : checking ? t("v4_checking_schedule", "Loading plan…")
    : occupied && check ? t("v4_plan_all_occupied", "All rooms are occupied")
    : recheck && check ? t("v4_plan_count_unverified", "Today’s clean count is unavailable")
    : check ? t("v4_reason_run_plan_preview", "Couldn’t load plan details") : null);
  const warning = instead === null && !paused && !held && !enabled && action?.reason ? action : null;
  const described = instead !== null || warning ? reasonId : null;
  const body = html`<span class="ms-row__body">
    <span class="ms-row__title"><bdi>${row.name}</bdi>${row.chips ?? nothing}${paused
      ? html`<span class="ms-chip">${t("v4_paused", "Paused")}</span>` : nothing}</span>
    <span class="ms-row__detail" id=${instead === null ? nothing : reasonId} role=${check ? "status" : nothing}><bdi dir="auto">${instead ?? row.detail}</bdi></span>
    ${warning ? html`<span class="ms-row__detail saved-row__reason" id=${reasonId}>${icon(iconNoticeWarning)}<span>${actionReason(t, warning, false, emit)}</span></span>` : nothing}
  </span>`;
  // A run that is starting or stopping replaces Run without a reason of its own; the status card says it.
  const superseded = !held && !enabled && !described;
  const button = paused || capped || checking || superseded ? nothing
    : review ? html`<button class="ms-btn saved-row__run" type="button" aria-describedby=${reasonId}
        @click=${openRoom}>${t("v4_review_shortcut", "Review")}</button>`
      : check ? html`<button class="ms-btn saved-row__run" type="button" aria-describedby=${reasonId}
        @focus=${retryFocus()} @click=${() => emit({ type: "reload-plans" })}>${recheck
          ? t("v4_plan_check_again", "Check again") : t("v4_retry", "Try again")}</button>`
        : html`<button class="ms-btn saved-row__run" type="button" data-launcher=${`run:${key}`}
          data-plan-run=${pin.kind === "plan" ? pin.id : nothing}
          aria-label=${t("v4_shortcut_run", "Run {name}", { name: row.name })}
          aria-disabled=${enabled ? nothing : "true"}
          aria-describedby=${held ? "home-reason" : described ?? nothing}
          @click=${() => { if (enabled) host.run(pin); }}>${t("v4_run", "Run")}</button>`;
  return html`<li class="saved-row">
    <button class="ms-row saved-row__open" type="button" data-launcher=${`open:${key}`}
      data-plan-row=${pin.kind === "plan" ? pin.id : nothing}
      aria-describedby=${[described, row.chipsHint].filter(Boolean).join(" ") || nothing} @click=${open}>${body}${button === nothing
        ? html`<span class="ms-row__trail">${icon(iconChevronRight, { directional: true })}</span>` : nothing}</button>
    ${button}
  </li>`;
};

export const savedPlanRow = (host: SavedRowHost, plan: SavedPlan, position: number, chips?: unknown, chipsHint?: string) => {
  const action = savedPlanAction(host.state, plan);
  return savedRow(host, {
    pin: { kind: "plan", id: plan.id }, name: plan.name, chips, chipsHint, position,
    detail: planSummary(host.t, host.state.locale, plan),
    action: "label" in action ? action : null, paused: !plan.enabled,
    capped: "label" in action && action.reasonKey === "v4_daily_limit_blocker" ? dailyLimitSummary(host.t, plan) : null,
  });
};

export const savedAreaRow = (host: SavedRowHost, area: SavedArea, position: number) => {
  const action = savedAreaAction(host.state, area);
  return savedRow(host, {
    pin: { kind: "area", id: area.id }, name: area.name, position, detail: settingLabel(host.t, area),
    action: !("label" in action) ? null : action.id === "save-area" ? CHECK_AREA : action,
  });
};
