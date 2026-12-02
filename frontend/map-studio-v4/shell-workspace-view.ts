import { nothing } from "lit";
import { html, unsafeStatic } from "lit/static-html.js";
import { SPACE_TAGS } from "./element-tags";
import type {
  Localize, NoticePlaceholders, NoticeTone, NoButtonAction, PrimaryAction, WorkspaceIntent, WorkspaceNotice, WorkspaceState, Workflow,
  AcknowledgeQueueUncertainAction, DeleteSharedCadenceAction, QueueChangeAction, ResetCadenceAction, SaveSettled,
} from "./contracts";
import type { MaticBackend } from "./backend";
import type { LazyChunk, ChunkStatus, ChunkStatusCopy } from "./lazy-chunk";
import { parentOf, spaceOf, type Space as WorkflowSpace } from "./spaces";
import { icon, iconBack, iconClose, iconDiagnostics, iconNoticeError, iconNoticeSuccess, iconNoticeWarning } from "./icons";
import { chunkStatus } from "./lazy-chunk";
import { homeState, homeWorkflowCopy, robotName } from "./shell-presentation";

type SpaceModule = typeof import("./space-shell");

export interface ShellWorkspaceViewHost {
  readonly state: WorkspaceState; readonly dates: import("./contracts").DateFormat | undefined;
  readonly t: (key: string, fallback: string, placeholders?: NoticePlaceholders) => string;
  readonly localize: Localize | undefined;
  readonly home: LazyChunk<typeof import("./home-space")>; readonly plans: LazyChunk<typeof import("./plans-space")>;
  readonly shared: (state: WorkspaceState) => SpaceModule | undefined;
  readonly intent: (intent: WorkspaceIntent) => void;
  readonly action: (action: PrimaryAction) => void;
  readonly leave: (intent: WorkspaceIntent, launcher: EventTarget | null) => void;
  readonly entry: (state: WorkspaceState) => unknown; readonly tools: (workflow: Workflow) => ChunkStatus;
  readonly workflowStatusCopy: (workflow: Workflow) => ChunkStatusCopy | undefined; readonly retry: (event: Event) => void;
  readonly dispatchAction: (action: string | ResetCadenceAction | DeleteSharedCadenceAction | QueueChangeAction | AcknowledgeQueueUncertainAction, settled?: SaveSettled) => void;
  readonly closeNotice: () => void; readonly captureDialogLauncher: (event: Event) => void;
  readonly backend: MaticBackend | null; readonly renderRoot: ShadowRoot;
}

const NOTICE_ICONS: Readonly<Record<NoticeTone, typeof iconDiagnostics>> = {
  info: iconDiagnostics, success: iconNoticeSuccess, warning: iconNoticeWarning, error: iconNoticeError,
};

const chunkOf = (state: WorkspaceState): WorkflowSpace | "robot" => state.workflow === "robot" ? "robot" : spaceOf(state.workflow, state);

export class ShellWorkspaceView {
  constructor(private readonly host: ShellWorkspaceViewHost) {}

  noticeBody(notice: WorkspaceNotice, close: () => void, label: string) {
    return html`${icon(NOTICE_ICONS[notice.tone])}<span class="notice-text">${this.host.t(notice.key, notice.fallback, notice.placeholders)}</span><button
      class="ms-btn ms-btn--icon"
      type="button"
      aria-label=${label}
      @click=${close}
    >${icon(iconClose)}</button>`;
  }


  actionButton(action: PrimaryAction | NoButtonAction, classes: string, reasonId: string) {
    if (!("label" in action)) return nothing;
    const label = action.labelKey ? this.host.t(action.labelKey, action.label, action.labelPlaceholders) : action.label;
    const reason = !action.enabled && action.reason
      ? (action.reasonKey
        ? this.host.shared(this.host.state)?.actionReason(this.host.t, action, reasonId === "primary-reason", this.host.intent)
          ?? this.host.t(action.reasonKey, action.reason, action.reasonPlaceholders)
        : action.reason)
      : null;
    // A link primary opens its page itself.
    if (action.kind === "link") return html`<a class=${classes} href=${action.href ?? "#"}>${label}</a>`;
    return html`
      <button
        class=${classes}
        type="button"
        aria-disabled=${action.enabled ? nothing : "true"}
        aria-describedby=${reason ? reasonId : nothing}
        data-redraw=${action.id === "redraw" ? "" : nothing}
        aria-label=${action.id === "run-plan" ? this.host.t("v4_action_run_plan_named", "Run plan {plan}", { plan: this.host.state.planDraft.name }) : nothing}
        @click=${() => this.host.action(action)}
      >${label}</button>
      ${reason ? html`<p class="action-reason" id=${reasonId}>${reason}</p>` : nothing}
    `;
  }


  actionBar(state: WorkspaceState, primary: PrimaryAction | NoButtonAction | null, secondary: PrimaryAction | null, tertiary: PrimaryAction | null) {
    // The rooms in run order, then the dock.
    const summary = primary?.enabled && state.workflow === "rooms" && primary.id === "clean-rooms"
      ? this.host.home.value?.roomsSummary(this.host.t, state) ?? ""
      : "";
    const editing = state.workflow === "plan" && state.planView === "edit";
    // Draw pairs Cancel with its primary too.
    const drawing = state.workflow === "draw" && !secondary;
    // The area review pairs Redraw, first, with its primary.
    const reviewing = secondary?.id === "redraw";
    // No bar when it would be empty: idle home has none.
    if (!summary && !editing && !drawing && !(primary && "label" in primary) && !secondary && !tertiary) return nothing;
    const leave = (intent: WorkspaceIntent, launcher: EventTarget | null) => this.host.leave(intent, launcher);
    const second = secondary ? this.actionButton(secondary, "ms-btn ms-btn--block ms-btn--lg ms-btn--secondary", "secondary-reason") : nothing;
    return html`
      <div class=${editing || drawing || reviewing ? "action-bar paired" : "action-bar"}>
        ${summary ? html`<p class="action-summary">${summary}</p>` : nothing}
        ${editing ? this.host.plans.value?.planCancel(state, primary, this.host.t, leave) : drawing ? this.host.plans.value?.drawCancel(state, this.host.t, leave) : nothing}
        ${reviewing ? second : nothing}
        ${primary ? this.actionButton(primary, "ms-btn ms-btn--block ms-btn--lg ms-btn--primary", "primary-reason") : nothing}
        ${reviewing ? nothing : second}
        ${tertiary ? this.actionButton(tertiary, "ms-btn ms-btn--block ms-btn--lg ms-btn--secondary", "tertiary-reason") : nothing}
      </div>
    `;
  }


  floorSwitcher(state: WorkspaceState) {
    const historyFloors = state.resources.history.value?.floors || [];
    const floorChoices = historyFloors.length
      ? historyFloors.map((floor, index) => ({
        id: floor.active ? "current" : floor.id,
        label: `${floor.label || (floor.active
          ? this.host.t("v4_current_floor", "Current floor")
          : this.host.t("v4_saved_floor", "Saved floor {number}", { number: floor.ordinal ?? index + 1 }))}${
          !floor.active && floor.snapshots.length === 0
            ? ` · ${this.host.t("v4_floor_not_captured", "No saved map for this floor yet")}`
            : ""
        }`,
        disabled: !floor.active && floor.snapshots.length === 0,
      }))
      : [{ id: state.selection.floorId, label: state.floor.displayName, disabled: false }];
    if (floorChoices.length <= 1) return nothing;
    return html`
      <select
        class="ms-select"
        slot="floor"
        data-map-control
        name="map-floor"
        aria-label=${this.host.t("v4_choose_floor", "Choose floor")}
        .value=${state.selection.floorId}
        @change=${(event: Event) => this.host.intent({
          type: "set-floor",
          floorId: (event.currentTarget as HTMLSelectElement).value,
        })}
      >${floorChoices.map((floor) => html`
        <option value=${floor.id} ?selected=${floor.id === state.selection.floorId} ?disabled=${floor.disabled}>${floor.label}</option>
      `)}</select>
    `;
  }


  workflowBody(state: WorkspaceState, narrow: boolean) {
    if (state.workflow === "none") return this.host.entry(state);
    const tools = this.host.tools(state.workflow);
    if (tools !== "ready") {
      // A phone's draw sheet rests at peek, with the body below it, so the
      // line, loading or failed, sits in .sheet-tools, above the drawing tools
      // so they stay put when it goes.
      return narrow && state.workflow === "draw"
        ? nothing
        : chunkStatus(tools, this.host.localize, this.host.retry, this.host.workflowStatusCopy(state.workflow));
    }
    const tag = unsafeStatic(SPACE_TAGS[chunkOf(state)]);
    return html`<${tag}
      .state=${state}
      .backend=${this.host.backend}
      .localize=${this.host.localize}
      .dates=${this.host.dates}
      .retry=${this.host.retry}
      .narrow=${narrow}
      .mapCanvas=${state.workflow === "robot" ? this.host.renderRoot.querySelector(".map-canvas") : null}
      @matic-workspace-intent=${this.host.captureDialogLauncher}
      @matic-plan-run=${(event: CustomEvent<{ readonly planId: string }>) => {
        this.host.intent({ type: "select-plan", planId: event.detail.planId });
        this.host.dispatchAction("run-plan");
      }}
    ></${tag}>`;
  }

  // The heading and notice slot sit outside the scroller, so they stay put
  // and never cover a control the body scrolls into view.
  // Back: a chevron with the parent's name, to where Escape and browser Back
  // go (spaces.ts parentOf). A space's root has none, and Edit has Cancel.
  back(state: WorkspaceState) {
    const parent = parentOf(state);
    if (parent === null || (state.workflow === "plan" && state.planView === "edit")) return nothing;
    // A redraw goes back to its area by the area's own name.
    const name = parent === "areaReview" ? state.areaDraft.name : this.workflowCopy({ ...state, workflow: parent }).title;
    return html`<button
      class="panel-back ms-btn ms-btn--secondary"
      type="button"
      aria-label=${this.host.t("v4_back_to", "Back to {name}", { name })}
      data-dialog-launcher="discardDraft"
      @click=${(event: Event) => this.host.leave(parent === "areaReview"
        ? { type: "select-area", areaId: state.areaDraft.id, workflow: "areaReview" } : { type: "open-workflow", workflow: parent },
      event.currentTarget)}
    >${icon(iconBack, { directional: true })}<span class="ms-btn__label"><bdi>${name}</bdi></span></button>`;
  }

  panelTop(state: WorkspaceState) {
    const plan = state.workflow === "plan";
    const title = this.workflowCopy(state).title;
    return html`
      <div class="panel-top">
        <div class="panel-heading">
          ${this.back(state)}
          <h2 id="workspace-title" class=${state.workflow === "none" ? "ms-sr-only" : nothing} tabindex="-1">${(plan && this.host.plans.value?.planTitle(state, title, this.host.t)) || (state.workflow === "areaReview" && state.areaDraft.id !== null ? html`<bdi>${title}</bdi>` : title)}</h2>
          ${plan ? this.host.plans.value?.planTools(state, this.host.localize, this.host.captureDialogLauncher) : nothing}
        </div>
        ${state.notice ? html`<div class="notice" data-notice-slot data-tone=${state.notice.tone}>${this.noticeBody(state.notice, this.host.closeNotice, this.host.t("v4_close", "Close"))}</div>` : nothing}
      </div>
    `;
  }

  panel(state: WorkspaceState, narrow: boolean) {
    const { description } = this.workflowCopy(state);
    // Home's demoted cards need a reason even when its visible copy is concise.
    const heldReason = state.workflow === "none" && !description && state.smartStop && homeState(state) === "read-only"
      ? this.host.t("v4_live_read_only_held_reason", "Cleaning is unavailable while the map is read only.")
      : "";
    return html`
      ${description ? html`<p class="panel-description" id=${state.workflow === "none" ? "home-reason" : nothing}>${description}</p>` : nothing}
      ${heldReason ? html`<span class="ms-sr-only" id="home-reason">${heldReason}</span>` : nothing}
      ${this.workflowBody(state, narrow)}
    `;
  }

  workflowCopy(state: WorkspaceState): { readonly title: string; readonly description: string } {
    if (state.workflow === "none") return homeWorkflowCopy(state, this.host.localize);
    const copy = this.host.shared(state)?.workflowCopy(state, this.host.localize);
    if (copy) return copy;
    const title = state.workflow === "plan"
      ? state.planView === "run" ? state.planDraft.name
        : state.planDraft.id ? this.host.t("v4_edit_plan", "Edit plan") : this.host.t("v4_new_plan", "New plan")
      : state.workflow === "rooms" ? this.host.t("v4_choose_rooms", "Choose rooms")
        : state.workflow === "draw" ? this.host.t("v4_draw_area", "Draw an area")
          : state.workflow === "plans" ? this.host.t("v4_space_plans", "Plans")
            : state.workflow === "areas" ? this.host.t("v4_your_areas", "Your areas")
              : state.workflow === "areaReview" ? this.host.t("v4_name_this_area", "Name this area")
                : state.workflow === "history" ? this.host.t("v4_map_history", "Map history")
                  : state.workflow === "robot" ? robotName(state) ?? this.host.t("v4_robot_settings", "Robot settings")
                    : state.workflow === "photos" ? this.host.t("v4_photos", "Photos")
                      : this.host.t("v4_space_activity", "Activity");
    return { title, description: "" };
  }


}
