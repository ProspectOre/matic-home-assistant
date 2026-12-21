import { dailyLimitValue } from "./daily-limit-value";
import { mdiPencilOutline } from "@mdi/js";
import { css, html, nothing } from "lit";
import { icon, iconChevronDown } from "./icons";
import type { WorkspaceState } from "./contracts";
import type { DailyRoomLimit } from "./backend-contracts";
import { formatNumber, type Translate } from "./plan-copy";

const cleanHistory = (t: Translate, locale: string, cleans: DailyRoomLimit["cleans"]) => {
  if (!cleans?.length) return nothing;
  const time = new Intl.DateTimeFormat(locale || undefined, { timeStyle: "short", timeZone: "UTC" });
  const labels = {
    home_assistant: t("v4_home_assistant", "Home Assistant"),
    app: t("v4_photos_app_short", "Matic app"),
    schedule: t("v4_daily_schedule", "Robot schedule"),
    button: t("v4_daily_button", "Robot button"),
    unknown: t("v4_daily_completed", "Completed clean"),
  };
  const list = (items: typeof cleans, label: string) => html`<ul class="limit-history" aria-label=${label}>
    ${items.map(clean => html`<li><span>${labels[clean.source]}</span>
      <time>${time.format(clean.minute * 60_000)}</time></li>`)}
  </ul>`;
  const today = t("v4_daily_history", "Cleans counted today");
  if (cleans.length <= 3) return list(cleans, today);
  const earlier = t("v4_daily_earlier", "Earlier cleans ({count})", { count: formatNumber(locale, cleans.length - 2) });
  return html`<div>
    ${list(cleans.slice(0, 2), today)}
    <details class="limit-earlier">
      <summary>${earlier}${icon(iconChevronDown)}</summary>
      ${list(cleans.slice(2), earlier)}
    </details>
  </div>`;
};

/** Only the confirmed limit is selected. Typing a custom value never writes it. */
export const dailyLimitControl = (
  t: Translate, state: WorkspaceState, room: string, daily: DailyRoomLimit | undefined, locked: boolean,
  description: string | typeof nothing, draft: string | null, edit: (value: string | null) => void,
  save: (value: number | null) => void, scope?: string | null, cleans?: DailyRoomLimit["cleans"], reserved = false,
) => {
  const { locale, host } = state;
  const offline = !host.connected || !host.robotConnected;
  const name = t("v4_daily_limit_room_named", "Daily clean limit for {room}", { room });
  const limit = dailyLimitValue(daily);
  const custom = limit != null && limit > 3;
  const editing = draft !== null;
  const current = limit === undefined ? ""
    : limit === null ? t("v4_daily_limit_unlimited", "No limit")
    : t("v4_daily_limit_per_day", "{count} per day", { count: formatNumber(locale, limit) });
  const after = !host.connected
    ? t("v4_daily_limit_ha_offline", "Wait for Home Assistant to reconnect.")
    : !host.robotConnected
      ? t("v4_daily_limit_robot_offline", "Wait for the robot to reconnect.")
      : reserved ? t("v4_daily_limit_after_clean", "Edit after this clean ends.") : null;
  if (after && !editing) return html`<div class="room-limit" role="group" aria-label=${name}>
    <div class="limit-heading">
      ${scope === null ? nothing : html`<strong>${t("v4_daily_limit_title", "Daily clean limit")}</strong>`}
      <small class="ms-meta" role="status">${limit === undefined || (scope === null && !daily?.reason) ? nothing : html`${current} · `}${after}</small>
    </div>
    ${cleanHistory(t, locale, cleans)}
  </div>`;
  const valid = editing && /^[0-9]+$/.test(draft) && Number(draft) >= 1 && Number(draft) <= 100;
  const invalid = editing && draft !== "" && !valid;
  const canSave = !after && !locked && valid && Number(draft) !== limit;
  const willSkip = canSave && daily && !daily.reason && !daily.reached && Number(draft) <= daily.completedToday;
  const choose = (next: number | null) => {
    if (locked || after) return;
    if (next !== limit) save(next);
  };
  return html`<div class="room-limit" role="group" aria-label=${name} aria-describedby=${description}>
    ${scope === null ? nothing : html`<div class="limit-heading">
      <strong>${t("v4_daily_limit_title", "Daily clean limit")}</strong>
      <small class="ms-meta" id="room-limit-scope">${scope ?? (editing && limit !== undefined
        ? t("v4_daily_limit_current", "Current limit · {limit}", { limit: current })
        : t("v4_daily_limit_scope", "Applies to plans and one-time cleans."))}</small>
    </div>`}
    ${editing ? html`<form class="limit-entry" novalidate @submit=${(event: SubmitEvent) => {
      event.preventDefault();
      if (canSave) choose(Number(draft));
    }}>
      <label class="ms-field">
        <input type="text" inputmode="numeric" enterkeyhint="done" autocomplete="off" required
          aria-label=${name} aria-describedby=${scope === null ? "limit-hint" : "limit-hint room-limit-scope"}
          aria-invalid=${invalid ? "true" : nothing} ?readonly=${(locked && !offline) || reserved} .value=${draft}
          @input=${(event: Event) => edit((event.currentTarget as HTMLInputElement).value)}>
      </label>
      <button type="button" class="ms-btn ms-btn--secondary" ?disabled=${state.command === "pending" && !offline} @click=${() => edit(null)}>${t("v4_cancel", "Cancel")}</button>
      <button type="submit" class="ms-btn ms-btn--primary" ?disabled=${!canSave}>${t("v4_save", "Save")}</button>
      <small id="limit-hint" class="ms-meta" role="status">${after ?? (invalid
        ? t("v4_daily_limit_invalid", "Enter a whole number from 1 to 100.")
        : willSkip ? t("v4_daily_limit_skip_today", "Saving will skip this room until midnight.")
        : t("v4_daily_limit_range", "1–100 cleans per day"))}</small>
    </form>` : html`<div class="limit-options">
      ${[null, 1, 2, 3].map(value => html`<button type="button" class="ms-btn"
        aria-pressed=${String(value === limit)} aria-disabled=${locked ? "true" : nothing}
        @click=${() => choose(value)}>${value === null ? t("v4_daily_limit_unlimited", "No limit") : formatNumber(locale, value)}</button>`)}
      <button type="button" class="ms-btn" data-custom-limit aria-label=${custom ? current : nothing} aria-pressed=${String(custom)}
        aria-disabled=${locked ? "true" : nothing} @click=${() => { if (!locked) edit(custom ? String(limit) : ""); }}>
        ${custom ? html`${formatNumber(locale, limit)}${icon(mdiPencilOutline)}` : t("v4_custom_limit", "Custom")}
      </button>
    </div>`}
    ${editing ? nothing : cleanHistory(t, locale, cleans)}
  </div>`;
};

export const dailyLimitStyles = css`
.limit-history { margin: 0; padding: 0; list-style: none; font: var(--ms-t-meta); }
.limit-earlier summary { display: flex; justify-content: space-between; align-items: center; min-block-size: var(--ms-control); cursor: pointer; list-style: none; font: var(--ms-t-meta); }
.limit-earlier summary::-webkit-details-marker { display: none; }
.limit-earlier summary .ms-icon { inline-size: 1rem; block-size: 1rem; }
.limit-earlier[open] > summary .ms-icon { rotate: 180deg; }
.limit-history li { display: flex; justify-content: space-between; gap: var(--ms-space-2); padding-block: var(--ms-space-2); align-items: center; }
.limit-history time { color: var(--ms-text-quiet); font-variant-numeric: tabular-nums; white-space: nowrap; }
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
.limit-options [data-custom-limit] { gap: 3px; }
.limit-options [data-custom-limit] .ms-icon { inline-size: 0.9rem; block-size: 0.9rem; }
.limit-entry .ms-field { flex: 1 1 4rem; min-inline-size: 0; }
.limit-entry input { min-inline-size: 0; font-size: calc(16rem/14); }
.limit-entry input[aria-invalid="true"] { border-color: var(--ms-danger); }
.limit-entry .ms-meta { flex-basis: 100%; margin: 0; }
`;
