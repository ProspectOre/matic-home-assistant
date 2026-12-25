import { html } from "lit";
import type { MaticBackend } from "./backend";
import type { MapZoneOverlay } from "./backend-contracts";
import type { EditableZoneKind as ZoneKind } from "./backend-schema";
import type { WorkspaceIntent, WorkspaceNotice, WorkspaceState } from "./contracts";
import { circleForm, editProgress, editStyles, type CircleDraft, type CircleFormActions, type EditProgress, type Translate } from "./circle-form";
import type { MapPoint } from "./renderer-camera";
import { isFloorZone, zoneLabel, zoneNote } from "./zone-style";

export type ZoneDraft = CircleDraft<ZoneKind>;

export interface ZoneEditContext {
  readonly state: WorkspaceState;
  readonly backend: MaticBackend | null | undefined;
  readonly t: Translate;
  readonly intent: (intent: WorkspaceIntent) => void;
}

const KINDS: readonly ZoneKind[] = ["no_go", "pass_through", "carpet", "hard_floor"];
const ADDED: Readonly<Record<ZoneKind, WorkspaceNotice>> = {
  no_go: { tone: "success", key: "v4_zone_no_go_added", fallback: "No-go zone added. Tap it to remove it." },
  pass_through: { tone: "success", key: "v4_zone_pass_through_added", fallback: "Pass-through zone added. Tap it to remove it." },
  carpet: { tone: "success", key: "v4_zone_carpet_added", fallback: "Carpet zone added. To remove it, tap it and choose Carpet zone." },
  hard_floor: { tone: "success", key: "v4_zone_hard_floor_added", fallback: "Hard-floor zone added. To remove it, tap it and choose Hard-floor zone." },
};
// The same limits as zone_edits.py, which has the last word.
const RADIUS = { min: .15, max: 1 };

export const newDraft = ({ x, y }: MapPoint): ZoneDraft => ({ x, y, radius: .25, kind: "no_go" });

// Nothing was sent for any of these; the card stays open so the person can fix it.
const refusal = (code: string, t: Translate): string | null => {
  switch (code) {
    case "map_changed": return t("v4_zone_map_changed", "The map changed, so nothing was sent. Close this and tap the spot again.");
    case "zone_outside_rooms": return t("v4_zone_outside_rooms", "Tap inside a room to place a zone.");
    case "zone_limit": return t("v4_zone_limit", "This map already has as many zones as Matic Map can show.");
    case "zone_already_there": return t("v4_zone_already_there", "This spot is already in a zone of this kind.");
    case "zone_near_dock": return t("v4_zone_near_dock", "This is too close to the dock. Move it away or make it smaller, so the robot can get out and back.");
    case "zone_dock_unknown": return t("v4_zone_dock_unknown", "The robot hasn't said where it is, so nothing was sent. Try again in a minute.");
    case "zone_changed": return t("v4_zone_changed", "This zone changed since you opened it, so nothing was sent. Check the map and tap it again.");
    case "zone_unreadable": return t("v4_zone_unreadable", "The robot's zones couldn't be read, so nothing was sent. Try again in a minute.");
    case "zone_not_docked": return t("v4_zone_not_docked", "The robot has to be on its dock to add a zone.");
    case "zone_busy": return t("v4_zone_busy", "The robot is busy. Try again when it has stopped.");
    case "zone_not_sent": return t("v4_zone_not_sent", "The robot couldn't be reached, so nothing was sent. Try again in a minute.");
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
      : { tone: "warning", key: "v4_zone_unconfirmed", fallback: "The robot's map hasn't confirmed this change. Check the zones on the map before trying again." };
  }
  intent({ type: "set-notice", notice });
  return null;
};

export const addZone = (context: ZoneEditContext, { kind, x, y, radius }: ZoneDraft, mapKey: string): Promise<string | null> =>
  send(context, zonesPath(context.state), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind, x, y, radius, map_session_key: mapKey }),
  }, ADDED[kind]);

export const removeZone = (context: ZoneEditContext, { region }: MapZoneOverlay): Promise<string | null> =>
  send(context, `${zonesPath(context.state)}/${encodeURIComponent(region!)}`, { method: "DELETE" },
    { tone: "success", key: "v4_zone_removed", fallback: "Zone removed." });

/** The form that adds a zone: which kind, how wide, and what stops it. */
export const zoneForm = ({ state, t }: Pick<ZoneEditContext, "state" | "t">, draft: ZoneDraft, at: { readonly spot?: string | undefined; readonly ready: boolean }, actions: CircleFormActions<ZoneKind>) =>
  circleForm({
    state, t, draft, limits: RADIUS,
    legend: t("v4_zone_kind", "Kind of zone"),
    choices: KINDS.map((kind) => ({ value: kind, label: zoneLabel(kind, t), note: zoneNote(kind, t) })),
    confirm: t("v4_zone_add_confirm", "Add zone"),
    blocked: at.spot !== state.resources.entry?.mapSessionKey ? refusal("map_changed", t)
      : !at.ready ? state.unconfirmedStart ? t("v4_check_matic", "Waiting for the robot to answer.")
        : state.activity === "problem" ? t("v4_robot_help", "Robot needs help")
          : t("v4_reason_robot_operation_waiting", "Waiting for the robot to finish what it's doing.")
      : state.activity !== "docked" && !isFloorZone(draft.kind) ? refusal("zone_not_docked", t) : null,
    ...actions,
  });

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
