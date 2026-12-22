import { html, nothing } from "lit";
import { html as staticHtml, unsafeStatic } from "lit/static-html.js";
import type { CleaningMode, CoverageSetting } from "./backend-contracts";
import type { WorkspaceIntent, WorkspaceState } from "./contracts";
import { PLAN_VIEWS_TAG, PLANS_SPACE_TAG, PRECISION_CONTROLS_TAG } from "./element-tags";
import { formatList } from "./localize";
import { coverageHint } from "./coverage-hint";
import { COVERAGES, MODES, coverageLabel, modeLabel, settingLabel } from "./plan-cadence";
import { homePinSwitch } from "./home-shortcuts";
import { icon, iconChevronRight, iconNoticeWarning } from "./icons";
import { iconPlus } from "./workflow-icons";
import { formatNumber, plansWithArea, type Translate } from "./plan-copy";
import { circleUnionArea, roomsTouchedByCircles } from "./area-review-metrics";
import { needsDraftConfirmation } from "./draft-navigation";
import { recovery, trackDraft as trackSavedDraft } from "./draft-recovery";
import { followRoomPage } from "./plan-heading";
import { SpaceView } from "./space-view";
// Plans' views, and Draw's precision controls, which the shell renders only
// in the draw workflow.
import "./plan-views";
import "./precision-controls";
import { zoneOverlapNotes } from "./zone-style";

// Plans' chunk: its views, and the shell's plan-only pieces: the plan
// heading's tools, Cancel and focus return, and Draw's recipes and hint.
export * from "./space-shell";
export { drawCancel, focusPlanTarget, planBack, planCancel, planTitle, planTools } from "./plan-heading";
export { drawRecipes } from "./draw-recipes";

/** What the shell's every render keeps in step: the draft kept on this device, and an open room's page. */
export const trackDraft = (shell: { state: WorkspaceState; readonly renderRoot: ParentNode }): void => {
  trackSavedDraft(shell);
  followRoomPage(shell);
};

// One hint for the tool in hand, chosen by the pointer that will use it;
// Move map needs none. The keyboard recipes are
// assistive text on the map (map-help.ts). The shell renders it under the
// phone sheet's tool rows; the panel renders it in the wide body.
export const drawHint = (t: Translate, state: WorkspaceState): string | null => {
  const floorToken = state.resources.areas.value?.floorToken;
  if (state.resources.areas.status === "error") {
    return t("v4_area_map_unavailable", "Home Assistant couldn't confirm the current floor. Try again before drawing.");
  }
  if (!floorToken) return t("v4_area_map_loading", "Checking the current map…");
  if (state.areaDraftFloorToken !== null && state.areaDraftFloorToken !== floorToken) {
    return t("v4_area_map_changed", "The map changed. Redraw this area on the current map before cleaning.");
  }
  const { tool } = state.draw;
  if (tool === "pan") return null;
  const coarse = window.matchMedia("(any-pointer: coarse)").matches;
  if (tool === "outline") {
    return coarse
      ? t("v4_points_hint_touch", "Tap to add points · two fingers to move the map")
      : t("v4_points_hint_pointer", "Click to add points · right-drag to move the map");
  }
  if (tool === "erase") return coarse
    ? t("v4_erase_hint_touch", "Drag to erase · two fingers to move the map")
    : t("v4_erase_hint_pointer", "Drag to erase · right-drag or Space-drag to move the map");
  return coarse
    ? t("v4_draw_hint_touch", "Drag to paint · two fingers to move the map")
    : t("v4_draw_hint_pointer", "Drag to paint · right-drag or Space-drag to move the map");
};

const planViewsTag = unsafeStatic(PLAN_VIEWS_TAG);
const precisionControlsTag = unsafeStatic(PRECISION_CONTROLS_TAG);

const eventValue = (event: Event): string => (event.currentTarget as HTMLInputElement).value;

export function recover(
  host: { state: WorkspaceState; requestUpdate(): void },
  emit: (intent: WorkspaceIntent) => void,
  t: Translate,
  draftOwner: object = host,
) {
  const offer = recovery(host.state);
  if (!offer) return nothing;
  return html`<section class="notice stack" aria-label=${t("v4_local_draft", "Unsaved draft")}>
    <span>${host.state.workflow === "plan"
      ? t("v4_restore_plan", "Continue your unsaved plan on this device?")
      : t("v4_restore_area", "Continue your unsaved area on this device?")}</span>
    <div class="toolbar">
      <button class="ms-btn ms-btn--secondary" @click=${() => {
        const current = recovery(host.state);
        if (current?.raw === offer.raw) { current.adopt(draftOwner); current.intents.forEach(emit); }
        host.requestUpdate();
      }}>${t("v4_restore_draft", "Restore draft")}</button>
      <button class="ms-btn" @click=${() => { offer.discard(draftOwner); host.requestUpdate(); }}>
        ${t("v4_discard_local", "Discard draft")}</button>
    </div>
  </section>`;
}

/** The Plans space: the plan picker, a plan's Run and Edit, Your areas, Draw and an area's review. */
export class MaticPlansSpaceV4 extends SpaceView {
  // The shell tracks edits across editor remounts and owns the storage baseline.
  declare draftOwner: object;
  readonly #beforeUnload = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    event.returnValue = true;
  };

  protected override updated(): void {
    if (this.isConnected && needsDraftConfirmation(this.state, { type: "open-workflow", workflow: "none" })) {
      window.addEventListener("beforeunload", this.#beforeUnload);
    } else {
      window.removeEventListener("beforeunload", this.#beforeUnload);
    }
  }

  override disconnectedCallback(): void {
    window.removeEventListener("beforeunload", this.#beforeUnload);
    super.disconnectedCallback();
  }

  #modeLabel(mode: CleaningMode): string {
    return modeLabel(this.tr, mode);
  }

  #coverageLabel(value: CoverageSetting): string {
    return coverageLabel(this.tr, value);
  }

  #areaReviewSummary() {
    const circles = this.state.draw.circles;
    if (!circles.length) return nothing;
    const area = new Intl.NumberFormat(this.state.locale, { maximumFractionDigits: 1 }).format(circleUnionArea(circles));
    const roomCatalog = this.state.resources.areas.value;
    const covered = roomCatalog ? roomsTouchedByCircles(circles, roomCatalog.rooms) : null;
    const names = covered?.length
      ? new Intl.ListFormat(this.state.locale, { type: "conjunction" }).formatToParts(covered.map((room) => room.name))
      : [];
    return html`<section class="stack" data-area-review-summary aria-label=${this.t("v4_area_review_summary", "Area summary")}>
      <p class="ms-meta"><strong>${this.t("v4_area_review_size", "Approximate size")}</strong>
        <span>${this.t("v4_inspect_square_metres", "{area} m²", { area })}</span></p>
      <div class="ms-meta">
        <strong>${this.t("v4_area_review_rooms", "Rooms covered")}</strong>
        ${covered === null
          ? html`<span>${this.t("v4_area_review_rooms_unavailable", "Room coverage is unavailable.")}</span>`
          : covered.length
            ? html`<p>${names.map((part) => part.type === "element" ? html`<bdi dir="auto">${part.value}</bdi>` : part.value)}</p>`
            : html`<span>${this.t("v4_area_review_no_rooms", "No rooms covered")}</span>`}
      </div>
    </section>`;
  }

  /**
   * The saved plans that clean a custom area, as one quiet line ("In 2 plans:
   * …"); none when no plan does or the plans aren't loaded.
   */
  #inPlans(areaId: string): string | null {
    const plans = plansWithArea(this.state.resources.plans.value?.plans, areaId);
    if (!plans.length) return null;
    const names = formatList(this.state.locale, plans);
    return plans.length === 1
      ? this.t("v4_area_in_plans_one", "In 1 plan: {plans}", { plans: names })
      : this.t("v4_area_in_plans", "In {count} plans: {plans}", { count: formatNumber(this.state.locale, plans.length), plans: names });
  }

  #line(text: string | null, tag: "small" | "p") {
    return text === null ? nothing : tag === "small" ? html`<small data-in-plans>${text}</small>` : html`<p class="ms-meta" data-in-plans>${text}</p>`;
  }

  #planViews() {
    const workflow = this.state.workflow === "plans" ? "plans" : "plan";
    return this.resource(this.state.resources.plans, staticHtml`<${planViewsTag}
      .state=${this.state}
      .localize=${this.localize}
    ></${planViewsTag}>`, workflow);
  }

  #draw() {
    // On a phone the sheet shows the hint under its tool rows, where it is
    // read at peek; here it would hide until the sheet opens.
    const hint = this.narrow ? null : drawHint(this.tr, this.state);
    // Draw only draws: the saved areas live in Your areas (owner, 2026-10-13).
    return html`
      <div class="stack">
        ${hint ? html`<p class="ms-meta draw-hint">${hint}</p>` : nothing}
        ${this.state.resources.areas.status === "error" ? html`<button class="ms-btn ms-btn--secondary" type="button"
          @click=${(event: Event) => this.state.resources.areas.problem === "area-module-unavailable"
            ? this.retry(event) : this.emit({ type: "open-workflow", workflow: "draw" })}>${this.t("v4_retry", "Try again")}</button>` : nothing}
        ${this.state.precisionOpen && !this.narrow ? staticHtml`<${precisionControlsTag} .state=${this.state} .localize=${this.localize}></${precisionControlsTag}>` : nothing}
      </div>
    `;
  }

  /** Highlights a row's area on the map while the row has focus or the pointer. */
  #focusArea(areaId: string | null): void {
    if ((this.state.areaFocus ?? null) !== areaId) this.emit({ type: "focus-area", areaId });
  }

  readonly #unfocusArea = (event: Event): void => {
    const next = (event as FocusEvent).relatedTarget as Element | null;
    if (!next?.closest?.("[data-area-row]")) this.#focusArea(null);
  };

  /**
   * Your areas (owner, 2026-10-13), as the plan picker: one row per saved
   * custom area on this floor with its setting and, when the map moved under
   * it, what it needs; New area last, the one way into Draw. Rows are held
   * while a command runs, with the toolbar's reason.
   */
  #areas() {
    const { status, value } = this.state.resources.areas;
    const copy = this.resourceCopy("areas");
    if (value === null && (status === "idle" || status === "loading")) return html`<div class="loading" role="status">${copy.loading}</div>`;
    const held = this.heldReason();
    const heldBy = held ? "areas-held-reason" : nothing;
    const disabled = held ? "true" : nothing;
    const go = (intent: WorkspaceIntent) => () => { if (!held) this.emit(intent); };
    const newArea = this.t("area_new", "New area");
    const problem = status === "error" ? html`
      <div class="problem" role="alert">${copy.unavailable}</div>
      <div class="toolbar"><button class="ms-btn ms-btn--secondary" type="button" @click=${(event: Event) => {
        if (this.state.resources.areas.problem === "area-module-unavailable") this.retry(event);
        else this.emit({ type: "open-workflow", workflow: "areas" });
      }}>${this.t("v4_retry", "Try again")}</button></div>
    ` : nothing;
    const areas = value?.areas ?? [];
    if (!areas.length) {
      return html`<div class="stack">
        ${problem}
        ${value === null && status === "error" ? nothing : html`<div class="ms-empty">
          <p>${this.t("v4_no_areas_hint", "Draw an area on the map to clean just that spot.")}</p>
          <button class="ms-btn ms-btn--primary" type="button" data-area-new aria-disabled=${disabled} aria-describedby=${heldBy} @click=${go({ type: "open-workflow", workflow: "draw" })}>${newArea}</button>
        </div>`}
        ${held ? html`<p class="ms-sr-only" id="areas-held-reason">${held}</p>` : nothing}
      </div>`;
    }
    return html`<div class="stack">
      ${problem}
      <p class="ms-meta">${this.t("v4_choose_area_map_detail", "Open an area here or tap it on the map to clean it or edit its boundaries and settings.")}</p>
      <ul class="ms-group" role="list" @focusout=${this.#unfocusArea} @mouseleave=${this.#unfocusArea}>
        ${areas.map((area) => {
          // As the area's screen reads it: changed, or unusable.
          const check = area.canRebind || area.status === "review";
          const redraw = !check && area.status !== "current";
          const zoneNotes = zoneOverlapNotes(value?.zones ?? [], (zone) => zone.areaIds.includes(area.id), (key, fallback) => this.t(key, fallback));
          return html`<li><button
            class="ms-row"
            type="button"
            data-area-row=${area.id}
            @focus=${() => this.#focusArea(area.id)}
            @mouseenter=${() => this.#focusArea(area.id)}
            aria-disabled=${disabled}
            aria-describedby=${heldBy}
            @click=${go({ type: "select-area", areaId: area.id, workflow: "areaReview" })}
          >
            <span class="ms-row__body">
              <span class="ms-row__title"><bdi>${area.name}</bdi></span>
              <span class="ms-row__detail">${settingLabel(this.tr, area)}</span>
              ${this.#line(this.#inPlans(area.id), "small")}
              ${check || redraw ? html`<span class="lines"><span class="line" data-tone="warning">${icon(iconNoticeWarning)}<span>${check
                ? this.t("v4_area_row_check", "Map changed · Check it before cleaning")
                : this.t("v4_area_row_redraw", "Redraw it before cleaning")}</span></span></span>` : nothing}
              ${zoneNotes.map((note) => html`<small data-zone-overlap>${note}</small>`)}
            </span>
            <span class="ms-row__trail">${icon(iconChevronRight, { directional: true })}</span>
          </button></li>`;
        })}
        <li><button class="ms-row" type="button" data-area-new aria-disabled=${disabled} aria-describedby=${heldBy} @click=${go({ type: "open-workflow", workflow: "draw" })}>
          <span class="ms-row__lead">${icon(iconPlus)}</span>
          <span class="ms-row__body"><span class="ms-row__title">${newArea}</span></span>
        </button></li>
      </ul>
      ${held ? html`<p class="ms-sr-only" id="areas-held-reason">${held}</p>` : nothing}
    </div>`;
  }

  #areaReview() {
    const draft = this.state.areaDraft;
    const areas = this.state.resources.areas;
    const needsReview = draft.canRebind || draft.status === "review";
    const reviewHasOutline = this.state.draw.outline?.closed === true && this.state.draw.outline.points.length >= 3;
    const reviewHasCircles = this.state.draw.circles.length > 0;
    const stale = !needsReview && (draft.status === "stale" || draft.status === "unknown");
    // Held while a command runs: fields stay focusable and say why.
    const held = this.heldReason();
    const heldBy = held ? "review-held-reason" : nothing;
    const disabled = held ? "true" : nothing;
    return html`
      <div class="stack">
        ${needsReview ? html`<div class="notice" data-tone="warning" role="status">${reviewHasOutline
          ? this.t("area_review_outline_required", "The map changed since this area was saved. Check its outline on the current map, then confirm it or redraw it.")
          : reviewHasCircles
            ? this.t("area_review_circles_required", "The map changed since this area was saved. Check its circles on the current map, then confirm them or redraw the area.")
            : this.t("area_review_geometry_unavailable", "The map changed since this area was saved, and its saved shape can't be shown. Redraw the area.")}</div>` : nothing}
        ${stale ? html`<div class="problem" role="alert">${this.t("area_redraw_required", "Home Assistant can't use this area as it was saved, so redraw it.")}</div>` : nothing}
        ${this.#areaReviewSummary()}
        ${areas.status === "error" ? html`
          <div class="stack">
            <div class="problem" role="alert">${this.resourceCopy("areaReview").unavailable}</div>
            <div class="toolbar"><button class="ms-btn ms-btn--secondary" type="button" @click=${(event: Event) => {
              if (areas.problem === "area-module-unavailable") this.retry(event);
              else this.emit({ type: "open-workflow", workflow: "areaReview" });
            }}>${this.t("v4_retry", "Try again")}</button></div>
          </div>
        ` : nothing}
        ${draft.id === null && this.state.areaOrigin === "home" ? nothing : html`<label class="field ms-field">${this.t("area_name", "Area name")}
          <input maxlength="128" autocomplete="off" .value=${draft.name} ?readonly=${Boolean(held)} aria-disabled=${disabled} aria-describedby=${heldBy} @input=${(event: Event) => { if (!held) this.emit({ type: "patch-area-draft", patch: { name: eventValue(event) } }); }}>
        </label>`}
        <div class="ms-split">
          <label class="field ms-field">${this.t("v4_cleaning_system", "Cleaning mode")}
            <select class="ms-select" .value=${draft.cleaningMode} aria-disabled=${disabled} aria-describedby=${heldBy} @change=${(event: Event) => {
              if (held) { (event.currentTarget as HTMLSelectElement).value = draft.cleaningMode; return; }
              this.emit({ type: "patch-area-draft", patch: { cleaningMode: eventValue(event) as CleaningMode } });
            }}>${MODES.map((mode) => html`<option value=${mode} ?selected=${mode === draft.cleaningMode}>${this.#modeLabel(mode)}</option>`)}</select>
          </label>
          ${draft.cleaningMode === "mop" ? nothing : html`<label class="field ms-field">${this.t("vacuum_coverage", "Vacuum coverage")}
            <select class="ms-select" .value=${draft.coverageSetting} aria-disabled=${disabled} aria-describedby=${heldBy} @change=${(event: Event) => {
              if (held) { (event.currentTarget as HTMLSelectElement).value = draft.coverageSetting; return; }
              this.emit({ type: "patch-area-draft", patch: { coverageSetting: eventValue(event) as CoverageSetting } });
            }}>${COVERAGES.map((option) => html`<option value=${option} ?selected=${option === draft.coverageSetting}>${this.#coverageLabel(option)}</option>`)}</select>
          </label>`}
        </div>
        ${coverageHint(this.tr, draft.cleaningMode, draft.coverageSetting)}
        ${draft.id === null ? html`<label class="ms-check">
          <input
            type="checkbox"
            aria-label=${this.t("v4_smart_stop_for_area", "Smart Stop for {area}", { area: draft.name || this.t("v4_smart_stop_area_fallback", "this area") })}
            aria-disabled=${disabled}
            .checked=${draft.smartStop}
            @change=${(event: Event) => {
              const control = event.currentTarget as HTMLInputElement;
              if (held) { control.checked = draft.smartStop; return; }
              this.emit({ type: "patch-area-draft", patch: { smartStop: control.checked } });
            }}
          >
          <span>${this.t("v4_smart_stop_area_hint", "Finish this area before docking.")}</span>
        </label>` : nothing}
        ${this.#line(draft.id === null ? null : this.#inPlans(draft.id), "p")}
        ${held ? html`<p class="ms-sr-only" id="review-held-reason">${held}</p>` : nothing}
        ${draft.id === null ? nothing : homePinSwitch(this.tr, this.state, { kind: "area", id: draft.id }, (intent) => this.emit(intent))}
      </div>
    `;
  }

  protected override render() {
    switch (this.state.workflow) {
      case "plans":
      case "plan": return html`${recover(this, this.emit, this.tr, this.draftOwner)}${this.#planViews()}`;
      case "areas": return this.#areas();
      case "draw": return html`${this.narrow ? nothing : recover(this, this.emit, this.tr, this.draftOwner)}${this.#draw()}`;
      case "areaReview": return html`${recover(this, this.emit, this.tr, this.draftOwner)}${this.#areaReview()}`;
      default: return nothing;
    }
  }
}

if (!customElements.get(PLANS_SPACE_TAG)) {
  customElements.define(PLANS_SPACE_TAG, MaticPlansSpaceV4);
}
