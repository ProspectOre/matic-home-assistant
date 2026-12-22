import { LitElement, css, html, nothing, svg } from "lit";
import { html as staticHtml, unsafeStatic } from "lit/static-html.js";
import "./map-canvas";
import type { MaticMapCanvasV4 } from "./map-canvas";
import type { ArchiveCatalog, ArchiveRecord } from "./archive-contracts";
import type { MaticBackend } from "./backend";
import type { SceneModel } from "./backend-contracts";
import type { DateFormat, Localize, NoticePlaceholders, WorkspaceState } from "./contracts";
import { initialWorkspaceState } from "./state";
import { base, tokens } from "./tokens";
import { controls } from "./controls";
import { selectControls } from "./select-controls";
import { icon, iconClose } from "./icons";
import { MAP_CANVAS_TAG, MAP_COMPARISON_TAG } from "./element-tags";
import { REGISTERED_SHIFT, classifyStructuralGrid, comparisonBounds, comparisonDecision, decodeCoverageMask, enrichComparisonScene, framesRegistered, roomAnchorShift, synchronizedCamera, type ComparisonCamera, type ComparisonGrid, type MapShift } from "./map-comparison";
import { byDate, changeOutlines, dividerStep, swipeStyles, type ChangeOutline, type MapProjection } from "./comparison-swipe";
import { formatDateTime, translate } from "./localize";
import { compareRooms, type RoomChangeStatus, type RoomComparison } from "./room-comparison";

const mapCanvasTag = unsafeStatic(MAP_CANVAS_TAG);

type RecordPair = readonly [string, string];
type CompareStatus = "idle" | "loading" | "ready" | "unavailable";
type ComparisonStatusCopy = { readonly key: string; readonly fallback: string; readonly placeholders?: NoticePlaceholders | undefined };

export class MaticMapComparisonV4 extends LitElement {
  static override properties = {
    backend: { attribute: false }, state: { attribute: false }, catalog: { attribute: false },
    recordIds: { attribute: false }, onSelectionChange: { attribute: false }, onClose: { attribute: false },
    localize: { attribute: false }, dates: { attribute: false },
  };
  static override styles = [tokens, base, controls, selectControls, css`
    :host { display: block; min-block-size: 0; color: var(--ms-text); font: var(--ms-t-body); }
    .wrap { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--ms-space-3); min-block-size: 0; }
    .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--ms-space-2); }
    .toolbar h2 { flex: 1 1 auto; min-inline-size: 0; margin: 0; font: var(--ms-t-head); }
    .toolbar > .ms-btn--icon { margin-inline-start: auto; }
    .toolbar .change-jump { display: none; }
    @media (max-width: 767px) {
      .toolbar .change-jump { display: inline-flex; min-block-size: 44px; white-space: normal; }
    }
    .view { flex: none; padding: 2px; }
    .view > .ms-btn { min-inline-size: max(var(--ms-control), 3rem); }
    .pickers { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--ms-space-3); }
    .select { display: grid; gap: var(--ms-space-1); min-inline-size: 0; color: var(--ms-text-quiet); font: var(--ms-t-meta); font-weight: var(--ms-w-medium); }
    .map-preview { --map-sheet-offset: 0px; display: block; block-size: 100%; border: 1px solid var(--ms-line); border-radius: var(--ms-radius-md); overflow: hidden; }
    .result { display: grid; gap: var(--ms-space-2); padding: var(--ms-space-3); }
    .result h3 { margin: 0; font: var(--ms-t-meta); font-weight: var(--ms-w-medium); }
    .counts { display: flex; flex-wrap: wrap; gap: var(--ms-space-2) var(--ms-space-4); font: var(--ms-t-meta); }
    .counts span { white-space: nowrap; }
    .rooms { display: grid; gap: var(--ms-space-1); margin: 0; padding: 0; list-style: none; font: var(--ms-t-meta); }
    .rooms li { display: flex; justify-content: space-between; gap: var(--ms-space-3); }
    .rooms li > span { color: var(--ms-text-quiet); }
    .changed::before, .unchanged::before, .unknown::before { content: ""; display: inline-block; inline-size: .75em; block-size: .75em; margin-inline-end: .4em; border-radius: 2px; vertical-align: -.05em; }
    .changed::before { background: var(--ms-danger); }
    .unchanged::before { background: var(--ms-success); }
    .unknown::before { background: repeating-linear-gradient(45deg, var(--ms-text-quiet) 0 2px, transparent 2px 4px); box-shadow: inset 0 0 0 1px var(--ms-text-quiet); }
    @media (forced-colors: active) { .changed::before, .unchanged::before, .unknown::before { forced-color-adjust: none; background: CanvasText; } }
    .select select { min-block-size: 44px; }
  `, swipeStyles];

  backend: Pick<MaticBackend, "scene"> | null = null;
  state: WorkspaceState = initialWorkspaceState();
  catalog: ArchiveCatalog | null = null;
  recordIds: RecordPair | null = null;
  localize?: Localize;
  dates?: DateFormat;
  onSelectionChange?: (ids: RecordPair | null) => void;
  onClose?: () => void;

  #selected: RecordPair | null = null;
  #selectionInitialized = false;
  #pairScenes: readonly [SceneModel, SceneModel] | null = null;
  #pairRecords: readonly [ArchiveRecord, ArchiveRecord] | null = null;
  #loadingPair: readonly [ArchiveRecord, ArchiveRecord] | null = null;
  #status: CompareStatus = "idle";
  #statusCopy: ComparisonStatusCopy = {
    key: "v4_comparison_choose_maps", fallback: "Choose two saved maps to compare.",
  };
  #grid: ComparisonGrid | null = null;
  #rooms: RoomComparison | null = null;
  #registered = false;
  /** How Map B lines up with Map A; null shows them side by side. */
  #shift: MapShift | null = null;
  /** Percent of the width, from the inline start, that shows Map A. */
  #split = 50;
  #opacity = 100;
  #dragging = false;
  #outlines: readonly ChangeOutline[] = [];
  #outlineFrame: number | null = null;
  #framedPair: readonly [SceneModel, SceneModel] | null = null;
  #resize: ResizeObserver | null = null;
  #view: "top" | "three" = "top";
  #controller: AbortController | null = null;
  #requestSerial = 0;
  #identity = "";
  #identityInitialized = false;
  #boundCanvases: readonly [MaticMapCanvasV4 | null, MaticMapCanvasV4 | null] = [null, null];

  #t(key: string, fallback: string, placeholders?: NoticePlaceholders): string {
    return translate(this.localize, key, fallback, placeholders, this.dates);
  }

  #setStatus(copy: ComparisonStatusCopy): void {
    this.#statusCopy = copy;
  }

  #statusText(): string {
    return this.#t(this.#statusCopy.key, this.#statusCopy.fallback, this.#statusCopy.placeholders);
  }

  protected override updated(changed: Map<PropertyKey, unknown>): void {
    const previousStatus = this.#status;
    const previousStatusCopy = this.#statusCopy;
    const previousSelected = this.#selected?.join("|") ?? null;
    let selectionNeedsLoad = false;
    const nextIdentity = `${this.state.owner?.userKey ?? ""}|${this.state.selection.entryId ?? ""}|${this.state.host.administrator}|${this.state.host.connected}|${this.state.pageActive}|${Boolean(this.backend)}`;
    if (nextIdentity !== this.#identity) {
      const firstIdentity = !this.#identityInitialized;
      this.#identityInitialized = true;
      this.#identity = nextIdentity;
      this.#clearPair(this.#hasAccess()
        ? { key: "v4_comparison_context_changed", fallback: "Your selected robot or Home Assistant user changed, so the comparison was cleared. Select two saved maps again." }
        : { key: "v4_comparison_access_required", fallback: "You need administrator access and two saved maps to compare maps. Sign in as an administrator, then select two saved maps." });
      this.#selected = null;
      this.#selectionInitialized = !firstIdentity || !this.#hasAccess();
      if (!firstIdentity) this.onSelectionChange?.(null);
    }
    if (changed.has("recordIds")) {
      if (this.recordIds) {
        this.#selected = [...this.recordIds];
        this.#selectionInitialized = true;
        selectionNeedsLoad = true;
      } else if (changed.get("recordIds") !== undefined) {
        this.#selected = null;
        this.#selectionInitialized = true;
        this.#clearPair({ key: "v4_comparison_choose_maps", fallback: "Choose two saved maps to compare." });
      }
    }
    const activeRecords = this.#activeRecords();
    if (this.#selected && this.#selected.some((id) => !activeRecords.some((record) => record.id === id))) {
      this.#clearPair({ key: "v4_comparison_map_missing", fallback: "One selected saved map is no longer available. Refresh saved maps, then choose two maps again." });
      this.#selected = null;
      this.#selectionInitialized = true;
      this.onSelectionChange?.(null);
    }
    if (!this.#selected && !this.#selectionInitialized) {
      this.#selected = this.#defaultPair(activeRecords);
      this.#selectionInitialized = true;
      if (this.#selected) {
        selectionNeedsLoad = true;
        this.onSelectionChange?.(this.#selected);
      }
    }
    if (this.#selected) {
      const pair = this.#recordsFor(this.#selected);
      if (pair && selectionNeedsLoad
        && !(this.#status === "loading" && this.#loadingPair && this.#samePair(pair, this.#loadingPair))) void this.#loadPair(pair);
      else if (pair && this.#pairRecords && !this.#samePair(pair, this.#pairRecords)) void this.#loadPair(pair);
    }
    if (changed.has("state") || changed.has("catalog") || changed.has("recordIds") || changed.has("backend")) {
      this.#publishPreviews();
    }
    if (previousStatus !== this.#status || previousStatusCopy.key !== this.#statusCopy.key
      || previousSelected !== (this.#selected?.join("|") ?? null)) this.requestUpdate();
  }

  protected override firstUpdated(): void {
    const maps = this.renderRoot.querySelector(".maps");
    if (maps && typeof ResizeObserver !== "undefined") {
      // Both renderers refit the same floor bounds on resize. Refresh the
      // outlines even when no gesture reports a camera change.
      this.#resize = new ResizeObserver(() => this.#scheduleOutlines());
      this.#resize.observe(maps);
    }
  }

  override disconnectedCallback(): void {
    this.#resize?.disconnect();
    this.#resize = null;
    if (this.#outlineFrame !== null) cancelAnimationFrame(this.#outlineFrame);
    this.#outlineFrame = null;
    this.#clearPair({ key: "v4_comparison_closed", fallback: "Comparison closed." });
    super.disconnectedCallback();
  }

  #activeRecords(): readonly ArchiveRecord[] {
    return (this.catalog?.records ?? []).filter((record) => record.retention !== "trash" && record.sceneUrl !== null)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  #hasAccess(): boolean {
    return Boolean(this.backend && this.state.host.administrator && this.state.host.connected
      && this.state.pageActive && this.state.owner && this.state.selection.entryId);
  }

  #defaultPair(records: readonly ArchiveRecord[]): RecordPair | null {
    if (records.length < 2) return null;
    const newest = records[0]!;
    const priorCompatible = records.slice(1).find((record) => framesRegistered(record, newest));
    const second = priorCompatible ?? records[1]!;
    return [second.id, newest.id];
  }

  #recordsFor(ids: RecordPair): readonly [ArchiveRecord, ArchiveRecord] | null {
    const records = this.#activeRecords();
    const first = records.find((record) => record.id === ids[0]);
    const second = records.find((record) => record.id === ids[1]);
    return first && second && first.id !== second.id ? [first, second] : null;
  }

  #samePair(left: readonly [ArchiveRecord, ArchiveRecord], right: readonly [ArchiveRecord, ArchiveRecord]): boolean {
    return left[0].id === right[0].id && left[0].contentId === right[0].contentId && left[0].sceneUrl === right[0].sceneUrl
      && left[1].id === right[1].id && left[1].contentId === right[1].contentId && left[1].sceneUrl === right[1].sceneUrl;
  }

  #clearPair(copy: ComparisonStatusCopy): void {
    this.#requestSerial += 1;
    this.#controller?.abort();
    this.#controller = null;
    this.#pairScenes = null;
    this.#framedPair = null;
    this.#pairRecords = null;
    this.#loadingPair = null;
    this.#grid = null;
    this.#rooms = null;
    this.#registered = false;
    this.#shift = null;
    this.#outlines = [];
    this.#status = "unavailable";
    this.#setStatus(copy);
    const blank = initialWorkspaceState();
    const blankPreview: WorkspaceState = {
      ...blank,
      pageActive: true,
      dataMode: "history",
      workflow: "history",
      comparisonActive: false,
      floor: { ...blank.floor, readOnly: true },
      map: { ...blank.map, available: false, exactPose: false },
      resources: {
        ...blank.resources,
        scene: { status: "idle", value: null, problem: null },
        pose: { status: "idle", value: null, problem: null },
      },
    };
    for (const canvas of this.#previewElements()) {
      if (!canvas) continue;
      canvas.cameraChanged = () => {};
      canvas.state = blankPreview;
    }
  }

  async #loadPair(records: readonly [ArchiveRecord, ArchiveRecord]): Promise<void> {
    const backend = this.backend;
    if (!backend || !this.#hasAccess()
      || !records[0].sceneUrl || !records[1].sceneUrl) {
      this.#clearPair({ key: "v4_comparison_access_required", fallback: "You need administrator access and two saved maps to compare maps. Sign in as an administrator, then select two saved maps." });
      this.requestUpdate();
      return;
    }
    this.#controller?.abort();
    const controller = this.#controller = new AbortController();
    const serial = ++this.#requestSerial;
    this.#loadingPair = records;
    this.#pairScenes = null;
    this.#framedPair = null;
    this.#pairRecords = null;
    this.#grid = null;
    this.#rooms = null;
    this.#registered = framesRegistered(records[0], records[1]);
    this.#shift = null;
    this.#outlines = [];
    this.#status = "loading";
    this.#setStatus({ key: "v4_comparison_loading", fallback: "Loading the two selected saved maps…" });
    this.requestUpdate();
    try {
      const [firstResponse, secondResponse] = await Promise.all([
        backend.scene(records[0].sceneUrl!, records[0].revision, true, "history", controller.signal),
        backend.scene(records[1].sceneUrl!, records[1].revision, true, "history", controller.signal),
      ]);
      if (controller.signal.aborted || serial !== this.#requestSerial) return;
      const firstSource = firstResponse.scene, secondSource = secondResponse.scene;
      if (!firstSource || !secondSource || firstSource.revision !== records[0].revision || secondSource.revision !== records[1].revision
        || firstSource.source !== "history" || secondSource.source !== "history") throw new Error("comparison-scene-unavailable");
      const first = enrichComparisonScene(firstSource), second = enrichComparisonScene(secondSource);
      const scenes = [first, second] as const;
      this.#pairScenes = scenes;
      this.#pairRecords = records;
      const decision = comparisonDecision(records[0], records[1]);
      const recordFramesMatch = this.#recordFrameMatches(records[0], first) && this.#recordFrameMatches(records[1], second);
      // Added and removed read from the earlier map to the later one, whichever is Map A.
      const [early, late] = byDate(records);
      this.#rooms = compareRooms(scenes[early], scenes[late], null, null, false);
      this.#shift = this.#registered ? REGISTERED_SHIFT : roomAnchorShift(first.metadata, second.metadata);
      if (decision.eligible && recordFramesMatch) {
        const coverageA = first.metadata.coverage, coverageB = second.metadata.coverage;
        if (coverageA && coverageB) {
          try {
            const [maskA, maskB] = await Promise.all([decodeCoverageMask(coverageA), decodeCoverageMask(coverageB)]);
            if (controller.signal.aborted || serial !== this.#requestSerial) return;
            this.#grid = classifyStructuralGrid(first, second, maskA, maskB);
            const masks = [maskA, maskB] as const;
            this.#rooms = compareRooms(scenes[early], scenes[late], masks[early], masks[late], this.#registered);
          } catch {
            // A damaged optional mask must not hide otherwise readable maps.
            this.#rooms = compareRooms(scenes[early], scenes[late], null, null, false);
          }
        }
      }
      if (controller.signal.aborted || serial !== this.#requestSerial) return;
      this.#status = "ready";
      this.#setStatus(this.#grid
        ? { key: "v4_comparison_ready", fallback: "The maps line up and show the same parts of the floor." }
        : (decision.eligible || decision.reason === "coverage-unverified" || (this.#registered && !recordFramesMatch))
          ? { key: "v4_comparison_unknown_coverage", fallback: "Map coverage details are unavailable or incomplete, so differences are unknown." }
          : this.#registered
          ? { key: "v4_comparison_aligned_no_shared", fallback: "These maps don't share enough floor to count changes." }
          : this.#shift
          ? { key: "v4_comparison_anchor_aligned", fallback: "The maps are lined up by the rooms they share. Home Assistant can't confirm which rooms changed." }
          : { key: "v4_comparison_unaligned", fallback: "Home Assistant can't line up these maps, so they're shown side by side." });
      this.requestUpdate();
      await this.updateComplete;
      this.#publishPreviews();
    } catch {
      if (controller.signal.aborted || serial !== this.#requestSerial) return;
      this.#pairScenes = null;
      this.#pairRecords = null;
      this.#grid = null;
      this.#rooms = null;
      this.#shift = null;
      this.#status = "unavailable";
      this.#setStatus({ key: "v4_comparison_load_error", fallback: "These saved maps could not be loaded. Refresh saved maps, then choose both maps again." });
      this.requestUpdate();
    } finally {
      if (this.#loadingPair === records) this.#loadingPair = null;
      if (this.#controller === controller) this.#controller = null;
    }
  }

  #recordFrameMatches(record: ArchiveRecord, scene: SceneModel): boolean {
    const frame = record.frame, coverage = scene.metadata.coverage;
    return Boolean(frame && coverage && frame.formatVersion === 1 && frame.coordinateVersion === 1
      && frame.originCells[0] === coverage.originCells[0] && frame.originCells[1] === coverage.originCells[1]
      && frame.metersPerCell === coverage.metersPerCell
      && frame.spanCells[0] === coverage.spanCells[0] && frame.spanCells[1] === coverage.spanCells[1]
      && frame.coverage.status === coverage.status
      && frame.coverage.observedCells === coverage.observedCells
      && frame.coverage.maskSha256 === coverage.maskSha256
      && frame.coverage.diffEligible === coverage.diffEligible);
  }

  #previewState(scene: SceneModel, record: ArchiveRecord): WorkspaceState {
    const state = this.state;
    return {
      ...state,
      comparisonActive: false,
      dataMode: "history",
      workflow: "history",
      view: this.#view,
      followMode: "off",
      historyCameras: {},
      cameraKey: null,
      taskCameraKey: null,
      floor: { ...state.floor, displayName: this.#t("v4_comparison_unspecified_floor", "an unspecified floor"), readOnly: true },
      map: { ...state.map, available: true, exactPose: false },
      resources: {
        ...state.resources,
        scene: { status: "ready", value: scene, problem: null },
        pose: { status: "idle", value: null, problem: null },
      },
      selection: { ...state.selection, historyId: record.id },
    };
  }

  #previewElements(): readonly [MaticMapCanvasV4 | null, MaticMapCanvasV4 | null] {
    const nodes = this.renderRoot.querySelectorAll<MaticMapCanvasV4>(".map-preview");
    return [nodes[0] ?? null, nodes[1] ?? null];
  }

  async #publishPreviews(): Promise<void> {
    const scenes = this.#pairScenes;
    const records = this.#pairRecords;
    if (!scenes || !records || this.#status !== "ready") return;
    const canvases = this.#previewElements();
    const changedPair = this.#framedPair !== scenes || canvases.some((canvas, index) => canvas !== this.#boundCanvases[index]);
    this.#boundCanvases = canvases;
    for (const [index, canvas] of canvases.entries()) {
      if (!canvas) continue;
      if (changedPair) canvas.rendererController?.setComparisonBounds(null);
      canvas.comparisonMode = true;
      canvas.cameraChanged = (camera) => this.#syncCamera(index as 0 | 1, camera);
      canvas.sceneInstalled = (scene) => {
        if (scenes[index] === scene) queueMicrotask(() => this.#framePreviews(scenes, canvases));
      };
      canvas.state = this.#previewState(scenes[index as 0 | 1], records[index as 0 | 1]);
    }
    await Promise.all(canvases.map((canvas) => canvas?.updateComplete));
    this.#framePreviews(scenes, canvases);
    this.#scheduleOutlines();
  }

  #framePreviews(scenes: readonly [SceneModel, SceneModel], canvases: readonly [MaticMapCanvasV4 | null, MaticMapCanvasV4 | null]): void {
    if (scenes !== this.#pairScenes || scenes === this.#framedPair ||
      canvases.some((canvas, index) => canvas !== this.#boundCanvases[index])) return;
    const first = canvases[0]?.rendererController, second = canvases[1]?.rendererController;
    const shift = this.#shift;
    const [left, right] = scenes;
    const a = first?.fitBoundsFor(left), b = second?.fitBoundsFor(right);
    if (!shift || left.metadata.metersPerCell !== right.metadata.metersPerCell) {
      this.#framedPair = scenes;
    } else if (first && second && a && b) {
      this.#framedPair = scenes;
      first.setComparisonBounds(comparisonBounds(a, b, right.metadata, left.metadata, { x: -shift.x, y: -shift.y }));
      second.setComparisonBounds(comparisonBounds(b, a, left.metadata, right.metadata, shift));
      this.#scheduleOutlines();
    }
  }

  #scheduleOutlines(): void {
    if (this.#outlineFrame !== null || typeof requestAnimationFrame === "undefined") return;
    this.#outlineFrame = requestAnimationFrame(() => {
      this.#outlineFrame = null;
      const scenes = this.#pairScenes;
      const changes = this.#rooms?.rooms ?? [];
      const projection = (index: 0 | 1): MapProjection | null => {
        const renderer = this.#boundCanvases[index]?.rendererController;
        return renderer ? (point) => renderer.mapToScreen(point) : null;
      };
      const records = this.#pairRecords;
      const next = scenes && records && this.#shift && this.#status === "ready"
        ? changeOutlines(changes, scenes, [projection(0), projection(1)], byDate(records)) : [];
      if (next.length || this.#outlines.length) {
        this.#outlines = next;
        this.requestUpdate();
      }
    });
  }

  #syncCamera(sourceIndex: 0 | 1, camera: ComparisonCamera): void {
    this.#scheduleOutlines();
    const shift = this.#shift;
    if (!shift || !this.#pairScenes) return;
    const targetIndex = sourceIndex === 0 ? 1 : 0;
    const source = this.#pairScenes[sourceIndex]!.metadata;
    const target = this.#pairScenes[targetIndex]!.metadata;
    const sourceRenderer = this.#boundCanvases[sourceIndex]?.rendererController;
    const targetRenderer = this.#boundCanvases[targetIndex]?.rendererController;
    const forward = sourceIndex === 0 ? shift : { x: -shift.x, y: -shift.y };
    const synchronized = synchronizedCamera(camera, source, target, forward);
    if (!synchronized || !targetRenderer) return;
    if (sourceRenderer?.diagnostics().fitActive) {
      targetRenderer.fit(false);
      return;
    }
    targetRenderer.setCamera(synchronized, false);
    // Zoom around a pointer can move past the shared pan limit. Keep both
    // views at the same clamped position.
    const placed = targetRenderer.camera;
    if (placed.distance === synchronized.distance && placed.targetX === synchronized.targetX
      && placed.targetZ === synchronized.targetZ) return;
    const back = synchronizedCamera(placed, target, source, { x: -forward.x, y: -forward.y });
    if (back) sourceRenderer?.setCamera(back, false);
  }

  #select(index: 0 | 1, id: string): void {
    const records = this.#activeRecords();
    if (!records.some((record) => record.id === id)) return;
    const current = this.#selected ?? this.#defaultPair(records);
    if (!current) return;
    const next: RecordPair = index === 0 ? [id, current[1]] : [current[0], id];
    if (next[0] === next[1]) { this.requestUpdate(); return; }
    this.#selected = next;
    this.#clearPair({ key: "v4_comparison_selection_changed", fallback: "The selected map changed. Loading the selected maps…" });
    this.onSelectionChange?.(next);
    this.requestUpdate();
    const pair = this.#recordsFor(next);
    if (pair) void this.#loadPair(pair);
  }

  #setView(view: "top" | "three"): void {
    if (this.#view === view) return;
    this.#view = view;
    this.requestUpdate();
    void this.updateComplete.then(() => this.#publishPreviews());
  }

  #date(record: ArchiveRecord): string {
    return formatDateTime(record.createdAt, this.dates);
  }

  #renderSelect(index: 0 | 1, label: string, selected: string, records: readonly ArchiveRecord[]) {
    return html`<label class="select"><span>${label}</span><select class="ms-select" .value=${selected} aria-label=${label}
      @change=${(event: Event) => this.#select(index, (event.currentTarget as HTMLSelectElement).value)}>
      ${records.map((record) => html`<option value=${record.id} ?selected=${selected === record.id} ?disabled=${record.id === this.#selected?.[1 - index]}>${record.name || this.#date(record)}</option>`)}
    </select></label>`;
  }

  #rtl(): boolean {
    return getComputedStyle(this).direction === "rtl";
  }

  #setSplit(value: number): void {
    const next = Math.round(Math.max(0, Math.min(100, value)));
    if (next === this.#split) return;
    this.#split = next;
    this.requestUpdate();
  }

  #splitAt(event: PointerEvent): void {
    const bounds = this.renderRoot.querySelector(".maps")?.getBoundingClientRect();
    if (!bounds || bounds.width <= 0) return;
    const fromLeft = (event.clientX - bounds.left) / bounds.width * 100;
    this.#setSplit(this.#rtl() ? 100 - fromLeft : fromLeft);
  }

  #dividerKey(event: KeyboardEvent): void {
    const next = dividerStep(event.key, this.#split, this.#rtl());
    if (next === null) return;
    event.preventDefault();
    this.#setSplit(next);
  }

  #dividerPointer(event: PointerEvent): void {
    const divider = event.currentTarget as HTMLElement;
    if (event.type === "pointerdown") {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      divider.setPointerCapture(event.pointerId);
      divider.focus({ preventScroll: true });
      this.#dragging = true;
      this.#splitAt(event);
      this.requestUpdate();
    } else if (event.type === "pointermove") {
      if (this.#dragging && divider.hasPointerCapture(event.pointerId)) this.#splitAt(event);
    } else if (this.#dragging) {
      this.#dragging = false;
      this.requestUpdate();
    }
  }

  #renderSwipe() {
    const pointer = (event: PointerEvent) => this.#dividerPointer(event);
    return html`
      <svg class="changes" aria-hidden="true">${this.#outlines.map((outline) =>
        svg`<polygon class=${outline.status} points=${outline.points}></polygon>`)}</svg>
      <div class="divider" role="slider" tabindex="0" aria-orientation="horizontal"
        aria-label=${this.#t("v4_comparison_divider", "Swipe between maps")}
        aria-valuemin="0" aria-valuemax="100" aria-valuenow=${this.#split}
        aria-valuetext=${this.#t("v4_comparison_divider_value", "Map A {percent}%", { percent: this.#split })}
        @keydown=${(event: KeyboardEvent) => this.#dividerKey(event)}
        @pointerdown=${pointer} @pointermove=${pointer} @pointerup=${pointer} @pointercancel=${pointer} @lostpointercapture=${pointer}>
        <span class="grip"></span>
      </div>`;
  }

  #changeSummary() {
    const rooms = this.#rooms?.rooms ?? [];
    if (!rooms.some((room) => room.status !== "unknown")) return null;
    const changed = rooms.filter((room) => room.status === "added" || room.status === "removed" || room.status === "changed");
    const known = this.#rooms?.status === "ready";
    const heading = changed.length === 1
      ? this.#t("v4_comparison_rooms_changed_one", "{count} room changed", { count: 1 })
      : changed.length
        ? this.#t("v4_comparison_rooms_changed_other", "{count} rooms changed", { count: changed.length })
        : known ? this.#t("v4_comparison_rooms_none", "No room changes") : this.#t("v4_comparison_rooms_title", "Room changes");
    return { rooms, changed, heading };
  }

  #jumpToChanges(): void {
    const heading = this.renderRoot.querySelector<HTMLElement>("#comparison-room-changes");
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: "nearest" });
  }

  #renderChanges(summary: { rooms: RoomComparison["rooms"]; changed: RoomComparison["rooms"]; heading: string } | null) {
    if (!summary) return nothing;
    const { rooms, changed, heading } = summary;
    const statuses = (["added", "removed", "changed"] as const).filter((status) => changed.some((room) => room.status === status));
    return html`<section class="result ms-surface" aria-label=${this.#t("v4_comparison_rooms_aria", "Room changes")}>
      <h3 id="comparison-room-changes" tabindex="-1">${heading}</h3>
      ${statuses.length && this.#shift ? html`<ul class="legend" aria-hidden="true">${statuses.map((status) => html`<li>
        <svg viewBox="0 0 24 12">${svg`<line class=${status} x1="1" y1="6" x2="23" y2="6"></line>`}</svg>${this.#roomStatusText(status)}
      </li>`)}</ul>` : nothing}
      <ul class="rooms">${rooms.map((room) => html`<li>
        <bdi>${room.name}</bdi><span>${this.#roomStatusText(room.status)}</span>
      </li>`)}</ul>
    </section>`;
  }

  override render() {
    const records = this.#activeRecords();
    const selected = this.#selected;
    const pair = selected ? this.#recordsFor(selected) : null;
    const labels = pair?.map((record) => this.#t("v4_comparison_record_label", "{name} · {date}", {
      name: record.name || this.#t("v4_comparison_saved_map", "Saved map"), date: { date: record.createdAt },
    })) ?? [this.#t("v4_comparison_map_a", "Map A"), this.#t("v4_comparison_map_b", "Map B")];
    const names = [this.#t("v4_comparison_map_a", "Map A"), this.#t("v4_comparison_map_b", "Map B")];
    const swipe = this.#status === "ready" && this.#shift !== null;
    const summary = this.#changeSummary();
    return html`<section class="wrap" aria-label=${this.#t("v4_comparison_aria", "Compare saved maps")}>
      <header class="toolbar">
        <h2 class=${this.state.comparisonActive ? "ms-sr-only" : ""}>${this.#t("v4_comparison_title", "Compare saved maps")}</h2>
        <div class="view ms-cluster ms-segmented" role="group" aria-label=${this.#t("v4_comparison_view", "Comparison view")}>
          <button class="ms-btn ms-btn--sm" type="button" aria-pressed=${String(this.#view === "top")} @click=${() => this.#setView("top")}>${this.#t("v4_comparison_2d", "2D")}</button>
          <button class="ms-btn ms-btn--sm" type="button" aria-pressed=${String(this.#view === "three")} @click=${() => this.#setView("three")}>${this.#t("v4_comparison_3d", "3D")}</button>
        </div>
        ${summary ? html`<button class="ms-btn ms-btn--secondary change-jump" type="button" @click=${this.#jumpToChanges}>${summary.heading}</button>` : nothing}
        <button class="ms-btn ms-btn--icon" type="button" aria-label=${this.#t("v4_comparison_close", "Close comparison")} title=${this.#t("v4_comparison_close", "Close comparison")} @click=${() => this.onClose?.()}>${icon(iconClose)}</button>
      </header>
      ${records.length < 2 && this.#statusCopy.key !== "v4_comparison_map_missing"
        ? html`<p class="status ms-meta" role="status">${this.#t("v4_comparison_need_two", "Save at least two maps to compare them.")}</p>` : nothing}
      <div class="pickers">
        ${([0, 1] as const).map((index) => this.#renderSelect(index, names[index]!, selected?.[index] ?? "", records))}
      </div>
      <div class="maps ${swipe ? "swipe" : "pair"} ${this.#dragging ? "dragging" : ""}"
        style=${`--split: ${this.#split}%; --b-opacity: ${swipe ? this.#opacity / 100 : 1}`}>
        ${([0, 1] as const).map((index) => html`<div class="layer layer-${index ? "b" : "a"}">
          ${staticHtml`<${mapCanvasTag} class="map-preview"></${mapCanvasTag}>`}
          <span class="tag" aria-hidden="true">${names[index]}</span>
        </div>`)}
        ${swipe ? this.#renderSwipe() : nothing}
      </div>
      ${swipe ? html`<label class="adjust"><span>${this.#t("v4_comparison_opacity", "Map B opacity")}</span>
        <input type="range" min="0" max="100" step="5" .value=${String(this.#opacity)}
          aria-valuetext=${this.#t("v4_comparison_opacity_value", "{percent}%", { percent: this.#opacity })}
          @input=${(event: Event) => { this.#opacity = Number((event.currentTarget as HTMLInputElement).value); this.requestUpdate(); }}></label>` : nothing}
      <p class="status ms-meta" role="status">${this.#statusText()}</p>
      ${this.#grid ? html`<section class="result ms-surface" aria-label=${this.#t("v4_comparison_observed_aria", "Observed map differences")}>
        <h3>${this.#t("v4_comparison_observed_title", "Observed map differences")}</h3>
        <div class="counts">
          <span class="changed">${this.#t("v4_comparison_changed", "Changed {count}", { count: this.#grid.changed })}</span>
          <span class="unchanged">${this.#t("v4_comparison_unchanged", "Unchanged {count}", { count: this.#grid.unchanged })}</span>
          <span class="unknown">${this.#t("v4_comparison_unknown", "Unknown {count}", { count: this.#grid.unknown })}</span>
        </div>
        <p class="ms-meta">${this.#t("v4_comparison_unknown_explainer", "Only map cells observed in both saved maps are counted. Unknown cells may have changed.")}</p>
      </section>` : nothing}
      ${this.#renderChanges(summary)}
      ${this.#pairRecords ? html`<p class="ms-sr-only">${this.#t("v4_comparison_compared_with", "{first} compared with {second}", {
        first: labels[0]!, second: labels[1]!,
      })}</p>` : nothing}
    </section>`;
  }

  #roomStatusText(status: RoomChangeStatus): string {
    switch (status) {
      case "added": return this.#t("v4_comparison_room_added", "Added");
      case "removed": return this.#t("v4_comparison_room_removed", "Removed");
      case "changed": return this.#t("v4_comparison_room_changed", "Size or shape changed");
      case "unchanged": return this.#t("v4_comparison_room_unchanged", "Unchanged");
      case "unknown": return this.#t("v4_comparison_room_unknown", "Unknown");
    }
  }
}

if (!customElements.get(MAP_COMPARISON_TAG)) customElements.define(MAP_COMPARISON_TAG, MaticMapComparisonV4);
