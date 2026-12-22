import { leavePlanEditor, roomSheetOpen } from "./draft-navigation";
import { LitElement, css, html, nothing } from "lit";
import type { PropertyValues } from "lit";
import { html as staticHtml, unsafeStatic } from "lit/static-html.js";
import { controls } from "./controls";
import { icon, iconBack } from "./icons";
import { iconOverflow } from "./workflow-icons";
import { base, tokens } from "./tokens";
import type { Localize, NoButtonAction, PrimaryAction, WorkspaceIntent, WorkspaceState } from "./contracts";
import { PLAN_TOOLS_TAG, PLAN_VIEWS_TAG, PLANS_SPACE_TAG } from "./element-tags";
import { WORKSPACE_INTENT_EVENT } from "./map-canvas";
import { MenuController } from "./menu-controller";
import { deleteSubject, heldReasonKey, initialWorkspaceState } from "./state";
import { translate } from "./localize";
import type { Translate } from "./plan-copy";

/** Heading actions for plans and saved custom areas. */
class MaticPlanToolsV4 extends LitElement {
  static override properties = {
    state: { attribute: false },
    localize: { attribute: false },
  };

  // `display: contents` lays the button and its reason line into the
  // heading's own row, so the line can wrap below the whole heading.
  static override styles = [tokens, base, controls, css`
:host { display: contents; }
.more { position: relative; margin-inline-start: auto; }
/* It opens in Edit's place, under the pointer that just pressed Edit: a hover
   fade would still be running when the next press lands. */
.more > .ms-btn { transition: none; }
.reason { flex-basis: 100%; text-align: end; }
.menu { position: absolute; z-index: 18; inset-block-start: calc(100% + var(--ms-space-1)); inset-inline-end: 0; display: grid; min-inline-size: 14rem; padding: var(--ms-space-1); }
.menu .ms-row { justify-content: flex-start; inline-size: 100%; }
.menu .reason { padding: var(--ms-space-1) var(--ms-space-3); text-align: start; }
`];

  state: WorkspaceState = initialWorkspaceState();
  localize?: Localize;

  #t(key: string, fallback: string, placeholders?: Readonly<Record<string, string>>): string {
    return translate(this.localize, key, fallback, placeholders);
  }

  // Dispatched from `from` so the shell finds the launcher on the event path.
  #intent(intent: WorkspaceIntent, from: EventTarget = this): void {
    from.dispatchEvent(new CustomEvent(WORKSPACE_INTENT_EVENT, { detail: intent, bubbles: true, composed: true }));
  }

  readonly #menu = new MenuController(this, ".more", "> button");

  protected override willUpdate(changed: PropertyValues<this>): void {
    const previous = changed.get("state");
    if (previous && (previous.workflow !== this.state.workflow || previous.planView !== this.state.planView
      || previous.areaDraft.id !== this.state.areaDraft.id || previous.planDraft.id !== this.state.planDraft.id
      || !deleteSubject(this.state, this.#dialog))) this.#menu.open = false;
  }

  get #dialog() {
    return this.state.workflow === "areaReview" ? "confirmDeleteArea" as const : "confirmDeletePlan" as const;
  }

  // Delete waits for an unsaved edit and for any command still pending: a
  // write asked for then would be refused while the dialog closed as if it
  // had been sent.
  #deleteReason(): string | null {
    if (this.state.workflow === "areaReview") {
      const held = heldReasonKey(this.state);
      if (held) return this.#t(held.reasonKey, held.reason);
      return this.state.areaDraft.dirty || this.state.draw.dirty
        ? this.#t("v4_delete_plan_unsaved", "Save or discard your changes first.") : null;
    }
    const { command, pendingAction, planDraft } = this.state;
    if (pendingAction === "save-plan") return this.#t("v4_reason_plan_saving", "Waiting for Home Assistant to save the plan.");
    if (planDraft.dirty) return this.#t("v4_delete_plan_unsaved", "Save or discard your changes first.");
    return command === "pending" ? this.#t("v4_reason_robot_operation_waiting", "Waiting for the robot to finish what it's doing.") : null;
  }

  #delete(event: Event): void {
    if (this.#deleteReason() || !deleteSubject(this.state, this.#dialog)) return;
    const launcher = (event.currentTarget as HTMLElement).closest(".more")?.querySelector("button");
    this.#menu.close(false);
    this.#intent({ type: "open-dialog", dialog: this.#dialog }, launcher ?? this);
  }

  protected override render() {
    const { planView, planDraft, pendingAction } = this.state;
    if (this.state.workflow === "plan" && planView === "run") {
      const reason = pendingAction === "save-plan"
        ? this.#t("v4_reason_plan_saving", "Waiting for Home Assistant to save the plan.")
        : pendingAction === "run-plan"
          ? this.#t("v4_reason_run_plan_checking", "Waiting for Home Assistant to check the next run.")
          : null;
      return html`
        <button
          class="ms-btn ms-btn--secondary"
          type="button"
          aria-label=${this.#t("v4_edit_plan_named", "Edit {plan}", { plan: planDraft.name })}
          aria-disabled=${reason ? "true" : nothing}
          aria-describedby=${reason ? "edit-reason" : nothing}
          @click=${() => { if (!reason) this.#intent({ type: "set-plan-view", view: "edit" }); }}
        >${this.#t("v4_edit", "Edit")}</button>
        ${reason ? html`<p class="reason ms-meta" id="edit-reason">${reason}</p>` : nothing}
      `;
    }
    // Delete is the plan's, so a room's page leaves it out.
    if (!deleteSubject(this.state, this.#dialog) || roomSheetOpen(this.state)) return nothing;
    const held = this.#deleteReason();
    return html`
      <div class="more" @keydown=${this.#menu.keydown} @focusout=${this.#menu.focusout}>
        <button
          class="ms-btn ms-btn--icon"
          type="button"
          aria-label=${this.#t("v4_more_actions", "More actions")}
          aria-haspopup="menu"
          aria-expanded=${String(this.#menu.open)}
          data-dialog-launcher=${this.#dialog}
          @click=${() => this.#menu.toggle()}
        >${icon(iconOverflow)}</button>
        ${this.#menu.open ? html`
          <div class="menu ms-surface ms-surface--overlay" @mousedown=${(event: Event) => event.preventDefault()}>
            <div role="menu" aria-label=${this.#t("v4_more_actions", "More actions")}><button
              class="ms-row ms-row--menu"
              type="button"
              role="menuitem"
              tabindex="-1"
              aria-disabled=${held ? "true" : nothing}
              aria-describedby=${held ? "delete-reason" : nothing}
              @click=${this.#delete}
            >${this.state.workflow === "areaReview" ? this.#t("v4_delete_area_action", "Delete area") : this.#t("plan_delete", "Delete")}</button></div>
            ${held ? html`<p class="reason ms-meta" id="delete-reason">${held}</p>` : nothing}
          </div>
        ` : nothing}
      </div>
    `;
  }
}

if (!customElements.get(PLAN_TOOLS_TAG)) customElements.define(PLAN_TOOLS_TAG, MaticPlanToolsV4);

// The shell's plan-only pieces load with the Plans space, since only its
// workflows show them.

/** The room or custom area whose page is open over the plan, by name. */
const openRoomName = (state: WorkspaceState): string | null => {
  if (!roomSheetOpen(state)) return null;
  const key = state.expandedRoom ?? "";
  if (!key.startsWith("area:")) return state.resources.plans.value?.rooms.find((room) => room.roomId === key)?.name ?? null;
  const id = key.slice("area:".length);
  return state.resources.areas.value?.areas.find((area) => area.id === id)?.name
    ?? state.planDraft.areas.find((area) => area.areaId === id)?.name ?? null;
};

// The plan's one heading: the open room, else the plan by its own name and a
// chip that says it has unsaved changes; a new plan has no name yet.
export const planTitle = (state: WorkspaceState, title: string, t: Translate) => {
  const room = openRoomName(state);
  if (room !== null) return html`<bdi>${room}</bdi>`;
  const name = state.planDraft.id === null ? "" : state.planDraft.name.trim();
  return html`${name ? html`<bdi>${name}</bdi>` : title}${state.planDraft.id && state.planDraft.dirty
    ? html` <span class="ms-chip">${t("v4_plan_unsaved", "Unsaved changes")}</span>` : nothing}`;
};

/** Back from a room's page to the plan. The plan's own Edit view has Done or Cancel instead. */
export const planBack = (state: WorkspaceState, intent: (intent: WorkspaceIntent) => void, t: Translate) => {
  if (!roomSheetOpen(state)) return nothing;
  const name = state.planDraft.name.trim() || (state.planDraft.id ? t("v4_edit_plan", "Edit plan") : t("v4_new_plan", "New plan"));
  return html`<button
    class="panel-back ms-btn ms-btn--secondary"
    type="button"
    aria-label=${t("v4_back_to", "Back to {name}", { name })}
    @click=${() => intent({ type: "set-plan-view", view: "edit", roomId: null })}
  >${icon(iconBack, { directional: true })}<span class="ms-btn__label"><bdi>${name}</bdi></span></button>`;
};

const openPages = new WeakMap<object, string | null>();

/** A room's page that opens over the plan is named by the panel's heading, so the heading takes focus. */
export const followRoomPage = (shell: { readonly state: WorkspaceState; readonly renderRoot: ParentNode }): void => {
  const page = roomSheetOpen(shell.state) ? shell.state.expandedRoom : null;
  const before = openPages.get(shell) ?? null;
  openPages.set(shell, page);
  if (page !== null && page !== before) shell.renderRoot.querySelector<HTMLElement>("#workspace-title")?.focus({ preventScroll: true });
};

const planToolsTag = unsafeStatic(PLAN_TOOLS_TAG);

// The heading's tools; `capture` is the shell's launcher capture for the
// dialogs they open.
export const planTools = (state: WorkspaceState, localize: Localize | undefined, capture: (event: Event) => void) => staticHtml`<${planToolsTag}
  .state=${state}
  .localize=${localize}
  @matic-workspace-intent=${capture}
></${planToolsTag}>`;

/**
 * Done or Cancel returns to Run, or to the picker for a new
 * plan, asking first when there are edits. Only a save in flight holds it,
 * and then Save's own reason line, when shown, is Cancel's too.
 */
export const planCancel = (
  state: WorkspaceState,
  primary: PrimaryAction | NoButtonAction | null,
  t: Translate,
  leave: (intent: WorkspaceIntent, launcher: EventTarget | null) => void,
) => {
  const busy = state.pendingAction === "save-plan";
  const done = state.planDraft.id !== null && !state.planDraft.dirty;
  const reasonId = primary?.id === "save-plan" ? "primary-reason" : "cancel-reason";
  return html`
    <button
      class=${done ? "ms-btn ms-btn--block ms-btn--lg ms-btn--primary" : "ms-btn ms-btn--block ms-btn--lg ms-btn--secondary"}
      type="button"
      data-dialog-launcher="discardDraft"
      aria-disabled=${busy ? "true" : nothing}
      aria-describedby=${busy ? reasonId : nothing}
      @click=${(event: Event) => {
        if (!busy) leave(leavePlanEditor(state), event.currentTarget);
      }}
    >${done ? t("v4_action_done", "Done") : t("v4_cancel", "Cancel")}</button>
    ${busy && reasonId === "cancel-reason" ? html`<p class="action-reason" id=${reasonId}>${t("v4_reason_plan_saving", "Waiting for Home Assistant to save the plan.")}</p>` : nothing}
  `;
};

// Draw's Cancel: Your areas for a new area (its one
// way in, owner 2026-10-13), the area's review when it opened from Redraw,
// which also reloads the saved outline. Dirty drafts ask first through the
// launcher's discardDraft.
export const drawCancel = (
  state: WorkspaceState,
  t: Translate,
  leave: (intent: WorkspaceIntent, launcher: EventTarget | null) => void,
) => html`
    <button
      class="ms-btn ms-btn--block ms-btn--lg ms-btn--secondary"
      type="button"
      data-dialog-launcher="discardDraft"
      @click=${(event: Event) => leave(drawExit(state), event.currentTarget)}
    >${t("v4_cancel", "Cancel")}</button>
  `;

/** Where Draw's Back and Cancel go: the saved area, Home, or Your areas. */
const drawExit = (state: WorkspaceState): WorkspaceIntent =>
  state.areaDraft.id !== null
    ? { type: "select-area", areaId: state.areaDraft.id, workflow: "areaReview" }
    : { type: "open-workflow", workflow: state.areaOrigin === "home" ? "none" : "areas" };

/**
 * Where focus goes after leaving a plan view: Review to the room it opened, a step back from Edit to Run's Edit
 * button, a step back to the picker to that plan's row or, from Your areas, its row. Anything else, or a
 * launcher that is gone, leaves the shell to take the heading.
 */
const planFocusTarget = (previous: WorkspaceState, state: WorkspaceState, root: ParentNode): HTMLElement | null | undefined => {
  const panel = root.querySelector(PLANS_SPACE_TAG)?.shadowRoot;
  // Done or Cancel from a redraw lands on the review's Redraw.
  if (previous.workflow === "draw" && state.workflow === "areaReview") {
    return previous.areaDraft.id !== null
      ? root.querySelector("[data-redraw]") ?? panel?.querySelector("[data-redraw]")
      : null;
  }
  // Back to Your areas lands on the area it left, else on New area.
  if (state.workflow === "areas") {
    const area = previous.areaDraft.id;
    return (area && panel?.querySelector<HTMLElement>(`[data-area-row="${CSS.escape(area)}"]`)) || panel?.querySelector<HTMLElement>("[data-area-new]");
  }
  if (previous.workflow === "draw") return null;
  const views = panel?.querySelector(PLAN_VIEWS_TAG)?.shadowRoot;
  // Run's rows are never open, so an open room on entering Edit is Review's: its sheet, or its row.
  if (state.workflow === "plan" && state.planView === "edit" && state.expandedRoom) {
    return roomSheetOpen(state) ? root.querySelector<HTMLElement>("#workspace-title") : views?.querySelector(`[data-room-disclosure="${CSS.escape(state.expandedRoom)}"]`);
  }
  if (state.workflow === "plan" && previous.planView === "edit") {
    return root.querySelector(PLAN_TOOLS_TAG)?.shadowRoot?.querySelector("button");
  }
  // Back from Your areas lands on the picker's Custom areas row.
  if (state.workflow === "plans" && previous.workflow === "areas") return views?.querySelector<HTMLElement>('[data-launcher="areas"]');
  const row = previous.selection.planId;
  return state.workflow === "plans" && row ? views?.querySelector(`[data-plan-row="${CSS.escape(row)}"]`) : null;
};

/** Focuses that control when the shell's `visible` test passes; false leaves focus to the shell. */
export const focusPlanTarget = (
  previous: WorkspaceState,
  state: WorkspaceState,
  root: ParentNode,
  visible: (element: HTMLElement | null | undefined) => element is HTMLElement,
): boolean => {
  // The deferred heading focus must not interrupt typing in the new view.
  const panel = root.querySelector(PLANS_SPACE_TAG)?.shadowRoot;
  if (state.workflow === "areaReview" && panel?.activeElement) return true;
  if (state.workflow === "plan" && state.planView === "edit"
    && panel?.querySelector(PLAN_VIEWS_TAG)?.shadowRoot?.activeElement) return true;
  const target = planFocusTarget(previous, state, root);
  if (!visible(target)) return false;
  target.scrollIntoView({ block: "nearest" });
  target.focus({ preventScroll: true });
  return true;
};
