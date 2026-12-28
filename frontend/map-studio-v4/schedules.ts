import { mdiPlus } from "@mdi/js";
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { keyed } from "lit/directives/keyed.js";
import { BackendError, type MaticBackend } from "./backend";
import { modeLabel } from "./cleaning-labels";
import type { DateFormat, Localize, ScheduledRun } from "./contracts";
import { controls } from "./controls";
import { icon, iconBack } from "./icons";
import { iconChevronRight } from "./workflow-icons";
import { listStyles } from "./list-styles";
import { formatDateTime, formatList, translate } from "./localize";
import { messageStyles } from "./message-styles";
import { PageHistory } from "./page-history";
import { formatNumber, type Translate } from "./plan-copy";
import { moreInfo } from "./robot-details";
import { isSuggested, planList, robotList, runs, scheduleIcon, trouble, type Choice, type PlanList, type RobotList, type Schedule, type ScheduleKind } from "./schedule-data";
import { LazyChunk, chunkStatus, reloadInto } from "./lazy-chunk";
import type { ScheduleDraft, ScheduleForm } from "./schedule-form";
import { WEEKDAYS, nextRun, nextText, otherZone, timeParts, todayName, weekdayName, whenText } from "./schedule-times";
import { switchStyles } from "./switch-styles";
import { base, tokens } from "./tokens";

// Answers that prove nothing reached the robot. Any other failure, a lost
// reply included, leaves the outcome open.
const NOT_SENT = new Set(["robot_unavailable", "robot_not_found", "invalid_request", "schedule_arrived", "schedule_app_only"]);

type Tone = "success" | "warning";

/** How long into a minute the page looks again, in milliseconds. */
const LOOK_AT = 5_000;

/** The most runs one day shows in the week. */
const DAY_MAX = 3;

/**
 * Schedules: the plans Home Assistant starts, and the cleaning and refill
 * schedules the robot keeps itself. A row in Plans opens the page: the next
 * clean and the week, then every schedule with its switch. A schedule, or Add,
 * opens the form on a page of its own, which also removes it after a question.
 * With `plan`, it is that plan's own schedules, on the plan's page. Both lists
 * are read as they show and again after a change to them, so what shows is
 * what is stored.
 */
class Schedules extends LitElement {
  static override properties = {
    backend: { attribute: false },
    entryId: { attribute: false },
    plan: { attribute: false },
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
.ms-switch, .use { flex: none; margin-inline-end: var(--ms-space-3); }
.suggested { display: grid; gap: var(--ms-space-2); }
.suggested > h4 { font: var(--ms-t-body); font-weight: var(--ms-w-medium); }
/* One that only the Matic app can change opens nothing. */
div.ms-row { pointer-events: none; }
.trouble { color: var(--ms-text); }
.own { display: grid; gap: var(--ms-space-2); margin-block-start: var(--ms-space-4); }
.own > h3 { font: var(--ms-t-body); font-weight: var(--ms-w-medium); }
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
  /** The plan whose schedules these are, or null for everything. */
  plan: Choice | null = null;
  connected = false;
  robotConnected = false;
  calendar: string | null = null;
  /** The next clean by the schedules calendar, for the row before the page was opened. */
  next: ScheduledRun | null = null;
  localize?: Localize;
  dates?: DateFormat;
  /** What a new cleaning schedule starts with. */
  defaults: Pick<NonNullable<ScheduleDraft["cleaning"]>, "mode" | "coverage"> = { mode: "vacuum", coverage: "standard" };

  #life = new AbortController();
  #open = false;
  #busy = false;
  #robot: RobotList | null = null;
  readonly #formChunk = new LazyChunk(this, () => import("./schedule-form"));
  #plans: PlanList | null = null;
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
    new PageHistory(this, () => Number(this.#open) + Number(this.#editing !== null), (all) => this.#back(all));
  }

  readonly #t: Translate = (key, fallback, placeholders) => translate(this.localize, key, fallback, placeholders);

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("entryId") || changed.has("backend") || changed.has("plan") && changed.get("plan")?.id !== this.plan?.id) {
      this.#life.abort();
      this.#life = new AbortController();
      this.#open = this.#busy = false;
      this.#robot = this.#plans = this.#asking = this.#editing = null;
      this.#tell();
      if (this.plan) void this.#read("plans");
    }
    // The calendar moved on since the lists were read, such as after a change in the Matic app.
    if (changed.has("next") && !this.#open && !this.plan && (changed.get("next") as ScheduledRun | null | undefined)?.startsAt !== this.next?.startsAt) this.#robot = this.#plans = null;
  }

  protected override updated(): void {
    const editing = this.#editing;
    const shown = editing === null ? this.#open ? "" : null : editing === "new" ? "new" : editing.id;
    const left = this.#shown;
    if (shown === left) return;
    this.#shown = shown;
    // The page around this one makes room for it (plan-views.ts, plans-space.ts).
    if ((shown === null) !== (left === null)) this.dispatchEvent(new CustomEvent("page-open", { detail: shown !== null, bubbles: true, composed: true }));
    // The row or button that opened the page left takes the focus back, unless it is gone.
    const opener = editing !== null || left === null ? "h3" : left === "" ? "[data-open]" : left === "new" ? "[data-add]" : `[data-edit="${left}"]`;
    const target = this.renderRoot.querySelector<HTMLElement>(opener) ?? this.renderRoot.querySelector<HTMLElement>("h3");
    if (target?.matches("header > h3")) target.parentElement!.scrollIntoView({ block: "center" });
    target?.focus();
  }

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("matic-space-leave", this.#leave);
    // "Today", "Next clean" and what a plan waits for move on while they show.
    this.#everyMinute();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("matic-space-leave", this.#leave);
    window.clearTimeout(this.#minute);
    this.#life.abort();
  }

  /** Home Assistant decides at the start of a minute whether a plan starts or waits (plan_schedules.py): look just after. */
  #everyMinute(): void {
    this.#minute = window.setTimeout(() => {
      if ((this.#open || this.plan) && !this.#editing && !this.#busy) void this.#refresh();
      this.#everyMinute();
    }, 60_000 - (Date.now() - LOOK_AT) % 60_000);
  }

  #tell(message = "", tone: Tone | null = null): void {
    this.#message = message;
    this.#tone = tone;
  }

  #send(kind: ScheduleKind, init: RequestInit, signal: AbortSignal): Promise<unknown> {
    if (!this.backend) return Promise.reject(new BackendError("robot_unavailable"));
    return this.backend.photoChange(`/api/matic_robot/${kind === "plan" ? "plan_schedules" : "schedules"}/${encodeURIComponent(this.entryId)}`, init, signal);
  }

  /** Reads the plans' schedules again, unseen; the robot's own don't change by themselves. */
  async #refresh(): Promise<void> {
    const { signal } = this.#life;
    try {
      const plans = planList(await this.#send("plan", { method: "GET" }, signal));
      if (!signal.aborted && !this.#busy) {
        // The warning that they couldn't be read is over.
        if (!this.#plans) this.#tell(this.#unread(true, this.plan !== null || this.#robot !== null), this.plan || this.#robot ? null : "warning");
        this.#plans = plans;
      }
    } catch { /* What was read last stays. */ }
    this.requestUpdate();
  }

  /** What to say about lists that couldn't be read. */
  #unread(plans: boolean, robot: boolean): string {
    return !plans ? this.#t("v4_schedules_plans_unread", "Couldn't read the schedules. Try again.")
      : !robot ? this.#t("v4_schedules_unread", "Couldn't read the robot's schedules. Check that the robot is online, then try again.") : "";
  }

  /** `keep` leaves an open form and what was entered in it if the read fails. */
  async #read(which: "all" | "plans" | "robot", message = "", tone: Tone | null = null, keep = false): Promise<void> {
    const { signal } = this.#life;
    this.#busy = true;
    this.requestUpdate();
    const [plans, robot] = await Promise.allSettled([
      which === "robot" ? this.#plans : this.#send("plan", { method: "GET" }, signal).then(planList),
      which === "plans" ? this.#robot : this.#send("cleaning", { method: "GET" }, signal).then(robotList),
    ]);
    if (signal.aborted) return;
    if (plans.status === "fulfilled") this.#plans = plans.value;
    else if (!keep) this.#plans = null;
    if (robot.status === "fulfilled") this.#robot = robot.value;
    else if (!keep) this.#robot = null;
    const unread = this.#unread(plans.status === "fulfilled", robot.status === "fulfilled");
    this.#tell([message, unread].filter(Boolean).join(" "), unread ? "warning" : tone);
    this.#busy = false;
    this.requestUpdate();
  }

  async #change(kind: ScheduleKind, method: "POST" | "PUT" | "DELETE", body: object, done = ""): Promise<boolean> {
    if (this.#held(kind)) return false;
    const { signal } = this.#life;
    this.#busy = true;
    this.#asking = null;
    this.#tell(this.#t("v4_saving", "Saving…"));
    this.requestUpdate();
    let message = done;
    let tone: Tone = "success";
    let settled = true;
    try {
      await this.#send(kind, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, signal);
    } catch (error) {
      const code = error instanceof BackendError ? error.code : "";
      settled = kind === "plan" ? code === "schedule_changed" : !NOT_SENT.has(code);
      tone = "warning";
      message = code === "schedule_changed"
        ? this.#t("v4_schedule_changed", "This schedule changed since you opened it. Nothing was sent. Check it below, then try again.")
        : code === "schedule_arrived"
          ? this.#t("v4_schedule_arrived", "The schedule you added before is there after all, so nothing was sent. Check it below. Save again to add this one too.")
        : code === "schedule_app_only"
          ? this.#t("v4_schedule_app_only", "This one can only be changed in the Matic app.")
        : code === "schedule_limit" ? this.#t("v4_schedule_limit", "This robot has all the plan schedules it can hold. Remove one first.")
        : kind === "plan" ? this.#t("v4_schedule_not_saved", "Couldn't save this change. Try again.")
        : settled
          ? this.#t("v4_schedule_unconfirmed", "The robot hasn't confirmed this change. Check the schedule in the Matic app before you try again.")
          : this.#t("v4_schedule_not_sent", "This change wasn't sent. Check that the robot is online, then try again.");
    }
    if (signal.aborted) return false;
    await this.#read(kind === "plan" ? "plans" : "robot", message, tone, !settled);
    return settled;
  }

  /** Apply the edit only to the version shown in the form. */
  #key(schedule: Schedule): object {
    return { id: schedule.id, revision: schedule.revision };
  }

  async #remove(schedule: Schedule): Promise<void> {
    const settled = await this.#change(schedule.kind, "DELETE", this.#key(schedule),
      this.#t("v4_schedule_removed", "{name} was removed.", { name: this.#name(schedule) }));
    this.#finish(schedule, settled, "[data-remove]");
  }

  async #save(kind: ScheduleKind, fields: object): Promise<void> {
    const editing = this.#editing;
    if (!editing) return;
    const settled = editing === "new"
      ? await this.#change(kind, "POST", fields, this.#t("v4_schedule_added", "The schedule was added."))
      : await this.#change(kind, "PUT", { ...this.#key(editing), ...fields },
        isSuggested(editing) ? this.#used({ ...editing, ...fields }) : this.#t("v4_schedule_saved", "The schedule was changed."));
    this.#finish(editing, settled, "[data-save]");
  }

  async #use(suggestion: Schedule): Promise<void> {
    await this.#change(suggestion.kind, "PUT", { ...this.#key(suggestion), enabled: true }, this.#used(suggestion));
    await this.updateComplete;
    // Its button was disabled meanwhile, which drops the focus or leaves it on the button now drawn for the next suggestion.
    // It belongs on the schedule's switch, or on its button again if nothing changed.
    const { activeElement } = this.renderRoot as ShadowRoot;
    if (!activeElement || activeElement.matches(".use"))
      this.renderRoot.querySelector<HTMLElement>(`[data-edit="${CSS.escape(suggestion.id)}"] + button`)?.focus();
  }

  /** What to say once a suggestion runs like any other schedule. */
  #used(suggestion: Schedule): string {
    return this.#t("v4_schedule_used", "{name} is now on.", { name: this.#name(suggestion) });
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

  /** One page back, or out of all of them when the space's own tab is pressed. */
  readonly #back = (all = false): void => {
    if (!this.#editing) {
      this.#open = false;
      this.requestUpdate();
    } else if (this.#asking) this.#ask(null);
    // A change on its way is no longer a draft.
    else if (this.#form()?.dirty && !this.#busy) this.#ask("discard");
    else {
      if (all) this.#open = false;
      this.#edit(null);
    }
  };

  #form(): ScheduleForm | null {
    return this.renderRoot.querySelector<ScheduleForm>("matic-schedule-form-v4");
  }

  /** Home Assistant keeps the plans' schedules, so the robot can be offline for those. */
  #held(kind: ScheduleKind): boolean {
    return this.#busy || !this.connected || kind !== "plan" && !this.robotConnected;
  }

  #show(): void {
    this.#open = true;
    this.#edit(null);
    this.#tell();
    if (!this.#busy) void this.#read("all");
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
    if (schedule.kind === "plan") return this.#t("v4_schedule_kind_plan", "Plan");
    if (schedule.kind === "refill") return "";
    const { rooms = [], room_count: count = 0 } = schedule;
    const where = rooms.length === count ? rooms.join(", ")
      : count === 1 ? this.#t("v4_schedule_rooms_one", "1 room")
        : this.#t("v4_schedule_rooms", "{count} rooms", { count: formatNumber(this.dates?.language ?? "", count) });
    return [schedule.cleaning_mode ? modeLabel(this.#t, schedule.cleaning_mode) : "", where === schedule.name ? "" : where].filter(Boolean).join(" · ");
  }

  #schedules(): readonly Schedule[] {
    return [...this.#plans?.schedules ?? [], ...this.#robot?.schedules ?? []];
  }

  /** The soonest clean, or refill when nothing cleans. */
  #soonest() {
    const on = this.#schedules().filter(runs);
    return nextRun(on.filter(({ kind }) => kind !== "refill"), this.dates) ?? nextRun(on, this.dates);
  }

  #row() {
    const soonest = this.#soonest();
    const when = this.#plans || this.#robot ? soonest && nextText(this.#t, soonest.run, soonest.days, this.dates)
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
      const zone = !runs(schedule) || schedule.minute === null ? null : otherZone(schedule.timezone, this.dates);
      if (zone) zones.set(zone, (zones.get(zone) ?? new Set()).add(this.#name(schedule)));
    }
    return [...zones].map(([zone, names]) => html`<p class="ms-meta">${formatList(this.dates?.language ?? "en", [...names])}: ${zone}</p>`);
  }

  #week(schedules: readonly Schedule[]) {
    const { language } = this.dates ?? {};
    const today = todayName(this.dates);
    return html`<ol class="week" aria-label=${this.#t("v4_schedules_week", "This week")}>${WEEKDAYS.map((day) => {
      const marks = schedules.filter((schedule) => runs(schedule) && schedule.minute !== null && schedule.weekdays.includes(day))
        .sort((one, other) => one.minute! - other.minute!);
      return html`<li aria-current=${day === today ? "date" : nothing}><span class="day ms-meta">${weekdayName(language, day, "short")}</span>
        ${marks.length ? nothing : html`<span class="free"></span>`}
        ${marks.slice(0, DAY_MAX).map((run) => {
          const [time, period] = timeParts(language, run.minute!);
          const name = this.#name(run);
          return html`<span class="mark ms-num" data-kind=${run.kind} title=${name}><span class="ms-sr-only">${name} </span>
            ${icon(scheduleIcon(run.kind))}<span>${time}</span>${period ? html` <small>${period}</small>` : nothing}</span> `;
        })}
        ${marks.length > DAY_MAX ? html`<span class="ms-meta">+${formatNumber(language ?? "", marks.length - DAY_MAX)}</span>` : nothing}</li>`;
    })}</ol>`;
  }

  #schedule(schedule: Schedule, index: number) {
    const name = this.#name(schedule);
    // On a plan's own page its name and kind go without saying.
    const what = this.plan ? "" : this.#what(schedule);
    const stuck = trouble(this.#t, schedule, this.dates);
    const editable = schedule.kind === "plan" || schedule.editable;
    const when = whenText(this.#t, schedule, this.dates);
    const lead = html`<span class="ms-row__lead">${icon(scheduleIcon(schedule.kind))}</span>`;
    const body = html`<span class="ms-row__body">${this.plan ? html`<strong id=${`name-${index}`} class="when">${when}</strong>` : html`<strong id=${`name-${index}`} dir="auto">${name}</strong>`}
      <span id=${`detail-${index}`}>${this.plan ? nothing : html`<small class="when">${when}</small>`}
      ${what ? html`<small>${what}</small>` : nothing}
      ${stuck ? html`<small class="trouble">${stuck}</small>` : nothing}</span>
      ${editable ? nothing : html`<small>${this.#t("v4_schedule_app_only", "This one can only be changed in the Matic app.")}</small>`}</span>`;
    if (!editable) return html`<li><div class="ms-row">${lead}${body}</div></li>`;
    return html`<li ?data-off=${!schedule.enabled}>
      <button class="ms-row" type="button" data-edit=${schedule.id}
        aria-label=${this.#t("v4_schedule_change_named", "Change {name}", { name: this.plan ? when : name })} aria-describedby=${`detail-${index}`}
        aria-disabled=${String(this.#busy)} @click=${() => {
          // Until the list is read again, this one's revision may be out of date.
          if (!this.#busy) this.#edit(schedule);
        }}>${lead}${body}</button>
      ${isSuggested(schedule) ? html`<button class="use ms-btn ms-btn--secondary" type="button" aria-label=${this.#t("v4_schedule_use_named", "Use {name}", { name })} aria-describedby=${`detail-${index}`} ?disabled=${this.#held(schedule.kind)}
        @click=${() => void this.#use(schedule)}>${this.#t("v4_schedule_use", "Use")}</button>`
      : html`<button class="ms-switch" type="button" role="switch" aria-labelledby=${`name-${index}`} aria-describedby=${`detail-${index}`}
        aria-checked=${String(schedule.enabled)} aria-disabled=${String(this.#held(schedule.kind))}
        @click=${() => void this.#change(schedule.kind, "PUT", { ...this.#key(schedule), enabled: !schedule.enabled })}></button>`}
    </li>`;
  }

  #add(primary = false) {
    return html`<button class=${`ms-btn ${primary ? "ms-btn--primary" : "ms-btn--secondary"}`} type="button" data-add ?disabled=${this.#busy || !this.#addable()}
      @click=${() => this.#edit("new")}>${icon(mdiPlus)}${primary ? this.#t("v4_schedule_add", "Add schedule") : this.#t("v4_schedule_add_short", "Add")}</button>`;
  }

  #calendar() {
    return this.calendar ? html`<button class="ms-btn" type="button"
      @click=${(event: Event) => moreInfo(event.currentTarget, this.calendar!)}>${this.#t("v4_schedules_calendar", "Open calendar")}</button>` : nothing;
  }

  /** Another tab would drop what was entered, so it is asked about first (shell.ts). */
  readonly #leave = (event: Event): void => {
    if (!this.#form()?.dirty || this.#busy) return;
    event.preventDefault();
    this.#ask("discard");
  };

  #list() {
    const retry = this.#busy || this.#plans && this.#robot ? nothing : html`<button class="ms-btn ms-btn--secondary" type="button" ?disabled=${!this.connected}
      @click=${() => void this.#read("all")}>${this.#t("v4_retry", "Try again")}</button>`;
    const schedules = this.#schedules();
    if (!schedules.length) return retry !== nothing || !this.#plans && !this.#robot ? html`${retry}<div class="foot">${this.#calendar()}</div>` : html`<div class="ms-empty">
      <p>${this.#t("v4_schedules_none", "Nothing is scheduled yet. Choose a plan, rooms or a water refill, and the days and time it starts.")}</p>
      ${this.#choices() ? this.#add(true) : html`<p>${this.#t("v4_no_rooms_plans", "Name rooms in the Matic app to see them here.")}</p>`}</div>`;
    const soonest = this.#soonest();
    const suggested = schedules.filter(isSuggested);
    const own = schedules.filter((schedule) => !isSuggested(schedule));
    return html`<section class="now" aria-labelledby="next">
        <div><h4 class="ms-meta" id="next">${soonest?.run.kind === "refill" ? this.#t("v4_schedule_next_refill", "Next water refill") : this.#t("v4_home_robot_schedule", "Next clean")}</h4>
          ${soonest ? html`<strong>${nextText(this.#t, soonest.run, soonest.days, this.dates)}</strong>
            ${soonest.run.kind === "refill" ? nothing : html`<p class="ms-meta">${[this.#name(soonest.run), this.#what(soonest.run)].filter(Boolean).join(" · ")}</p>`}`
            : html`<strong>${this.#t("v4_schedules_off", "Nothing scheduled")}</strong>
              <p class="ms-meta">${own.length ? this.#t("v4_schedules_off_detail", "Turn on a schedule below to use it.")
                : this.#t("v4_schedules_off_suggested", "Use a suggested schedule below, or add your own.")}</p>`}</div>
        ${soonest ? html`${this.#week(schedules)}${this.#zones(schedules)}` : nothing}
      </section>
      ${own.length ? html`<ul class="ms-group">${own.map((schedule, index) => this.#schedule(schedule, index))}</ul>` : nothing}
      ${retry}
      <div class="foot">${this.#notes(own)}${this.#calendar()}</div>
      ${suggested.length ? html`<section class="suggested" aria-labelledby="suggested"><h4 id="suggested">${this.#t("v4_schedules_suggested", "Suggested")}</h4>
        <p class="ms-meta">${this.#t("v4_schedules_suggested_detail", "The robot doesn't run these until you use them.")}</p>
        <ul class="ms-group">${suggested.map((schedule, index) => this.#schedule(schedule, own.length + index))}</ul></section>` : nothing}`;
  }

  /** Who starts what, and so what has to be running for it. */
  #notes(schedules: readonly Schedule[]) {
    const plans = schedules.some(({ kind }) => kind === "plan");
    return html`${plans ? html`<p class="ms-meta">${this.#t("v4_schedules_plans_note", "Home Assistant starts plans, so it has to be running then. If the robot is busy or offline, or its schedules can't be read, a plan waits up to an hour, then is skipped.")}</p>` : nothing}
      ${schedules.some(({ kind }) => kind !== "plan") ? html`<p class="ms-meta">${plans
        ? this.#t("v4_schedules_robot_note", "The robot runs rooms and refills by itself, even when Home Assistant is off.")
        : this.#t("v4_schedules_add", "The robot runs these by itself, even when Home Assistant is off.")}</p>` : nothing}`;
  }

  /** A plan's own schedules, on its page. */
  #own() {
    const schedules = this.#ownSchedules();
    const text = this.#message;
    return html`<section class="own" aria-labelledby="own"><h3 id="own" tabindex="-1">${this.#t("v4_plan_schedule", "Schedule")}</h3>
      <div role="status">${!text ? nothing : this.#tone ? html`<div class="notice" data-tone=${this.#tone}>${text}</div>` : html`<p class="ms-meta">${text}</p>`}</div>
      <ul class="ms-group">${schedules.map((schedule, index) => this.#schedule(schedule, index))}
        <li><button class="ms-row" type="button" data-add aria-disabled=${String(this.#held("plan") || !this.#plans)}
          @click=${() => { if (!this.#held("plan") && this.#plans) this.#edit("new"); }}>
          <span class="ms-row__lead">${icon(mdiPlus)}</span>
          <span class="ms-row__body"><strong>${schedules.length ? this.#t("v4_plan_schedule_another", "Add another time") : this.#t("v4_plan_schedule_add", "Run on a schedule")}</strong>
            ${schedules.length ? nothing : html`<small>${this.#t("v4_plan_schedule_detail", "Home Assistant starts this plan on the days and at the time you choose.")}</small>`}</span>
        </button></li></ul>
      ${this.#busy || this.#plans ? nothing : html`<button class="ms-btn ms-btn--secondary" type="button" ?disabled=${!this.connected}
        @click=${() => void this.#read("plans")}>${this.#t("v4_retry", "Try again")}</button>`}</section>`;
  }

  #ownSchedules(): readonly Schedule[] {
    return this.#plans?.schedules.filter(({ plan_id }) => plan_id === this.plan?.id) ?? [];
  }

  /** Whether there is a plan to start, a room to clean or a sink to refill at. */
  #choices(): boolean {
    return Boolean(this.#plans?.plans.length || this.#robot?.rooms.length || this.#robot?.can_add_refill);
  }

  /** Whether any of those can be scheduled now. */
  #addable(): boolean {
    return this.connected && Boolean(this.#plans?.plans.length || this.robotConnected && (this.#robot?.rooms.length || this.#robot?.can_add_refill));
  }

  #draft(editing: Schedule | "new"): ScheduleDraft {
    const plan = this.plan?.id ?? this.#plans?.plans[0]?.id ?? null;
    if (editing === "new") return { kind: plan ? "plan" : this.#robot?.rooms.length ? "cleaning" : "refill", plan, name: "", named: true, stored: false, weekdays: [], minute: 540, zone: null,
      cleaning: { rooms: [], ...this.defaults } };
    const shared = { name: this.#name(editing), named: Boolean(editing.name), stored: true, weekdays: editing.weekdays, minute: editing.minute, zone: otherZone(editing.timezone, this.dates) };
    if (editing.kind === "plan") return { ...shared, kind: "plan", plan: editing.plan_id, cleaning: null };
    return { ...shared, kind: editing.kind, plan: null,
      cleaning: editing.room_ids && editing.cleaning_mode && editing.coverage_setting
        ? { rooms: editing.room_ids, mode: editing.cleaning_mode, coverage: editing.coverage_setting } : null };
  }

  #question(text: string, keep: string, go: string, act: () => void, held = false, save = "") {
    return html`<div class="ask" role="group" aria-labelledby="question"><p id="question">${text}</p><div class="actions">
      <button class="ms-btn ms-btn--secondary" type="button" @click=${() => this.#ask(null)}>${keep}</button>
      <button class=${`ms-btn ms-btn--danger ${save ? "" : "ms-btn--primary"}`} type="button" ?disabled=${held} @click=${act}>${go}</button>
      ${save ? html`<button class="ms-btn ms-btn--primary" type="button" @click=${() => { this.#ask(null); this.#form()?.submit(); }}>${save}</button>` : nothing}</div></div>`;
  }

  #editor(editing: Schedule | "new") {
    if (this.#formChunk.status !== "ready") return chunkStatus(this.#formChunk.status, this.localize, () => reloadInto("plans"));
    const t = this.#t;
    const held = this.#held(this.#kind());
    const save = editing !== "new" && isSuggested(editing) ? t("v4_schedule_save_use", "Save and turn on") : t("v4_save", "Save");
    return html`${keyed(editing, html`<matic-schedule-form-v4 .draft=${this.#draft(editing)} .plans=${this.#plans?.plans ?? []} .onlyPlan=${this.plan !== null}
        .rooms=${this.#robot?.rooms ?? []} .robotRead=${this.#robot !== null} .canRefill=${Boolean(this.#robot?.can_add_refill)} .held=${held} .localize=${this.localize} .dates=${this.dates} @kind=${() => this.requestUpdate()}
        @save=${(event: CustomEvent<object>) => void this.#save(this.#kind(), event.detail)}></matic-schedule-form-v4>`)}
      ${this.#asking === "discard" ? this.#question(t("v4_schedule_discard", "This schedule has unsaved changes."), t("v4_keep_area_editing", "Keep editing"), t("v4_discard", "Discard"), () => this.#edit(null),
          false, !held && this.#form()?.ready === true ? save : "")
        : this.#asking === "remove" && editing !== "new" ? this.#question(
          editing.kind === "plan" ? t("v4_schedule_remove_plan_confirm", "Remove this schedule? {name} stays in your plans.", { name: editing.name })
            : isSuggested(editing) ? t("v4_schedule_remove_suggested", "Remove the suggestion {name}? This can't be undone.", { name: this.#name(editing) })
            : t("v4_schedule_remove_confirm", "Remove {name}? The robot stops running it. This can't be undone.", { name: this.#name(editing) }),
          t("v4_schedule_keep", "Keep schedule"), t("v4_schedule_remove", "Remove schedule"), () => void this.#remove(editing), held)
          : html`<div class="actions">
            ${editing === "new" ? nothing : html`<button class="ms-btn ms-btn--danger" type="button" data-remove ?disabled=${held}
              @click=${() => this.#ask("remove")}>${t("v4_schedule_remove", "Remove schedule")}</button>`}
            <button class="ms-btn ms-btn--primary" type="button" data-save ?disabled=${held || this.#form()?.ready === false}
              @click=${() => this.#form()?.submit()}>${save}</button></div>`}`;
  }

  /** The kind in the form, which a new schedule can still change. */
  #kind(): ScheduleKind {
    const editing = this.#editing;
    return this.#form()?.kind ?? (editing === "new" || !editing ? this.#draft("new").kind : editing.kind);
  }

  protected override render() {
    // Ready by the time someone presses Add.
    if (this.#open || this.plan) this.#formChunk.request();
    if (!this.#open && !this.#editing) return this.plan ? this.#own() : this.#row();
    const t = this.#t;
    const editing = this.#editing;
    const title = t("v4_schedules", "Schedules");
    const back = t("v4_back_to", "Back to {name}", { name: this.plan ? this.plan.name : editing ? title : t("v4_space_plans", "Plans") });
    const offline = !this.connected ? t("v4_setting_needs_home_assistant", "Can't change this until Home Assistant reconnects.")
      : !this.robotConnected && (editing ? this.#kind() !== "plan" : this.#schedules().some(({ kind }) => kind !== "plan")) ? t("v4_setting_needs_robot", "Can't change this until the robot is online.") : "";
    const text = offline || this.#message || (this.#busy ? t("v4_workflow_loading", "Loading…") : "");
    const tone = offline ? "warning" : this.#tone;
    return html`<div class="page">
      <header><button class="back ms-btn" type="button" aria-label=${back} title=${back} @click=${() => this.#back()}>${icon(iconBack, { directional: true })}</button>
        <h3 tabindex="-1" dir="auto">${editing === null ? title : editing === "new" ? t("v4_schedule_new", "New schedule") : this.#name(editing)}</h3>
        ${editing === null && this.#schedules().length && this.#choices() ? this.#add() : nothing}</header>
      <div role="status">${!text ? nothing : tone ? html`<div class="notice" data-tone=${tone}>${text}</div>` : html`<p class="ms-meta">${text}</p>`}</div>
      ${editing === null ? this.#list() : this.#editor(editing)}
    </div>`;
  }
}

if (!customElements.get("matic-schedules-v4")) customElements.define("matic-schedules-v4", Schedules);
