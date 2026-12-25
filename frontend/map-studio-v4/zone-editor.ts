import { html } from "lit";
import type { MaticBackend } from "./backend";
import type { AreaCircle, MapZoneOverlay } from "./backend-contracts";
import type { EditableZoneKind as ZoneKind, MapZoneSave } from "./backend-schema";
import type { WorkspaceNotice, WorkspaceState } from "./contracts";
import type { ZoneTask } from "./zone-style";
import { editProgress, editStyles, type EditProgress, type Translate } from "./circle-form";

export interface ZoneEditContext {
  readonly state: WorkspaceState;
  readonly backend: MaticBackend | null | undefined;
}

/** Why nothing was sent, as a translation key and its English text; or what the robot's map shows now. */
export type ZoneEdit = { readonly refused: readonly [string, string] } | { readonly notice: WorkspaceNotice };

export const ZONE_KINDS: readonly ZoneKind[] = ["no_go", "pass_through", "carpet", "hard_floor"];
const ADDED: Readonly<Record<ZoneKind, WorkspaceNotice>> = {
  no_go: { tone: "success", key: "v4_zone_no_go_added", fallback: "No-go zone added. Tap it to remove it." },
  pass_through: { tone: "success", key: "v4_zone_pass_through_added", fallback: "Pass-through zone added. Tap it to remove it." },
  carpet: { tone: "success", key: "v4_zone_carpet_added", fallback: "Carpet zone added. To remove it, tap it and choose Carpet zone." },
  hard_floor: { tone: "success", key: "v4_zone_hard_floor_added", fallback: "Hard-floor zone added. To remove it, tap it and choose Hard-floor zone." },
};
// Nothing was sent for any of these, so the drawing or card stays open to be fixed.
const REFUSALS: Readonly<Record<string, readonly [string, string]>> = {
  map_changed: ["v4_zone_map_changed", "The map changed, so nothing was sent. Close this and tap the spot again."],
  zone_outside_rooms: ["v4_zone_outside_rooms", "Draw the zone inside a room."],
  zone_in_pieces: ["v4_zone_in_pieces", "Draw the zone in one piece. Its parts don't join up."],
  zone_limit: ["v4_zone_limit", "This map already has as many zones as Matic Map can show."],
  zone_already_there: ["v4_zone_already_there", "All of this is already in a zone of this kind."],
  zone_near_dock: ["v4_zone_near_dock", "This is too close to the dock. Leave more room there, so the robot can get out and back."],
  zone_dock_unknown: ["v4_zone_dock_unknown", "The robot hasn't said where it is, so nothing was sent. Try again in a minute."],
  zone_changed: ["v4_zone_changed", "This zone changed since you opened it, so nothing was sent. Check the map and tap it again."],
  zone_unreadable: ["v4_zone_unreadable", "The robot's zones couldn't be read, so nothing was sent. Try again in a minute."],
  zone_not_docked: ["v4_zone_not_docked", "The robot has to be on its dock to add a zone."],
  zone_busy: ["v4_zone_busy", "The robot is busy. Try again when it has stopped."],
  zone_not_sent: ["v4_zone_not_sent", "The robot couldn't be reached, so nothing was sent. Try again in a minute."],
};
export const refusal = (code: string): readonly [string, string] | undefined => Object.hasOwn(REFUSALS, code) ? REFUSALS[code] : undefined;

const zonesPath = (state: WorkspaceState): string =>
  `/api/matic_robot/zones/${encodeURIComponent(state.selection.entryId ?? "")}`;

/** Sends one edit, once. */
const send = async ({ backend }: ZoneEditContext, path: string, init: RequestInit, done: WorkspaceNotice): Promise<ZoneEdit> => {
  try {
    const saved = await backend!.photoChange(path, init) as { as_drawn?: unknown } | null;
    return { notice: saved?.as_drawn === false
      ? { tone: "warning", key: "v4_zone_shape_differs", fallback: "The robot saved this zone in a different shape from your drawing. The map shows the zone it saved." } : done };
  } catch (error) {
    const code = String((error as { code?: unknown } | null)?.code);
    const refused = refusal(code);
    if (refused) return { refused };
    return { notice: code === "zone_other_areas_changed"
      ? { tone: "warning", key: "v4_zone_others_changed", fallback: "The change was made, but another zone changed too. Check every zone on the map." }
      : { tone: "warning", key: "v4_zone_unconfirmed", fallback: "The robot's map hasn't confirmed this change. Check the zones on the map before trying again." } };
  }
};

/** Makes the drawn circles one zone. */
export const addZone = (context: ZoneEditContext, { kind, mapKey }: ZoneTask, circles: readonly AreaCircle[]): Promise<ZoneEdit> => {
  const body: MapZoneSave = { kind, circles: circles.map(({ x, y, radius }) => ({ x, y, radius })), map_session_key: mapKey };
  return send(context, zonesPath(context.state), {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }, ADDED[kind]);
};

export const removeZone = (context: ZoneEditContext, { region }: MapZoneOverlay): Promise<ZoneEdit> =>
  send(context, `${zonesPath(context.state)}/${encodeURIComponent(region!)}`, { method: "DELETE" },
    { tone: "success", key: "v4_zone_removed", fallback: "Zone removed." });

/** The question asked before a zone is removed. */
export const removalQuestion = (t: Translate, kind: MapZoneOverlay["kind"], state: EditProgress, actions: {
  readonly remove: () => void;
  readonly cancel: () => void;
}) => html`${editStyles}<div class="zone-edit">
  <p>${kind === "no_go"
    ? t("v4_zone_remove_no_go", "Remove this no-go zone? The robot will be able to drive and clean here.")
    : kind === "pass_through"
      ? t("v4_zone_remove_pass_through", "Remove this pass-through zone? The robot will clean here.")
      : t("v4_zone_remove_floor", "Remove this zone? The robot will decide for itself what the floor is here.")}</p>
  ${editProgress(state, t)}
  <div class="inspect-actions">
    <button class="ms-btn ms-btn--primary ms-btn--danger" type="button" ?disabled=${state.busy} @click=${actions.remove}>${t("v4_zone_remove_confirm", "Remove zone")}</button>
    <button class="ms-btn ms-btn--secondary" type="button" ?disabled=${state.busy} @click=${actions.cancel}>${t("v4_cancel", "Cancel")}</button>
  </div>
</div>`;
