import { html, nothing } from "lit";
import { formatNumber, type Translate } from "./plan-copy";

/** Only the confirmed limit is selected. Typing a custom value never writes it. */
export const dailyLimitControl = (
  t: Translate, locale: string, room: string, limit: number | null, locked: boolean,
  description: string | typeof nothing, draft: string | null, edit: (value: string | null) => void,
  save: (value: number | null) => void,
) => {
  const name = t("v4_daily_limit_room_named", "Daily clean limit for {room}", { room });
  const custom = limit !== null && limit > 3;
  const editing = draft !== null;
  const current = limit === null ? t("v4_daily_limit_unlimited", "No limit")
    : t("v4_daily_limit_per_day", "{count} per day", { count: formatNumber(locale, limit) });
  const valid = editing && /^[0-9]+$/.test(draft) && Number(draft) >= 1 && Number(draft) <= 100;
  const invalid = editing && draft !== "" && !valid;
  const canSave = !locked && valid && Number(draft) !== limit;
  const choose = (next: number | null) => {
    if (locked) return;
    if (editing) edit(null);
    if (next !== limit) save(next);
  };
  return html`<div class="room-limit" role="group" aria-label=${name} aria-describedby=${description}>
    <div class="limit-heading">
      <strong>${t("v4_daily_limit_title", "Daily clean limit")}</strong>
      <small class="ms-meta" id="room-limit-scope">${editing
        ? t("v4_daily_limit_current", "Current limit · {limit}", { limit: current })
        : t("v4_daily_limit_scope", "Applies to plans and one-time cleans.")}</small>
    </div>
    ${editing ? html`<form class="limit-entry" @submit=${(event: SubmitEvent) => {
      event.preventDefault();
      if (canSave) choose(Number(draft));
    }}>
      <label class="ms-field">
        <input type="text" inputmode="numeric" enterkeyhint="done" autocomplete="off" required
          aria-label=${name} aria-describedby="limit-hint room-limit-scope"
          aria-invalid=${invalid ? "true" : nothing} ?disabled=${locked} .value=${draft}
          @input=${(event: Event) => edit((event.currentTarget as HTMLInputElement).value)}>
      </label>
      <button type="button" class="ms-btn ms-btn--secondary" @click=${() => edit(null)}>${t("v4_cancel", "Cancel")}</button>
      <button type="submit" class="ms-btn ms-btn--primary" ?disabled=${!canSave}>${t("v4_save", "Save")}</button>
      <small id="limit-hint" class="ms-meta" role="status">${invalid
        ? t("v4_daily_limit_invalid", "Enter a whole number from 1 to 100.")
        : t("v4_daily_limit_range", "1–100 cleans per day")}</small>
    </form>` : html`<div class="limit-options">
      ${[null, 1, 2, 3].map(value => html`<button type="button" class="ms-btn"
        aria-pressed=${String(value === limit)} aria-disabled=${locked ? "true" : nothing}
        @click=${() => choose(value)}>${value === null ? t("v4_daily_limit_unlimited", "No limit") : formatNumber(locale, value)}</button>`)}
      <button type="button" class="ms-btn" data-custom-limit aria-pressed=${String(custom)}
        aria-disabled=${locked ? "true" : nothing} @click=${() => { if (!locked) edit(custom ? String(limit) : ""); }}>
        ${custom ? current : t("v4_custom_limit", "Custom")}
      </button>
    </div>`}
  </div>`;
};
