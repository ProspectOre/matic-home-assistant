import { css, html, nothing } from "lit";
import { html as staticHtml, unsafeStatic } from "lit/static-html.js";
import type { WorkspaceIntent, WorkspaceState } from "./contracts";
import { PLAN_VIEWS_TAG, PLANS_SPACE_TAG } from "./element-tags";
import { formatList } from "./localize";
import { areaGroups, sheetStyles } from "./plan-room-sheet";
import { settingLabel } from "./plan-cadence";
import { homePinSwitch } from "./home-shortcuts";
import { icon, iconChevronRight, iconNoticeWarning } from "./icons";
import { iconPlus } from "./workflow-icons";
import { formatNumber, plansWithArea, type Translate } from "./plan-copy";
import { circleUnionArea, roomsTouchedByCircles } from "./area-review-metrics";
import { needsDraftConfirmation } from "./draft-navigation";
import { recovery } from "./draft-recovery";
import { SpaceView } from "./space-view";
// Plans' views, and Draw's precision controls, which the shell renders only
// in the draw workflow.
import "./plan-views";
import "./precision-controls";
import { zoneControls } from "./zone-draw";
import { zoneLabel, zoneOverlapNotes } from "./zone-style";
import { messageText } from "./message-text";

// Plans' chunk: its views, and the shell's plan-only pieces: the plan
// heading's tools, Done and focus return, and Draw's recipes and hint.
export * from "./space-shell";
export { focusPlanTarget, planDone, planTools } from "./plan-heading";
export { drawRecipes } from "./draw-recipes";
/** What the shell's every render keeps in step: the draft kept on this device. */
export { trackDraft } from "./draft-recovery";


// One hint for the tool in hand and how far the drawing is, worded for the
// pointer that will use it; Move map needs none. The keyboard recipes are
// assistive text on the map (map-help.ts).
export const drawHint = (t: Translate, state: WorkspaceState): string | null => {
  const floorToken = state.resources.areas.value?.floorToken;
  if (state.resources.areas.status === "error") {
    return t("v4_area_map_unavailable", "Home Assistant couldn't confirm the current floor. Try again before drawing.");
  }
  if (!floorToken) return t("v4_area_map_loading", "Checking the current map…");
  const { zone } = state.areaDraft;
  if (state.areaDraftFloorToken !== null && state.areaDraftFloorToken !== floorToken) {
    // "Add zone" gives a zone's own reason.
    if (zone) return null;
    return t("v4_area_map_changed", "The map changed. Redraw this area on the current map.");
  }
  const { tool } = state.draw;
  if (tool === "pan") return null;
  const coarse = window.matchMedia("(any-pointer: coarse)").matches;
  if (tool === "outline") {
    const placed = state.draw.outline?.points.length ?? 0;
    if (placed > 0 && placed < 3) return placed === 1
      ? t("v4_points_more", "Add 2 more points to make an area") : t("v4_points_more_one", "Add 1 more point to make an area");
    if (placed) return t("v4_points_adjust", "Drag a point to move it, or “+” to add one between two");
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

const eventValue = (event: Event): string => (event.currentTarget as HTMLInputElement).value;

export function recover(
  host: { state: WorkspaceState; requestUpdate(): void },
  emit: (intent: WorkspaceIntent) => void,
  t: Translate,
  draftOwner: object = host,
) {
  const { areaDraft: { zone }, workflow } = host.state;
  if (zone && workflow === "draw") return zoneControls(host.state, zone, emit, t);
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
  static override styles = [...SpaceView.styles, sheetStyles, css`
.fact { flex: 0 1 auto; min-inline-size: 0; text-align: end; overflow-wrap: anywhere; }
.pin > .ms-group:not(:has(*)) { display: none; }
`];

  // The shell tracks edits across editor remounts and owns the storage baseline.
  declare draftOwner: object;
  readonly #beforeUnload = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    event.returnValue = true;
  };

  protected override updated(): void {
    if (!this.renderRoot.querySelector(PLAN_VIEWS_TAG)) this.removeAttribute("page-open");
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

  #areaReviewSummary() {
    const circles = this.state.draw.circles;
    if (!circles.length) return nothing;
    const area = new Intl.NumberFormat(this.state.locale, { maximumFractionDigits: 1 }).format(circleUnionArea(circles));
    const roomCatalog = this.state.resources.areas.value;
    const covered = roomCatalog ? roomsTouchedByCircles(circles, roomCatalog.rooms) : null;
    const names = covered?.length
      ? new Intl.ListFormat(this.state.locale, { type: "conjunction" }).formatToParts(covered.map((room) => room.name))
      : [];
    const fact = (title: string, value: unknown) => html`<div class="ms-row"><span class="ms-row__body">${title}</span>
      <span class="ms-meta fact">${value}</span></div>`;
    return html`<section class="sheet-group" data-area-review-summary aria-labelledby="area-summary">
      <h3 class="ms-group-title" id="area-summary">${this.state.workflow === "draw" && this.state.areaDraft.zone
        ? zoneLabel(this.state.areaDraft.zone.kind, this.t) : this.t("v4_area_review_summary", "Area summary")}</h3>
      <div class="ms-group">
        ${fact(this.t("v4_area_review_size", "Approximate size"), this.t("v4_inspect_square_metres", "{area} m²", { area }))}
        ${fact(this.t("v4_area_review_rooms", "Rooms covered"), covered === null
          ? this.t("v4_area_review_rooms_unavailable", "Room coverage is unavailable.")
          : covered.length
            ? names.map((part) => part.type === "element" ? html`<bdi dir="auto">${part.value}</bdi>` : part.value)
            : this.t("v4_area_review_no_rooms", "No rooms covered"))}
      </div>
    </section>`;
  }

  /**
   * The saved plans that clean a custom area, as one quiet line ("In 2 plans:
   * …"); none when no plan does or the plans aren't loaded.
   */
  #inPlans(areaId: string): string | null {
    const plans = plansWithArea(this.state.resources.plans.value?.plans, areaId, this.state.locale);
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
      .backend=${this.backend}
      .dates=${this.dates}
      @page-open=${(event: CustomEvent<boolean>) => { this.toggleAttribute("page-open", event.detail); }}
    ></${planViewsTag}>`, workflow);
  }

  #draw() {
    // Its heading, hint and tools are the shell's, above.
    return html`
      <div class="stack">
        ${this.state.resources.areas.status === "error" ? html`<button class="ms-btn ms-btn--secondary" type="button"
          @click=${(event: Event) => this.state.resources.areas.problem === "area-module-unavailable"
            ? this.retry(event) : this.emit({ type: "open-workflow", workflow: "draw" })}>${this.t("v4_retry", "Try again")}</button>` : nothing}
        ${this.#areaReviewSummary()}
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
      <div class="problem"><p role="alert">${messageText(copy.unavailable)}</p><button class="ms-btn ms-btn--secondary" type="button" @click=${(event: Event) => {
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
          <button class="ms-btn ms-btn--primary" type="button" data-area-new aria-disabled=${disabled} aria-describedby=${heldBy} @click=${go({ type: "open-workflow", workflow: "draw" })}>${this.state.areaOrigin === "home" ? this.t("v4_draw_area", "Draw an area") : newArea}</button>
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
        ${needsReview ? html`<div class="notice" data-tone="warning" role="status">${messageText(reviewHasOutline
          ? this.t("area_review_outline_required", "The map changed since this area was saved. Check its outline on the current map, then confirm it or redraw it.")
          : reviewHasCircles
            ? this.t("area_review_circles_required", "The map changed since this area was saved. Check its circles on the current map, then confirm them or redraw the area.")
            : this.t("area_review_geometry_unavailable", "The map changed since this area was saved, and its saved shape can't be shown. Redraw the area."))}</div>` : nothing}
        ${stale ? html`<div class="problem" role="alert"><p>${messageText(this.t("area_redraw_required", "Redraw this area. Home Assistant can't use it as it was saved."))}</p></div>` : nothing}
        ${areas.status === "error" ? html`
          <div class="problem">
            <p role="alert">${messageText(this.resourceCopy("areaReview").unavailable)}</p>
            <button class="ms-btn ms-btn--secondary" type="button" @click=${(event: Event) => {
              if (areas.problem === "area-module-unavailable") this.retry(event);
              else this.emit({ type: "open-workflow", workflow: "areaReview" });
            }}>${this.t("v4_retry", "Try again")}</button>
          </div>
        ` : nothing}
        <label class="field ms-field">${this.t("area_name", "Area name")}
          <input maxlength="128" autocomplete="off" .value=${draft.name} ?readonly=${Boolean(held)} aria-disabled=${disabled} aria-describedby=${heldBy} @input=${(event: Event) => { if (!held) this.emit({ type: "patch-area-draft", patch: { name: eventValue(event) } }); }}>
        </label>
        ${areaGroups({ t: this.tr, held: held ? "review-held-reason" : null }, {
          kind: "area", area: draft, name: draft.name || this.t("v4_smart_stop_area_fallback", "this area"),
          change: (patch) => this.emit({ type: "patch-area-draft", patch }),
        }, draft.id === null)}
        ${this.#areaReviewSummary()}
        ${this.#line(draft.id === null ? null : this.#inPlans(draft.id), "p")}
        ${held ? html`<p class="ms-sr-only" id="review-held-reason">${held}</p>` : nothing}
        ${draft.id === null ? nothing : html`<div class="sheet-group pin"><div class="ms-group">${homePinSwitch(this.tr, this.state, { kind: "area", id: draft.id }, (intent) => this.emit(intent))}</div></div>`}
      </div>
    `;
  }

  protected override render() {
    switch (this.state.workflow) {
      case "plans":
      case "plan": return html`${recover(this, this.emit, this.tr, this.draftOwner)}${this.#planViews()}`;
      case "areas": return this.#areas();
      case "draw": return html`${this.#draw()}`;
      case "areaReview": return html`${recover(this, this.emit, this.tr, this.draftOwner)}${this.#areaReview()}`;
      default: return nothing;
    }
  }
}

if (!customElements.get(PLANS_SPACE_TAG)) {
  customElements.define(PLANS_SPACE_TAG, MaticPlansSpaceV4);
}
