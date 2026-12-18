import type { SceneMetadata } from "./backend-contracts";
import { LitElement, html, svg, css, nothing, type PropertyValues } from "lit";
import { BackendError, type MaticBackend } from "./backend";
import type { Localize } from "./contracts";
import { camera, cameraPreview, cameraStyles, locationAt, type Stop, type Pose } from "./tour-camera";
import { privacyForm, privacyStyles } from "./photo-privacy";
import { REFUSALS } from "./viewpoint-editor";
import { photoReason } from "./photo-reasons";
import { mdiReplay, mdiLockOutline } from "@mdi/js";
import { icon, iconClose, iconChevronDown } from "./icons";
import { controls } from "./controls";
import { selectControls } from "./select-controls";
import { formControls } from "./form-controls";
import { translate } from "./localize";
import { base, tokens } from "./tokens";
import { tourKey, readTours, writeTours, type Route, type Tours } from "./tour-library";
import type { PhotoGallery } from "./photo-gallery-data";
import { drafts, offlineDraftOwners } from "./photo-draft";
import { liveStyles, tourLive, tourResult, type LiveStop, type TourProgress as Progress } from "./tour-live";

interface Settings {
  progress?: Progress | null;
  revision: string;
  allowed: boolean;
  blocked: string[];
  seconds: number;
  rooms: Record<string, string>;
  tasks: Record<string, string>;
  refusal?: string | null;
  running: boolean;
  wait: number;
  vacuum: string | null;
  button: string | null;
}

type Result = { entity_id: string; error?: { reason: string };
  photos: { room: string; viewpoint?: string; photo_id?: string; analysis?: { summary: string } }[] };

type Mode = "home" | "tour" | "privacy";

function settings(value: unknown): Settings {
  const s = value as Settings;
  const names = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every(x => typeof x === "string");
  if (!s || !names(s.rooms) || !names(s.tasks) || typeof s.revision !== "string" ||
    !Array.isArray(s.blocked) || !s.blocked.every(id => typeof id === "string") ||
    typeof s.allowed !== "boolean" || typeof s.running !== "boolean" ||
    !Number.isInteger(s.seconds) || !Number.isInteger(s.wait) ||
    (s.vacuum !== null && !/^vacuum\.[a-z0-9_]+$/.test(s.vacuum)) ||
    (s.button !== null && !/^button\.[a-z0-9_]+$/.test(s.button))) throw new Error("invalid-controls");
  const p = s.progress;
  if (p && (typeof p.id !== "string" || !p.id || !Number.isInteger(p.saved) || !Number.isInteger(p.total)
    || p.total < 1 || p.total > 12 || p.saved < 0 || p.saved > p.total
    || ![p.current, p.next].every(label => label === null || typeof label === "string")
    || !["preparing","visiting","analyzing","finishing","requesting_dock"].includes(p.phase))) {
    return {...s, progress:null};
  }
  return s;
}

export class PhotoActions extends LitElement {
  static override properties = {
    draftOwner: {attribute:false}, haConnected: {attribute:false}, hasPhotos: {attribute:false},
    userKey: {attribute:false}, mapKey: {attribute:false},
    mapData: { attribute: false },
    backend: { attribute: false }, entryId: { attribute: false }, gallery: { attribute: false },
    localize: { attribute: false }, refresh: { attribute: false },
  };
  draftOwner: object | null = null;
  haConnected = true;
  #linkEpoch = 0;
  hasPhotos = false;
  userKey: string | null = null;
  mapKey: string | null = null;
  mapData: SceneMetadata | null = null;

  static override styles = [tokens, base, controls, selectControls, formControls, cameraStyles, privacyStyles, liveStyles, css`
    :host { display:block; min-inline-size:0 }
    .stack, form, label { display:grid; gap:var(--ms-space-2); min-inline-size:0 }
    form { gap:var(--ms-space-3) }
    .row { display:flex; flex-wrap:wrap; align-items:center; gap:var(--ms-space-2) }
    .row > .grow { flex:1 1 8rem; min-inline-size:0 }
    .row > .ms-btn { flex:1 1 auto }
    .row > .compact { flex:none }
    .row > .browse { display:none }
    @media (orientation:landscape) and (max-height: 440px) {
      .row > .browse { display:inline-flex; min-block-size:2.75rem }
    }
    @media (min-height: 600px) {
      .footer { position:sticky; inset-block-end:0; background:color-mix(in srgb, var(--ms-surface-card) 95%, var(--ms-text)); padding-block:var(--ms-space-1); z-index:1 }
      input, textarea, summary, select { scroll-margin-block-end:4rem }
    }
    .library { padding-inline:.625rem; background:var(--ms-surface-card); border-radius:1rem }
    .library .ms-btn { background:transparent; text-align:start; padding-inline:.5rem }
    .library .review { display:grid; gap:.25rem; justify-content:start; padding-block:.75rem; overflow-wrap:anywhere }
    .library .review .ms-meta { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-inline-size:100% }
    .library .shelf { flex:none; gap:.25rem; justify-content:space-between; padding-inline:.5rem }
    .library .library-top { display:flex; align-items:center; gap:.25rem; flex-wrap:wrap }
    .library .quick { flex:1 1 8rem; gap:.5rem; justify-content:start; padding-block:.75rem }
    .library .quick .ms-icon { flex:none; color:var(--ms-accent) }
    .library .quick span { display:grid; min-inline-size:0; gap:.125rem }
    .library .quick small { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; color:var(--ms-text-quiet); font:var(--ms-t-meta) }
    .library .shelf:only-child { inline-size:100% }
    .library .tool { color:var(--ms-text-quiet) }
    .library .tool .ms-icon { inline-size:1.125rem }
    .library .shelf[aria-expanded=true] .ms-icon { transform:rotate(180deg) }
    .library > * + * { border-block-start:1px solid var(--ms-line) }
    .name-tour { flex:1 1 100%; padding:.75rem; background:var(--ms-surface-card); border-radius:1rem }
    .name-tour input { inline-size:100%; min-block-size:var(--ms-control); border:1px solid var(--ms-line); border-radius:.625rem; padding:.625rem; background:var(--ms-surface-sunken) }
    .tour { inline-size:100%; max-inline-size:42rem; margin-inline:auto; gap:var(--ms-space-3) }
    .tour h3 { font:var(--ms-t-title) }
    h3[tabindex="-1"]:focus { outline:none }
    .tour .tool { padding:0; inline-size:var(--ms-control); background:transparent }
    .floor { display:block; inline-size:100%; max-block-size:min(32vh,22rem); color:var(--ms-text);
      border-radius:1.1rem; background:radial-gradient(var(--ms-line) 1px, transparent 1px) 0 0/14px 14px, var(--ms-surface-sunken) }
    .floor polygon { fill:var(--ms-surface-card); stroke:var(--ms-line); stroke-linejoin:round; stroke-width:3; vector-effect:non-scaling-stroke }
    .floor [role=button] { cursor:pointer; outline:none; -webkit-tap-highlight-color:transparent }
    .floor [role=button]:is(:hover,:focus-visible) polygon { stroke:var(--ms-accent); stroke-width:3 }
    .floor .selected polygon { fill:color-mix(in srgb, var(--ms-accent) 12%, var(--ms-surface-card)); stroke:var(--ms-accent); stroke-width:2 }
    .floor .excluded polygon { fill:var(--ms-surface-sunken) }
    .floor .excluded { color:var(--ms-text-quiet) }
    .floor text { fill:currentColor; pointer-events:none; font-weight:var(--ms-w-medium) }
    .floor .badge { fill:var(--ms-accent) }
    .floor .number { fill:var(--ms-on-accent) }
    .route { display:grid; gap:.25rem; margin:0; padding:0; list-style:none }
    .route:empty { display:none }
    .stop { gap:.25rem; flex-wrap:nowrap; padding-inline-start:.5rem; border-radius:.875rem; max-inline-size:100%; background:var(--ms-surface-card); font:var(--ms-t-body) }
    .stop .ms-select { inline-size:auto; max-inline-size:46%; min-block-size:var(--ms-control) }
    .stop .grow { flex:1 1 auto; display:flex; align-items:center; gap:.625rem; color:var(--ms-text); text-align:start }
    .stop .number { display:grid; place-items:center; flex:none; inline-size:1.5rem; block-size:1.5rem; border-radius:50%;
      background:var(--ms-accent); color:var(--ms-on-accent); font:var(--ms-t-meta); font-variant-numeric:tabular-nums }
    .stop .aim { font:var(--ms-t-meta); color:var(--ms-text-quiet) }
    .stop .compact { padding:0; inline-size:var(--ms-control); background:transparent }
    .stop .ms-icon { inline-size:1rem }
    .tour .picker { flex:1 1 auto; min-inline-size:0; max-inline-size:100%; position:relative }
    .picker select { inline-size:100%; min-block-size:var(--ms-control) }
    .tour summary { display:flex; align-items:center; justify-content:space-between; font:var(--ms-t-body); list-style:none }
    .tour summary::-webkit-details-marker { display:none }
    .tour details[open] summary .ms-icon { transform:rotate(180deg) }
    .tour:has(.adjust) > .adjust ~ * { display:none }
    .tour .footer { padding-block:var(--ms-space-2) }
    .tour .footer button { min-block-size:3.125rem; border-radius:1rem }
    .why { font:var(--ms-t-meta); color:var(--ms-text-quiet) }
    .notice { margin:0; padding:.75rem 1rem; border-radius:1rem; background:var(--ms-surface-card) }
    .notice.error { border-inline-start:.25rem solid var(--ms-danger) }
    @media (forced-colors: active) { .stop .number { background:Highlight; color:HighlightText } }
    p,h3 { margin:0; overflow-wrap:anywhere }
    h3 { font:var(--ms-t-body); font-weight:var(--ms-w-medium) }
    input,textarea,select { min-inline-size:0; max-inline-size:100%; font:inherit; color:inherit }
    textarea,input[type=number] { background:var(--ms-surface-card); border:1px solid var(--ms-line);
      padding:var(--ms-space-2); border-radius:var(--ms-radius-sm); min-block-size:var(--ms-control) }
    .check { display:flex; align-items:center; min-block-size:var(--ms-control) }
    .check input { inline-size:1.2rem; block-size:1.2rem; flex:none; accent-color:var(--ms-accent) }
    .ms-btn { white-space:normal; overflow-wrap:anywhere }
    .ms-btn:disabled { cursor:default }
    summary { min-block-size:var(--ms-control); padding-block:var(--ms-space-3); cursor:pointer }
    .row, .stack, form, .check { overflow-wrap:anywhere }
    .stack > .row > select.grow { inline-size: auto; min-block-size:var(--ms-control) }
    .summary { padding:var(--ms-space-3); background:var(--ms-surface-sunken); border-radius:var(--ms-radius-sm) }
    .summary bdi { font-weight:var(--ms-w-medium) }
  `];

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
  #selected: Stop | null = null;
  #savingName = "";
  #naming = false;
  #waitingForSpot = false;
  #saveError = "";
  #dragged = false;
  #choose(stop: Stop | null) {
    this.#selected = stop;
    this.#waitingForSpot = false;
    this.#savingName = this.#saveError = "";
    this.#naming = false;
    this.requestUpdate();
  }

  #tours: Tours = {saved:[], last:null};
  #libraryKey: string | null = null;
  #libraryOpen = false;
  #editingRoute: Route | null = null;
  #deleting: Route | null = null;
  #routeName = "";
  #showSave = false;

  #storeTours(tours: Tours) {
    if (!this.#libraryKey || !this.mapKey) return false;
    const current = readTours(this.#libraryKey, this.mapKey);
    if (tours.saved === this.#tours.saved && tours.last) {
      // A tour may have run for several minutes while another tab saved a route.
      tours = {...tours, saved:current.saved};
    } else if (JSON.stringify(current) !== JSON.stringify(this.#tours)) {
      this.#tours = current;
      this.#editingRoute = this.#deleting = null;
      this.#message = this.#t("v4_tours_changed", "Saved checks changed in another tab. Review the updated list before saving.");
      this.requestUpdate();
      return false;
    }
    if (!writeTours(this.#libraryKey, this.mapKey, tours)) {
      this.#message = this.#t("v4_tours_storage", "Couldn’t save changes on this device. Check browser storage and try again.");
      this.requestUpdate();
      return false;
    }
    this.#tours = readTours(this.#libraryKey, this.mapKey);
    this.#message = "";
    this.requestUpdate();
    return true;
  }

  #saveRoute(event: Event) {
    event.preventDefault();
    const name = this.#routeName.trim();
    if (!name || this.#busy || !this.#state || !this.#validRoute(this.#state,this.#stops)) return;
    const other = this.#tours.saved.filter(route => route !== this.#editingRoute);
    if (other.some(route => route.name.toLowerCase() === name.toLowerCase())) {
      this.#message = this.#t("v4_tours_duplicate", "That name is already in use. Choose another name.");
      this.requestUpdate();
      return;
    }
    const route = {name, stops:structuredClone(this.#stops)};
    if (!this.#storeTours({...this.#tours, saved:[route,...other]})) return;
    this.#editingRoute = this.#tours.saved[0] ?? null;
    this.#showSave = false;
    this.#message = this.#t("v4_tours_saved", "Check saved on this device.");
  }

  #reviewRoute(route: Route) {
    if (this.#busy) return;
    this.#clear();
    this.#answers = [];
    this.#done = null;
    this.#editingRoute = route === this.#tours.last ? null : route;
    this.#stops = structuredClone(route.stops);
    if (this.draftOwner) drafts.delete(this.draftOwner);
    this.#open("tour");
  }

  #library(s: Settings) {
    const {last, saved} = this.#tours;
    if (!last && !saved.length) return nothing;
    const namesFor = (route: Route) => {
      if (!this.#validRoute(s,route.stops)) return this.#t("v4_tours_review", "Review unavailable stops");
      const views = this.#views(s);
      return route.stops.map(stop => "room" in stop ? s.rooms[stop.room] : views.find(v => v.id === stop.viewpoint)?.name).join(", ");
    };
    const match = last && saved.find(r => JSON.stringify(r.stops) === JSON.stringify(last.stops));
    const row = (route: Route) => {
      const title = route === last ? this.#t("v4_tours_recent", "Last check") : route.name;
      return html`<div class="row saved-route">
        <button class="ms-btn grow review" ?disabled=${this.#busy} @click=${() => this.#reviewRoute(route)}>
          <bdi>${title}</bdi><span class="ms-meta">${namesFor(route)}</span>
        </button>
        ${this.#deleting === route ? html`<button class="ms-btn compact" @click=${() => { this.#deleting = null; this.requestUpdate(); }}>
          ${this.#t("v4_photo_cancel", "Cancel")}</button>
          <button class="ms-btn compact ms-btn--danger" @click=${() => {
            if (this.#storeTours(route === last ? {saved,last:null} : {last,saved:saved.filter(r => r !== route)})) this.#deleting = null;
          }}>${this.#t("v4_tours_delete", "Remove")}</button>`
          : html`<button class="ms-btn compact tool" ?disabled=${this.#busy}
            aria-label=${this.#t("v4_tours_forget", "Remove {name}", {name:title})}
            @click=${() => { this.#deleting = route; this.requestUpdate(); }}>${icon(iconClose)}</button>`}
      </div>`;
    };
    return html`<div class="library">
      <div class="library-top">
        ${last ? html`<button class="ms-btn quick" ?disabled=${this.#busy} @click=${() => this.#reviewRoute(last)}>
          ${icon(mdiReplay)}<span>${this.#t("v4_tours_again", "Run again")}
            <small>${match && this.#validRoute(s,last.stops) ? match.name : namesFor(last)}</small></span></button>` : nothing}
        <button class="ms-btn shelf" aria-expanded=${String(this.#libraryOpen)}
          @click=${() => { this.#libraryOpen = !this.#libraryOpen; this.#deleting = null; this.requestUpdate(); }}>
          ${saved.length ? this.#t("v4_tours_title", "Saved checks") : this.#t("v4_tours_recent", "Last check")} ${icon(iconChevronDown)}</button>
      </div>
      ${this.#libraryOpen ? html`${saved.map(row)}${last ? row(last) : nothing}` : nothing}
    </div>`;
  }

  #saveControls(s: Settings) {
    if (!this.#libraryKey || !this.#validRoute(s,this.#stops)) return nothing;
    if (!this.#showSave) return html`<button class="ms-btn compact save-route" ?disabled=${this.#busy} @click=${async () => {
      this.#routeName = this.#editingRoute?.name ?? "";
      this.#showSave = true;
      this.#message = "";
      this.requestUpdate();
      await this.updateComplete;
      this.renderRoot.querySelector<HTMLInputElement>(".name-tour input")?.focus();
    }}>${this.#editingRoute ? this.#t("v4_tours_update", "Update check") : this.#t("v4_tours_save", "Save check")}</button>`;
    return html`<form class="name-tour stack" @submit=${this.#saveRoute}>
      <input type="text" required maxlength="64" pattern=".*\\S.*" .value=${this.#routeName}
        placeholder=${this.#t("v4_tours_name", "Check name")} aria-label=${this.#t("v4_tours_name", "Check name")}
        @input=${(e: Event) => { this.#routeName = (e.target as HTMLInputElement).value; }}>
      <p class="ms-meta">${this.#t("v4_tours_local", "Saves stops and camera angles on this device. AI questions aren’t saved.")}</p>
      <div class="row"><button type="button" class="ms-btn" @click=${() => { this.#showSave = false; this.#message = ""; this.requestUpdate(); }}>
        ${this.#t("v4_photo_cancel", "Cancel")}</button>
        <button class="ms-btn ms-btn--primary">${this.#t("v4_camera_save", "Save")}</button></div>
    </form>`;
  }

  #task = "";
  #question = "";
  #consent = false;
  #busy = false;
  #stopping = false;
  #message = "";
  /** The message, when it reports a problem rather than a change. */
  #alertText = "";
  #answers: { place: string; summary: string }[] = [];
  /** The tour this browser just finished: photos saved and the first one, to open. */
  #done: { count: number; first: string | null } | null = null;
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

  #t(key: string, fallback: string, values?: Record<string, string | number>) {
    return translate(this.localize, key, fallback, values);
  }

  protected override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("mapData") && !this.mapData && this.#selected) this.#choose(null);
    if (changed.has("haConnected") && !this.haConnected) {
      this.#linkEpoch++;
      this.#consent = false;
    }
    const key = tourKey(this.userKey, this.entryId, this.mapKey);
    if (key !== this.#libraryKey || changed.has("draftOwner") || changed.has("entryId") || changed.has("userKey") || changed.has("backend") || this.#life.signal.aborted) {
      this.#libraryKey = key;
      this.#tours = readTours(key,this.mapKey ?? "");
      this.#libraryOpen = this.#failed = false;
      this.#roomChecks = 0;
      window.clearTimeout(this.#timer);
      this.#life.abort();
      this.#life = new AbortController();
      this.#state = null;
      this.#mode = "home";
      this.#answers = [];
      this.#done = null;
      this.#clear();
      this.#busy = this.#tour = this.#stopping = false;
      void this.#load();
    } else if (changed.has("haConnected") && this.haConnected) void this.#load();
  }

  override connectedCallback() {
    super.connectedCallback();
    if (this.#life.signal.aborted) this.requestUpdate();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.clearTimeout(this.#roomTimer);
    if (this.draftOwner && !offlineDraftOwners.has(this.draftOwner) && this.#libraryKey && this.#state && !this.#failed && !this.#busy && !this.#tour
      && (this.#mode === "tour" || (this.#mode === "privacy" && this.#returnTo === "tour"))
      && this.#validRoute(this.#state, this.#stops)) {
      drafts.set(this.draftOwner, {key:this.#libraryKey, revision:this.#state.revision, stops:structuredClone(this.#stops), editing:structuredClone(this.#editingRoute)});
    }
    this.#life.abort();
    this.#clear();
    this.#answers = [];
    this.#done = null;
    window.clearTimeout(this.#timer);
  }

  #clear() {
    this.#editingRoute = this.#deleting = null;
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
  protected override updated() {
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
    // The gallery shows the running tour's album under this card as its photos arrive.
    const album = live && !this.#failed ? this.#state?.progress?.id ?? null : null;
    if (album !== this.#liveAlbum) {
      this.#liveAlbum = album;
      this.dispatchEvent(new CustomEvent("photo-tour-live", { detail:album }));
    }
  }

  #resumeCheck() {
    const draft = this.draftOwner ? drafts.get(this.draftOwner) : null;
    if (this.draftOwner) drafts.delete(this.draftOwner);
    if (draft && this.#state?.allowed && draft.key === this.#libraryKey && draft.revision === this.#state.revision
      && this.#validRoute(this.#state, draft.stops)) {
      this.#stops = draft.stops;
      // Do not overwrite a route another tab removed or changed meanwhile.
      this.#editingRoute = draft.editing
        ? this.#tours.saved.find(route => JSON.stringify(route) === JSON.stringify(draft.editing)) ?? null : null;
    }
    this.#open("tour");
  }

  #open(mode: Mode) {
    this.#message = "";
    if (mode === "tour") {
      this.#done = null;
      this.#answers = [];
    }
    if (mode === "privacy") {
      this.#returnTo = this.#mode;
      this.#consent = false;
    }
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
      } else this.#message = this.#t("v4_photo_unsaved", "Couldn’t save these settings. Check the connection and try again.");
    } finally {
      if (!signal.aborted) { this.#busy = false; this.requestUpdate(); }
    }
  }

  /** A problem, worded as state, consequence and next step, shown as an error. */
  #fail(key: string | undefined, tour: boolean) {
    this.#message = this.#alertText = photoReason((k, f) => this.#t(k, f), key, tour);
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
        this.#message = this.#t("v4_photo_stop_check", "The robot hasn’t confirmed this check. Check its status and try Stop again if needed.");
        return;
      }
      if (current.running && (!current.vacuum || current.vacuum !== this.#state?.vacuum)) throw new Error("robot-changed");
      if (current.running && current.vacuum) {
        await this.backend.service("vacuum", "stop", {}, current.vacuum, { acknowledgementTimeout: "mutation" });
      }
      if (!signal.aborted) await this.#load();
    } catch {
      if (!signal.aborted) this.#message = this.#alertText = this.#t("v4_photo_stop_failed", "Stop wasn’t confirmed, so the check may still be running. Check the robot, then press Stop check again.");
    } finally {
      if (!signal.aborted) { this.#stopping = false; this.requestUpdate(); }
    }
  }

  get #count() { return this.#stops.reduce((sum, s) => sum + (s.look_around ?? 1), 0); }

  #validRoute(state: Settings, stops: Stop[]) {
    return stops.length > 0 && stops.reduce((n,stop) => n + (stop.look_around ?? 1),0) <= 12 &&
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

  async #start(tour: boolean) {
    const state = this.#state;
    if (!state || !this.haConnected || this.#busy || state.running || (tour ? !this.#eligible(state) : !state.button)) return;
    const { signal } = this.#life;
    const epoch = this.#linkEpoch;
    this.#busy = true;
    this.#answers = [];
    this.#done = null;
    this.#message = "";
    this.requestUpdate();
    try {
      const current = await this.#request();
      if (signal.aborted || epoch !== this.#linkEpoch) return;
      this.#set(current);
      if (current.revision !== state.revision || current.button !== state.button || current.vacuum !== state.vacuum ||
        current.running || (tour && (!this.#eligible(current) || current.wait || current.tasks[this.#task] !== state.tasks[this.#task]))) {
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
          : this.#t("v4_photo_pending", "The photo hasn’t arrived yet. Check Photos again shortly.");
        return;
      }
      this.#tour = true;
      window.clearTimeout(this.#timer);
      this.#timer = window.setTimeout(() => void this.#load(), 600);
      this.requestUpdate();
      const data = { stops: this.#stops, report_failures: true, ...(this.#task
        ? { question: this.#question.trim(), ai_task_entity_id: this.#task } : {}) };
      this.#consent = false;
      const reply = await this.backend.service("matic_robot", "run_photo_tour", data, current.vacuum!,
        { returnResponse: true, timeoutMs: 16 * 60_000 }) as { response?: { robots: Result[] }; robots?: Result[] };
      if (signal.aborted) return;
      // The tour is over, so the views below render the outcome, not the live card.
      this.#tour = false;
      const robot = (reply?.response?.robots ?? reply?.robots)?.find(r => r.entity_id === current.vacuum);
      if (!robot || robot.error || !robot.photos?.length) {
        if (robot?.error?.reason === "photo_tour_stopped") {
          this.#clear();
          this.#open("home");
          this.#message = photoReason((k, f) => this.#t(k, f), robot.error.reason, true);
        } else this.#fail(robot?.error?.reason, true);
      } else {
        const last = {name:"", stops:structuredClone(this.#stops)};
        const answers = robot.photos.flatMap(p => p.analysis?.summary ? [{place:p.viewpoint || current.rooms[p.room] || p.room, summary:p.analysis.summary}] : []);
        this.#clear();
        this.#answers = answers;
        this.#done = {count:robot.photos.length, first:robot.photos[0]?.photo_id ?? null};
        this.#focusResult = true;
        this.#open("home");
        if (this.#libraryKey && !this.#storeTours({...this.#tours, last})) {
          this.#message = this.#t("v4_tours_last_failed", "This device couldn’t remember the route, so Run again won’t offer it. Check browser storage before the next check.");
        }
      }
      await this.refresh(false);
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

  #privacy(s: Settings) {
    return privacyForm(s, this.#draft!, this.#busy || !this.haConnected, (key, fallback) => this.#t(key, fallback),
      () => { this.#message = ""; this.requestUpdate(); },
      () => this.#open(this.#returnTo), event => void this.#save(event), () => void this.#reloadPrivacy());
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
      if (!signal.aborted) this.#message = this.#t("v4_photo_controls_failed", "Couldn’t load photo controls.");
    } finally {
      if (!signal.aborted) { this.#busy = false; this.requestUpdate(); }
    }
  }

  #floor(s: Settings, edit: () => void) {
    const map = this.mapData;
    if (!map) return nothing;
    const rooms = map.rooms.filter(r => r.identityVerified && r.boundary.length >= 3 && Object.hasOwn(s.rooms, r.id));
    if (!rooms.length) return nothing;
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const room of rooms) for (const [x, y] of room.boundary) {
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, -y);
      bottom = Math.max(bottom, -y);
    }
    const unit = Math.max((right - left) / 25, (bottom - top) / 17);
    if (!Number.isFinite(unit) || unit <= 0) return nothing;
    const selectedStop = this.#selected;
    const active = selectedStop && "room" in selectedStop ? selectedStop : null;
    const target = rooms.find(room => room.id === active?.room);
    const views = this.#views(s);
    const route = this.#stops.map(stop => {
      if ("room" in stop) return { id:stop.room, pose:stop.pose, count:stop.look_around ?? 1 };
      const view = views.find(v => v.id === stop.viewpoint);
      return { id:view?.roomId, pose:view, count:stop.look_around };
    });
    const positions = new Map(route.map((item, i) => [item.id, i]));
    if (selectedStop) {
      const index = this.#stops.indexOf(selectedStop);
      if (index >= 0) positions.set(route[index]!.id, index);
    }
    return html`<svg class="floor" viewBox=${[left-unit, top-unit, right-left+2*unit, bottom-top+2*unit].join(" ")}>
      ${rooms.map(room => {
        const {id, boundary, center} = room;
        const blocked = s.blocked.includes(id);
        const position = positions.get(id) ?? -1;
        const item = route[position];
        const enabled = !blocked && !this.#busy && (position >= 0 || (!this.#selected && this.#count < 12));
        const add = () => {
          if (!enabled) return;
          if (this.#selected && position < 0) return;
          if (position >= 0) { this.#choose(this.#stops[position]!); return; }
          this.#choose(null);
          this.#stops.push({room:id});
          edit();
        };
        const name = s.rooms[id]!;
        const selected = position >= 0;
        let minX = Infinity, maxX = -Infinity;
        for (const [x] of boundary) {
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
        }
        const width = 2 * Math.min(center[0] - minX, maxX - center[0]);
        const caption = name.length * unit * .6 < width ? name : name.slice(0, Math.max(1,Math.floor(width/unit/.65)-2)) + "…";
        const preview = !blocked && item?.pose && !(active?.pose && target?.id === id)
          ? cameraPreview(map, room, item.pose, unit, item.count, position+1, caption) : nothing;
        return svg`<g role=${enabled ? "button" : nothing} tabindex=${enabled ? "0" : nothing}
          aria-pressed=${enabled ? String(selected) : nothing} aria-label=${enabled ? name : nothing} class=${blocked ? "excluded" : selected ? "selected" : ""}
          @click=${(event: MouseEvent) => {
            if (active && (active.pose || this.#waitingForSpot) && target?.id === id && enabled) {
              const matrix = (event.currentTarget as SVGGElement).ownerSVGElement?.getScreenCTM();
              if (!matrix) return;
              const at = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
              const spot = locationAt(map, target, at.x, -at.y);
              if (spot && this.gallery.map) {
                active.pose = { ...spot, heading:active.pose?.heading ?? 0, map_session_key:this.gallery.map.mapSessionKey };
                active.look_around ??= 1;
                this.#waitingForSpot = false;
                this.#saveError = "";
                edit();
              }
            } else add();
          }} @keydown=${(e: KeyboardEvent) => {
            if (enabled && !e.repeat && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); add(); }
          }}>
          <title>${name}</title>
          <polygon points=${boundary.map(([x,y]) => x + "," + -y).join(" ")}/>
          ${preview !== nothing ? preview : width > unit*2 && !(active?.pose && target?.id === id) ? svg`<g transform=${`translate(${center[0]} ${-center[1]})`} pointer-events="none" text-anchor="middle" dominant-baseline="central" font-size=${unit}>
            ${selected ? svg`<circle class="badge" cy=${-unit} r=${unit}/>
              <text class="number" y=${-unit}>${position+1}</text>`
              : blocked ? svg`<g transform=${`translate(${-unit*.65} ${-unit*1.8}) scale(${unit/12})`}>
                <rect x="1" y="7" width="14" height="11" rx="2" fill="currentColor"/>
                <path d="M4 8V5A4 4 0 0 1 12 5V8" stroke="currentColor" stroke-width="2" fill="none"/></g>` : nothing}
            <text y=${selected || blocked ? unit : 0}>${caption}</text>
          </g>` : nothing}
        </g>`;
      })}
      ${active?.pose && target && !this.#busy ? camera(map, target, active.pose, unit, active.look_around ?? 1,
        pose => { active.pose = pose; edit(); }, this.#t("v4_camera_position", "Camera position"), this.#t("v4_camera_direction", "Camera direction")) : nothing}
    </svg>`;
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
      this.#saveError = reason ? this.#t(...reason) : this.#t("v4_camera_save_error", "Couldn’t save this viewpoint. Your stop is still in the check.");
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
    const room = map?.rooms.find(r => r.id === id && r.identityVerified && r.boundary.length >= 3);
    const pose = "room" in stop ? stop.pose : null;
    const count = stop.look_around ?? 1;
    const replace = (next: Stop) => {
      this.#stops[index] = next;
      this.#choose(next);
      edit();
    };
    const precise = () => {
      if (!room || !map || !key) return;
      const point = saved ?? locationAt(map, room, ...room.center);
      if (!point) { this.#waitingForSpot = true; this.#saveError = this.#t("v4_camera_no_center", "Choose a spot inside this room on the map."); this.requestUpdate(); return; }
      replace({room:room.id, pose:{x:point.x, y:point.y, heading:saved?.heading ?? 0, map_session_key:key}, look_around:count});
    };
    const degrees = pose ? Math.round(pose.heading*180/Math.PI + 3600)%360 : 0;
    return html`<section class="adjust stack">
      <div class="row"><bdi class="grow">${index+1}. ${saved?.name ?? s.rooms[id ?? ""]}</bdi>
        <button class="ms-btn ms-btn--primary compact" ?disabled=${this.#busy} @click=${() => this.#choose(null)}>${this.#t("v4_camera_done", "Done")}</button></div>
      ${room && key ? html`<div class="row ms-segmented">
        <button class="ms-btn" aria-pressed=${String(!pose && !saved)} ?disabled=${this.#busy}
          @click=${() => replace({room:room.id})}>${this.#t("v4_camera_auto", "Automatic")}</button>
        <button class="ms-btn" aria-pressed=${String(!!pose)} ?disabled=${this.#busy}
          @click=${() => { if (!pose) precise(); }}>${this.#t("v4_camera_precise", "Set position")}</button>
      </div>` : nothing}
      ${pose ? html`<p class="ms-meta">${this.#t("v4_camera_hint", "Drag the camera to move it. Drag the dot to aim.")}</p>
        <div class="row"><input type="range" min="0" max="359" step="1" .value=${String(degrees)}
          aria-label=${this.#t("v4_camera_direction", "Camera direction")} ?disabled=${this.#busy}
          @input=${(e: Event) => { pose.heading = Number((e.target as HTMLInputElement).value)*Math.PI/180; edit(); }}>
          <output>${degrees}°</output>
          <select class="ms-select" style="width:auto" ?disabled=${this.#busy} aria-label=${this.#t("v4_photo_turns", "Photos at this viewpoint")}
            @change=${(e: Event) => { stop.look_around = Number((e.target as HTMLSelectElement).value); edit(); }}>
            ${[1,2,3,4].map(n => html`<option value=${n} ?selected=${count === n} ?disabled=${this.#count-count+n>12}>
              ${n === 1 ? this.#t("v4_photo_single", "1 photo") : this.#t("v4_photo_multiple", "{count} photos", {count:n})}</option>`)}
          </select></div>
        ${this.#naming ? html`<form class="row" @submit=${(e: Event) => { e.preventDefault(); void this.#saveCamera(pose); }}>
          <input type="text" class="grow" maxlength="64" required pattern=".*\\S.*" ?disabled=${this.#busy}
            aria-label=${this.#t("v4_camera_name", "Viewpoint name")} placeholder=${this.#t("v4_camera_name", "Viewpoint name")}
            .value=${this.#savingName} @input=${(e: Event) => { this.#savingName = (e.target as HTMLInputElement).value; }}>
          <button class="ms-btn ms-btn--secondary" ?disabled=${this.#busy}>${this.#t("v4_camera_save", "Save")}</button>
        </form>` : html`<button class="ms-btn" ?disabled=${this.#busy} @click=${async () => {
          this.#naming = true; this.requestUpdate(); await this.updateComplete;
          this.renderRoot.querySelector<HTMLInputElement>(".adjust input[type=text]")?.focus();
        }}>${this.#t("v4_camera_keep", "Save as viewpoint")}</button>`}` : nothing}
      ${this.#saveError ? html`<p role="status">${this.#saveError}</p>` : nothing}
      <div class="row">
        ${this.#stops.length > 1 ? html`<button class="ms-btn" ?disabled=${this.#busy || !index}
          @click=${() => this.#move(stop,index-1,edit)}>${this.#t("v4_camera_earlier", "Earlier")}</button>
          <button class="ms-btn" ?disabled=${this.#busy || index === this.#stops.length-1}
          @click=${() => this.#move(stop,index+1,edit)}>${this.#t("v4_camera_later", "Later")}</button>` : nothing}
        <button class="ms-btn" ?disabled=${this.#busy}
          @click=${() => { this.#stops.splice(index,1); this.#choose(null); edit(); }}>${this.#t("v4_camera_remove", "Remove")}</button>
      </div>
    </section>`;
  }

  #stopName(s: Settings, stop: Stop) {
    if (!this.#validRoute(s,[stop])) return this.#t("v4_tours_missing", "Unavailable stop");
    return "room" in stop ? s.rooms[stop.room]! : this.#views(s).find(v => v.id === stop.viewpoint)?.name ?? "";
  }

  /** Why Start is off, when the screen doesn't already say so. */
  #whyNot(s: Settings, wait: number) {
    if (!this.haConnected) return this.#t("v4_live_reconnect", "Reconnecting to the robot…");
    if (!this.#stops.length) return this.#t("v4_photo_why_empty", "Can’t start until you add a stop.");
    if (!this.#validRoute(s,this.#stops) || wait > 0 || !this.#task) return null;
    if (!this.#question.trim()) return this.#t("v4_photo_why_question", "Can’t start until you write a question for the AI task.");
    if (!this.#consent) return this.#t("v4_photo_why_consent", "Can’t start until you allow sharing photos with the AI task.");
    return null;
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
            ?disabled=${this.#count - stop.look_around + n > 12}>${n === 1 ? this.#t("v4_photo_single", "1 photo") : this.#t("v4_photo_multiple", "{count} photos", { count: n })}</option>`)}
        </select>` : nothing}
        <button class="ms-btn compact" aria-label=${this.#t("v4_photo_remove", "Remove stop {number}", { number: index + 1 })}
          ?disabled=${this.#busy} @click=${() => { this.#stops.splice(index, 1); this.#choose(null); edit(); }}>${icon(iconClose)}</button>
      </li>`)}</ol>`;
  }

  #builder(s: Settings) {
    const views = this.#views(s);
    const rooms = Object.keys(s.rooms).filter(id => !s.blocked.includes(id));
    const wait = Math.ceil((this.#until - Date.now()) / 60000);
    const edit = () => { this.#consent = false; this.requestUpdate(); };
    const floor = this.#floor(s, edit);
    const valid = this.#validRoute(s,this.#stops);
    const why = this.#whyNot(s, wait);
    return html`<div class="stack tour">
      <div class="row"><h3 class="grow" tabindex="-1">${this.#editingRoute?.name || this.#t("v4_photo_tour", "Photo check")}</h3>
        <button class="ms-btn compact tool" aria-label=${this.#t("v4_photo_privacy", "Photo privacy")} title=${this.#t("v4_photo_privacy", "Photo privacy")} ?disabled=${this.#busy} @click=${() => this.#open("privacy")}>${icon(mdiLockOutline)}</button>
        <button class="ms-btn compact tool" aria-label=${this.#t("v4_photo_cancel", "Cancel")} ?disabled=${this.#busy} @click=${() => { this.#clear(); this.#open("home"); }}>${icon(iconClose)}</button></div>
      ${!s.allowed ? html`<p>${this.#t("v4_photo_off", "Checks are off. Allow unattended checks in Photo privacy to continue.")}</p>`
        : !s.vacuum || !rooms.length ? html`<p>${this.#t("v4_photo_no_stops", "No stops available. Check the robot, current map and no-photo rooms.")}</p>`
        : html`<p class="ms-meta">${this.#selected ? this.#t("v4_camera_edit", "Adjust this stop, then tap Done.")
          : floor === nothing ? this.#t("v4_photo_route_list", "Add stops in the order to visit. The robot docks after the last photo.")
          : this.#stops.length ? this.#t("v4_camera_tap", "Tap more rooms to add them, or tap a stop to aim its camera.")
          : this.#t("v4_photo_route", "Tap rooms in the order to visit. The robot docks after the last photo.")}</p>
        ${floor}
        ${this.#selected && this.#stops.includes(this.#selected) ? this.#adjust(s, this.#selected, edit) : nothing}
        ${this.#stops.length && !valid ? html`<p role="alert">${this.#t("v4_tours_stale", "Remove unavailable stops or check Photo privacy before starting.")}</p>` : nothing}
        ${this.#route(s, edit)}
        <div class="row">
          ${this.#count < 12 ? html`<div class="picker grow"><select class="ms-select" aria-label=${this.#t("v4_photo_add", "Add a stop")} ?disabled=${this.#busy}
            @change=${(e: Event) => {
              const select = e.target as HTMLSelectElement;
              const id = select.value.slice(2);
              if (id) this.#stops.push(select.value.startsWith("r:") ? { room: id } : { viewpoint: id, look_around: 1 });
              select.selectedIndex = 0;
              edit();
            }}>
            <option value="">${this.#t("v4_photo_add", "Add a stop")}</option>
            <optgroup label=${this.#t("v4_photo_rooms", "Rooms")}>${rooms.map(id => html`<option value=${"r:" + id}>${s.rooms[id]}</option>`)}</optgroup>
            ${views.length ? html`<optgroup label=${this.#t("v4_photo_views", "Viewpoints")}>${views.map(v => html`<option value=${"v:" + v.id}>${v.name}</option>`)}</optgroup>` : nothing}
          </select></div>` : nothing}
          <p class="ms-meta compact" role="status">${this.#t("v4_photo_budget", "{count} of 12 photos", { count: this.#count })}</p>
        </div>
        ${this.#stops.some(stop => (stop.look_around ?? 1) > 1) ? html`<p>${this.#t("v4_photo_turn_warn", "The robot turns between photos. Check that it can’t see into private rooms.")}</p>` : nothing}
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
      <div class="row footer">
        ${s.allowed && rooms.length ? this.#saveControls(s) : nothing}
        ${s.allowed && s.vacuum && rooms.length && !(this.#showSave && valid) ? html`<button class="ms-btn ms-btn--primary" ?disabled=${this.#busy || !this.haConnected || wait > 0 || !this.#eligible(s)}
          aria-describedby=${why ? "start-why" : nothing} @click=${() => void this.#start(true)}>${this.#t("v4_photo_start", "Start check")}</button>` : nothing}
      </div>
      ${why && s.allowed && s.vacuum && rooms.length && !(this.#showSave && valid) ? html`<p class="why" id="start-why">${why}</p>` : nothing}
    </div>`;
  }

  #live(s: Settings) {
    // Only a tour started here knows its route; a tour found running shows where it is and what is next.
    const stops: LiveStop[] | null = this.#tour && this.#stops.length
      ? this.#stops.map(stop => ({name:this.#stopName(s, stop), photos:stop.look_around ?? 1})) : null;
    return tourLive((key, fallback, values) => this.#t(key, fallback, values), {
      progress:s.progress ?? null, running:s.running, failed:this.#failed || !this.haConnected, offline:!this.haConnected, stopping:this.#stopping, stops, stop:() => void this.#stop(),
    });
  }

  #result() {
    return this.#done ? tourResult((key, fallback, values) => this.#t(key, fallback, values), this.#done, this.#answers,
      () => { this.#done = null; this.#answers = []; this.requestUpdate(); },
      photo => this.dispatchEvent(new CustomEvent("photo-open", {detail:photo}))) : nothing;
  }

  protected override render() {
    const s = this.#state;
    if (this.#failed && !this.#tour && !s?.running) return html`<p class="ms-meta">${this.#t("v4_photo_controls_failed", "Couldn’t load photo controls.")}
      <button class="ms-btn" @click=${() => void this.#load()}>${this.#t("v4_retry", "Try again")}</button></p>`;
    if (!s) return nothing;
    return html`<div class="stack">
      ${this.#tour || s.running ? this.#live(s)
        : this.#mode === "privacy" ? this.#privacy(s) : this.#mode === "tour" ? this.#builder(s)
        : html`${this.#result()}<div class="row">
          <button class="ms-btn ms-btn--primary" ?disabled=${this.#busy || !this.haConnected || !s.button} @click=${() => void this.#start(false)}>${this.#t("v4_photo_take", "Take photo")}</button>
          <button class="ms-btn ms-btn--secondary" ?disabled=${this.#busy} @click=${() => this.#resumeCheck()}>${this.#t("v4_photo_tour", "Photo check")}</button>
          <button class="ms-btn compact" aria-label=${this.#t("v4_photo_privacy", "Photo privacy")} title=${this.#t("v4_photo_privacy", "Photo privacy")} ?disabled=${this.#busy} @click=${() => this.#open("privacy")}>${icon(mdiLockOutline)}</button>
          ${this.hasPhotos ? html`<button class="ms-btn compact browse" type="button" @click=${() => this.dispatchEvent(new Event("photo-browse"))}>${this.#t("v4_photos_browse", "Browse")}</button>` : nothing}
        </div>${this.#library(s)}${!s.button ? html`<p class="ms-meta">${this.#t("v4_photo_enable", "Check that the robot is online and its Take photo button is enabled in Home Assistant.")}</p>` : nothing}`}
      ${!this.#busy && !s.running && !this.#tour && this.#mode === "home" && (!s.button || !s.vacuum || !Object.keys(s.rooms).length)
        ? html`<p class="ms-meta" role="status">${!s.button ? nothing : !s.vacuum
          ? this.#t("v4_photo_robot_wait", "Photo checks need a connected robot.")
          : this.#t("v4_photo_rooms_wait", "Photo checks need the room map.")}
          <button class="ms-btn" @click=${() => void this.#load()}>${this.#t("v4_photo_retry_controls", "Reload photo controls")}</button></p>` : nothing}
      ${this.#message ? this.#message === this.#alertText ? html`<p class="feedback notice error" role="alert">${this.#message}</p>`
        : html`<p class="feedback notice" role="status">${this.#message}</p>` : nothing}
      ${(this.#tour || s.running) && this.#failed ? html`<button class="ms-btn" @click=${() => void this.#load()}>${this.#t("v4_retry", "Try again")}</button>` : nothing}
    </div>`;
  }
}
if (!customElements.get("matic-photo-actions-v4")) customElements.define("matic-photo-actions-v4", PhotoActions);
