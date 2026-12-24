import { mdiPencilOutline, mdiTrashCanOutline } from "@mdi/js";
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { keyed } from "lit/directives/keyed.js";
import { BackendError, type MaticBackend } from "./backend";
import type { CleaningMode, CoverageSetting } from "./backend-contracts";
import { modeLabel } from "./cleaning-labels";
import type { DateFormat, Localize } from "./contracts";
import { controls } from "./controls";
import { icon, iconChevronDown, iconChevronUp } from "./icons";
import { listStyles } from "./list-styles";
import { translate } from "./localize";
import { formatNumber, type Translate } from "./plan-copy";
import { moreInfo } from "./robot-details";
import { weekdayName, type ScheduleDraft, type ScheduleKind } from "./robot-schedule-form";
import "./robot-schedule-form";
import { switchStyles } from "./switch-styles";
import { base, tokens } from "./tokens";

/** One schedule as schedule_edit_view.py lists it. */
interface Schedule {
  readonly id: string;
  readonly revision: string;
  readonly kind: ScheduleKind;
  readonly enabled: boolean | null;
  readonly editable: boolean;
  readonly weekdays: readonly string[];
  readonly minute: number | null;
  readonly timezone: string | null;
  // Only a cleaning schedule has these.
  readonly name?: string | null;
  readonly cleaning_mode?: CleaningMode | null;
  readonly rooms?: readonly string[];
  readonly room_count?: number;
  // Only one whose rooms and settings are all known here.
  readonly room_ids?: readonly string[];
  readonly coverage_setting?: CoverageSetting;
}

interface Listed {
  readonly schedules: readonly Schedule[];
  /** Rooms a new cleaning schedule can have: those of the floor the robot is on. */
  readonly rooms: readonly { readonly id: string; readonly name: string }[];
  readonly can_add_refill: boolean;
}

// Answers that prove nothing reached the robot. Any other failure, a lost
// reply included, leaves the outcome open.
const NOT_SENT = new Set(["robot_unavailable", "robot_not_found", "invalid_request", "schedule_arrived", "schedule_app_only"]);

/**
 * The cleaning and refill schedules the robot keeps itself: read when the row
 * opens, each with a switch, a form to change it, and a removal that
 * asks first. Every change is followed by a fresh read, so what shows is what
 * the robot has.
 */
class RobotSchedules extends LitElement {
  static override properties = {
    backend: { attribute: false },
    entryId: { attribute: false },
    connected: { attribute: false },
    robotConnected: { attribute: false },
    calendar: { attribute: false },
    localize: { attribute: false },
    dates: { attribute: false },
    defaults: { attribute: false },
  };

  static override styles = [tokens, base, controls, listStyles, switchStyles, css`
:host { display: block; min-inline-size: 0; }
.group > div > button.ms-row { --ms-local: inherit; padding-inline: var(--ms-space-4); border-radius: inherit; }
.message { margin: 0; padding: 0 var(--ms-space-4) var(--ms-space-3); color: var(--ms-text-quiet); font: var(--ms-t-meta); }
ul { margin: 0; padding: 0; list-style: none; }
li { border-block-start: 1px solid var(--ms-line); }
.schedule { display: flex; align-items: center; gap: var(--ms-space-2); padding: var(--ms-space-2) var(--ms-space-4); overflow-wrap: anywhere; }
.confirm { display: grid; gap: var(--ms-space-2); padding: var(--ms-space-3) var(--ms-space-4); }
.confirm p { margin: 0; overflow-wrap: anywhere; }
.actions { display: flex; flex-wrap: wrap; gap: var(--ms-space-2); }
.actions .ms-btn { flex: 1 1 auto; }
.icon { flex: none; min-inline-size: var(--ms-control); padding: 0; }
.footer { padding: var(--ms-space-3) var(--ms-space-4); border-block-start: 1px solid var(--ms-line); }
`];

  backend: MaticBackend | null = null;
  entryId!: string;
  connected = false;
  robotConnected = false;
  calendar: string | null = null;
  localize?: Localize;
  dates?: DateFormat;
  /** What a new cleaning schedule starts with. */
  defaults: Pick<NonNullable<ScheduleDraft["cleaning"]>, "mode" | "coverage"> = { mode: "vacuum", coverage: "standard" };

  #life = new AbortController();
  #open = false;
  #busy = false;
  #listed: Listed | null = null;
  // The schedule in the form, or the kind of the one being added.
  #editing: Schedule | ScheduleKind | null = null;
  #confirming: string | null = null;
  #message = "";

  readonly #t: Translate = (key, fallback, placeholders) => translate(this.localize, key, fallback, placeholders);

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("entryId") || changed.has("backend")) {
      this.#life.abort();
      this.#life = new AbortController();
      this.#open = this.#busy = false;
      this.#listed = this.#confirming = this.#editing = null;
      this.#message = "";
    }
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#life.abort();
  }

  #send(init: RequestInit, signal: AbortSignal): Promise<unknown> {
    if (!this.backend) return Promise.reject(new BackendError("robot_unavailable"));
    return this.backend.photoChange(`/api/matic_robot/schedules/${encodeURIComponent(this.entryId)}`, init, signal);
  }

  /** `keep` leaves an open form and what was entered in it if the read fails. */
  async #read(message = "", keep = false): Promise<void> {
    const { signal } = this.#life;
    this.#busy = true;
    this.requestUpdate();
    try {
      const reply = await this.#send({ method: "GET" }, signal) as Partial<Listed> | null;
      if (signal.aborted) return;
      if (!Array.isArray(reply?.schedules) || !Array.isArray(reply.rooms)) throw new Error("invalid-schedules");
      this.#listed = reply as Listed;
      this.#message = message;
    } catch {
      if (signal.aborted) return;
      if (!keep) this.#listed = null;
      this.#message = [message, this.#t("v4_schedules_unread", "Couldn't read the robot's schedules. Check that the robot is online, then try again.")].filter(Boolean).join(" ");
    }
    this.#busy = false;
    this.requestUpdate();
  }

  async #change(method: "POST" | "PUT" | "DELETE", body: object, done = ""): Promise<boolean> {
    if (this.#held()) return false;
    const { signal } = this.#life;
    this.#busy = true;
    this.#confirming = null;
    this.#message = this.#t("v4_saving", "Saving…");
    this.requestUpdate();
    let message = done;
    let settled = true;
    try {
      await this.#send({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, signal);
    } catch (error) {
      const code = error instanceof BackendError ? error.code : "";
      settled = !NOT_SENT.has(code);
      message = code === "schedule_changed"
        ? this.#t("v4_schedule_changed", "This schedule changed since you opened it. Nothing was sent. Check it below, then try again.")
        : code === "schedule_arrived"
          ? this.#t("v4_schedule_arrived", "The schedule you added before is there after all, so nothing was sent. Check it below. Save again to add this one too.")
        : code === "schedule_app_only"
          ? this.#t("v4_schedule_app_only", "This one can only be changed in the Matic app.")
        : settled
          ? this.#t("v4_schedule_unconfirmed", "The robot hasn't confirmed this change. Check the schedule in the Matic app before you try again.")
          : this.#t("v4_schedule_not_sent", "This change wasn't sent. Check that the robot is online, then try again.");
    }
    if (signal.aborted) return false;
    await this.#read(message, !settled);
    return settled;
  }

  async #remove(schedule: Schedule): Promise<void> {
    await this.#change("DELETE", { id: schedule.id, revision: schedule.revision },
      this.#t("v4_schedule_removed", "{name} was removed.", { name: this.#name(schedule) }));
    // The removed row, or the question it was asked in, held the focus.
    this.#focus("[data-toggle]");
  }

  async #save(fields: object): Promise<void> {
    const editing = this.#editing;
    if (!editing) return;
    const settled = typeof editing === "string"
      ? await this.#change("POST", { kind: editing, ...fields }, this.#t("v4_schedule_added", "The schedule was added."))
      : await this.#change("PUT", { id: editing.id, revision: editing.revision, ...fields }, this.#t("v4_schedule_saved", "The schedule was changed."));
    // What the person entered stays while nothing was sent.
    if (settled && this.#editing === editing) this.#edit(null);
  }

  #edit(target: Schedule | ScheduleKind | null): void {
    const from = this.#editing;
    this.#editing = target;
    this.#confirming = null;
    this.requestUpdate();
    if (from && !target) this.#focus(typeof from === "string" ? `[data-add="${from}"]` : `[data-edit="${from.id}"]`);
  }

  #focus(selector: string): void {
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>(selector)?.focus());
  }

  #held(): boolean {
    return this.#busy || !this.connected || !this.robotConnected;
  }

  #toggle(event: Event): void {
    this.#open = !this.#open;
    this.#confirming = this.#editing = null;
    this.#message = "";
    this.requestUpdate();
    if (!this.#open) return;
    // The host moves the opened row to the top of the view (robot-settings.ts #reveal).
    this.dispatchEvent(new CustomEvent("reveal", { detail: event.currentTarget }));
    if (!this.#busy) void this.#read();
  }

  #ask(schedule: Schedule | null, from: string): void {
    this.#confirming = schedule?.id ?? null;
    this.requestUpdate();
    this.#focus(schedule ? ".confirm button" : `[data-remove="${from}"]`);
  }

  #name(schedule: Schedule): string {
    return schedule.kind === "refill" ? this.#t("v4_schedule_refill", "Water refill")
      : schedule.name ?? this.#t("v4_schedule_unnamed", "Scheduled clean");
  }

  #detail(schedule: Schedule): string {
    const language = this.dates?.language;
    const days = schedule.weekdays.length === 7 ? this.#t("v4_schedule_every_day", "Every day")
      : schedule.weekdays.map((day) => weekdayName(language, day, "short")).join(", ");
    const time = schedule.minute === null ? ""
      : new Intl.DateTimeFormat(language, { timeStyle: "short", timeZone: "UTC" }).format(schedule.minute * 60_000);
    const zone = time && this.#zone(schedule.timezone);
    const { rooms = [], room_count: count = 0 } = schedule;
    const where = rooms.length === count ? rooms.join(", ")
      : count === 1 ? this.#t("v4_schedule_rooms_one", "1 room")
        : this.#t("v4_schedule_rooms", "{count} rooms", { count: formatNumber(language ?? "", count) });
    return [days, zone ? `${time} (${zone})` : time, schedule.cleaning_mode ? modeLabel(this.#t, schedule.cleaning_mode) : "", where].filter(Boolean).join(" · ");
  }

  /** The robot's time zone, named only when it isn't the one Home Assistant shows. */
  #zone(timezone: string | null): string | null {
    return timezone !== this.dates?.timeZone ? timezone : null;
  }

  #form(editing: Schedule | ScheduleKind) {
    const draft: ScheduleDraft = typeof editing === "string"
      ? { kind: editing, name: "", named: editing === "cleaning", stored: false, weekdays: [], minute: null, zone: null,
        cleaning: editing === "cleaning" ? { rooms: [], ...this.defaults } : null }
      : { kind: editing.kind, name: this.#name(editing), named: Boolean(editing.name), stored: true, weekdays: editing.weekdays, minute: editing.minute, zone: this.#zone(editing.timezone),
        cleaning: editing.room_ids && editing.cleaning_mode && editing.coverage_setting
          ? { rooms: editing.room_ids, mode: editing.cleaning_mode, coverage: editing.coverage_setting } : null };
    return keyed(editing, html`<matic-schedule-form-v4 .draft=${draft} .rooms=${this.#listed?.rooms ?? []} .held=${this.#held()}
      .localize=${this.localize} .dates=${this.dates} @cancel=${() => this.#edit(null)}
      @save=${(event: CustomEvent<object>) => void this.#save(event.detail)}></matic-schedule-form-v4>`);
  }

  #row(schedule: Schedule, index: number) {
    const name = this.#name(schedule);
    if (this.#confirming === schedule.id) return html`<li><div class="confirm" role="group" aria-label=${this.#t("v4_schedule_remove", "Remove schedule")}>
      <p id="question">${this.#t("v4_schedule_remove_confirm", "Remove {name}? The robot stops running it. This can't be undone.", { name })}</p>
      <div class="actions">
        <button class="ms-btn ms-btn--secondary" type="button" aria-describedby="question"
          @click=${() => this.#ask(null, schedule.id)}>${this.#t("v4_schedule_keep", "Keep schedule")}</button>
        <button class="ms-btn ms-btn--primary ms-btn--danger" type="button" ?disabled=${this.#held()}
          @click=${() => void this.#remove(schedule)}>${this.#t("v4_schedule_remove", "Remove schedule")}</button>
      </div></div></li>`;
    if (typeof this.#editing === "object" && this.#editing?.id === schedule.id) return html`<li>${this.#form(this.#editing)}</li>`;
    return html`<li class="schedule">
      <span class="ms-row__body"><strong id=${`name-${index}`} dir="auto">${name}</strong>
        <small class="ms-meta" id=${`detail-${index}`}>${this.#detail(schedule)}</small>
        ${schedule.editable ? nothing : html`<small class="ms-meta">${this.#t("v4_schedule_app_only", "This one can only be changed in the Matic app.")}</small>`}</span>
      ${schedule.editable ? html`<button class="ms-btn icon" type="button" data-edit=${schedule.id} ?disabled=${this.#held()}
          aria-label=${this.#t("v4_schedule_change_named", "Change {name}", { name })} aria-describedby=${`detail-${index}`}
          @click=${() => this.#edit(schedule)}>${icon(mdiPencilOutline)}</button>
        <button class="ms-btn icon" type="button" data-remove=${schedule.id} ?disabled=${this.#held()}
          aria-label=${this.#t("v4_schedule_remove_named", "Remove {name}", { name })} aria-describedby=${`detail-${index}`}
          @click=${() => this.#ask(schedule, schedule.id)}>${icon(mdiTrashCanOutline)}</button>
        <button class="ms-switch" type="button" role="switch" aria-labelledby=${`name-${index}`} aria-describedby=${`detail-${index}`}
          aria-checked=${String(schedule.enabled)} aria-disabled=${String(this.#held())}
          @click=${() => void this.#change("PUT", { id: schedule.id, revision: schedule.revision, enabled: !schedule.enabled })}></button>` : nothing}
    </li>`;
  }

  #content() {
    const listed = this.#listed;
    const editing = this.#editing;
    const offline = !this.connected ? this.#t("v4_setting_needs_home_assistant", "Can't change this until Home Assistant reconnects.")
      : !this.robotConnected ? this.#t("v4_setting_needs_robot", "Can't change this until the robot is online.") : "";
    const status = offline || this.#message || (this.#busy ? this.#t("v4_workflow_loading", "Loading…") : "");
    const add = (kind: ScheduleKind, label: string, offered: boolean) => !listed || !offered || editing === kind ? nothing
      : html`<button class="ms-btn ms-btn--secondary" type="button" data-add=${kind} ?disabled=${this.#held()}
        @click=${() => this.#edit(kind)}>${label}</button>`;
    return html`<p class="message" role="status">${status || (listed?.schedules.length === 0
        ? this.#t("v4_schedules_none", "The robot has no schedules.")
        : this.#t("v4_schedules_add", "The robot runs these by itself, even when Home Assistant is off."))}</p>
      ${listed ? html`<ul>${listed.schedules.map((schedule, index) => this.#row(schedule, index))}
        ${typeof editing === "string" ? html`<li>${this.#form(editing)}</li>` : nothing}</ul>` : nothing}
      ${listed && !listed.can_add_refill ? html`<p class="message">${this.#t("v4_schedule_needs_sink", "To add a refill schedule, first save this floor's sink location in the Matic app.")}</p>` : nothing}
      <div class="footer actions">
        ${listed ? nothing : html`<button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.#busy || !this.connected}
          @click=${() => void this.#read()}>${this.#t("v4_retry", "Try again")}</button>`}
        ${add("cleaning", this.#t("v4_schedule_add_cleaning", "Add cleaning schedule"), Boolean(listed?.rooms.length))}
        ${add("refill", this.#t("v4_schedule_add_refill", "Add refill schedule"), Boolean(listed?.can_add_refill))}
        ${this.calendar ? html`<button class="ms-btn ms-btn--secondary" type="button"
          @click=${(event: Event) => moreInfo(event.currentTarget, this.calendar!)}>${this.#t("v4_schedules_calendar", "Open calendar")}</button>` : nothing}
      </div>`;
  }

  protected override render() {
    return html`<div class="ms-group group"><div>
      <button class="ms-row" type="button" data-toggle aria-expanded=${String(this.#open)} @click=${(event: Event) => this.#toggle(event)}>
        <span class="ms-row__body"><strong>${this.#t("v4_matic_app_schedules", "Matic app schedules")}</strong>
          ${this.#open ? nothing : html`<small>${this.#t("v4_matic_app_schedules_detail", "Add, change or remove what the robot runs by itself.")}</small>`}</span>
        <span class="ms-row__trail">${icon(this.#open ? iconChevronUp : iconChevronDown)}</span>
      </button>
      ${this.#open ? this.#content() : nothing}
    </div></div>`;
  }
}

if (!customElements.get("matic-robot-schedules-v4")) customElements.define("matic-robot-schedules-v4", RobotSchedules);
