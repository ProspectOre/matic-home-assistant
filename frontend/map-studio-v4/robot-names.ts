import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { BackendError, type MaticBackend } from "./backend";
import type { Localize, NoticePlaceholders } from "./contracts";
import { controls } from "./controls";
import { formControls } from "./form-controls";
import { icon, iconChevronDown, iconChevronUp } from "./icons";
import { listStyles } from "./list-styles";
import { translate } from "./localize";
import { base, tokens } from "./tokens";

/** The longest name the server takes (names_view.py). */
const MAX_NAME = 64;

type Target = { readonly name: string; readonly floor?: number; readonly room?: string };
type Names = { readonly targets: readonly Target[]; readonly homeAssistant: string | null };

const isNamed = (value: unknown): value is { id: unknown; name: string } =>
  !!value && typeof value === "object" && typeof (value as { name?: unknown }).name === "string";

const parseNames = (value: unknown): Names => {
  const { robot, home_assistant: homeAssistant, floors, rooms } = (value ?? {}) as Record<string, unknown>;
  if ((robot !== null && typeof robot !== "string") || (homeAssistant !== null && typeof homeAssistant !== "string")
    || !Array.isArray(floors) || !Array.isArray(rooms)) throw new Error("invalid-names");
  return {
    homeAssistant,
    targets: [
      ...robot === null ? [] : [{ name: robot }],
      ...floors.map((item: unknown) => {
        if (!isNamed(item) || typeof item.id !== "number") throw new Error("invalid-names");
        return { name: item.name, floor: item.id };
      }),
      ...rooms.map((item: unknown) => {
        if (!isNamed(item) || typeof item.id !== "string") throw new Error("invalid-names");
        return { name: item.name, room: item.id };
      }),
    ],
  };
};

const same = (a: Target, b: Target | null): boolean => !!b && a.floor === b.floor && a.room === b.room;

/** What a refusal means to someone choosing a name; anything else is unconfirmed. */
const REFUSALS: Readonly<Record<string, readonly [string, string]>> = {
  invalid_name: ["v4_name_invalid", "Use 1 to 64 letters, numbers or symbols."],
  name_taken: ["v4_name_taken", "This name is already in use. Choose another."],
  robot_busy: ["v4_name_busy", "Can't rename a room until the robot is done and Home Assistant has recorded its clean."],
  unknown: ["v4_name_unknown", "This is no longer on the robot's map. Close Names, then open it again."],
};

/**
 * The names the robot keeps and the Matic app shows: its own, its floors' and
 * the rooms' on the current floor. Each is read from the robot when the row
 * opens, and a new one shows only once the robot lists it.
 */
class RobotNames extends LitElement {
  static override properties = {
    backend: { attribute: false },
    entryId: { attribute: false },
    connected: { attribute: false },
    localize: { attribute: false },
  };

  static override styles = [tokens, base, controls, formControls, listStyles, css`
:host { display: block; min-inline-size: 0; }
.group { border: 1px solid var(--ms-line); }
.open > button.ms-row { --ms-local: inherit; padding-inline: var(--ms-space-4); border-radius: inherit; }
.message, .note { margin: 0; padding: 0 var(--ms-space-4) var(--ms-space-3); color: var(--ms-text-quiet); font: var(--ms-t-meta); }
.message .ms-btn { margin-block-start: var(--ms-space-2); }
ul { margin: 0; padding: 0; list-style: none; }
li { display: flex; flex-wrap: wrap; align-items: center; gap: var(--ms-space-2) var(--ms-space-3); min-block-size: var(--ms-control-lg); padding: var(--ms-space-2) var(--ms-space-4); border-block-start: 1px solid var(--ms-line); }
li > .ms-row__body { overflow-wrap: anywhere; }
form { display: grid; flex: 1; gap: var(--ms-space-2); min-inline-size: 0; }
form p { margin: 0; }
form [role="alert"] { color: color-mix(in srgb, var(--ms-danger) 82%, var(--ms-text)); }
.actions { display: flex; flex-wrap: wrap; gap: var(--ms-space-2); }
.actions .ms-btn { flex: 1 1 auto; }
`];

  backend!: MaticBackend;
  entryId!: string;
  connected = false;
  localize?: Localize;

  #life = new AbortController();
  #open = false;
  #names: Names | null = null;
  #failed = false;
  #editing: Target | null = null;
  #draft = "";
  #busy = false;
  #error = "";
  #saved = "";

  readonly #t = (key: string, fallback: string, placeholders?: NoticePlaceholders): string =>
    translate(this.localize, key, fallback, placeholders);

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (!changed.has("entryId") && !changed.has("backend")) return;
    this.#life.abort();
    this.#life = new AbortController();
    this.#open = this.#busy = this.#failed = false;
    this.#names = this.#editing = null;
    this.#error = this.#saved = "";
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#life.abort();
  }

  async #send(init: RequestInit): Promise<Names> {
    return parseNames(await this.backend.photoChange(
      `/api/matic_robot/names/${encodeURIComponent(this.entryId)}`, init, this.#life.signal));
  }

  async #read(): Promise<void> {
    const { signal } = this.#life;
    this.#failed = false;
    this.requestUpdate();
    try {
      const names = await this.#send({ method: "GET" });
      if (signal.aborted) return;
      this.#names = names;
    } catch {
      if (signal.aborted) return;
      this.#failed = true;
    }
    this.requestUpdate();
  }

  #toggle(event: Event): void {
    this.#open = !this.#open;
    this.#names = this.#editing = null;
    this.#saved = "";
    this.requestUpdate();
    if (!this.#open) return;
    // The host moves the opened row to the top of the view (robot-settings.ts #reveal).
    this.dispatchEvent(new CustomEvent("reveal", { detail: event.currentTarget }));
    void this.#read();
  }

  #edit(target: Target): void {
    this.#editing = target;
    this.#draft = target.name;
    this.#error = this.#saved = "";
    this.requestUpdate();
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLInputElement>("form input")?.select());
  }

  #done(target: Target): void {
    this.#editing = null;
    this.#error = "";
    this.requestUpdate();
    const index = this.#names?.targets.findIndex((item) => same(item, target)) ?? -1;
    void this.updateComplete.then(() => this.renderRoot.querySelectorAll<HTMLElement>("li")[index]?.querySelector("button")?.focus());
  }

  async #save(event: SubmitEvent, target: Target): Promise<void> {
    event.preventDefault();
    const name = this.#draft.trim();
    if (this.#busy || !this.connected) return;
    if (name === target.name) { this.#done(target); return; }
    if (!name) {
      this.#error = this.#t(...REFUSALS.invalid_name!);
      this.requestUpdate();
      return;
    }
    const { signal } = this.#life;
    this.#busy = true;
    this.#error = "";
    this.requestUpdate();
    try {
      const { floor, room } = target;
      const names = await this.#send({
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, floor, room }),
      });
      if (signal.aborted) return;
      this.#names = names;
      this.#busy = false;
      this.#saved = this.#t("v4_name_saved", "Name saved");
      this.#done(target);
    } catch (error) {
      if (signal.aborted) return;
      this.#busy = false;
      const refusal = error instanceof BackendError ? REFUSALS[error.code] : undefined;
      this.#error = refusal ? this.#t(...refusal)
        : this.#t("v4_name_unconfirmed", "Home Assistant can't confirm the new name. Check that the robot is online, then try again.");
      this.requestUpdate();
    }
  }

  #kind({ floor, room }: Target): string {
    return room !== undefined ? this.#t("v4_name_room", "Room") : floor !== undefined ? this.#t("v4_name_floor", "Floor") : this.#t("v4_robot", "Robot");
  }

  #form(target: Target) {
    const note = target.room !== undefined
      ? this.#t("v4_name_room_note", "Saved plans and cleaning history follow the new name. Change the old name in automations and scripts that mention it.")
      : target.floor === undefined && this.#names?.homeAssistant
        ? this.#t("v4_name_robot_note", "Home Assistant keeps showing the name set there: {name}.", { name: this.#names.homeAssistant }) : "";
    return html`<form @submit=${(event: SubmitEvent) => void this.#save(event, target)}>
      <label class="ms-field"><span>${this.#kind(target)}</span>
        <input type="text" name="name" required maxlength=${MAX_NAME} autocomplete="off" dir="auto" .value=${this.#draft} ?disabled=${this.#busy}
          aria-describedby="name-note" @input=${(event: Event) => { this.#draft = (event.currentTarget as HTMLInputElement).value; }}
          @keydown=${(event: KeyboardEvent) => { if (event.key === "Escape" && !this.#busy) { event.stopPropagation(); this.#done(target); } }}></label>
      ${note ? html`<p class="ms-meta" id="name-note">${note}</p>` : nothing}
      ${this.#error ? html`<p class="ms-meta" role="alert">${this.#error}</p>` : nothing}
      <div class="actions">
        <button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.#busy} @click=${() => this.#done(target)}>${this.#t("v4_cancel", "Cancel")}</button>
        <button class="ms-btn ms-btn--primary" type="submit" ?disabled=${this.#busy || !this.connected}>${this.#busy ? this.#t("v4_saving", "Saving…") : this.#t("v4_save", "Save")}</button>
      </div>
    </form>`;
  }

  #list({ targets }: Names) {
    return html`<ul>${targets.map((target) => html`<li>${same(target, this.#editing) ? this.#form(target) : html`
      <span class="ms-row__body"><strong><bdi>${target.name}</bdi></strong><small>${this.#kind(target)}</small></span>
      <button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.#busy || !this.connected}
        aria-label=${this.#t("v4_rename_named", "Rename {name}", { name: target.name })} @click=${() => this.#edit(target)}>${this.#t("v4_route_rename", "Rename")}</button>`}</li>`)}</ul>`;
  }

  protected override render() {
    const open = this.#open;
    return html`<div class="ms-group group"><div class="open">
      <button class="ms-row" type="button" aria-expanded=${String(open)} ?disabled=${!this.connected && !open}
        @click=${(event: Event) => this.#toggle(event)}>
        <span class="ms-row__body"><strong>${this.#t("v4_names", "Names")}</strong>
          ${open ? nothing : html`<small>${this.#t("v4_names_detail", "Rename the robot, its floors and rooms")}</small>`}</span>
        <span class="ms-row__trail">${icon(open ? iconChevronUp : iconChevronDown)}</span>
      </button>
      ${!open ? nothing : html`
        <p class="note" role="status">${this.#saved || (this.#names || this.#failed ? this.#t("v4_names_note", "The Matic app shows these names too.") : this.#t("v4_workflow_loading", "Loading…"))}</p>
        ${this.#names ? this.#list(this.#names) : this.#failed ? html`<div class="message" role="alert">
          ${this.#t("v4_names_failed", "Couldn't load the names. Check that the robot is online, then try again.")}<br>
          <button class="ms-btn" type="button" ?disabled=${!this.connected} @click=${() => void this.#read()}>${this.#t("v4_retry", "Try again")}</button></div>` : nothing}`}
    </div></div>`;
  }
}

if (!customElements.get("matic-robot-names-v4")) customElements.define("matic-robot-names-v4", RobotNames);
