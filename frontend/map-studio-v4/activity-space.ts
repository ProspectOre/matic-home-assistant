import type { MaticRunHistoryV4 } from "./run-history";
import { statusCopy } from "./shell-presentation";
import { html, nothing } from "lit";
import { html as staticHtml, unsafeStatic } from "lit/static-html.js";
import type { PropertyValues } from "lit";
import type { WorkspaceState } from "./contracts";
import { ACTIVITY_SPACE_TAG, ARCHIVE_WORKSPACE_TAG } from "./element-tags";
import { formatDateTime } from "./localize";
import { LazyChunk, chunkStatus } from "./lazy-chunk";
import { SpaceView } from "./space-view";
import { setDraftConnection } from "./photo-draft";
import { floorSelectionAllowed } from "./state";

// Activity's chunk: its workflows' frames; each list, the gallery and the
// saved-map tools load as they open.
export * from "./space-shell";

const archiveWorkspaceTag = unsafeStatic(ARCHIVE_WORKSPACE_TAG);

const eventValue = (event: Event): string => (event.currentTarget as HTMLInputElement).value;

/** Back at Activity's root, the row that opened the place left (Photos, Saved maps) takes focus; false leaves it to the shell. */
export const focusActivityTarget = (
  previous: WorkspaceState,
  state: WorkspaceState,
  root: ParentNode,
  visible: (element: HTMLElement | null | undefined) => element is HTMLElement,
): boolean => {
  const launcher = previous.workflow === "history" || previous.workflow === "photos" ? "type" : previous.workflow;
  const space = root.querySelector(ACTIVITY_SPACE_TAG)?.shadowRoot;
  const timeline = state.workflow === "runs" ? space?.querySelector<MaticRunHistoryV4>("matic-run-history-v4") : null;
  if (previous.workflow === "history" && timeline?.restoreMapFocus()) return true;
  if (previous.workflow === "photos" && timeline?.restorePhotoFocus()) return true;
  const row = timeline?.shadowRoot?.querySelector<HTMLElement>(`[data-launcher="${CSS.escape(launcher)}"]`);
  if (!visible(row)) return false;
  row.focus({ preventScroll: true });
  return true;
};

/** A retained draft only belongs to one live, connected owner and map. */
export function updatePhotoDraftScope(previous: WorkspaceState, current: WorkspaceState, owner: object): object {
  const changed = previous.owner?.userKey !== current.owner?.userKey
    || previous.host.administrator !== current.host.administrator
    || previous.selection.entryId !== current.selection.entryId
    || previous.resources.entry?.entryId !== current.resources.entry?.entryId
    || previous.resources.entry?.mapSessionKey !== current.resources.entry?.mapSessionKey
    || previous.selection.floorId !== current.selection.floorId || previous.dataMode !== current.dataMode;
  if (changed) owner = {};
  // Clear the parked copy without unmounting/resetting an editor in use.
  if (changed || previous.host.robotConnected !== current.host.robotConnected || previous.host.connected !== current.host.connected) {
    setDraftConnection(owner, current.host.connected && current.host.robotConnected);
  }
  return owner;
}

/** Activity and Photos share the lazy media bundle. */
export class MaticActivitySpaceV4 extends SpaceView {
  static override properties = {
    ...SpaceView.properties,
    _historyPreviewPosition: { state: true },
  };

  declare draftOwner: object;
  _historyPreviewPosition: number | null = null;
  readonly #runHistory = new LazyChunk(this, () => import("./run-history"));
  readonly #photos = new LazyChunk(this, () => import("./photo-gallery"));
  readonly #archive = new LazyChunk(this, () => import("./archive-workspace"));
  #historySelectionKey = "";
  #historyRequestKey = "";
  #filters: MaticRunHistoryV4["filters"] | null = null;

  protected override willUpdate(changed: PropertyValues<this>): void {
    this.toggleAttribute("saved-status", this.state?.workflow === "history" && !!statusCopy(this.state).saved);
    if (!changed.has("state")) return;
    const { workflow, selection, host, owner, resources } = this.state;
    const previous = changed.get("state");
    // Only retain list choices for a detail opened from this Activity feed.
    const detail = workflow === "history" || (workflow === "photos" && this.state.photoFromActivity);
    if (!host.connected || !host.administrator || previous?.owner?.userKey !== owner?.userKey
      || previous?.resources.entry?.entryId !== resources.entry?.entryId || (!detail && workflow !== "runs")) {
      this.#filters = null;
    } else if (previous?.workflow === "runs" && detail) {
      this.#filters = this.renderRoot.querySelector<MaticRunHistoryV4>("matic-run-history-v4")?.filters ?? null;
    }
    if (workflow !== "runs" || !this.state.trail) this.removeAttribute("trail-review");
    this.toggleAttribute("trail-quiet", workflow === "runs" && ["docked","idle"].includes(this.state.activity));
    if (workflow !== "photos") this.removeAttribute("photo-editing");
    const key = `${workflow}:${selection.floorId}:${selection.historyId ?? "live"}`;
    if (key !== this.#historySelectionKey) {
      this.#historySelectionKey = key;
      this._historyPreviewPosition = null;
    }
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (!changed.has("state")) return;
    const state = this.state;
    const entryId = state.resources.entry?.entryId;
    if (state.workflow !== "runs" || !state.host.administrator || !state.host.connected || !entryId) return;
    const key = `${state.owner?.userKey ?? ""}:${entryId}`;
    if (key === this.#historyRequestKey) return;
    this.#historyRequestKey = key;
    if (state.resources.history.value?.entryId !== entryId
      && state.resources.history.status !== "loading") {
      this.emit({ type: "refresh-history" });
    }
  }

  #history() {
    const resource = this.state.resources.history;
    const catalog = resource.value;
    const floor = this.state.dataMode === "history"
      ? catalog?.floors.find((candidate) => candidate.id === this.state.selection.floorId)
      : catalog?.floors.find((candidate) => candidate.active) || catalog?.floors[0];
    const snapshots = floor?.snapshots || [];
    const position = this.state.selection.historyId
      ? Math.max(0, snapshots.findIndex((snapshot) => snapshot.id === this.state.selection.historyId))
      : snapshots.length;
    const live = this.t("map_timeline_live_action", "Live");
    // Only the live floor has a live map, so only its scrubber ends at Live; a
    // saved floor's ends at its newest map and never changes floor under the thumb.
    const liveEnd = Boolean(floor?.active);
    const last = liveEnd ? snapshots.length : snapshots.length - 1;
    const displayPosition = Math.min(this._historyPreviewPosition ?? position, last);
    const selectedSnapshot = snapshots[displayPosition];
    // Held while a command runs: rows and scrubber say why and change nothing.
    const held = this.heldReason();
    const disabled = held ? "true" : nothing;
    const heldBy = held ? "history-held-reason" : nothing;
    // The live map could not be shown, so the last saved one is, until the
    // live map recovers by itself; the body says so once.
    const readOnlyLive = this.state.dataMode === "live" && this.state.floor.readOnly;
    const detail = this.state.host.administrator && this.state.host.connected && this.state.selection.historyId
      ? this.#savedMapDetail() : nothing;
    const savedDuringClean = this.state.dataMode === "history" && this.state.activity === "cleaning"
      && floorSelectionAllowed(this.state, "current");
    const liveCoverageLink = savedDuringClean && !this.state.comparisonActive ? html`
      <div class="group">
        <button class="ms-btn ms-btn--secondary" type="button" aria-disabled=${disabled} aria-describedby=${heldBy}
          @click=${() => { if (!held) this.emit({ type: "set-floor", floorId: "current" }); }}>
          ${this.t("v4_view_live_map", "View live map")}
        </button>
      </div>
    ` : nothing;
    return html`${held && !this.state.comparisonActive ? html`<p class="ms-sr-only" id="history-held-reason">${held}</p>` : nothing}${liveCoverageLink}${detail}${this.state.comparisonActive ? nothing : this.resource(resource, html`
      <div class="stack">
        ${readOnlyLive ? html`<p class="ms-meta">${this.t("v4_map_recovery_automatic", "The live map will return automatically.")}</p>` : nothing}
        ${(catalog?.floors.length || 0) > 1 ? html`
          <div class="group">
            <h3 class="ms-section-heading" id="floors-heading">${this.t("v4_mapped_floors", "Mapped floors")}</h3>
            <div class="ms-group" role="group" aria-labelledby="floors-heading">
            ${(catalog?.floors || []).map((candidate, index) => html`
              <button
                class="floor ms-row"
                type="button"
                aria-current=${String(candidate.id === floor?.id)}
                aria-disabled=${disabled}
                aria-describedby=${heldBy}
                @click=${() => { if (!held) this.emit({ type: "set-floor", floorId: candidate.id }); }}
              >
                <span>${candidate.label || (candidate.active
                  ? this.t("v4_current_floor", "Current floor")
                  : this.t("v4_saved_floor", "Saved floor {number}", { number: candidate.ordinal ?? index + 1 }))}</span>
                <small>${candidate.active ? live : this.t("v4_saved_map", "Saved map")}</small>
              </button>
            `)}
            </div>
          </div>
        ` : nothing}
        <div class="timeline">
          ${snapshots.length >= 3 ? html`
            <label class="field ms-field">${this.t("map_timeline_label", "Map timeline")}
              <input
                type="range"
                class="ms-range"
                min="0"
                max=${String(last)}
                step="1"
                .value=${String(displayPosition)}
                aria-valuetext=${selectedSnapshot ? formatDateTime(selectedSnapshot.createdAt, this.dates) : live}
                aria-disabled=${disabled}
                aria-describedby=${heldBy}
                @input=${(event: Event) => {
                  if (held) { (event.currentTarget as HTMLInputElement).value = String(position); return; }
                  this._historyPreviewPosition = Number(eventValue(event));
                }}
                @change=${(event: Event) => {
                  if (held) { (event.currentTarget as HTMLInputElement).value = String(position); return; }
                  const index = Number(eventValue(event));
                  this._historyPreviewPosition = null;
                  this.emit({ type: "set-history", historyId: index === snapshots.length ? null : snapshots[index]?.id || null });
                }}
              >
            </label>
            <p class="timeline-ends" aria-hidden="true"><span>${this.t("map_timeline_oldest", "Oldest")}</span><span>${liveEnd ? live : this.t("map_timeline_newest", "Newest")}</span></p>
          ` : nothing}
          ${snapshots.length > 0 && snapshots.length < 3 ? html`<h3 class="ms-section-heading">${this.t("v4_map_versions", "Saved versions")}</h3>` : nothing}
          <div class="ms-group">
            ${snapshots.map((snapshot, index) => html`
              <button class="snapshot ms-row" type="button" aria-current=${String(snapshot.id === this.state.selection.historyId)} aria-disabled=${disabled} aria-describedby=${heldBy} @click=${() => { if (!held) this.emit({ type: "set-history", historyId: snapshot.id }); }}>
                <span>${formatDateTime(snapshot.createdAt, this.dates)}</span>${snapshots.length < 3
                  ? snapshot.id === this.state.selection.historyId ? html`<small>${this.t("v4_map_selected", "Selected")}</small>` : nothing
                  : html`<small>${this.t("v4_history_position", "{position} of {count}", { position: index + 1, count: snapshots.length })}</small>`}
              </button>
            `)}
          </div>
        </div>
      </div>
    `, "history")}`;
  }

  #savedMapDetail() {
    this.#archive.request();
    if (this.#archive.status !== "ready") return chunkStatus(this.#archive.status, this.localize, this.retry);
    return staticHtml`<${archiveWorkspaceTag} .state=${this.state} .backend=${this.backend}
      .localize=${this.localize} .dates=${this.dates} .emit=${this.emit}
      .detailId=${this.state.selection.historyId ?? ""}></${archiveWorkspaceTag}>`;
  }

  // Activity's root is one timeline; filters open the same photo and map details.
  #runs() {
    if (this.state.resources.runs.problem === "runs-module-unavailable") return chunkStatus("failed", this.localize, this.retry);
    this.#runHistory.request();
    return this.#runHistory.status === "ready"
      ? html`<matic-run-history-v4 .initialFilters=${this.#filters} .narrow=${this.narrow}
          @trail-review=${(event:CustomEvent<boolean>) => this.toggleAttribute("trail-review", event.detail)} .state=${this.state} .backend=${this.backend}
          .localize=${this.localize} .dates=${this.dates} .emit=${this.emit}></matic-run-history-v4>`
      : chunkStatus(this.#runHistory.status, this.localize, this.retry);
  }

  /** Photos' marks when they are for the live map shown now, so a viewpoint placed on it is saved there. */
  #shownMarks() {
    const marks = this.state.photoMarks;
    return marks && this.state.dataMode === "live" && marks.mapSessionKey === this.state.resources.entry?.mapSessionKey ? marks : null;
  }

  #photoGallery() {
    this.#photos.request();
    if (this.#photos.status !== "ready") return chunkStatus(this.#photos.status, this.localize, this.retry);
    return html`<matic-photo-gallery-v4 .draftOwner=${this.state.host.administrator ? this.draftOwner : null} .haConnected=${this.state.host.connected} .activityPhotoId=${this.state.photoFromActivity ? this.#filters?.photoId ?? null : null}
      @photo-editing=${(e: CustomEvent<boolean>) => this.toggleAttribute("photo-editing", e.detail)} .backend=${this.backend} .entryId=${this.state.resources.entry?.entryId ?? null}
      .localize=${this.localize} .dates=${this.dates} .emit=${this.emit} .marks=${this.#shownMarks()}
      .userKey=${this.state.owner?.userKey ?? null} .sessionKey=${this.state.resources.entry?.mapSessionKey ?? null}
      .mapData=${this.state.dataMode === "live" && this.state.resources.scene.status === "ready" && this.state.resources.scene.value?.source === "live" ? this.state.resources.scene.value.metadata : null}></matic-photo-gallery-v4>`;
  }

  protected override render() {
    switch (this.state.workflow) {
      case "history": return this.#history();
      case "runs": return this.#runs();
      case "photos": return this.#photoGallery();
      default: return nothing;
    }
  }
}

if (!customElements.get(ACTIVITY_SPACE_TAG)) {
  customElements.define(ACTIVITY_SPACE_TAG, MaticActivitySpaceV4);
}
