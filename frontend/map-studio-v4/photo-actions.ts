import type { SceneMetadata } from "./backend-contracts";
import { LitElement, html, nothing, type PropertyValues } from "lit";
import { BackendError, type MaticBackend } from "./backend";
import type { DateFormat, Localize, PhotoMarks } from "./contracts";
import type { RouteMarks } from "./photo-route-marks";
import { actionStyles } from "./photo-actions-styles";
import { alertStyles, messageStyles } from "./message-styles";
import { inMessage, messageText } from "./message-text";
import { NUDGE, cameraStyles, type Stop, type Pose } from "./tour-camera";
import { mapRooms, nearestOrder, roomAt, roomCenter, routeMarks, routeStops, tapped } from "./photo-route-map";
import { PageHistory } from "./page-history";
import { pageTitle, privacyButton, privacyForm, privacyStyles } from "./photo-privacy";
import { REFUSALS } from "./viewpoint-editor";
import { photoReason, routeRefusal } from "./photo-reasons";
import { mdiArrowDown, mdiArrowUp, mdiCameraOutline, mdiTrashCanOutline } from "@mdi/js";
import { icon, iconClose, iconChevronDown } from "./icons";
import { controls } from "./controls";
import { selectControls } from "./select-controls";
import { formControls } from "./form-controls";
import { formatDateTime, translate } from "./localize";
import { base, tokens } from "./tokens";
import { lastCheckKey, readLastCheck, writeLastCheck } from "./tour-library";
import { MAX_CHECK_PHOTOS, type GalleryRoute, type PhotoGallery } from "./photo-gallery-data";
import { draftRoute, drafts, offlineDraftOwners, type CheckDraft } from "./photo-draft";
import { settings, startHeld, type Settings } from "./photo-controls-data";
import { confirmDelete, lastOfRoute, routeList, routeListStyles, type RouteRow } from "./photo-route-list";
import { onPhotoDeleted } from "./photo-deletions";
import { checkRows, liveStyles, tourLive, tourResult, withoutDeleted, type CheckResult, type TourDone } from "./tour-live";

type StartKind = "photo" | "check" | GalleryRoute;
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
  /** Where the map was last tapped, to start or build a check. */
  tap: PhotoMarks["tap"] = null;

  static override styles = [tokens, base, controls, selectControls, formControls, cameraStyles, privacyStyles, liveStyles, routeListStyles, messageStyles, alertStyles, actionStyles];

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
  /** A closed check's picked stops, for New photo check. Another robot, map or floor drops them, as does leaving Photos. */
  #closed: CheckDraft | null = null;
  #selected: Stop | null = null;
  #savingName = "";
  #naming = false;
  /** The next map tap places the selected stop instead of aiming it. */
  #moving = false;
  #saveError = "";
  #dragged = false;
  #choose(stop: Stop | null) {
    this.#selected = stop;
    this.#moving = false;
    this.#savingName = this.#saveError = "";
    this.#naming = false;
    this.requestUpdate();
  }

  /** The last check run without saving it, kept in this browser. */
  #last: Stop[] | null = null;
  #libraryKey: string | null = null;
  /** The saved route being edited. */
  #editing: GalleryRoute | null = null;
  /** The route Delete was pressed for, until confirmed. */
  #confirmDelete: GalleryRoute | null = null;
  #routeName = "";
  #showSave = false;

  #remember(stops: Stop[] | null) {
    if (!this.#libraryKey || !this.mapKey) return true;
    const kept = writeLastCheck(this.#libraryKey, this.mapKey, stops);
    this.#last = readLastCheck(this.#libraryKey, this.mapKey);
    return kept;
  }

  /** The route the stops on screen still match, so running them runs the route. */
  #unchanged() {
    const route = this.#editing;
    return route && this.mapKey && JSON.stringify(routeStops(route, this.mapKey)) === JSON.stringify(this.#stops) ? route : null;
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
      this.#message = this.#alertText = gone
        ? this.#t("v4_route_gone", "This route was deleted in Home Assistant. Save it again to keep it.")
        : routeRefusal(this.#t, error instanceof BackendError ? error.code : undefined) ?? failed;
    } finally {
      if (!signal.aborted) { this.#busy = false; this.requestUpdate(); }
    }
  }

  #forget(route: GalleryRoute) {
    this.#editing = null;
    this.#confirmDelete = null;
    this.#setRoutes(this.gallery.routes.filter(item => item.id !== route.id));
  }

  async #saveRoute(event: Event) {
    event.preventDefault();
    const name = this.#routeName.trim();
    if (!name || this.#busy || !this.haConnected || !this.#state || !this.#validRoute(this.#state,this.#stops)) return;
    const { signal } = this.#life;
    const editing = this.#editing;
    await this.#changeRoute(async () => {
      const { saveRoute } = await import("./photo-changes");
      const saved = await saveRoute(this.backend, this.entryId, editing?.id ?? null, {name, stops:this.#stops}, signal);
      if (signal.aborted) return;
      this.#editing = saved;
      this.#stops = routeStops(saved, this.mapKey!);
      this.#showSave = false;
      this.#setRoutes([...this.gallery.routes.filter(route => route.id !== saved.id), saved]);
      this.#message = editing ? this.#t("v4_route_updated", "Route updated.")
        : this.#t("v4_route_saved", "Route saved. It also has a button in Home Assistant, ready for dashboards and automations.");
    }, this.#t("v4_route_save_failed", "Couldn't save the route. Check the connection and try again."));
  }

  async #deleteRoute(route: GalleryRoute) {
    if (this.#busy || !this.haConnected) return;
    const { signal } = this.#life;
    await this.#changeRoute(async () => {
      const { deleteRoute } = await import("./photo-changes");
      await deleteRoute(this.backend, this.entryId, route.id, signal);
      if (signal.aborted) return;
      this.#forget(route);
      this.#clear();
      this.#open("home");
      this.#message = this.#t("v4_route_deleted", "{name} was deleted.", {name:inMessage(route.name)});
    }, this.#t("v4_route_delete_failed", "Couldn't delete the route. Check the connection and try again."));
  }

  #edit(stops: Stop[], route: GalleryRoute | null) {
    if (this.#busy) return;
    this.#clear();
    this.#done = null;
    this.#editing = route;
    this.#stops = structuredClone(stops);
    this.#closed = null;
    if (this.draftOwner) drafts.delete(this.draftOwner);
    this.#open("tour");
  }

  #here(route: GalleryRoute) {
    return !!this.mapKey && route.missionId === this.gallery.map?.missionId;
  }

  #ready(s: Settings, route: GalleryRoute) {
    return this.#here(route) && !!s.vacuum && s.allowed && !s.running && this.#validRoute(s, routeStops(route, this.mapKey!));
  }

  get #opener() {
    return { previews:this.previews, open:(photo: string, opener: HTMLElement) =>
      this.dispatchEvent(new CustomEvent("photo-open", {detail:{photo, opener}})) };
  }

  /** Saved routes, each ready to start, and the last check that wasn't saved. */
  #library(s: Settings) {
    const { routes } = this.gallery;
    const last = this.#last;
    const again = last && !routes.some(route => this.#here(route) && JSON.stringify(routeStops(route, this.mapKey!)) === JSON.stringify(last)) ? last : null;
    const wait = Math.ceil((this.#until - Date.now()) / 60000);
    const review = this.#t("v4_tours_review", "Review unavailable stops");
    const rows = routes.map((route): RouteRow => {
      const here = this.#here(route), { map } = this.gallery, elsewhere = !!map && route.missionId !== map.missionId;
      const photo = lastOfRoute(this.gallery, route.id);
      return {
        name:route.name, openable:here, ready:this.haConnected && wait <= 0 && this.#ready(s, route), forget:null,
        detail:elsewhere ? this.#t("v4_route_other_floor", "On another floor") : !here ? this.#t("v4_route_map", "The robot's map is unavailable. Try again shortly.")
          : s.allowed && !this.#validRoute(s, routeStops(route, this.mapKey!)) ? review : route.stops.map(stop => stop.label).join(", "),
        last:photo && {photo:photo.id, when:formatDateTime(photo.capturedAt, this.dates, {dateStyle:"medium", timeStyle:"short"})},
        edit:() => this.#edit(routeStops(route, this.mapKey!), route), start:() => void this.#start(route),
        remove:elsewhere ? () => void this.#askDelete(route) : null,
      };
    });
    if (again) rows.push({
      name:this.#t("v4_tours_again", "Run again"), openable:true, ready:false, last:null, start:() => {}, remove:null,
      detail:this.#validRoute(s, again) ? again.map(stop => this.#stopName(s, stop)).join(", ") : review,
      edit:() => this.#edit(again, null), forget:() => { this.#remember(null); this.requestUpdate(); },
    });
    return html`${routeList(this.#t, rows, this.#opener, {busy:this.#busy,
      note:routes.length && wait > 0 ? this.#t("v4_photo_delay", "Next check available in about {minutes} min.", { minutes: wait }) : null})}${this.#deleteConfirm()}`;
  }

  #saveControls(s: Settings) {
    if (!this.mapKey || !this.#validRoute(s,this.#stops) || (this.#unchanged() && !this.#showSave)) return nothing;
    if (!this.#showSave) return html`<button class="ms-btn compact save-route" ?disabled=${this.#busy || !this.haConnected} @click=${async () => {
      this.#routeName = this.#editing?.name ?? "";
      this.#showSave = true;
      this.#message = "";
      this.requestUpdate();
      await this.updateComplete;
      this.renderRoot.querySelector<HTMLInputElement>(".name-tour input")?.focus();
    }}>${this.#editing ? this.#t("v4_route_update", "Update route") : this.#t("v4_route_save", "Save route")}</button>`;
    return html`<form class="name-tour stack" @submit=${(event: Event) => void this.#saveRoute(event)}>
      <input type="text" required maxlength="64" pattern=".*\\S.*" .value=${this.#routeName} ?disabled=${this.#busy}
        placeholder=${this.#t("v4_route_name", "Route name")} aria-label=${this.#t("v4_route_name", "Route name")}
        @input=${(e: Event) => { this.#routeName = (e.target as HTMLInputElement).value; }}>
      <p class="ms-meta">${this.#t("v4_route_private", "Home Assistant keeps the stops and camera angles. AI questions aren't saved.")}</p>
      <div class="row"><button type="button" class="ms-btn" ?disabled=${this.#busy} @click=${() => { this.#showSave = false; this.#message = ""; this.requestUpdate(); }}>
        ${this.#t("v4_photo_cancel", "Cancel")}</button>
        <button class="ms-btn ms-btn--primary" ?disabled=${this.#busy || !this.haConnected}>${this.#t("v4_camera_save", "Save")}</button></div>
    </form>`;
  }

  async #askDelete(route: GalleryRoute) {
    this.#confirmDelete = route;
    this.requestUpdate();
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLButtonElement>(".confirm-delete button")?.focus();
  }

  #deleteConfirm() {
    const route = this.#confirmDelete;
    if (!route) return nothing;
    return confirmDelete(this.#t, route.name, { busy:this.#busy, connected:this.haConnected,
      keep:() => { this.#confirmDelete = null; this.requestUpdate(); }, remove:() => void this.#deleteRoute(route) });
  }

  /** Rename and Delete for the saved route on screen. */
  #routeTools(editable: boolean) {
    const route = this.#editing;
    if (!route || (this.#showSave && editable)) return nothing;
    return this.#confirmDelete ? this.#deleteConfirm()
      : html`<div class="row route-tools">${editable && this.#unchanged() ? html`<button class="ms-btn" ?disabled=${this.#busy} @click=${() => { this.#routeName = route.name; this.#showSave = true; this.requestUpdate(); }}>${this.#t("v4_route_rename", "Rename")}</button>` : nothing}
        <button class="ms-btn ms-btn--danger" ?disabled=${this.#busy} @click=${() => void this.#askDelete(route)}>${this.#t("v4_route_delete", "Delete route")}</button></div>`;
  }

  #task = "";
  #question = "";
  #consent = false;
  #busy = false;
  #stopping = false;
  #message = "";
  /** The message, when it reports a problem rather than a change. */
  #alertText = "";
  /** The check this browser just finished, shown until dismissed. */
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
      this.#consent = false;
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
    this.#task = this.#question = this.#message = "";
    this.#consent = false;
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
    // This card shows the check's photos, so the gallery leaves that album out below.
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

  // A saved route or the last check left as it was opens again from its own row, so New photo check starts empty.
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
    if (draft && this.#state?.allowed && draft.key === this.#libraryKey && draft.revision === this.#state.revision
      && this.#validRoute(this.#state, draft.stops)) {
      this.#stops = draft.stops;
      this.#editing = draftRoute(draft, this.gallery.routes);
    }
    this.#open("tour");
  }

  #open(mode: Mode) {
    this.#message = "";
    if (mode === "tour") this.#done = null;
    if (mode === "privacy") { this.#returnTo = this.#mode; this.#consent = false; }
    this.#choose(null);
    this.#showSave = false;
    this.#mode = mode;
    if (mode === "privacy" && this.#state) this.#draft = structuredClone(this.#state);
    this.requestUpdate();
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>("h3, .row button")?.focus());
  }

  async #save(event: SubmitEvent) {
    event.preventDefault();
    if (this.#busy || !this.haConnected || !this.#draft) return;
    const { revision, allowed, blocked, seconds } = this.#draft;
    const { signal } = this.#life;
    this.#busy = true;
    this.#message = "";
    this.requestUpdate();
    try {
      const updated = await this.#request({ method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision, allowed, blocked, seconds }) });
      if (signal.aborted) return;
      this.#set(updated);
      this.#stops = this.#stops.filter(stop => "room" in stop ? !updated.blocked.includes(stop.room)
        : this.#views(updated).some(view => view.id === stop.viewpoint));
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
        this.#message = this.#t("v4_live_changed", "The check changed. Look at the current check before stopping it.");
        await this.#load();
        return;
      }
      if (this.#tour && !current.running) {
        this.#message = this.#t("v4_photo_stop_check", "The robot hasn't confirmed this check. Check its status and try Stop again if needed.");
        return;
      }
      if (current.running && (!current.vacuum || current.vacuum !== this.#state?.vacuum)) throw new Error("robot-changed");
      if (current.running && current.vacuum) {
        await this.backend.service("vacuum", "stop", {}, current.vacuum, { acknowledgementTimeout: "mutation" });
      }
      if (!signal.aborted) await this.#load();
    } catch {
      if (!signal.aborted) this.#message = this.#alertText = this.#t("v4_photo_stop_failed", "Stop wasn't confirmed, so the check may still be running. Check the robot, then press Stop check again.");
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
      (!this.#task || (Object.hasOwn(state.tasks, this.#task) && this.#question.trim() && this.#consent));
  }

  #views(state: Settings) {
    return this.gallery.viewpoints.filter(v => v.missionId === this.gallery.map?.missionId &&
      Object.hasOwn(state.rooms, v.roomId) && !state.blocked.includes(v.roomId));
  }

  /** Whether Home Assistant still has the route as shown here. If not, shows what it has now. */
  #stillSaved(route: GalleryRoute, routes: readonly GalleryRoute[]) {
    const now = routes.find(({id}) => id === route.id);
    if (JSON.stringify(now) === JSON.stringify(route)) return true;
    this.#setRoutes(routes);
    this.#clear();
    this.#open("home");
    this.#message = this.#alertText = now ? this.#t("v4_route_changed", "This route changed in Home Assistant, so the check didn't start. Look at its stops, then start it again.")
      : routeRefusal(this.#t, "photo_route_unknown")!;
    return false;
  }

  async #start(kind: StartKind) {
    const state = this.#state;
    const saved = typeof kind === "object" ? kind : null;
    const tour = kind !== "photo";
    const route = saved ?? (tour ? this.#unchanged() : null);
    const eligible = (now: Settings) => saved ? this.#ready(now, saved) : tour ? this.#eligible(now) : !!now.button;
    if (!state || !this.haConnected || this.#busy || state.running || !eligible(state)) return;
    const { signal } = this.#life;
    const epoch = this.#linkEpoch;
    this.#busy = true;
    this.#done = null;
    this.#message = "";
    this.requestUpdate();
    try {
      const [current, routes] = await Promise.all([this.#request(),
        route && this.backend.photoGallery(this.entryId, signal).then(gallery => gallery.routes)]).catch(error => {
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
      if (route && !this.#stillSaved(route, routes!)) return;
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
      // Running a saved route by its ID names the route in the check's progress and event.
      const data = { ...(route ? { route: route.id } : { stops: this.#stops }), report_failures: true, ...(this.#task
        ? { question: this.#question.trim(), ai_task_entity_id: this.#task } : {}) };
      this.#consent = false;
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
        const last = route ? null : structuredClone(this.#stops);
        const ended = robot.error ? photoReason(this.#t, robot.error.reason, true) : null;
        this.#clear();
        this.#focusResult = !!(this.#done = withoutDeleted({route:route?.name ?? null, rows:checkRows(this.#t, robot), ended}));
        this.#open("home");
        if (last && !this.#remember(last)) {
          this.#message = this.#t("v4_tours_last_failed", "This device couldn't remember the route, so Run again won't offer it. Check browser storage before the next check.");
        }
      }
      if (this.#stops.length) void this.refresh(false); else await this.refresh(false); // Stops left by a refused check outlive Photos.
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

  #backTo = (check = false) => this.#t("v4_back_to", "Back to {name}", { name: check ? this.#t("v4_photo_tour", "Photo check") : this.#t("v4_photos", "Photos") });

  #privacy(s: Settings) {
    return privacyForm(s, this.#draft!, this.#busy || !this.haConnected, this.#t, () => { this.#message = ""; this.requestUpdate(); }, null, event => void this.#save(event), () => void this.#reloadPrivacy(),
      pageTitle(this.#t("v4_photo_privacy", "Photo privacy"), this.#backTo(this.#returnTo === "tour"), this.#busy, () => this.#leave()));
  }

  #lock = (kind = "") => privacyButton(this.#t("v4_photo_privacy", "Photo privacy"), this.#busy, () => this.#open("privacy"), kind);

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

  /** Any change to the stops withdraws the consent given for them. */
  readonly #edited = () => { this.#consent = false; this.requestUpdate(); };

  /** A map tap while building: aim or place the stop being adjusted, else add the room or viewpoint tapped. */
  #tapped(point: { readonly x: number; readonly y: number }) {
    const { mapData: map } = this;
    const s = this.#state;
    const key = this.gallery.map?.mapSessionKey;
    if (!map || !s || !key || !s.allowed || this.#mode === "privacy" || this.#busy || s.running) return;
    if (this.#mode === "home") {
      // A tap on a room or viewpoint starts a check there.
      if (!s.vacuum || !tapped(map, this.#views(s), point)) return;
      this.#resumeCheck();
    }
    this.#message = "";
    const active = this.#selected;
    if (active && "room" in active) {
      const { pose } = active;
      const inside = roomAt(map, point)?.id === active.room;
      if (pose && !this.#moving) {
        // Too near the spot to give a direction.
        if (Math.hypot(point.x - pose.x, point.y - pose.y) >= 0.1) pose.heading = Math.atan2(point.y - pose.y, point.x - pose.x);
        this.#edited();
        return;
      }
      if (inside) {
        active.pose = {x:point.x, y:point.y, heading:pose?.heading ?? 0, map_session_key:key};
        active.look_around ??= 1;
        this.#moving = false;
        this.#saveError = "";
        this.#edited();
        return;
      }
      if (this.#moving) {
        this.#saveError = this.#t("v4_camera_no_center", "Choose a spot inside this room on the map.");
        this.requestUpdate();
        return;
      }
    }
    const hit = tapped(map, this.#views(s), point);
    if (!hit) return;
    const view = "roomId" in hit;
    const existing = this.#stops.find(stop => view ? "viewpoint" in stop && stop.viewpoint === hit.id : "room" in stop && stop.room === hit.id);
    if (existing) { this.#choose(existing); return; }
    if (!view && s.blocked.includes(hit.id)) {
      this.#message = this.#t("v4_photo_blocked_named", "Photos are off in {room}. Choose another room.", {room:inMessage(hit.name)});
    } else if (view || Object.hasOwn(s.rooms, hit.id)) this.#add(view ? {viewpoint:hit.id, look_around:1} : {room:hit.id});
    this.requestUpdate();
  }

  #add(...stops: Stop[]) {
    this.#choose(null);
    const room = MAX_CHECK_PHOTOS - this.#count;
    if (room <= 0) this.#message = this.#t("v4_photo_full", "This check has all 12 photos. Remove a stop to add another.");
    else this.#stops.push(...stops.slice(0, room));
    this.#edited();
  }

  /** Every allowed room not yet on the check, each next one the nearest to the last. */
  #addRooms(s: Settings, rooms: readonly string[]) {
    const map = this.mapData;
    const marks = map ? routeMarks(map, this.#views(s), this.#stops, null, []).stops : [];
    const used = new Set(this.#stops.flatMap(stop => "room" in stop ? [stop.room] : []));
    this.#add(...nearestOrder(map, rooms.filter(id => !used.has(id)), marks.at(-1) ?? null).map(room => ({room})));
  }

  #sentMarks = "null";
  /** Draw the check on the map while it is built or runs from here. */
  #showRoute(tapUsed: boolean) {
    const s = this.#state;
    const marks: RouteMarks | null = !s?.allowed || !this.mapData || this.#failed || !this.isConnected ? null
      : this.#mode === "tour" ? routeMarks(this.mapData, this.#views(s), this.#stops, this.#selected, s.blocked)
      // Nothing to draw on the landing page, but a tap there starts a check.
      : this.#mode === "home" && s.vacuum && !s.running && !this.#tour ? {stops:[], closed:[]} : null;
    const next = JSON.stringify(marks);
    if (next === this.#sentMarks && !tapUsed) return;
    this.#sentMarks = next;
    this.dispatchEvent(new CustomEvent("photo-route", {detail:marks}));
  }

  #move(stop: Stop, to: number, edit: () => void) {
    const from = this.#stops.indexOf(stop);
    if (this.#busy || from < 0 || to < 0 || to >= this.#stops.length) return;
    this.#stops.splice(from, 1);
    this.#stops.splice(to, 0, stop);
    edit();
  }

  async #saveCamera(pose: Pose) {
    if (this.#busy || !this.#savingName.trim() || pose.map_session_key !== this.gallery.map?.mapSessionKey) return;
    const { signal } = this.#life;
    this.#busy = true;
    this.#saveError = "";
    this.requestUpdate();
    try {
      const saved = await this.backend.saveViewpoint(this.entryId, { ...pose, name:this.#savingName.trim() });
      if (signal.aborted) return;
      this.dispatchEvent(new CustomEvent("viewpoints-changed", {detail:[...this.gallery.viewpoints, saved]}));
      this.#naming = false;
      this.#savingName = "";
      this.#saveError = this.#t("v4_camera_saved", "Viewpoint saved.");
    } catch (error) {
      if (signal.aborted) return;
      const reason = error instanceof BackendError ? REFUSALS[error.code] : undefined;
      this.#saveError = reason ? this.#t(...reason) : this.#t("v4_camera_save_error", "Couldn't save this viewpoint. Your stop is still in the check.");
    } finally {
      if (!signal.aborted) { this.#busy = false; this.requestUpdate(); }
    }
  }

  #adjust(s: Settings, stop: Stop, edit: () => void) {
    const index = this.#stops.indexOf(stop);
    const saved = "viewpoint" in stop ? this.#views(s).find(v => v.id === stop.viewpoint) : null;
    const id = "room" in stop ? stop.room : saved?.roomId;
    const map = this.mapData;
    const key = this.gallery.map?.mapSessionKey;
    const room = map ? mapRooms(map).find(r => r.id === id) : undefined;
    const pose = "room" in stop ? stop.pose : null;
    const count = stop.look_around ?? 1;
    const replace = (next: Stop) => {
      this.#stops[index] = next;
      this.#choose(next);
      edit();
    };
    const precise = () => {
      if (!room || !map || !key) return;
      const center = roomCenter(map, room);
      const point = saved ?? (roomAt(map, center)?.id === room.id ? center : null);
      if (!point) { this.#moving = true; this.#saveError = this.#t("v4_camera_no_center", "Choose a spot inside this room on the map."); this.requestUpdate(); return; }
      replace({room:room.id, pose:{x:point.x, y:point.y, heading:saved?.heading ?? 0, map_session_key:key}, look_around:count});
    };
    const nudge = (event: KeyboardEvent) => {
      const dx = Number(event.key === "ArrowRight") - Number(event.key === "ArrowLeft");
      const dy = Number(event.key === "ArrowUp") - Number(event.key === "ArrowDown");
      if (!pose || !map || (!dx && !dy)) return;
      event.preventDefault();
      const next = {x:pose.x + dx*NUDGE, y:pose.y + dy*NUDGE};
      if (roomAt(map, next)?.id === id) { Object.assign(pose, next); edit(); }
    };
    const degrees = pose ? Math.round(pose.heading*180/Math.PI + 3600)%360 : 0;
    const tool = (path: string, label: string, off: boolean, act: () => void) => html`<button class="ms-btn compact tool" aria-label=${label} title=${label}
      ?disabled=${this.#busy || off} @click=${act}>${icon(path)}</button>`;
    return html`<section class="adjust stack">
      <div class="row"><bdi class="grow">${index+1}. ${saved?.name ?? s.rooms[id ?? ""]}</bdi>
        <button class="ms-btn ms-btn--primary compact" ?disabled=${this.#busy} @click=${() => this.#choose(null)}>${this.#t("v4_camera_done", "Done")}</button></div>
      ${room && key ? html`<div class="row ms-segmented">
        <button class="ms-btn" aria-pressed=${String(!pose && !saved)} ?disabled=${this.#busy}
          @click=${() => replace({room:room.id})}>${this.#t("v4_camera_auto", "Automatic")}</button>
        <button class="ms-btn" aria-pressed=${String(!!pose)} ?disabled=${this.#busy}
          @click=${() => { if (!pose) precise(); }}>${this.#t("v4_camera_precise", "Set position")}</button>
      </div>` : nothing}
      ${pose ? html`<p class="ms-meta" role="status">${this.#moving ? this.#t("v4_camera_move_hint", "Tap where the robot should stand, or use the arrow keys.")
          : this.#t("v4_camera_hint", "Tap the map to point the camera.")}</p>
        <div class="row"><button class="ms-btn ms-btn--secondary compact" aria-pressed=${String(this.#moving)} ?disabled=${this.#busy} @keydown=${nudge}
          @click=${() => { this.#moving = !this.#moving; this.#saveError = ""; this.requestUpdate(); }}>${this.#t("v4_viewpoint_move", "Move")}</button>
          <input type="range" min="0" max="359" step="1" .value=${String(degrees)}
          aria-label=${this.#t("v4_camera_direction", "Camera direction")} aria-valuetext=${`${degrees}°`} ?disabled=${this.#busy}
          @input=${(e: Event) => { pose.heading = Number((e.target as HTMLInputElement).value)*Math.PI/180; edit(); }}>
          <select class="ms-select" style="width:auto" ?disabled=${this.#busy} aria-label=${this.#t("v4_photo_turns", "Photos at this viewpoint")}
            @change=${(e: Event) => { stop.look_around = Number((e.target as HTMLSelectElement).value); edit(); }}>
            ${[1,2,3,4].map(n => html`<option value=${n} ?selected=${count === n} ?disabled=${this.#count-count+n>MAX_CHECK_PHOTOS}>
              ${n === 1 ? this.#t("v4_photo_single", "1 photo") : this.#t("v4_photo_multiple", "{count} photos", {count:n})}</option>`)}
          </select></div>
        ${this.#naming ? html`<form class="row" @submit=${(e: Event) => { e.preventDefault(); void this.#saveCamera(pose); }}>
          <input type="text" class="grow" maxlength="64" required pattern=".*\\S.*" ?disabled=${this.#busy}
            aria-label=${this.#t("v4_camera_name", "Viewpoint name")} placeholder=${this.#t("v4_camera_name", "Viewpoint name")}
            .value=${this.#savingName} @input=${(e: Event) => { this.#savingName = (e.target as HTMLInputElement).value; }}>
          <button class="ms-btn ms-btn--secondary" ?disabled=${this.#busy}>${this.#t("v4_camera_save", "Save")}</button>
        </form>` : nothing}` : nothing}
      ${this.#saveError ? html`<p role="status">${this.#saveError}</p>` : nothing}
      <div class="row tools">
        ${pose && !this.#naming ? html`<button class="ms-btn keep" ?disabled=${this.#busy} @click=${async () => {
          this.#naming = true; this.requestUpdate(); await this.updateComplete;
          this.renderRoot.querySelector<HTMLInputElement>(".adjust input[type=text]")?.focus();
        }}>${this.#t("v4_camera_keep", "Save as viewpoint")}</button>` : html`<span class="keep"></span>`}
        ${this.#stops.length > 1 ? html`${tool(mdiArrowUp, this.#t("v4_camera_earlier", "Earlier"), !index, () => this.#move(stop,index-1,edit))}
          ${tool(mdiArrowDown, this.#t("v4_camera_later", "Later"), index === this.#stops.length-1, () => this.#move(stop,index+1,edit))}` : nothing}
        ${tool(mdiTrashCanOutline, this.#t("v4_camera_remove", "Remove"), false, () => { this.#stops.splice(index,1); this.#choose(null); edit(); })}
      </div>
    </section>`;
  }

  #stopName(s: Settings, stop: Stop) {
    if (!this.#validRoute(s,[stop])) return this.#t("v4_tours_missing", "Unavailable stop");
    return "room" in stop ? s.rooms[stop.room]! : this.#views(s).find(v => v.id === stop.viewpoint)?.name ?? "";
  }

  #route(s: Settings, edit: () => void) {
    return html`<ol class="route" aria-label=${this.#t("v4_live_stops", "Stops")}>${this.#stops.map((stop, index) => html`
      <li class="row stop" data-stop=${index}>
        <button type="button" class="grow handle" ?disabled=${this.#busy}
          @pointerdown=${(e: PointerEvent) => { this.#dragged = false; if (e.isPrimary) (e.currentTarget as Element).setPointerCapture(e.pointerId); }}
          @pointerup=${(e: PointerEvent) => {
            const hit = this.shadowRoot?.elementFromPoint(e.clientX,e.clientY)?.closest("[data-stop]");
            const to = Number(hit?.getAttribute("data-stop"));
            if (hit && to !== index) { this.#dragged = true; this.#move(stop, to, edit); }
          }}
          @click=${(e: MouseEvent) => { if (!e.detail || !this.#dragged) this.#choose(stop); }}>
          <span class="number" aria-hidden="true">${index + 1}</span><span class="ms-sr-only">${index + 1}.</span>
          <bdi>${this.#stopName(s, stop)}</bdi>
          ${"room" in stop && stop.pose ? html`<span class="aim">${this.#t("v4_camera_set", "Camera set")}</span>` : nothing}</button>
        ${"viewpoint" in stop ? html`<select class="ms-select" aria-label=${this.#t("v4_photo_turns", "Photos at this viewpoint")}
          ?disabled=${this.#busy} @change=${(e: Event) => { stop.look_around = Number((e.target as HTMLSelectElement).value); edit(); }}>
          ${[1,2,3,4].map(n => html`<option value=${n} ?selected=${stop.look_around === n}
            ?disabled=${this.#count - stop.look_around + n > MAX_CHECK_PHOTOS}>${n === 1 ? this.#t("v4_photo_single", "1 photo") : this.#t("v4_photo_multiple", "{count} photos", { count: n })}</option>`)}
        </select>` : nothing}
        <button class="ms-btn compact" aria-label=${this.#t("v4_photo_remove", "Remove stop {number}", { number: index + 1 })}
          ?disabled=${this.#busy} @click=${() => { this.#stops.splice(index, 1); this.#choose(null); edit(); }}>${icon(iconClose)}</button>
      </li>`)}</ol>`;
  }

  #builder(s: Settings) {
    const views = this.#views(s);
    const rooms = Object.keys(s.rooms).filter(id => !s.blocked.includes(id));
    const wait = Math.ceil((this.#until - Date.now()) / 60000);
    const edit = this.#edited;
    const onMap = !!this.mapData && mapRooms(this.mapData).some(room => Object.hasOwn(s.rooms, room.id));
    const left = rooms.filter(id => !this.#stops.some(stop => "room" in stop && stop.room === id));
    const valid = this.#validRoute(s,this.#stops);
    const why = startHeld(this.#t, { connected: this.haConnected, stops: this.#stops.length, valid, waiting: wait > 0,
      asks: !!this.#task, question: this.#question, consent: this.#consent });
    return html`<div class="stack tour">
      ${pageTitle(this.#editing?.name || this.#t("v4_photo_tour", "Photo check"), this.#backTo(), this.#busy, () => this.#leave(), this.#lock("tool"))}
      ${!s.allowed ? html`<p>${this.#t("v4_photo_off", "Photo checks are off. Turn them on, and choose any rooms to leave out.")}</p><button class="ms-btn ms-btn--primary" ?disabled=${this.#busy} @click=${() => this.#open("privacy")}>${this.#t("v4_photo_set_up", "Set up photo checks")}</button>`
        : !s.vacuum || !rooms.length ? html`<p>${this.#t("v4_photo_no_stops", "No stops available. Check the robot, current map and no-photo rooms.")}</p>`
        : html`<p class="ms-meta" ?hidden=${!!this.#selected}>${!onMap ? this.#t("v4_photo_route_list", "Add stops in the order to visit. The robot docks after the last photo.")
          : this.#stops.length ? this.#t("v4_camera_tap", "Tap more rooms to add them, or tap a stop to aim its camera.")
          : this.#t("v4_photo_route", "Tap rooms on the map in the order to visit. The robot docks after the last photo.")}</p>
        ${this.#selected && this.#stops.includes(this.#selected) ? this.#adjust(s, this.#selected, edit) : nothing}
        ${this.#stops.length && !valid ? html`<p role="alert">${this.#t("v4_tours_stale", "Remove unavailable stops or check Photo privacy before starting.")}</p>` : nothing}
        ${this.#route(s, edit)}
        <div class="row">
          ${this.#count < MAX_CHECK_PHOTOS ? html`<div class="picker grow"><select class="ms-select" aria-label=${this.#t("v4_photo_add", "Add a stop")} ?disabled=${this.#busy}
            @change=${(e: Event) => {
              const select = e.target as HTMLSelectElement;
              const id = select.value.slice(2);
              if (id) this.#add(select.value.startsWith("r:") ? { room: id } : { viewpoint: id, look_around: 1 });
              select.selectedIndex = 0;
            }}>
            <option value="">${this.#t("v4_photo_add", "Add a stop")}</option>
            <optgroup label=${this.#t("v4_photo_rooms", "Rooms")}>${rooms.map(id => html`<option value=${"r:" + id}>${s.rooms[id]}</option>`)}</optgroup>
            ${views.length ? html`<optgroup label=${this.#t("v4_photo_views", "Viewpoints")}>${views.map(v => html`<option value=${"v:" + v.id}>${v.name}</option>`)}</optgroup>` : nothing}
          </select></div>
          ${left.length > 1 ? html`<button class="ms-btn ms-btn--secondary compact" ?disabled=${this.#busy} @click=${() => this.#addRooms(s, rooms)}>${this.#stops.length ? this.#t("v4_photo_add_rest", "Add the other rooms") : this.#t("v4_photo_add_all", "Add every room")}</button>` : nothing}` : nothing}
          <p class="ms-meta compact" role="status">${this.#t("v4_photo_budget", "{count} of 12 photos", { count: this.#count })}</p>
        </div>
        ${this.#stops.some(stop => (stop.look_around ?? 1) > 1) ? html`<p>${this.#t("v4_photo_turn_warn", "The robot turns between photos. Check that it can't see into private rooms.")}</p>` : nothing}
        <details><summary>${this.#t("v4_photo_ask", "Ask AI about each photo")}${icon(iconChevronDown)}</summary>
        <div class="stack">
        ${Object.keys(s.tasks).length ? html`<label>${this.#t("v4_photo_task", "AI task")}
          <select class="ms-select" ?disabled=${this.#busy} @change=${(e: Event) => { this.#task = (e.target as HTMLSelectElement).value; edit(); }}>
            <option value="">${this.#t("v4_photo_no_ai", "No analysis")}</option>
            ${Object.entries(s.tasks).map(([id, label]) => html`<option value=${id} ?selected=${this.#task === id}>${label} (${id})</option>`)}
          </select></label>` : html`<p>${this.#t("v4_photo_add_ai", "Set up an AI Task entity in Home Assistant to ask a question.")}</p>`}
        ${this.#task ? html`<label>${this.#t("v4_photo_question", "Question")}<textarea maxlength="500" ?disabled=${this.#busy}
          .value=${this.#question} @input=${(e: Event) => { this.#question = (e.target as HTMLTextAreaElement).value; edit(); }}></textarea></label>` : nothing}
        </div></details>
        ${this.#task ? html`<label class="check"><input type="checkbox" ?disabled=${this.#busy} .checked=${this.#consent}
          @change=${(e: Event) => { this.#consent = (e.target as HTMLInputElement).checked; this.requestUpdate(); }}>
          ${this.#t("v4_photo_consent", "Send every full photo and my question to {task} for this check. Its provider may use the cloud.", { task: this.#task })}</label>` : nothing}
        ${wait > 0 ? html`<p role="status">${this.#t("v4_photo_delay", "Next check available in about {minutes} min.", { minutes: wait })}</p>` : nothing}
        `}
      ${this.#routeTools(s.allowed && valid)}
      <div class="row footer">
        ${s.allowed && rooms.length ? this.#saveControls(s) : nothing}
        ${s.allowed && s.vacuum && rooms.length && !(this.#showSave && valid) ? html`<button class="ms-btn ms-btn--primary" ?disabled=${this.#busy || !this.haConnected || wait > 0 || !this.#eligible(s)}
          aria-describedby=${why ? "start-why" : nothing} @click=${() => void this.#start("check")}>${this.#t("v4_photo_start", "Start check")}</button>` : nothing}
      </div>
      ${why && s.allowed && s.vacuum && rooms.length && !(this.#showSave && valid) ? html`<p class="why" id="start-why">${why}</p>` : nothing}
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
          <button class="ms-btn ms-btn--primary" ?disabled=${this.#busy} @click=${() => this.#resumeCheck()}>${this.#t("v4_photo_new", "New photo check")}</button>
          <div class="pair"><button class="ms-btn ms-btn--secondary take" ?disabled=${this.#busy || !this.haConnected || !s.button} @click=${() => void this.#start("photo")}>${icon(mdiCameraOutline)}${this.#t("v4_photo_take", "Take photo")}</button>
          ${this.#lock()}</div>
          ${this.hasPhotos ? html`<button class="ms-btn compact browse" type="button" @click=${() => this.dispatchEvent(new Event("photo-browse"))}>${this.#t("v4_photos_browse", "Browse")}</button>` : nothing}
        </div>${s.allowed && s.vacuum && this.mapData && !this.gallery.routes.length ? html`<p class="ms-meta">${this.#t("v4_photo_tap", "Or tap a room on the map to look there.")}</p>` : nothing}${this.#library(s)}${!s.button ? html`<p class="ms-meta">${this.#t("v4_photo_enable", "Check that the robot is online and its Take photo button is enabled in Home Assistant.")}</p>` : nothing}`}
      ${!this.#busy && !s.running && !this.#tour && this.#mode === "home" && (!s.button || !s.vacuum || !Object.keys(s.rooms).length)
        ? html`<p class="ms-meta" role="status">${!s.button ? nothing : !s.vacuum
          ? this.#t("v4_photo_robot_wait", "Photo checks need a connected robot.")
          : this.#t("v4_photo_rooms_wait", "Photo checks need the room map.")}
          <button class="ms-btn" @click=${() => void this.#load()}>${this.#t("v4_photo_retry_controls", "Reload photo controls")}</button></p>` : nothing}
      ${!this.#message ? nothing : this.#message === this.#alertText ? html`<p class="feedback notice" data-tone="error" role="alert">${messageText(this.#message)}</p>` : html`<p class="feedback notice" role="status">${messageText(this.#message)}</p>`}
      ${(this.#tour || s.running) && this.#failed ? html`<button class="ms-btn" @click=${() => void this.#load()}>${this.#t("v4_retry", "Try again")}</button>` : nothing}
    </div>`;
  }
}
if (!customElements.get("matic-photo-actions-v4")) customElements.define("matic-photo-actions-v4", PhotoActions);
