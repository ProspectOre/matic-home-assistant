import { LitElement, css, html, nothing } from "lit";
import type { CleaningMode, CoverageSetting } from "./backend-contracts";
import { COVERAGES, MODES, coverageLabel, modeLabel } from "./cleaning-labels";
import type { DateFormat, Localize } from "./contracts";
import { controls } from "./controls";
import { formControls } from "./form-controls";
import { translate } from "./localize";
import type { Translate } from "./plan-copy";
import { selectControls } from "./select-controls";
import { base, tokens } from "./tokens";

export const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
export type ScheduleKind = "cleaning" | "refill";

/** A weekday's name; January 1, 2024 was a Monday. */
export const weekdayName = (language: string | undefined, day: string, weekday: "short" | "long"): string =>
  new Intl.DateTimeFormat(language, { weekday, timeZone: "UTC" }).format(Date.UTC(2024, 0, 1 + WEEKDAYS.indexOf(day as never)));

/** What the form starts from: a stored schedule, or a new one. */
export interface ScheduleDraft {
  readonly kind: ScheduleKind;
  /** What to call the schedule; `named` when that is a name it can be given. */
  readonly name: string;
  readonly named: boolean;
  readonly stored: boolean;
  readonly weekdays: readonly string[];
  readonly minute: number | null;
  /** Named when it isn't the time zone Home Assistant shows. */
  readonly zone: string | null;
  /** The rooms and how to clean them; null when those can't be changed here. */
  readonly cleaning: { readonly rooms: readonly string[]; readonly mode: CleaningMode; readonly coverage: CoverageSetting } | null;
}

type Field = "name" | "days" | "time" | "rooms";

/**
 * Days and time of one schedule, and for a cleaning schedule its name, its rooms
 * and how to clean them. What can't be changed here stays as it is stored.
 * Fires `save` with the request fields, or `cancel`.
 */
class ScheduleForm extends LitElement {
  static override properties = {
    draft: { attribute: false },
    rooms: { attribute: false },
    held: { attribute: false },
    localize: { attribute: false },
    dates: { attribute: false },
  };

  static override styles = [tokens, base, controls, selectControls, formControls, css`
:host { display: block; }
form { display: grid; gap: var(--ms-space-3); padding: var(--ms-space-3) var(--ms-space-4); }
p { margin: 0; overflow-wrap: anywhere; }
.title { font: var(--ms-t-body); font-weight: var(--ms-w-medium); }
fieldset { min-inline-size: 0; margin: 0; padding: 0; border: 0; }
legend { margin-block-end: var(--ms-space-1); padding: 0; color: var(--ms-text-quiet); font: var(--ms-t-meta); font-weight: var(--ms-w-medium); }
.days { display: grid; grid-template-columns: repeat(auto-fit, minmax(max(4rem, 22%), 1fr)); gap: var(--ms-space-2); }
.actions { display: flex; flex-wrap: wrap; gap: var(--ms-space-2); }
.days .ms-btn { border-color: var(--ms-line-strong); }
.days .ms-btn[aria-pressed="true"] { border-color: var(--ms-resolved-indicator, var(--ms-accent)); }
.actions .ms-btn { flex: 1 1 auto; }
.rooms { max-block-size: 16rem; overflow-y: auto; border: 1px solid var(--ms-line); border-radius: var(--ms-radius-md); }
.error { color: color-mix(in srgb, var(--ms-danger) 82%, var(--ms-text)); font: var(--ms-t-meta); }
`];

  draft!: ScheduleDraft;
  rooms: readonly { readonly id: string; readonly name: string }[] = [];
  held = false;
  localize?: Localize;
  dates?: DateFormat;

  #days: ReadonlySet<string> | null = null;
  #mode?: CleaningMode;
  #coverage?: CoverageSetting;
  #problem: { readonly field: Field; readonly text: string } | null = null;

  readonly #t: Translate = (key, fallback, placeholders) => translate(this.localize, key, fallback, placeholders);

  protected override firstUpdated(): void {
    this.renderRoot.querySelector<HTMLElement>("input, button")?.focus();
  }

  #selected(): ReadonlySet<string> {
    return this.#days ??= new Set(this.draft.weekdays);
  }

  #flip(day: string): void {
    const days = new Set(this.#selected());
    if (!days.delete(day)) days.add(day);
    this.#days = days;
    this.requestUpdate();
  }

  #submit(event: SubmitEvent): void {
    event.preventDefault();
    if (this.held) return;
    const data = new FormData(event.currentTarget as HTMLFormElement);
    const [hours, minutes] = String(data.get("time")).split(":").map(Number);
    const weekdays = WEEKDAYS.filter((day) => this.#selected().has(day));
    const name = String(data.get("name") ?? "").trim();
    const rooms = data.getAll("room");
    const { named, stored, cleaning } = this.draft;
    this.#problem = named && !name ? { field: "name", text: this.#t("v4_schedule_needs_name", "Enter a name.") }
      : !weekdays.length ? { field: "days", text: this.#t("v4_schedule_needs_day", "Choose at least one day.") }
        : minutes === undefined ? { field: "time", text: this.#t("v4_schedule_needs_time", "Enter a time.") }
          : cleaning && !rooms.length ? { field: "rooms", text: this.#t("v4_schedule_needs_room", "Choose at least one room.") } : null;
    this.requestUpdate();
    if (this.#problem) {
      const { field } = this.#problem;
      void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>(`[data-field=${field}] :is(input, button)`)?.focus());
      return;
    }
    this.dispatchEvent(new CustomEvent("save", { detail: {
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
    return html`<label class="ms-field">${t("v4_queue_cleaning_mode", "Cleaning mode")}
        <select class="ms-select" @change=${(event: Event) => { this.#mode = (event.currentTarget as HTMLSelectElement).value as CleaningMode; this.requestUpdate(); }}>
          ${MODES.map((mode) => html`<option value=${mode} ?selected=${mode === current}>${modeLabel(t, mode)}</option>`)}</select></label>
      ${current === "mop" ? nothing : html`<label class="ms-field">${t("vacuum_coverage", "Vacuum coverage")}
        <select class="ms-select" @change=${(event: Event) => { this.#coverage = (event.currentTarget as HTMLSelectElement).value as CoverageSetting; }}>
          ${COVERAGES.map((value) => html`<option value=${value} ?selected=${value === coverage}>${coverageLabel(t, value)}</option>`)}</select></label>`}
      <fieldset data-field="rooms" aria-describedby=${this.#described("rooms")}><legend>${t("v4_rooms_heading", "Rooms")}</legend><div class="rooms">
        ${this.rooms.map(({ id, name }) => html`<label class="ms-check"><input type="checkbox" name="room" value=${id} .defaultChecked=${stored.rooms.includes(id)}><bdi>${name}</bdi></label>`)}
      </div></fieldset>${this.#refused("rooms")}`;
  }

  protected override render() {
    const t = this.#t;
    const { kind, stored, name, named, minute, zone, cleaning } = this.draft;
    const title = stored ? t("v4_schedule_change_named", "Change {name}", { name })
      : kind === "refill" ? t("v4_schedule_add_refill", "Add refill schedule") : t("v4_schedule_add_cleaning", "Add cleaning schedule");
    const clock = minute === null ? "" : [Math.floor(minute / 60), minute % 60].map((part) => String(part).padStart(2, "0")).join(":");
    return html`<form novalidate aria-labelledby="title" @submit=${(event: SubmitEvent) => this.#submit(event)}>
      <p class="title" id="title">${title}</p>
      ${kind === "refill" ? html`<p class="ms-meta">${t("v4_schedule_refill_detail", "The robot goes to its sink location and waits for you to refill its water.")}</p>` : nothing}
      ${named ? html`<label class="ms-field" data-field="name">${t("v4_viewpoint_name", "Name")}
        <input type="text" name="name" aria-describedby=${this.#described("name")} maxlength="64" autocomplete="off" .defaultValue=${stored ? name : ""}></label>${this.#refused("name")}` : nothing}
      <fieldset data-field="days" aria-describedby=${this.#described("days")}><legend>${t("v4_schedule_days", "Days")}</legend><div class="days">
        ${WEEKDAYS.map((day) => html`<button class="ms-btn" type="button" aria-pressed=${String(this.#selected().has(day))}
          aria-label=${weekdayName(this.dates?.language, day, "long")} @click=${() => this.#flip(day)}>${weekdayName(this.dates?.language, day, "short")}</button>`)}
      </div></fieldset>${this.#refused("days")}
      <label class="ms-field" data-field="time">${zone ? t("v4_schedule_time_zone", "Time ({zone})", { zone }) : t("v4_schedule_time", "Time")}
        <input type="time" name="time" aria-describedby=${this.#described("time")} .defaultValue=${clock}></label>${this.#refused("time")}
      ${cleaning ? this.#cleaning(cleaning) : kind === "cleaning"
        ? html`<p class="ms-meta">${t("v4_schedule_rooms_app_only", "This schedule's rooms and cleaning mode can only be changed in the Matic app. They stay as they are.")}</p>` : nothing}
      <div class="actions">
        <button class="ms-btn ms-btn--secondary" type="button" @click=${() => this.dispatchEvent(new CustomEvent("cancel"))}>${t("v4_cancel", "Cancel")}</button>
        <button class="ms-btn ms-btn--primary" type="submit" ?disabled=${this.held}>${t("v4_save", "Save")}</button>
      </div></form>`;
  }
}

if (!customElements.get("matic-schedule-form-v4")) customElements.define("matic-schedule-form-v4", ScheduleForm);
