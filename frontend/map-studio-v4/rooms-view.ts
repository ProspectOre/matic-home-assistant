import { LitElement, css, html, nothing } from "lit";
import type { PropertyValues, TemplateResult } from "lit";
import { controls } from "./controls";
import { dialogStyles } from "./dialog-styles";
import { formControls } from "./form-controls";
import { listStyles } from "./list-styles";
import { mopControl } from "./mop-control";
import { icon, iconChevronDown, iconChevronRight, iconChevronUp, iconNoticeWarning } from "./icons";
import { iconDue, iconOverflow } from "./workflow-icons";
import { MenuController } from "./menu-controller";
import { base, tokens } from "./tokens";
import type { CadenceReason, CleaningMode, CoverageSetting, NextRunPreviewRoom, PlanRoom } from "./backend-contracts";
import {
  MAX_ROOM_SEQUENCE_SIZE,
  type Localize,
  type WorkspaceIntent,
  type WorkspaceState,
} from "./contracts";
import { ROOMS_VIEW_TAG } from "./element-tags";
import { isNativeSelectControl } from "./gesture-controller";
import { WORKSPACE_INTENT_EVENT } from "./map-canvas";
import { formatList, translate } from "./localize";
import { COVERAGES, MODES, cadenceProblem, coverageLabel, modeLabel, settingLabel } from "./plan-cadence";
import { dueLines, formatNumber, roomsAndAreas, type Translate } from "./plan-copy";
import { admittedManualRoomPreview, canSelectRooms, hasStoppableWork, initialWorkspaceState } from "./state";
import {
  dailyLimitHeldRoomCopy,
  dailyLimitHeldSummaryCopy,
  dailyLimitProgressCopy,
  dailyLimitStatusCopy,
} from "./daily-limit-copy";

const DUE: readonly CadenceReason[] = ["mop_due", "coverage_due"];

type CatalogRoom = NonNullable<WorkspaceState["resources"]["plans"]["value"]>["rooms"][number];

const roomName = (state: WorkspaceState, roomId: string): string | null =>
  state.resources.plans.value?.rooms.find((room) => room.roomId === roomId)?.name ?? null;

const catalogNames = (state: WorkspaceState, roomIds: readonly string[]): string[] =>
  roomIds.flatMap((roomId) => {
    const name = roomName(state, roomId);
    return name === null ? [] : [name];
  });

const shortRoomList = (t: Translate, locale: string, names: string[]): string => names.length <= 3
    ? formatList(locale, names)
    : formatList(locale, [...names.slice(0, 2), t("v4_rooms_more", "{count} more", { count: formatNumber(locale, names.length - 2) })]);

/**
 * The action bar's line: the rooms in preview order once a preview is
 * admitted, else selection order, as one list of up to three entries, then
 * the dock the request always returns to.
 */
export const roomsSummary = (t: Translate, state: WorkspaceState): TemplateResult | "" => {
  const admitted = admittedManualRoomPreview(state)?.preview;
  const names = catalogNames(state, admitted ? admitted.rooms.map((room) => room.roomId) : state.selection.roomIds);
  if (names.length === 0) return "";
  const rooms = shortRoomList(t, state.locale, names);
  const summary = t("v4_clean_rooms_summary", "{rooms}, then back to the dock", { rooms: "\u0000" });
  const [before, after] = summary.split("\u0000");
  return html`${before}<bdi dir="auto">${rooms}</bdi>${after}`;
};

/**
 * What the polite region says after a map tap: a refused tap repeats the
 * rows' reason on screen (the description while work runs, else the held
 * reason), an accepted one names the change; a room with no catalog name, or
 * a tap that changed nothing (the limit's notice speaks), says nothing.
 */
export const roomTapAnnouncement = (t: Translate, before: WorkspaceState, after: WorkspaceState, roomId: string): string | null => {
  const name = roomName(after, roomId) ?? roomName(before, roomId);
  if (name === null) return null;
  if (!canSelectRooms(before)) {
    return hasStoppableWork(before)
      ? t("v4_rooms_busy", "Can't change rooms until the robot finishes or stops.")
      : t("v4_reason_clean_rooms_verification", "Waiting for the map to be ready.");
  }
  const was = before.selection.roomIds.includes(roomId);
  const is = after.selection.roomIds.includes(roomId);
  if (was === is) return null;
  return is ? t("v4_room_added", "{room} added", { room: name }) : t("v4_room_removed", "{room} removed", { room: name });
};

const eventValue = (event: Event): string => (event.currentTarget as HTMLSelectElement | HTMLInputElement).value;

type Setting = Pick<PlanRoom, "cleaningMode" | "coverageSetting">;

const differs = (a: Setting, b: Setting): boolean =>
  a.cleaningMode !== b.cleaningMode || (a.cleaningMode !== "mop" && a.coverageSetting !== b.coverageSetting);

/**
 * What wins for a chosen room: its room schedule adds mopping to a vacuum-only
 * setting this time. The admitted preview decides; before one, the catalog's
 * shared schedule progress does.
 */
const addsMop = (state: WorkspaceState, room: CatalogRoom, setting: Setting, preview: NextRunPreviewRoom | null): boolean =>
  state.selection.useRoomSchedule && state.selection.roomIds.includes(room.roomId) && setting.cleaningMode === "vacuum"
  && (preview ? preview.cleaningMode !== "vacuum" : room.sharedCadenceProgress?.mopDue === true);

/**
 * The Rooms composer: the description, the header (the count, Clear and the
 * overflow's Save as plan), the whole-clean setting row that opens the
 * Cleaning settings modal, the check lines and the room rows in catalog
 * order. One layer is open at a time (`_open`: "settings" for the modal or a
 * room id for its disclosure). While the selection is locked, every control
 * stays readable and focusable but changes nothing.
 */
export class MaticRoomsViewV4 extends LitElement {
  static override properties = {
    state: { attribute: false },
    localize: { attribute: false },
    _open: { state: true },
    _query: { state: true },
    _selectedOnly: { state: true },
  };

  static override styles = [tokens, base, controls, dialogStyles, formControls, listStyles, css`
:host { display: block; min-inline-size: 0; }
.stack { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--ms-space-2); }
.list-header { display: flex; flex-wrap: wrap; align-items: center; gap: var(--ms-space-2); min-block-size: var(--ms-control-sm); }
.room-defaults { flex: 1 1 8rem; min-inline-size: 0; }
.list-header .ms-row { padding-inline: var(--ms-space-2); gap: var(--ms-space-1); }
.list-header .ms-row__title { font: var(--ms-t-meta); overflow-wrap: anywhere; }
.selection-action { border: 0; padding-inline: var(--ms-space-1); background: transparent; }
.room-filter { display: flex; align-items: center; gap: var(--ms-space-2); flex-wrap: wrap; }
.room-filter .ms-field { flex: 1 1 8rem; min-inline-size: 0; }
.room-filter input { min-inline-size: 0; font-size: 1rem; }
.room-filter button { min-block-size: var(--ms-control); }
ul.ms-group > li.ms-row { padding-block: 0; }
ul.ms-group .ms-check { min-block-size: 48px; }
ul.ms-group .ms-row__title bdi { white-space: normal; overflow-wrap: anywhere; }
@media (min-height: 640px) {
  .room-filter { position: sticky; inset-block-start: 0; z-index: 2; background: var(--ms-surface-app); padding-block: 2px; }
  ul.ms-group > li { scroll-margin-block-start: 4rem; }
}
@media (any-pointer: coarse) { .selection-action { min-block-size: var(--ms-control); min-inline-size: var(--ms-control); } }
/* The overflow: one menu under its button (plan-heading.ts). */
.more { position: relative; }
.menu { position: absolute; z-index: 18; inset-block-start: calc(100% + var(--ms-space-1)); inset-inline-end: 0; display: grid; min-inline-size: 12rem; padding: var(--ms-space-1); }
.menu .ms-row { justify-content: flex-start; }
.ms-modal[open] { display: grid; gap: var(--ms-space-3); }
.ms-modal__actions { flex-wrap: wrap; }
.ms-modal__actions .ms-select { flex: 1 1 11rem; min-inline-size: 0; }
.ms-modal__actions .ms-btn { white-space: normal; overflow-wrap: anywhere; }
.ms-modal__actions .ms-btn--secondary { flex: 1 1 11rem; }
.ms-modal__body { display: grid; gap: var(--ms-space-3); }
/* Check lines: the glyph carries the tone, the text keeps its colour. */
.check-lines { display: grid; gap: var(--ms-space-2); }
.line { display: flex; gap: var(--ms-space-2); align-items: flex-start; margin: 0; font: var(--ms-t-meta); }
.line .ms-icon { flex: none; inline-size: 1.125rem; block-size: 1.125rem; margin-block-start: 0.0625rem; }
.line:not([data-tone="warning"]) .ms-icon { color: var(--ms-resolved-indicator, var(--ms-accent)); }
.line[data-tone="warning"] .ms-icon { color: var(--ms-warning); }
.line > span { flex: 1; }
.line .ms-btn { flex: none; }
/* Room rows: the label is the target up to the Settings button (§8 Targets). */
.problem-line { display: flex; gap: var(--ms-space-1); align-items: flex-start; color: var(--ms-text); }
.problem-line .ms-icon { flex: none; inline-size: 1rem; block-size: 1rem; color: var(--ms-warning); }
@media (forced-colors: active) {
  .ms-group > [data-selected] small { color: HighlightText; }
  .ms-group > [data-selected] input, .ms-group > [data-selected] .room-settings { forced-color-adjust: auto; }
  .line .ms-icon, .problem-line .ms-icon { color: CanvasText; }
}
`];

  state: WorkspaceState = initialWorkspaceState();
  localize?: Localize;
  /** The open disclosure: "settings" or a selected room id, one at a time (§5). */
  protected _query = "";
  protected _selectedOnly = false;
  protected _open: string | null = null;

  readonly #t: Translate = (key, fallback, placeholders) => translate(this.localize, key, fallback, placeholders);
  readonly #menu = new MenuController(this, ".more", "> button");

  #intent(intent: WorkspaceIntent): void {
    this.dispatchEvent(new CustomEvent(WORKSPACE_INTENT_EVENT, { detail: intent, bubbles: true, composed: true }));
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (!changed.has("state")) return;
    const previous = changed.get("state");
    if (previous?.owner?.userKey !== this.state.owner?.userKey || previous?.selection.entryId !== this.state.selection.entryId || previous?.selection.floorId !== this.state.selection.floorId
      || previous?.draftFloorOrdinal !== this.state.draftFloorOrdinal || (this.state.resources.plans.value?.rooms.length ?? 0) < 8) {
      this._query = "";
      this._selectedOnly = false;
    }

    // A deselected room's disclosure closes with it, and the overflow with the last room.
    if (this._open && this._open !== "settings" && !this.state.selection.roomIds.includes(this._open)) this._open = null;
    if (!this.state.selection.roomIds.length) {
      this._selectedOnly = false;
      this.#menu.open = false;
    }
  }

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("keydown", this.#keydown, true);
  }

  override disconnectedCallback(): void {
    window.removeEventListener("keydown", this.#keydown, true);
    super.disconnectedCallback();
  }

  // The settings modal opens in the top layer; an opened disclosure is
  // brought into view, since on a phone's half sheet its controls would
  // otherwise sit below the fold.
  protected override updated(changed: PropertyValues<this>): void {
    const modal = this.renderRoot.querySelector("dialog");
    if (modal && !modal.open) modal.showModal();
    if ((changed as Map<string, unknown>).has("_open") && this._open !== null) this.renderRoot.querySelector(".ms-row--expanded")?.scrollIntoView({ block: "nearest" });
  }

  // Escape closes the settings modal or the open disclosure and returns to
  // its button before the shell sees it, from anywhere in the shell
  // (the action bar, the closed Map options button after Escape 1 closed the
  // menu; Review Focus 4) unless the overflow menu (its own Escape) or an open
  // top layer outside this view (a menu, a dialog, an expanded launcher) is on
  // the path. A native select keeps Escape.
  readonly #keydown = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && this._query && event.composedPath()[0] === this.renderRoot.querySelector('input[type="search"]')) {
      event.preventDefault();
      event.stopImmediatePropagation();
      this._query = "";
      return;
    }
    if (event.key !== "Escape" || this._open === null || this.#menu.open || isNativeSelectControl(event)) return;
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const path = event.composedPath();
    const panel = (this.getRootNode() as ShadowRoot).host;
    const shell = (panel.getRootNode() as ShadowRoot).host;
    if (!path.includes(shell)) return;
    const topLayer = (node: EventTarget): boolean => node instanceof HTMLElement && node.getRootNode() !== this.renderRoot
      && (node.matches("details.map-control[open]") || node.getAttribute("role") === "menu" || node.getAttribute("role") === "dialog" || node.getAttribute("aria-expanded") === "true");
    if (path.some(topLayer)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    this.#close();
  };

  #close(): void {
    if (this._open === null) return;
    const selector = this._open === "settings" ? '[data-disclosure="settings"]' : `[data-room-disclosure="${CSS.escape(this._open)}"]`;
    this.#focusAfter(selector, null);
  }

  // Opens `open` (or closes everything) and moves focus to `selector` once rendered.
  #focusAfter(selector: string, open: string | null): void {
    if (open && open !== "settings") this._query = "";
    this._open = open;
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>(selector)?.focus());
  }

  #toggle(id: string): void {
    this._open = this._open === id ? null : id;
  }

  // Save as plan: New plan in Plans with the chosen rooms and their settings.
  // The three intents are handled before the next render detaches this view.
  #saveAsPlan(): void {
    const { roomIds, roomSettings, cleaningMode, coverageSetting } = this.state.selection;
    const rooms = roomIds.map((roomId): PlanRoom => {
      const own = roomSettings.find((room) => room.roomId === roomId);
      return {
        roomId,
        cleaningMode: own?.cleaningMode ?? cleaningMode,
        coverageSetting: own?.coverageSetting ?? coverageSetting,
        ...(own?.smartStop === undefined ? {} : { smartStop: own.smartStop }),
        ...(own?.smartStopThreshold === undefined ? {} : { smartStopThreshold: own.smartStopThreshold }),
      };
    });
    this.#menu.close(false);
    this.#intent({ type: "select-plan", planId: null });
    this.#intent({ type: "set-plan-view", view: "edit" });
    this.#intent({ type: "patch-plan-draft", patch: { rooms } });
  }

  // A held select keeps its value: the change is undone in place.
  #select(held: boolean, current: string, apply: (value: string) => void) {
    return (event: Event): void => {
      if (held) {
        (event.currentTarget as HTMLSelectElement).value = current;
        return;
      }
      apply(eventValue(event));
    };
  }

  #describe(...ids: (string | null | false | undefined)[]): string | typeof nothing {
    const list = ids.filter((id): id is string => Boolean(id));
    return list.length ? list.join(" ") : nothing;
  }

  // One row with the whole-clean setting; it opens the Cleaning settings modal.
  #settingsRow(state: WorkspaceState) {
    const t = this.#t;
    return html`
      <div class="ms-group room-defaults"><button
        class="ms-row"
        type="button"
        data-disclosure="settings"
        aria-haspopup="dialog"
        @click=${() => this.#toggle("settings")}
      ><span class="ms-row__body"><span class="ms-row__title"><span class="ms-sr-only">${t("v4_clean_settings", "Cleaning settings")} </span>${settingLabel(t, {
        cleaningMode: state.selection.cleaningMode, coverageSetting: state.selection.coverageSetting,
      })}</span></span>${icon(iconChevronRight, { directional: true })}</button></div>
    `;
  }

  // The modal: cleaning mode and vacuum coverage for the whole clean, the
  // schedule changes, and direct navigation to a selected room.
  #settingsDialog(state: WorkspaceState, rooms: readonly CatalogRoom[], held: string | null, anyDue: boolean,
    preview: readonly NextRunPreviewRoom[] | null, previewRoom: (roomId: string) => NextRunPreviewRoom | null) {
    const t = this.#t;
    const mode = state.selection.cleaningMode;
    const coverage = state.selection.coverageSetting;
    const locked = held !== null;
    const chosen = rooms.filter((room) => state.selection.roomIds.includes(room.roomId));
    const added = chosen.filter((room) => addsMop(state, room, this.#setting(state, room.roomId), previewRoom(room.roomId)));
    const single = chosen.length === 1 ? chosen[0] : undefined;
    const customize = t("v4_set_per_room", "Customize a room");
    const openRoom = (id: string) => {
      if (!id || !chosen.some((room) => room.roomId === id)) return;
      this.#focusAfter(`[data-room-disclosure="${CSS.escape(id)}"]`, id);
    };
    return html`
      <dialog
        class="ms-modal"
        aria-labelledby="settings-title"
        @cancel=${(event: Event) => { event.preventDefault(); this.#close(); }}
        @close=${() => { if (this._open === "settings") this.#close(); }}
      >
        <h2 id="settings-title" class="ms-modal__title">${t("v4_clean_settings", "Cleaning settings")}</h2>
        <div class="ms-modal__body">
          <div class="ms-split">
            <label class="ms-field">${t("v4_cleaning_system", "Cleaning mode")}
              <select
                class="ms-select"
                aria-disabled=${locked ? "true" : nothing}
                aria-describedby=${this.#describe(held)}
                .value=${mode}
                @change=${this.#select(locked, mode, (next) => this.#intent({ type: "set-clean-settings", cleaningMode: next as CleaningMode }))}
              >${MODES.map((option) => html`<option value=${option} ?selected=${option === mode}>${modeLabel(t, option)}</option>`)}</select>
            </label>
            ${mode === "mop" ? nothing : html`<label class="ms-field">${t("vacuum_coverage", "Vacuum coverage")}
              <select
                class="ms-select"
                aria-disabled=${locked ? "true" : nothing}
                aria-describedby=${this.#describe(held)}
                .value=${coverage}
                @change=${this.#select(locked, coverage, (next) => this.#intent({ type: "set-clean-settings", coverageSetting: next as CoverageSetting }))}
              >${COVERAGES.map((option) => html`<option value=${option} ?selected=${option === coverage}>${coverageLabel(t, option)}</option>`)}</select>
            </label>`}
          </div>
          ${anyDue ? html`
            <label class="ms-switch-row">
              <span class="ms-row__body">
                <span id="due-label">${t("v4_include_due_schedule", "Use room schedules")}</span>
              </span>
              <button
                class="ms-switch"
                type="button"
                role="switch"
                aria-checked=${String(state.selection.useRoomSchedule)}
                aria-labelledby="due-label"
                aria-describedby=${this.#describe(held)}
                aria-disabled=${locked ? "true" : nothing}
                @click=${() => { if (!locked) this.#intent({ type: "set-use-room-schedule", value: !state.selection.useRoomSchedule }); }}
              ></button>
            </label>
          ` : nothing}
          ${added.length ? html`<p class="line" data-tone="due">${icon(iconDue)}<span>${t("v4_compose_schedule_adds_mop", "Also mopping {rooms}.", {
            rooms: shortRoomList(t, state.locale, added.map((room) => room.name)),
          })}</span></p>` : nothing}
          ${mopControl(t, state, preview?.some((room) => room.cleaningMode !== "vacuum") ? "vacuum_and_mop" : mode, "clean")}
        </div>
        <div class="ms-modal__actions">
          ${chosen.length > 1 ? html`
            <select class="ms-select" aria-label=${customize} @change=${(event: Event) => openRoom(eventValue(event))}>
              <option value="" disabled selected>${customize}</option>
              ${chosen.map((room) => html`<option value=${room.roomId}>${room.name}</option>`)}
            </select>
          ` : single ? html`<button class="ms-btn ms-btn--secondary" type="button"
            @click=${() => openRoom(single.roomId)}
          >${t("v4_customize_named_room", "Customize {room}", { room: single.name })}</button>` : nothing}
          <button class="ms-btn ms-btn--primary" type="button" @click=${() => this.#close()}>${t("v4_action_done", "Done")}</button>
        </div>
      </dialog>
    `;
  }

  // A room's own setting, else the whole clean's.
  #setting(state: WorkspaceState, roomId: string): PlanRoom {
    return state.selection.roomSettings.find((candidate) => candidate.roomId === roomId)
      ?? { roomId, cleaningMode: state.selection.cleaningMode, coverageSetting: state.selection.coverageSetting };
  }

  // The header's overflow: Save as plan.
  #more() {
    const t = this.#t;
    const label = t("v4_more_actions", "More actions");
    return html`
      <div class="more" @keydown=${this.#menu.keydown} @focusout=${this.#menu.focusout}>
        <button
          class="ms-btn ms-btn--icon"
          type="button"
          aria-label=${label}
          aria-haspopup="menu"
          aria-expanded=${String(this.#menu.open)}
          @click=${() => this.#menu.toggle()}
        >${icon(iconOverflow)}</button>
        ${this.#menu.open ? html`
          <div class="menu ms-surface ms-surface--overlay" @mousedown=${(event: Event) => event.preventDefault()}>
            <div role="menu" aria-label=${label}><button
              class="ms-row ms-row--menu"
              type="button"
              role="menuitem"
              tabindex="-1"
              @click=${() => this.#saveAsPlan()}
            >${t("v4_save_as_plan", "Save as plan")}</button></div>
          </div>
        ` : nothing}
      </div>
    `;
  }

  #checkLines(state: WorkspaceState, preview: readonly NextRunPreviewRoom[] | null, blocker: string | null) {
    const t = this.#t;
    const failed = state.manualRoomPreview.status === "error";
    const due = preview ? dueLines(t, state.locale, preview) : [];
    const dailyHeld = admittedManualRoomPreview(state)?.preview.dailyLimitHeldRooms ?? [];
    const dailyHeldCopy = dailyHeld.length
      ? dailyLimitHeldSummaryCopy(formatList(state.locale, dailyHeld.map((room) => dailyLimitHeldRoomCopy(
        room, t, (value) => formatNumber(state.locale, value),
      ))), t)
      : null;
    const blockedLine = blocker === null ? null
      : blocker === "daily_limit_reached"
        ? t("v4_daily_limit_blocker", "Can't run while daily limits hold the selected rooms. Review the reasons, refresh the plan, or change the room limits.")
      : blocker === "invalid_cadence_policy" && state.selection.useRoomSchedule
        && state.selection.roomSettings.some((room) => room.cleaningMode !== "vacuum")
        ? t("v4_room_preview_schedule_override", "Turn off \"Use room schedules\" to use this cleaning mode.")
        : t("v4_room_preview_blocked", "These rooms can't be cleaned with the current settings. Change the settings or the rooms, then try again.");
    if (!due.length && !failed && !blockedLine && !dailyHeldCopy) return nothing;
    return html`
      <div class="check-lines">
        ${due.map((line) => html`<p class="line" data-tone="due">${icon(iconDue)}<span>${line}</span></p>`)}
        ${dailyHeldCopy ? html`<p class="line" data-tone="warning">${icon(iconNoticeWarning)}<span>${dailyHeldCopy}</span></p>` : nothing}
        ${failed ? html`
          <p class="line" data-tone="warning">${icon(iconNoticeWarning)}<span>${t("v4_room_preview_unavailable", "Home Assistant couldn't confirm the cleaning settings for these rooms.")}</span>
            <button class="ms-btn ms-btn--sm ms-btn--secondary" type="button" @click=${() => this.#intent({ type: "retry-room-preview" })}>${t("v4_retry", "Try again")}</button>
          </p>
        ` : nothing}
        ${blockedLine ? html`<p class="line" data-tone="warning">${icon(iconNoticeWarning)}<span>${blockedLine}</span></p>` : nothing}
      </div>
    `;
  }

  #row(state: WorkspaceState, room: CatalogRoom, index: number, held: string | null, atLimit: boolean, previewRoom: NextRunPreviewRoom | null) {
    const t = this.#t;
    const checked = state.selection.roomIds.includes(room.roomId);
    const settings = this.#setting(state, room.roomId);
    const limited = atLimit && !checked;
    const locked = held !== null;
    const loading = state.manualRoomPreview.status === "loading";
    const reasons = previewRoom?.cadenceReasons ?? room.sharedCadenceReasons ?? room.sharedCadenceProgress?.reasons ?? [];
    const problem = checked ? cadenceProblem(t, reasons) : null;
    const dailyLimit = admittedManualRoomPreview(state)?.preview.dailyLimitHeldRooms
      ?.find((candidate) => candidate.roomId === room.roomId)
      ?? previewRoom?.dailyLimit ?? room.dailyLimit;
    // The row says what wins: mopping a room schedule adds, else a setting
    // that is not the whole clean's (the room's own or a due pass).
    const effective = previewRoom ?? settings;
    const detail = !checked ? null
      : loading ? t("v4_room_preview_loading", "Checking settings…")
        : addsMop(state, room, settings, previewRoom) ? t("v4_compose_mop_due", "Mop due")
          : differs(effective, state.selection) ? settingLabel(t, effective) : null;
    const open = this._open === room.roomId;
    const bodyId = `room-settings-${index}`;
    const mop = settings.cleaningMode === "mop";
    return html`
      <li class="ms-row" data-selected=${checked ? "true" : nothing}>
        <label class="ms-check">
          <input
            type="checkbox"
            .checked=${checked}
            aria-disabled=${locked || limited ? "true" : nothing}
            aria-describedby=${this.#describe(held ?? (limited && "rooms-limit"))}
            @click=${(event: Event) => { if (locked || limited) event.preventDefault(); }}
            @change=${() => this.#intent({ type: "toggle-room", roomId: room.roomId })}
          >
          <span class="ms-row__body">
            <span class="ms-row__title"><bdi>${room.name}</bdi></span>
            ${detail ? html`<span class="ms-row__detail">${detail}</span>` : nothing}
            ${problem ? html`<small class="problem-line">${icon(iconNoticeWarning)}<span>${problem}</span></small>` : nothing}
            ${dailyLimit?.reached ? html`<small class="problem-line" data-daily-limit-reached>${icon(iconNoticeWarning)}<span>${dailyLimitStatusCopy(
              dailyLimit, t, (value) => formatNumber(state.locale, value),
            )}</span></small>` : dailyLimit?.limit !== null && dailyLimit?.limit !== undefined ? html`<small data-daily-limit-progress>${dailyLimitProgressCopy(
              dailyLimit, t, (value) => formatNumber(state.locale, value),
            )}</small>` : nothing}
          </span>
        </label>
        ${checked ? html`
          <button
            class="ms-btn ms-btn--icon room-settings"
            type="button"
            data-room-disclosure=${room.roomId}
            aria-label=${t("v4_room_settings_named", "Settings for {room}", { room: room.name })}
            aria-expanded=${String(open)}
            aria-controls=${bodyId}
            @click=${() => this.#toggle(room.roomId)}
          >${icon(open ? iconChevronUp : iconChevronDown)}</button>
        ` : nothing}
        ${open ? html`
          <div class="ms-row--expanded" id=${bodyId}>
            <div class="ms-split">
              <label class="ms-field">${t("v4_cleaning_system", "Cleaning mode")}
                <select
                  class="ms-select"
                  aria-label=${t("v4_room_cleaning_system_named", "Cleaning mode for {room}", { room: room.name })}
                  aria-disabled=${locked ? "true" : nothing}
                  aria-describedby=${this.#describe(held)}
                  .value=${settings.cleaningMode}
                  @change=${this.#select(locked, settings.cleaningMode, (next) => this.#intent({ type: "patch-room-settings", roomId: room.roomId, cleaningMode: next as CleaningMode }))}
                >${MODES.map((option) => html`<option value=${option} ?selected=${option === settings.cleaningMode}>${modeLabel(t, option)}</option>`)}</select>
              </label>
              ${settings.cleaningMode === "mop" ? nothing : html`<label class="ms-field">${t("vacuum_coverage", "Vacuum coverage")}
                <select
                  class="ms-select"
                  aria-label=${t("v4_room_vacuum_coverage_named", "Vacuum coverage for {room}", { room: room.name })}
                  aria-disabled=${locked || mop ? "true" : nothing}
                  aria-describedby=${this.#describe(held)}
                  .value=${settings.coverageSetting}
                  @change=${this.#select(locked || mop, settings.coverageSetting, (next) => this.#intent({ type: "patch-room-settings", roomId: room.roomId, coverageSetting: next as CoverageSetting }))}
                >${COVERAGES.map((option) => html`<option value=${option} ?selected=${option === settings.coverageSetting}>${coverageLabel(t, option)}</option>`)}</select>
              </label>`}
            </div>
            <label class="ms-check">
              <input
                type="checkbox"
                aria-label=${t("v4_smart_stop_for_room", "Smart Stop for {room}", { room: room.name })}
                aria-disabled=${locked ? "true" : nothing}
                .checked=${settings.smartStop === true}
                @change=${(event: Event) => this.#intent({
                  type: "patch-room-settings",
                  roomId: room.roomId,
                  smartStop: (event.currentTarget as HTMLInputElement).checked,
                })}
              >
              <span>${t("v4_smart_stop", "Smart Stop")}</span>
            </label>
            ${settings.smartStop === true ? html`<label class="ms-field">
              ${t("v4_smart_stop_room_threshold", "Finish the room if it's at least {percent}% done", { percent: formatNumber(state.locale, settings.smartStopThreshold ?? 50) })}
              <input
                class="ms-range"
                type="range"
                min="0"
                max="100"
                step="1"
                aria-label=${t("v4_smart_stop_for_room", "Smart Stop for {room}", { room: room.name })}
                aria-valuetext=${t("v4_smart_stop_room_threshold", "Finish the room if it's at least {percent}% done", { percent: formatNumber(state.locale, settings.smartStopThreshold ?? 50) })}
                .value=${String(settings.smartStopThreshold ?? 50)}
                @input=${(event: Event) => this.#intent({
                  type: "patch-room-settings",
                  roomId: room.roomId,
                  smartStopThreshold: Number((event.currentTarget as HTMLInputElement).value),
                })}
              >
            </label>` : nothing}
            ${mopControl(t, state, settings.cleaningMode === "vacuum" ? previewRoom?.cleaningMode ?? "vacuum" : settings.cleaningMode, `room-${index}`)}
            <label class="ms-field">${t("v4_daily_limit_title", "Daily clean limit")}
              <select
                class="ms-select"
                data-daily-limit=${room.roomId}
                aria-label=${t("v4_daily_limit_room_named", "Daily clean limit for {room}", { room: room.name })}
                aria-disabled=${locked ? "true" : nothing}
                aria-describedby=${this.#describe(held)}
                .value=${room.dailyLimit?.limit === null || room.dailyLimit?.limit === undefined ? "" : String(room.dailyLimit.limit)}
                @change=${(event: Event) => {
                  const select = event.currentTarget as HTMLSelectElement;
                  if (locked) { select.value = room.dailyLimit?.limit == null ? "" : String(room.dailyLimit.limit); return; }
                  const raw = select.value;
                  this.#intent({ type: "set-room-daily-limit", roomId: room.roomId, limit: raw === "" ? null : Number(raw) });
                }}
              >
                <option value="">${t("v4_daily_limit_unlimited", "No daily limit")}</option>
                ${Array.from({ length: 100 }, (_, i) => i + 1).map((limit) => html`<option value=${String(limit)} ?selected=${room.dailyLimit?.limit === limit}>${t("v4_daily_limit_per_day", "{count} per day", { count: formatNumber(state.locale, limit) })}</option>`)}
              </select>
            </label>
            ${room.dailyLimit?.reached ? html`<p class="ms-meta">${dailyLimitStatusCopy(
              room.dailyLimit, t, (value) => formatNumber(state.locale, value),
            )}</p>` : room.dailyLimit?.limit !== null && room.dailyLimit?.limit !== undefined ? html`<p class="ms-meta">${dailyLimitProgressCopy(
              room.dailyLimit, t, (value) => formatNumber(state.locale, value),
            )}</p>` : nothing}
          </div>
        ` : nothing}
      </li>
    `;
  }

  #selectionAction(type: "clear-selection" | "select-all-rooms", locked: boolean, held: string | null) {
    return html`<button class="ms-btn ms-btn--sm ms-btn--secondary selection-action" type="button"
      aria-disabled=${locked ? "true" : nothing} aria-describedby=${this.#describe(held)}
      @click=${() => { if (!locked) this.#intent({ type }); }}
    >${type === "select-all-rooms" ? this.#t("v4_select_all_rooms", "Select all") : this.#t("v4_clear", "Clear")}</button>`;
  }

  protected override render() {
    const t = this.#t;
    const state = this.state;
    const rooms = state.resources.plans.value?.rooms ?? [];
    const empty = rooms.length === 0;
    const busy = hasStoppableWork(state);
    const locked = !canSelectRooms(state);
    // The shared description while work runs, else an sr-only reason.
    const held = locked ? (busy ? "rooms-description" : "rooms-held") : null;
    const count = state.selection.roomIds.length;
    const query = this._query.trim().toLocaleLowerCase(state.locale);
    const byId = this._selectedOnly ? new Map(rooms.map((room) => [room.roomId, room])) : null;
    const visible = byId
      ? state.selection.roomIds.flatMap((id) => byId.get(id) ?? [])
      : query ? rooms.filter((room) => room.name.toLocaleLowerCase(state.locale).includes(query)) : rooms;
    const search = t("v4_search_rooms", "Find a room");
    const atLimit = count >= MAX_ROOM_SEQUENCE_SIZE;
    const canAddAll = rooms.length <= MAX_ROOM_SEQUENCE_SIZE && rooms.some(({ roomId }) => !state.selection.roomIds.includes(roomId));
    const admitted = admittedManualRoomPreview(state)?.preview ?? null;
    const preview = admitted ? admitted.rooms.map((room) => ({ ...room, name: roomName(state, room.roomId) ?? room.name })) : null;
    const previewRoom = (roomId: string): NextRunPreviewRoom | null => preview?.find((room) => room.roomId === roomId) ?? null;
    const anyDue = (preview ?? []).some((room) => room.cadenceReasons.some((reason) => DUE.includes(reason)))
      || rooms.some((room) => state.selection.roomIds.includes(room.roomId)
        && (room.sharedCadenceProgress?.mopDue || room.sharedCadenceProgress?.coverageDue
          || (room.sharedCadenceReasons ?? room.sharedCadenceProgress?.reasons ?? []).some((reason) => DUE.includes(reason))));
    const description = busy
      ? t("v4_rooms_busy", "Can't change rooms until the robot finishes or stops.")
      : empty
        ? t("v4_no_rooms_plans", "Name rooms in the Matic app to see them here.")
        : t("v4_choose_rooms_detail", "Tap the map or choose from the list.");
    return html`
      <div class="stack">
        ${busy || empty ? html`<p class="ms-meta" id="rooms-description">${description}</p>` : nothing}
        ${locked && !busy ? html`<span class="ms-sr-only" id="rooms-held">${t("v4_reason_clean_rooms_verification", "Waiting for the map to be ready.")}</span>` : nothing}
        ${empty ? nothing : html`
          <div class="list-header">
            ${!busy ? html`<p class="ms-sr-only" id="rooms-description">${description}</p>` : nothing}
            <h3 class="ms-sr-only">${count
              ? html`<bdi dir="auto">${roomsAndAreas(t, state.locale, count, 0)}</bdi>`
              : t("v4_rooms_to_clean", "Rooms to clean")}</h3>
            ${this.#settingsRow(state)}
            ${!query && !this._selectedOnly && canAddAll ? this.#selectionAction("select-all-rooms", locked, held) : nothing}
            ${!query && count ? this.#selectionAction("clear-selection", locked, held) : nothing}
            ${count ? this.#more() : nothing}
          </div>
          ${atLimit ? html`<p class="ms-meta" id="rooms-limit">${t("v4_room_limit_reached", "Up to {limit} rooms fit in one clean, so remove one to add another.", { limit: MAX_ROOM_SEQUENCE_SIZE })}</p>` : nothing}
          ${this.#checkLines(state, preview, admitted?.blocker ?? null)}
          ${rooms.length >= 8 ? html`
            <div class="room-filter">
              <label class="ms-field"><input type="search" aria-label=${search} placeholder=${search}
                .value=${this._query} @input=${(event: Event) => { this._selectedOnly = false; this._query = eventValue(event); }}></label>
              ${count ? html`<button type="button" class="ms-btn ms-btn--sm ms-btn--secondary"
                aria-pressed=${String(this._selectedOnly)}
                @click=${() => { this._selectedOnly = !this._selectedOnly; this._query = ""; }}
              >${t("v4_selected_rooms_count", "Selected ({count})", { count: formatNumber(state.locale, count) })}</button>` : nothing}
            </div>
            ${!visible.length ? html`<span class="ms-meta" role="status">${t("v4_room_search_empty", "No matching rooms")}</span>` : nothing}
          ` : nothing}
          <ul class="ms-group" role="list" aria-label=${t("v4_rooms_to_clean", "Rooms to clean")}>
            ${visible.map((room, index) => this.#row(state, room, index, held, atLimit, previewRoom(room.roomId)))}
          </ul>
          ${this._open === "settings" ? this.#settingsDialog(state, rooms, held, anyDue, preview, previewRoom) : nothing}
        `}
      </div>
    `;
  }
}


if (!customElements.get(ROOMS_VIEW_TAG)) customElements.define(ROOMS_VIEW_TAG, MaticRoomsViewV4);
