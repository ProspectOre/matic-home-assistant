import { html, nothing } from "lit";
import type { MaticBackend } from "./backend";
import type { MapZoneOverlay } from "./backend-contracts";
import type { WorkspaceIntent, WorkspaceNotice, WorkspaceState } from "./contracts";
import type { MapPoint } from "./renderer-camera";
import { zoneLabel, zoneNote } from "./zone-style";

type Translate = (key: string, fallback: string, placeholders?: WorkspaceNotice["placeholders"]) => string;
type Kind = "no_go" | "pass_through";

/** Where an edit stands: being sent, or refused for the reason shown in the card. */
interface EditProgress {
  readonly busy?: boolean;
  readonly problem?: string | undefined;
}

/** A circle on the map, in metres, that the marker draws while its card is open. */
export interface ZoneDraft extends MapPoint, EditProgress {
  readonly radius: number;
  readonly kind: Kind;
}

export interface ZoneEditContext {
  readonly state: WorkspaceState;
  readonly backend: MaticBackend | null | undefined;
  readonly t: Translate;
  readonly intent: (intent: WorkspaceIntent) => void;
}

const KINDS: readonly Kind[] = ["no_go", "pass_through"];
// The same limits as zone_edits.py, which has the last word.
const RADIUS = { min: .15, max: 1, initial: .25 };

export const newDraft = ({ x, y }: MapPoint): ZoneDraft => ({ x, y, radius: RADIUS.initial, kind: "no_go" });

// Nothing was sent for any of these; the card stays open so the person can fix it.
const refusal = (code: string, t: Translate): string | null => {
  switch (code) {
    case "map_changed": return t("v4_zone_map_changed", "The map changed, so nothing was sent. Close this and tap the spot again.");
    case "zone_outside_rooms": return t("v4_zone_outside_rooms", "Tap inside a room to place a zone.");
    case "zone_limit": return t("v4_zone_limit", "This map already has as many zones as Matic Map can show.");
    case "zone_already_there": return t("v4_zone_already_there", "This spot is already in a zone of this kind.");
    case "zone_near_dock": return t("v4_zone_near_dock", "This is too close to the dock. Move it away or make it smaller, so the robot can get out and back.");
    case "zone_dock_unknown": return t("v4_zone_dock_unknown", "The robot hasn’t said where it is, so nothing was sent. Try again in a minute.");
    case "zone_changed": return t("v4_zone_changed", "This zone changed since you opened it, so nothing was sent. Check the map and tap it again.");
    case "zone_unreadable": return t("v4_zone_unreadable", "The robot’s zones couldn’t be read, so nothing was sent. Try again in a minute.");
    case "zone_not_docked": return t("v4_zone_not_docked", "The robot has to be on its dock to add a zone.");
    case "zone_busy": return t("v4_zone_busy", "The robot is busy. Try again when it has stopped.");
    case "zone_not_sent": return t("v4_zone_not_sent", "The robot couldn’t be reached, so nothing was sent. Try again in a minute.");
    default: return null;
  }
};

const zonesPath = (state: WorkspaceState): string =>
  `/api/matic_robot/zones/${encodeURIComponent(state.selection.entryId ?? "")}`;

/**
 * Sends one edit. Returns a refusal to show in the card, or null once the edit
 * was sent; its outcome is a notice, since the card closes when the map changes.
 */
const send = async ({ backend, t, intent }: ZoneEditContext, path: string, init: RequestInit, done: WorkspaceNotice): Promise<string | null> => {
  let notice = done;
  try {
    await backend!.photoChange(path, init);
  } catch (error) {
    const code = String((error as { code?: unknown } | null)?.code);
    const refused = refusal(code, t);
    if (refused) return refused;
    notice = code === "zone_other_areas_changed"
      ? { tone: "warning", key: "v4_zone_others_changed", fallback: "The change was made, but another zone changed too. Check every zone on the map." }
      : { tone: "warning", key: "v4_zone_unconfirmed", fallback: "The robot’s map hasn’t confirmed this change. Check the zones on the map before trying again." };
  }
  intent({ type: "set-notice", notice });
  return null;
};

export const addZone = (context: ZoneEditContext, { kind, x, y, radius }: ZoneDraft, mapKey: string): Promise<string | null> =>
  send(context, zonesPath(context.state), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind, x, y, radius, map_session_key: mapKey }),
  }, kind === "no_go"
    ? { tone: "success", key: "v4_zone_no_go_added", fallback: "No-go zone added." }
    : { tone: "success", key: "v4_zone_pass_through_added", fallback: "Pass-through zone added." });

export const removeZone = (context: ZoneEditContext, { region }: MapZoneOverlay): Promise<string | null> =>
  send(context, `${zonesPath(context.state)}/${encodeURIComponent(region!)}`, { method: "DELETE" },
    { tone: "success", key: "v4_zone_removed", fallback: "Zone removed." });

const styles = html`<style>
  .zone-edit { display: grid; gap: var(--ms-space-2); margin-block-start: var(--ms-space-2); }
  .zone-edit p { margin: 0; }
  .zone-edit [role="status"]:empty { position: absolute; }
  .zone-edit .inspect-actions { margin: 0; }
  .zone-edit fieldset { display: grid; gap: var(--ms-space-1); margin: 0; padding: 0; border: 0; }
  .zone-edit label { display: flex; gap: var(--ms-space-2); align-items: center; min-block-size: var(--ms-control); cursor: pointer; }
  .zone-edit label small { display: block; color: var(--ms-text-quiet); font: var(--ms-t-meta); }
  .zone-edit input { accent-color: var(--ms-resolved-indicator, var(--ms-accent)); }
  .zone-edit input[type="radio"] { flex: none; inline-size: 1.25rem; block-size: 1.25rem; margin: 0; }
  .zone-edit .zone-size { display: grid; grid-template-columns: 1fr auto; gap: 0; }
  .zone-edit input[type="range"] { grid-column: 1 / -1; inline-size: 100%; min-block-size: var(--ms-control); margin: 0; touch-action: pan-y; }
  .zone-edit input:focus-visible { outline: 2px solid var(--ms-resolved-indicator, var(--ms-accent)); outline-offset: 2px; }
</style>`;

const progress = ({ busy, problem }: EditProgress, t: Translate) => html`
  <p role="status">${busy ? t("v4_zone_sending", "Waiting for the robot’s map to show it…") : nothing}</p>
  ${problem ? html`<p role="alert">${problem}</p>` : nothing}`;

/** The add form: which kind, how wide, and what stops it. */
export const zoneForm = ({ state, t }: Pick<ZoneEditContext, "state" | "t">, draft: ZoneDraft, current: boolean, actions: {
  readonly change: (draft: ZoneDraft) => void;
  readonly add: () => void;
  readonly cancel: () => void;
}) => {
  const { busy = false, kind, radius } = draft;
  const metres = radius * 2;
  const width = new Intl.NumberFormat(state.locale, { style: "unit", unit: state.imperial ? "foot" : "meter", maximumFractionDigits: 1 })
    .format(state.imperial ? metres / .3048 : metres);
  const blocked = !current ? refusal("map_changed", t) : state.activity !== "docked" ? refusal("zone_not_docked", t) : null;
  const edit = (change: Partial<ZoneDraft>) => actions.change({ x: draft.x, y: draft.y, radius, kind, ...change });
  return html`${styles}<div class="zone-edit">
    <fieldset ?disabled=${busy}>
      <legend class="ms-sr-only">${t("v4_zone_kind", "Kind of zone")}</legend>
      ${KINDS.map((option) => html`<label><input type="radio" name="zone-kind" value=${option} .checked=${option === kind}
        @change=${() => edit({ kind: option })}><span>${zoneLabel(option, t)}<small>${zoneNote(option, t)}</small></span></label>`)}
    </fieldset>
    <label class="zone-size"><span>${t("v4_zone_width", "Width")}</span><span data-zone-width aria-hidden="true">${width}</span>
      <input type="range" min=${RADIUS.min * 2} max=${RADIUS.max * 2} step="0.1" .value=${String(metres)} aria-valuetext=${width}
        ?disabled=${busy} @input=${(event: Event) => edit({ radius: Number((event.currentTarget as HTMLInputElement).value) / 2 })}></label>
    ${progress({ busy, problem: busy ? undefined : draft.problem ?? blocked ?? undefined }, t)}
    <div class="inspect-actions">
      <button class="ms-btn ms-btn--primary" type="button" ?disabled=${busy || !!blocked} @click=${actions.add}>${t("v4_zone_add_confirm", "Add zone")}</button>
      <button class="ms-btn ms-btn--secondary" type="button" ?disabled=${busy} @click=${actions.cancel}>${t("v4_cancel", "Cancel")}</button>
    </div>
  </div>`;
};

/** The question asked before a zone is removed. */
export const removalQuestion = (t: Translate, kind: MapZoneOverlay["kind"], state: EditProgress, actions: {
  readonly remove: () => void;
  readonly cancel: () => void;
}) => html`${styles}<div class="zone-edit">
  <p>${kind === "no_go"
    ? t("v4_zone_remove_no_go", "Remove this no-go zone? The robot will be able to drive and clean here.")
    : t("v4_zone_remove_pass_through", "Remove this pass-through zone? The robot will clean here.")}</p>
  ${progress(state, t)}
  <div class="inspect-actions">
    <button class="ms-btn ms-btn--primary ms-btn--danger" type="button" ?disabled=${state.busy} @click=${actions.remove}>${t("v4_zone_remove_confirm", "Remove zone")}</button>
    <button class="ms-btn ms-btn--secondary" type="button" ?disabled=${state.busy} @click=${actions.cancel}>${t("v4_cancel", "Cancel")}</button>
  </div>
</div>`;
