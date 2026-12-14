import { html, nothing } from "lit";
import { formatNumber, type Translate } from "./plan-copy";

/** Only the confirmed limit is selected. Typing a custom value never writes it. */
export const dailyLimitControl = (
  t: Translate, locale: string, room: string, limit: number | null, locked: boolean,
  description: string | typeof nothing, editing: boolean, edit: (open: boolean) => void,
  save: (value: number | null) => void,
) => {
  const name = t("v4_daily_limit_room_named", "Daily clean limit for {room}", { room });
  const custom = limit !== null && limit > 3;
  const choose = (next: number | null) => {
    if (locked) return;
    if (editing) edit(false);
    if (next !== limit) save(next);
  };
  return html`<div class="room-limit" role="group" aria-label=${name} aria-describedby=${description}>
    <div class="limit-heading">
      <strong>${t("v4_daily_limit_title", "Daily clean limit")}</strong>
      <small class="ms-meta" id="room-limit-scope">${t("v4_daily_limit_scope", "Saved for this room")}</small>
    </div>
    ${editing ? html`<form class="limit-entry" @submit=${(event: SubmitEvent) => {
      event.preventDefault();
      const input = (event.currentTarget as HTMLFormElement).querySelector("input")!;
      if (input.validity.valid) choose(input.valueAsNumber);
    }}>
      <label class="ms-field">
        <input type="number" inputmode="numeric" min="1" max="100" step="1" required
          aria-label=${name} placeholder="1–100" ?disabled=${locked} .value=${custom ? String(limit) : ""}>
      </label>
      <button type="button" class="ms-btn ms-btn--secondary" @click=${() => edit(false)}>${t("v4_cancel", "Cancel")}</button>
      <button type="submit" class="ms-btn ms-btn--primary" ?disabled=${locked}>${t("v4_save", "Save")}</button>
    </form>` : html`<div class="limit-options">
      ${[null, 1, 2, 3].map(value => html`<button type="button" class="ms-btn"
        aria-pressed=${String(value === limit)} aria-disabled=${locked ? "true" : nothing}
        @click=${() => choose(value)}>${value === null ? t("v4_daily_limit_unlimited", "No limit") : formatNumber(locale, value)}</button>`)}
      <button type="button" class="ms-btn" data-custom-limit aria-pressed=${String(custom)}
        aria-disabled=${locked ? "true" : nothing} @click=${() => { if (!locked) edit(true); }}>
        ${custom ? t("v4_daily_limit_per_day", "{count} per day", { count: formatNumber(locale, limit) }) : t("v4_custom_limit", "Custom")}
      </button>
    </div>`}
  </div>`;
};
