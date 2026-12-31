import type { SceneMetadata } from "./backend-contracts";
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { BackendError, type MaticBackend } from "./backend";
import { controls } from "./controls";
import { selectControls } from "./select-controls";
import { dialogStyles } from "./dialog-styles";
import type { DateFormat, Localize, PhotoMarks, WorkspaceIntent } from "./contracts";
import type { RouteMarks } from "./photo-route-marks";
import { formatDateTime, translate } from "./localize";
import { PhotoDeletions, deleteQuestion, neighbor } from "./photo-delete";
import { onPhotoDeleted, withoutPhoto } from "./photo-deletions";
import { cleanTripTitle, momentName } from "./clean-photos";
import { downloadName, earlierOfSamePlace, withStar } from "./photo-compare";
import type { GalleryPhoto, GalleryRoute, GalleryViewpoint, PhotoAlbum, PhotoGallery } from "./photo-gallery-data";
import { forgetPhotoLink, photoLink } from "./photo-link";
import { lastOfRoute } from "./photo-route-list";
import type { Translate } from "./plan-copy";
import { readPhotoPreview } from "./photo-preview-cache";
import { base, tokens } from "./tokens";
import { icon, iconClose } from "./icons";
import { mdiTrashCanOutline, mdiStar, mdiStarOutline, mdiDownloadOutline, mdiChevronLeft, mdiChevronRight, mdiCompareHorizontal, mdiImageOutline } from "@mdi/js";
import "./photo-actions";

export const PHOTO_GALLERY_TAG = "matic-photo-gallery-v4";

/** The manual album holds photos taken one at a time, from Home Assistant or the Matic app. */
const MANUAL_ALBUM = "manual";
/** Photos shown, and previews read, per "Show older photos". */
const PAGE = 60;
/** Preview reads in flight at once. */
const PREVIEW_READS = 4;
/** A horizontal drag this long, in CSS pixels, turns to the next photo. */
const SWIPE = 48;

type Load = "loading" | "ready" | "failed";

/** The saved viewpoints on the map the server named, for the map canvas. */
const photoMarks = ({ map, viewpoints }: PhotoGallery, route: RouteMarks | null = null): PhotoMarks | null => map && {
  mapSessionKey: map.mapSessionKey,
  viewpoints: viewpoints.filter((viewpoint) => viewpoint.missionId === map.missionId)
    .map(({ id, name, x, y, heading }) => ({ id, name, x, y, heading })),
  route,
  tap: null,
};

/**
 * Photos: albums newest first, a grid of each album's pixelated previews, and
 * a full-size viewer. The separate photo actions own capture and explicit tours.
 */
export class MaticPhotoGalleryV4 extends LitElement {
  static override properties = {
    runViewer: { attribute: false },
    backend: { attribute: false },
    userKey: {attribute:false},
    sessionKey: { attribute: false },
    mapData: { attribute: false },
    entryId: { attribute: false },
    localize: { attribute: false },
    dates: { attribute: false },
    emit: { attribute: false },
    marks: { attribute: false },
    _load: { state: true },
    _gallery: { state: true },
    _previews: { state: true },
    _open: { state: true },
    _ask: { state:true },
    draftOwner: { attribute: false }, haConnected: { attribute: false },
    _tasks: { state:true },
    _full: { state: true },
    _fullFailed: { state: true },
    _compare: { state: true },
    _compareFull: { state: true },
    _compareFailed: { state: true },
    _viewerError: { state: true },
    _starring: { state: true },
    _delete: { state: true },
    _shown: { state: true },
    _roomFilter: { state: true },
    _starredOnly: { state: true },
    _linkMissing: { state: true },
    _liveAlbum: { state: true },
  };

  runViewer: { gallery: PhotoGallery; ids: ReadonlySet<string>; photo: GalleryPhoto; opener: HTMLElement } | null = null;
  draftOwner: object | null = null;
  haConnected = true;
  userKey: string | null = null;
  sessionKey: string | null = null;
  mapData: SceneMetadata | null = null;

  static override styles = [tokens, base, controls, selectControls, dialogStyles, css`
:host { display: block; min-inline-size: 0; }
.stack { display: grid; gap: var(--ms-space-4); }
matic-photo-actions-v4[editing] ~ :not(dialog) { display: none; }
/* Stop tour stays on screen while the photos below scroll, on the inspector's own surface (shell-styles.ts). */
matic-photo-actions-v4[live] { position: sticky; inset-block-start: 0; z-index: 2; padding-block-end: var(--ms-space-2); background: color-mix(in srgb, var(--ms-surface-card) 95%, var(--ms-text)); }
.album-heading .album-title { font:var(--ms-t-body); font-weight:var(--ms-w-medium); color:var(--ms-text); }
h3 { margin: 0 0 var(--ms-space-2); font: var(--ms-t-body); font-weight: var(--ms-w-medium); }
.link-notice { display:flex; align-items:center; gap:.625rem; padding:.375rem .5rem .375rem 1rem; border-radius:var(--ms-radius-md); background:var(--ms-surface-card); }
.link-notice p { margin:0; flex:1; font:var(--ms-t-body); }
.link-notice button { flex:none; inline-size:var(--ms-control); min-block-size:var(--ms-control); padding:0; border:none; background:transparent; }
.empty-library { display:grid; justify-items:center; text-align:center; gap:.5rem; padding:2rem 1rem; }
.empty-library p { margin:0; max-inline-size:32ch; }
.empty-library [role=status] { font:var(--ms-t-head); }
.empty-library button { min-block-size:var(--ms-control); }
.filters { display: flex; flex-wrap: wrap; align-items: end; gap: var(--ms-space-2); }
.filters label { min-inline-size:0; display: grid; flex: 1 1 9rem; gap: var(--ms-space-1); }
.filters select, .filters button { min-block-size:var(--ms-control); }
.filters button { gap:.375rem; }
.filters .ms-icon { inline-size:1.125rem; block-size:1.125rem; }
.album-heading { display:flex; justify-content:space-between; align-items:baseline; flex-wrap:wrap; gap:.25rem; }
.album-heading span { font:var(--ms-t-meta); color:var(--ms-text-quiet); }
.grid li { min-inline-size:0; display:grid; }
.preview { display:grid; place-items:center; aspect-ratio:4/3; inline-size:100%; background:var(--ms-surface-sunken); color:var(--ms-text-quiet); font:var(--ms-t-meta); }
.preview span { display:grid; justify-items:center; gap:.375rem; }
.shot .preview img { block-size:100%; }

.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(46%, 13rem), 1fr)); gap: var(--ms-space-2); margin: 0; padding: 0; list-style: none; }
.shot { position: relative; display: grid; align-content: start; inline-size: 100%; min-block-size:var(--ms-control); padding: 0; border:0; border-radius:var(--ms-radius-md); background:var(--ms-surface-card); overflow: hidden; color: inherit; text-align: start; cursor: pointer; }
.shot:focus-visible { outline: 2px solid var(--ms-accent); outline-offset: 2px; }
.shot img { display: block; inline-size: 100%; aspect-ratio: 4 / 3; object-fit: cover; }
.caption { display:flex; flex-wrap:wrap; gap:.125rem .375rem; align-items:baseline; justify-content:space-between; padding:.625rem; font:var(--ms-t-meta); overflow-wrap:anywhere; }
.caption bdi { font-weight:var(--ms-w-medium); }
.caption time { color:var(--ms-text-quiet); }
.shot .favorite { position:absolute; inset-block-start:.5rem; inset-inline-end:.5rem; display:grid; place-items:center; inline-size:1.625rem; block-size:1.625rem; border-radius:50%; background:#101214cf; color:#ffcf51; }
.favorite .ms-icon { inline-size:1rem; block-size:1rem; }
/* The backdrop fills the screen, and the dialog scrolls within the safe area. */
.viewer { inset: var(--ms-safe-top) var(--ms-safe-right) var(--ms-safe-bottom) var(--ms-safe-left); inline-size: auto; max-inline-size: none; block-size: auto; max-block-size: none; margin: 0; padding: var(--ms-space-3); border: 0; border-radius: 0; box-shadow: none; background: transparent; color: #fff; overflow: auto; touch-action: pan-y; transition-property: opacity; }
.viewer[open] { display: grid; grid-template-rows: auto minmax(var(--ms-control), 1fr) auto auto; gap: var(--ms-space-2); }
/* Light controls on the dark viewer; the shared ones are drawn for the panel's surface. */
.viewer .ms-btn { --ms-local: rgb(255 255 255 / 0.1); max-inline-size: 100%; color: #fff; border-color: rgb(255 255 255 / 0.45); background: var(--ms-local); text-align: center; white-space: normal; overflow-wrap: anywhere; }
.viewer .ms-btn:hover:not([aria-disabled="true"]) { background: rgb(255 255 255 / 0.2); }
.viewer .ms-btn:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
.viewer .ms-btn[aria-disabled="true"] { opacity: 0.45; cursor: default; }
.viewer:has(.ask) { grid-template-rows:auto minmax(8rem,1fr) auto; }
.ask { display:grid; gap:.75rem; inline-size:min(100%, 34rem); margin-inline:auto; padding:1rem; border-radius:var(--ms-radius-lg); background:#202326; color:#f6f7f8; color-scheme:dark; }
.ask h3 { font:var(--ms-t-title); margin:0 }
.ask textarea,.ask select { inline-size:100%; min-inline-size:0; font:inherit; font-size:calc(16rem/14); background:#101214; color:white; border:1px solid #75797e; border-radius:var(--ms-radius-sm); padding:.75rem; }
.ask textarea { resize:vertical; min-block-size:3.75rem; }
.ask .suggestions { display:flex; flex-wrap:wrap; gap:.5rem; }
.viewer .ask .suggestions button { font:var(--ms-t-meta); padding-inline:.75rem; color:#a9eafa; }
.viewer .ask .sharing { color:#c6cbd0; }
.viewer .ask .answer { font:var(--ms-t-body); }
.ask .asked { white-space:pre-wrap; }
.ask .asked { color:#bcc6cb }
.ask .answer { font:var(--ms-t-body); white-space:pre-wrap }
.viewer .ask .send { background:#8ee1f3; color:#102328; border:none }
.viewer .ask .send:disabled { opacity:.6 }
.viewer .ask .delete { background:#ffb4ab; color:#3b0907; }
.viewer .ask header .ms-btn { background:transparent; border:none; padding-inline:.25rem; }
.viewer .tools { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--ms-space-2); }
.viewer .ms-btn { min-block-size:max(44px,var(--ms-control)); border:none; gap:.375rem; }
.viewer .glyph { padding:0; inline-size:max(44px,var(--ms-control)); flex:none; }
.viewer .ms-icon { inline-size:1.375rem; block-size:1.375rem; flex:none; }
.viewer .tools [aria-pressed="true"] { color:#ffcf51; }
.viewer footer .ms-btn { background:transparent; padding-inline:.375rem; }
.viewer .tools .ask-open { color:#9de4f4; }
.viewer .tools { align-items:center; }
.viewer > header p { font:var(--ms-t-body); font-weight:var(--ms-w-medium); }
.viewer .pair { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,18rem),1fr)); min-block-size:0; gap:1rem; }
.viewer .pair figure { display:grid; margin:0; min-block-size:0; grid-template-rows:auto minmax(0,1fr); gap:.5rem; }
.viewer .pair figcaption { font:var(--ms-t-meta); grid-row:1; display:flex; flex-wrap:wrap; align-items:center; gap:.5rem; color:#bec4cb; text-align:start; }
.viewer .pair figcaption span { color:#fff; font-weight:var(--ms-w-medium); }
.viewer .pair figure:last-child figcaption span { color:#93e3f3; }
.viewer .pair img { border-radius:var(--ms-radius-sm); }
@media (max-height: 430px) {
  .viewer[open]:not(:has(.ask)) { grid-template-rows:auto minmax(var(--ms-control),1fr) auto; grid-template-columns:minmax(0,1fr) auto; gap:.25rem; padding:.375rem; }
  .viewer > header, .viewer .media { grid-column:1/-1; }
  .viewer .tools { justify-content:start; }
  .viewer .pair figure { gap:.125rem; }
}
.viewer .tools [role="alert"] { flex-basis: 100%; text-align: center; }
@starting-style { .viewer { translate: 0; } }
.viewer::backdrop { background: #090a0b; }
.viewer header, .viewer footer { display: flex; align-items: center; justify-content: space-between; gap: var(--ms-space-2); }
.viewer header .ms-btn { flex-shrink: 0; }
.viewer footer { flex-wrap: wrap; }
.viewer .position { font:var(--ms-t-meta); color:#bec4cb; font-variant-numeric:tabular-nums; }
@media (max-height:430px) { .viewer .position { display:none; } }
.viewer p { min-inline-size: 0; margin: 0; font: var(--ms-t-meta); overflow-wrap: anywhere; }
.viewer .media { display: grid; grid-template-rows: minmax(0, 1fr); min-block-size: 0; min-inline-size: 0; }
.viewer .failed { display: grid; place-content: center; justify-items: center; gap: var(--ms-space-2); }
.viewer img { inline-size: 100%; block-size: 100%; object-fit: contain; user-select: none; }
`];

  backend: MaticBackend | null = null;
  entryId: string | null = null;
  // Activity opens a fresh gallery. Its selection must never enter browser history.
  activityPhotoId: string | null = null;
  #activityConsumed = false;
  localize?: Localize;
  dates?: DateFormat;
  /** The Activity space's intent dispatch, which draws the viewpoints on the map. */
  emit: (intent: WorkspaceIntent) => void = () => {};
  /** Photos' marks on the map shown now, or null when spots can't be placed on it. */
  marks: PhotoMarks | null = null;
  _load: Load = "loading";
  _gallery: PhotoGallery | null = null;
  /** Object URLs of fetched previews, by photo ID. */
  _previews: Readonly<Record<string, string | null>> = {};
  /** The photo open in the viewer. */
  _open: GalleryPhoto | null = null;
  _full: string | null = null;
  _fullFailed = false;
  /** The earlier photo of the same place shown beside the open one. */
  _compare: GalleryPhoto | null = null;
  _compareFull: string | null = null;
  _compareFailed = false;
  _viewerError: string | null = null;
  _starring = false;
  /** Where deleting the open photo stands; null until its button is pressed. */
  _delete: "asked" | "busy" | "failed" | null = null;
  #deletions = new PhotoDeletions();
  /** How many of the newest photos the grid shows. */
  _shown = PAGE;
  _roomFilter: string | null = null;
  _starredOnly = false;
  /** A link named a photo the library no longer holds. */
  _linkMissing = false;
  /** The album of the tour running now, shown under its progress as photos arrive. */
  _liveAlbum: string | null = null;
  #controller: AbortController | null = null;
  /** The open photo's full-size read; a step or close aborts it. */
  _ask = false;
  _tasks: Record<string, string> = {};
  #asking: AbortController | null = null;
  #question = "";
  #task = "";
  #answer = "";
  #askError = "";
  #missingPhoto = false;
  #fullRead: AbortController | null = null;
  #timeline: readonly GalleryPhoto[] = [];
  #timelineOf: PhotoGallery | null = null;
  #opener: HTMLElement | null = null;
  #swipe: PointerEvent | null = null;
  #compareRead: AbortController | null = null;

  constructor() {
    super();
    onPhotoDeleted(this, id => void this.#dropPhoto(id));
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("dates")) this.#labels = new WeakMap();
    if (changed.has("backend") || changed.has("entryId") || changed.has("userKey")) this._delete = null;
    if (this.runViewer) {
      if (changed.has("runViewer") || !this.hasUpdated) {
        this.#reset();
        this.#controller = new AbortController();
        this._gallery = this.runViewer.gallery;
        this.#timelineOf = null;
        void this.#show(this.runViewer.photo, this.runViewer.opener);
      }
      return;
    }
    if (!this.hasUpdated || changed.has("entryId") || changed.has("backend")) {
      this._roomFilter = null;
      this._starredOnly = false;
      this._linkMissing = false;
      void this.#read();
    }
  }

  protected override updated(changed: PropertyValues<this>): void {
    const viewer = this.renderRoot.querySelector<HTMLDialogElement>("dialog.viewer");
    if (!viewer) return;
    if (!viewer.open) {
      viewer.showModal();
    } else if (viewer.scrollTop > 0 && changed.has("_open") && changed.get("_open")?.id !== this._open?.id) {
      const media = viewer.querySelector<HTMLElement>(".media");
      media?.focus({ preventScroll: true });
      media?.scrollIntoView({ block: "nearest" });
    }
  }

  override connectedCallback(): void {
    super.connectedCallback();
    // Home Assistant fires this when it navigates an open panel to a new link.
    window.addEventListener("location-changed", this.#linkArrived);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("location-changed", this.#linkArrived);
    this.#reset();
  }

  readonly #t: Translate = (key, fallback, placeholders) => translate(this.localize, key, fallback, placeholders, this.dates);

  #reset(): void {
    // The action panel will announce any current live album when it mounts.
    this._liveAlbum = null;
    this._tasks = {};
    this.#controller?.abort();
    this.#controller = null;
    for (const url of Object.values(this._previews)) if (url) URL.revokeObjectURL(url);
    this._previews = {};
    this.#dropFull();
    this.#dropCompare();
    this._open = null;
    this._starring = false;
    this._delete = null;
    this.#opener = null;
  }

  async #read(): Promise<void> {
    this.#reset();
    this._gallery = null;
    this._shown = PAGE;
    const { backend, entryId } = this;
    // Photos can open before the catalog names a robot; the new entry starts a read.
    if (!backend || !entryId) {
      this._load = "failed";
      return;
    }
    const controller = new AbortController();
    this.#controller = controller;
    this._load = "loading";
    this.emit({ type: "show-photo-marks", marks: null });
    try {
      const gallery = await backend.photoGallery(entryId, controller.signal);
      if (controller.signal.aborted) return;
      this._gallery = gallery;
      this._load = "ready";
      this.#showMarks();
      // Start the requested photo before spending connections on thumbnails.
      const requested = !this.#activityConsumed ? this.activityPhotoId : null;
      this.#activityConsumed = true;
      if (photoLink()?.entryId === entryId) await this.#openLinked(true);
      else if (requested) await this.#openLinked(true, requested);
      else {
        this.#readCovers();
        await this.#readPreviews(this.#olderPhotos().slice(0, this._shown));
      }
    } catch {
      if (!controller.signal.aborted) this._load = "failed";
    }
  }

  // Recheck the library without discarding an open viewer or repeating a capture.
  #refreshVersion = 0;
  /** Previews the actions above the grid show: each route's latest photo and the check on screen. */
  #readCovers(): void {
    const { _gallery: gallery } = this;
    if (!gallery) return;
    const covers = gallery.routes.flatMap(({ id }) => lastOfRoute(gallery, id) ?? []);
    void this.#readPreviews([...this.#liveAlbum()?.photos ?? [], ...covers]);
  }

  readonly #refreshPhotos = async (manual: boolean): Promise<boolean> => {
    const { backend, entryId } = this;
    const signal = this.#controller?.signal;
    if (!backend || !entryId || !signal || signal.aborted) return false;
    const version = ++this.#refreshVersion;
    const before = new Set(this.#photos().map(photo => photo.id));
    for (const delay of manual ? [1000, 3000, 8000, 9000] : [0]) {
      if (delay) await new Promise<void>(resolve => {
        const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
        const timer = window.setTimeout(done, delay);
        signal.addEventListener("abort", done, { once: true });
      });
      if (signal.aborted) return false;
      const gallery = await backend.photoGallery(entryId, signal).catch(() => null);
      if (!gallery || signal.aborted || version !== this.#refreshVersion) return false;
      const added = gallery.albums.some(a => (!manual || a.id === MANUAL_ALBUM) &&
        a.photos.some(p => !before.has(p.id) && !p.fromMaticApp));
      if (manual && !added) continue;
      this._gallery = gallery;
      this.#showMarks();
      if (manual && added) { this._roomFilter = null; this._starredOnly = false; }
      void this.#readPreviews(this.#olderPhotos().slice(0, this._shown));
      this.#readCovers();
      return added;
    }
    return false;
  };

  /** Photos whose previews are being read. */
  readonly #reading = new Set<GalleryPhoto>();
  /** Reads the previews of one page of photos, a few at a time; failed previews can still open the original. */
  async #readPreviews(photos: readonly GalleryPhoto[]): Promise<void> {
    const { backend } = this;
    const signal = this.#controller?.signal;
    if (!backend || !signal) return;
    const queue = photos.filter((photo) => !Object.hasOwn(this._previews, photo.id) || this._previews[photo.id] === null);
    const reader = async (): Promise<void> => {
      for (let photo = queue.shift(); photo && !signal.aborted; photo = queue.shift()) {
        // Another queue may have this photo in hand already.
        if (this.#reading.has(photo)) continue;
        this.#reading.add(photo);
        const blob = await readPhotoPreview(backend, photo.url, signal).catch(() => null);
        this.#reading.delete(photo);
        if (!signal.aborted && (!Object.hasOwn(this._previews, photo.id) || !this._previews[photo.id])) {
          this._previews = { ...this._previews, [photo.id]: blob ? URL.createObjectURL(blob) : null };
        }
      }
    };
    await Promise.all(Array.from({ length: PREVIEW_READS }, reader));
  }

  async #more(): Promise<void> {
    const from = this._shown;
    this._shown += PAGE;
    const photos = this.#olderPhotos();
    void this.#readPreviews(photos.slice(from, this._shown));
    // The last page removes the button; keep focus on the first photo it added.
    if (photos.length > this._shown) return;
    await this.updateComplete;
    const first = photos[from];
    if (first) this.#tile(first.id)?.focus();
  }

  /**
   * Every photo newest first by capture time. Single photos share one album
   * that spans the whole library, so album order alone would interleave
   * wrongly with photo tours.
   */
  #photos(): readonly GalleryPhoto[] {
    if (this.#timelineOf !== this._gallery) {
      this.#timelineOf = this._gallery;
      const ids = this.runViewer?.ids;
      this.#timeline = (this._gallery?.albums.flatMap((album) => album.photos) ?? [])
        .filter(photo => !ids || ids.has(photo.id))
        .sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt));
    }
    return this.#timeline;
  }

  #filteredPhotos(keep?: GalleryPhoto): readonly GalleryPhoto[] {
    return this.#photos().filter((photo) => this.#matches(photo, keep));
  }

  #olderPhotos(photos = this.#filteredPhotos()): readonly GalleryPhoto[] {
    const live = this.#liveAlbum();
    if (!live) return photos;
    const liveIds = new Set(live.photos.map(({ id }) => id));
    return photos.filter(({ id }) => !liveIds.has(id));
  }

  #tile(id: string): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>(`.shot[data-photo-id="${CSS.escape(id)}"]`);
  }

  #matches(photo: GalleryPhoto, keep?: GalleryPhoto): boolean {
    return (!this._roomFilter || photo.area === this._roomFilter || photo.check?.stop === this._roomFilter) && (!this._starredOnly || photo.starred || photo.id === keep?.id);
  }

  #roomOptions(): readonly string[] {
    return [...new Set(this.#photos().flatMap(({ area, check }) => [area, check?.stop ?? null]).filter((name) => name !== null))]
      .sort((left, right) => left.localeCompare(right, this.dates?.language || "en", { sensitivity: "base" }));
  }

  #filterChanged(room: string | null, starred: boolean): void {
    this._roomFilter = room;
    this._starredOnly = starred;
    this._shown = PAGE;
    void this.#readPreviews(this.#olderPhotos().slice(0, PAGE));
  }

  /** The newest `_shown` photos, in runs of consecutive photos from one tour, or from one day of single photos. */
  #sections(photos: readonly GalleryPhoto[]) {
    const albumOf = new Map(this._gallery?.albums.flatMap((album) => album.photos.map((photo) => [photo.id, album] as const)));
    const sections: { album: PhotoAlbum; day: string; photos: GalleryPhoto[] }[] = [];
    for (const photo of photos.slice(0, this._shown)) {
      const album = albumOf.get(photo.id)!;
      const last = sections.at(-1);
      const { day } = this.#when(photo);
      // A tour is one album, even across midnight; single photos group by day.
      if (last?.album === album && (album.id !== MANUAL_ALBUM || last.day === day)) last.photos.push(photo);
      else sections.push({ album, day, photos: [photo] });
    }
    return sections;
  }

  readonly #linkArrived = (): void => void this.#openLinked();

  /**
   * Opens the photo a link names, with its tile in the grid, and forgets the
   * link. A photo taken since the last read reads the photos again first.
   */
  async #openLinked(fresh = false, requested?: string): Promise<void> {
    if (this.runViewer) return;
    const link = requested ? { entryId: this.entryId, photoId: requested } : photoLink();
    if (!link || link.entryId !== this.entryId || !this._gallery) return;
    this._roomFilter = null;
    this._starredOnly = false;
    const linked = this.#photos().find((photo) => photo.id === link.photoId);
    if (!linked && !fresh) return this.#read();
    if (!requested) forgetPhotoLink();
    this._linkMissing = !linked;
    const older = this.#olderPhotos();
    if (!linked) {
      void this.#readPreviews(older.slice(0, this._shown));
      await this.updateComplete;
      this.renderRoot.querySelector<HTMLElement>(".link-notice")?.focus();
      return;
    }
    const index = older.indexOf(linked);
    this._shown = Math.max(this._shown, Math.ceil((index + 1) / PAGE) * PAGE);
    void this.#show(linked);
    // Use one bounded queue even for links deep in the gallery.
    void this.#readPreviews(older.slice(0, this._shown));
    await this.updateComplete;
    if (this._open?.id !== linked.id) return;
    // Closing the viewer returns focus to the photo's tile, as after a tap.
    this.#opener = this.#tile(linked.id);
  }


  async #show(photo: GalleryPhoto, opener?: HTMLElement): Promise<void> {
    if (opener) this.#opener = opener;
    this._linkMissing = false;
    this.#dropCompare();
    this._viewerError = this._delete = null;
    this._open = photo;
    await this.#readCurrent(photo);
  }

  async #readCurrent(photo: GalleryPhoto): Promise<void> {
    this.#dropFull();
    const read = new AbortController();
    this.#fullRead = read;
    const blob = await this.backend?.photo(photo.url, read.signal).catch(() => null);
    if (read.signal.aborted) return;
    this.#fullRead = null;
    if (blob) this._full = URL.createObjectURL(blob);
    else this._fullFailed = true;
  }

  #dropFull(): void {
    this.#endAsk();
    this.#fullRead?.abort();
    this.#fullRead = null;
    if (this._full) URL.revokeObjectURL(this._full);
    this._full = null;
    this._fullFailed = false;
  }

  #dropCompare(): void {
    this.#compareRead?.abort();
    this.#compareRead = null;
    if (this._compareFull) URL.revokeObjectURL(this._compareFull);
    this._compareFull = null;
    this._compareFailed = false;
    this._compare = null;
  }

  /** Shows the newest earlier photo of the same place beside the open one; a second press shows one photo again. */
  async #toggleCompare(photo: GalleryPhoto): Promise<void> {
    if (this._compare) return this.#dropCompare();
    const earlier = earlierOfSamePlace(this.#filteredPhotos(photo), photo);
    if (!earlier) return;
    await this.#readEarlier(earlier);
  }

  async #readEarlier(earlier: GalleryPhoto): Promise<void> {
    this.#dropCompare();
    this._compare = earlier;
    const read = new AbortController();
    this.#compareRead = read;
    const blob = await this.backend?.photo(earlier.url, read.signal).catch(() => null);
    if (read.signal.aborted) return;
    this.#compareRead = null;
    if (blob) this._compareFull = URL.createObjectURL(blob);
    else this._compareFailed = true;
  }

  async #star(photo: GalleryPhoto): Promise<void> {
    const { backend, entryId } = this;
    const read = this.#controller;
    if (!backend || !entryId || !read || this._starring) return;
    this._starring = true;
    this._viewerError = null;
    try {
      const starred = await backend.starPhoto(entryId, photo.id, !photo.starred);
      if (read.signal.aborted || !this._gallery) return;
      this._gallery = withStar(this._gallery, photo.id, starred);
      if (this._open?.id === photo.id) this._open = { ...this._open, starred };
    } catch (error) {
      if (read.signal.aborted || this._open?.id !== photo.id) return;
      this._viewerError = error instanceof BackendError && error.code === "star_limit"
        ? this.#t("v4_photos_star_limit", "100 photos are starred. Unstar one to star this one.")
        : this.#t("v4_photos_star_failed", "Couldn't change the star. Try again.");
    } finally {
      if (!read.signal.aborted) this._starring = false;
    }
  }

  #askDelete(asked: boolean): void {
    this._delete = asked ? "asked" : null;
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>(asked ? ".ask .keep" : ".delete-open")?.focus());
  }

  async #deletePhoto(photo: GalleryPhoto): Promise<void> {
    const { backend, entryId, userKey } = this;
    if (!backend || !entryId || this._delete === "busy" || this.#deletions.state(backend, userKey, entryId, photo.id)?.pending) return;
    this._delete = "busy";
    try {
      await this.#deletions.delete(backend, userKey, entryId, photo.id);
    } catch {
      // A reply must never change a different viewer or account.
      if (this.backend === backend && this.entryId === entryId && this.userKey === userKey && this._open?.id === photo.id && this._delete) {
        this._delete = "failed";
      }
    } finally { this.requestUpdate(); }
  }

  /** Drops a deleted photo; a viewer showing it moves to the next one. */
  async #dropPhoto(id: string): Promise<void> {
    if (!this._gallery) return;
    const viewed = this._open?.id === id ? this._open : null;
    const next = viewed && neighbor(this.#filteredPhotos(viewed), viewed);
    this._gallery = withoutPhoto(this._gallery, id);
    if (!viewed) return;
    if (!next) {
      // Its tile has to be gone first, or closing gives it the focus.
      await this.updateComplete;
      return this.#close();
    }
    void this.#show(next);
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLElement>(".viewer .media")?.focus();
    // The deleted photo's tile is gone, so closing returns to the one shown now.
    if (!this.runViewer) this.#opener = this.#tile(next.id);
  }

  #close(): void {
    this.renderRoot.querySelector<HTMLDialogElement>("dialog.viewer")?.close();
    this.#dropFull();
    this.#dropCompare();
    this._open = this._delete = null;
    const target = this.#opener?.isConnected ? this.#opener
      : this.renderRoot.querySelector<HTMLElement>(".empty-library button, .shot, .filters button")
        ?? this.renderRoot.querySelector<HTMLElement>(".empty-library");
    target?.focus({ preventScroll: !!this.runViewer });
    this.#opener = null;
    if (this.runViewer) this.dispatchEvent(new CustomEvent("run-viewer-closed", { detail: this._gallery }));
  }

  #step(offset: number): void {
    if (!this._open) return;
    // Keep the current photo as an anchor if it was just unstarred.
    const photos = this.#filteredPhotos(this._open);
    const index = photos.findIndex(photo => photo.id === this._open?.id);
    const next = index < 0 ? undefined : photos[index + offset];
    if (next) void this.#show(next);
  }

  #keydown(event: KeyboardEvent): void {
    // The dialog's own cancel closes the viewer; the sheet must not also close.
    if (event.key === "Escape") return event.stopPropagation();
    if (this._ask || this._delete) { event.stopPropagation(); return; }
    if (event.key === "ArrowLeft") this.#step(-1);
    else if (event.key === "ArrowRight") this.#step(1);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  #labels = new WeakMap<GalleryPhoto, { day:string; time:string; full:string }>();

  #when(photo: GalleryPhoto) {
    let labels = this.#labels.get(photo);
    if (!labels) {
      labels = {
        day:formatDateTime(photo.capturedAt, this.dates, { dateStyle:"medium" }),
        time:formatDateTime(photo.capturedAt, this.dates, { timeStyle:"short" }),
        full:formatDateTime(photo.capturedAt, this.dates),
      };
      this.#labels.set(photo, labels);
    }
    return labels;
  }

  #location(photo: GalleryPhoto) {
    const { area, check } = photo;
    if (check && area && check.stop !== area) return `${check.stop}, ${area}`;
    return check?.stop ?? area ?? (photo.fromMaticApp ? this.#t("v4_photos_from_app", "From the Matic app") : null);
  }

  #caption(photo: GalleryPhoto): string {
    const when = this.#when(photo).full;
    const where = this.#location(photo);
    return where ? `${where} · ${when}` : when;
  }

  #liveAlbum(): PhotoAlbum | null {
    return this._gallery?.albums.find(album => album.id === this._liveAlbum) ?? null;
  }

  /**
   * A tour's heading names it, when it started and how many photos it holds,
   * from the whole album whatever the filters or page show; single photos name their day.
   */
  #albumHeading(album: PhotoAlbum, day: string) {
    if (album.id === MANUAL_ALBUM) {
      return html`<h3 class="album-heading"><span class="album-title">${this.#t("v4_photos_single", "Single photos")}</span> <span>${day}</span></h3>`;
    }
    const { photos } = album;
    const first = photos.reduce((a, b) => Date.parse(b.capturedAt) < Date.parse(a.capturedAt) ? b : a);
    const count = photos.length === 1 ? this.#t("v4_photo_single", "1 photo") : this.#t("v4_photo_multiple", "{count} photos", { count: photos.length });
    return html`<h3 class="album-heading"><bdi class="album-title">${first.check?.route ?? (first.clean ? cleanTripTitle(this.#t, first.clean.moment) : this.#t("v4_photos_tour", "Photo trip"))}</bdi> <span>${this.#t("v4_photos_album_meta", "{day}, {time} · {count}", { day: this.#when(first).day, time: this.#when(first).time, count })}</span></h3>`;
  }

  #album(album: PhotoAlbum, day: string, photos: readonly GalleryPhoto[]) {
    return html`<section>
      ${this.#albumHeading(album, day)}
      <ul class="grid">${photos.map((photo) => {
        const preview = Object.hasOwn(this._previews, photo.id) ? this._previews[photo.id] : undefined;
        const location = photo.check?.stop ?? photo.area ?? (photo.fromMaticApp ? this.#t("v4_photos_app_short", "Matic app") : null);
        return html`<li>
        <button class="shot" data-photo-id=${photo.id} type="button" aria-label=${photo.starred
          ? this.#t("v4_photos_starred_caption", "{caption}, starred", { caption: this.#caption(photo) }) : this.#caption(photo)}
          @click=${(event: Event) => void this.#show(photo, event.currentTarget as HTMLElement)}>
          <span class="preview">${preview ? html`<img src=${preview} alt="">`
            : preview === null ? html`<span>${icon(mdiImageOutline)}${this.#t("v4_photos_open", "Open photo")}</span>` : nothing}</span>
          <span class="caption">${location ? html`<bdi>${location}</bdi>` : nothing}
            <time datetime=${photo.capturedAt}>${this.#when(photo).time}</time></span>
          ${photo.starred ? html`<span class="favorite" aria-hidden="true">${icon(mdiStar)}</span>` : nothing}
        </button></li>`; })}</ul>
    </section>`;
  }

  #swipeEnd(event: PointerEvent): void {
    const start = this.#swipe;
    this.#swipe = null;
    if (!start || start.pointerId !== event.pointerId) return;
    const dx = event.clientX - start.clientX;
    if (Math.abs(dx) < SWIPE || Math.abs(dx) <= Math.abs(event.clientY - start.clientY)) return;
    this.#step(dx < 0 ? 1 : -1);
  }

  #photo(photo: GalleryPhoto, url: string | null, failed: boolean, retry: () => void) {
    if (url) return html`<img src=${url} alt=${this.#caption(photo)} draggable="false">`;
    return failed ? html`<div class="failed"><p role="alert">${this.#t("v4_photos_photo_failed", "Couldn't load this photo.")}</p>
      <button class="ms-btn" type="button" @click=${retry}>${this.#t("v4_retry", "Try again")}</button></div>`
      : html`<p role="status">${this.#t("v4_photos_loading_photo", "Loading the photo…")}</p>`;
  }

  #single(photo: GalleryPhoto) {
    return this.#photo(photo, this._full, this._fullFailed, () => void this.#readCurrent(photo));
  }

  /** Each side can recover without throwing away the other photo. */
  #pair(photo: GalleryPhoto, earlier: GalleryPhoto) {
    const one = !!photo.clean && photo.clean.runId === earlier.clean?.runId;
    return html`<div class="pair">
      <figure>${this.#photo(earlier, this._compareFull, this._compareFailed, () => void this.#readEarlier(earlier))}
        <figcaption><span>${one ? momentName(this.#t, "before") : this.#t("v4_photo_earlier", "Earlier")}</span>${formatDateTime(earlier.capturedAt, this.dates)}</figcaption></figure>
      <figure>${this.#single(photo)}<figcaption><span>${one ? momentName(this.#t, "after") : this.#t("v4_photo_selected", "Selected")}</span>${formatDateTime(photo.capturedAt, this.dates)}</figcaption></figure>
    </div>`;
  }

  #endAsk() {
    this.#asking?.abort();
    this.#asking = null;
    this._ask = false;
    this.#missingPhoto = false;
    this.#question = this.#task = this.#answer = this.#askError = "";
  }

  #backToPhoto() {
    this.#endAsk();
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>(".ask-open")?.focus());
  }

  async #send(photo: GalleryPhoto, tasks: Record<string, string>) {
    const question = this.#question.trim();
    const task = this.#task;
    if (!this.backend || !this.entryId || this.#asking || this.#missingPhoto || !this._ask || this._open?.id !== photo.id ||
      !this._full || this._compare || !question || question.length > 500 || !Object.hasOwn(tasks, task)) return;
    const read = new AbortController();
    this.#asking = read;
    this.#askError = "";
    this.requestUpdate();
    try {
      const reply = await this.backend.photoChange(
        `/api/matic_robot/photo_gallery/${encodeURIComponent(this.entryId)}/controls`,
        { method:"POST", headers:{"Content-Type":"application/json"},
          body:JSON.stringify({photo_id:photo.id, question, ai_task_entity_id:task, consent:true}) }, read.signal);
      if (read.signal.aborted) return;
      if (!reply || typeof reply !== "object" || !("summary" in reply) || typeof reply.summary !== "string" ||
        !reply.summary.trim() || reply.summary.length > 512) throw new Error("invalid-answer");
      this.#answer = reply.summary;
    } catch (error) {
      if (read.signal.aborted) return;
      const status = error instanceof BackendError ? error.status : null;
      if (status === 404) {
        this.#missingPhoto = true;
        this.#askError = this.#t("v4_ask_missing", "This photo is no longer available.");
      } else if (status === 409) {
        this.#askError = Object.keys(tasks).length > 1
          ? this.#t("v4_ask_switch", "{task} is unavailable. Choose another AI task or try again later.", {task:tasks[task]!})
          : this.#t("v4_ask_offline", "{task} is unavailable. Try again later.", {task:tasks[task]!});
      } else {
        this.#askError = this.#t("v4_ask_failed", "No answer came back. You can resend your question.");
      }
    } finally {
      if (!read.signal.aborted) { this.#asking = null; this.requestUpdate(); }
    }
  }

  #questionPanel(photo: GalleryPhoto, tasks: Record<string, string>) {
    const busy = !!this.#asking;
    const task = this.#task;
    return html`<section class="ask">
      <header><h3>${this.#t("v4_ask", "Ask AI")}</h3>
        <button class="ms-btn" @click=${this.#backToPhoto}>${this.#t("v4_ask_back", "Back to photo")}</button></header>
      ${this.#missingPhoto ? html`<p role="alert">${this.#askError}</p>
        <button class="ms-btn send" @click=${() => { this.#close(); void this.#read(); }}>${this.#t("v4_ask_refresh", "Refresh photos")}</button>`
        : this.#answer ? html`<p class="asked">${this.#question}</p>
        <p role="status" class="answer">${this.#answer}</p>
        <button class="ms-btn" @click=${() => { this.#answer = this.#question = ""; this.requestUpdate(); this.#focusQuestion(); }}>
          ${this.#t("v4_ask_more", "Ask another question")}</button>`
        : html`${!this.#question.trim() ? html`<div class="suggestions">
            ${[this.#t("v4_ask_describe", "What's in view?"), this.#t("v4_ask_obstacles", "Any obstacles?")].map(prompt => html`
              <button class="ms-btn" type="button" @click=${() => {
                this.#question = prompt;
                this.requestUpdate();
                this.#focusQuestion();
              }}>${prompt}</button>`)}
          </div>` : nothing}
          <textarea maxlength="500" rows="2" ?disabled=${busy} .value=${this.#question}
          aria-label=${this.#t("v4_photo_question", "Question")} placeholder=${this.#t("v4_ask_hint", "Ask about this photo…")}
          @input=${(e: Event) => { this.#question = (e.target as HTMLTextAreaElement).value; this.#askError = ""; this.requestUpdate(); }}></textarea>
          ${Object.keys(tasks).length > 1 || !Object.hasOwn(tasks, task) ? html`<select aria-label=${this.#t("v4_photo_task", "AI task")} ?disabled=${busy}
            @change=${(e: Event) => { this.#task = (e.target as HTMLSelectElement).value; this.#askError = ""; this.requestUpdate(); }}>
            <option value="">${this.#t("v4_ask_choose", "Choose an AI task")}</option>
            ${Object.entries(tasks).map(([id, name]) => html`<option value=${id} ?selected=${task===id}>${Object.values(tasks).filter(value => value === name).length > 1 ? `${name} · ${id}` : name}</option>`)}
          </select>` : nothing}
          ${task && Object.hasOwn(tasks, task) ? html`<p class="sharing" id="sharing">${this.#t("v4_ask_share", "{task} will receive the full photo and your question. It may process them in the cloud.", {task:tasks[task]!})}</p>` : nothing}
          ${this.#askError ? html`<p role="alert">${this.#askError}</p>` : nothing}
          <button class="ms-btn send" aria-describedby="sharing" ?disabled=${busy || !this.#question.trim() || !Object.hasOwn(tasks, task)}
            @click=${() => void this.#send(photo, tasks)}>${busy ? this.#t("v4_ask_wait", "Waiting for an answer…") : this.#t("v4_ask_send", "Send photo and question")}</button>`}
    </section>`;
  }

  #focusQuestion() {
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLTextAreaElement>(".ask textarea")?.focus());
  }

  // A modal dialog sits in the top layer above the sheet, keeps focus inside
  // and closes on Escape; closing returns focus to the photo that opened it.
  // The ends use aria-disabled so buttons can keep focus in the unscrolled viewer.
  #viewer(photo: GalleryPhoto) {
    const photos = this.#filteredPhotos(photo);
    const index = photos.findIndex(item => item.id === photo.id);
    const tasks = this._tasks;
    const star = this.#t("v4_photos_star", "Star");
    const download = this.#t("v4_photos_download", "Download");
    const close = this.#t("v4_close", "Close");
    const remove = this.#t("v4_photo_delete", "Delete photo");
    const deletion = this.#deletions.state(this.backend, this.userKey, this.entryId, photo.id);
    return html`<dialog class="ms-modal viewer" aria-label=${this.#caption(photo)} @keydown=${this.#keydown}
      @cancel=${(event: Event) => { event.preventDefault(); if (this._ask) this.#backToPhoto(); else if (!this._delete) this.#close(); else if (this._delete !== "busy") this.#askDelete(false); }}
      @pointerdown=${(event: PointerEvent) => { this.#swipe = event.isPrimary && !this._ask && !this._delete && event.target instanceof Element &&
        event.target.closest(".media") && !event.target.closest("button") ? event : null; }}
      @pointerup=${this.#swipeEnd} @pointercancel=${() => { this.#swipe = null; }}>
      <header>
        <p>${this._compare && photo.area ? photo.area : this.#caption(photo)}</p>
        <button class="ms-btn glyph" type="button" autofocus aria-label=${close} title=${close} @click=${() => this.#close()}>${icon(iconClose)}</button>
      </header>
      <div class="media" role="group" aria-label=${this.#caption(photo)} tabindex="-1">
        ${this._compare ? this.#pair(photo, this._compare) : this.#single(photo)}
      </div>
      ${this._ask ? this.#questionPanel(photo, tasks) : this._delete ? deleteQuestion((key, fallback) => this.#t(key, fallback),
        !!deletion?.pending, deletion?.confirmed ? "local-failed" : this._delete === "failed" ? "failed" : null,
        () => this.#askDelete(false), () => void this.#deletePhoto(photo)) : html`<div class="tools">
        ${this._full && !this._compare && Object.keys(tasks).length ? html`<button class="ms-btn ask-open" @click=${() => {
          this._ask = true;
          this.#task = Object.keys(tasks).length === 1 ? Object.keys(tasks)[0]! : "";
          if (matchMedia("(pointer: coarse)").matches) {
            void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>(".suggestions button")?.focus({preventScroll:true}));
          } else this.#focusQuestion();
        }}>${this.#t("v4_ask", "Ask AI")}</button>` : nothing}
        <button class="ms-btn glyph" type="button" title=${star} aria-label=${star} aria-pressed=${String(photo.starred)} aria-disabled=${String(this._starring)} @click=${() => void this.#star(photo)}>
          ${icon(photo.starred ? mdiStar : mdiStarOutline)}</button>
        ${this._full ? html`<a class="ms-btn glyph" title=${download} aria-label=${download} href=${this._full} download=${downloadName(photo)}>${icon(mdiDownloadOutline)}</a>` : nothing}
        ${this._compare || earlierOfSamePlace(photos, photo) ? html`<button class="ms-btn" type="button"
          aria-label=${this._compare ? this.#t("v4_photos_compare_end", "Show one photo") : this.#t("v4_photos_compare", "Compare with earlier")}
          @click=${() => void this.#toggleCompare(photo)}>
          ${icon(this._compare ? mdiImageOutline : mdiCompareHorizontal)}${this._compare ? this.#t("v4_photos_compare_end", "Show one photo") : this.#t("v4_photos_compare_short", "Compare")}</button>` : nothing}
        ${this._compare ? nothing : html`<button class="ms-btn glyph delete-open" type="button" title=${remove} aria-label=${remove} @click=${() => this.#askDelete(true)}>${icon(mdiTrashCanOutline)}</button>`}
        ${this._viewerError ? html`<p role="alert">${this._viewerError}</p>` : nothing}
      </div>
      <footer>
        <button class="ms-btn" type="button" aria-disabled=${String(index <= 0)} @click=${() => this.#step(-1)}>${icon(mdiChevronLeft)}${this.#t("v4_photos_newer", "Newer")}</button>
        ${index >= 0 && photos.length > 1 ? html`<span class="position" role="status">${this.#t("v4_history_position", "{position} of {count}", { position:index + 1, count:photos.length })}</span>` : nothing}
        <button class="ms-btn" type="button" aria-disabled=${String(index < 0 || index + 1 >= photos.length)} @click=${() => this.#step(1)}>${this.#t("v4_photos_older", "Older")}${icon(mdiChevronRight)}</button>
      </footer>`}
    </dialog>`;
  }

  readonly #viewpointsChanged = (event: CustomEvent<readonly GalleryViewpoint[]>): void => {
    if (!this._gallery) return;
    this._gallery = { ...this._gallery, viewpoints: event.detail };
    this.#showMarks();
  };

  /** The photo trip being built, which the map draws while Photos is open. */
  #route: RouteMarks | null = null;

  /** Draw what the library holds now, keeping the trip someone is in the middle of building. */
  #showMarks(): void {
    if (this._gallery) this.emit({ type: "show-photo-marks", marks: photoMarks(this._gallery, this.#route) });
  }

  protected override render() {
    if (this.runViewer) return this._open ? this.#viewer(this._open) : nothing;
    if (this._load === "loading") return html`<p class="ms-meta" role="status">${this.#t("v4_photos_loading", "Loading photos…")}</p>`;
    if (this._load === "failed" || !this._gallery) {
      return html`<div class="stack"><p role="alert">${this.#t("v4_photos_failed", "Couldn't load the photos.")}</p>
        <button class="ms-btn ms-btn--secondary" type="button" @click=${() => void this.#read()}>${this.#t("v4_retry", "Try again")}</button></div>`;
    }
    const hasPhotos = this.#photos().length > 0;
    const photos = this.#filteredPhotos();
    const older = this.#olderPhotos(photos);
    const rooms = this.#roomOptions();
    return html`<div class="stack">
      ${this._linkMissing ? html`<div class="link-notice" tabindex="-1">
        <p role="status">${this.#t("v4_photos_link_missing", "This photo is no longer available.")}</p>
        <button class="ms-btn" aria-label=${this.#t("v4_photo_dismiss", "Dismiss message")} @click=${async () => {
          this._linkMissing = false;
          await this.updateComplete;
          this.renderRoot.querySelector<HTMLElement>(".filters select, .filters button, .empty-library, .shot")?.focus();
        }}>${icon(iconClose)}</button>
      </div>` : nothing}
      <matic-photo-actions-v4 .draftOwner=${this.draftOwner} .haConnected=${this.haConnected} .hasPhotos=${hasPhotos}
        @photo-browse=${() => {
          const target = this.renderRoot.querySelector<HTMLElement>(".filters select, .filters button")
            ?? this.renderRoot.querySelector<HTMLElement>(".shot");
          target?.focus({ preventScroll: true });
          target?.scrollIntoView({ block: "nearest" });
        }} .userKey=${this.userKey}
        .mapKey=${this.sessionKey && this.sessionKey === this._gallery?.map?.mapSessionKey ? this.sessionKey : null}
        @photo-tasks=${(e: CustomEvent<Record<string,string>>) => { this._tasks = e.detail; }} @viewpoints-changed=${this.#viewpointsChanged}
        @routes-changed=${(e: CustomEvent<readonly GalleryRoute[]>) => { if (this._gallery) this._gallery = { ...this._gallery, routes: e.detail }; }}
        @photo-route=${(e: CustomEvent<RouteMarks | null>) => { this.#route = e.detail; this.#showMarks(); }} .tap=${this.marks?.tap ?? null}
        .mapData=${this.sessionKey && this.sessionKey === this._gallery?.map?.mapSessionKey ? this.mapData : null} .backend=${this.backend} .entryId=${this.entryId} .gallery=${this._gallery}
        .localize=${this.localize} .refresh=${this.#refreshPhotos}
        @photo-tour-live=${(e: CustomEvent<string | null>) => {
          if (this._liveAlbum === e.detail) return;
          this._liveAlbum = e.detail;
          void this.#readPreviews(this.#olderPhotos().slice(0, this._shown));
          this.#readCovers();
        }}
        .previews=${this._previews} .dates=${this.dates}
        @photo-open=${({ detail }: CustomEvent<{ photo: string; opener: HTMLElement }>) => {
          const photo = this.#photos().find(({ id }) => id === detail.photo);
          if (photo) void this.#show(photo, detail.opener);
        }}></matic-photo-actions-v4>
      ${hasPhotos ? html`<div class="filters" role="group" aria-label=${this.#t("v4_photos_filters", "Filter photos")}>
        ${rooms.length ? html`<label>
          <select class="ms-select" aria-label=${this.#t("v4_photos_filter_room", "Room or spot")} .value=${this._roomFilter ?? ""} @change=${(event: Event) => this.#filterChanged((event.currentTarget as HTMLSelectElement).value || null, this._starredOnly)}>
            <option value="">${this.#t("v4_photos_all_rooms", "All locations")}</option>
            ${rooms.map((room) => html`<option dir="auto" value=${room}>${room}</option>`)}
          </select>
        </label>` : nothing}
        <button class="ms-btn ms-btn--secondary" type="button" aria-label=${this.#t("v4_photos_filter_starred", "Starred only")} aria-pressed=${String(this._starredOnly)}
          @click=${() => this.#filterChanged(this._roomFilter, !this._starredOnly)}>${icon(this._starredOnly ? mdiStar : mdiStarOutline)}${this.#t("v4_photos_starred", "Starred")}</button>
      </div>` : nothing}
      ${this.#sections(older).map(({ album, day, photos: sectionPhotos }) => this.#album(album, day, sectionPhotos))}
      ${!photos.length ? html`<div class="empty-library" tabindex="-1">
        <p role="status">${hasPhotos ? this.#t("v4_photos_no_matches", "No photos match these filters.")
          : this.#t("v4_photos_empty", "No photos yet.")}</p>
        ${hasPhotos ? html`<button class="ms-btn ms-btn--secondary" type="button" @click=${() => {
          this.#filterChanged(null, false);
          void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLButtonElement>(".shot")?.focus());
        }}>${this.#t("v4_photos_show_all", "Show all photos")}</button>`
          : html`<p class="ms-meta">${this.#t("v4_photos_first", "Take a photo where the robot is, or choose a spot on the map for a photo trip.")}</p>`}
      </div>` : nothing}
      ${older.length > this._shown ? html`<div><button class="ms-btn ms-btn--secondary" type="button" @click=${() => void this.#more()}>${this.#t("v4_photos_more", "Show older photos")}</button></div>` : nothing}
      ${this._open ? this.#viewer(this._open) : nothing}
    </div>`;
  }
}

if (!customElements.get(PHOTO_GALLERY_TAG)) customElements.define(PHOTO_GALLERY_TAG, MaticPhotoGalleryV4);

declare global {
  interface HTMLElementTagNameMap {
    [PHOTO_GALLERY_TAG]: MaticPhotoGalleryV4;
  }
}
