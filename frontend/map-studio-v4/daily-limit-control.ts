import { css, html, nothing } from "lit";
import { formatNumber, type Translate } from "./plan-copy";

/** Only the confirmed limit is selected. Typing a custom value never writes it. */
export const dailyLimitControl = (
  t: Translate, locale: string, room: string, limit: number | null, locked: boolean,
  description: string | typeof nothing, draft: string | null, edit: (value: string | null) => void,
  save: (value: number | null) => void, scope?: string,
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
      <small class="ms-meta" id="room-limit-scope">${scope ?? (editing
        ? t("v4_daily_limit_current", "Current limit · {limit}", { limit: current })
        : t("v4_daily_limit_scope", "Applies to plans and one-time cleans."))}</small>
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

export const dailyLimitStyles = css`
.room-limit { display: grid; min-inline-size: 0; gap: var(--ms-space-2); border-block-start: 1px solid var(--ms-line); padding-block-start: var(--ms-space-2); }
.ms-row:has(.room-limit:only-child) { row-gap: 0; }
.ms-row--expanded:has(> .room-limit:only-child) { padding-block-start: 0; }
.room-limit:only-child { border: 0; padding-block-start: 0; }
.limit-heading { display: grid; gap: 2px; }
.limit-entry { display: flex; align-items: center; flex-wrap: wrap; gap: var(--ms-space-2); }
.limit-heading strong { font: var(--ms-t-body); font-weight: var(--ms-w-medium); }
.limit-options { display: flex; flex-wrap: wrap; padding: 2px; border-radius: var(--ms-radius-md); background: var(--ms-surface-card); }
.limit-options .ms-btn { flex: 1 0 44px; min-inline-size: 44px; padding-inline: 2px; font: var(--ms-t-meta); white-space: normal; overflow-wrap: anywhere; }
.limit-options .ms-btn:is(:first-child,:last-child) { flex-basis: 4rem; }
.limit-entry .ms-field { flex: 1 1 5rem; min-inline-size: 0; }
.limit-entry input { min-inline-size: 0; font-size: 1rem; }
.limit-entry input[aria-invalid="true"] { border-color: var(--ms-danger); }
.limit-entry .ms-meta { flex-basis: 100%; margin: 0; }
`;
