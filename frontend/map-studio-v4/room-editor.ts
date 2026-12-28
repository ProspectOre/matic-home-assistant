// The room card's edits of the robot's map: merge, split and delete. Nothing is
// sent until the last button, and then once.
import { html, nothing } from "lit";
import type { SceneModel } from "./backend-contracts";
import type { RoomDeletion, RoomMerge, RoomSplit } from "./backend-schema";
import type { WorkspaceNotice, WorkspaceState } from "./contracts";
import { editProgress, editStyles, type EditProgress, type Translate } from "./circle-form";
import { formControls } from "./form-controls";
import { formatList } from "./localize";
import type { CutLine } from "./map-inspect";
import type { MapPoint } from "./renderer-camera";
import { pointInPolygon } from "./renderer-math";
import { resolveSceneRoom } from "./spatial-identity";
import type { ZoneEdit, ZoneEditContext } from "./zone-editor";

type SceneRoom = SceneModel["metadata"]["rooms"][number];
type Ring = readonly MapPoint[];
type Unkeyed<Body> = Omit<Body, "map_session_key">;
type RoomEditBody = Unkeyed<RoomMerge> | Unkeyed<RoomSplit> | Unkeyed<RoomDeletion>;

interface SplitDraft extends EditProgress {
  readonly kind: "split";
  /** Degrees from the map's x axis. */
  readonly angle: number;
  /** Metres from the tapped spot, across the line. */
  readonly offset: number;
  readonly at: MapPoint;
  /** Null where the line misses the room. */
  readonly line: CutLine | null;
}

export type RoomDraft =
  | EditProgress & { readonly kind: "choose" | "delete" }
  | EditProgress & { readonly kind: "merge"; readonly others: readonly string[]; readonly name: string }
  | SplitDraft;

interface RoomForm {
  readonly state: WorkspaceState;
  readonly scene: SceneModel;
  readonly t: Translate;
  readonly room: SceneRoom;
  readonly at: MapPoint;
  readonly draft: RoomDraft;
  /** Why nothing can be sent now, or null. */
  readonly blocked: string | null;
  readonly change: (draft: RoomDraft) => void;
  readonly cancel: () => void;
  readonly send: (body: RoomEditBody, done: WorkspaceNotice) => void;
}

/** The longest name and the most rooms the server takes (names_view.py, room_edit_view.py). */
const MAX_NAME = 64;
const MAX_ROOMS = 16;
/** The same distance as room_edits.py, which has the last word. */
const ADJACENT_METERS = .3;
/** How far a cut reaches past the walls, so that it goes all the way through. */
const PAST_WALL = .05;

const REFUSALS: Readonly<Record<string, readonly [string, string]>> = {
  map_changed: ["v4_zone_map_changed", "The map changed, so nothing was sent. Close this and tap the spot again."],
  map_unreadable: ["v4_room_edit_unreadable", "The robot's rooms couldn't be read, so nothing was sent. Try again in a minute."],
  name_taken: ["v4_name_taken", "This name is already in use. Choose another."],
  invalid_request: ["v4_name_invalid", "Use 1 to 64 letters, numbers or symbols."],
  rooms_not_adjacent: ["v4_room_not_adjacent", "These rooms aren't next to each other, so nothing was sent. Choose rooms that touch."],
  line_not_across: ["v4_room_line_not_across", "The line doesn't cross the room. Move or turn it."],
  only_room: ["v4_room_only", "This is the only room on the map, so it can't be deleted."],
  robot_busy: ["v4_room_edit_wait", "Can't edit rooms until the robot is done and Home Assistant has recorded its clean."],
  not_sent: ["v4_zone_not_sent", "The robot couldn't be reached, so nothing was sent. Try again in a minute."],
  robot_unavailable: ["v4_zone_not_sent", "The robot couldn't be reached, so nothing was sent. Try again in a minute."],
};

/** Sends one edit, once. */
export const sendRoomEdit = async ({ state, backend }: ZoneEditContext, body: RoomMerge | RoomSplit | RoomDeletion | RoomEditBody & { readonly map_session_key: string }, done: WorkspaceNotice): Promise<ZoneEdit> => {
  try {
    await backend!.photoChange(`/api/matic_robot/rooms/${encodeURIComponent(state.selection.entryId ?? "")}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    return { notice: done };
  } catch (error) {
    const code = String((error as { code?: unknown } | null)?.code);
    return Object.hasOwn(REFUSALS, code) ? { refused: REFUSALS[code]! }
      : { notice: { tone: "warning", key: "v4_room_edit_unconfirmed", fallback: "The robot's map hasn't confirmed this change. Check the rooms on the map before trying again." } };
  }
};

const ringOf = ({ metadata: { metersPerCell, origin } }: SceneModel, room: SceneRoom): Ring =>
  room.boundary.map(([x, y]) => ({ x: (x + origin[0]) * metersPerCell, y: (y + origin[1]) * metersPerCell }));

const edges = (ring: Ring): (readonly [MapPoint, MapPoint])[] => ring.map((from, index) => [from, ring[(index + 1) % ring.length]!]);

const cornersNear = (ring: Ring, other: Ring): boolean => edges(other).some(([a, b]) => {
  const dx = b.x - a.x, dy = b.y - a.y, length = Math.max(dx * dx + dy * dy, 1e-12);
  return ring.some(({ x, y }) => {
    const along = Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / length));
    return Math.hypot(x - a.x - along * dx, y - a.y - along * dy) <= ADJACENT_METERS;
  });
});
const adjacent = (a: Ring, b: Ring): boolean => cornersNear(a, b) || cornersNear(b, a);

/** The part of a line inside the room that is nearest to the tapped spot, or null where it misses the room. */
const cut = (ring: Ring, at: MapPoint, angle: number, offset: number): CutLine | null => {
  const turn = angle * Math.PI / 180;
  const dx = Math.cos(turn), dy = Math.sin(turn);
  const x = at.x - dy * offset, y = at.y + dx * offset;
  const side = (point: MapPoint): number => dx * (point.y - y) - dy * (point.x - x);
  const walls = edges(ring).flatMap(([a, b]) => {
    const from = side(a), to = side(b);
    if (from > 0 === to > 0) return [];
    const share = from / (from - to);
    return [(a.x + share * (b.x - a.x) - x) * dx + (a.y + share * (b.y - a.y) - y) * dy];
  }).sort((a, b) => a - b);
  const boundary = ring.map((point) => [point.x, point.y] as const);
  let best: readonly [number, number] | null = null;
  const away = ([from, to]: readonly [number, number]): number => Math.max(from, -to, 0);
  for (let index = 1; index < walls.length; index += 1) {
    const span = [walls[index - 1]!, walls[index]!] as const;
    const middle = (span[0] + span[1]) / 2;
    if (pointInPolygon(x + middle * dx, y + middle * dy, boundary) && (!best || away(span) < away(best))) best = span;
  }
  if (!best) return null;
  const on = (along: number): MapPoint => ({ x: x + along * dx, y: y + along * dy });
  return { ...on((best[0] + best[1]) / 2), start: on(best[0] - PAST_WALL), end: on(best[1] + PAST_WALL) };
};

const ANGLE_STEP = 5;
/** A cut through the tapped spot where the room is narrowest, as at a doorway or an opening. */
const newSplit = (ring: Ring, at: MapPoint): SplitDraft => {
  let angle = 0, line = cut(ring, at, 0, 0);
  const length = (candidate: CutLine | null): number => candidate
    ? Math.hypot(candidate.end.x - candidate.start.x, candidate.end.y - candidate.start.y) : Infinity;
  for (let next = ANGLE_STEP; next < 180; next += ANGLE_STEP) {
    const candidate = cut(ring, at, next, 0);
    // The slack keeps a straight cut over one that is a hair shorter.
    if (length(candidate) < length(line) - .01) [angle, line] = [next, candidate];
  }
  return { kind: "split", at, angle, offset: 0, line };
};

/** How far the line can move either way before it leaves the room, in metres. */
const reach = (ring: Ring, { at, angle }: SplitDraft): readonly [number, number] => {
  const turn = angle * Math.PI / 180;
  const across = ring.map(({ x, y }) => Math.cos(turn) * (y - at.y) - Math.sin(turn) * (x - at.x));
  return [Math.min(...across), Math.max(...across)];
};

const roomKeyOf = (state: WorkspaceState, room: SceneRoom): string | null => {
  const identity = resolveSceneRoom(room, state.resources.plans.value?.rooms ?? []);
  return identity.status === "resolved" ? identity.roomId : null;
};

/** The saved plans that clean any of these rooms. */
const planNames = (state: WorkspaceState, ids: readonly (string | null)[]): string[] =>
  (state.resources.plans.value?.plans ?? []).filter(({ rooms }) => rooms.some(({ roomId }) => ids.includes(roomId))).map(({ name }) => name);

const styles = html`${editStyles}<style>
  ${formControls}
  .zone-edit input[type="checkbox"] { flex: none; inline-size: 1.25rem; block-size: 1.25rem; margin: 0; }
  .zone-edit legend { padding: 0; }
  .zone-edit label.ms-field { display: grid; gap: var(--ms-space-1); align-items: stretch; }
</style>`;

const actions = ({ t, cancel, draft }: RoomForm, confirm: string, blocked: boolean, send: () => void, danger = false) => html`<div class="inspect-actions">
  <button class="ms-btn ms-btn--primary ${danger ? "ms-btn--danger" : ""}" type="button" ?disabled=${draft.busy || blocked} @click=${send}>${confirm}</button>
  <button class="ms-btn ms-btn--secondary" type="button" ?disabled=${draft.busy} @click=${cancel}>${t("v4_cancel", "Cancel")}</button>
</div>`;

/** What the edit is for the saved plans, then how it stands. */
const outcome = ({ state, t, draft, blocked }: RoomForm, rooms: readonly (string | null)[]) => {
  const plans = planNames(state, rooms);
  return html`${plans.length ? html`<p class="note">${t("v4_room_edit_plans", "Used in {plans}. Check these plans afterwards.", { plans: formatList(state.locale, plans) })}</p>` : nothing}
    ${editProgress({ ...draft, problem: draft.busy ? undefined : draft.problem ?? blocked ?? undefined }, t)}`;
};

const chooseForm = (form: RoomForm) => {
  const { t, room, scene, at, change, cancel } = form;
  const choice = (label: string, draft: RoomDraft) => html`<button class="ms-btn ms-btn--secondary" type="button" @click=${() => change(draft)}>${label}</button>`;
  return html`<p class="note">${t("v4_room_edit_note", "Changes the rooms on the robot's map, which the Matic app shows too.")}</p>
    <div class="inspect-actions">
      ${choice(t("v4_room_merge", "Merge with another room"), { kind: "merge", others: [], name: room.name })}
      ${choice(t("v4_room_split", "Split room"), newSplit(ringOf(scene, room), at))}
      ${choice(t("v4_room_delete", "Delete room"), { kind: "delete" })}
      <button class="ms-btn ms-btn--secondary" type="button" @click=${cancel}>${t("v4_cancel", "Cancel")}</button>
    </div>`;
};

const mergeForm = (form: RoomForm, draft: Extract<RoomDraft, { kind: "merge" }>) => {
  const { state, scene, t, room, blocked, change, send } = form;
  // Rooms next to the ones chosen join the list, so three in a row can be merged.
  const all = scene.metadata.rooms.filter((other) => other !== room && roomKeyOf(state, other));
  const chosen = all.filter(({ id }) => draft.others.includes(id));
  const group = [room, ...chosen];
  const rings = group.map((member) => ringOf(scene, member));
  const offered = all.filter((other) => chosen.includes(other) || rings.some((ring) => adjacent(ring, ringOf(scene, other))));
  const joined = (ids: readonly string[]): string[] => {
    // A room left with nothing chosen beside it goes too.
    const kept = [room];
    for (let index = 0; index < kept.length; index += 1) {
      const ring = ringOf(scene, kept[index]!);
      kept.push(...all.filter((other) => ids.includes(other.id) && !kept.includes(other) && adjacent(ring, ringOf(scene, other))));
    }
    return kept.slice(1).map(({ id }) => id);
  };
  const toggle = (id: string, on: boolean): void => {
    change({ kind: "merge", name: draft.name, others: joined(on ? [...draft.others, id] : draft.others.filter((other) => other !== id)) });
  };
  if (!offered.length) return html`<p role="alert">${t("v4_room_no_neighbour", "No other room touches this one, so there is nothing to merge it with.")}</p>
    <div class="inspect-actions"><button class="ms-btn ms-btn--secondary" type="button" @click=${form.cancel}>${t("v4_cancel", "Cancel")}</button></div>`;
  const ids = group.map((member) => roomKeyOf(state, member)!);
  const name = draft.name.trim();
  return html`<fieldset ?disabled=${draft.busy}>
      <legend>${t("v4_room_merge_with", "Merge {room} with", { room: room.name })}</legend>
      <div class="choices">${offered.map((other) => html`<label><input type="checkbox" .checked=${chosen.includes(other)}
        ?disabled=${!chosen.includes(other) && group.length >= MAX_ROOMS}
        @change=${(event: Event) => toggle(other.id, (event.currentTarget as HTMLInputElement).checked)}><span>${other.name}</span></label>`)}</div>
    </fieldset>
    <label class="ms-field"><span>${t("v4_room_merged_name", "Name of the merged room")}</span>
      <input type="text" maxlength=${MAX_NAME} autocomplete="off" dir="auto" .value=${draft.name} ?disabled=${draft.busy}
        @input=${(event: Event) => change({ kind: "merge", others: draft.others, name: (event.currentTarget as HTMLInputElement).value })}></label>
    <p class="note">${t("v4_room_merge_undo", "To undo this, split the room again. Plans and history follow the room whose name you keep.")}</p>
    ${outcome(form, chosen.length ? ids : [])}
    ${actions(form, t("v4_room_merge_confirm", "Merge rooms"), !!blocked || !chosen.length || !name, () => send({ action: "merge", rooms: ids, name },
      { tone: "success", key: "v4_room_merged", fallback: "Rooms merged into {room}.", placeholders: { room: name } }))}`;
};

const splitForm = (form: RoomForm, draft: SplitDraft) => {
  const { state, scene, t, room, blocked, change, send } = form;
  const ring = ringOf(scene, room);
  const place = (at: MapPoint, angle: number, offset: number): void => change({ kind: "split", at, angle, offset, line: cut(ring, at, angle, offset) });
  // The line turns about where it was moved to.
  const radians = draft.angle * Math.PI / 180;
  const pivot = { x: draft.at.x - Math.sin(radians) * draft.offset, y: draft.at.y + Math.cos(radians) * draft.offset };
  const [least, most] = reach(ring, draft);
  const degrees = new Intl.NumberFormat(state.locale, { style: "unit", unit: "degree", unitDisplay: "narrow" }).format(draft.angle);
  const distance = new Intl.NumberFormat(state.locale, { style: "unit", unit: state.imperial ? "foot" : "meter", maximumFractionDigits: 1 })
    .format(state.imperial ? draft.offset / .3048 : draft.offset);
  const slider = (label: string, value: number, shown: string, min: number, max: number, step: number, input: (value: number) => void) => html`<label class="zone-size">
    <span>${label}</span><span aria-hidden="true">${shown}</span>
    <input type="range" min=${min} max=${max} step=${step} .value=${String(value)} aria-valuetext=${shown} ?disabled=${draft.busy}
      @input=${(event: Event) => input(Number((event.currentTarget as HTMLInputElement).value))}></label>`;
  const { line } = draft;
  return html`<p>${t("v4_room_split_note", "The room is cut along the line on the map. To undo this, merge the two parts.")}</p>
    ${slider(t("v4_room_split_turn", "Turn the line"), draft.angle, degrees, 0, 180 - ANGLE_STEP, ANGLE_STEP, (angle) => place(pivot, angle, 0))}
    ${slider(t("v4_room_split_move", "Move the line"), draft.offset, distance, Math.ceil(least * 20) / 20, Math.floor(most * 20) / 20, .05, (offset) => place(draft.at, draft.angle, offset))}
    ${outcome({ ...form, blocked: blocked ?? (line ? null : t(...REFUSALS.line_not_across!)) }, [roomKeyOf(state, room)])}
    ${actions(form, t("v4_room_split", "Split room"), !!blocked || !line, () => send(
      { action: "split", room: roomKeyOf(state, room)!, start: line!.start, end: line!.end },
      { tone: "success", key: "v4_room_split_done", fallback: "Room split in two. Check both names in Robot settings." }))}`;
};

const deleteForm = (form: RoomForm) => {
  const { state, t, room, blocked, send } = form;
  const roomId = roomKeyOf(state, room);
  return html`<p>${t("v4_room_delete_question", "Delete {room}? This takes it off the robot's map, and Home Assistant can't undo it.", { room: room.name })}</p>
    ${outcome(form, [roomId])}
    ${actions(form, t("v4_room_delete", "Delete room"), !!blocked, () => send({ action: "delete", room: roomId! },
      { tone: "success", key: "v4_room_deleted", fallback: "{room} deleted from the map.", placeholders: { room: room.name } }), true)}`;
};

/** The room card's form: which edit, then what it needs. */
export const roomForm = (form: RoomForm) => {
  const { draft } = form;
  return html`${styles}<div class="zone-edit">${draft.kind === "merge" ? mergeForm(form, draft)
    : draft.kind === "split" ? splitForm(form, draft) : draft.kind === "delete" ? deleteForm(form) : chooseForm(form)}</div>`;
};
