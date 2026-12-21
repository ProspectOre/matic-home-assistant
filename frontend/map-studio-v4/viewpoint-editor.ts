import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { BackendError, type MaticBackend } from "./backend";
import { formControls } from "./form-controls";
import { controls } from "./controls";
import type { DateFormat, Localize, NoticePlaceholders, PhotoMarks, WorkspaceIntent } from "./contracts";
import { translate } from "./localize";
import type { GalleryViewpoint } from "./photo-gallery-data";
import { base, tokens } from "./tokens";

export const VIEWPOINT_EDITOR_TAG = "matic-viewpoint-editor-v4";

/** One press of Turn left or Turn right. */
const TURN = Math.PI / 12;

/** What the server's refusal means to someone placing a viewpoint. */
export const REFUSALS: Readonly<Record<string, readonly [string, string]>> = {
  viewpoint_name_invalid: ["v4_viewpoint_name_invalid", "Give the viewpoint a name of up to 64 characters."],
  viewpoint_name_taken: ["v4_viewpoint_name_taken", "Another viewpoint already has this name."],
  viewpoint_name_is_room: ["v4_viewpoint_name_is_room", "A room already uses this name. Choose another."],
  viewpoint_limit: ["v4_viewpoint_limit", "This robot has 50 viewpoints. Delete one to save another."],
  viewpoint_outside_rooms: ["v4_viewpoint_outside_rooms", "Place the viewpoint inside a room."],
  viewpoint_room_no_photo: ["v4_viewpoint_room_no_photo", "Photos are off in this room. Place the viewpoint in another room."],
  viewpoint_in_no_go_zone: ["v4_viewpoint_in_no_go_zone", "That spot is in or next to a no-go zone or stairs. Move it at least 25 cm away."],
  viewpoint_zones_unavailable: ["v4_viewpoint_zones_unavailable", "The robot's no-go zones can't be read right now. Try again shortly."],
  viewpoint_map_unavailable: ["v4_viewpoint_map_changed", "The robot's map changed. Cancel, then place the viewpoint again."],
  map_changed: ["v4_viewpoint_map_changed", "The robot's map changed. Cancel, then place the viewpoint again."],
};

/**
 * Photos' viewpoints: the list with Delete, and placing a new one. Placing
 * puts a draft in the workspace state, so a map tap sets its spot and later
 * taps aim it; the turn buttons aim it without the map.
 */
export class MaticViewpointEditorV4 extends LitElement {
  static override properties = {
    backend: { attribute: false },
    entryId: { attribute: false },
    localize: { attribute: false },
    dates: { attribute: false },
    emit: { attribute: false },
    viewpoints: { attribute: false },
    marks: { attribute: false },
    _expanded: { state: true },
    _name: { state: true },
    _error: { state: true },
    _busy: { state: true },
    _confirm: { state: true },
  };

  static override styles = [tokens, base, controls, formControls, css`
:host { display: block; }
section { display: grid; gap: var(--ms-space-2); }
h3 button { display:flex; align-items:center; justify-content:space-between; min-block-size:var(--ms-control); inline-size:100%;
  background:transparent; padding:0; border:none; border-block-start:1px solid var(--ms-line); font:inherit; color:inherit; cursor:pointer; }
h3 button::after { content:"+"; font-size:calc(20rem/14); }
h3 button[aria-expanded=true]::after { content:"−"; }
h3 { margin: 0; font: var(--ms-t-body); font-weight: var(--ms-w-medium); }
p { margin: 0; font: var(--ms-t-meta); }
ul { display: grid; gap: var(--ms-space-1); margin: 0; padding: 0; list-style: none; }
li { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--ms-space-2); min-block-size: var(--ms-control-sm); font: var(--ms-t-meta); }
.actions { display: flex; flex-wrap: wrap; gap: var(--ms-space-2); }
.ms-field { display: grid; gap: var(--ms-space-1); font: var(--ms-t-meta); font-weight: var(--ms-w-medium); }
.draft { display:grid; gap:.75rem; }
.draft .actions { display:grid; grid-auto-flow:column; grid-auto-columns:1fr; }
.draft .actions:last-child { grid-template-columns:2fr 1fr; }
.draft p { font:var(--ms-t-body); }
.draft input { inline-size:100%; min-inline-size:0; }
section .ms-btn { min-block-size:var(--ms-control); }
section .add { inline-size:100%; }
li span { overflow-wrap:anywhere; }
[role="alert"] { color: color-mix(in srgb, var(--ms-danger) 82%, var(--ms-text)); }
`];

  backend: MaticBackend | null = null;
  entryId: string | null = null;
  localize?: Localize;
  dates?: DateFormat;
  emit: (intent: WorkspaceIntent) => void = () => {};
  /** Every saved viewpoint, on any map. */
  viewpoints: readonly GalleryViewpoint[] = [];
  /** The marks on the map Photos shows; null while that map is unknown. */
  marks: PhotoMarks | null = null;
  _expanded = false;
  _name = "";
  _error: string | null = null;
  _busy = false;
  /** The viewpoint whose Delete was pressed once. */
  _confirm: string | null = null;
  #placing = false;
  /** Focus Add viewpoint once it is back, after a save, cancel or delete. */
  #returnFocus = false;

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("marks") && changed.get("marks")?.draft?.spot !== this.marks?.draft?.spot) this._error = null;
  }

  protected override updated(changed: PropertyValues<this>): void {
    const placing = !!this.marks?.draft;
    if (placing && !this.#placing) this.renderRoot.querySelector<HTMLElement>("[role=status]")?.focus();
    this.#placing = placing;
    if (changed.has("_confirm") && this._confirm) this.renderRoot.querySelector<HTMLButtonElement>(".confirm .keep")?.focus();
    // The list and the draft arrive back through the workspace, a render or two after the press.
    const add = this.#returnFocus && this.renderRoot.querySelector<HTMLButtonElement>(".add");
    if (add) {
      add.focus();
      this.#returnFocus = false;
    }
  }

  #t(key: string, fallback: string, placeholders?: NoticePlaceholders): string {
    return translate(this.localize, key, fallback, placeholders, this.dates);
  }

  #start(): void {
    this._name = "";
    this._error = null;
    this._confirm = null;
    this.emit({ type: "edit-viewpoint", draft: { spot: null, heading: 0 } });
  }

  #cancel(): void {
    this._error = null;
    this.#returnFocus = true;
    this.emit({ type: "edit-viewpoint", draft: null });
  }

  #turn(direction: 1 | -1): void {
    const draft = this.marks?.draft;
    if (!draft?.spot) return;
    // Left is counter-clockwise from the robot's own view, whatever way the map is turned.
    this.emit({ type: "edit-viewpoint", draft: { ...draft, heading: Math.atan2(Math.sin(draft.heading + direction * TURN), Math.cos(draft.heading + direction * TURN)) } });
  }

  #changed(viewpoints: readonly GalleryViewpoint[]): void {
    this.dispatchEvent(new CustomEvent<readonly GalleryViewpoint[]>("viewpoints-changed", { detail: viewpoints }));
  }

  #refusal(error: unknown): string | null {
    const known = error instanceof BackendError ? REFUSALS[error.code] : undefined;
    return known ? this.#t(...known) : null;
  }

  async #save(event: Event): Promise<void> {
    event.preventDefault();
    const { backend, entryId, marks } = this;
    const draft = marks?.draft;
    if (!backend || !entryId || !draft || this._busy) return;
    const name = this._name.trim();
    if (!draft.spot) {
      this._error = this.#t("v4_viewpoint_place_first", "Tap the map to place the robot.");
      return;
    }
    if (!name) {
      this._error = this.#t("v4_viewpoint_name_invalid", "Give the viewpoint a name of up to 64 characters.");
      this.renderRoot.querySelector<HTMLInputElement>("input")?.focus();
      return;
    }
    this._busy = true;
    this._error = null;
    try {
      const saved = await backend.saveViewpoint(entryId, {
        name, x: draft.spot.x, y: draft.spot.y, heading: draft.heading, map_session_key: marks.mapSessionKey,
      });
      if (!this.isConnected) return;
      this.#changed([...this.viewpoints, saved]);
      // Only the draft this save sent is done; one cancelled, moved or started since stays.
      if (this.marks?.draft === draft) {
        this.#returnFocus = true;
        this.emit({ type: "edit-viewpoint", draft: null });
      }
    } catch (error) {
      if (this.marks?.draft !== draft) return;
      this._error = this.#refusal(error) ?? this.#t("v4_viewpoint_save_failed", "Couldn't save the viewpoint. Try again.");
    } finally {
      this._busy = false;
    }
  }

  async #delete(viewpoint: GalleryViewpoint): Promise<void> {
    const { backend, entryId } = this;
    if (!backend || !entryId || this._busy) return;
    this._busy = true;
    this._error = null;
    try {
      await backend.deleteViewpoint(entryId, viewpoint.id);
      this.#gone(viewpoint);
    } catch (error) {
      // A viewpoint already gone needs no retry; the list just drops it.
      if (error instanceof BackendError && error.status === 404) this.#gone(viewpoint);
      else this._error = this.#t("v4_viewpoint_delete_failed", "Couldn't delete the viewpoint. Try again.");
    } finally {
      this._busy = false;
    }
  }

  #gone(viewpoint: GalleryViewpoint): void {
    this._confirm = null;
    // While a viewpoint is placed, focus stays where the person is working.
    this.#returnFocus = !!this.marks && !this.marks.draft;
    this.#changed(this.viewpoints.filter((item) => item.id !== viewpoint.id));
  }

  #row(viewpoint: GalleryViewpoint) {
    if (this._confirm === viewpoint.id) {
      return html`<li class="confirm"><p>${this.#t("v4_viewpoint_delete_confirm", "Delete {name}? Update any checks that use this stop before running them again.", { name: viewpoint.name })}</p>
        <span class="actions">
          <button class="ms-btn ms-btn--sm ms-btn--primary ms-btn--danger" type="button" aria-disabled=${String(this._busy)} @click=${() => void this.#delete(viewpoint)}>${this.#t("v4_viewpoint_delete", "Delete viewpoint")}</button>
          <button class="ms-btn ms-btn--sm keep" type="button" ?disabled=${this._busy} @click=${async () => {
            this._confirm = null;
            this._error = null;
            await this.updateComplete;
            this.renderRoot.querySelectorAll<HTMLButtonElement>("li button")[this.viewpoints.indexOf(viewpoint)]?.focus();
          }}>${this.#t("v4_keep", "Keep")}</button>
        </span></li>`;
    }
    return html`<li><span>${viewpoint.name}</span>
      <button class="ms-btn ms-btn--sm ms-btn--danger" type="button" aria-label=${this.#t("v4_viewpoint_delete_named", "Delete {name}", { name: viewpoint.name })}
        @click=${() => { this._confirm = viewpoint.id; this._error = null; }}>${this.#t("v4_delete", "Delete")}</button></li>`;
  }

  #draft() {
    const spot = this.marks!.draft!.spot;
    return html`<form class="draft" @submit=${(event: Event) => void this.#save(event)}>
      <p role="status" tabindex="-1">${spot
        ? this.#t("v4_viewpoint_aim", "Tap the map to aim the camera.")
        : this.#t("v4_viewpoint_place_first", "Tap the map to place the robot.")}</p>
      ${spot ? html`<div class="actions">
        <button class="ms-btn ms-btn--sm ms-btn--secondary" type="button" @click=${() => this.#turn(1)}>${this.#t("v4_viewpoint_turn_left", "Turn left 15°")}</button>
        <button class="ms-btn ms-btn--sm ms-btn--secondary" type="button" @click=${() => this.#turn(-1)}>${this.#t("v4_viewpoint_turn_right", "Turn right 15°")}</button>
        <button class="ms-btn ms-btn--sm ms-btn--secondary" type="button" @click=${() => this.emit({ type: "edit-viewpoint", draft: { spot: null, heading: this.marks!.draft!.heading } })}>${this.#t("v4_viewpoint_move", "Move")}</button>
      </div>` : nothing}
      <label class="ms-field">${this.#t("v4_viewpoint_name", "Name")}
        <input type="text" maxlength="64" autocomplete="off" .value=${this._name} @input=${(event: Event) => { this._error = null; this._name = (event.currentTarget as HTMLInputElement).value; }}></label>
      ${this._error ? html`<p role="alert">${this._error}</p>` : nothing}
      <div class="actions">
        <button class="ms-btn ms-btn--primary" type="submit" aria-disabled=${String(this._busy)}>${this._busy ? this.#t("v4_saving", "Saving…") : this.#t("v4_viewpoint_save", "Save viewpoint")}</button>
        <button class="ms-btn" type="button" @click=${() => this.#cancel()}>${this.#t("v4_cancel", "Cancel")}</button>
      </div>
    </form>`;
  }

  protected override render() {
    if (this.marks?.draft) return html`<section>${this.#draft()}</section>`;
    return html`<section>
      <h3><button type="button" aria-expanded=${String(this._expanded)} ?disabled=${this._busy}
        @click=${() => { this._expanded = !this._expanded; this._confirm = null; }}>${this.#t("v4_photos_viewpoints", "Saved viewpoints")}</button></h3>
      ${this._expanded ? html`
      ${this.viewpoints.length ? html`<ul>${this.viewpoints.map((viewpoint) => this.#row(viewpoint))}</ul>`
        : html`<p class="ms-meta">${this.#t("v4_viewpoint_none", "Save a camera position and angle for future checks.")}</p>`}
      ${this._error ? html`<p role="alert">${this._error}</p>` : nothing}
      ${this.marks ? html`<div><button class="ms-btn ms-btn--secondary add" type="button" @click=${() => this.#start()}>${this.#t("v4_viewpoint_add", "Add viewpoint")}</button></div>`
        : html`<p class="ms-meta">${this.#t("v4_viewpoint_no_map", "Connect to the live map to add a viewpoint.")}</p>`}
      ` : nothing}
    </section>`;
  }
}

if (!customElements.get(VIEWPOINT_EDITOR_TAG)) customElements.define(VIEWPOINT_EDITOR_TAG, MaticViewpointEditorV4);

declare global {
  interface HTMLElementTagNameMap {
    [VIEWPOINT_EDITOR_TAG]: MaticViewpointEditorV4;
  }
}
