import { mdiTrashCanOutline } from "@mdi/js";
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { BackendError, type MaticBackend } from "./backend";
import type { CleaningMode } from "./backend-contracts";
import { modeLabel } from "./cleaning-labels";
import type { DateFormat, Localize } from "./contracts";
import { controls } from "./controls";
import { icon, iconChevronDown, iconChevronUp } from "./icons";
import { listStyles } from "./list-styles";
import { translate } from "./localize";
import { formatNumber, type Translate } from "./plan-copy";
import { moreInfo } from "./robot-details";
import { switchStyles } from "./switch-styles";
import { base, tokens } from "./tokens";

/** One schedule as schedule_edit_view.py lists it. */
interface Schedule {
  readonly id: string;
  readonly revision: string;
  readonly name: string | null;
  readonly enabled: boolean | null;
  readonly weekdays: readonly string[];
  readonly minute: number | null;
  readonly timezone: string | null;
  readonly cleaning_mode: CleaningMode | null;
  readonly rooms: readonly string[];
  readonly room_count: number;
}

const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
// Answers that prove nothing reached the robot. Any other failure, a lost
// reply included, leaves the outcome open.
const NOT_SENT = new Set(["robot_unavailable", "robot_not_found", "invalid_request"]);

/**
 * The cleaning schedules the robot keeps itself: read when the row opens, each
 * with a switch and a removal that asks first. Every change is followed by a
 * fresh read, so what shows is what the robot has.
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
  };

  static override styles = [tokens, base, controls, listStyles, switchStyles, css`
:host { display: block; min-inline-size: 0; }
.group { border: 1px solid var(--ms-line); }
.group > div > button.ms-row { --ms-local: inherit; padding-inline: var(--ms-space-4); border-radius: inherit; }
.message { margin: 0; padding: 0 var(--ms-space-4) var(--ms-space-3); color: var(--ms-text-quiet); font: var(--ms-t-meta); }
ul { margin: 0; padding: 0; list-style: none; }
li { border-block-start: 1px solid var(--ms-line); }
.schedule { display: flex; align-items: center; gap: var(--ms-space-2); padding: var(--ms-space-2) var(--ms-space-4); overflow-wrap: anywhere; }
.confirm { display: grid; gap: var(--ms-space-2); padding: var(--ms-space-3) var(--ms-space-4); }
.confirm p { margin: 0; overflow-wrap: anywhere; }
.actions { display: flex; flex-wrap: wrap; gap: var(--ms-space-2); }
.actions .ms-btn { flex: 1 1 auto; }
.remove { flex: none; min-inline-size: var(--ms-control); padding: 0; }
.footer { padding: var(--ms-space-3) var(--ms-space-4); border-block-start: 1px solid var(--ms-line); }
`];

  backend: MaticBackend | null = null;
  entryId!: string;
  connected = false;
  robotConnected = false;
  calendar: string | null = null;
  localize?: Localize;
  dates?: DateFormat;

  #life = new AbortController();
  #open = false;
  #busy = false;
  #schedules: readonly Schedule[] | null = null;
  #confirming: string | null = null;
  #message = "";

  readonly #t: Translate = (key, fallback, placeholders) => translate(this.localize, key, fallback, placeholders);

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("entryId") || changed.has("backend")) {
      this.#life.abort();
      this.#life = new AbortController();
      this.#open = this.#busy = false;
      this.#schedules = this.#confirming = null;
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

  async #read(message = ""): Promise<void> {
    const { signal } = this.#life;
    this.#busy = true;
    this.requestUpdate();
    try {
      const reply = await this.#send({ method: "GET" }, signal) as { schedules?: unknown } | null;
      if (signal.aborted) return;
      if (!Array.isArray(reply?.schedules)) throw new Error("invalid-schedules");
      this.#schedules = reply.schedules as Schedule[];
      this.#message = message;
    } catch {
      if (signal.aborted) return;
      this.#schedules = null;
      this.#message = [message, this.#t("v4_schedules_unread", "Couldn’t read the robot's schedules. Check that the robot is online, then try again.")].filter(Boolean).join(" ");
    }
    this.#busy = false;
    this.requestUpdate();
  }

  async #change(method: "PUT" | "DELETE", schedule: Schedule, enabled?: boolean): Promise<void> {
    if (this.#held()) return;
    const { signal } = this.#life;
    this.#busy = true;
    this.#confirming = null;
    this.#message = this.#t("v4_saving", "Saving…");
    this.requestUpdate();
    let message = method === "DELETE" ? this.#t("v4_schedule_removed", "{name} was removed.", { name: this.#name(schedule) }) : "";
    try {
      await this.#send({ method, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: schedule.id, revision: schedule.revision, enabled }) }, signal);
    } catch (error) {
      const code = error instanceof BackendError ? error.code : "";
      message = code === "schedule_changed"
        ? this.#t("v4_schedule_changed", "This schedule changed since you opened it. Nothing was sent. Check it below, then try again.")
        : NOT_SENT.has(code)
          ? this.#t("v4_schedule_not_sent", "This change wasn't sent. Check that the robot is online, then try again.")
          : this.#t("v4_schedule_unconfirmed", "The robot hasn't confirmed this change. Check the schedule in the Matic app before you try again.");
    }
    if (signal.aborted) return;
    await this.#read(message);
    // The removed row, or the question it was asked in, held the focus.
    if (method === "DELETE") this.#focus("[data-toggle]");
  }

  #focus(selector: string): void {
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>(selector)?.focus());
  }

  #held(): boolean {
    return this.#busy || !this.connected || !this.robotConnected;
  }

  #toggle(event: Event): void {
    this.#open = !this.#open;
    this.#confirming = null;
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
    return schedule.name ?? this.#t("v4_schedule_unnamed", "Scheduled clean");
  }

  #detail(schedule: Schedule): string {
    const language = this.dates?.language;
    const format = (options: Intl.DateTimeFormatOptions, at: number): string =>
      new Intl.DateTimeFormat(language, { ...options, timeZone: "UTC" }).format(at);
    // January 1, 2024 was a Monday.
    const days = schedule.weekdays.length === 7 ? this.#t("v4_schedule_every_day", "Every day")
      : schedule.weekdays.map((day) => format({ weekday: "short" }, Date.UTC(2024, 0, 1 + WEEKDAYS.indexOf(day)))).join(", ");
    const time = schedule.minute === null ? "" : format({ timeStyle: "short" }, schedule.minute * 60_000);
    // The robot's clock is named when it isn't the one Home Assistant shows.
    const zone = time && schedule.timezone && schedule.timezone !== this.dates?.timeZone ? ` (${schedule.timezone})` : "";
    const count = schedule.room_count;
    const rooms = schedule.rooms.length === count ? schedule.rooms.join(", ")
      : count === 1 ? this.#t("v4_schedule_rooms_one", "1 room")
        : this.#t("v4_schedule_rooms", "{count} rooms", { count: formatNumber(language ?? "", count) });
    return [days, `${time}${zone}`, schedule.cleaning_mode ? modeLabel(this.#t, schedule.cleaning_mode) : "", rooms].filter(Boolean).join(" · ");
  }

  #row(schedule: Schedule, index: number) {
    const name = this.#name(schedule);
    if (this.#confirming === schedule.id) return html`<li><div class="confirm" role="group" aria-label=${this.#t("v4_schedule_remove", "Remove schedule")}>
      <p id="question">${this.#t("v4_schedule_remove_confirm", "Remove {name}? The robot stops cleaning on it. Home Assistant can't bring it back, so you would have to set it up again in the Matic app.", { name })}</p>
      <div class="actions">
        <button class="ms-btn ms-btn--secondary" type="button" aria-describedby="question"
          @click=${() => this.#ask(null, schedule.id)}>${this.#t("v4_schedule_keep", "Keep schedule")}</button>
        <button class="ms-btn ms-btn--primary ms-btn--danger" type="button" ?disabled=${this.#held()}
          @click=${() => void this.#change("DELETE", schedule)}>${this.#t("v4_schedule_remove", "Remove schedule")}</button>
      </div></div></li>`;
    const known = schedule.enabled !== null;
    return html`<li class="schedule">
      <span class="ms-row__body"><strong id=${`name-${index}`} dir="auto">${name}</strong>
        <small class="ms-meta" id=${`detail-${index}`}>${this.#detail(schedule)}</small>
        ${known ? nothing : html`<small class="ms-meta">${this.#t("v4_schedule_state_unknown", "Home Assistant can't tell if this one is on. Change it in the Matic app.")}</small>`}</span>
      ${known ? html`<button class="ms-btn remove" type="button" data-remove=${schedule.id} ?disabled=${this.#held()}
          aria-label=${this.#t("v4_schedule_remove_named", "Remove {name}", { name })} aria-describedby=${`detail-${index}`}
          @click=${() => this.#ask(schedule, schedule.id)}>${icon(mdiTrashCanOutline)}</button>
        <button class="ms-switch" type="button" role="switch" aria-labelledby=${`name-${index}`} aria-describedby=${`detail-${index}`}
          aria-checked=${String(schedule.enabled)} aria-disabled=${String(this.#held())}
          @click=${() => void this.#change("PUT", schedule, !schedule.enabled)}></button>` : nothing}
    </li>`;
  }

  #content() {
    const schedules = this.#schedules;
    const offline = !this.connected ? this.#t("v4_setting_needs_home_assistant", "Can't change this until Home Assistant reconnects.")
      : !this.robotConnected ? this.#t("v4_setting_needs_robot", "Can't change this until the robot is online.") : "";
    const status = offline || this.#message || (this.#busy ? this.#t("v4_workflow_loading", "Loading…") : "");
    return html`<p class="message" role="status">${status || (schedules?.length === 0
        ? this.#t("v4_schedules_none", "The robot has no schedules. Add one in the Matic app.")
        : this.#t("v4_schedules_add", "The robot keeps these. Add or change one in the Matic app."))}</p>
      ${schedules ? html`<ul>${schedules.map((schedule, index) => this.#row(schedule, index))}</ul>` : nothing}
      ${schedules && !this.calendar ? nothing : html`<div class="footer actions">
        ${schedules ? nothing : html`<button class="ms-btn ms-btn--secondary" type="button" ?disabled=${this.#busy || !this.connected}
          @click=${() => void this.#read()}>${this.#t("v4_retry", "Try again")}</button>`}
        ${this.calendar ? html`<button class="ms-btn ms-btn--secondary" type="button"
          @click=${(event: Event) => moreInfo(event.currentTarget, this.calendar!)}>${this.#t("v4_schedules_calendar", "Open calendar")}</button>` : nothing}
      </div>`}`;
  }

  protected override render() {
    return html`<div class="ms-group group"><div>
      <button class="ms-row" type="button" data-toggle aria-expanded=${String(this.#open)} @click=${(event: Event) => this.#toggle(event)}>
        <span class="ms-row__body"><strong>${this.#t("v4_matic_app_schedules", "Matic app schedules")}</strong>
          ${this.#open ? nothing : html`<small>${this.#t("v4_matic_app_schedules_detail", "Turn one on or off, or remove it.")}</small>`}</span>
        <span class="ms-row__trail">${icon(this.#open ? iconChevronUp : iconChevronDown)}</span>
      </button>
      ${this.#open ? this.#content() : nothing}
    </div></div>`;
  }
}

if (!customElements.get("matic-robot-schedules-v4")) customElements.define("matic-robot-schedules-v4", RobotSchedules);
