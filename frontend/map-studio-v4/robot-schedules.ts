import { mdiBroom, mdiFaucet, mdiPlus } from "@mdi/js";
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { keyed } from "lit/directives/keyed.js";
import { BackendError, type MaticBackend } from "./backend";
import type { CleaningMode, CoverageSetting } from "./backend-contracts";
import { modeLabel } from "./cleaning-labels";
import type { DateFormat, Localize, ScheduledRun } from "./contracts";
import { controls } from "./controls";
import { icon, iconBack, iconChevronRight } from "./icons";
import { listStyles } from "./list-styles";
import { formatDateTime, formatList, translate } from "./localize";
import { messageStyles } from "./message-styles";
import { PageHistory } from "./page-history";
import { formatNumber, type Translate } from "./plan-copy";
import { moreInfo } from "./robot-details";
import type { ScheduleDraft, ScheduleForm, ScheduleKind } from "./robot-schedule-form";
import "./robot-schedule-form";
import { WEEKDAYS, nextRun, nextText, otherZone, timeParts, todayName, weekdayName, whenText, type WeeklyRun } from "./schedule-times";
import { switchStyles } from "./switch-styles";
import { base, tokens } from "./tokens";

/** One schedule as schedule_edit_view.py lists it. */
interface Schedule extends WeeklyRun {
  readonly id: string;
  readonly revision: string;
  readonly kind: ScheduleKind;
  readonly enabled: boolean | null;
  readonly editable: boolean;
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

type Tone = "success" | "warning";

/** The most runs one day shows in the week. */
const DAY_MAX = 3;

/**
 * Schedules: the cleaning and refill schedules the robot keeps itself. A row
 * in Robot settings opens the page: the next clean and the week, then every
 * schedule with its switch. A schedule, or Add, opens the form on a page of
 * its own, which also removes it after a question. The robot is read as the
 * page opens and again after every change, so what shows is what it has.
 */
class RobotSchedules extends LitElement {
  static override properties = {
    backend: { attribute: false },
    entryId: { attribute: false },
    connected: { attribute: false },
    robotConnected: { attribute: false },
    calendar: { attribute: false },
    next: { attribute: false },
    localize: { attribute: false },
    dates: { attribute: false },
    defaults: { attribute: false },
  };

  static override styles = [tokens, base, controls, listStyles, switchStyles, messageStyles, css`
:host { display: block; min-inline-size: 0; container-type: inline-size; }
p, h3, h4 { margin: 0; overflow-wrap: anywhere; }
.page { display: grid; gap: var(--ms-space-4); }
header { display: flex; flex-wrap: wrap; align-items: center; gap: var(--ms-space-2); min-block-size: var(--ms-control); scroll-margin-block-start: var(--ms-space-4); }
/* The arrow lines up with the page, as the panel's own does (workflow-styles.ts). */
.back { flex: none; margin-inline: max((1.25rem - var(--ms-control)) / 2, -1 * var(--ms-space-3)) calc(-1 * var(--ms-space-2)); padding: 0; }
.back:focus-visible { outline-offset: -2px; }
h3 { flex: 1 1 5em; min-inline-size: 0; overflow-wrap: anywhere; font: var(--ms-t-title); }
h3:focus { outline: none; }
/* A live region has to be there before its text is, but takes no space. */
[role="status"]:not(:has(*)) { position: absolute; }
.now { display: grid; gap: var(--ms-space-4); padding: var(--ms-space-4); border-radius: var(--ms-radius-md); --ms-local: var(--ms-surface-card); background: var(--ms-local); }
.now strong { display: block; margin-block: 0.125rem; font: var(--ms-t-head); }
.now strong::first-letter, .when::first-letter { text-transform: uppercase; }
.week { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: var(--ms-space-1); margin: 0; padding: var(--ms-space-3) 0 0; border-block-start: 1px solid var(--ms-line); list-style: none; }
.week > li { display: grid; align-content: start; gap: var(--ms-space-1); justify-items: stretch; min-inline-size: 0; text-align: center; }
[aria-current] > .day { color: var(--ms-text); font-weight: var(--ms-w-medium); }
[aria-current] > .day::after { content: ""; display: block; inline-size: 1rem; margin: 0 auto; border-block-end: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); }
.week > li:not([aria-current]) > .day { padding-block-end: 2px; }
.mark { display: grid; justify-items: center; padding-block: var(--ms-space-1); border-radius: var(--ms-radius-sm); background: color-mix(in srgb, var(--ms-accent) 16%, var(--ms-local)); font: var(--ms-t-meta); }
.mark[data-kind="refill"] { background: var(--ms-surface-sunken); }
.mark small { font-size: calc(11rem/14); line-height: 1.2; }
.mark .ms-icon { inline-size: 1rem; block-size: 1rem; }
.free { min-block-size: 1.5rem; }
.ms-group > li { display: flex; align-items: center; }
.ms-group > li > .ms-row { flex: 1; min-inline-size: 0; overflow-wrap: anywhere; }
.ms-group > li:not(:has(.ms-row__lead)) { padding-inline: var(--ms-space-4); }
.ms-switch { margin-inline-end: var(--ms-space-3); }
/* One that only the Matic app can change opens nothing. */
div.ms-row { pointer-events: none; }
li[data-off] .ms-row__lead { color: var(--ms-text-quiet); background: var(--ms-surface-sunken); }
.foot { display: grid; gap: var(--ms-space-2); justify-items: start; }
.foot .ms-btn { margin-inline-start: calc(-1 * var(--ms-space-3)); }
.actions { display: flex; flex-wrap: wrap; gap: var(--ms-space-2); }
.actions .ms-btn { flex: 1 1 auto; white-space: normal; }
.ask { display: grid; gap: var(--ms-space-3); padding: var(--ms-space-4); --ms-local: var(--ms-surface-card); background: var(--ms-local); border-radius: var(--ms-radius-md); }
/* Large text or a very narrow panel: a day to a line. */
@container (max-width: 18rem) {
.week { grid-template-columns: minmax(0, 1fr); }
.week > li { display: flex; flex-wrap: wrap; align-items: center; text-align: start; }
.week > li:not(:has(.mark)) { display: none; }
.day { inline-size: 3rem; }
.mark { display: flex; gap: var(--ms-space-1); padding-inline: var(--ms-space-2); }
}
@media (forced-colors: active) { .now, .ask, .mark { border: 1px solid ButtonBorder; } }
`];

  backend: MaticBackend | null = null;
  entryId!: string;
  connected = false;
  robotConnected = false;
  calendar: string | null = null;
  /** The next clean by the robot's calendar, for the row before the page was opened. */
  next: ScheduledRun | null = null;
  localize?: Localize;
  dates?: DateFormat;
  /** What a new cleaning schedule starts with. */
  defaults: Pick<NonNullable<ScheduleDraft["cleaning"]>, "mode" | "coverage"> = { mode: "vacuum", coverage: "standard" };

  #life = new AbortController();
  #open = false;
  #busy = false;
  #listed: Listed | null = null;
  // The schedule in the form, or a new one.
  #editing: Schedule | "new" | null = null;
  // The question in place of the form's buttons.
  #asking: "remove" | "discard" | null = null;
  #message = "";
  #tone: Tone | null = null;
  // What the last update showed: the row, the list, or the form of one schedule.
  #shown: string | null = null;
  #minute: number | undefined;

  constructor() {
    super();
    // Back and Escape go where the arrow goes.
    new PageHistory(this, () => !this.#open ? 0 : this.#editing ? 2 : 1, () => this.#back());
  }

  readonly #t: Translate = (key, fallback, placeholders) => translate(this.localize, key, fallback, placeholders);

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("entryId") || changed.has("backend")) {
      this.#life.abort();
      this.#life = new AbortController();
      this.#open = this.#busy = false;
      this.#listed = this.#asking = this.#editing = null;
      this.#tell();
    }
    // The calendar moved on since the list was read, such as after a change in the Matic app.
    if (changed.has("next") && !this.#open && (changed.get("next") as ScheduledRun | null | undefined)?.startsAt !== this.next?.startsAt) this.#listed = null;
  }

  protected override updated(): void {
    const editing = this.#editing;
    const shown = !this.#open ? null : editing === null ? "" : editing === "new" ? "new" : editing.id;
    const left = this.#shown;
    if (shown === left) return;
    this.#shown = shown;
    if ((shown === null) !== (left === null)) this.dispatchEvent(new CustomEvent("settings-page", { detail: shown !== null }));
    // The row or button that opened the page left takes the focus back, unless it is gone.
    const opener = shown === null ? "[data-open]" : shown === "" && left ? left === "new" ? "[data-add]" : `[data-edit="${left}"]` : "h3";
    const target = this.renderRoot.querySelector<HTMLElement>(opener) ?? this.renderRoot.querySelector<HTMLElement>("h3");
    if (target?.matches("h3")) target.parentElement!.scrollIntoView({ block: "center" });
    target?.focus();
  }

  override connectedCallback(): void {
    super.connectedCallback();
    // "Today" and "Next clean" move on while the page stays open.
    this.#minute = window.setInterval(() => { if (this.#open && !this.#editing) this.requestUpdate(); }, 60_000);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.clearInterval(this.#minute);
    this.#life.abort();
  }

  #tell(message = "", tone: Tone | null = null): void {
    this.#message = message;
    this.#tone = tone;
  }

  #send(init: RequestInit, signal: AbortSignal): Promise<unknown> {
    if (!this.backend) return Promise.reject(new BackendError("robot_unavailable"));
    return this.backend.photoChange(`/api/matic_robot/schedules/${encodeURIComponent(this.entryId)}`, init, signal);
  }

  /** `keep` leaves an open form and what was entered in it if the read fails. */
  async #read(message = "", tone: Tone | null = null, keep = false): Promise<void> {
    const { signal } = this.#life;
    this.#busy = true;
    this.requestUpdate();
    try {
      const reply = await this.#send({ method: "GET" }, signal) as Partial<Listed> | null;
      if (signal.aborted) return;
      if (!Array.isArray(reply?.schedules) || !Array.isArray(reply.rooms)) throw new Error("invalid-schedules");
      this.#listed = reply as Listed;
      this.#tell(message, tone);
    } catch {
      if (signal.aborted) return;
      if (!keep) this.#listed = null;
      this.#tell([message, this.#t("v4_schedules_unread", "Couldn't read the robot's schedules. Check that the robot is online, then try again.")].filter(Boolean).join(" "), "warning");
    }
    this.#busy = false;
    this.requestUpdate();
  }

  async #change(method: "POST" | "PUT" | "DELETE", body: object, done = ""): Promise<boolean> {
    if (this.#held()) return false;
    const { signal } = this.#life;
    this.#busy = true;
    this.#asking = null;
    this.#tell(this.#t("v4_saving", "Saving…"));
    this.requestUpdate();
    let message = done;
    let tone: Tone = "success";
    let settled = true;
    try {
      await this.#send({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, signal);
    } catch (error) {
      const code = error instanceof BackendError ? error.code : "";
      settled = !NOT_SENT.has(code);
      tone = "warning";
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
    await this.#read(message, tone, !settled);
    return settled;
  }

  async #remove(schedule: Schedule): Promise<void> {
    const settled = await this.#change("DELETE", { id: schedule.id, revision: schedule.revision },
      this.#t("v4_schedule_removed", "{name} was removed.", { name: this.#name(schedule) }));
    this.#finish(schedule, settled, "[data-remove]");
  }

  async #save(fields: object): Promise<void> {
    const editing = this.#editing;
    if (!editing) return;
    const settled = editing === "new"
      ? await this.#change("POST", fields, this.#t("v4_schedule_added", "The schedule was added."))
      : await this.#change("PUT", { id: editing.id, revision: editing.revision, ...fields }, this.#t("v4_schedule_saved", "The schedule was changed."));
    this.#finish(editing, settled, "[data-save]");
  }

  /** The form closes once its change is settled; what was entered stays while nothing was sent. */
  #finish(editing: Schedule | "new", settled: boolean, opener: string): void {
    if (this.#editing !== editing) return;
    if (settled) this.#edit(null);
    else void this.updateComplete.then(() => {
      // The button that sent it was gone or disabled meanwhile, which drops the focus.
      const { activeElement } = this.renderRoot as ShadowRoot;
      if (!activeElement) this.renderRoot.querySelector<HTMLElement>(opener)?.focus({ preventScroll: true });
      // The message is at the top, and Save at the end of a long form.
      this.renderRoot.querySelector('[role="status"]')?.scrollIntoView({ block: "center" });
    });
  }

  #edit(target: Schedule | "new" | null): void {
    // Opening a form is a fresh start; closing one keeps what the change it sent came to.
    if (target) this.#tell();
    this.#editing = target;
    this.#asking = null;
    this.requestUpdate();
  }

  readonly #back = (): void => {
    if (!this.#editing) {
      this.#open = false;
      this.requestUpdate();
    } else if (this.#asking) this.#ask(null);
    // A change on its way is no longer a draft.
    else if (this.#form()?.dirty && !this.#busy) this.#ask("discard");
    else this.#edit(null);
  };

  #form(): ScheduleForm | null {
    return this.renderRoot.querySelector<ScheduleForm>("matic-schedule-form-v4");
  }

  #held(): boolean {
    return this.#busy || !this.connected || !this.robotConnected;
  }

  #show(): void {
    this.#open = true;
    this.#edit(null);
    this.#tell();
    if (!this.#busy) void this.#read();
  }

  /** Asks in place of the form's buttons; its safe answer takes the focus. */
  #ask(question: "remove" | "discard" | null): void {
    const asked = this.#asking;
    this.#asking = question;
    this.requestUpdate();
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>(question ? ".ask button" : asked === "remove" ? "[data-remove]" : "h3")?.focus());
  }

  #name(schedule: Schedule): string {
    return schedule.kind === "refill" ? this.#t("v4_schedule_refill", "Water refill")
      : schedule.name ?? this.#t("v4_schedule_unnamed", "Scheduled clean");
  }

  /** How and where, leaving out rooms that the name already says. */
  #what(schedule: Schedule): string {
    if (schedule.kind === "refill") return "";
    const { rooms = [], room_count: count = 0 } = schedule;
    const where = rooms.length === count ? rooms.join(", ")
      : count === 1 ? this.#t("v4_schedule_rooms_one", "1 room")
        : this.#t("v4_schedule_rooms", "{count} rooms", { count: formatNumber(this.dates?.language ?? "", count) });
    return [schedule.cleaning_mode ? modeLabel(this.#t, schedule.cleaning_mode) : "", where === schedule.name ? "" : where].filter(Boolean).join(" · ");
  }

  /** The soonest clean, or refill when nothing cleans. One whose state is unknown counts, as in the calendar. */
  #soonest() {
    const on = this.#listed?.schedules.filter(({ enabled }) => enabled !== false) ?? [];
    return nextRun(on.filter(({ kind }) => kind === "cleaning"), this.dates) ?? nextRun(on, this.dates);
  }

  #row() {
    const soonest = this.#soonest();
    const when = this.#listed ? soonest && nextText(this.#t, soonest.run, soonest.days, this.dates)
      : this.next && Date.parse(this.next.startsAt) > Date.now()
        ? formatDateTime(this.next.startsAt, this.dates, { weekday: "short", hour: "numeric", minute: "2-digit" }) : null;
    return html`<div class="ms-group"><button class="ms-row" type="button" data-open @click=${() => this.#show()}>
      <span class="ms-row__body"><span>${this.#t("v4_schedules", "Schedules")}</span>
        <small>${!when ? this.#t("v4_schedules_detail", "Choose when the robot cleans by itself.")
          : soonest?.run.kind === "refill" ? this.#t("v4_schedules_next_refill", "Next water refill: {when}", { when })
            : this.#t("v4_schedules_next", "Next clean: {when}", { when })}</small></span>
      <span class="ms-row__trail">${icon(iconChevronRight, { directional: true })}</span>
    </button></div>`;
  }

  /** Whose times in the week are another time zone's, as "Office: Asia/Tokyo". */
  #zones(schedules: readonly Schedule[]) {
    const zones = new Map<string, Set<string>>();
    for (const schedule of schedules) {
      const zone = schedule.enabled === false || schedule.minute === null ? null : otherZone(schedule.timezone, this.dates);
      if (zone) zones.set(zone, (zones.get(zone) ?? new Set()).add(this.#name(schedule)));
    }
    return [...zones].map(([zone, names]) => html`<p class="ms-meta">${formatList(this.dates?.language ?? "en", [...names])}: ${zone}</p>`);
  }

  #week(schedules: readonly Schedule[]) {
    const { language } = this.dates ?? {};
    const today = todayName(this.dates);
    return html`<ol class="week" aria-label=${this.#t("v4_schedules_week", "This week")}>${WEEKDAYS.map((day) => {
      const runs = schedules.filter(({ enabled, minute, weekdays }) => enabled !== false && minute !== null && weekdays.includes(day))
        .sort((one, other) => one.minute! - other.minute!);
      return html`<li aria-current=${day === today ? "date" : nothing}><span class="day ms-meta">${weekdayName(language, day, "short")}</span>
        ${runs.length ? nothing : html`<span class="free"></span>`}
        ${runs.slice(0, DAY_MAX).map((run) => {
          const [time, period] = timeParts(language, run.minute!);
          const name = this.#name(run);
          return html`<span class="mark ms-num" data-kind=${run.kind} title=${name}><span class="ms-sr-only">${name} </span>
            ${icon(run.kind === "refill" ? mdiFaucet : mdiBroom)}<span>${time}</span>${period ? html` <small>${period}</small>` : nothing}</span> `;
        })}
        ${runs.length > DAY_MAX ? html`<span class="ms-meta">+${formatNumber(language ?? "", runs.length - DAY_MAX)}</span>` : nothing}</li>`;
    })}</ol>`;
  }

  #schedule(schedule: Schedule, index: number) {
    const name = this.#name(schedule);
    const what = this.#what(schedule);
    const lead = html`<span class="ms-row__lead">${icon(schedule.kind === "refill" ? mdiFaucet : mdiBroom)}</span>`;
    const body = html`<span class="ms-row__body"><strong id=${`name-${index}`} dir="auto">${name}</strong>
      <span id=${`detail-${index}`}><small class="when">${whenText(this.#t, schedule, this.dates)}</small>
      ${what ? html`<small>${what}</small>` : nothing}</span>
      ${schedule.editable ? nothing : html`<small>${this.#t("v4_schedule_app_only", "This one can only be changed in the Matic app.")}</small>`}</span>`;
    if (!schedule.editable) return html`<li><div class="ms-row">${lead}${body}</div></li>`;
    return html`<li ?data-off=${!schedule.enabled}>
      <button class="ms-row" type="button" data-edit=${schedule.id}
        aria-label=${this.#t("v4_schedule_change_named", "Change {name}", { name })} aria-describedby=${`detail-${index}`}
        aria-disabled=${String(this.#busy)} @click=${() => {
          // Until the list is read again, this one's revision may be out of date.
          if (!this.#busy) this.#edit(schedule);
        }}>${lead}${body}</button>
      <button class="ms-switch" type="button" role="switch" aria-labelledby=${`name-${index}`} aria-describedby=${`detail-${index}`}
        aria-checked=${String(schedule.enabled)} aria-disabled=${String(this.#held())}
        @click=${() => void this.#change("PUT", { id: schedule.id, revision: schedule.revision, enabled: !schedule.enabled })}></button>
    </li>`;
  }

  #add(primary = false) {
    return html`<button class=${`ms-btn ${primary ? "ms-btn--primary" : "ms-btn--secondary"}`} type="button" data-add ?disabled=${this.#held()}
      @click=${() => this.#edit("new")}>${icon(mdiPlus)}${primary ? this.#t("v4_schedule_add", "Add schedule") : this.#t("v4_schedule_add_short", "Add")}</button>`;
  }

  #calendar() {
    return this.calendar ? html`<button class="ms-btn" type="button"
      @click=${(event: Event) => moreInfo(event.currentTarget, this.calendar!)}>${this.#t("v4_schedules_calendar", "Open calendar")}</button>` : nothing;
  }

  #list() {
    const listed = this.#listed;
    if (!listed) return this.#busy ? nothing : html`<button class="ms-btn ms-btn--secondary" type="button" ?disabled=${!this.connected}
      @click=${() => void this.#read()}>${this.#t("v4_retry", "Try again")}</button><div class="foot">${this.#calendar()}</div>`;
    const { schedules } = listed;
    if (!schedules.length) return html`<div class="ms-empty">
      <p>${this.#t("v4_schedules_none", "No schedules yet. The robot can clean at set times by itself, even when Home Assistant is off.")}</p>
      ${this.#addable() ? this.#add(true) : html`<p>${this.#t("v4_no_rooms_plans", "Name rooms in the Matic app to see them here.")}</p>`}</div>`;
    const soonest = this.#soonest();
    return html`<section class="now" aria-labelledby="next">
        <div><h4 class="ms-meta" id="next">${soonest?.run.kind === "refill" ? this.#t("v4_schedule_next_refill", "Next water refill") : this.#t("v4_home_robot_schedule", "Next clean")}</h4>
          ${soonest ? html`<strong>${nextText(this.#t, soonest.run, soonest.days, this.dates)}</strong>
            ${soonest.run.kind === "refill" ? nothing : html`<p class="ms-meta">${[this.#name(soonest.run), this.#what(soonest.run)].filter(Boolean).join(" · ")}</p>`}`
            : html`<strong>${this.#t("v4_schedules_off", "Nothing scheduled")}</strong>
              <p class="ms-meta">${this.#t("v4_schedules_off_detail", "Turn on a schedule below to use it.")}</p>`}</div>
        ${soonest ? html`${this.#week(schedules)}${this.#zones(schedules)}` : nothing}
      </section>
      <ul class="ms-group">${schedules.map((schedule, index) => this.#schedule(schedule, index))}</ul>
      <div class="foot"><p class="ms-meta">${this.#t("v4_schedules_add", "The robot runs these by itself, even when Home Assistant is off.")}</p>
        ${this.#calendar()}</div>`;
  }

  /** Whether this floor has rooms to clean or a sink to refill at. */
  #addable(): boolean {
    return Boolean(this.#listed?.rooms.length || this.#listed?.can_add_refill);
  }

  #draft(editing: Schedule | "new"): ScheduleDraft {
    if (editing === "new") return { kind: this.#listed?.rooms.length ? "cleaning" : "refill", name: "", named: true, stored: false, weekdays: [], minute: 540, zone: null,
      cleaning: { rooms: [], ...this.defaults } };
    return { kind: editing.kind, name: this.#name(editing), named: Boolean(editing.name), stored: true, weekdays: editing.weekdays, minute: editing.minute,
      zone: otherZone(editing.timezone, this.dates),
      cleaning: editing.room_ids && editing.cleaning_mode && editing.coverage_setting
        ? { rooms: editing.room_ids, mode: editing.cleaning_mode, coverage: editing.coverage_setting } : null };
  }

  #question(text: string, keep: string, go: string, act: () => void, held = false, save = false) {
    return html`<div class="ask" role="group" aria-labelledby="question"><p id="question">${text}</p><div class="actions">
      <button class="ms-btn ms-btn--secondary" type="button" @click=${() => this.#ask(null)}>${keep}</button>
      <button class=${`ms-btn ms-btn--danger ${save ? "" : "ms-btn--primary"}`} type="button" ?disabled=${held} @click=${act}>${go}</button>
      ${save ? html`<button class="ms-btn ms-btn--primary" type="button" @click=${() => { this.#ask(null); this.#form()?.submit(); }}>${this.#t("v4_save", "Save")}</button>` : nothing}</div></div>`;
  }

  #editor(editing: Schedule | "new") {
    const t = this.#t;
    return html`${keyed(editing, html`<matic-schedule-form-v4 .draft=${this.#draft(editing)} .rooms=${this.#listed?.rooms ?? []} .canRefill=${Boolean(this.#listed?.can_add_refill)}
        .held=${this.#held()} .localize=${this.localize} .dates=${this.dates} @kind=${() => this.requestUpdate()}
        @save=${(event: CustomEvent<object>) => void this.#save(event.detail)}></matic-schedule-form-v4>`)}
      ${this.#asking === "discard" ? this.#question(t("v4_schedule_discard", "This schedule has unsaved changes."), t("v4_keep_area_editing", "Keep editing"), t("v4_discard", "Discard"), () => this.#edit(null),
          false, !this.#held() && this.#form()?.ready === true)
        : this.#asking === "remove" && editing !== "new" ? this.#question(
          t("v4_schedule_remove_confirm", "Remove {name}? The robot stops running it. This can't be undone.", { name: this.#name(editing) }),
          t("v4_schedule_keep", "Keep schedule"), t("v4_schedule_remove", "Remove schedule"), () => void this.#remove(editing), this.#held())
          : html`<div class="actions">
            ${editing === "new" ? nothing : html`<button class="ms-btn ms-btn--danger" type="button" data-remove ?disabled=${this.#held()}
              @click=${() => this.#ask("remove")}>${t("v4_schedule_remove", "Remove schedule")}</button>`}
            <button class="ms-btn ms-btn--primary" type="button" data-save ?disabled=${this.#held() || this.#form()?.ready === false}
              @click=${() => this.#form()?.submit()}>${t("v4_save", "Save")}</button></div>`}`;
  }

  protected override render() {
    if (!this.#open) return this.#row();
    const t = this.#t;
    const editing = this.#editing;
    const title = t("v4_schedules", "Schedules");
    const back = t("v4_back_to", "Back to {name}", { name: editing ? title : t("v4_robot_settings", "Robot settings") });
    const offline = !this.connected ? t("v4_setting_needs_home_assistant", "Can't change this until Home Assistant reconnects.")
      : !this.robotConnected ? t("v4_setting_needs_robot", "Can't change this until the robot is online.") : "";
    const text = offline || this.#message || (this.#busy ? t("v4_workflow_loading", "Loading…") : "");
    const tone = offline ? "warning" : this.#tone;
    return html`<div class="page">
      <header><button class="back ms-btn" type="button" aria-label=${back} title=${back} @click=${this.#back}>${icon(iconBack, { directional: true })}</button>
        <h3 tabindex="-1" dir="auto">${editing === null ? title : editing === "new" ? t("v4_schedule_new", "New schedule") : this.#name(editing)}</h3>
        ${editing === null && this.#listed?.schedules.length && this.#addable() ? this.#add() : nothing}</header>
      <div role="status">${!text ? nothing : tone ? html`<div class="notice" data-tone=${tone}>${text}</div>` : html`<p class="ms-meta">${text}</p>`}</div>
      ${editing === null ? this.#list() : this.#editor(editing)}
    </div>`;
  }
}

if (!customElements.get("matic-robot-schedules-v4")) customElements.define("matic-robot-schedules-v4", RobotSchedules);
