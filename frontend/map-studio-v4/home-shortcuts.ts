import { AsyncDirective, directive } from "lit/async-directive.js";
import { dragListRow } from "./list-drag";
import { html, nothing } from "lit";
import { ref } from "lit/directives/ref.js";
import { repeat } from "lit/directives/repeat.js";
import { icon, iconSettings, iconNoticeWarning } from "./icons";
import { iconReorder, iconMoveDown, iconMoveUp } from "./workflow-icons";
import type { SavedArea, SavedPlan } from "./backend-contracts";
import type { HomePin, PrimaryAction, WorkspaceIntent, WorkspaceState } from "./contracts";
import { areaSelection, draftForPlan } from "./state";
import { actionReason, selectPrimaryAction } from "./workflow-actions";
import { dailyLimitSummary, shortcutSummary, type Translate } from "./plan-copy";
import { settingLabel } from "./plan-cadence";

/**
 * Home shortcuts (owner, 2026-10-13): a saved plan or custom area the user
 * chose "Show on Home" for runs with one tap. Each is gated exactly as its
 * own screen's primary is: the shortcut asks `selectPrimaryAction` what that
 * screen would offer, so it runs only when Run plan or Clean this area would,
 * and otherwise shows that button's reason. The tap itself goes through the
 * same action (the shell's `run`), never a new command.
 */
interface ShortcutHost {
  readonly state: WorkspaceState;
  readonly t: Translate;
  /** Home is held (busy, locating, map not ready): every card says why through the home reason. */
  readonly held: boolean;
  readonly editing: boolean;
  readonly canReorder: boolean;
  readonly bindReorder: (element?: Element) => void;
  readonly toggleEditing: () => void;
  readonly move: (pin: HomePin, direction: number) => Promise<void>;
  readonly run: (pin: HomePin) => void;
  readonly open: (pin: HomePin) => void;
  readonly emit: (intent: WorkspaceIntent) => void;
}

/** What the plan's Run view would offer now (a list being reread or that failed holds it there too). */
export const savedPlanAction = (state: WorkspaceState, plan: SavedPlan) => selectPrimaryAction({
  ...state,
  workflow: "plan",
  planView: "run",
  selection: { ...state.selection, planId: plan.id },
  planDraft: draftForPlan(plan),
});

/** What the saved area's screen would offer now. */
const areaShortcutAction = (state: WorkspaceState, area: SavedArea) => selectPrimaryAction({
  ...state,
  ...areaSelection(state, area.id),
  workflow: "areaReview",
});

// An area that needs checking offers Save area on its screen, not Clean, so
// the shortcut says what to do instead.
const CHECK_AREA = { label: "", kind: "primary", enabled: false, id: "check-area", reason: "Can't clean this area until you check it.", reasonKey: "v4_reason_check_area" } as const;

// When a refresh replaces Check again, keep keyboard focus on the same
// plan. Never transfer it to the newly available Run button.
export const retryFocus = directive(class extends AsyncDirective {
  #button: HTMLButtonElement | null = null;

  render() {
    return (event: FocusEvent) => { this.#button = event.currentTarget as HTMLButtonElement; };
  }

  protected override disconnected() {
    const button = this.#button;
    if (button?.matches(":focus")) {
      const root = button.getRootNode() as ShadowRoot;
      const target = button.parentElement?.querySelector<HTMLElement>(".shortcut-open, .plan-open");
      const key = target?.dataset.launcher;
      // Home replaces the entire row when Run becomes available.
      if (key) void Promise.resolve().then(() => {
        if (!root.activeElement || root.activeElement.id === "workspace-title") root.querySelector<HTMLElement>(`[data-launcher="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
      });
      else target?.focus({ preventScroll: true });
    }
    this.#button = null;
  }
});

const shortcut = (host: ShortcutHost, pin: HomePin, name: string, lines: unknown, action: PrimaryAction | null, run: string, paused: boolean, position: number, total: number, capped: string | null = null) => {
  const { t, held } = host;
  const enabled = !held && action?.id === run && action.enabled;
  const status = host.state.resources.plans.status;
  const review = action?.reasonKey === "v4_reason_plan_room_progress" || action?.reasonKey === "v4_plan_progress_reset_needed";
  const open = () => {
    host.open(pin);
    if (review && action.jump) host.emit({ type: "set-plan-view", view: "edit", roomId: action.jump.roomId });
  };
  const occupied = action?.reasonKey === "v4_plan_all_occupied";
  const recheck = occupied || action?.reasonKey === "v4_plan_count_unverified";
  const check = pin.kind === "plan" && !held && !paused &&
    (recheck || action?.reasonKey === "v4_reason_run_plan_preview" || action?.id === "plans-unavailable");
  const checking = check && status === "loading";
  const reasonAction = capped || review || check || paused || held || enabled ? null : action;
  const reasonId = `shortcut-reason-${position}`;
  const body = html`<span class="ms-row__body">
    <strong class="card-title"><span class="card-name"><bdi>${name}</bdi></span>${paused ? html`<span class="ms-chip" id=${reasonId}>${t("v4_paused", "Paused")}</span>` : nothing}</strong>
    ${capped ? html`<small id=${reasonId}>${capped}</small>` : review ? html`<small id=${reasonId}>${actionReason(t, action, false, host.emit)}</small>`
      : check ? html`<small id=${reasonId} role="status">${checking
      ? t("v4_checking_schedule", "Loading plan…")
      : occupied ? t("v4_plan_all_occupied", "All rooms are occupied")
      : recheck ? t("v4_plan_count_unverified", "Today’s clean count is unavailable")
      : t("v4_reason_run_plan_preview", "Couldn’t load plan details")}</small>` : lines}
    ${reasonAction?.reason ? html`<span class="card-lines"><span class="line" id=${reasonId} data-tone="warning">${icon(iconNoticeWarning)}${actionReason(t, reasonAction, false, host.emit)}</span></span>` : nothing}
  </span>`;
  if (host.editing) {
    const move = (event: Event, direction: -1 | 1) => {
      const control = event.currentTarget as HTMLButtonElement;
      const group = control.closest(".home-shortcuts");
      const root = group?.getRootNode();
      const rootHost = root instanceof ShadowRoot ? root.host : null;
      const focused = control.matches(":focus");
      void host.move(pin, direction).then(() => {
        if (!focused || !group?.isConnected) return;
        let active: Element | null = document.activeElement;
        while (active instanceof HTMLElement && active.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
        if (active && active !== document.body && active !== rootHost && active !== control) return;
        const target = [...group.querySelectorAll<HTMLButtonElement>("button[data-shortcut-kind]")]
          .find((candidate) => candidate.dataset.shortcutKind === pin.kind
            && candidate.dataset.shortcutId === pin.id
            && candidate.dataset.moveDirection === (direction < 0 ? "up" : "down"));
        target?.focus({ preventScroll: true });
      });
    };
    const atStart = position === 0;
    const atEnd = position === total - 1;
    return html`<div class="ms-row ms-row--card shortcut shortcut-edit">
      <span class="shortcut-grip" aria-hidden="true" @pointerdown=${(event: PointerEvent) =>
        dragListRow(event, ".shortcut-edit", distance => { void host.move(pin, distance); })}>${icon(iconReorder)}</span>${body}${host.canReorder ? html`<span class="shortcut-order">
      <button class="ms-btn ms-btn--icon" type="button" data-shortcut-kind=${pin.kind} data-shortcut-id=${pin.id} data-move-direction="up" aria-label=${t("v4_move_shortcut_up", "Move {shortcut} up", { shortcut: name })} aria-disabled=${String(atStart)} @click=${(event: Event) => { if (!atStart) move(event, -1); }}>${icon(iconMoveUp)}</button>
      <button class="ms-btn ms-btn--icon" type="button" data-shortcut-kind=${pin.kind} data-shortcut-id=${pin.id} data-move-direction="down" aria-label=${t("v4_move_shortcut_down", "Move {shortcut} down", { shortcut: name })} aria-disabled=${String(atEnd)} @click=${(event: Event) => { if (!atEnd) move(event, 1); }}>${icon(iconMoveDown)}</button>
    </span>` : nothing}</div>`;
  }
  if (!paused && !capped && !review && !check) {
    const settings = t("v4_shortcut_settings", "Settings for {name}", { name });
    return html`<article class="ms-row shortcut runnable">
      <button class="ms-row shortcut-run" type="button" data-launcher=${`run:${pin.kind}:${pin.id}`}
        aria-label=${t("v4_shortcut_run", "Run {name}", { name })} aria-disabled=${enabled ? nothing : "true"}
        aria-describedby=${held ? "home-reason" : reasonAction?.reason ? reasonId : nothing}
        @click=${() => { if (enabled) host.run(pin); }}>
        ${body}<span class="run-label">${t("v4_run", "Run")}</span>
      </button>
      <button class="ms-btn ms-btn--icon shortcut-open" type="button" title=${settings} aria-label=${settings}
        data-launcher=${`open:${pin.kind}:${pin.id}`} @click=${open}>${icon(iconSettings)}</button>
    </article>`;
  }
  return html`<article class="ms-row ms-row--card shortcut">
    <button class="ms-row shortcut-open" aria-label=${name} aria-describedby=${paused || capped || review || check ? reasonId : nothing} type="button" data-launcher=${`open:${pin.kind}:${pin.id}`} @click=${open}>${body}</button>
    ${paused || capped || checking ? nothing : review ? html`<button class="ms-btn ms-btn--secondary" type="button"
      aria-describedby=${reasonId} @click=${open}>${t("v4_review_shortcut", "Review")}</button>`
      : html`<button class="ms-btn ms-btn--secondary" type="button"
      aria-describedby=${reasonId} @focus=${retryFocus()} @click=${() => host.emit({ type: "reload-plans" })}>${recheck ? t("v4_plan_check_again", "Check again") : t("v4_retry", "Try again")}</button>`}
  </article>`;
};

const planShortcut = (host: ShortcutHost, pin: HomePin, plan: SavedPlan, position: number, total: number) => {
  const { t, state } = host;
  const action = savedPlanAction(state, plan);
  return shortcut(host, pin, plan.name,
    html`<small><bdi dir="auto">${shortcutSummary(t, state.locale, plan)}</bdi></small>`,
    "label" in action ? action : null, "run-plan", !plan.enabled, position, total,
    "label" in action && action.reasonKey === "v4_daily_limit_blocker" ? dailyLimitSummary(t, plan) : null);
};

const areaShortcut = (host: ShortcutHost, pin: HomePin, area: SavedArea, position: number, total: number) => {
  const { t, state } = host;
  const action = areaShortcutAction(state, area);
  return shortcut(host, pin, area.name, html`<small>${settingLabel(t, area)}</small>`,
    !("label" in action) ? null : action.id === "save-area" ? CHECK_AREA : action, "run-area", false, position, total);
};

/** The ordered home shortcuts and their accessible edit/reorder controls. */
const homeShortcuts = (host: ShortcutHost) => {
  const { state, t } = host;
  const plans = state.resources.plans.value?.plans ?? [];
  const areas = state.resources.areas.value?.areas ?? [];
  const visiblePins = state.homePins.pins.filter((pin) => pin.kind === "plan"
    ? plans.some((candidate) => candidate.id === pin.id) : areas.some((candidate) => candidate.id === pin.id));
  const canReorder = host.canReorder && visiblePins.length > 1 && visiblePins.length === state.homePins.pins.length;
  const editing = host.editing && canReorder;
  const rowHost = { ...host, editing, canReorder };
  const rows = repeat(visiblePins, (pin) => `${pin.kind}:${pin.id}`, (pin, index) => {
    if (pin.kind === "plan") {
      const plan = plans.find((candidate) => candidate.id === pin.id);
      return plan ? planShortcut(rowHost, pin, plan, index, visiblePins.length) : nothing;
    }
    const area = areas.find((candidate) => candidate.id === pin.id);
    return area ? areaShortcut(rowHost, pin, area, index, visiblePins.length) : nothing;
  });
  const planError = state.homePins.status === "ready" && state.homePins.pins.some((pin) => pin.kind === "plan") && state.resources.plans.status === "error";
  const areaError = state.homePins.status === "ready" && state.homePins.pins.some((pin) => pin.kind === "area") && state.resources.areas.status === "error";
  if (!visiblePins.length && state.homePins.status !== "error" && !planError && !areaError) return nothing;
  const heading = t("v4_shortcuts_heading", "Shortcuts");
  const dismiss = (event: KeyboardEvent) => {
    if (!editing || event.key !== "Escape" || event.defaultPrevented) return;
    event.stopPropagation();
    event.preventDefault();
    host.toggleEditing();
  };
  return html`${visiblePins.length === 1 ? nothing : html`<div class="home-shortcuts-heading">
      <h3 class="ms-section-heading" id="shortcuts-heading">${heading}</h3>
      ${canReorder ? html`<button class=${editing ? "ms-btn" : "ms-btn ms-btn--icon"} type="button"
        title=${editing ? nothing : t("v4_reorder", "Reorder")}
        aria-label=${editing ? t("v4_done_reordering_home_shortcuts", "Done reordering shortcuts") : t("v4_reorder_home_shortcuts", "Reorder shortcuts")}
        ${ref(host.bindReorder)} @keydown=${dismiss} @click=${host.toggleEditing}>${editing ? t("v4_action_done", "Done") : icon(iconReorder)}</button>` : nothing}
    </div>`}
    <div class="quick-actions home-shortcuts" @keydown=${dismiss} role="group" aria-label=${heading}>${rows}${state.homePins.status === "error" ? html`<p class="pins-error">${t("v4_shortcuts_unavailable", "Home Assistant couldn't load your home shortcuts.")} <button class="ms-btn ms-btn--secondary" type="button" @click=${() => host.emit({ type: "reload-home-pins" })}>${t("v4_retry", "Try again")}</button></p>` : nothing}
      ${planError && !visiblePins.some(pin => pin.kind === "plan" && plans.some(plan => plan.id === pin.id && plan.enabled)) ? html`<p class="pins-error">${t("v4_shortcuts_plans_unavailable", "Saved plan shortcuts couldn't be loaded.")} <button class="ms-btn ms-btn--secondary" type="button" @click=${() => host.emit({ type: "open-workflow", workflow: "plans" })}>${t("v4_shortcuts_open_plans", "Open Plans")}</button></p>` : nothing}
      ${areaError ? html`<p class="pins-error">${t("v4_shortcuts_areas_unavailable", "Saved area shortcuts couldn't be loaded.")} <button class="ms-btn ms-btn--secondary" type="button" @click=${() => host.emit({ type: "open-workflow", workflow: "areas" })}>${t("v4_shortcuts_open_areas", "Open Areas")}</button></p>` : nothing}
    </div>`;
};

interface ShortcutListHost extends Omit<ShortcutHost, "editing" | "bindReorder" | "canReorder" | "toggleEditing" | "open" | "run"> {
  launch(target: {
    key: string;
    intent: WorkspaceIntent;
    planRun?: string;
    action?: "run-plan" | "run-area";
  }): void;
}

export class HomeShortcutList {
  #editing = false;
  #reorder: HTMLElement | undefined;
  readonly #bindReorder = (element?: Element) => {
    this.#reorder = element instanceof HTMLElement ? element : undefined;
    if (!element) this.#editing = false;
  };
  #owner: string | null = null;

  render(host: ShortcutListHost, update: () => void) {
    const { state } = host;
    const { pins } = state.homePins;
    const owner = state.owner && state.selection.entryId ? JSON.stringify([state.owner.userKey, state.selection.entryId]) : null;
    if (owner !== this.#owner || pins.length < 2 || state.homePins.status !== "ready") this.#editing = false;
    this.#owner = owner;
    if (state.homePins.status !== "error" && !pins.length) return nothing;
    return homeShortcuts({
      ...host,
      editing: this.#editing,
      canReorder: state.homePins.status === "ready" && pins.every((pin) => (pin.kind === "plan" ? state.resources.plans : state.resources.areas).status === "ready"),
      bindReorder: this.#bindReorder,
      toggleEditing: () => {
        this.#editing = !this.#editing;
        this.#reorder?.focus({ preventScroll: true });
        update();
      },
      run: (pin) => host.launch(pin.kind === "plan"
        ? { key: `run:plan:${pin.id}`, intent: { type: "select-plan", planId: pin.id, origin: "home" }, planRun: pin.id, action: "run-plan" }
        : { key: `run:area:${pin.id}`, intent: { type: "select-area", areaId: pin.id }, action: "run-area" }),
      open: (pin) => host.launch({ key: `open:${pin.kind}:${pin.id}`,
        intent: pin.kind === "plan" ? { type: "select-plan", planId: pin.id, origin: "home", edit: true }
          : { type: "select-area", areaId: pin.id, workflow: "areaReview" },
      }),
    });
  }
}

const pinStatus = (t: Translate, status: WorkspaceState["homePins"]["status"]) => status === "error"
  ? t("v4_reason_shortcuts_unavailable", "Couldn’t load shortcuts.")
  : t("v4_reason_shortcuts_loading", "Loading shortcuts…");

/** Personal shortcuts save independently of edits to the plan or area. */
export const homePinSwitch = (t: Translate, state: WorkspaceState, pin: HomePin, emit: (intent: WorkspaceIntent) => void) => {
  const { status, pins } = state.homePins;
  if (status === "unavailable") return nothing;
  const pinned = pins.some((candidate) => candidate.kind === pin.kind && candidate.id === pin.id);
  const reason = status === "ready" ? null : pinStatus(t, status);
  return html`
    <label class="ms-switch-row">
      <span class="ms-row__body">
        <span id="pin-label">${t("v4_show_on_home", "Show on Home")}</span>
      </span>
      <button
        class="ms-switch"
        type="button"
        role="switch"
        aria-checked=${String(pinned)}
        aria-labelledby="pin-label"
        aria-describedby=${reason ? "pin-reason" : nothing}
        aria-disabled=${reason ? "true" : nothing}
        @click=${() => { if (!reason) emit({ type: "set-home-pin", pin, pinned: !pinned }); }}
      ></button>
    </label>
    ${reason ? html`<p class="ms-meta" id="pin-reason" role="status">${reason}</p>` : nothing}
    ${status === "error" ? html`<button class="ms-btn ms-btn--secondary" type="button" aria-describedby="pin-reason"
      @click=${() => emit({ type: "reload-home-pins" })}>${t("v4_retry", "Try again")}</button>` : nothing}
  `;
};
