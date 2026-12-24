// Places a circle where the map was tapped. Its caller names the choices, checks
// whether it may go ahead and does the work; the map draws the draft meanwhile.
import { html, nothing } from "lit";
import type { WorkspaceNotice, WorkspaceState } from "./contracts";
import type { MapPoint } from "./renderer-camera";

export type Translate = (key: string, fallback: string, placeholders?: WorkspaceNotice["placeholders"]) => string;

/** Where an edit stands: being sent, or refused for the reason shown in the card. */
export interface EditProgress {
  readonly busy?: boolean;
  readonly problem?: string | undefined;
}

/** A circle on the map, in the metres of room outlines, and the choice made for it. */
export interface CircleDraft<Kind extends string = string> extends MapPoint, EditProgress {
  readonly radius: number;
  readonly kind: Kind;
}

export interface CircleFormActions<Kind extends string> {
  readonly change: (draft: CircleDraft<Kind>) => void;
  readonly add: () => void;
  readonly cancel: () => void;
}

interface CircleForm<Kind extends string> extends CircleFormActions<Kind> {
  readonly state: WorkspaceState;
  readonly t: Translate;
  readonly draft: CircleDraft<Kind>;
  /** The radius the server accepts, in metres. */
  readonly limits: { readonly min: number; readonly max: number };
  readonly legend: string;
  readonly choices: readonly { readonly value: Kind; readonly label: string; readonly note: string }[];
  readonly confirm: string;
  /** Why it can't go ahead now, or null. */
  readonly blocked: string | null;
}

/** The look of a card's form or question. */
export const editStyles = html`<style>
  .zone-edit { display: grid; gap: var(--ms-space-2); margin-block-start: var(--ms-space-2); }
  .zone-edit p { margin: 0; }
  .zone-edit [role="alert"] { color: color-mix(in srgb, var(--ms-danger) 82%, var(--ms-text)); }
  .zone-edit [role="status"]:empty { position: absolute; }
  .zone-edit .inspect-actions { margin: 0; }
  .zone-edit fieldset { display: grid; gap: var(--ms-space-1); margin: 0; padding: 0; border: 0; }
  .zone-edit label { display: flex; gap: var(--ms-space-2); align-items: center; min-block-size: var(--ms-control); cursor: pointer; }
  .zone-edit .choices { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, max(7rem, 40%)), 1fr)); gap: 0 var(--ms-space-3); }
  .zone-edit .note { color: var(--ms-text-quiet); }
  .zone-edit input { accent-color: var(--ms-resolved-indicator, var(--ms-accent)); }
  .zone-edit input[type="radio"] { flex: none; inline-size: 1.25rem; block-size: 1.25rem; margin: 0; }
  .zone-edit .zone-size { display: grid; grid-template-columns: 1fr auto; gap: 0; }
  .zone-edit input[type="range"] { grid-column: 1 / -1; inline-size: 100%; min-block-size: var(--ms-control); margin: 0; touch-action: pan-y; }
  .zone-edit input:focus-visible { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: 2px; }
</style>`;

/** What an edit is waiting for, or why it was refused. */
export const editProgress = ({ busy, problem }: EditProgress, t: Translate) => html`
  <p role="status">${busy ? t("v4_zone_sending", "Waiting for the robot's map to show it…") : nothing}</p>
  ${problem ? html`<p role="alert">${problem}</p>` : nothing}`;

export const circleForm = <Kind extends string>({ state, t, draft, limits, legend, choices, confirm, blocked, change, add, cancel }: CircleForm<Kind>) => {
  const { busy = false, kind, radius } = draft;
  const note = choices.find(({ value }) => value === kind)?.note;
  const metres = radius * 2;
  const width = new Intl.NumberFormat(state.locale, { style: "unit", unit: state.imperial ? "foot" : "meter", maximumFractionDigits: 1 })
    .format(state.imperial ? metres / .3048 : metres);
  // A change clears the last refusal.
  const edit = (next: { readonly kind?: Kind; readonly radius?: number }) => change({ x: draft.x, y: draft.y, radius, kind, ...next });
  return html`${editStyles}<div class="zone-edit">
    <fieldset ?disabled=${busy}>
      <legend class="ms-sr-only">${legend}</legend>
      <div class="choices">${choices.map(({ value, label }) => html`<label><input type="radio" name="circle-kind" value=${value} .checked=${value === kind}
        aria-describedby=${value === kind ? "circle-note" : nothing} @change=${() => edit({ kind: value })}><span>${label}</span></label>`)}</div>
      <p class="note" id="circle-note">${note}</p>
    </fieldset>
    <label class="zone-size"><span>${t("v4_zone_width", "Width")}</span><span data-zone-width aria-hidden="true">${width}</span>
      <input type="range" min=${limits.min * 2} max=${limits.max * 2} step="0.1" .value=${String(metres)} aria-valuetext=${width}
        ?disabled=${busy} @input=${(event: Event) => edit({ radius: Number((event.currentTarget as HTMLInputElement).value) / 2 })}></label>
    ${editProgress({ busy, problem: busy ? undefined : draft.problem ?? blocked ?? undefined }, t)}
    <div class="inspect-actions">
      <button class="ms-btn ms-btn--primary" type="button" ?disabled=${busy || !!blocked} @click=${add}>${confirm}</button>
      <button class="ms-btn ms-btn--secondary" type="button" ?disabled=${busy} @click=${cancel}>${t("v4_cancel", "Cancel")}</button>
    </div>
  </div>`;
};
