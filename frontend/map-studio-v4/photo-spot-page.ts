import { mdiPlus, mdiRotateLeft, mdiRotateRight } from "@mdi/js";
import { html, nothing, type TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import { icon, iconChevronDown, iconClose } from "./icons";
import { MAX_CHECK_PHOTOS, type GalleryViewpoint } from "./photo-gallery-data";
import type { Stop } from "./tour-camera";

type Translate = (key: string, fallback: string, values?: Record<string, string | number>) => string;

/** One press of Turn left or Turn right. */
const TURN = Math.PI / 12;

/** The question an AI task answers about each photo. Never saved. */
export interface PhotoQuestion {
  task: string;
  text: string;
  consent: boolean;
}

/** The spots of the trip being built, and what each control on their page does. */
export interface SpotPage {
  readonly stops: readonly Stop[];
  /** The spot a map tap moves; null while the next tap adds one. */
  readonly selected: Stop | null;
  readonly count: number;
  readonly busy: boolean;
  /** False while the robot's map can't be tapped. */
  readonly mapped: boolean;
  readonly name: (stop: Stop) => string;
  /** A saved trip may name only a room, from before a trip was made of spots. */
  readonly placed: (stop: Stop) => boolean;
  readonly rooms: readonly (readonly [id: string, name: string])[];
  readonly saved: readonly GalleryViewpoint[];
  readonly tasks: Readonly<Record<string, string>>;
  readonly question: PhotoQuestion;
  readonly select: (stop: Stop | null) => void;
  readonly remove: (stop: Stop) => void;
  readonly move: (stop: Stop, by: 1 | -1) => void;
  readonly turn: (angle: number) => void;
  readonly pick: (choice: { readonly room: string } | { readonly viewpoint: string }) => void;
  readonly look: (count: number) => void;
  readonly ask: (change: Partial<PhotoQuestion>) => void;
}

/** What to do next, one step at a time. */
const hint = (t: Translate, page: SpotPage): string => {
  if (!page.mapped) return t("v4_route_map", "The robot's map is unavailable. Try again shortly.");
  if (page.selected) return page.placed(page.selected)
    ? t("v4_spot_aim", "Drag the arrow to point the camera. Tap the map to move the spot.")
    : t("v4_spot_choose", "Tap the map to choose the exact spot in this room.");
  return page.stops.length ? t("v4_spot_next", "Tap the map where the robot should go next.")
    : t("v4_spot_first", "Tap the map where the robot should go.");
};

/** Rooms and saved spots by name, for a spot chosen without the map. */
const picker = (t: Translate, page: SpotPage) => html`<select class="ms-select pick" aria-label=${t("v4_spot_pick", "Or choose a room")} ?disabled=${page.busy || !page.mapped}
  @change=${(event: Event) => {
    const select = event.target as HTMLSelectElement;
    const id = select.value.slice(2);
    if (id) page.pick(select.value.startsWith("r:") ? { room: id } : { viewpoint: id });
    select.selectedIndex = 0;
  }}>
  <option value="">${t("v4_spot_pick", "Or choose a room")}</option>
  ${page.saved.length ? html`<optgroup label=${t("v4_photo_rooms", "Rooms")}>${rooms(page)}</optgroup>
    <optgroup label=${t("v4_photo_views", "Saved spots")}>${page.saved.map(({ id, name }) => html`<option value=${"v:" + id}>${name}</option>`)}</optgroup>` : rooms(page)}
</select>`;

const rooms = (page: SpotPage) => page.rooms.map(([id, name]) => html`<option value=${"r:" + id}>${name}</option>`);

const angle = (t: Translate, page: SpotPage) => html`<div class="angle" role="group" aria-label=${t("v4_camera_direction", "Camera angle")}>
  ${([[mdiRotateLeft, t("v4_viewpoint_turn_left", "Turn left"), TURN], [mdiRotateRight, t("v4_viewpoint_turn_right", "Turn right"), -TURN]] as const).map(([path, label, by]) =>
    html`<button type="button" class="ms-btn ms-btn--secondary" ?disabled=${page.busy} @click=${() => page.turn(by)}>${icon(path)}${label}</button>`)}</div>`;

const spots = (t: Translate, page: SpotPage) => html`<ol class="spots" aria-label=${t("v4_live_stops", "Spots")}>${page.stops.map((stop, index) => {
  const active = stop === page.selected, name = page.name(stop);
  return html`<li class=${active ? "active" : ""}>
    <div class="spot"><button type="button" class="ms-btn choose" aria-pressed=${String(active)} ?disabled=${page.busy} @click=${() => page.select(stop)}>
      ${page.stops.length > 1 ? html`<span class="number" aria-hidden="true">${index + 1}</span><span class="ms-sr-only">${index + 1}.</span>` : nothing}<bdi>${name}</bdi>
      ${(stop.look_around ?? 1) > 1 ? html`<span class="ms-meta">${t("v4_photo_multiple", "{count} photos", { count: stop.look_around! })}</span>` : nothing}</button>
      <button type="button" class="ms-btn compact" aria-label=${t("v4_photo_remove", "Remove spot {number}", { number: index + 1 })} ?disabled=${page.busy} @click=${() => page.remove(stop)}>${icon(iconClose)}</button></div>
    ${active && page.placed(stop) ? angle(t, page) : nothing}
  </li>`;
})}</ol>`;

/** Turning in place, the visiting order and the AI question: nothing a first photo needs. */
const more = (t: Translate, page: SpotPage) => {
  const { selected, question } = page;
  const index = selected ? page.stops.indexOf(selected) : -1;
  const turns = selected && page.placed(selected) ? selected.look_around ?? 1 : null;
  const tasks = Object.entries(page.tasks);
  const order = index >= 0 && page.stops.length > 1;
  if (!page.stops.length || (turns === null && !order && !tasks.length)) return nothing;
  return html`<details><summary>${t("v4_photo_more", "More options")}${icon(iconChevronDown)}</summary><div class="stack">
    ${turns === null ? nothing : html`<label>${t("v4_photo_turns", "Photos at this spot")}
      <select class="ms-select" ?disabled=${page.busy} @change=${(event: Event) => page.look(Number((event.target as HTMLSelectElement).value))}>
        ${[1, 2, 3, 4].map((n) => html`<option value=${n} .selected=${live(turns === n)} ?disabled=${page.count - turns + n > MAX_CHECK_PHOTOS}>
          ${n === 1 ? t("v4_photo_single", "1 photo") : t("v4_photo_multiple", "{count} photos", { count: n })}</option>`)}
      </select></label>
      ${turns > 1 ? html`<p class="ms-meta">${t("v4_photo_turn_warn", "The robot turns between photos. Check that it can't see into private rooms.")}</p>` : nothing}`}
    ${order ? html`<div class="row">
      <button type="button" class="ms-btn ms-btn--secondary" ?disabled=${page.busy || !index} @click=${() => page.move(selected!, -1)}>${t("v4_spot_earlier", "Visit earlier")}</button>
      <button type="button" class="ms-btn ms-btn--secondary" ?disabled=${page.busy || index === page.stops.length - 1} @click=${() => page.move(selected!, 1)}>${t("v4_spot_later", "Visit later")}</button></div>` : nothing}
    ${tasks.length ? html`<label>${t("v4_photo_ask", "Ask AI about each photo")}
      <select class="ms-select" ?disabled=${page.busy} @change=${(event: Event) => page.ask({ task: (event.target as HTMLSelectElement).value })}>
        <option value="">${t("v4_photo_no_ai", "No analysis")}</option>
        ${tasks.map(([id, label]) => html`<option value=${id} .selected=${live(question.task === id)}>${label} (${id})</option>`)}
      </select></label>` : nothing}
    ${question.task ? html`<label>${t("v4_photo_question", "Question")}<textarea maxlength="500" ?disabled=${page.busy}
        .value=${question.text} @input=${(event: Event) => page.ask({ text: (event.target as HTMLTextAreaElement).value })}></textarea></label>
      <label class="check"><input type="checkbox" ?disabled=${page.busy} .checked=${question.consent}
        @change=${(event: Event) => page.ask({ consent: (event.target as HTMLInputElement).checked })}>
        ${t("v4_photo_consent", "Send every full photo and my question to {task} for this trip. Its provider may use the cloud.", { task: question.task })}</label>` : nothing}
  </div></details>`;
};

/** Choosing where the robot goes and which way its camera faces: tap, turn, done. */
export const spotPage = (t: Translate, page: SpotPage): TemplateResult => html`
  <p class="lead" id="spot-hint" role="status">${hint(t, page)}</p>
  ${page.selected ? nothing : page.count < MAX_CHECK_PHOTOS ? picker(t, page) : nothing}
  ${page.stops.length ? spots(t, page) : nothing}
  ${page.stops.length && page.selected && page.count < MAX_CHECK_PHOTOS ? html`<button type="button" class="ms-btn add" ?disabled=${page.busy} @click=${() => page.select(null)}>
    ${icon(mdiPlus)}${t("v4_photo_add", "Add another spot")}</button>` : nothing}
  ${more(t, page)}`;
