import { syntheticTrail } from "./synthetic-fixtures";
import { LitElement, css } from "lit";
import { base, tokens } from "../map-studio-v4/tokens";
import { html, unsafeStatic } from "lit/static-html.js";
import type { PropertyValues } from "lit";

import type { DateFormat, Localize, WorkspaceAction, WorkspaceIntent, WorkspaceState } from "../map-studio-v4/contracts";
import { isWorkspaceIntent } from "../map-studio-v4/contracts";
import { SHELL_TAG } from "../map-studio-v4/element-tags";
import { GALLERY_SCENARIOS, type GalleryScenario } from "./gallery-scenarios";
import { setGallerySetting } from "./gallery-settings-state";
import { saveGalleryPlan, createGalleryState, galleryWifiSurvey, withGalleryRoomPreview } from "./gallery-state";
import { selectAllRooms, toggleRoom } from "../map-studio-v4/room-selection";
import { activityFixtureBackend, setActivityFixtureScenario } from "./activity-fixtures";
import "../map-studio-v4/shell";
import { householdTag } from "../map-studio-v4/household";
import { householdHass, householdMapServer, isHouseholdScenario, type HouseholdCall } from "./gallery-household";
import { WorkspaceStore, areaSelection } from "../map-studio-v4/state";
import { editViewpoint, placeViewpoint } from "../map-studio-v4/viewpoint-draft";

const shellTag = unsafeStatic(SHELL_TAG);

export class MaticMapStudioGalleryV4 extends LitElement {
  static override properties = {
    scenario: { type: String, reflect: true },
    narrow: { type: Boolean, reflect: true },
    controls: { type: Boolean, reflect: true },
    _workspace: { state: true },
    dates: { attribute: false },
    localize: { attribute: false },
  };

  static override styles = [tokens, base, css`
    :host {
      display: block;
      color-scheme: light dark;
      color: #1f2933;
      background: #e8edef;
      font-family: Inter, ui-sans-serif, system-ui, sans-serif;
    }


    .gallery-controls {
      display: flex;
      flex-wrap: wrap;
      gap: 0.35rem;
      padding: 0.65rem;
      border-block-end: 1px solid #ccd5da;
      background: #fff;
    }

    .gallery-controls button {
      min-block-size: 2.25rem;
      padding-inline: 0.65rem;
      border: 1px solid #c5cfd5;
      border-radius: 0.55rem;
      color: #26343c;
      background: #f7f9fa;
      cursor: pointer;
      font-size: 0.75rem;
    }

    .gallery-controls button[aria-pressed="true"] {
      color: white;
      border-color: #0678ce;
      background: #0678ce;
    }

    .stage {
      inline-size: 100%;
      block-size: min(736px, calc(100dvh - 58px));
      min-block-size: 576px;
      margin: 0 auto;
      background: #f5f7f8;
    }

    :host([narrow]) .stage { max-inline-size: 390px; block-size: 844px; }
    .shell { block-size: 100%; }
  `];

  scenario: GalleryScenario = "ready";
  narrow = false;
  dates?: DateFormat;
  /** Home Assistant's `localize`; the walkthrough stage passes a synthetic language. */
  localize?: Localize;
  controls = true;
  /**
   * The walkthrough stage plays starts and stops as a robot would (pending,
   * starting, cleaning; settling, docked), so a run reads end to end with no
   * robot behind it. Tests leave it off and drive the state themselves.
   */
  simulateMotion = false;
  /** Household scenarios record their Home Assistant action calls here; a test can make the next ones fail. */
  householdCalls: HouseholdCall[] = [];
  /** What the household scenarios' server says about the live map. */
  readonly householdMap = householdMapServer();
  householdFails: boolean | { readonly translation_key: string } = false;
  /** Home Assistant never answers a household call. */
  householdHangs = false;
  #liveFloor: WorkspaceState | null = null;
  #motion: ReturnType<typeof setTimeout>[] = [];
  protected _workspace: WorkspaceState = { ...createGalleryState("ready"), optionalUiReady: true, queueControllerStatus: "ready" };

  readonly #store = new WorkspaceStore(this._workspace);
  #unsubscribe: (() => void) | null = null;

  override connectedCallback(): void {
    super.connectedCallback();
    this.#unsubscribe = this.#store.subscribe((state) => {
      this._workspace = state;
    });
  }

  override disconnectedCallback(): void {
    for (const timer of this.#motion.splice(0)) clearTimeout(timer);
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    super.disconnectedCallback();
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("scenario")) {
      this.#liveFloor = null;
      for (const timer of this.#motion.splice(0)) clearTimeout(timer);
      const state = createGalleryState(this.scenario);
      setActivityFixtureScenario(this.scenario, state.resources.history.value);
      this.#store.replace({
        ...state,
        ...(this.simulateMotion ? { owner: { userKey: "walkthrough", entryKey: "synthetic-entry" } } : {}),
        narrowHint: this.narrow,
        optionalUiReady: true,
        queueControllerStatus: "ready",
      });
    } else if (changed.has("narrow")) {
      this.#store.dispatch({ type: "set-narrow-hint", value: this.narrow });
    }
  }

  setScenario(scenario: GalleryScenario): void {
    if (!GALLERY_SCENARIOS.includes(scenario)) return;
    this.scenario = scenario;
  }

  getWorkspaceSnapshot(): WorkspaceState {
    return structuredClone(this.#store.value);
  }

  replaceWorkspaceState(state: WorkspaceState): void {
    this.#store.replace(withGalleryRoomPreview(structuredClone(state)));
  }

  #intent(event: CustomEvent<unknown>): void {
    if (!isWorkspaceIntent(event.detail)) return;
    event.stopPropagation();
    // The effects' share of opening Draw (openWorkflow): a new drawing from
    // anywhere but an area's own screen starts with no area selected.
    const previous = this.#store.value;
    const before = previous.workflow;
    if (event.detail.type === "show-trail" && (event.detail.trail === "live" || previous.trail?.id === "live" && !event.detail.trail)) {
      this.#store.replace({ ...previous, trail: event.detail.trail
        ? { ...syntheticTrail(), id: "live", ...(previous.activity === "cleaning" ? {} : { segments: [[]] }) } : null });
      return;
    }
    if (event.detail.type === "show-trail" && before === "runs" && (!event.detail.trail || event.detail.trail === "trail-3")) {
      this.#store.replace({ ...previous, trail: event.detail.trail ? syntheticTrail() : null });
      return;
    }
    if (event.detail.type === "toggle-room" && before === "rooms") {
      toggleRoom(this.#store, event.detail.roomId);
      this.#refreshRoomPreview();
      return;
    }
    if (event.detail.type === "select-all-rooms") {
      selectAllRooms(this.#store);
      this.#refreshRoomPreview();
      return;
    }
    if (event.detail.type === "open-workflow" && event.detail.workflow === "draw" && before !== "draw" && before !== "areaReview") {
      this.#store.replace({ ...this.#store.value, ...areaSelection(this.#store.value, null) });
    }
    this.#store.dispatch(event.detail);
    if (this.scenario === "wifi-survey" && event.detail.type === "toggle-wifi-signal" && !previous.wifiSignal) {
      this.#store.replace({ ...this.#store.value, wifiSignal: galleryWifiSurvey() });
    }
    // The effects' share of an area selection, played on the synthetic catalog.
    if (event.detail.type === "select-area") {
      this.#store.replace({ ...this.#store.value, ...areaSelection(this.#store.value, event.detail.areaId) });
    }
    // The effects' share of a floor or saved-map choice (selectFloor,
    // selectHistory): the floor's read-only flag and, on a saved floor, its
    // newest map. Leaving a saved map loads the current floor, as effects do.
    const left = previous.dataMode === "history" && this.#store.value.dataMode === "live" && this.#store.value.workflow !== "history";
    const intent: WorkspaceIntent = left ? { type: "set-floor", floorId: "current" } : event.detail;
    if (intent.type === "inspect-trail-point") this.#store.dispatch({ type: "result", trailPoint: intent.point });
    if (intent.type === "show-photo-marks") this.#store.dispatch({ type: "result", photoMarks: intent.marks });
    if (intent.type === "edit-viewpoint") this.#store.dispatch({ type: "result", photoMarks: editViewpoint(this.#store.value.photoMarks, intent.draft) });
    if (intent.type === "place-viewpoint") this.#store.dispatch({ type: "result", photoMarks: placeViewpoint(this.#store.value.photoMarks, intent.point) });
    if (intent.type === "set-comparison-active") {
      this.#store.dispatch({ type: "transition", comparisonActive: intent.value, fullMap: false });
    }
    if (intent.type === "set-floor" || intent.type === "set-history") {
      const value = this.#store.value;
      const floors = value.resources.history.value?.floors ?? [];
      const floor = intent.type === "set-history"
        ? floors.find((candidate) => intent.historyId === null ? candidate.active : candidate.snapshots.some((snapshot) => snapshot.id === intent.historyId))
        : floors.find((candidate) => intent.floorId === "current" ? candidate.active : candidate.id === intent.floorId);
      if (floor) {
        const newest = floor.active ? null : [...floor.snapshots].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0] ?? null;
        const historyId = intent.type === "set-history" ? intent.historyId : newest?.id ?? null;
        if (this.simulateMotion && historyId && previous.dataMode === "live") this.#liveFloor = previous;
        const original = this.#liveFloor;
        // The stage has no second point cloud. Never relabel the live floor.
        const missing = this.simulateMotion && !floor.active;
        this.#store.replace({
          ...value,
          ...(original ? {
            map: missing ? { ...original.map, available: false, exactPose: false } : original.map,
            resources: { ...value.resources,
              scene: missing ? { status: "error", value: null, problem: "history-source-missing" } : original.resources.scene,
              pose: historyId ? { status: "idle", value: null, problem: null } : original.resources.pose },
          } : {}),
          dataMode: historyId ? "history" : "live",
          // The synthetic catalog confirms the live floor at once.
          coherence: left ? previous.coherence : value.coherence,
          floor: { ...value.floor, displayName: floor.label ?? value.floor.displayName, readOnly: Boolean(historyId) },
          selection: { ...value.selection, floorId: floor.id, historyId },
        });
      }
    }
    if (this.#store.value.workflow === "rooms") {
      this.#store.replace(withGalleryRoomPreview(this.#store.value));
    }
  }

  #refreshRoomPreview(): void {
    if (this.#store.value.workflow === "rooms") {
      this.#store.replace(withGalleryRoomPreview(this.#store.value));
    }
  }

  // The one action with no write behind it: Name and save / Done opens the
  // review. With simulateMotion, starts and Stop play out too.
  #action(event: CustomEvent<WorkspaceAction>): void {
    const id = event.detail?.id;
    if (this.simulateMotion && id === "save-plan") {
      event.stopPropagation();
      this.#store.replace(saveGalleryPlan(this.#store.value));
      return;
    }
    if (this.simulateMotion && "setting" in event.detail) {
      event.stopPropagation();
      this.#store.replace(setGallerySetting(this.#store.value, event.detail));
      return;
    }
    const action = event.detail;
    if (this.simulateMotion && action.id === "change-queue" && "change" in action) {
      event.stopPropagation();
      const state = this.#store.value;
      const resource = state.resources.queue;
      const queue = resource.value;
      if (!queue || state.queuePending) return;
      const step = queue.steps.find(item => item.kind === action.kind && item.id === action.targetId);
      if (!step) return;
      this.#store.replace({ ...state, queuePending: true });
      this.#motion.push(setTimeout(() => {
        const now = this.#store.value;
        if (now.resources.queue.value !== queue) return;
        const rest = queue.steps.filter(item => item !== step);
        const steps = action.change === "clean_room_next"
          ? [...rest.slice(0, 1), step, ...rest.slice(1)]
          : action.change === "skip_room"
          ? rest.map((item, i) => i ? item : { ...item, position: "current" as const })
          : queue.steps.map(item => item === step ? { ...item,
          cleaningMode: action.cleaningMode ?? item.cleaningMode,
          coverageSetting: action.coverageSetting ?? item.coverageSetting } : item);
        this.#store.replace({ ...now, queuePending: false, resources: { ...now.resources,
          queue: { ...resource, value: { ...queue, steps } } } });
      }, 500));
      return;
    }
    if (this.simulateMotion && (id === "run-plan" || id === "run-area" || id === "clean-rooms" || id === "clean-everything" || id === "stop" || id === "pause" || id === "resume")) {
      event.stopPropagation();
      this.#simulate(id);
      return;
    }
    if (id !== "review-area") return;
    event.stopPropagation();
    this.#store.dispatch({ type: "open-workflow", workflow: "areaReview" });
  }

  #simulate(id: string): void {
    const value = this.#store.value;
    const later = (delay: number, patch: Partial<WorkspaceState>) => {
      this.#motion.push(setTimeout(() => this.#store.replace({ ...this.#store.value, ...patch }), delay));
    };
    if (id === "stop") {
      // A start still playing out is cancelled, as Stop cancels a real one.
      for (const timer of this.#motion.splice(0)) clearTimeout(timer);
      this.#store.replace({ ...value, command: "settling", pendingAction: null, notice: null });
      later(900, { command: "idle", activity: "returning", currentArea: null });
      later(2400, { activity: "docked" });
      return;
    }
    if (value.command !== "idle") return;
    if (id === "pause" || id === "resume") {
      this.#store.replace({ ...value, command: "starting", notice: null });
      later(500, { command: "idle", activity: id === "pause" ? "paused" : "cleaning" });
      return;
    }
    // Run plan checks its preview first (pending), then every start settles.
    this.#store.replace(id === "run-plan"
      ? { ...value, command: "pending", pendingAction: "run-plan", notice: null }
      : { ...value, command: "starting", notice: null });
    if (id === "run-plan") later(500, { command: "starting", pendingAction: null });
    later(1500, { command: "idle", activity: "cleaning", currentArea: "Kitchen" });
  }

  protected override render() {
    return html`
      ${this.controls ? html`
        <nav class="gallery-controls" aria-label="Map Studio states">
          ${GALLERY_SCENARIOS.map((scenario) => html`
            <button
              type="button"
              aria-pressed=${String(this.scenario === scenario)}
              @click=${() => { this.scenario = scenario; }}
            >${scenario}</button>
          `)}
        </nav>
      ` : null}
      <div class="stage">
        ${isHouseholdScenario(this.scenario) ? html`<${householdTag}
          class="shell"
          .state=${this._workspace}
          .hass=${householdHass(this.scenario, this._workspace, this.localize, (call) => {
            this.householdCalls.push(call);
            if (this.householdHangs) return new Promise(() => undefined);
            return this.householdFails ? Promise.reject(this.householdFails === true ? new Error("synthetic refusal") : this.householdFails) : Promise.resolve();
          }, this.householdMap)}
          @matic-workspace-intent=${this.#intent}
        ></${householdTag}>` : html`<${shellTag}
          class="shell"
          .state=${this._workspace}
          .backend=${activityFixtureBackend}
          .dates=${this.dates}
          .localize=${this.localize}
          @matic-workspace-intent=${this.#intent}
          @matic-workspace-action=${this.#action}
        ></${shellTag}>`}
      </div>
    `;
  }
}

if (!customElements.get("matic-map-studio-gallery-v0-4-0")) {
  customElements.define(
    "matic-map-studio-gallery-v0-4-0",
    MaticMapStudioGalleryV4,
  );
}

declare global {
  interface HTMLElementTagNameMap {
    "matic-map-studio-gallery-v0-4-0": MaticMapStudioGalleryV4;
  }
}
