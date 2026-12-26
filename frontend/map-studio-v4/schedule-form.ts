import { LitElement, css, html, nothing } from "lit";
import type { CleaningMode, CoverageSetting } from "./backend-contracts";
import { COVERAGES, MODES, coverageLabel, modeLabel } from "./cleaning-labels";
import type { DateFormat, Localize } from "./contracts";
import { controls } from "./controls";
import { formControls } from "./form-controls";
import { formatList, translate } from "./localize";
import type { Translate } from "./plan-copy";
import type { Choice, ScheduleKind } from "./schedule-data";
import { WEEKDAYS, WEEKEND, WORKDAYS, sameDays, weekdayName } from "./schedule-times";
import { selectControls } from "./select-controls";
import { base, tokens } from "./tokens";
import { alertStyles } from "./message-styles";

/** What the form starts from: a stored schedule, or a new one. */
export interface ScheduleDraft {
  readonly kind: ScheduleKind;
  /** The plan it starts; null for a schedule the robot keeps. */
  readonly plan: string | null;
  /** What it is called; `named` when that is a name it can be given. */
  readonly name: string;
  readonly named: boolean;
  readonly stored: boolean;
  readonly weekdays: readonly string[];
  /** The time of day, or null when the stored one can't be read. */
  readonly minute: number | null;
  /** Named when it isn't the time zone Home Assistant shows. */
  readonly zone: string | null;
  /** The rooms and how to clean them; null when those can't be changed here. */
  readonly cleaning: { readonly rooms: readonly string[]; readonly mode: CleaningMode; readonly coverage: CoverageSetting } | null;
}

type Field = "name" | "days" | "time" | "rooms";

const NAME_MAX = 64;

/**
 * One schedule: a new one's kind, then the plan, or the rooms and how to clean
 * them, the days, the time and for rooms a name, theirs unless one is typed. What
 * can't be changed here stays as it is stored. Fires `save` with the request
 * fields; the page around it (schedules.ts) asks for them with `submit`.
 */
export class ScheduleForm extends LitElement {
  static override properties = {
    draft: { attribute: false },
    plans: { attribute: false },
    onlyPlan: { attribute: false },
    rooms: { attribute: false },
    robotRead: { attribute: false },
    canRefill: { attribute: false },
    held: { attribute: false },
    localize: { attribute: false },
    dates: { attribute: false },
  };

  static override styles = [tokens, base, controls, selectControls, formControls, alertStyles, css`
:host { display: block; container-type: inline-size; }
form { display: grid; gap: var(--ms-space-5); }
p { margin: 0; overflow-wrap: anywhere; }
fieldset { display: grid; gap: var(--ms-space-2); min-inline-size: 0; margin: 0; padding: 0; border: 0; }
legend { float: inline-start; inline-size: 100%; padding: 0; color: var(--ms-text-quiet); font: var(--ms-t-meta); font-weight: var(--ms-w-medium); }
.kind { flex-wrap: wrap; padding: var(--ms-space-1); }
.kind > .ms-btn { flex-basis: 6.5rem; white-space: normal; }
.kind > [aria-pressed="true"] { color: var(--ms-text); }
.presets, .week { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--ms-space-2); }
.week { grid-template-columns: repeat(7, minmax(0, 1fr)); gap: var(--ms-space-1); }
:is(.presets, .week) .ms-btn { min-inline-size: 0; padding-inline: var(--ms-space-1); border-color: var(--ms-line-strong); white-space: normal; }
.week .ms-btn { font: var(--ms-t-meta); }
:is(.presets, .week) .ms-btn[aria-pressed="true"] { border-color: var(--ms-resolved-indicator, var(--ms-accent)); }
.how { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(9rem, 100%), 1fr)); gap: var(--ms-space-3); }
.rooms { --ms-local: var(--ms-surface-card); display: grid; grid-template-columns: repeat(auto-fit, minmax(min(9rem, 100%), 1fr)); border-radius: var(--ms-radius-md); background: var(--ms-local); }
.rooms bdi { overflow-wrap: anywhere; color: var(--ms-text); font: var(--ms-t-body); }
.rooms > .all { grid-column: 1 / -1; border-block-end: 1px solid var(--ms-line); }
@container (max-width: 19rem) { .week { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
@container (max-width: 15rem) { .week, .presets { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (forced-colors: active) { .rooms { border: 1px solid ButtonBorder; } }
`];

  draft!: ScheduleDraft;
  plans: readonly Choice[] = [];
  /** On a plan's own page there is nothing else to choose. */
  onlyPlan = false;
  rooms: readonly Choice[] = [];
  /** Whether the robot could say which rooms and sink it has. */
  robotRead = false;
  /** Whether this floor has the sink location a refill goes to. */
  canRefill = false;
  held = false;
  localize?: Localize;
  dates?: DateFormat;
  /** Something was entered that leaving would lose. */
  dirty = false;

  #kind?: ScheduleKind;
  #plan?: string;
  /** The name typed so far, which outlasts a look at another kind. */
  #typed: string | null = null;
  #days: ReadonlySet<string> | null = null;
  #rooms: ReadonlySet<string> | null = null;
  #mode?: CleaningMode;
  #coverage?: CoverageSetting;
  #problem: { readonly field: Field; readonly text: string } | null = null;

  readonly #t: Translate = (key, fallback, placeholders) => translate(this.localize, key, fallback, placeholders);

  get kind(): ScheduleKind {
    return this.#kind ?? this.draft.kind;
  }

  /** Whether there is something to save: a refill needs this floor's sink. */
  get ready(): boolean {
    return this.draft.stored || this.kind !== "refill" || this.canRefill;
  }

  #offered(kind: ScheduleKind): boolean {
    return kind === "plan" ? this.plans.length > 0 : this.robotRead && (kind === "refill" || this.rooms.length > 0);
  }

  submit(): void {
    this.renderRoot.querySelector("form")?.requestSubmit();
  }

  #change(set: () => void): void {
    set();
    this.dirty = true;
    this.requestUpdate();
  }

  #choose(kind: ScheduleKind): void {
    this.#kind = kind;
    this.#problem = null;
    this.requestUpdate();
    void this.updateComplete.then(() => this.dispatchEvent(new CustomEvent("kind")));
  }

  #selected(): readonly string[] {
    const days = this.#days ?? new Set(this.draft.weekdays);
    return WEEKDAYS.filter((day) => days.has(day));
  }

  #checked(): readonly string[] {
    const rooms = this.#rooms ?? new Set(this.draft.cleaning?.rooms);
    return this.rooms.filter(({ id }) => rooms.has(id)).map(({ id }) => id);
  }

  /** What a schedule of these rooms is called while no one names it. */
  #roomsName(rooms: readonly string[]): string {
    const names = this.rooms.filter(({ id }) => rooms.includes(id)).map(({ name }) => name);
    return names.length ? formatList(this.dates?.language ?? "en", names).slice(0, NAME_MAX).trim() : "";
  }

  /** The name someone gave it: one made from its rooms follows them instead. */
  #given(): string {
    const { stored, name, cleaning } = this.draft;
    return stored && !(cleaning && name === this.#roomsName(cleaning.rooms)) ? name : "";
  }

  #submit(event: SubmitEvent): void {
    event.preventDefault();
    if (this.held || !this.ready) return;
    const data = new FormData(event.currentTarget as HTMLFormElement);
    const [hours, minutes] = String(data.get("time")).split(":").map(Number);
    const weekdays = this.#selected();
    const { stored } = this.draft;
    const cleaning = this.kind === "cleaning" ? this.draft.cleaning : null;
    const named = this.kind === "cleaning" && this.draft.named;
    const rooms = this.#checked();
    const name = String(data.get("name") ?? "").trim() || (cleaning ? this.#roomsName(rooms) : "");
    this.#problem = cleaning && !rooms.length ? { field: "rooms", text: this.#t("v4_schedule_needs_room", "Choose at least one room.") }
      : !weekdays.length ? { field: "days", text: this.#t("v4_schedule_needs_day", "Choose at least one day.") }
        : minutes === undefined ? { field: "time", text: this.#t("v4_schedule_needs_time", "Enter a time.") }
          : named && !name ? { field: "name", text: this.#t("v4_schedule_needs_name", "Enter a name.") } : null;
    this.requestUpdate();
    if (this.#problem) {
      const { field } = this.#problem;
      void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>(`[data-field=${field}] :is(input, button)`)?.focus());
      return;
    }
    this.dispatchEvent(new CustomEvent("save", { detail: {
      ...this.kind === "plan" ? { plan_id: this.#plan ?? this.draft.plan } : stored ? {} : { kind: this.kind },
      weekdays, minute: hours! * 60 + minutes!,
      // A stored name can be longer than this form allows.
      ...named && !(stored && name === this.draft.name) ? { name } : {},
      ...cleaning ? { rooms, cleaning_mode: this.#mode ?? cleaning.mode, coverage_setting: this.#coverage ?? cleaning.coverage } : {},
    } }));
  }

  /** What stops this field, right below it. */
  #refused(field: Field) {
    return this.#problem?.field === field ? html`<p class="error" id="refused" role="alert">${this.#problem.text}</p>` : nothing;
  }

  /** Names the refusal on the field it is about. */
  readonly #described = (field: Field) => this.#problem?.field === field ? "refused" : nothing;

  #cleaning(stored: NonNullable<ScheduleDraft["cleaning"]>) {
    const t = this.#t;
    const current = this.#mode ?? stored.mode;
    const coverage = this.#coverage ?? stored.coverage;
    const checked = this.#checked();
    const all = checked.length === this.rooms.length;
    const flip = (id: string) => this.#change(() => { this.#rooms = new Set(checked.includes(id) ? checked.filter((room) => room !== id) : [...checked, id]); });
    return html`<fieldset data-field="rooms" aria-describedby=${this.#described("rooms")}><legend>${t("v4_rooms_heading", "Rooms")}</legend><div class="rooms">
        ${this.rooms.length > 2 ? html`<label class="ms-check all"><input type="checkbox" .checked=${all} .indeterminate=${!all && checked.length > 0}
          @change=${() => this.#change(() => { this.#rooms = new Set(all ? [] : this.rooms.map(({ id }) => id)); })}><bdi>${t("v4_schedule_all_rooms", "All rooms")}</bdi></label>` : nothing}
        ${this.rooms.map(({ id, name }) => html`<label class="ms-check"><input type="checkbox" .checked=${checked.includes(id)} @change=${() => flip(id)}><bdi>${name}</bdi></label>`)}
      </div>${this.#refused("rooms")}</fieldset>
      <div class="how"><label class="ms-field">${t("v4_queue_cleaning_mode", "Cleaning mode")}
        <select class="ms-select" @change=${(event: Event) => this.#change(() => { this.#mode = (event.target as HTMLSelectElement).value as CleaningMode; })}>
          ${MODES.map((mode) => html`<option value=${mode} ?selected=${mode === current}>${modeLabel(t, mode)}</option>`)}</select></label>
      ${current === "mop" ? nothing : html`<label class="ms-field">${t("vacuum_coverage", "Vacuum coverage")}
        <select class="ms-select" @change=${(event: Event) => this.#change(() => { this.#coverage = (event.target as HTMLSelectElement).value as CoverageSetting; })}>
          ${COVERAGES.map((value) => html`<option value=${value} ?selected=${value === coverage}>${coverageLabel(t, value)}</option>`)}</select></label>`}</div>`;
  }

  #planChoice() {
    const { plan, name } = this.draft;
    // A plan's page was opened for it; the list may not hold a plan deleted meanwhile.
    const chosen = this.#plan ?? plan;
    return this.onlyPlan ? nothing : html`<label class="ms-field">${this.#t("v4_schedule_kind_plan", "Plan")}
      <select class="ms-select" name="plan" @change=${(event: Event) => this.#change(() => { this.#plan = (event.target as HTMLSelectElement).value; })}>
        ${this.plans.some(({ id }) => id === chosen) || !chosen ? nothing : html`<option value=${chosen} selected>${name}</option>`}
        ${this.plans.map((each) => html`<option value=${each.id} ?selected=${each.id === chosen}>${each.name}</option>`)}</select></label>`;
  }

  #when() {
    const t = this.#t;
    const language = this.dates?.language;
    const { minute, zone } = this.draft;
    const days = this.#selected();
    const set = (next: readonly string[]) => this.#change(() => { this.#days = new Set(next); });
    return html`<fieldset data-field="days" aria-describedby=${this.#described("days")}><legend>${t("v4_schedule_days", "Days")}</legend>
        <div class="week">${WEEKDAYS.map((day) => html`<button class="ms-btn" type="button" aria-pressed=${String(days.includes(day))}
          aria-label=${weekdayName(language, day, "long")}
          @click=${() => set(days.includes(day) ? days.filter((other) => other !== day) : [...days, day])}>${weekdayName(language, day, "short")}</button>`)}</div>
        <div class="presets">${([[WEEKDAYS, t("v4_schedule_every_day", "Every day")], [WORKDAYS, t("v4_schedule_weekdays", "Weekdays")],
          [WEEKEND, t("v4_schedule_weekends", "Weekends")]] as const).map(([preset, label]) => html`<button class="ms-btn" type="button"
          aria-pressed=${String(sameDays(days, preset))} @click=${() => set(preset)}>${label}</button>`)}</div>
        ${this.#refused("days")}</fieldset>
      <div data-field="time"><label class="ms-field">${zone ? t("v4_schedule_time_zone", "Time ({zone})", { zone }) : t("v4_schedule_time", "Time")}
        <input type="time" name="time" aria-describedby=${this.#described("time")}
          .defaultValue=${minute === null ? "" : [Math.floor(minute / 60), minute % 60].map((part) => String(part).padStart(2, "0")).join(":")}></label>${this.#refused("time")}</div>`;
  }

  protected override render() {
    const t = this.#t;
    const { stored, named, cleaning } = this.draft;
    const { kind } = this;
    return html`<form novalidate aria-label=${stored ? t("v4_schedule_change_named", "Change {name}", { name: this.draft.name }) : t("v4_schedule_new", "New schedule")}
      @input=${() => { this.dirty = true; }} @submit=${(event: SubmitEvent) => this.#submit(event)}>
      ${stored || this.onlyPlan ? nothing : html`<div class="kind ms-cluster ms-segmented" role="group" aria-label=${t("v4_schedule_kind", "What to schedule")}>
        ${([["plan", t("v4_schedule_kind_plan", "Plan")], ["cleaning", t("v4_rooms_heading", "Rooms")], ["refill", t("v4_schedule_refill", "Water refill")]] as const).map(([value, label]) =>
          html`<button class="ms-btn" type="button" aria-pressed=${String(kind === value)} aria-disabled=${this.#offered(value) ? nothing : "true"}
            @click=${() => { if (this.#offered(value)) this.#choose(value); }}>${label}</button>`)}</div>`}
      ${kind === "refill" ? html`<p class="ms-meta">${this.ready
        ? t("v4_schedule_refill_detail", "The robot goes to its sink location and waits for you to refill its water.")
        : t("v4_schedule_needs_sink", "To add a refill schedule, first save this floor's sink location in the Matic app.")}</p>` : nothing}
      ${!this.ready ? nothing : html`${kind === "refill" ? nothing : kind === "plan" ? this.#planChoice() : cleaning ? this.#cleaning(cleaning)
        : html`<p class="ms-meta">${t("v4_schedule_rooms_app_only", "This schedule's rooms and cleaning mode can only be changed in the Matic app. They stay as they are.")}</p>`}
        ${this.#when()}
        ${kind === "cleaning" && named ? html`<div data-field="name"><label class="ms-field">${cleaning ? t("v4_schedule_name_optional", "Name (optional)") : t("v4_viewpoint_name", "Name")}
          <input type="text" name="name" aria-describedby=${this.#described("name")} maxlength=${NAME_MAX} autocomplete="off"
            placeholder=${cleaning ? this.#roomsName(this.#checked()) : nothing} .defaultValue=${this.#typed ?? this.#given()}
            @input=${(event: Event) => { this.#typed = (event.target as HTMLInputElement).value; }}></label>${this.#refused("name")}</div>` : nothing}`}
        <!-- Save is outside the form, and Enter needs a submit button in it. -->
        <button type="submit" hidden></button>
      </form>`;
  }
}

if (!customElements.get("matic-schedule-form-v4")) customElements.define("matic-schedule-form-v4", ScheduleForm);
