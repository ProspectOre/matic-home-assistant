import type { SceneMetadata } from "./backend-contracts";
import { LitElement, html, nothing, type PropertyValues } from "lit";
import { BackendError, type MaticBackend } from "./backend";
import type { DateFormat, Localize, PhotoMarks } from "./contracts";
import { actionStyles } from "./photo-actions-styles";
import { alertStyles, messageStyles } from "./message-styles";
import { inMessage, messageText } from "./message-text";
import type { Pose, Stop } from "./tour-camera";
import { across, facing, mapRooms, nearest, roomAt, roomCenter, routeMarks, routeStops, stopPlace } from "./photo-route-map";
import { spotPage, type PhotoQuestion } from "./photo-spot-page";
import { PageHistory } from "./page-history";
import { pageTitle, privacyButton, privacyForm, privacyStyles } from "./photo-privacy";
import { photoReason, routeRefusal, spotRefusal } from "./photo-reasons";
import { mdiCameraOutline } from "@mdi/js";
import { icon } from "./icons";
import { controls } from "./controls";
import { selectControls } from "./select-controls";
import { formControls } from "./form-controls";
import { formatDateTime, translate } from "./localize";
import type { PhotoTap, RouteMarks } from "./photo-route-marks";
import { base, tokens } from "./tokens";
import { lastCheckKey, readLastCheck, writeLastCheck } from "./tour-library";
import { MAX_CHECK_PHOTOS, type GalleryRoute, type GalleryViewpoint, type PhotoGallery } from "./photo-gallery-data";
import { draftRoute, drafts, offlineDraftOwners, type CheckDraft } from "./photo-draft";
import { settings, startHeld, type Settings } from "./photo-controls-data";
import { confirmDelete, lastOfRoute, routeList, routeListStyles, type RouteRow } from "./photo-route-list";
import { onPhotoDeleted } from "./photo-deletions";
import { checkRows, liveStyles, tourLive, tourResult, withoutDeleted, type CheckResult, type TourDone } from "./tour-live";

/** A photo where the robot stands, the trip on screen, or a saved trip or spot. */
type StartKind = "photo" | "trip" | GalleryRoute | GalleryViewpoint;
type Mode = "home" | "tour" | "privacy";

export class PhotoActions extends LitElement {
  static override properties = {
    draftOwner: {attribute:false}, haConnected: {attribute:false}, hasPhotos: {attribute:false},
    userKey: {attribute:false}, mapKey: {attribute:false}, mapData: { attribute: false },
    backend: { attribute: false }, entryId: { attribute: false }, gallery: { attribute: false },
    previews: { attribute: false }, dates: { attribute: false }, tap: { attribute: false }, localize: { attribute: false }, refresh: { attribute: false },
  };
  draftOwner: object | null = null;
  haConnected = true;
  #linkEpoch = 0;
  hasPhotos = false;
  userKey: string | null = null;
  mapKey: string | null = null;
  mapData: SceneMetadata | null = null;
  /** Photos' previews read so far, by photo ID. */
  previews: Readonly<Record<string, string | null>> = {};
  dates?: DateFormat;
  /** The last press on the map: where to go or, with `aim`, what to face. */
  tap: PhotoMarks["tap"] = null;

  static override styles = [tokens, base, controls, selectControls, formControls, privacyStyles, liveStyles, routeListStyles, messageStyles, alertStyles, actionStyles];

  backend!: MaticBackend;
  entryId!: string;
  gallery!: PhotoGallery;
  localize?: Localize;
  refresh!: (manual: boolean) => Promise<boolean>;
  #state: Settings | null = null;
  #mode: Mode = "home";
  #returnTo: Mode = "home";
  #draft: Settings | null = null;
  #stops: Stop[] = [];
  /** A closed trip's spots, for the next map tap or Choose a spot. Another robot, map or floor drops them, as does leaving Photos. */
  #closed: CheckDraft | null = null;
  /** The spot a map tap moves. With none, the next tap adds one. */
  #selected: Stop | null = null;
  #choose(stop: Stop | null) {
    this.#selected = stop;
    this.requestUpdate();
  }

  /** The last trip run without saving it, kept in this browser. */
  #last: Stop[] | null = null;
  #libraryKey: string | null = null;
  /** The saved trip or spot being edited. */
  #editing: GalleryRoute | GalleryViewpoint | null = null;
  /** The saved trip or spot Delete was pressed for, until confirmed. */
  #confirmDelete: GalleryRoute | GalleryViewpoint | null = null;
  #routeName = "";
  #showSave = false;

  #remember(stops: Stop[] | null) {
    if (!this.#libraryKey || !this.mapKey) return true;
    const kept = writeLastCheck(this.#libraryKey, this.mapKey, stops);
    this.#last = readLastCheck(this.#libraryKey, this.mapKey);
    return kept;
  }

  /** The saved trip or spot that what is on screen still matches, so running it runs that one. */
  #unchanged() {
    const saved = this.#editing;
    return saved && this.mapKey && JSON.stringify(this.#stopsOf(saved)) === JSON.stringify(this.#stops) ? saved : null;
  }

  #stopsOf(saved: GalleryRoute | GalleryViewpoint): Stop[] {
    return "stops" in saved ? routeStops(saved, this.mapKey!) : [{ viewpoint:saved.id, look_around:1 }];
  }

  /** One spot with one photo is saved as a spot, which other trips, actions and Assist can use. More make a trip. */
  get #savesSpot() {
    const [stop, more] = this.#stops;
    return !!stop && !more && (stop.look_around ?? 1) === 1 && ("viewpoint" in stop || !!stop.pose) && !(this.#editing && "stops" in this.#editing);
  }

  #setRoutes(routes: readonly GalleryRoute[]) {
    this.dispatchEvent(new CustomEvent("routes-changed", {detail:routes}));
  }

  async #changeRoute(change: () => Promise<void>, failed: string) {
    const { signal } = this.#life;
    this.#busy = true;
    this.#message = "";
    this.requestUpdate();
    try {
      await change();
    } catch (error) {
      if (signal.aborted) return;
      const gone = this.#editing && error instanceof BackendError && error.status === 404;
      if (gone) this.#forget(this.#editing!);
      const code = error instanceof BackendError ? error.code : undefined;
      this.#message = this.#alertText = gone
        ? this.#t("v4_route_gone", "This was deleted in Home Assistant. Save it again to keep it.")
        : spotRefusal(this.#t, code) ?? routeRefusal(this.#t, code) ?? failed;
    } finally {
      if (!signal.aborted) { this.#busy = false; this.requestUpdate(); }
    }
  }

  #forget(saved: GalleryRoute | GalleryViewpoint) {
    this.#editing = null;
    this.#confirmDelete = null;
    if ("stops" in saved) this.#setRoutes(this.gallery.routes.filter(item => item.id !== saved.id));
    else {
      // The trip on screen keeps the place a deleted spot had.
      this.#stops = this.#stops.map(stop => "viewpoint" in stop && stop.viewpoint === saved.id ? this.#loose(saved, stop.look_around) : stop);
      this.#choose(null);
      this.#setSpots(this.gallery.viewpoints.filter(item => item.id !== saved.id));
    }
  }

  #setSpots(spots: readonly GalleryViewpoint[]) {
    this.dispatchEvent(new CustomEvent("viewpoints-changed", {detail:spots}));
  }

  /** A saved spot as a place of its own, to move or turn without changing the saved one. */
  #loose(spot: GalleryViewpoint, look_around = 1): Stop {
    return { room:spot.roomId, pose:{ x:spot.x, y:spot.y, heading:spot.heading, map_session_key:this.mapKey ?? "" }, look_around };
  }

  async #saveRoute(event: Event) {
    event.preventDefault();
    const name = this.#routeName.trim();
    if (!name || this.#busy || !this.haConnected || !this.#state || !this.#validRoute(this.#state,this.#stops)) return;
    const { signal } = this.#life;
    const editing = this.#editing;
    await this.#changeRoute(async () => {
      const { saveRoute, saveViewpoint } = await import("./photo-changes");
      if (this.#savesSpot) {
        const { x, y, heading } = stopPlace(this.mapData!, this.gallery.viewpoints, this.#stops[0]!)!;
        const saved = await saveViewpoint(this.backend, this.entryId, editing?.id ?? null, {name, x, y, heading:heading!, map_session_key:this.mapKey!}, signal);
        if (signal.aborted) return;
        this.#editing = saved;
        this.#stops = this.#stopsOf(saved);
        this.#choose(this.#stops[0]!);
        this.#setSpots([...this.gallery.viewpoints.filter(spot => spot.id !== saved.id), saved]);
        // Trips that stop there take the spot's new name, as Home Assistant's copies do.
        if (editing) this.#setRoutes(this.gallery.routes.map(route => ({ ...route, stops:route.stops.map(stop =>
          stop.viewpointId === saved.id ? { ...stop, label:saved.name, roomId:saved.roomId } : stop) })));
      } else {
        const route = editing && "stops" in editing ? editing : null;
        const saved = await saveRoute(this.backend, this.entryId, route?.id ?? null, {name, stops:this.#stops}, signal);
        if (signal.aborted) return;
        this.#editing = saved;
        this.#stops = this.#stopsOf(saved);
        this.#choose(null);
        this.#setRoutes([...this.gallery.routes.filter(item => item.id !== saved.id), saved]);
      }
      this.#showSave = false;
      this.#message = "stops" in this.#editing! && editing !== this.#editing && !(editing && "stops" in editing)
        ? this.#t("v4_route_saved", "Trip saved. It also has a button in Home Assistant, ready for dashboards and automations.")
        : this.#t("v4_route_updated", "Saved.");
    }, this.#t("v4_route_save_failed", "Couldn't save. Check the connection and try again."));
  }

  async #deleteRoute(saved: GalleryRoute | GalleryViewpoint) {
    if (this.#busy || !this.haConnected) return;
    const { signal } = this.#life;
    await this.#changeRoute(async () => {
      const { deleteRoute, deleteViewpoint } = await import("./photo-changes");
      await ("stops" in saved ? deleteRoute : deleteViewpoint)(this.backend, this.entryId, saved.id, signal);
      if (signal.aborted) return;
      this.#forget(saved);
      this.#clear();
      this.#open("home");
      this.#message = this.#t("v4_route_deleted", "{name} was deleted.", {name:inMessage(saved.name)});
    }, this.#t("v4_route_delete_failed", "Couldn't delete it. Check the connection and try again."));
  }

  #edit(stops: Stop[], route: GalleryRoute | GalleryViewpoint | null) {
    if (this.#busy) return;
    this.#clear();
    this.#done = null;
    this.#editing = route;
    this.#stops = structuredClone(stops);
    this.#closed = null;
    if (this.draftOwner) drafts.delete(this.draftOwner);
    this.#open("tour");
  }

  #here(saved: GalleryRoute | GalleryViewpoint) {
    return !!this.mapKey && saved.missionId === this.gallery.map?.missionId;
  }

  #ready(s: Settings, saved: GalleryRoute | GalleryViewpoint) {
    return this.#here(saved) && !!s.vacuum && s.allowed && !s.running && this.#validRoute(s, this.#stopsOf(saved));
  }

  get #opener() {
    return { previews:this.previews, open:(photo: string, opener: HTMLElement) =>
      this.dispatchEvent(new CustomEvent("photo-open", {detail:{photo, opener}})) };
  }

  /** Saved trips and spots, each ready to start, and the last trip that wasn't saved. */
  #library(s: Settings) {
    const { map, routes, viewpoints } = this.gallery;
    const last = this.#last;
    const again = last && ![...routes, ...viewpoints].some(saved => this.#here(saved) && JSON.stringify(this.#stopsOf(saved)) === JSON.stringify(last)) ? last : null;
    const wait = Math.ceil((this.#until - Date.now()) / 60000);
    const review = this.#t("v4_tours_review", "A spot is unavailable");
    const rows = [...routes, ...viewpoints].map((saved): RouteRow => {
      const here = this.#here(saved), elsewhere = !!map && saved.missionId !== map.missionId;
      const route = "stops" in saved ? saved : null;
      const photo = route && lastOfRoute(this.gallery, route.id);
      return {
        name:saved.name, openable:here, ready:this.haConnected && wait <= 0 && this.#ready(s, saved), forget:null,
        detail:elsewhere ? this.#t("v4_route_other_floor", "On another floor") : !here ? this.#t("v4_route_map", "The robot's map is unavailable. Try again shortly.")
          : s.allowed && !this.#validRoute(s, this.#stopsOf(saved)) ? review : route ? route.stops.map(stop => stop.label).join(", ") : s.rooms[(saved as GalleryViewpoint).roomId] ?? "",
        last:photo && {photo:photo.id, when:formatDateTime(photo.capturedAt, this.dates, {dateStyle:"medium", timeStyle:"short"})},
        edit:() => this.#edit(this.#stopsOf(saved), saved), start:() => void this.#start(saved),
        remove:elsewhere ? () => void this.#askDelete(saved) : null,
      };
    });
    if (again) rows.push({
      name:this.#t("v4_tours_again", "Run again"), openable:true, ready:false, last:null, start:() => {}, remove:null,
      detail:this.#validRoute(s, again) ? again.map(stop => this.#stopName(s, stop)).join(", ") : review,
      edit:() => this.#edit(again, null), forget:() => { this.#remember(null); this.requestUpdate(); },
    });
    return html`${routeList(this.#t, rows, this.#opener, {busy:this.#busy,
      note:rows.length && wait > 0 ? this.#t("v4_photo_delay", "Next trip available in about {minutes} min.", { minutes: wait }) : null})}${this.#deleteConfirm()}`;
  }

  #saveControls(s: Settings) {
    // A saved spot used as it is has nothing to save.
    const kept = this.#unchanged() || (this.#savesSpot && "viewpoint" in this.#stops[0]!);
    if (!this.mapKey || !this.mapData || !this.#validRoute(s,this.#stops) || (kept && !this.#showSave)) return nothing;
    if (!this.#showSave) return html`<button class="ms-btn compact save-route" ?disabled=${this.#busy || !this.haConnected} @click=${async () => {
      // A trip made from a saved spot is a new thing, so it doesn't take the spot's name.
      this.#routeName = this.#editing && ("stops" in this.#editing || this.#savesSpot) ? this.#editing.name : "";
      this.#showSave = true;
      this.#message = "";
      this.requestUpdate();
      await this.updateComplete;
      this.renderRoot.querySelector<HTMLInputElement>(".name-tour input")?.focus();
    }}>${this.#t("v4_camera_save", "Save")}</button>`;
    const label = this.#savesSpot ? this.#t("v4_camera_name", "Spot name") : this.#t("v4_route_name", "Trip name");
    return html`<form class="name-tour stack" @submit=${(event: Event) => void this.#saveRoute(event)}>
      <input type="text" required maxlength="64" pattern=".*\\S.*" .value=${this.#routeName} ?disabled=${this.#busy}
        placeholder=${label} aria-label=${label}
        @input=${(e: Event) => { this.#routeName = (e.target as HTMLInputElement).value; }}>
      ${this.#task ? html`<p class="ms-meta">${this.#t("v4_route_private", "The AI question isn't saved.")}</p>` : nothing}
      <div class="row"><button type="button" class="ms-btn" ?disabled=${this.#busy} @click=${() => { this.#showSave = false; this.#message = ""; this.requestUpdate(); }}>
        ${this.#t("v4_photo_cancel", "Cancel")}</button>
        <button class="ms-btn ms-btn--primary" ?disabled=${this.#busy || !this.haConnected}>${this.#t("v4_camera_save", "Save")}</button></div>
    </form>`;
  }

  async #askDelete(saved: GalleryRoute | GalleryViewpoint) {
    this.#confirmDelete = saved;
    this.requestUpdate();
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLButtonElement>(".confirm-delete button")?.focus();
  }

  #deleteConfirm() {
    const route = this.#confirmDelete;
    if (!route) return nothing;
    return confirmDelete(this.#t, route.name, "stops" in route, { busy:this.#busy, connected:this.haConnected,
      keep:() => { this.#confirmDelete = null; this.requestUpdate(); }, remove:() => void this.#deleteRoute(route) });
  }

  /** Rename and Delete for the saved trip or spot on screen. */
  #routeTools(editable: boolean) {
    const route = this.#editing;
    if (!route || (this.#showSave && editable)) return nothing;
    return this.#confirmDelete ? this.#deleteConfirm()
      : html`<div class="row route-tools">${editable && this.#unchanged() ? html`<button class="ms-btn" ?disabled=${this.#busy} @click=${() => { this.#routeName = route.name; this.#showSave = true; this.requestUpdate(); }}>${this.#t("v4_route_rename", "Rename")}</button>` : nothing}
        <button class="ms-btn ms-btn--danger" ?disabled=${this.#busy} @click=${() => void this.#askDelete(route)}>${this.#t("v4_delete", "Delete")}</button></div>`;
  }

  #question: PhotoQuestion = { task:"", text:"", consent:false };
  get #task() { return this.#question.task; }
  /** Consent covers one set of spots and one question; a change to either, or a lost connection, withdraws it. */
  #withdraw() { this.#question = { ...this.#question, consent:false }; }
  #busy = false;
  #stopping = false;
  #message = "";
  /** The message, when it reports a problem rather than a change. */
  #alertText = "";
  /** The trip this browser just finished, shown until dismissed. */
  #done: TourDone | null = null;
  #liveAlbum: string | null = null;
  /** Move focus to the finished tour once the live card gives way to it. */
  #focusResult = false;
  #life = new AbortController();
  #timer = 0;
  #readVersion = 0;
  #until = 0;
  #failed = false;
  #roomChecks = 0;
  #roomTimer = 0;
  #tour = false;

  readonly #t = (key: string, fallback: string, values?: Record<string, string | number>) => translate(this.localize, key, fallback, values);

  constructor() { super(); onPhotoDeleted(this, () => { this.#done = this.#done && withoutDeleted(this.#done); this.requestUpdate(); }); }

  protected override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("mapData") && !this.mapData && this.#selected) this.#choose(null);
    if (changed.has("haConnected") && !this.haConnected) {
      this.#linkEpoch++;
      this.#withdraw();
    }
    const key = lastCheckKey(this.userKey, this.entryId, this.mapKey);
    if (key !== this.#libraryKey || changed.has("draftOwner") || changed.has("entryId") || changed.has("userKey") || changed.has("backend") || this.#life.signal.aborted) {
      this.#libraryKey = key;
      this.#last = readLastCheck(key, this.mapKey ?? "");
      this.#failed = false;
      this.#roomChecks = 0;
      window.clearTimeout(this.#timer);
      this.#life.abort();
      this.#life = new AbortController();
      this.#state = null;
      this.#mode = "home";
      this.#done = this.#closed = null;
      this.#clear();
      this.#busy = this.#tour = this.#stopping = false;
      void this.#load();
    } else if (changed.has("haConnected") && this.haConnected) void this.#load();
  }

  readonly pages = new PageHistory(this, () => this.#mode === "home" || this.#tour || this.#state?.running ? 0 : this.#mode === "privacy" && this.#returnTo === "tour" ? 2 : 1, (all) => this.#back(all));

  override connectedCallback() {
    super.connectedCallback();
    if (this.#life.signal.aborted) this.requestUpdate();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.clearTimeout(this.#roomTimer);
    const open = !this.#failed && !this.#busy && !this.#tour && (this.#mode === "tour" || (this.#mode === "privacy" && this.#returnTo === "tour"));
    const draft = open && this.draftOwner && !offlineDraftOwners.has(this.draftOwner) ? this.#picked() : null;
    if (draft) drafts.set(this.draftOwner!, draft);
    this.#life.abort();
    this.#clear();
    this.#done = null;
    window.clearTimeout(this.#timer);
    this.#showRoute(false);
  }

  #clear() {
    this.#editing = null;
    this.#confirmDelete = null;
    this.#routeName = "";
    this.#showSave = false;
    this.#choose(null);
    this.#stops = [];
    this.#question = { task:"", text:"", consent:false };
    this.#message = "";
    this.#draft = null;
  }

  #set(state: Settings) {
    this.#state = state;
    this.dispatchEvent(new CustomEvent("photo-tasks", { detail:state.tasks }));
    this.#until = Date.now() + state.wait * 1000;
    window.clearTimeout(this.#timer);
    const tick = () => {
      if (state.running || this.#tour) {
        void this.#load();
        return;
      }
      this.requestUpdate();
      if (this.#until > Date.now()) this.#timer = window.setTimeout(tick, Math.min(60_000, this.#until - Date.now() + 100));
    };
    if (state.running || this.#tour || state.wait) this.#timer = window.setTimeout(tick, state.running || this.#tour ? 3000 : Math.min(60_000, state.wait * 1000 + 100));
    this.requestUpdate();
  }

  async #request(init: RequestInit = { method: "GET" }) {
    return settings(await this.backend.photoChange(
      `/api/matic_robot/photo_gallery/${encodeURIComponent(this.entryId)}/controls`, init, this.#life.signal));
  }

  async #load() {
    window.clearTimeout(this.#roomTimer);
    const { signal } = this.#life;
    const version = ++this.#readVersion;
    window.clearTimeout(this.#timer);
    if (!this.haConnected) return;
    try {
      const state = await this.#request();
      if (signal.aborted || !this.haConnected || version !== this.#readVersion) return;
      const previous = this.#state;
      const finished = previous?.running && !state.running;
      const added = state.running && state.progress && state.progress.saved > 0 &&
        (previous?.progress?.id !== state.progress.id || previous.progress.saved !== state.progress.saved);
      this.#failed = false;
      this.#set(state);
      if (state.vacuum && Object.keys(state.rooms).length) this.#roomChecks = 0;
      else if (!state.running && !this.#tour && this.#roomChecks < 3) {
        // Only retry reads on the landing page. Never replace a privacy or tour draft.
        const delay = [5000, 10000, 12000][this.#roomChecks++]!;
        this.#roomTimer = window.setTimeout(() => {
          if (!signal.aborted && !this.#busy && this.#mode === "home" && version === this.#readVersion) void this.#load();
        }, delay);
      }
      if (added || (finished && !this.#tour)) await this.refresh(false);
    } catch {
      if (signal.aborted || !this.haConnected || version !== this.#readVersion) return;
      this.#failed = true;
      if (this.#tour || this.#state?.running) this.#timer = window.setTimeout(() => void this.#load(), 5000);
      this.requestUpdate();
    }
  }

  #lastMessage = "";
  protected override updated(changed: PropertyValues<this>) {
    const tap = changed.has("tap") ? this.tap : null;
    if (tap) this.#tapped(tap);
    this.#showRoute(!!tap);
    if (this.#message && this.#lastMessage !== this.#message) {
      this.renderRoot.querySelector(".feedback")?.scrollIntoView({ block: "nearest" });
    }
    this.#lastMessage = this.#message;
    const result = this.#focusResult ? this.renderRoot.querySelector<HTMLElement>("#tour-done") : null;
    if (result) {
      this.#focusResult = false;
      result.focus();
    }
    const wasEditing = this.hasAttribute("editing");
    // A failure notice points at the photos below, so they stay visible while it shows; the route is kept either way.
    const failure = !!this.#message && this.#message === this.#alertText;
    this.toggleAttribute("editing", this.#mode !== "home" && !this.#tour && !this.#state?.running && !this.#failed && !failure);
    if (wasEditing !== this.hasAttribute("editing")) {
      this.dispatchEvent(new CustomEvent("photo-editing", { bubbles:true, composed:true, detail:!wasEditing }));
    }
    const live = this.#tour || !!this.#state?.running;
    this.toggleAttribute("live", live);
    // This card shows the trip's photos, so the gallery leaves that album out below.
    const shown = this.#mode === "home" ? this.#done?.rows.find(row => row.photo)?.photo : null;
    const album = live && !this.#failed ? this.#state?.progress?.id ?? null
      : shown ? this.gallery.albums.find(({photos}) => photos.some(({id}) => id === shown))?.id ?? null : null;
    if (album !== this.#liveAlbum) {
      this.#liveAlbum = album;
      this.dispatchEvent(new CustomEvent("photo-tour-live", { detail:album }));
    }
  }

  #picked(): CheckDraft | null {
    return this.#libraryKey && this.#state && this.#validRoute(this.#state, this.#stops)
      ? {key:this.#libraryKey, revision:this.#state.revision, stops:structuredClone(this.#stops), editing:this.#editing} : null;
  }

  // A saved trip or the last one left as it was opens again from its own row, so Choose a spot starts empty.
  #close() {
    const draft = this.#unchanged() || JSON.stringify(this.#stops) === JSON.stringify(this.#last) ? null : this.#picked();
    this.#clear();
    this.#open("home");
    this.#closed = draft;
  }

  #resumeCheck() {
    const draft = this.#closed ?? (this.draftOwner ? drafts.get(this.draftOwner) : null);
    this.#closed = null;
    if (this.draftOwner) drafts.delete(this.draftOwner);
    if (draft && this.#state && draft.key === this.#libraryKey && draft.revision === this.#state.revision
      && this.#validRoute(this.#state, draft.stops)) {
      this.#stops = draft.stops;
      this.#editing = draftRoute(draft, [...this.gallery.routes, ...this.gallery.viewpoints]);
    }
    this.#open("tour");
  }

  #open(mode: Mode) {
    this.#message = "";
    if (mode === "tour") this.#done = null;
    if (mode === "privacy") { this.#returnTo = this.#mode; this.#withdraw(); }
    // A lone spot is the one to adjust. Among several, or on return from Photo privacy, a tap or a press says which.
    this.#choose(mode === "tour" && this.#stops.length === 1 ? this.#stops[0]! : null);
    this.#showSave = false;
    this.#mode = mode;
    if (mode === "privacy" && this.#state) this.#draft = structuredClone(this.#state);
    this.requestUpdate();
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>("h3, .row button")?.focus());
  }

  async #save(event: SubmitEvent) {
    event.preventDefault();
    if (this.#busy || !this.haConnected || !this.#draft) return;
    const { revision, allowed, blocked, seconds, clear } = this.#draft;
    const { signal } = this.#life;
    this.#busy = true;
    this.#message = "";
    this.requestUpdate();
    try {
      const updated = await this.#request({ method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision, allowed, blocked, seconds, clear }) });
      if (signal.aborted) return;
      this.#set(updated);
      this.#stops = this.#stops.filter(stop => "room" in stop ? !updated.blocked.includes(stop.room)
        : this.#views(updated).some(view => view.id === stop.viewpoint));
      this.#edited();
      this.#draft = null;
      if (!updated.allowed) this.#clear();
      this.#open(this.#returnTo);
      this.#message = this.#t("v4_photo_saved", "Photo settings saved.");
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof BackendError && error.code === "map_changed") {
        this.#clear();
        this.#draft = structuredClone(this.#state!);
        this.#busy = false;
        await this.#reloadPrivacy();
        if (!signal.aborted && !this.#message) this.#message = this.#t("v4_photo_stale", "The map or photo settings changed. Review privacy before continuing.");
      } else this.#message = this.#t("v4_photo_unsaved", "Couldn't save these settings. Check the connection and try again.");
    } finally {
      if (!signal.aborted) { this.#busy = false; this.requestUpdate(); }
    }
  }

  /** A problem, worded as state, consequence and next step, shown as an error. */
  #fail(key: string | undefined, tour: boolean) {
    this.#message = this.#alertText = photoReason(this.#t, key, tour);
  }

  async #stop() {
    if (this.#stopping || !this.haConnected) return;
    const { signal } = this.#life;
    const epoch = this.#linkEpoch;
    const expected = this.#state?.progress?.id;
    this.#stopping = true;
    this.#message = "";
    this.requestUpdate();
    try {
      const current = await this.#request();
      if (signal.aborted) return;
      if (epoch !== this.#linkEpoch) throw new Error("connection-changed");
      if (expected && current.progress?.id !== expected) {
        this.#message = this.#t("v4_live_changed", "The trip changed. Look at the current one before stopping it.");
        await this.#load();
        return;
      }
      if (this.#tour && !current.running) {
        this.#message = this.#t("v4_photo_stop_check", "The robot hasn't confirmed this trip. Check its status, then press Stop trip again if needed.");
        return;
      }
      if (current.running && (!current.vacuum || current.vacuum !== this.#state?.vacuum)) throw new Error("robot-changed");
      if (current.running && current.vacuum) {
        await this.backend.service("vacuum", "stop", {}, current.vacuum, { acknowledgementTimeout: "mutation" });
      }
      if (!signal.aborted) await this.#load();
    } catch {
      if (!signal.aborted) this.#message = this.#alertText = this.#t("v4_photo_stop_failed", "Stop wasn't confirmed, so the trip may still be running. Check the robot, then press Stop trip again.");
    } finally {
      if (!signal.aborted) { this.#stopping = false; this.requestUpdate(); }
    }
  }

  get #count() { return this.#stops.reduce((sum, s) => sum + (s.look_around ?? 1), 0); }

  #validRoute(state: Settings, stops: Stop[]) {
    return stops.length > 0 && stops.reduce((n,stop) => n + (stop.look_around ?? 1),0) <= MAX_CHECK_PHOTOS &&
      stops.every(stop => "room" in stop ? Object.hasOwn(state.rooms, stop.room) && !state.blocked.includes(stop.room)
        && (!stop.pose || (this.mapData && stop.pose.map_session_key === this.mapKey))
        : this.#views(state).some(v => v.id === stop.viewpoint));
  }

  #eligible(state: Settings) {
    return state.allowed && state.vacuum && !state.running && this.#validRoute(state, this.#stops) &&
      (!this.#task || (Object.hasOwn(state.tasks, this.#task) && this.#question.text.trim() && this.#question.consent));
  }

  #views(state: Settings) {
    return this.gallery.viewpoints.filter(v => v.missionId === this.gallery.map?.missionId &&
      Object.hasOwn(state.rooms, v.roomId) && !state.blocked.includes(v.roomId));
  }

  /** Whether Home Assistant still has the trip or spot as shown here. If not, shows what it has now. */
  #stillSaved(saved: GalleryRoute | GalleryViewpoint, { routes, viewpoints }: PhotoGallery) {
    const now = ("stops" in saved ? routes : viewpoints).find(({id}) => id === saved.id);
    if (JSON.stringify(now) === JSON.stringify(saved)) return true;
    this.#setRoutes(routes);
    this.#setSpots(viewpoints);
    this.#clear();
    this.#open("home");
    this.#message = this.#alertText = now ? this.#t("v4_route_changed", "This trip changed in Home Assistant, so it didn't start. Look at its spots, then start it again.")
      : routeRefusal(this.#t, "photo_route_unknown")!;
    return false;
  }

  async #start(kind: StartKind) {
    const state = this.#state;
    const saved = typeof kind === "object" ? kind : null;
    const tour = kind !== "photo";
    const kept = saved ?? (tour ? this.#unchanged() : null);
    const route = kept && "stops" in kept ? kept : null;
    const eligible = (now: Settings) => saved ? this.#ready(now, saved) : tour ? this.#eligible(now) : !!now.button;
    if (!state || !this.haConnected || this.#busy || state.running || !eligible(state)) return;
    const { signal } = this.#life;
    const epoch = this.#linkEpoch;
    this.#busy = true;
    this.#done = null;
    this.#message = "";
    this.requestUpdate();
    try {
      const [current, gallery] = await Promise.all([this.#request(),
        kept && this.backend.photoGallery(this.entryId, signal)]).catch(error => {
        if (epoch !== this.#linkEpoch) return [null, null];
        throw error;
      });
      if (signal.aborted) return;
      if (!current || epoch !== this.#linkEpoch) {
        this.#message = this.#alertText = this.#t("v4_photo_not_sent",
          "Not sent. Home Assistant disconnected. Try again after it reconnects.");
        return;
      }
      this.#set(current);
      if (kept && !this.#stillSaved(kept, gallery!)) return;
      if (current.revision !== state.revision || current.button !== state.button || current.vacuum !== state.vacuum ||
        current.running || (tour && (!eligible(current) || current.wait || current.tasks[this.#task] !== state.tasks[this.#task]))) {
        this.#clear();
        this.#open("home");
        if (current.running) this.#message = "";
        else this.#fail(tour && current.wait ? "photo_tour_cooldown" : "photo_tour_rooms_unavailable", tour);
        return;
      }
      if (!tour) {
        if (current.refusal) { this.#fail(current.refusal, false); return; }
        await this.backend.service("button", "press", {}, current.button!, { acknowledgementTimeout: "mutation" });
        if (signal.aborted) return;
        this.#message = this.#t("v4_photo_waiting", "Waiting for the photo…");
        this.requestUpdate();
        const added = await this.refresh(true);
        if (!signal.aborted) this.#message = added ? this.#t("v4_photo_added", "New photo saved.")
          : this.#t("v4_photo_pending", "The photo hasn't arrived yet. Check Photos again shortly.");
        return;
      }
      this.#tour = true;
      window.clearTimeout(this.#timer);
      this.#timer = window.setTimeout(() => void this.#load(), 600);
      this.requestUpdate();
      // Running a saved trip by its ID names it in the trip's progress and event.
      const data = { ...(route ? { route: route.id } : { stops: kept ? this.#stopsOf(kept) : this.#stops }), report_failures: true, ...(this.#task
        ? { question: this.#question.text.trim(), ai_task_entity_id: this.#task } : {}) };
      this.#withdraw();
      const reply = await this.backend.service("matic_robot", "run_photo_tour", data, current.vacuum!,
        { returnResponse: true, timeoutMs: 16 * 60_000 }) as { response?: { robots: CheckResult[] }; robots?: CheckResult[] };
      if (signal.aborted) return;
      // The tour is over, so the views below render the outcome, not the live card.
      this.#tour = false;
      const robot = (reply?.response?.robots ?? reply?.robots)?.find(r => r.entity_id === current.vacuum);
      if (!robot?.photos?.length) {
        if (robot?.error?.reason === "photo_tour_stopped") {
          this.#clear();
          this.#open("home");
          this.#message = photoReason(this.#t, robot.error.reason, true);
        } else this.#fail(robot?.error?.reason, true);
      } else {
        const last = kept ? null : structuredClone(this.#stops);
        const ended = robot.error ? photoReason(this.#t, robot.error.reason, true) : null;
        this.#clear();
        this.#focusResult = !!(this.#done = withoutDeleted({route:kept?.name ?? null, rows:checkRows(this.#t, robot), ended}));
        this.#open("home");
        if (last && !this.#remember(last)) {
          this.#message = this.#t("v4_tours_last_failed", "This device couldn't remember the trip, so Run again won't offer it. Check browser storage before the next one.");
        }
      }
      if (this.#stops.length) void this.refresh(false); else await this.refresh(false); // Spots left by a refused trip outlive Photos.
    } catch (error) {
      if (!signal.aborted) this.#fail((error as { translation_key?: string })?.translation_key, tour);
    } finally {
      if (!signal.aborted) {
        this.#busy = this.#tour = false;
        this.requestUpdate();
        if (tour) void this.#load();
      }
    }
  }

  #leave = () => { if (this.#mode === "privacy") this.#open(this.#returnTo); else this.#close(); };

  /** Escape and browser Back go where the arrow goes; the Photos tab goes all the way (page-history.ts). */
  #back = (all = false) => { if (this.#busy || this.#tour) this.requestUpdate(); else do this.#leave(); while (all && this.#mode !== "home"); };
  #escape = (event: KeyboardEvent) => {
    if (event.key === "Escape" && this.pages.depth()) { event.stopPropagation(); this.#back(); }
  };

  #backTo = (trip = false) => this.#t("v4_back_to", "Back to {name}", { name: trip ? this.#t("v4_photo_tour", "Photo trip") : this.#t("v4_photos", "Photos") });

  #privacy(s: Settings) {
    return privacyForm(s, this.#draft!, this.#busy || !this.haConnected, this.#t, () => { this.#message = ""; this.requestUpdate(); }, null, event => void this.#save(event), () => void this.#reloadPrivacy(),
      pageTitle(this.#t("v4_photo_privacy", "Photo privacy"), this.#backTo(this.#returnTo === "tour"), this.#busy, () => this.#leave()));
  }

  async #reloadPrivacy() {
    if (this.#busy) return;
    const { signal } = this.#life;
    this.#busy = true;
    this.requestUpdate();
    try {
      const current = await this.#request();
      if (signal.aborted) return;
      this.#set(current);
      this.#draft = structuredClone(current);
      this.#message = "";
    } catch {
      if (!signal.aborted) this.#message = this.#t("v4_photo_controls_failed", "Couldn't load photo controls.");
    } finally {
      if (!signal.aborted) { this.#busy = false; this.requestUpdate(); }
    }
  }

  /** Any change to the spots withdraws the consent given for them. */
  readonly #edited = () => {
    const [stop, more] = this.#stops;
    // Save replaces the saved spot that was opened only while it is still the one spot here.
    if (this.#editing && !("stops" in this.#editing)) {
      if (!stop || more) this.#editing = null;
      else if ("viewpoint" in stop) this.#editing = this.gallery.viewpoints.find(({id}) => id === stop.viewpoint) ?? null;
    }
    this.#withdraw();
    this.requestUpdate();
  };

  #at(stop: Stop) {
    return this.mapData && this.#state ? stopPlace(this.mapData, this.#views(this.#state), stop) : null;
  }

  /** The selected spot gives way to `next` in its place in the trip, or `next` joins the end. */
  #put(next: Stop) {
    const index = this.#selected ? this.#stops.indexOf(this.#selected) : -1;
    if (index < 0 && this.#count >= MAX_CHECK_PHOTOS) {
      this.#message = this.#t("v4_photo_full", "This trip has all 12 photos. Remove a spot to add another.");
      this.requestUpdate();
      return;
    }
    if (index < 0) this.#stops.push(next);
    else this.#stops[index] = next;
    this.#choose(next);
    this.#edited();
  }

  /** Turn the selected spot's camera. A saved spot becomes a place of this trip, so the saved one stays as it is until Save. */
  #aim(angle: number) {
    const heading = Math.atan2(Math.sin(angle), Math.cos(angle));
    const stop = this.#selected;
    const spot = stop && "viewpoint" in stop ? this.gallery.viewpoints.find(({id}) => id === stop.viewpoint) : null;
    const pose: Pose | undefined = stop && "room" in stop ? stop.pose : undefined;
    if (!stop || (!spot && !pose)) return;
    if (pose) { pose.heading = heading; this.#edited(); }
    else this.#put({ ...this.#loose({ ...spot!, heading }, stop.look_around) });
  }

  /** A press on the map: aim the selected spot, pick one already there, else send the robot to the point pressed. */
  #tapped(point: PhotoTap) {
    const { mapData: map } = this;
    const s = this.#state;
    const key = this.gallery.map?.mapSessionKey;
    if (!map || !s || !key || this.#mode === "privacy" || this.#busy || s.running || (this.#showSave && !point.by)) return;
    if (point.by === "arrow") {
      const at = this.#selected && this.#at(this.#selected);
      if (at && Math.hypot(point.x - at.x, point.y - at.y) >= 0.05) this.#aim(facing(at, point));
      return;
    }
    // The pin being moved passes over other spots without becoming one of them.
    const moving = point.by === "pin";
    const view = moving ? null : nearest(this.#views(s), point, spot => spot);
    const room = roomAt(map, point);
    if (this.#mode === "home") {
      if (!s.vacuum || (!view && !room)) return;
      this.#resumeCheck();
    }
    this.#message = "";
    const other = moving ? null : nearest(this.#stops.filter(stop => stop !== this.#selected), point, stop => this.#at(stop));
    if (other) { this.#choose(other); return; }
    const look_around = this.#selected?.look_around ?? 1;
    if (view && !(this.#selected && nearest([this.#selected], point, stop => this.#at(stop)))) { this.#put({ viewpoint:view.id, look_around }); return; }
    if (!room || !Object.hasOwn(s.rooms, room.id) || s.blocked.includes(room.id)) {
      this.#message = room && s.blocked.includes(room.id) ? this.#t("v4_photo_blocked_named", "Photos are off in {room}. Choose another room.", {room:inMessage(room.name)})
        : this.#t("v4_camera_no_center", "Tap a spot inside a room.");
      this.requestUpdate();
      return;
    }
    const before = this.#selected && this.#at(this.#selected);
    this.#put({ room:room.id, pose:{ x:point.x, y:point.y, heading:before?.heading ?? across(map, room, point), map_session_key:key }, look_around });
  }

  /** The control just used may be gone: carry on from the list of places, or else from the chosen spot. */
  #refocus() {
    const root = this.renderRoot as ShadowRoot;
    void this.updateComplete.then(() => { if (!root.activeElement) root.querySelector<HTMLElement>(".pick, .spots .active .choose")?.focus(); });
  }

  /** A room or saved spot chosen by name, for anyone who can't tap the map. */
  #pick(choice: { readonly room: string } | { readonly viewpoint: string }) {
    const map = this.mapData, key = this.gallery.map?.mapSessionKey;
    if ("viewpoint" in choice) { this.#put({ viewpoint:choice.viewpoint, look_around:1 }); return; }
    const room = map && mapRooms(map).find(({id}) => id === choice.room);
    if (!map || !room || !key) return;
    const at = roomCenter(map, room);
    this.#put({ room:room.id, pose:{ ...at, heading:across(map, room, at), map_session_key:key }, look_around:1 });
  }

  #sentMarks = "null";
  /** Draw the trip on the map while it is built. */
  #showRoute(tapUsed: boolean) {
    const s = this.#state;
    const marks: RouteMarks | null = !s || !this.mapData || this.#failed || !this.isConnected ? null
      : this.#mode === "tour" ? routeMarks(this.mapData, this.#views(s), this.#stops, this.#busy || s.running ? null : this.#selected, s.blocked)
      // Nothing to draw on the landing page, but a tap there sends the robot.
      : this.#mode === "home" && s.vacuum && !s.running && !this.#tour ? {stops:[], closed:[]} : null;
    const next = JSON.stringify(marks);
    if (next === this.#sentMarks && !tapUsed) return;
    this.#sentMarks = next;
    this.dispatchEvent(new CustomEvent("photo-route", {detail:marks}));
  }

  #move(stop: Stop, by: 1 | -1) {
    const from = this.#stops.indexOf(stop);
    this.#stops.splice(from, 1);
    this.#stops.splice(from + by, 0, stop);
    this.#edited();
  }

  #stopName(s: Settings, stop: Stop) {
    if (!this.#validRoute(s,[stop])) return this.#t("v4_tours_missing", "Unavailable spot");
    return "room" in stop ? s.rooms[stop.room]! : this.#views(s).find(v => v.id === stop.viewpoint)?.name ?? "";
  }

  /** Whether every photo can be asked for; if not, the page says why under the button. */
  #builder(s: Settings) {
    const rooms = Object.entries(s.rooms).filter(([id]) => !s.blocked.includes(id));
    const wait = Math.ceil((this.#until - Date.now()) / 60000);
    const valid = this.#validRoute(s,this.#stops);
    const open = !!s.vacuum && rooms.length > 0;
    const why = !s.allowed ? null : startHeld(this.#t, { connected: this.haConnected, valid, waiting: wait > 0,
      asks: !!this.#task, question: this.#question.text, consent: this.#question.consent });
    const title = this.#editing?.name ?? (this.#stops.length > 1 ? this.#t("v4_photo_tour", "Photo trip") : this.#t("v4_spot_new", "New photo"));
    const count = this.#count;
    return html`<div class="stack tour">
      ${pageTitle(title, this.#backTo(), this.#busy, () => this.#leave())}
      ${!open ? html`<p>${this.#t("v4_photo_no_stops", "The robot can't go anywhere yet. Check the robot, the current map and Photo privacy.")}</p>` : html`
        ${spotPage(this.#t, {
          stops:this.#stops, selected:this.#selected, count, busy:this.#busy, mapped:!!this.mapData,
          name:stop => this.#stopName(s, stop), placed:stop => this.#at(stop)?.heading != null,
          rooms:rooms.filter(([id]) => this.mapData && mapRooms(this.mapData).some(room => room.id === id)), saved:this.#views(s), tasks:s.allowed ? s.tasks : {}, question:this.#question,
          select:stop => { this.#message = ""; this.#choose(stop); this.#refocus(); },
          remove:stop => { this.#stops.splice(this.#stops.indexOf(stop), 1); this.#choose(this.#stops.length === 1 ? this.#stops[0]! : null); this.#edited(); this.#refocus(); },
          move:(stop, by) => this.#move(stop, by), turn:by => { const at = this.#selected && this.#at(this.#selected); if (at?.heading != null) this.#aim(at.heading + by); },
          pick:choice => { this.#pick(choice); this.#refocus(); }, look:n => { this.#selected!.look_around = n; this.#edited(); },
          ask:change => { this.#question = { ...this.#question, consent:false, ...change }; this.requestUpdate(); },
        })}
        ${this.#stops.length && !valid ? html`<p role="alert">${this.#t("v4_tours_stale", "Remove unavailable spots or check Photo privacy before starting.")}</p>` : nothing}
        ${s.allowed && wait > 0 ? html`<p role="status">${this.#t("v4_photo_delay", "Next trip available in about {minutes} min.", { minutes: wait })}</p>` : nothing}`}
      ${this.#routeTools(valid)}
      ${!s.allowed ? html`<p>${this.#t("v4_photo_off", "Photo trips are off. Turn them on, and choose any rooms to leave out.")}</p>` : nothing}
      <div class="row footer">
        ${open ? this.#saveControls(s) : nothing}
        ${!s.allowed ? html`<button class="ms-btn ms-btn--primary" ?disabled=${this.#busy} @click=${() => this.#open("privacy")}>${this.#t("v4_photo_set_up", "Set up photo trips")}</button>`
          : open && !(this.#showSave && valid) ? html`<button class="ms-btn ms-btn--primary" ?disabled=${this.#busy || !this.haConnected || wait > 0 || !this.#eligible(s)}
          aria-describedby=${count || why ? "start-why" : "spot-hint"} @click=${() => void this.#start("trip")}>${count > 1 ? this.#t("v4_photo_take_all", "Take {count} photos", { count }) : this.#t("v4_photo_take", "Take photo")}</button>` : nothing}
      </div>
      ${s.allowed && open && !(this.#showSave && valid) ? html`<p class="why" id="start-why">${why ?? (!count ? nothing : count > 1 ? this.#t("v4_spot_then_many", "The robot visits each spot, then docks.") : this.#t("v4_spot_then", "The robot goes there, takes the photo, then docks."))}</p>` : nothing}
    </div>`;
  }

  #live(s: Settings) {
    return tourLive(this.#t, {
      progress:s.progress ?? null, running:s.running, failed:this.#failed || !this.haConnected, offline:!this.haConnected, stopping:this.#stopping, stop:() => void this.#stop(), ...this.#opener,
    });
  }

  #result() {
    return this.#done ? tourResult(this.#t, this.#done, () => { this.#done = null; this.requestUpdate(); }, this.#opener) : nothing;
  }

  protected override render() {
    const s = this.#state;
    if (this.#failed && !this.#tour && !s?.running) return html`<p class="ms-meta">${this.#t("v4_photo_controls_failed", "Couldn't load photo controls.")}
      <button class="ms-btn" @click=${() => void this.#load()}>${this.#t("v4_retry", "Try again")}</button></p>`;
    if (!s) return nothing;
    return html`<div class="stack" @keydown=${this.#escape}>
      ${this.#tour || s.running ? this.#live(s)
        : this.#mode === "privacy" ? this.#privacy(s) : this.#mode === "tour" ? this.#builder(s)
        : html`${this.#result()}<div class="row">
          <button class="ms-btn ms-btn--primary" ?disabled=${this.#busy} @click=${() => this.#resumeCheck()}>${this.#t("v4_photo_new", "Choose a spot")}</button>
          <button class="ms-btn ms-btn--secondary take" ?disabled=${this.#busy || !this.haConnected || !s.button} title=${this.#t("v4_photo_now_help", "From where the robot is")} @click=${() => void this.#start("photo")}>${icon(mdiCameraOutline)}${this.#t("v4_photo_now", "Take photo now")}</button>
          ${this.hasPhotos ? html`<button class="ms-btn compact browse" type="button" @click=${() => this.dispatchEvent(new Event("photo-browse"))}>${this.#t("v4_photos_browse", "Browse")}</button>` : nothing}
        </div>${s.vacuum && this.mapData ? html`<p class="ms-meta">${this.#t("v4_photo_tap", "Tap the map to send the robot, or take a photo from where it is now.")}</p>` : nothing}${this.#library(s)}
        ${privacyButton(this.#t("v4_photo_privacy", "Photo privacy"), this.#busy, () => this.#open("privacy"))}${!s.button ? html`<p class="ms-meta">${this.#t("v4_photo_enable", "Check that the robot is online and its Take photo button is enabled in Home Assistant.")}</p>` : nothing}`}
      ${!this.#busy && !s.running && !this.#tour && this.#mode === "home" && (!s.button || !s.vacuum || !Object.keys(s.rooms).length)
        ? html`<p class="ms-meta" role="status">${!s.button ? nothing : !s.vacuum
          ? this.#t("v4_photo_robot_wait", "The robot needs to be connected to go to a spot.")
          : this.#t("v4_photo_rooms_wait", "The room map is needed to go to a spot.")}
          <button class="ms-btn" @click=${() => void this.#load()}>${this.#t("v4_photo_retry_controls", "Reload photo controls")}</button></p>` : nothing}
      ${!this.#message ? nothing : this.#message === this.#alertText ? html`<p class="feedback notice" data-tone="error" role="alert">${messageText(this.#message)}</p>` : html`<p class="feedback notice" role="status">${messageText(this.#message)}</p>`}
      ${(this.#tour || s.running) && this.#failed ? html`<button class="ms-btn" @click=${() => void this.#load()}>${this.#t("v4_retry", "Try again")}</button>` : nothing}
    </div>`;
  }
}
if (!customElements.get("matic-photo-actions-v4")) customElements.define("matic-photo-actions-v4", PhotoActions);
