import { html, nothing } from "lit";
import type { HomePin, Localize, DateFormat, NoticePlaceholders, WorkspaceState, Workflow, WorkspaceIntent } from "./contracts";
import type { ChunkStatus, LazyChunk } from "./lazy-chunk";
import { chunkStatus } from "./lazy-chunk";
import type { QueueChangeAction, AcknowledgeQueueUncertainAction, ResetCadenceAction, DeleteSharedCadenceAction } from "./contracts";
import { homeOffersRooms, renderHomeRoot } from "./home-root";
import { readyPlans } from "./shell-presentation";
import { isVisible } from "./shell-focus";

export interface ShellHomeSurfaceHost {
  readonly state: () => WorkspaceState;
  readonly t: (key: string, fallback: string, placeholders?: NoticePlaceholders) => string;
  readonly localize: () => Localize | undefined;
  readonly dates: () => DateFormat | undefined;
  readonly home: LazyChunk<typeof import("./home-space")>;
  readonly extras: LazyChunk<typeof import("./home-clean-history")>;
  readonly retry: (event: Event) => void;
  readonly retryRoomSelection: (event: Event) => void;
  readonly roomSelectionStatus: () => ChunkStatus;
  readonly intent: (intent: WorkspaceIntent) => void;
  readonly dispatchAction: (action: string | ResetCadenceAction | DeleteSharedCadenceAction | QueueChangeAction | AcknowledgeQueueUncertainAction) => void;
  readonly openWorkflow: (workflow: Workflow) => void;
  readonly openRobot: (event: Event) => void;
  readonly requestUpdate: () => void;
  readonly updateComplete: () => Promise<unknown>;
  readonly focusPanel: () => void;
  readonly renderRoot: () => ShadowRoot;
  readonly setPinRun: (id: string | null) => void;
}

export class ShellHomeSurface {
  readonly #host: ShellHomeSurfaceHost;
  #roomsOffered = false;
  #homeLauncher: string | null = null;
  #queueRoom = "";
  #queueCleaningMode: WorkspaceState["selection"]["cleaningMode"] | null = null;
  #queueCoverageSetting: WorkspaceState["selection"]["coverageSetting"] | null = null;
  #editingHomeShortcuts = false;
  #shortcutsOwner: string | null = null;

  constructor(host: ShellHomeSurfaceHost) { this.#host = host; }

  get roomsOffered(): boolean { return this.#roomsOffered; }

  clearLauncher(): void { this.#homeLauncher = null; }

  focusLauncher(): void {
    const key = this.#homeLauncher;
    this.#homeLauncher = null;
    const target = key ? this.#host.renderRoot().querySelector<HTMLElement>(`[data-launcher="${CSS.escape(key)}"]`) : null;
    if (isVisible(target)) target.focus({ preventScroll: true });
    else this.#host.focusPanel();
  }

  launch(workflow: Workflow, disabled = false): () => void {
    return () => {
      if (disabled) return;
      this.#host.openWorkflow(workflow);
      this.#homeLauncher = workflow;
    };
  }

  entry(state: WorkspaceState) {
    this.#roomsOffered = homeOffersRooms(state);
    const home = renderHomeRoot({
      state,
      t: this.#host.t,
      dates: this.#host.dates(),
      dispatch: this.#host.intent,
      dispatchAction: (id) => this.#host.dispatchAction(id),
      launch: (workflow, held) => this.launch(workflow, held),
      openRobot: this.#host.openRobot,
      shortcuts: (held) => this.shortcuts(state, held),
      queue: () => this.queueControls(state),
      extras: (host, repeat, held) => {
        this.#host.extras.request();
        if (!repeat && this.#host.extras.status === "failed") return chunkStatus("failed", this.#host.localize(), this.#host.retry);
        return this.#host.extras.value?.renderHomeExtras(host, repeat, held);
      },
    });
    const roomSelectionStatus = this.#host.roomSelectionStatus();
    return html`${roomSelectionStatus === "loading" || roomSelectionStatus === "failed"
      ? chunkStatus(roomSelectionStatus, this.#host.localize(), this.#host.retryRoomSelection)
      : nothing}${home}`;
  }

  queueControls(state: WorkspaceState) {
    const rooms = readyPlans(state)?.rooms ?? [];
    const plansReady = state.resources.plans.status === "ready";
    const activeArea = state.smartStop?.kind === "area"
      || (state.lastRun?.outcome === "running" && state.lastRun.target?.kind === "area");
    if (state.activity !== "cleaning" || (!activeArea && (state.smartStop || (plansReady && rooms.length === 0)))) return nothing;
    if (!state.optionalUiReady) {
      return state.host.administrator && state.host.connected && state.pageActive
        ? this.queueLoading() : nothing;
    }
    if (!state.map.available && state.resources.plans.status !== "error") return this.queueHeld();
    const render = this.#host.home.value?.queueControls;
    if (render) {
      if (plansReady && state.queueControllerStatus !== "ready") {
        if (state.queueControllerStatus === "error") return this.queueLoading(chunkStatus("failed", this.#host.localize(), this.#host.retry));
        if (state.queueControllerStatus === "loading") return this.queueLoading();
        return this.queueHeld();
      }
      const localize = this.#host.localize();
      const dates = this.#host.dates();
      return render({
        state, roomId: this.#queueRoom, queueMode: this.#queueCleaningMode, queueSetting: this.#queueCoverageSetting,
        ...(localize === undefined ? {} : { localize }),
        ...(dates === undefined ? {} : { dates }),
        setRoom: (roomId) => {
          this.#queueRoom = roomId;
          this.#queueCleaningMode = null;
          this.#queueCoverageSetting = null;
          this.#host.requestUpdate();
        },
        setQueueSettings: (mode, setting) => {
          this.#queueCleaningMode = mode;
          this.#queueCoverageSetting = setting;
          this.#host.requestUpdate();
        },
        currentState: this.#host.state,
        dispatch: (action) => this.#host.dispatchAction(action), retry: this.#host.retry,
      });
    }
    if (this.#host.home.status === "failed") return chunkStatus("failed", this.#host.localize(), this.#host.retry);
    if (this.#host.home.status === "idle") this.#host.home.request();
    return this.queueLoading();
  }

  shortcuts(state: WorkspaceState, held: boolean) {
    const { status, pins } = state.homePins;
    const owner = state.owner && state.selection.entryId ? JSON.stringify([state.owner.userKey, state.selection.entryId]) : null;
    if (owner !== this.#shortcutsOwner || !pins.length) this.#editingHomeShortcuts = false;
    this.#shortcutsOwner = owner;
    if (status !== "error" && !pins.length) return nothing;
    this.#host.home.request();
    return this.#host.home.value?.homeShortcuts({
      state, t: this.#host.t, held, editing: this.#editingHomeShortcuts,
      canReorder: pins.every((pin) => (pin.kind === "plan" ? state.resources.plans : state.resources.areas).status === "ready"),
      toggleEditing: () => { this.#editingHomeShortcuts = !this.#editingHomeShortcuts; this.#host.requestUpdate(); },
      move: (pin, direction) => {
        this.#host.intent({ type: "move-home-pin", pin, direction });
        return this.#host.updateComplete().then(() => undefined);
      },
      emit: this.#host.intent,
      run: (pin: HomePin) => {
        if (pin.kind === "plan") {
          this.#host.setPinRun(pin.id);
          this.#host.intent({ type: "select-plan", planId: pin.id, origin: "home" });
        } else this.#host.intent({ type: "select-area", areaId: pin.id });
        this.#homeLauncher = `run:${pin.kind}:${pin.id}`;
        this.#host.dispatchAction(pin.kind === "plan" ? "run-plan" : "run-area");
      },
      open: (pin: HomePin) => {
        this.#homeLauncher = `open:${pin.kind}:${pin.id}`;
        this.#host.intent(pin.kind === "plan" ? { type: "select-plan", planId: pin.id, origin: "home" }
          : { type: "select-area", areaId: pin.id, workflow: "areaReview" });
      },
    }) ?? nothing;
  }

  private queueLoading(status: unknown = chunkStatus("loading", this.#host.localize(), this.#host.retry)) {
    return html`<section class="queue" aria-labelledby="queue-heading">
      <h3 class="ms-section-heading" id="queue-heading">${this.#host.t("v4_queue_heading", "Change this clean")}</h3>
      ${status}
    </section>`;
  }

  private queueHeld() {
    return this.queueLoading(html`<p class="loading" role="status">${this.#host.t("v4_queue_catalog_held", "Queue changes are unavailable until the current map and room list are ready.")}</p>`);
  }
}
