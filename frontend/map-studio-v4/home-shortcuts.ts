import { dragListRow } from "./list-drag";
import { html, nothing } from "lit";
import { ref } from "lit/directives/ref.js";
import { repeat } from "lit/directives/repeat.js";
import { icon } from "./icons";
import { iconReorder, iconMoveDown, iconMoveUp } from "./workflow-icons";
import type { HomePin, WorkspaceIntent, WorkspaceState } from "./contracts";
import { planSummary, type Translate } from "./plan-copy";
import { settingLabel } from "./plan-cadence";
import { savedAreaRow, savedPlanRow, type SavedRowHost } from "./saved-row";

/**
 * Home shortcuts (owner, 2026-10-13): a saved plan or custom area the user
 * chose "Show on Home" for runs with one tap, in the row Plans shows it in.
 */
interface ShortcutHost extends SavedRowHost {
  readonly editing: boolean;
  readonly canReorder: boolean;
  readonly bindReorder: (element?: Element) => void;
  readonly toggleEditing: () => void;
  readonly move: (pin: HomePin, direction: number) => Promise<void>;
}

/** One shortcut while they are being reordered: its grip, its name and its arrows. */
const reorderRow = (host: ShortcutHost, pin: HomePin, name: string, detail: string, position: number, total: number) => {
  const { t } = host;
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
  const arrow = (direction: -1 | 1, label: string, end: boolean) => html`<button class="ms-btn ms-btn--icon" type="button"
    data-shortcut-kind=${pin.kind} data-shortcut-id=${pin.id} data-move-direction=${direction < 0 ? "up" : "down"}
    aria-label=${label} aria-disabled=${String(end)}
    @click=${(event: Event) => { if (!end) move(event, direction); }}>${icon(direction < 0 ? iconMoveUp : iconMoveDown)}</button>`;
  return html`<li class="ms-row shortcut-edit">
    <span class="shortcut-grip" aria-hidden="true" @pointerdown=${(event: PointerEvent) =>
      dragListRow(event, ".shortcut-edit", distance => { void host.move(pin, distance); })}>${icon(iconReorder)}</span>
    <span class="ms-row__body"><span class="ms-row__title"><bdi>${name}</bdi></span><span class="ms-row__detail"><bdi dir="auto">${detail}</bdi></span></span>
    <span class="shortcut-order">
      ${arrow(-1, t("v4_move_shortcut_up", "Move {shortcut} up", { shortcut: name }), position === 0)}
      ${arrow(1, t("v4_move_shortcut_down", "Move {shortcut} down", { shortcut: name }), position === total - 1)}
    </span></li>`;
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
      if (!plan) return nothing;
      return editing ? reorderRow(rowHost, pin, plan.name, planSummary(t, state.locale, plan), index, visiblePins.length)
        : savedPlanRow(rowHost, plan, index);
    }
    const area = areas.find((candidate) => candidate.id === pin.id);
    if (!area) return nothing;
    return editing ? reorderRow(rowHost, pin, area.name, settingLabel(t, area), index, visiblePins.length)
      : savedAreaRow(rowHost, area, index);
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
    <div class="quick-actions home-shortcuts" @keydown=${dismiss} role="group" aria-label=${heading}>${visiblePins.length ? html`<ul class="ms-group" role="list">${rows}</ul>` : nothing}${state.homePins.status === "error" ? html`<p class="pins-error">${t("v4_shortcuts_unavailable", "Home Assistant couldn't load your home shortcuts.")} <button class="ms-btn ms-btn--secondary" type="button" @click=${() => host.emit({ type: "reload-home-pins" })}>${t("v4_retry", "Try again")}</button></p>` : nothing}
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
