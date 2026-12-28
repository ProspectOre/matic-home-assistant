import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { activityRooms, activityTimeline, groupActivityDays, inRoom, lastSevenDays, photosInRunWindow, type CleanActivity, type PhotoActivity } from "./activity-timeline-data";
import type { MaticBackend } from "./backend";
import { cleanPairs, cleanTripTitle, momentName } from "./clean-photos";
import type { DateFormat, Localize, WorkspaceIntent, WorkspaceState } from "./contracts";
import { controls } from "./controls";
import { icon } from "./icons";
import { iconChevronRight } from "./workflow-icons";
import { LazyChunk, chunkStatus } from "./lazy-chunk";
import { listStyles } from "./list-styles";
import { formatDateTime, translate } from "./localize";
import { PageHistory } from "./page-history";
import { onPhotoDeleted, withoutPhoto } from "./photo-deletions";
import type { MaticPhotoGalleryV4 } from "./photo-gallery";
import type { GalleryPhoto, PhotoGallery } from "./photo-gallery-data";
import { readPhotoPreview } from "./photo-preview-cache";
import type { Translate } from "./plan-copy";
import type { RunHistory, RunRecord } from "./run-history-data";
import { runTrails, type MaticRunPageV4 } from "./run-page";
import { runOutcome, runRooms, runTime, runTitle } from "./run-text";
import "./run-picture";
import { selectControls } from "./select-controls";
import { initialWorkspaceState } from "./state";
import { formatDuration } from "./time-formats";
import { base, tokens } from "./tokens";

const RUN_HISTORY_TAG = "matic-run-history-v4";

/**
 * Activity: every clean and photo by day, newest first, and one page per clean
 * (run-page.ts). It reads what Home Assistant and the robot recorded and says
 * "not reported" rather than guessing; nothing here starts a clean or marks a
 * room cleaned.
 */
export class MaticRunHistoryV4 extends LitElement {
  static #remembered = new WeakMap<MaticBackend, {
    scope: string;
    filters: Pick<MaticRunHistoryV4["filters"], "room" | "shown">;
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
    _open: { state: true },
    _room: { state: true },
    _shown: { state: true },
    _gallery: { state: true },
    _galleryStatus: { state: true },
    _previews: { state: true },
    _viewer: { state: true },
  };

  static override styles = [tokens, base, controls, selectControls, listStyles, css`
:host { display: block; min-inline-size: 0; }
.stack { display: grid; gap: var(--ms-space-3); }
.feed { display: grid; gap: var(--ms-space-4); }
.tools { display: flex; flex-wrap: wrap; align-items: center; gap: var(--ms-space-2); }
.tools > select { flex: 1 1 8rem; min-inline-size: 0; }
.tools > button { white-space: normal; }
.day { display: grid; gap: var(--ms-space-2); }
.day h3 { margin:0; font:var(--ms-t-body); font-weight:var(--ms-w-medium); color:var(--ms-text); }
p { margin: 0; }
.entry { min-inline-size: 0; }
.entry > .ms-row { --ms-local: inherit; min-block-size: 4.25rem; min-inline-size: 0; padding-inline: var(--ms-space-4); flex-wrap: wrap; overflow-wrap: anywhere; border-radius: 0; }
.entry > .ms-row > .ms-icon { color: var(--ms-text-quiet); }
.entry .ms-row__body { flex: 1 1 8rem; }
.entry .ms-row__body .result { color:var(--ms-text); font-weight:var(--ms-w-medium); }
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
.pairs { display:grid; gap:var(--ms-space-3); margin:0; padding:0; list-style:none; max-inline-size:32rem; }
.pairs li { display:grid; gap:var(--ms-space-1); min-inline-size:0; }
.pair { display:grid; grid-template-columns:1fr 1fr; gap:var(--ms-space-2); align-items:start; }
.pair .run-photo { max-inline-size:none; text-align:start; }
.pair .placeholder { display:grid; place-items:center; aspect-ratio:4/3; border-radius:var(--ms-radius-sm); background:var(--ms-surface-sunken); padding:var(--ms-space-2); font:var(--ms-t-meta); color:var(--ms-text-quiet); text-align:center; }
.more { min-block-size:var(--ms-control); }
.run { display: grid; gap: var(--ms-space-2); padding: var(--ms-space-3); background: var(--ms-surface-card); border-radius: var(--ms-radius-md); }
.run h3 { margin: 0; font: var(--ms-t-body); font-weight: var(--ms-w-medium); }
.run p { font: var(--ms-t-meta); }
.next p { white-space: pre-line; }`];

  state: WorkspaceState = initialWorkspaceState();
  backend: MaticBackend | null = null;
  localize?: Localize;
  dates?: DateFormat;
  /** The Activity space's intent dispatch; keeps the map canvas module out of this chunk. */
  emit: (intent: WorkspaceIntent) => void = () => {};
  /** The clean whose page is open. */
  _open: string | null = null;
  _room: string | null = null;
  _shown = 50;
  #openedPhotoRow: string | null = null;
  #openedPhotoId: string | null = null;
  #waitingForPhoto = false;
  get filters() {
    return { room: this._room, shown: this._shown, photoRow: this.#openedPhotoRow, photoId: this.#openedPhotoId };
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

  _gallery: PhotoGallery | null = null;
  _galleryStatus: "idle" | "loading" | "ready" | "error" = "idle";
  _previews: Readonly<Record<string, string>> = {};
  _viewer: MaticPhotoGalleryV4["runViewer"] = null;
  readonly #viewerChunk = new LazyChunk(this, () => import("./photo-gallery"));
  #queued = new Set<string>();
  #extraRead: AbortController | null = null;
  #extraIds = "";
  #extraUrls = new Map<string, string>();
  #linkedRun: string | null = null;
  #dropped: WorkspaceState["trail"] = null;
  #pageShown: string | null = null;
  /** Back and Escape leave a clean's page for the list; Activity's own tab does too (page-history.ts). */
  readonly pages = new PageHistory(this, () => this.#openRun() ? 1 : 0, () => this.#leave());
  #galleryKey = "";
  #galleryBackend: MaticBackend | null = null;
  #galleryController: AbortController | null = null;

  // An open viewer hands its own gallery back when it closes.
  constructor() { super(); onPhotoDeleted(this, id => { if (this._gallery && !this._viewer) this._gallery = withoutPhoto(this._gallery, id); }); }

  // A link to a run (space-link.ts) opens its page once the history is in;
  // one that is gone opens none.
  protected override willUpdate(changed: PropertyValues<this>): void {
    if (!this.hasUpdated && this.backend) {
      const remembered = MaticRunHistoryV4.#remembered.get(this.backend);
      MaticRunHistoryV4.#remembered.delete(this.backend);
      const filters = this.initialFilters ?? (remembered?.scope === this.#scope() ? remembered.filters : null);
      if (filters) {
        this._room = filters.room;
        this._shown = filters.shown;
      }
    }
    if (changed.has("state") || changed.has("backend")) {
      const state = this.state;
      const entryId = state.resources.entry?.entryId;
      const previous = changed.get("state");
      if (previous && (previous.owner?.userKey !== state.owner?.userKey || previous.resources.entry?.entryId !== entryId
        || (previous.host.administrator && !state.host.administrator))) this.#showAll();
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

  protected override updated(): void {
    const history = this.#history();
    const run = this.#openRun(history);
    const shown = run?.id ?? null;
    if (shown !== this.#pageShown) {
      const left = this.#pageShown;
      this.#pageShown = shown;
      this.dispatchEvent(new CustomEvent("run-page", { detail: !!run }));
      if (run) void this.#focusPage();
      // A linked clean can lie past the rows shown, or outside the room chosen.
      else if (left) (this.#row(left) ?? this.renderRoot.querySelector<HTMLElement>("select, button"))?.focus();
    }
    // A refresh or a link can name a clean the history no longer holds.
    if (this._open && !run && this.state.resources.runs.status === "ready") this._open = null;
    this.#dropClosedTrail(history, run);
    if (this.#waitingForPhoto) {
      // Never move focus away from a control the user has since chosen.
      if (this.shadowRoot?.activeElement?.matches('[data-launcher="history"]')) this.restorePhotoFocus();
      else this.#waitingForPhoto = false;
    }
    if (this._viewer && !this._viewer.opener.isConnected) this._viewer = null;
    this.#runPreviews(run ? [...cleanPairs(run.id, this._gallery).flatMap(({ before, after }) => [before, after]).filter(photo => photo !== null),
      ...this.#photosDuring(run).slice(0, 3)].filter(photo => !this.#queued.has(photo.id)) : []);
    // Other rows ask when seen (run-picture.ts); these two also wait for a picture still being made.
    for (const wanted of [history?.runs[0], run]) {
      if (wanted?.thumbnail && !this.state.runThumbnails[wanted.thumbnail]) this.#askPicture(wanted.thumbnail);
    }
  }

  #row(id: string): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>(`[data-run="${CSS.escape(id)}"]`);
  }

  async #focusPage(): Promise<void> {
    const page = this.renderRoot.querySelector<MaticRunPageV4>("matic-run-page-v4");
    await page?.updateComplete;
    page?.focusTitle();
  }

  // A saved map opened for a clean's trail goes with its page.
  #leave(): void {
    this._open = null;
    if (this.state.dataMode === "history") this.emit({ type: "set-floor", floorId: "current" });
  }

  readonly #askPicture = (id: string): void => this.emit({ type: "load-run-thumbnail", id });

  override disconnectedCallback(): void {
    if (this.backend && this.state && this.#scope()) {
      MaticRunHistoryV4.#remembered.set(this.backend, { scope: this.#scope(), filters: { room: this._room, shown: this._shown } });
    }
    super.disconnectedCallback();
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

  /** The clean whose page is open, while the history still lists it. */
  #openRun(history = this.#history()): RunRecord | null {
    return this._open === null ? null : history?.runs.find(({ id }) => id === this._open) ?? null;
  }

  // The map draws a past trail only for the clean whose page is open.
  #dropClosedTrail(history: RunHistory | null, run: RunRecord | null): void {
    const trail = this.state.trail;
    if (!history || !trail || trail.id === "live" || trail === this.#dropped
      || (run && runTrails(run, "").some(({ id }) => id === trail.id))) return;
    this.#dropped = trail;
    this.emit({ type: "show-trail", trail: null });
  }

  readonly #t: Translate = (key, fallback, placeholders) => translate(this.localize, key, fallback, placeholders, this.dates);

  #photoCount(count: number): string {
    return count === 1
      ? this.#t("v4_activity_photos_one", "{count} photo", { count })
      : this.#t("v4_activity_photos_other", "{count} photos", { count });
  }

  // The next scheduled clean; Plans has the schedules.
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

  #showAll() {
    this.#openedPhotoRow = null;
    this.#openedPhotoId = null;
    this.#waitingForPhoto = false;
    this._room = null;
    this._shown = 50;
  }

  #clean({ run }: CleanActivity) {
    const rooms = runRooms(run, this.#t, this.dates);
    return html`<article class="entry">
      <button class="ms-row" type="button" data-run=${run.id} @click=${() => { this._open = run.id; }}>
        <span class="ms-row__body"><strong><bdi>${runTitle(run, this.#t, this.dates)}</bdi></strong>
          ${rooms ? html`<small class="run-rooms"><bdi>${rooms}</bdi></small>` : nothing}
          <small class="ms-num">${runTime(run, this.#t, this.dates)}</small>
          ${run.ending === "finished" && run.outcome === "finished" ? nothing : html`<small class="result">${runOutcome(run, this.#t, this.dates)}</small>`}</span>
        ${run.thumbnail ? html`<matic-run-picture-v4 .picture=${run.thumbnail} .src=${this.state.runThumbnails[run.thumbnail]} .ask=${this.#askPicture}></matic-run-picture-v4>` : nothing}
        ${icon(iconChevronRight, { directional: true })}
      </button>
    </article>`;
  }

  #photos({ id, album }: PhotoActivity) {
    const room = this._room?.toLocaleLowerCase();
    const matches = room ? album.photos.filter(photo => photo.area?.toLocaleLowerCase() === room) : album.photos;
    const photos = matches.slice(0, 3);
    const single = album.id === "manual" && matches.length === 1;
    const title = single ? this.#t("v4_photo_alt", "Photo") : album.id === "manual"
      ? this.#t("v4_photos_single", "Single photos")
        : photos[0]?.clean ? cleanTripTitle(this.#t, photos[0].clean.moment) : this.#t("v4_activity_photo_tour", "Photo trip");
    const detail = single ? photos[0]?.area : this.#photoCount(matches.length);
    return html`<article class="entry photo-entry">
      <button class="ms-row" type="button" data-photo-row=${id} @click=${() => this.#openPhoto(id, photos[0])}>
        <span class="ms-row__body"><strong>${title}</strong>
          <small>${detail ? html`<bdi>${detail}</bdi> · ` : nothing}${photos[0] ? formatDateTime(photos[0].capturedAt, this.dates, { timeStyle: "short" }) : this.#t("v4_run_time_unknown", "Time not reported")}</small></span>
      </button>
      <span class="thumbs">${photos.map(photo => this._previews[photo.id]
        ? html`<button type="button" @click=${() => this.#openPhoto(id, photo)}>
            <img src=${this._previews[photo.id]} alt=${[photo.area ?? this.#t("v4_photo_alt", "Photo"), formatDateTime(photo.capturedAt, this.dates)].join(" · ")} loading="lazy">
          </button>` : nothing)}</span>
    </article>`;
  }

  #timeline(history: RunHistory | null) {
    const language = this.dates?.language ?? "en";
    const all = activityTimeline(history?.runs ?? [], this._gallery,
      this.dates ?? { language: "en", timeZone: "UTC" }, new Date(), this.#t("v4_activity_no_date", "Date not reported"));
    // A refresh can temporarily drop the selected room. Keep the choice visible until the user clears it.
    const rooms = activityRooms(all, language, this._room);
    const selected = this._room?.toLocaleLowerCase();
    const listed = inRoom(all, this._room);
    const week = lastSevenDays(listed);
    const saved = this.state.host.administrator && this.state.host.connected;
    return html`
      <section class="feed" aria-label=${this.#t("v4_activity_timeline", "Activity timeline")}>
        ${week.cleans ? html`<p class="week ms-num">${week.cleans === 1 ? this.#t("v4_activity_week_one", "1 clean in the last 7 days")
          : this.#t("v4_activity_week_other", "{count} cleans in the last 7 days", { count: week.cleans })}${
          // A clean's time covers all of its rooms, so one room has none of its own.
          week.seconds && !this._room ? ` · ${formatDuration(language, week.seconds)}` : ""}</p>` : nothing}
        ${rooms.length > 1 || this._room || saved ? html`<div class="tools">
          ${rooms.length > 1 || this._room ? html`<select aria-label=${this.#t("v4_activity_filter_room", "Room")} class="ms-select"
            @change=${(event: Event) => { this._room = (event.currentTarget as HTMLSelectElement).value || null; this._shown = 50; }}>
            <option value="" .selected=${!this._room}>${this.#t("v4_activity_all_rooms", "All rooms")}</option>
            ${rooms.map((room) => html`<option dir="auto" value=${room} .selected=${room.toLocaleLowerCase() === selected}>${room}</option>`)}
          </select>` : nothing}
          ${saved ? html`<button data-launcher="history" class="ms-btn ms-btn--secondary" type="button"
            @click=${() => this.emit({ type: "open-workflow", workflow: "history" })}>${this.#t("v4_map_history", "Map history")}</button>` : nothing}
        </div>` : nothing}
        ${repeat(groupActivityDays(listed.slice(0, this._shown)), (day) => day.id, (day) => html`<section class="day" aria-labelledby=${`activity-${day.id}`}>
          <h3 id=${`activity-${day.id}`}>${day.heading}</h3>
          <div class="ms-group">${repeat(day.items, (entry) => entry.id, (entry) => entry.kind === "cleans" ? this.#clean(entry) : this.#photos(entry))}</div>
        </section>`)}
        ${listed.length || this.state.resources.runs.status !== "ready" || this._galleryStatus === "loading" || this._galleryStatus === "error" ? nothing
          : html`<p>${all.length ? this.#t("v4_activity_no_matches", "No activity in this room.")
            : this.#t("v4_activity_empty", "Cleans and photo trips will appear here.")}</p>`}
        ${this._shown < listed.length
          ? html`<button class="ms-btn ms-btn--secondary more" type="button" @click=${() => { this._shown += 50; }}>${this.#t("v4_activity_show_more", "Show more")}</button>` : nothing}
        ${this._galleryStatus === "loading" ? html`<p class="ms-meta" role="status">${this.#t("v4_activity_photos_loading", "Loading photos…")}</p>` : nothing}
        ${this._galleryStatus === "error" ? html`<div><p class="ms-meta" id="photos-error" role="status">${this.#t("v4_activity_photos_unavailable", "Home Assistant can't load photos right now. Try again.")}</p>
          <button class="ms-btn ms-btn--secondary" type="button" aria-describedby="photos-error" @click=${this.#retryGallery}>${this.#t("v4_retry", "Try again")}</button>
          </div>` : nothing}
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

  /** Photos someone took while the clean went on. Its own pairs are shown apart. */
  #photosDuring(run: RunRecord): GalleryPhoto[] {
    return photosInRunWindow(run, this._gallery).filter(photo => photo.clean?.runId !== run.id);
  }

  /** A photo that opens in the viewer, among `ids`. */
  #runPhoto(photo: GalleryPhoto, ids: ReadonlySet<string>, name: string, extra: unknown = nothing) {
    const preview = this._previews[photo.id] ?? this.#extraUrls.get(photo.id);
    return html`<button class="run-photo" type="button"
      aria-haspopup="dialog" aria-label=${[name, formatDateTime(photo.capturedAt, this.dates)].join(" · ")}
      @click=${(event: Event) => {
        if (!this._gallery) return;
        this._viewer = { gallery: this._gallery, ids, photo, opener: event.currentTarget as HTMLElement };
        this.#viewerChunk.request();
      }}>
      ${preview ? html`<img src=${preview} alt="" loading="lazy">` : html`<span class="placeholder">${name}</span>`}
      ${extra}
    </button>`;
  }

  #time(photo: GalleryPhoto): string {
    return formatDateTime(photo.capturedAt, this.dates, { timeStyle: "short" });
  }

  /** Each room of the clean, before and after it. */
  #runPairs(run: RunRecord) {
    const pairs = cleanPairs(run.id, this._gallery);
    if (!pairs.length) return nothing;
    const photo = this.#t("v4_photo_alt", "Photo");
    const side = (moment: "before" | "after", taken: GalleryPhoto | null, room: string, ids: ReadonlySet<string>) => {
      const name = momentName(this.#t, moment);
      return taken ? this.#runPhoto(taken, ids, `${room} · ${name}`, html`<time datetime=${taken.capturedAt}>${name} · ${this.#time(taken)}</time>`)
        : html`<span class="placeholder">${moment === "before" ? this.#t("v4_photo_none_before", "No photo from before")
          : this.#t("v4_photo_none_after", "No photo from after")}</span>`;
    };
    return html`<section class="stack" aria-labelledby="run-pairs">
      <strong id="run-pairs">${this.#t("v4_run_before_after", "Before and after")}</strong>
      <ul class="pairs">${pairs.map(({ name, before, after }) => {
        const room = name ?? photo;
        // The viewer steps between one room's two photos, and compares them.
        const ids = new Set([before, after].flatMap(taken => taken ? [taken.id] : []));
        return html`<li><bdi>${room}</bdi>
          <div class="pair">${side("before", before, room, ids)}${side("after", after, room, ids)}</div></li>`;
      })}</ul>
    </section>`;
  }

  #runPhotos(run: RunRecord) {
    const photos = this.#photosDuring(run);
    const title = this.#t("v4_run_photos_during", "Photos from the same time");
    const ids = new Set(photos.map(({ id }) => id));
    return html`${this.#runPairs(run)}${!photos.length ? nothing : html`<section class="stack" aria-label=${title}>
      <strong>${title} · ${photos.length}</strong>
      <div class="run-photos">${photos.slice(0, 3).map((photo, index) => this.#runPhoto(photo, ids, photo.area ?? this.#t("v4_photo_alt", "Photo"),
        html`${index === 2 && photos.length > 3 ? html`<span class="extra">+${photos.length - 3}</span>` : nothing}
          <time datetime=${photo.capturedAt}>${this.#time(photo)}</time>`))}</div>
    </section>`}${this.#runViewer()}`;
  }

  #runViewer() {
    return !this._viewer ? nothing : this.#viewerChunk.status !== "ready"
      ? chunkStatus(this.#viewerChunk.status, this.localize, () => window.location.reload())
      : html`<matic-photo-gallery-v4 .runViewer=${this._viewer} .backend=${this.backend} .entryId=${this.#galleryKey}
          .dates=${this.dates} .localize=${this.localize}
          @run-viewer-closed=${({ detail }: CustomEvent<PhotoGallery>) => { this._gallery = detail; this._viewer = null; }}></matic-photo-gallery-v4>`;
  }

  protected override render() {
    const resource = this.state.resources.runs;
    const history = this.#history();
    const run = this.#openRun(history);
    if (run) return html`<matic-run-page-v4 .state=${this.state} .run=${run} .localize=${this.localize} .dates=${this.dates} .emit=${this.emit}
      @run-page-back=${this.#leave}>${this.#runPhotos(run)}</matic-run-page-v4>`;
    const failure = resource.status === "error" ? html`<div>
      <p id="history-error" role="status">${history ? this.#t("v4_runs_stale", "Showing saved cleans. Couldn't refresh history.")
        : this.#t("v4_runs_unavailable", "Couldn't load cleaning history.")}</p>
      <button class="ms-btn ms-btn--secondary" type="button" aria-describedby="history-error" @click=${() => this.emit({ type: "open-workflow", workflow: "runs" })}>${this.#t("v4_retry", "Try again")}</button></div>` : nothing;
    // Keep the timeline mounted while the independent clean history loads.
    const loading = !history && failure === nothing;
    return html`
      <div class="stack">
        ${this.#next()}
        ${loading ? html`<p class="ms-meta" role="status">${this.#t("v4_runs_loading", "Loading cleaning history…")}</p>` : failure}
        ${!history || history.robotHistory || resource.status === "error" ? nothing : html`<p class="ms-meta">${this.#t("v4_runs_robot_unavailable", "Cleans started from the Matic app can't be read right now.")}</p>`}
        ${this.#timeline(history)}
      </div>
    `;
  }
}

if (!customElements.get(RUN_HISTORY_TAG)) {
  customElements.define(RUN_HISTORY_TAG, MaticRunHistoryV4);
}
