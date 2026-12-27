import { css, html, nothing } from "lit";
import { icon, iconBack } from "./icons";
import { mdiLockOutline, mdiLockOpenVariantOutline } from "@mdi/js";

export type Privacy = {
  revision: string;
  allowed: boolean;
  blocked: string[];
  seconds: number;
  /** Null until someone chooses. */
  clear: boolean | null;
  rooms: Record<string,string>;
};

export const privacyStyles = css`
  .page-title { flex-wrap:nowrap }
  .page-title h3 { font:var(--ms-t-title) }
  .page-title .back { padding:0; inline-size:var(--ms-control); margin-inline:calc((1.25rem - var(--ms-control)) / 2) calc(-1 * var(--ms-space-2)); background:transparent; border-color:transparent }
  /* Inside its box: the arrow lines up with the text below, so the box reaches past the page edge. */
  .page-title .back:focus-visible { outline-offset:-6px }
  .privacy { gap:1rem }
  .privacy .card { border-radius:var(--ms-radius-md); background:var(--ms-surface-card); padding-inline:1rem }
  .privacy .setting { display:flex; gap:.875rem; justify-content:space-between; align-items:center; min-block-size:3.5rem; padding-block:.625rem; cursor:pointer }
  .privacy .setting + .setting { border-block-start:1px solid var(--ms-line) }
  .privacy .setting .copy { display:grid; gap:.25rem; min-inline-size:0 }
  .privacy .setting input[type=number] { inline-size:6rem; text-align:center; flex:none }
  .privacy .switch { appearance:none; position:relative; inline-size:2.875rem; block-size:1.675rem; border:1px solid var(--ms-text-quiet);
    margin:0; border-radius:2rem; background:var(--ms-surface-sunken); flex:none; cursor:pointer }
  .privacy .switch::before { content:""; position:absolute; inset-inline-start:.2rem; inset-block-start:50%; transform:translateY(-50%);
    inline-size:1.15rem; block-size:1.15rem; border-radius:50%; background:var(--ms-text-quiet) }
  .privacy .switch:checked { background:var(--ms-accent); border-color:var(--ms-accent) }
  .privacy .switch:checked::before { inset-inline-start:auto; inset-inline-end:.2rem; background:var(--ms-on-accent) }
  .privacy .setting:has(:disabled) { cursor:default; opacity:.65 }
  .privacy .room { position:relative; justify-content:start; min-block-size:3.25rem }
  .privacy .room input { position:absolute; inset:0; inline-size:100%; block-size:100%; margin:0; opacity:0; cursor:pointer }
  .privacy .room:has(:focus-visible) { outline:2px solid var(--ms-accent); outline-offset:-2px }
  .privacy .room .ms-icon { color:var(--ms-text-quiet); flex:none; inline-size:1.25rem }
  .privacy .room:has(:checked) .ms-icon { color:var(--ms-accent) }
  .privacy .room .state { margin-inline-start:auto; font:var(--ms-t-meta); color:var(--ms-text-quiet) }
  .privacy .room:has(:checked) .state { color:var(--ms-text); font-weight:var(--ms-w-medium) }
  .privacy .footer { background:var(--ms-surface-app); gap:.625rem }
  .privacy .footer .ms-btn--primary { flex:2 1 auto }
  @media (forced-colors:active) {
    .privacy .switch { appearance:auto }
    .privacy .switch::before { display:none }
  }
`;

/** A page of Photos: the way back, its name and its own buttons. */
export const pageTitle = (title: unknown, back: string, busy: boolean, leave: () => void, more: unknown = nothing) => html`<div class="row page-title">
  <button class="ms-btn compact back" type="button" aria-label=${back} title=${back} ?disabled=${busy} @click=${leave}>${icon(iconBack, { directional: true })}</button>
  <h3 class="grow" tabindex="-1">${title}</h3>${more}</div>`;

export const privacyButton = (name: string, busy: boolean, open: () => void) => html`<button class="ms-btn privacy-link" type="button" ?disabled=${busy} @click=${open}>${icon(mdiLockOutline)}${name}</button>`;

export function privacyForm(
  s: Privacy, d: Privacy, busy: boolean, t: (key:string, fallback:string) => string,
  change: () => void, cancel: (() => void) | null, save: (event:SubmitEvent) => void, retry: () => void,
  title: unknown = nothing,
) {
  const rooms = Object.keys(s.rooms);
  const missing = s.blocked.filter(id => !Object.hasOwn(s.rooms,id));
  const unresolved = missing.some(id => d.blocked.includes(id));
  const disableOnly = ((s.allowed && !d.allowed) || (!!s.clear && !d.clear)) && (s.allowed || !d.allowed) && (!!s.clear || !d.clear) && s.seconds === d.seconds &&
    s.blocked.length === d.blocked.length && d.blocked.every(id => s.blocked.includes(id));
  const ready = rooms.length > 0 && !unresolved;
  // Suggested when trips are first turned on, in sight before Save, until someone chooses.
  const clear = d.clear ?? (d.allowed && !s.allowed);
  return html`<form class="privacy" @submit=${(event:SubmitEvent) => {
    if (busy || !(ready || disableOnly)) { event.preventDefault(); return; }
    if (clear) d.clear = true;
    save(event);
  }}>
    ${title}
    <div class="card">
      <label class="setting"><span class="copy">${t("v4_photo_allow", "Allow photo trips")}
        <span class="ms-meta" id="tour-help">${t("v4_photo_permission", "Let the robot go to a spot and take photos there.")}</span></span>
        <input type="checkbox" class="switch" aria-label=${t("v4_photo_allow", "Allow photo trips")} aria-describedby="tour-help"
          .checked=${d.allowed} ?disabled=${busy || (!rooms.length && !s.allowed)}
          @change=${(e:Event) => { d.allowed = (e.target as HTMLInputElement).checked;
            if (!d.allowed && !ready) d.seconds = s.seconds;
            change(); }}></label>
      ${d.allowed ? html`<label class="setting">${t("v4_photo_interval", "Minutes between trips")}
        <input type="number" min="0" max="1440" step="any" inputmode="decimal" required ?disabled=${busy || !rooms.length}
          .value=${String(d.seconds / 60)} @input=${(e:Event) => {
            const input = e.target as HTMLInputElement;
            if (input.validity.valid) d.seconds = Math.round(input.valueAsNumber * 60);
            else d.seconds = s.seconds;
          }}></label>` : nothing}
      <label class="setting"><span class="copy">${t("v4_photo_clear", "Clear trip photos off the robot")}
        <span class="ms-meta" id="clear-help">${t("v4_photo_clear_detail", "The robot keeps its 40 newest trip photos, for up to 14 days. Older ones are deleted from the robot and the Matic app for good; Home Assistant removes its copies after 30 days, or sooner once its photos pass 500 MB, unless you star them.")}</span></span>
        <input type="checkbox" class="switch" aria-label=${t("v4_photo_clear", "Clear trip photos off the robot")} aria-describedby="clear-help"
          .checked=${clear} ?disabled=${busy || (!rooms.length && !s.clear)}
          @change=${(e:Event) => { d.clear = (e.target as HTMLInputElement).checked; change(); }}></label>
    </div>
    <section class="stack">
      <h3>${t("v4_photo_exclude", "No-photo rooms")}</h3>
      <p class="ms-meta">${t("v4_photo_door", "Home Assistant checks where the robot stands. The camera can still see through open doors. The Matic app has separate settings.")}</p>
      ${rooms.length ? html`<div class="card">${rooms.map((id,index) => {
        const blocked = d.blocked.includes(id);
        const state = blocked ? t("v4_privacy_blocked", "No photos") : t("v4_privacy_allowed", "Photos allowed");
        return html`<label class="setting room">
          <input type="checkbox" aria-label=${s.rooms[id]} aria-describedby=${"privacy-room-"+index}
            .checked=${blocked} ?disabled=${busy} @change=${(e:Event) => {
              d.blocked = (e.target as HTMLInputElement).checked ? [...d.blocked,id] : d.blocked.filter(r => r !== id);
              change();
            }}>
          ${icon(blocked ? mdiLockOutline : mdiLockOpenVariantOutline)}<bdi>${s.rooms[id]}</bdi>
          <span class="state" id=${"privacy-room-"+index}>${state}</span></label>`;
      })}</div>` : html`<p role="status">${t("v4_photo_no_map", "The room map is unavailable. Existing room restrictions stay in place.")}</p>
        <button type="button" class="ms-btn" ?disabled=${busy} @click=${retry}>${t("v4_retry", "Try again")}</button>`}
      ${rooms.length && missing.length ? html`<p role="status">${t("v4_photo_removed", "Some blocked rooms are missing from this map. Block their replacements before clearing the old restrictions.")}</p>
        <label class="check"><input type="checkbox" ?disabled=${busy} .checked=${!unresolved}
          @change=${(e:Event) => {
            d.blocked = (e.target as HTMLInputElement).checked ? d.blocked.filter(id => !missing.includes(id)) : [...d.blocked,...missing];
            change();
          }}>${t("v4_privacy_clear", "Remove restrictions for missing rooms when I save")}</label>` : nothing}
    </section>
    <div class="row footer">${cancel ? html`<button class="ms-btn" type="button" ?disabled=${busy} @click=${cancel}>${t("v4_photo_cancel", "Cancel")}</button>` : nothing}
      <button class="ms-btn ms-btn--primary" ?disabled=${busy || !(ready || disableOnly)}>
        ${t("v4_photo_save", "Save settings")}</button></div>
  </form>`;
}
