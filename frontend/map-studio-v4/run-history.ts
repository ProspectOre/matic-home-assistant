import { LazyChunk, chunkStatus } from "./lazy-chunk";
import type { MaticPhotoGalleryV4 } from "./photo-gallery";
import { coverageControl } from "./cleaning-coverage";
import type { Translate } from "./plan-copy";
import { LitElement, css, html, nothing, svg, type PropertyValues, type TemplateResult } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { icon, iconChevronDown, iconChevronRight, iconChevronUp } from "./icons";
import { mdiCheckCircleOutline, mdiPause, mdiPlay } from "@mdi/js";
import { controls } from "./controls";
import { selectControls } from "./select-controls";
import { listStyles } from "./list-styles";
import { base, tokens } from "./tokens";
import type { DateFormat, Localize, NoticePlaceholders, WorkspaceIntent, WorkspaceState } from "./contracts";
import { formatDateTime, formatList, translate } from "./localize";
import { formatDuration } from "./time-formats";
import type { MaticBackend } from "./backend";
import { photosInRunWindow, activityRooms, activityTimeline, filterActivityTimeline, groupActivityDays, type ActivityKindFilter } from "./activity-timeline-data";
import type { GalleryPhoto, PhotoGallery } from "./photo-gallery-data";
import { onPhotoDeleted, withoutPhoto } from "./photo-deletions";
import { readPhotoPreview } from "./photo-preview-cache";
import { initialWorkspaceState } from "./state";
import type { RunHistory, RunItem, RunItemResult, RunRecord, TrailPoint } from "./run-history-data";
import { runOutcomeLabel, runProgress, smartStopTargetName } from "./last-clean";
import { runStarterLabel } from "./run-starter";
import { trailFrameKey } from "./renderer-overlays";
import "./run-picture";

const RUN_HISTORY_TAG = "matic-run-history-v4";

/**
 * Cleaning history: the last run explained first, then earlier runs one tap away. It reads
 * what Home Assistant and the robot recorded and says "not reported" rather than guessing;
 * nothing here starts a clean or marks a room cleaned.
 */
export class MaticRunHistoryV4 extends LitElement {
  static #remembered = new WeakMap<MaticBackend, {
    scope: string;
    filters: Pick<MaticRunHistoryV4["filters"], "kind" | "room" | "day" | "shown">;
  }>();

  #scope() {
    const { host, owner, selection } = this.state;
    return host.connected && host.administrator && selection.entryId
      ? JSON.stringify([owner?.userKey, selection.entryId]) : "";
  }

  static override properties = {
    state: { attribute: false },
    backend: { attribute: false },
    localize: { attribute: false },
    dates: { attribute: false },
    emit: { attribute: false },
    narrow: { type:Boolean },
    _open: { state: true },
    _kind: { state: true },
    _room: { state: true },
    _day: { state: true },
    _shown: { state: true },
    _trailPosition: { state: true },
    _gallery: { state: true },
    _galleryStatus: { state: true },
    _previews: { state: true },
    _viewer: { state: true },
  };

  static override styles = [tokens, base, controls, selectControls, listStyles, css`
:host { display: block; min-inline-size: 0; }
.stack { display: grid; gap: var(--ms-space-3); }
.feed { display: grid; gap: var(--ms-space-4); }
.scope-filters { display: flex; flex-wrap: wrap; gap: var(--ms-space-2); }
.scope-filters > * { display: grid; flex: 1 1 min(100%, max(6rem, var(--longest) * .58em + 2rem)); min-inline-size: 0; }
/* Three filters share a phone's width in English. A longer language or larger text wraps them instead of cutting them off. */
.scope-filters .ms-select { padding-inline: var(--ms-space-2) 1.5rem; }
.map-history { justify-self: start; }
.day { display: grid; gap: var(--ms-space-2); }
.day h3 { margin:0; font:var(--ms-t-body); font-weight:var(--ms-w-medium); color:var(--ms-text); }
.entry > .ms-row > .ms-icon { color: var(--ms-text-quiet); }
.entry > .ms-row[aria-expanded="true"] { border-end-start-radius: 0; border-end-end-radius: 0; }
.clear-filters { justify-self: start; }
.feed > p { margin: 0; }
.entry { min-inline-size: 0; }
.entry > .ms-row { --ms-local: inherit; min-block-size: 4.25rem; min-inline-size: 0; padding-inline: var(--ms-space-4); flex-wrap: wrap; overflow-wrap: anywhere; border-radius: 0; }
.trail-actions { display:flex; flex-wrap:wrap; align-items:center; gap:var(--ms-space-1); }
.trail-actions button { min-inline-size:0; white-space:normal; overflow-wrap:anywhere; }
.trail-actions .ms-btn--secondary { flex:1 1 11rem; }
.trail-actions .ms-meta { flex-basis:100%; }
.entry .ms-row__body { flex: 1 1 8rem; }
.photo-entry { display:flex; align-items:center; flex-wrap:wrap; }
.photo-entry > .ms-row { flex:1 1 9rem; }
.thumbs { display:flex; gap:.25rem; padding-inline:.625rem; flex-wrap:wrap; }
.thumbs button { display:grid; place-items:center; padding:0; min-block-size:var(--ms-control); min-inline-size:var(--ms-control); cursor:pointer; border:none; background:transparent; border-radius:var(--ms-radius-sm); }
.thumbs button:focus-visible { outline:2px solid var(--ms-accent); }
.thumbs:empty { display: none; }
.thumbs img { inline-size: 3rem; block-size: 2.25rem; object-fit: cover; border-radius: var(--ms-radius-sm); background: var(--ms-surface-sunken); }
.run-photos { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(6rem,100%),1fr)); gap:var(--ms-space-2); max-inline-size:32rem; }
.run-photo { position:relative; display:grid; gap:var(--ms-space-1); min-inline-size:0; padding:0; border:0; background:none; color:inherit; cursor:pointer; }
.run-photo:only-child { max-inline-size:12rem; }
.run-photo :is(img,.placeholder) { display:grid; place-items:center; inline-size:100%; aspect-ratio:4/3; object-fit:cover; border-radius:var(--ms-radius-sm); background:var(--ms-surface-sunken); }
.run-photo time { font:var(--ms-t-meta); }
.run-photo .extra { position:absolute; inset-inline-end:4px; inset-block-start:4px; background:var(--ms-surface-card); padding:2px 6px; border-radius:var(--ms-radius-sm); font:var(--ms-t-meta); }
.more { min-block-size:var(--ms-control); }
.review { display:grid; gap:.5rem; background:var(--ms-surface-card); border-radius:var(--ms-radius-md); padding:.75rem 1rem; }
.review header { display:flex; align-items:center; gap:.75rem; justify-content:space-between; }
.review header div { display:grid; gap:.125rem; min-inline-size:0; overflow-wrap:anywhere; }
.review h3 { margin:0; font:var(--ms-t-title); }
.review header button { min-block-size:var(--ms-control); }
.review .trail-scrubber { text-align:center; }
.review .trail-scrubber input { accent-color:var(--ms-accent); margin:0; }
.playback { display:flex; align-items:center; gap:.75rem; }
.playback button { flex:none; padding:0; inline-size:var(--ms-control); block-size:var(--ms-control); border-radius:50%; }
.trail-scrubber { display:grid; min-inline-size:0; flex:1; }
.entry > .stack { padding: var(--ms-space-3); border-block-start:1px solid var(--ms-line); }
.entry > .stack p { margin:0; }
.entry .result { margin-block-start:.375rem; color:var(--ms-text); font-weight:var(--ms-w-medium); }
.entry .guidance { font:var(--ms-t-meta); color:var(--ms-text-quiet); line-height:1.45; }
.entry .ms-btn { min-block-size:var(--ms-control); }
.trail-scrubber input { inline-size: 100%; min-block-size:var(--ms-control); }
/* 21dvh: on a phone the trail's button, preview and scrubber fit the half sheet under a full-height grip. */
.trail-preview { display: block; inline-size:100%; block-size:clamp(9rem, 21dvh, 17rem); border: 1px solid var(--ms-line); border-radius: var(--ms-radius-sm); background: var(--ms-surface-sunken); }
.trail-preview :is(path, polyline) { fill:none; stroke:var(--ms-text-quiet); stroke-width:3; stroke-linecap:round; stroke-linejoin:round; vector-effect:non-scaling-stroke; }
.trail-preview path { opacity:.55; }
.trail-preview polyline { stroke:var(--ms-accent); }
.trail-preview circle { fill:var(--ms-text-quiet); }
.trail-preview .trail-position { fill:var(--ms-accent); stroke:var(--ms-surface-card); stroke-width:2.5; vector-effect:non-scaling-stroke; }
.trail-preview ~ .playback .trail-scrubber { text-align:center; }
.trail-preview ~ .playback input { margin:0; }
.review .playback button, .trail-preview ~ .playback button { background:var(--ms-accent); color:var(--ms-on-accent); border:none; }
.run { display: grid; gap: var(--ms-space-2); padding: var(--ms-space-3); background: var(--ms-surface-card); border-radius: var(--ms-radius-md); }
.run h3 { margin: 0; font: var(--ms-t-body); font-weight: var(--ms-w-medium); }
.run p { margin: 0; font: var(--ms-t-meta); }
.items { display:grid; margin:0; gap:.625rem; }
.items div { display:flex; align-items:baseline; justify-content:space-between; gap:.5rem; flex-wrap:wrap; }
.items dt { overflow-wrap:anywhere; font:var(--ms-t-body); }
.items dd { display:flex; align-items:center; gap:.3rem; margin:0; font:var(--ms-t-meta); color:var(--ms-text-quiet); }
.items [data-attention] { color:var(--ms-text); font-weight:var(--ms-w-medium); }
.items .ms-icon { color:var(--ms-accent); inline-size:1rem; block-size:1rem; }
.thumbnail[hidden] { display: none; }
.thumbnail { display: block; inline-size: 100%; max-block-size: 12rem; object-fit: contain; border-radius: var(--ms-radius-sm); background: var(--ms-surface-sunken); }
.next p { white-space: pre-line; }`];

  state: WorkspaceState = initialWorkspaceState();
  backend: MaticBackend | null = null;
  localize?: Localize;
  dates?: DateFormat;
  /** The Activity space's intent dispatch; keeps the map canvas module out of this chunk. */
  emit: (intent: WorkspaceIntent) => void = () => {};
  /** The earlier run whose details are open; one at a time. */
  narrow = false;
  _open: string | null = null;
  _kind: ActivityKindFilter = "all";
  _room: string | null = null;
  _day: string | null = null;
  _shown = 50;
  #openedMap: string | null = null;
  #openedPhotoRow: string | null = null;
  #openedPhotoId: string | null = null;
  #waitingForPhoto = false;
  #waitingForMap = false;
  #focusedMap: HTMLElement | null = null;
  get filters() {
    return { kind: this._kind, room: this._room, day: this._day, shown: this._shown, mapId: this.#openedMap, photoRow: this.#openedPhotoRow, photoId: this.#openedPhotoId };
  }
  initialFilters?: MaticRunHistoryV4["filters"] | null;

  restorePhotoFocus(): boolean {
    const row = this.initialFilters?.photoRow;
    const target = row && this.renderRoot.querySelector<HTMLElement>(`[data-photo-row="${CSS.escape(row)}"]`);
    this.#waitingForPhoto = !!row && !target && this._galleryStatus === "loading";
    if (!target || !target.isConnected || target.offsetParent === null) return false;
    target.focus();
    return true;
  }

  // A saved map can change while its timeline is open. Return to the original
  // Activity row even when the live floor has already replaced the selection.
  restoreMapFocus(): boolean {
    const id = this.initialFilters?.mapId;
    const target = id ? this.renderRoot.querySelector<HTMLElement>(`[data-map-id="${CSS.escape(id)}"]`)
      : this.renderRoot.querySelector<HTMLElement>("[data-map-history]");
    this.#waitingForMap = !!id && !target && ["idle", "loading"].includes(this.state.resources.history.status);
    if (!target?.isConnected || target.offsetParent === null) return false;
    target.focus();
    // Safari can clear focus as the browser completes the Escape traversal.
    requestAnimationFrame(() => {
      if (target.isConnected && document.activeElement === document.body && document.hasFocus()) target.focus();
    });
    return true;
  }

  _trailPosition: number | null = null;
  _gallery: PhotoGallery | null = null;
  _galleryStatus: "idle" | "loading" | "ready" | "error" = "idle";
  _previews: Readonly<Record<string, string>> = {};
  _viewer: MaticPhotoGalleryV4["runViewer"] = null;
  readonly #viewerChunk = new LazyChunk(this, () => import("./photo-gallery"));
  #queued = new Set<string>();
  #extraRead: AbortController | null = null;
  #extraIds = "";
  #extraUrls = new Map<string, string>();
  #reviewing = false;
  #timer: number | null = null;
  #linkedRun: string | null = null;
  #dropped: WorkspaceState["trail"] = null;
  #focusRun: string | null = null;
  #galleryKey = "";
  #galleryBackend: MaticBackend | null = null;
  #galleryController: AbortController | null = null;

  // An open viewer hands its own gallery back when it closes.
  constructor() { super(); onPhotoDeleted(this, id => { if (this._gallery && !this._viewer) this._gallery = withoutPhoto(this._gallery, id); }); }

  // A link to a run (space-link.ts) opens its row and focuses it once drawn;
  // one that is gone, or the last run, which is always open, opens none.
  protected override willUpdate(changed: PropertyValues<this>): void {
    if (!this.hasUpdated && this.backend) {
      const remembered = MaticRunHistoryV4.#remembered.get(this.backend);
      MaticRunHistoryV4.#remembered.delete(this.backend);
      const filters = this.initialFilters ?? (remembered?.scope === this.#scope() ? remembered.filters : null);
      if (filters) {
        const { kind, room, day, shown } = filters;
        this._kind = kind;
        this._room = room;
        this._day = day;
        this._shown = shown;
      }
    }
    const active = this.shadowRoot?.activeElement;
    this.#focusedMap = active instanceof HTMLElement && active.dataset.mapId
      && active.dataset.mapId === this.initialFilters?.mapId ? active : null;
    if (changed.has("state") || changed.has("backend")) {
      const state = this.state;
      const entryId = state.resources.entry?.entryId;
      const previous = changed.get("state");
      if (previous?.trail !== state.trail || previous?.resources.entry?.entryId !== entryId) {
        this.#pause();
        this._trailPosition = null;
      }
      if (previous && (previous.owner?.userKey !== state.owner?.userKey || previous.resources.entry?.entryId !== entryId
        || (previous.host.administrator && !state.host.administrator))) this.#clearFilters();
      const key = state.host.administrator && state.host.connected && entryId ? entryId : "";
      if (key !== this.#galleryKey || this.backend !== this.#galleryBackend || previous?.owner?.userKey !== state.owner?.userKey) {
        this._viewer = null;
        this.#runPreviews([]);
        this.#galleryKey = key;
        this.#galleryBackend = this.backend;
        this.#galleryController?.abort();
        this.#galleryController = null;
        for (const url of Object.values(this._previews)) URL.revokeObjectURL(url);
        this._previews = {};
        this._gallery = null;
        this._galleryStatus = key && this.backend ? "loading" : "idle";
        if (key && this.backend) void this.#readGallery(key, this.backend);
      }
    }
    const linked = this.state.selection.runId;
    if (linked === this.#linkedRun) return;
    this.#linkedRun = linked;
    this.#focusRun = linked;
    if (linked) this._open = linked;
  }

  async #readGallery(entryId: string, backend: MaticBackend): Promise<void> {
    const controller = new AbortController();
    this.#galleryController = controller;
    try {
      const gallery = await backend.photoGallery(entryId, controller.signal);
      if (controller.signal.aborted || this.#galleryKey !== entryId) return;
      this._gallery = gallery;
      this._galleryStatus = "ready";
      this.requestUpdate();
      const queue = gallery.albums.flatMap((album) => album.photos.slice(0, 3)).slice(0, 60);
      this.#queued = new Set(queue.map(photo => photo.id));
      const read = async (): Promise<void> => {
        for (let photo = queue.shift(); photo && !controller.signal.aborted; photo = queue.shift()) {
          const blob = await readPhotoPreview(backend, photo.url, controller.signal).catch(() => null);
          if (!blob || controller.signal.aborted || this.#galleryKey !== entryId) continue;
          this._previews = { ...this._previews, [photo.id]: URL.createObjectURL(blob) };
          this.requestUpdate();
        }
      };
      await Promise.all(Array.from({ length: 4 }, read));
    } catch {
      if (!controller.signal.aborted && this.#galleryKey === entryId) {
        this._galleryStatus = "error";
        this.requestUpdate();
      }
    }
  }

  // A clean can include photos outside the timeline's initial preview batch.
  #runPreviews(photos: readonly GalleryPhoto[]) {
    const key = JSON.stringify(photos.map(photo => photo.url));
    if (key === this.#extraIds) return;
    this.#extraIds = key;
    this.#extraRead?.abort();
    for (const url of this.#extraUrls.values()) URL.revokeObjectURL(url);
    this.#extraUrls.clear();
    if (!photos.length || !this.backend) return;
    const controller = this.#extraRead = new AbortController();
    for (const photo of photos) {
      void readPhotoPreview(this.backend, photo.url, controller.signal).then(blob => {
        if (controller.signal.aborted || !blob) return;
        this.#extraUrls.set(photo.id, URL.createObjectURL(blob));
        this.requestUpdate();
      }).catch(() => { /* The labelled button still opens the full image. */ });
    }
  }

  #retryGallery(): void {
    const entryId = this.state.resources.entry?.entryId;
    if (!entryId || !this.backend || !this.state.host.administrator || !this.state.host.connected) return;
    this._viewer = null;
    this.#runPreviews([]);
    this.#galleryController?.abort();
    for (const url of Object.values(this._previews)) URL.revokeObjectURL(url);
    this._previews = {};
    this._gallery = null;
    this._galleryStatus = "loading";
    void this.#readGallery(entryId, this.backend);
  }

  // Cleaning history asks for the pictures of the runs it shows: the last one
  // and the earlier one open.
  protected override updated(changed: PropertyValues<this>): void {
    const review = this.renderRoot.querySelector<HTMLElement>(".review");
    if (!!review !== this.#reviewing) {
      this.#reviewing = !!review;
      this.dispatchEvent(new CustomEvent("trail-review", {detail:this.#reviewing}));
      if (review) (review.querySelector<HTMLElement>(".playback button") ?? review.querySelector<HTMLElement>(".done"))?.focus({preventScroll:true});
      else if (this._open) {
        const row = this.renderRoot.querySelector<HTMLElement>(`[data-run="${CSS.escape(this._open)}"]`);
        row?.focus({preventScroll:true});
        row?.closest("article")?.scrollIntoView({block:"nearest"});
      }
    }
    if (changed.has("_open") && this._open) {
      this.renderRoot.querySelector(".trail-actions button")?.scrollIntoView({ block: "center" });
    }
    const controls = this.renderRoot.querySelector<HTMLElement>(".playback");
    if (!controls) this.#pause();
    if (controls && !review && changed.has("state") && changed.get("state")?.trail?.id !== this.state.trail?.id) {
      controls.scrollIntoView({ block:"nearest" });
    }
    const history = this.#history();
    this.#dropClosedTrail(history);
    this.#focusLinkedRun(history);
    // A second refresh can remove the row after the first render succeeded.
    if (this.#focusedMap && !this.#focusedMap.isConnected && !this.shadowRoot?.activeElement
      && document.activeElement === document.body && this.initialFilters?.mapId === this.#focusedMap.dataset.mapId) {
      if (!this.restoreMapFocus()) this.renderRoot.querySelector<HTMLElement>('[data-launcher="type"]')?.focus();
    }
    this.#focusedMap = null;
    if (this.#waitingForPhoto) {
      if (this.shadowRoot?.activeElement?.matches('[data-launcher="type"]')) this.restorePhotoFocus();
      else this.#waitingForPhoto = false;
    }
    if (this.#waitingForMap) {
      // Never move focus away from a control the user has since chosen.
      if (this.shadowRoot?.activeElement?.matches('[data-launcher="type"]')) this.restoreMapFocus();
      else this.#waitingForMap = false;
    }
    if (this._viewer && !this._viewer.opener.isConnected) this._viewer = null;
    const runs = history?.runs ?? [];
    const expanded = runs.find(candidate => candidate.id === this._open);
    const photos = expanded && this.renderRoot.querySelector(".run-photos")
      ? photosInRunWindow(expanded, this._gallery).slice(0, 3) : [];
    this.#runPreviews(photos.filter(photo => !this.#queued.has(photo.id)));
    // Other rows ask when seen (run-picture.ts); these two also wait for a picture still being made.
    for (const run of [runs[0], expanded]) {
      if (run?.thumbnail && !this.state.runThumbnails[run.thumbnail]) this.#askPicture(run.thumbnail);
    }
  }

  readonly #askPicture = (id: string): void => this.emit({ type: "load-run-thumbnail", id });

  override disconnectedCallback(): void {
    if (this.backend && this.state && this.#scope()) {
      const { kind, room, day, shown } = this.filters;
      MaticRunHistoryV4.#remembered.set(this.backend, { scope: this.#scope(), filters: { kind, room, day, shown } });
    }
    super.disconnectedCallback();
    this.#pause();
    this._viewer = null;
    this.#runPreviews([]);
    this.#galleryController?.abort();
    for (const url of Object.values(this._previews)) URL.revokeObjectURL(url);
    this._previews = {};
  }

  #history() {
    const resource = this.state.resources.runs;
    return resource.value?.entryId === this.state.resources.entry?.entryId ? resource.value : null;
  }

  // The map draws a past trail only for the clean that is open in the list, so a filter that hides the clean takes its trail too.
  #dropClosedTrail(history: RunHistory | null): void {
    const trail = this.state.trail;
    if (!history || !trail || trail.id === "live" || trail === this.#dropped) return;
    const hidden = this.renderRoot.querySelector(".scope-filters") && !this.renderRoot.querySelector('[data-run][aria-expanded="true"]');
    if (!hidden && history.runs.some((run) => run.id === this._open && this.#trailChoices(run).some(({ id }) => id === trail.id))) return;
    this.#dropped = trail;
    this.emit({ type: "show-trail", trail: null });
  }

  #focusLinkedRun(history: RunHistory | null): void {
    const focus = this.#focusRun;
    if (!focus || this.state.resources.runs.status === "loading" || !history) return;
    if (!history.runs.some((run) => run.id === focus)) {
      this.#focusRun = null;
      return;
    }

    this.#clearFilters();
    const items = activityTimeline(
      history.runs,
      this._gallery,
      null,
      this.dates ?? { language: "en", timeZone: "UTC" },
    );
    const index = items.findIndex((entry) => entry.kind === "cleans" && entry.run.id === focus);
    if (index < 0) {
      this.#focusRun = null;
      return;
    }
    this._shown = Math.max(50, index + 1);

    const row = this.renderRoot.querySelector<HTMLElement>(`[data-run="${CSS.escape(focus)}"]`);
    if (!row) return;
    this.#focusRun = null;
    requestAnimationFrame(() => row.focus());
  }

  #t(key: string, fallback: string, placeholders?: NoticePlaceholders): string {
    return translate(this.localize, key, fallback, placeholders, this.dates);
  }

  #photoCount(count: number): string {
    return count === 1
      ? this.#t("v4_activity_photos_one", "{count} photo", { count })
      : this.#t("v4_activity_photos_other", "{count} photos", { count });
  }

  #title(run: RunRecord): string {
    if (run.planName) return run.planName;
    const names = [...run.rooms, ...run.areas].map((item) => item.name);
    return names.length ? formatList(this.dates?.language || "en", names) : this.#t("v4_run_clean", "Clean");
  }

  /** The rooms of a plan's run, which its title (the plan name) leaves out. */
  #rooms(run: RunRecord): string | null {
    if (!run.planName) return null;
    const names = [...run.rooms, ...run.areas].map((item) => item.name);
    if (names.length <= 2) return names.length ? formatList(this.dates?.language || "en", names) : null;
    return this.#t("v4_run_rooms_more", "{first}, {second} + {count}", { first: names[0]!, second: names[1]!, count: names.length - 2 });
  }

  /** A day filter choice short enough to show in a third of a phone's width, with the year when it isn't this year. */
  #dayOption(key: string, heading: string): string {
    if (key === "unknown" || !/^\d{4}-\d{2}-\d{2}$/u.test(key)) return heading;
    const year = formatDateTime(new Date().toISOString(), { language: "en", timeZone: this.dates?.timeZone }, { year: "numeric" });
    return formatDateTime(key, { language: this.dates?.language || "en", timeZone: "UTC" },
      { month: "short", day: "numeric", ...key.startsWith(year) ? {} : { year: "numeric" } });
  }

  #when(run: RunRecord, expanded: boolean): string {
    if (!run.startedAt) return this.#t("v4_run_time_unknown", "Time not reported");
    const start = formatDateTime(run.startedAt, this.dates, { timeStyle:"short" });
    if (!run.endedAt) return start;
    const seconds = (Date.parse(run.endedAt) - Date.parse(run.startedAt)) / 1000;
    if (!(seconds >= 0)) return start;
    const day = (value:string) => formatDateTime(value, this.dates, { dateStyle:"medium" });
    const sameDay = !expanded || day(run.startedAt) === day(run.endedAt);
    const end = formatDateTime(run.endedAt, this.dates, sameDay ? { timeStyle:"short" } : undefined);
    const range = expanded && start !== end ? this.#t("v4_run_interval", "{start} to {end}", { start, end }) : start;
    return `${range} · ${formatDuration(this.dates?.language || "en", seconds)}`;
  }

  /** How a clean ended and, when it stopped short, how much of it was done. */
  #outcome(run: RunRecord): string | TemplateResult {
    const left = [...run.rooms, ...run.areas].filter(({ result }) => result !== "completed");
    const progress = run.outcome === "not_finished"
      ? left.length && left.length < run.rooms.length + run.areas.length && left.length < 3 && !left.some(({ result }) => result === "unknown")
        ? this.#t("v4_run_left", "{rooms} not finished", { rooms: formatList(this.dates?.language ?? "en", left.map(({ name }) => name)) }) : runProgress(run, (key, fallback, values) => this.#t(key, fallback, values)) : "";
    return progress ? html`${this.#ending(run)} · ${progress}` : this.#ending(run);
  }

  #ending(run: RunRecord): string | TemplateResult {
    const t: Translate = (key, fallback, values) => this.#t(key, fallback, values);
    if (run.ending === "low_battery") return this.#t("v4_run_battery_short", "Stopped early · Low battery");
    if (run.ending !== "smart_stop" || !run.smartStopTarget) return runOutcomeLabel(run, t);
    const marker = "\uE000";
    const phrase = runOutcomeLabel(run, t, marker);
    const position = phrase.indexOf(marker);
    return position < 0 ? phrase : html`${phrase.slice(0, position)}<bdi>${smartStopTargetName(run.smartStopTarget, t)}</bdi>${phrase.slice(position + marker.length)}`;
  }

  #nextStep(run: RunRecord): string | null {
    if (run.ending === "low_battery" || run.ending === "smart_stop") return null;
    if (run.smartStopTarget && ["connection_lost", "home_assistant", "unknown"].includes(run.ending)) {
      return this.#t("v4_run_check_dock", "Check whether the robot docked before starting another clean.");
    }
    if (run.ending === "robot_problem") return this.#t("v4_run_next_problem", "Check the robot, then clean the rest.");
    const unfinished = [...run.rooms, ...run.areas].some((item) => item.result !== "completed");
    return run.source === "home_assistant" && run.outcome === "not_finished" && unfinished
      ? this.#t("v4_run_next_unfinished", "Rooms and areas that didn't finish weren't marked as cleaned.")
      : null;
  }
  #result(result: RunItemResult): string {
    switch (result) {
      case "completed": return this.#t("v4_run_item_completed", "Done");
      case "partial": return this.#t("v4_run_item_partial", "Partly done");
      case "stopped": return this.#t("v4_run_item_stopped", "Stopped");
      case "interrupted": return this.#t("v4_run_item_interrupted", "Interrupted");
      case "problem": return this.#t("v4_run_item_problem", "Problem");
      case "unconfirmed": return this.#t("v4_run_item_unconfirmed", "Not confirmed");
      case "skipped": return this.#t("v4_run_item_skipped", "Skipped");
      case "unreachable": return this.#t("v4_run_item_unreachable", "Couldn't reach");
      case "running": return this.#t("v4_run_item_running", "In progress");
      case "not_started": return this.#t("v4_run_item_not_started", "Not started");
      case "unknown": return this.#t("v4_run_item_unknown", "Not reported");
    }
  }

  #items(items: readonly RunItem[]) {
    return items.length ? html`<dl class="items">${items.map((item) => html`
      <div><dt><bdi>${item.name}</bdi></dt>
        <dd ?data-attention=${["interrupted","problem","unreachable","partial"].includes(item.result)}>
          ${item.result === "completed" ? icon(mdiCheckCircleOutline) : nothing}${this.#result(item.result)}</dd></div>`)}</dl>` : nothing;
  }

  #trailChoices(run: RunRecord) {
    const choices = [...run.trails];
    if (run.trail) {
      const index = choices.findIndex((trail) => trail.id === run.trail);
      const currentFrame = this.#history()?.mapSessionKey ?? this.state.resources.entry?.mapSessionKey ?? "";
      const current = { id: run.trail, mapSessionKey: currentFrame, startedAt: run.startedAt };
      if (index < 0) choices.push(current);
    }
    return choices;
  }

  #savedMapForTrail(mapSessionKey: string) {
    const history = this.state.resources.history.value;
    if (!history || history.entryId !== this.state.resources.entry?.entryId) return null;
    return history.floors.flatMap((floor) => floor.snapshots)
      .find((snapshot) => !snapshot.imported && snapshot.mapSessionKey === mapSessionKey) ?? null;
  }

  #trailWhen(run: RunRecord, startedAt: string | null, index: number): string {
    const value = startedAt ?? run.startedAt;
    return value ? formatDateTime(value, this.dates)
      : this.#t("v4_run_trail_number", "Trail {number}", { number: index + 1 });
  }

  #trailPreview(trail: NonNullable<WorkspaceState["trail"]>, label: string, selectedPosition: number | null) {
    const points = trail.segments.flat();
    if (!points.length) return html`<p class="ms-meta">${this.#t("v4_run_trail_empty", "No path points were recorded for this trail.")}</p>`;
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const scale = Math.min(1320 / Math.max(maxX - minX, 0.2), 840 / Math.max(maxY - minY, 0.2));
    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    const project = (point: TrailPoint): readonly [number, number] => [
      750 + (point[0] - centerX) * scale,
      500 - (point[1] - centerY) * scale,
    ];
    const position = Math.max(0, Math.min(selectedPosition ?? points.length - 1, points.length - 1));
    const [selectedX, selectedY] = project(points[position]!);
    let offset = 0;
    return svg`<svg class="trail-preview" viewBox="0 0 1500 1000" role="img" aria-label=${label}>
      <title>${label}</title>
      ${trail.segments.map(segment => {
        const count = position + 1 - offset;
        offset += segment.length;
        if (!segment.length) return nothing;
        if (segment.length === 1) {
          const [x, y] = project(segment[0]!);
          return svg`<circle cx=${x} cy=${y} r="14"></circle>`;
        }
        const coords = segment.map(point => {
          const [x, y] = project(point);
          return `${x.toFixed(2)},${y.toFixed(2)}`;
        });
        return svg`<path d=${"M" + coords.join(" L")}></path>
          ${count > 1 ? svg`<polyline points=${coords.slice(0, count).join(" ")}></polyline>` : nothing}`;
      })}
      <circle class="trail-position" cx=${selectedX} cy=${selectedY} r="32"></circle>
    </svg>`;
  }

  #details(run: RunRecord) {
    const choices = this.#trailChoices(run);
    const frameKey = trailFrameKey(this.state);
    const selected = this.state.trail;
    const next = this.#nextStep(run);
    const picture = run.thumbnail ? this.state.runThumbnails[run.thumbnail] : undefined;
    const preview = picture ? html`<img class="thumbnail" src=${picture}
      @error=${(e: Event) => (e.currentTarget as HTMLImageElement).hidden = true}
      @load=${(e: Event) => (e.currentTarget as HTMLImageElement).hidden = false}
      alt=${this.#t("v4_run_map_picture", "The robot's map of this clean")}>` : nothing;
    return html`
      ${run.source === "robot" && run.thumbnail === run.id
        ? coverageControl(this.state, this.dates, this.#t.bind(this), this.emit, run.id, preview) : preview}
      ${run.source === "robot" ? html`<p class="ms-meta">${runStarterLabel(run, (key, fallback, values) => this.#t(key, fallback, values))}</p>` : nothing}
      ${run.rooms.length || run.areas.length ? this.#items([...run.rooms, ...run.areas])
        : html`<p class="ms-meta">${this.#t("v4_run_rooms_unknown", "Rooms not reported")}</p>`}
      ${next ? html`<p class="guidance">${next}</p>` : nothing}
      ${choices.length ? html`<div class="stack" role="group" aria-label=${this.#t("v4_run_trails", "Trails from this clean")}>
        ${choices.map((choice, index) => {
          const shown = selected?.id === choice.id;
          const matchesFrame = frameKey !== null && choice.mapSessionKey === frameKey
            && (!shown || selected?.mapSessionKey === choice.mapSessionKey);
          const savedMap = matchesFrame ? null : this.#savedMapForTrail(choice.mapSessionKey);
          const when = this.#trailWhen(run, choice.startedAt, index);
          const label = matchesFrame
            ? shown ? this.#t("v4_run_hide_trail", "Hide trail") : this.#t("v4_run_show_trail", "Show trail on map")
            : shown ? this.#t("v4_run_hide_preview", "Hide preview")
              : savedMap ? this.#t("v4_run_preview", "Preview") : this.#t("v4_run_preview_trail", "Preview trail");
          const change = (trail: string | null, snapshotId?: string) => {
            this.#pause();
            this._trailPosition = null;
            this.emit({ type: "show-trail", trail, ...(snapshotId ? { snapshotId } : {}) });
          };
          return html`<div class="stack">
            <div class="trail-actions" role="group" aria-label=${when}>
              ${choices.length > 1 ? html`<span class="ms-meta">${when}</span>` : nothing}
              ${savedMap ? html`<button class="ms-btn ms-btn--secondary" type="button"
                @click=${() => change(choice.id, savedMap.id)}>
                ${this.#t("v4_run_show_trail_saved_map", "Show trail on saved map")}
              </button>` : nothing}
              <button class=${savedMap ? "ms-btn" : "ms-btn ms-btn--secondary"} type="button" aria-pressed=${String(shown)}
                @click=${() => change(shown ? null : choice.id)}>${label}</button>
            </div>
            ${shown && !matchesFrame && selected
              ? this.#trailPreview(selected, this.#t("v4_run_trail_preview", "Path preview from {date}", { date: when }), this._trailPosition)
              : nothing}
            ${shown && !matchesFrame && !savedMap ? html`<p class="ms-meta">${this.#t("v4_run_trail_other_map", "The map for this trail is unavailable.")}</p>` : nothing}
            ${shown && selected?.id === choice.id ? this.#trailScrubber(this.narrow && !matchesFrame) : nothing}
          </div>`;
        })}
      </div>` : nothing}
    `;
  }

  #pause() {
    if (this.#timer === null) return;
    window.clearInterval(this.#timer);
    this.#timer = null;
    this.requestUpdate();
  }

  #seek(position: number) {
    this._trailPosition = position;
    this.emit({ type: "inspect-trail-point", position });
  }

  // Sample recorded points in order. Never draw a path across missing segments.
  #play(last: number) {
    if (this.#timer !== null) return this.#pause();
    const from = this._trailPosition ?? last;
    const start = from >= last ? 0 : from;
    const frames = Math.min(last, 120);
    let frame = 0;
    this.#seek(start);
    this.#timer = window.setInterval(() => {
      if (document.hidden) return this.#pause();
      const position = Math.min(last, start + Math.floor(++frame * last / frames));
      this.#seek(position);
      if (position === last) this.#pause();
    }, Math.max(100, Math.min(700, 12000 / frames)));
    this.requestUpdate();
  }

  #review(run: RunRecord) {
    return html`<section class="review" aria-label=${this.#t("v4_run_trail_scrub", "Clean trail")}>
      <header>
        <div><h3><bdi>${this.#title(run)}</bdi></h3>
          ${run.startedAt ? html`<time class="ms-meta" datetime=${run.startedAt}>${formatDateTime(run.startedAt, this.dates)}</time>` : nothing}
        </div>
        <button class="ms-btn done" type="button" @click=${() => {
          this.#pause();
          this.emit({type:"show-trail", trail:null});
        }}>${this.#t("v4_run_trail_done", "Done")}</button>
      </header>
      ${this.#trailScrubber(true)}
    </section>`;
  }

  // Snap to recorded positions only, even across gaps in the route.
  #recordingTimes(points: readonly TrailPoint[]) {
    const start = points[0]?.[2];
    if (start == null) return null;
    const times: number[] = [];
    for (const point of points) {
      if (point[2] == null) return null;
      const ms = Math.round((point[2] - start) * 1000);
      if (ms <= (times.at(-1) ?? -1)) return null;
      times.push(ms);
    }
    return times.at(-1)! >= 1000 ? times : null;
  }

  #nearest(times: number[], value: number) {
    let low = 0, high = times.length - 1;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (times[mid]! < value) low = mid + 1;
      else high = mid;
    }
    return low && value - times[low - 1]! < times[low]! - value ? low - 1 : low;
  }

  #trailProgress(times: number[], position: number) {
    const end = times.at(-1)!;
    const clock = (ms: number) => {
      const seconds = Math.floor(ms / 1000);
      const minutes = Math.floor(seconds / 60);
      const pad = (value: number) => String(value).padStart(2, "0");
      const prefix = end >= 3600000 ? Math.floor(minutes / 60) + ":" + pad(minutes % 60) : minutes;
      return prefix + ":" + pad(seconds % 60);
    };
    return clock(times[position]!) + " / " + clock(end);
  }

  #trailScrubber(compact = false) {
    const trail = this.state.trail;
    const points = trail?.segments.flat() ?? [];
    if (!trail || points.length < 2) return nothing;
    const position = Math.max(0, Math.min(this._trailPosition ?? points.length - 1, points.length - 1));
    const point = points[position];
    const valueText = typeof point?.[2] === "number"
      ? formatDateTime(new Date(point[2] * 1000).toISOString(), this.dates)
      : this.#t("v4_inspect_point_of", "{number} of {count}", { number: position + 1, count: points.length });
    const times = compact ? this.#recordingTimes(points) : null;
    const progress = times ? this.#trailProgress(times, position)
      : this.#t("v4_run_trail_point", "Point {number} of {count}", { number: position + 1, count: points.length });
    const playing = this.#timer !== null;
    return html`<div class="playback">
      <button class="ms-btn ms-btn--secondary" type="button"
        aria-label=${playing ? this.#t("v4_run_pause", "Pause trail") : this.#t("v4_run_play", "Play trail")}
        @click=${() => this.#play(points.length - 1)}>${icon(playing ? mdiPause : mdiPlay)}</button>
      <label class="trail-scrubber"><span class="ms-sr-only">${this.#t("v4_run_trail_scrub", "Clean trail")}</span>
      <input class="ms-range" type="range" min="0" max=${String(times?.at(-1) ?? points.length - 1)} step="1" .value=${String(times?.[position] ?? position)}
        aria-valuetext=${valueText}
        @keydown=${(event: KeyboardEvent) => {
          if (!times || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
          event.preventDefault();
          const rtl = (event.currentTarget as HTMLElement).matches(":dir(rtl)");
          const forward = event.key === "ArrowUp" || event.key === (rtl ? "ArrowLeft" : "ArrowRight");
          this.#pause();
          this.#seek(Math.max(0, Math.min(times.length - 1, position + (forward ? 1 : -1))));
        }}
        @input=${(event: Event) => {
          const selected = Number((event.currentTarget as HTMLInputElement).value);
          this.#pause();
          const index = times ? this.#nearest(times, selected) : selected;
          if (times) (event.currentTarget as HTMLInputElement).value = String(times[index]);
          this.#seek(index);
        }}>
      <span class="ms-meta ms-num" aria-hidden="true" dir="auto">${compact ? progress : valueText}</span>
    </label></div>`;
  }

  // The next run of a schedule set in the Matic app; read only, edited there.
  #next() {
    const next = this.state.nextSchedule;
    if (!next || !(Date.parse(next.startsAt) > Date.now())) return nothing;
    return html`
      <section class="run next" aria-labelledby="next-schedule">
        <h3 id="next-schedule">${this.#t("v4_home_robot_schedule", "Next clean")}</h3>
        <p><strong><bdi>${next.name}</bdi></strong> · ${formatDateTime(next.startsAt, this.dates, { weekday: "short", hour: "numeric", minute: "2-digit" })}</p>
        ${next.detail ? html`<p class="ms-meta">${next.detail}</p>` : nothing}
      </section>
    `;
  }

  #clearFilters() {
    this.#openedPhotoRow = null;
    this.#openedPhotoId = null;
    this.#waitingForPhoto = false;
    this.#openedMap = null;
    this.#waitingForMap = false;
    this._kind = "all";
    this._room = null;
    this._day = null;
    this._shown = 50;
  }

  #timeline(history: RunHistory | null) {
    const mapsOnly = this._kind === "maps";
    // Saved versions are an archive, not events in the everyday feed.
    const maps = mapsOnly && this.state.resources.history.value?.entryId === this.state.resources.entry?.entryId
      ? this.state.resources.history.value : null;
    const all = activityTimeline(history?.runs ?? [], this._gallery, maps,
      this.dates ?? { language: "en", timeZone: "UTC" }, new Date(), this.#t("v4_activity_no_date", "Date not reported"));
    // A refresh can temporarily drop the selected room or date. Keep both
    // choices visible until the user clears them, even when no rows match.
    const language = this.dates?.language ?? "en";
    const scoped = filterActivityTimeline(all, this._kind, null);
    const rooms = this._kind === "maps" ? [] : activityRooms(scoped, language, this._room);
    const selectedRoom = this._room?.toLocaleLowerCase();
    const days = new Map(scoped.map((entry) => [entry.dayKey ?? "unknown", entry.dayHeading]));
    if (this._day && !days.has(this._day)) {
      days.set(this._day, this._day === "unknown" ? this.#t("v4_activity_no_date", "Date not reported")
        : formatDateTime(this._day, { language, timeZone: "UTC" }, { dateStyle: "long" }));
    }
    const photos = this._kind === "all" || this._kind === "photos";
    const historyAccess = mapsOnly && this.state.host.administrator && this.state.host.connected;
    const showDay = days.size > 1 || !!this._day;
    const canShowEmpty = ((this._kind !== "cleans" && this._kind !== "all") || this.state.resources.runs.status === "ready")
      && (!photos || (this._galleryStatus !== "loading" && this._galleryStatus !== "error"))
      && (!mapsOnly || !["loading", "error"].includes(this.state.resources.history.status));
    const filtered = filterActivityTimeline(all, this._kind, this._room, this._day);
    const grouped = groupActivityDays(filtered.slice(0, this._shown));
    return html`
      <section class="feed" aria-label=${this.#t("v4_activity_timeline", "Activity timeline")}>
        <div class="scope-filters" style=${`--longest: ${Math.max(this.#t("v4_activity_all", "Overview").length, (this._room ?? this.#t("v4_activity_all_rooms", "All rooms")).length, this._day ? 12 : this.#t("v4_activity_all_days", "All days").length)}`}>
          <select class="ms-select" data-launcher="type" aria-label=${this.#t("v4_activity_filter_kind", "Filter by type")}
            @change=${(event: Event) => {
              this._kind = (event.currentTarget as HTMLSelectElement).value as ActivityKindFilter;
              if (this._kind === "maps") this._room = null;
              this._shown = 50;
            }}>
            ${([
              ["all", this.#t("v4_activity_all", "Overview")],
              ["cleans", this.#t("v4_activity_cleans", "Cleans")],
              ["photos", this.#t("v4_activity_photos", "Photos")],
              ["maps", this.#t("v4_activity_maps", "Maps")],
            ] as const).map(([kind, label]) => html`<option value=${kind} .selected=${this._kind === kind}>${label}</option>`)}
          </select>
          ${rooms.length > 1 || this._room ? html`<label class="room-filter ms-meta">
            <select aria-label=${this.#t("v4_activity_filter_room", "Room")} class="ms-select" @change=${(event: Event) => { this._room = (event.currentTarget as HTMLSelectElement).value || null; this._shown = 50; }}>
              <option value="" .selected=${!this._room}>${this.#t("v4_activity_all_rooms", "All rooms")}</option>
              ${rooms.map((room) => html`<option dir="auto" value=${room} .selected=${room.toLocaleLowerCase() === selectedRoom}>${room}</option>`)}
            </select>
          </label>` : nothing}
          ${showDay ? html`<label class="date-filter ms-meta">
            <select aria-label=${this.#t("v4_activity_filter_day", "Day")} class="ms-select" @change=${(event: Event) => { this._day = (event.currentTarget as HTMLSelectElement).value || null; this._shown = 50; }}>
              <option value="" .selected=${!this._day}>${this.#t("v4_activity_all_days", "All days")}</option>
              ${[...days].map(([key, heading]) => html`<option value=${key} .selected=${key === this._day}>${this.#dayOption(key, heading)}</option>`)}
            </select>
          </label>` : nothing}
        </div>
        ${historyAccess ? html`<button data-map-history class="map-history ms-btn ms-btn--secondary" type="button"
          @click=${() => this.emit({ type: "open-workflow", workflow: "history" })}>${this.#t("v4_map_history", "Map history")}</button>` : nothing}
        ${this._room || this._day ? html`
          <button type="button" class="clear-filters ms-btn ms-btn--secondary" @click=${() => {
            this.#clearFilters();
            this.renderRoot.querySelector<HTMLSelectElement>('[data-launcher="type"]')?.focus();
          }}>${this.#t("v4_activity_clear", "Clear filters")}</button>` : nothing}
        ${grouped.length ? repeat(grouped, (day) => day.id, (day) => html`<section class="day" aria-labelledby=${`activity-${day.id}`}>
          <h3 class="ms-meta" id=${`activity-${day.id}`}>${day.heading}</h3>
          <div class="ms-group">${repeat(day.items, (entry) => entry.id, (entry) => {
            if (entry.kind === "cleans") {
              const run = entry.run;
              const open = this._open === run.id;
              return html`<article class="entry">
                <button class="ms-row" type="button" data-run=${run.id} aria-expanded=${String(open)} @click=${() => { this._open = open ? null : run.id; }}>
                  <span class="ms-row__body"><strong><bdi>${this.#title(run)}</bdi></strong>${this.#rooms(run) ? html`<small class="run-rooms"><bdi>${this.#rooms(run)}</bdi></small>` : nothing}<small>${this.#when(run, open)}${open ? nothing : html` · ${this.#outcome(run)}`}</small>
                    ${open ? html`<small class="result">${this.#outcome(run)}</small>` : nothing}</span>
                  ${run.thumbnail && !open ? html`<matic-run-picture-v4 .picture=${run.thumbnail} .src=${this.state.runThumbnails[run.thumbnail]} .ask=${this.#askPicture}></matic-run-picture-v4>` : nothing}
                  ${icon(open ? iconChevronUp : iconChevronDown)}
                </button>
                ${open ? html`<div class="stack">${this.#details(run)}${this.#runPhotos(run)}</div>` : nothing}
              </article>`;
            }
            if (entry.kind === "photos") {
              const matches = selectedRoom ? entry.album.photos.filter(photo => photo.area?.toLocaleLowerCase() === selectedRoom) : entry.album.photos;
              const photos = matches.slice(0, 3);
              const single = entry.album.id === "manual" && matches.length === 1;
              const title = single ? this.#t("v4_photo_alt", "Photo") : entry.album.id === "manual"
                ? this.#t("v4_photos_single", "Single photos") : this.#t("v4_activity_photo_tour", "Photo check");
              const detail = single ? photos[0]?.area : this.#photoCount(matches.length);
              return html`<article class="entry photo-entry">
                <button class="ms-row" type="button" data-photo-row=${entry.id} @click=${() => this.#openPhoto(entry.id, photos[0])}>
                  <span class="ms-row__body"><strong>${title}</strong>
                    <small>${detail ? html`<bdi>${detail}</bdi> · ` : nothing}${photos[0] ? formatDateTime(photos[0].capturedAt, this.dates, { timeStyle: "short" }) : this.#t("v4_run_time_unknown", "Time not reported")}</small></span>
                </button>
                <span class="thumbs">${photos.map(photo => this._previews[photo.id]
                  ? html`<button type="button" @click=${() => this.#openPhoto(entry.id, photo)}>
                      <img src=${this._previews[photo.id]} alt=${[photo.area ?? this.#t("v4_photo_alt", "Photo"), formatDateTime(photo.capturedAt, this.dates)].join(" · ")} loading="lazy">
                    </button>` : nothing)}</span>
              </article>`;
            }
            const name = entry.snapshot.name?.trim();
            const floor = entry.floor.label?.trim() || (entry.floor.active
              ? this.#t("v4_current_floor", "Current floor")
              : this.#t("v4_saved_floor", "Saved floor {number}", { number: entry.floor.ordinal ?? (maps?.floors.indexOf(entry.floor) ?? 0) + 1 }));
            const time = formatDateTime(entry.snapshot.createdAt, this.dates, { timeStyle: "short" });
            return html`<article class="entry map-entry">
              <button class="ms-row" type="button" data-map-id=${entry.snapshot.id} @click=${() => {
                this.#openedMap = entry.snapshot.id;
                this.emit({ type: "set-history", historyId: entry.snapshot.id });
              }}>
                <span class="ms-row__body">
                  <strong><bdi>${name || floor}</bdi></strong>
                  ${name && name !== floor ? html`<small><bdi>${floor}</bdi></small>` : nothing}
                </span>
                <time class="ms-meta ms-num" datetime=${entry.snapshot.createdAt}>${time}</time>
                ${icon(iconChevronRight, { directional: true })}
              </button>
            </article>`;
          })}</div>
        </section>`) : this._kind === "photos" && this._galleryStatus === "ready" && !this._gallery?.albums.length
          ? html`<div><p>${this.#t("v4_activity_photos_empty", "No photos are saved yet.")}</p>
          </div>`
          : mapsOnly && !scoped.length && this.state.resources.history.status === "ready"
            ? html`<p>${this.#t("v4_activity_maps_empty", "No saved maps yet.")}</p>`
          : !canShowEmpty ? nothing : html`<p>${all.length
            ? this.#t("v4_activity_no_matches", "No activity matches these filters.")
            : this.#t("v4_activity_empty", "Cleans and photo checks will appear here.")}</p>`}
        ${this._shown < filtered.length
          ? html`<button class="ms-btn ms-btn--secondary more" type="button" @click=${() => { this._shown += 50; }}>${this.#t("v4_activity_show_more", "Show more")}</button>` : nothing}
        ${photos && this._galleryStatus === "loading" ? html`<p class="ms-meta" role="status">${this.#t("v4_activity_photos_loading", "Loading photos…")}</p>` : nothing}
        ${photos && this._galleryStatus === "error" ? html`<div><p class="ms-meta" id="photos-error" role="status">${this.#t("v4_activity_photos_unavailable", "Home Assistant can't load photos right now. Try again.")}</p>
          <button class="ms-btn ms-btn--secondary" type="button" aria-describedby="photos-error" @click=${this.#retryGallery}>${this.#t("v4_retry", "Try again")}</button>
          </div>` : nothing}
        ${historyAccess && !scoped.length && this.state.resources.history.status === "loading"
          ? html`<p class="ms-meta" role="status">${this.#t("v4_loading_history", "Loading map history…")}</p>` : nothing}
        ${mapsOnly && this.state.host.administrator && this.state.host.connected && this.state.resources.history.status === "error"
          ? html`<div><p class="ms-meta" id="maps-error" role="status">${this.#t("v4_activity_maps_unavailable", "Home Assistant can't load saved maps right now. Try again.")}</p>
            <button class="ms-btn ms-btn--secondary" type="button" aria-describedby="maps-error" @click=${() => this.emit({ type: "refresh-history" })}>${this.#t("v4_retry", "Try again")}</button></div>` : nothing}
      </section>
    `;
  }

  #openPhoto(row: string, photo?: GalleryPhoto) {
    const entryId = this.state.resources.entry?.entryId;
    if (!entryId || !photo) return;
    this.#openedPhotoRow = row;
    this.#openedPhotoId = photo.id;
    this.emit({ type: "open-workflow", workflow: "photos" });
  }

  #runPhotos(run: RunRecord) {
    const photos = photosInRunWindow(run, this._gallery);
    if (!photos.length) return nothing;
    const title = this.#t("v4_run_photos_during", "Photos from the same time");
    const viewer = this._viewer;
    const preview = (photo: GalleryPhoto) => this._previews[photo.id] ?? this.#extraUrls.get(photo.id);
    return html`<section class="stack" aria-label=${title}>
      <strong>${title} · ${photos.length}</strong>
      <div class="run-photos">${photos.slice(0, 3).map((photo, index) => html`<button class="run-photo" type="button"
        aria-haspopup="dialog" aria-label=${[photo.area ?? this.#t("v4_photo_alt", "Photo"), formatDateTime(photo.capturedAt, this.dates)].join(" · ")}
        @click=${(event: Event) => {
          if (!this._gallery) return;
          this.#pause();
          this._viewer = { gallery: this._gallery, ids: new Set(photos.map(item => item.id)), photo, opener: event.currentTarget as HTMLElement };
          this.#viewerChunk.request();
        }}>
        ${preview(photo) ? html`<img src=${preview(photo)} alt="" loading="lazy">`
          : html`<span class="placeholder">${photo.area ?? this.#t("v4_photo_alt", "Photo")}</span>`}
        ${index === 2 && photos.length > 3 ? html`<span class="extra">+${photos.length - 3}</span>` : nothing}
        <time datetime=${photo.capturedAt}>${formatDateTime(photo.capturedAt, this.dates, { timeStyle:"short" })}</time>
      </button>`)}</div>
      ${!viewer ? nothing : this.#viewerChunk.status !== "ready"
        ? chunkStatus(this.#viewerChunk.status, this.localize, () => window.location.reload())
        : html`<matic-photo-gallery-v4 .runViewer=${viewer} .backend=${this.backend} .entryId=${this.#galleryKey}
            .dates=${this.dates} .localize=${this.localize}
            @run-viewer-closed=${({ detail }: CustomEvent<PhotoGallery>) => { this._gallery = detail; this._viewer = null; }}></matic-photo-gallery-v4>`}
    </section>`;
  }

  protected override render() {
    const resource = this.state.resources.runs;
    const history = this.#history();
    // Only replace the timeline when the selected recording is visible on this map.
    const trail = this.state.trail;
    if (this.narrow && trail && trail.id !== "live" && trail.mapSessionKey === trailFrameKey(this.state)
      && trail.segments.reduce((count, segment) => count + segment.length, 0) > 1 && !this.#focusRun) {
      const run = history?.runs.find(candidate => candidate.id === this._open);
      if (run && this.#trailChoices(run).some(choice => choice.id === trail.id && choice.mapSessionKey === trail.mapSessionKey)) {
        return this.#review(run);
      }
    }
    const cleans = this._kind === "all" || this._kind === "cleans";
    const failure = cleans && resource.status === "error" ? html`<div>
      <p id="history-error" role="status">${history ? this.#t("v4_runs_stale", "Showing saved cleans. Couldn't refresh history.")
        : this.#t("v4_runs_unavailable", "Couldn't load cleaning history.")}</p>
      <button class="ms-btn ms-btn--secondary" type="button" aria-describedby="history-error" @click=${() => this.emit({ type: "open-workflow", workflow: "runs" })}>${this.#t("v4_retry", "Try again")}</button></div>` : nothing;
    // Keep the timeline mounted while the independent clean history loads.
    const loading = cleans && !history && failure === nothing;
    return html`
      <div class="stack">
        ${this.#next()}
        ${loading ? html`<p class="ms-meta" role="status">${this.#t("v4_runs_loading", "Loading cleaning history…")}</p>` : failure}
        ${!cleans || !history || history.robotHistory || resource.status === "error" ? nothing : html`<p class="ms-meta">${this.#t("v4_runs_robot_unavailable", "Cleans started from the Matic app can't be read right now.")}</p>`}
        ${this.#timeline(history)}
      </div>
    `;
  }
}

if (!customElements.get(RUN_HISTORY_TAG)) {
  customElements.define(RUN_HISTORY_TAG, MaticRunHistoryV4);
}
