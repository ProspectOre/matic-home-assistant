import { css, LitElement } from "lit";
import { base, tokens } from "./tokens";
import { controls } from "./controls";
import { html, unsafeStatic } from "lit/static-html.js";
import type { PropertyValues } from "lit";

import type {
  HassLike,
  ColorScheme,
  HassProjection,
  PanelLike,
  RouteLike,
  WorkspaceAction,
  WorkspaceIntent,
  WorkspaceState,
} from "./contracts";
import { isWorkspaceIntent } from "./contracts";
import { PANEL_TAG, SHELL_TAG } from "./element-tags";
import { CommonTranslations } from "./common-translations";
import { HassAdapter, hostScheme, needsDrawer } from "./hass-adapter";
import { MaticBackend } from "./backend";
import { EffectController } from "./effects";
import { LayerHistoryController, LINK_HASH } from "./layer-history";
import { rememberLayer } from "./layer-choices";
import { chunkStatus, LazyChunk, reloadInto, takeResume } from "./lazy-chunk";
import type { LayerRestore } from "./panel-restore";
import { translate } from "./localize";
import { POSE_MOTION_EVENT, type PoseMotionRequest } from "./map-canvas";
import type { PoseMotion } from "./pose-motion";
import "./shell";
import type { MaticMapShellV4 } from "./shell";
import type { SpaceLinkOpener } from "./space-link";
import { initialWorkspaceState, isSelectedRobotUnavailable, WorkspaceStore } from "./state";

const shellTag = unsafeStatic(SHELL_TAG);

type RoomSelectionModule = typeof import("./room-selection");
class MaticMapPanelV4 extends LitElement {
  static override styles = [tokens, base, controls, css`
:host { display: block; block-size: 100%; color-scheme: light dark; }
[hidden] { display: none; }
.waiting { background: var(--card-background-color, Canvas); border: none; border-radius: var(--ms-radius-md); text-align: center; padding: var(--ms-space-3); color: var(--ms-text); font: var(--ms-t-body); }
`];

  static override properties = {
    hass: { attribute: false },
    narrow: { type: Boolean },
    route: { attribute: false },
    panel: { attribute: false },
    _workspace: { state: true },
  };

  hass?: HassLike;
  narrow = false;
  route?: RouteLike;
  panel?: PanelLike;
  protected _workspace: WorkspaceState = initialWorkspaceState();

  readonly #adapter = new HassAdapter();
  readonly #common = new CommonTranslations(this);
  readonly #store = new WorkspaceStore(this._workspace);
  readonly #rooms = new LazyChunk(this, () => import("./room-selection"));
  #roomsRevision = -1;
  #roomsFailed = false;
  #projection: HassProjection | null = null;
  // A changed HA snapshot only needs one scan during this Lit update.
  #nextProjection: HassProjection | null = null;
  #unsubscribe: (() => void) | null = null;
  #backend: MaticBackend | null = null;
  #effects: EffectController | null = null;
  #layers: LayerHistoryController | null = null;
  #restore: LayerRestore | null = null;
  // Motion and saved layers activate once the first map is in
  // (optionalUiReady), so its first frames carry the startup graph alone.
  // Until then the map draws each pose as it arrives. The motion outlives the
  // controllers, so the map canvas keeps it across a reconnect.
  #poseMotion: PoseMotion | null = null;
  readonly #extras = new LazyChunk(this, () => import("./panel-restore"));
  #poseMotionRequests: ((motion: PoseMotion) => void)[] = [];
  // The link opener loads with the first link in the address (space-link.ts).
  #spaceLink: SpaceLinkOpener | null = null;
  // household.ts holds the view for a user who is not an administrator; the value is its tag.
  readonly #household = new LazyChunk(this, () => import("./household"));
  readonly #linkModule = new LazyChunk(this, () => import("./space-link"));
  #linkHash = "";
  #stopViewport: (() => void) | null = null;
  // HA's layout viewport can extend below Safari's visible viewport. Cap only
  // this panel, preserving smaller embeds and allowing it to grow again.
  #fitViewport = (): void => {
    if (!this.isConnected) return;
    const viewport = window.visualViewport;
    this.style.maxBlockSize = `${Math.max(0,
      (viewport?.height ?? window.innerHeight) + (viewport?.offsetTop ?? 0) - this.getBoundingClientRect().top,
    )}px`;
  };
  #project(
    hass: HassLike | undefined = this.hass,
    panel: PanelLike | undefined = this.panel,
  ): HassProjection {
    const selection = this.#store.value.selection;
    return selection.entrySource === "user"
      ? this.#adapter.project(hass, panel, selection.entryId)
      : this.#adapter.project(hass, panel);
  }

  protected override shouldUpdate(changed: PropertyValues<this>): boolean {
    this.#common.request();
    if (!changed.has("hass")
      || [...changed.keys()].some((property) => property !== "hass")) return true;
    const previousHass = changed.get("hass") as HassLike | undefined;
    // Connection replacement requires new HA subscriptions even when the
    // visible projection is unchanged. Localization can also change while the
    // selected language string remains stable.
    if (hostScheme(this.hass) !== this.#scheme
      || needsDrawer(previousHass, this.narrow) !== needsDrawer(this.hass, this.narrow)
      || !this.#effects?.usesConnection(this.hass?.connection)
      || previousHass?.entities !== this.hass?.entities
      || previousHass?.localize !== this.hass?.localize) return true;
    // The household view reads plan options and the camera picture directly.
    const next = this.#project();
    if (next === this.#projection && this.hass?.user?.is_admin !== false) return false;
    this.#nextProjection = next;
    return true;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    const events = new AbortController();
    const observer = new ResizeObserver(this.#fitViewport);
    this.#stopViewport = () => { events.abort(); observer.disconnect(); };
    const options = { signal: events.signal, capture: true };
    for (const target of [window, window.visualViewport]) {
      for (const type of ["resize", "scroll"]) target?.addEventListener(type, this.#fitViewport, options);
    }
    document.addEventListener("fullscreenchange", this.#fitViewport, options);
    // A link wins over the workflow a Try again reload would resume. The
    // shell takes the resume before the link's module loads.
    if (this.#linkTarget(location.hash)) takeResume();
    window.addEventListener("location-changed", this.#readPhotoAddress, options);
    window.addEventListener("hashchange", (event) => this.#followLink(new URL(event.newURL).hash), options);
    this.addEventListener(POSE_MOTION_EVENT, (event) => {
      event.stopPropagation();
      const deliver = (event as PoseMotionRequest).detail;
      if (this.#poseMotion) deliver(this.#poseMotion);
      else this.#poseMotionRequests.push(deliver);
    }, { signal: events.signal });
    observer.observe(this);
    this.#fitViewport();
    this.#unsubscribe = this.#store.subscribe((state) => {
      this._workspace = state;
      if (state.optionalUiReady) this.#extras.request();
      if (state.selection.entryId !== this.#projection?.entryKey) {
        const projection = this.#project();
        if (projection !== this.#projection) {
          this.#projection = projection;
          this.#effects?.sync(projection);
        }
      }
    });
    this.#startControllers();
    this.requestUpdate();
    this.#followLink();
  }

  // A step back still in flight can take the link out of the address before
  // its hashchange arrives, so the event's own address is the one followed.
  #linkTarget(hash: string): string {
    if (LINK_HASH.test(hash)) return hash;
    const query = new URLSearchParams(location.search);
    return query.get("photo") && query.get("entry") ? "#photo" : "";
  }

  readonly #readPhotoAddress = (): void => this.#followLink("");

  #followLink(address?: string): void {
    const hash = this.#linkTarget(address ?? location.hash);
    // A routine reattach or route refresh does not abandon a pending link.
    if (!hash && address === undefined) return;
    if (this.#spaceLink) return this.#spaceLink.check(hash);
    if (!hash && !this.#linkHash) return;
    this.#linkHash = hash;
    if (hash) this.#linkModule.request();
    this.requestUpdate();
  }

  readonly #cancelLink = (): void => {
    this.#spaceLink?.cancel();
    if (!this.#linkHash) return;
    const url = new URL(location.href);
    if (this.#linkHash === "#photo") {
      url.searchParams.delete("photo");
      url.searchParams.delete("entry");
    } else if (this.#linkHash === url.hash) url.hash = "";
    this.#linkHash = "";
    history.replaceState(history.state, "", url);
    this.requestUpdate();
  };

  readonly #retryLink = (event: Event): void => {
    const shell = this.renderRoot.querySelector<MaticMapShellV4>(SHELL_TAG);
    const target = this.#linkHash === "#photo" ? location.href : new URL(this.#linkHash, location.href).href;
    this.#cancelLink();
    if (shell) shell.retryLink(event, target);
    else reloadInto("none", target);
  };

  override disconnectedCallback(): void {
    this.#stopViewport?.();
    this.#stopViewport = null;
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.#stopControllers();
    super.disconnectedCallback();
  }

  #startControllers(): void {
    if (!this.isConnected || this.#effects) return;
    // A panel can be detached while Home Assistant updates its properties.
    // Recompute from the current values before deciding whether any private
    // request is safe; the last projection may still describe a connected
    // host from before the detach.
    this.#projection = this.#project();
    this.#backend = new MaticBackend(() => this.hass);
    this.#effects = new EffectController(this.#store, this.#backend, this.hass?.connection ?? null, () => this.#poseMotion);
    this.#layers = new LayerHistoryController(this.#store, this.#readPhotoAddress);
    this.#layers.start();
    if (this.#store.value.optionalUiReady) this.#extras.request();
    if (this.#projection) {
      this.#effects.sync(this.#projection);
      // A detached panel keeps its last verified workspace state, but its
      // controllers and authenticated requests are intentionally disposed.
      // Revalidate the catalog on reattach so a reused DOM node cannot present
      // stale floor/session metadata as current.
      const { host } = this.#projection;
      if (host.connected && host.administrator && host.robotCount > 0) {
        // Historical floors are read-only and must remain selected while the
        // catalog is refreshed. The non-forced path updates catalog metadata
        // but intentionally leaves the history scene and selection untouched.
        void this.#effects.refreshCatalog(this.#store.value.selection.floorId === "current");
      }
    }
  }

  #stopControllers(): void {
    this.#roomsRevision = -1;
    this.#restore?.dispose();
    this.#restore = null;
    this.#layers?.dispose();
    this.#layers = null;
    this.#effects?.dispose();
    this.#effects = null;
    this.#actionsPending = 0;
    this.#backend = null;
    this.#poseMotion?.clear();
  }

  // The colour scheme willUpdate picks; the shell and map re-read their
  // theme colours when it changes (theme-probe.ts watches only the document).
  #scheme: ColorScheme = "";

  protected override willUpdate(changed: PropertyValues<this>): void {
    // Light or dark follows Home Assistant's theme; the device only when HA
    // gives no answer. Every shadow root inherits it.
    const scheme = hostScheme(this.hass);
    if (scheme !== this.#scheme) {
      this.#scheme = scheme;
      this.style.colorScheme = scheme;
    }
    const previous = changed.get("hass");
    if (previous?.user?.id && previous.user.id !== this.hass?.user?.id) this.#cancelLink();
    if (changed.has("hass") || changed.has("panel")) {
      // connectedCallback may already own this connection before Lit delivers
      // its first change, or after a detached panel receives new properties.
      if (this.#effects && !this.#effects.usesConnection(this.hass?.connection)) {
        this.#stopControllers();
        this.#startControllers();
      } else {
        const projection = this.#nextProjection ?? this.#project();
        if (projection !== this.#projection || changed.has("panel")) {
          this.#projection = projection;
          this.#effects?.sync(projection);
        }
      }
      this.#nextProjection = null;
      this.#spaceLink?.hostChanged();
    }
    const extras = this.#extras.value;
    if (extras && this.#effects && !this.#restore) {
      const motion = this.#poseMotion ??= new extras.PoseMotion();
      for (const deliver of this.#poseMotionRequests.splice(0)) deliver(motion);
      this.#restore = new extras.LayerRestore(this.#store, this.#route);
    }
    if (changed.has("route")) this.#followLink();
    if (this.#linkHash && this.#linkModule.value) {
      const hash = this.#linkHash;
      this.#linkHash = "";
      this.#spaceLink = new this.#linkModule.value.SpaceLinkOpener(this.#store, this);
      this.#spaceLink.check(hash);
    }
    if (changed.has("narrow") && this.#store.value.narrowHint !== this.narrow) {
      this.#store.dispatch({ type: "set-narrow-hint", value: this.narrow });
    }
  }

  #intent(event: CustomEvent<unknown>): void {
    if (!isWorkspaceIntent(event.detail)) return;
    event.stopPropagation();
    this.#route(event.detail);
  }

  readonly #route = (intent: WorkspaceIntent): void => {
    const layerChoices = rememberLayer(this.#store.value, intent);
    if (layerChoices) this.#store.dispatch({ type: "transition", layerChoices });
    if (intent.type === "dismiss-top-layer" || intent.type === "exit-full-map") {
      if (!this.#layers?.dismissTop()) this.#store.dispatch(intent);
      return;
    }
    if (intent.type === "open-workflow" && intent.workflow !== "none") {
      if (intent.workflow === "rooms") {
        void this.#withRoomSelection(() => this.#effects?.openWorkflow("rooms"));
      } else {
        void this.#effects?.openWorkflow(intent.workflow);
      }
      return;
    }
    if (intent.type === "select-all-rooms" || (intent.type === "toggle-room" && this.#store.value.workflow === "rooms")) {
      void this.#withRoomSelection(module => intent.type === "toggle-room"
        ? module.toggleRoom(this.#store, intent.roomId) : module.selectAllRooms(this.#store));
      return;
    }
    if (intent.type === "clean-inspected-room" || intent.type === "send-to-inspected-room") {
      void this.#effects?.actOnInspectedRoom(intent);
      return;
    }
    if (intent.type === "set-floor") {
      void this.#effects?.selectFloor(intent.floorId);
      return;
    }
    if (intent.type === "select-entry") {
      if (!this._workspace.robots.some((robot) => robot.entryId === intent.entryId)) return;
      if (this.#adapter.project(this.hass, this.panel, intent.entryId).entryKey !== intent.entryId) return;
      this.#store.dispatch(intent);
      return;
    }
    if (intent.type === "toggle-wifi-signal" || intent.type === "toggle-floor-types") {
      void this.#effects?.toggleLayer(intent.type === "toggle-wifi-signal" ? "wifiSignal" : "floorTypes");
      return;
    }
    if (intent.type === "set-history") {
      void this.#effects?.selectHistory(intent.historyId);
      return;
    }
    if (intent.type === "refresh-history") {
      void this.#effects?.refreshHistory(intent.historyId);
      return;
    }
    if (intent.type === "invalidate-history") {
      this.#effects?.invalidateHistory(intent.historyIds);
      return;
    }
    if (intent.type === "archive-access-denied") {
      this.#effects?.archiveAccessDenied();
      return;
    }
    if (intent.type === "set-comparison-active") {
      void this.#effects?.setComparisonActive(intent.value);
      return;
    }
    if (intent.type === "select-plan") {
      this.#effects?.selectPlan(intent.planId, false, intent.origin, intent.edit);
      return;
    }
    if (intent.type === "set-plan-enabled") {
      void this.#effects?.setPlanEnabled(intent.enabled);
      return;
    }
    if (intent.type === "set-room-daily-limit") {
      void this.#effects?.setDailyRoomLimit(intent.roomId, intent.limit);
      return;
    }
    if (intent.type === "set-home-pin") {
      const before = this.#store.value;
      if (before.homePins.status === "ready"
        && before.homePins.pins.some((pin) => pin.kind === intent.pin.kind && pin.id === intent.pin.id) !== intent.pinned) {
        // Update the follower's exclusions before dispatch notifies it; otherwise
        // its synchronous catalog reconciliation can undo this explicit choice.
        if (this.#effects?.saveHomePin(intent.pin, intent.pinned, before.homePins.pins)) {
          this.#store.dispatch(intent);
        }
      }
      return;
    }
    if (intent.type === "move-home-pin") {
      this.#effects?.moveHomePin(intent.pin, intent.direction);
      return;
    }
    if (intent.type === "load-run-thumbnail") {
      void this.#effects?.loadRunThumbnail(intent.id);
      return;
    }
    if (intent.type === "show-photo-marks") {
      this.#store.dispatch({ type: "result", photoMarks: intent.marks });
      return;
    }
    if (intent.type === "photo-tap") {
      const marks = this.#store.value.photoMarks;
      if (marks) this.#store.dispatch({ type: "result", photoMarks: { ...marks, tap: intent.tap } });
      return;
    }
    if (intent.type === "inspect-trail-point") {
      this.#store.dispatch({ type: "result", trailPoint: intent.point });
      return;
    }
    if (intent.type === "show-trail") {
      void this.#effects?.showTrail(intent.trail, intent.snapshotId);
      return;
    }
    if (intent.type === "reload-plans") {
      void this.#effects?.loadPlans();
      return;
    }
    if (intent.type === "reload-home-pins") {
      void this.#effects?.loadHomePins();
      return;
    }
    if (intent.type === "select-area") {
      this.#effects?.selectArea(intent.areaId);
      if (intent.workflow === "areaReview") void this.#effects?.openWorkflow("areaReview");
      return;
    }
    this.#store.dispatch(intent);
  };

  // Entering the same room twice still gives each visit a distinct revision.
  async #withRoomSelection(action: (module: RoomSelectionModule) => void | Promise<void>): Promise<void> {
    const effects = this.#effects;
    if (!effects) return;
    const revision = this.#roomsRevision = this.#store.navigationRevision;
    const current = () => effects === this.#effects && revision === this.#store.navigationRevision;
    this.#roomsFailed = false;
    if (!this.#rooms.value) {
      this.requestUpdate();
      await this.#rooms.request();
    }
    if (!current() || !this.#rooms.value) return;
    try {
      await action(this.#rooms.value);
    } catch {
      if (current()) {
        this.#roomsFailed = true;
        this.requestUpdate();
      }
    }
  }

  #actionsPending = 0;

  async #action(event: CustomEvent<WorkspaceAction>): Promise<void> {
    event.stopPropagation();
    const effects = this.#effects;
    if (!effects || typeof event.detail?.id !== "string") return;
    // Count the full action, including lazy preflight and a local refusal.
    // A change in robot state can arrive from another tab before it settles.
    this.#actionsPending++;
    const pending = "roomId" in event.detail || "targetId" in event.detail || "token" in event.detail || "setting" in event.detail
      ? effects.executeAction(event.detail)
      : effects.executeAction(event.detail.id, "settled" in event.detail ? event.detail.settled : undefined);
    this.dispatchEvent(new CustomEvent("matic-map-v4-action-requested", {
      detail: { id: event.detail.id },
      bubbles: true,
      composed: true,
    }));
    try {
      await pending;
    } finally {
      if (this.#effects === effects) this.#actionsPending--;
    }
  }

  getWorkspaceSnapshot(): WorkspaceState {
    return this.#store.value;
  }

  /** Content-free, on-demand measurements for this controller lifetime. */
  getRequestDiagnostics() {
    return Object.freeze({
      actionsPending: this.#actionsPending,
      http: this.#backend?.requestDiagnostics() ?? null,
      workspace: this.#effects?.workspaceDiagnostics() ?? null,
    });
  }

  protected override updated(): void {
    // Another workflow may already own a native modal. Link recovery has
    // to join the top layer to remain operable above that dialog.
    if (!this.isConnected || (!this.#linkHash && !this.#spaceLink?.waiting)) return;
    const dialog = this.renderRoot.querySelector("dialog");
    if (dialog && !dialog.matches(":modal")) {
      // Detaching keeps the open attribute but removes modal focus.
      dialog.close();
      dialog.showModal();
    }
  }

  protected override render() {
    // A user who is not an administrator gets the household view
    // (household.ts), which reads Home Assistant states and gets no backend.
    const household = this.hass?.user?.is_admin === false;
    if (household) this.#household.request();
    const tag = household ? this.#household.value?.householdTag : shellTag;
    if (!tag) return chunkStatus(this.#household.status, this.hass?.localize, () => reloadInto("none"));
    // Keep the selected tab for a robot reloading in HA, but offer the
    // switcher instead of waiting on a tab that can no longer fetch data.
    const state = this._workspace;
    const recover = state.workflow !== "none" && state.workflow !== "robot" && isSelectedRobotUnavailable(state);
    // The default robot is not a substitute for a device link, even while
    // the code that resolves the link is in flight or has failed to load.
    const waiting = this.#linkHash && (this.#linkHash === "#photo" || this.#linkHash.startsWith("#robot/") || this.#linkModule.status === "failed")
      ? chunkStatus(this.#linkModule.status, this.hass?.localize, this.#retryLink) : this.#spaceLink?.waitingView(() => this.#effects?.executeAction("recheck-status"));
    return html`
      ${waiting ? html`<dialog class="waiting" aria-label="Matic Map" @cancel=${this.#cancelLink}>
        ${waiting}
        <button type="button" class="ms-btn ms-btn--secondary" @click=${this.#cancelLink}>${translate(this.hass?.localize, "v4_cancel", "Cancel")}</button>
      </dialog>` : null}
      <${tag}
        ?hidden=${!!waiting}
        .state=${recover ? { ...state, workflow: "none" } : state}
        .hass=${this.hass}
        .backend=${household ? null : this.#backend}
        .drawer=${needsDrawer(this.hass, this.narrow)}
        .localize=${this.hass?.localize}
        .dates=${this.#projection?.dates}
        .scheme=${this.#scheme}
        .restoreFailed=${this.#extras.status === "failed"}
        .roomSelectionStatus=${this.#roomsRevision !== this.#store.navigationRevision ? "idle"
          : this.#roomsFailed ? "failed" : this.#rooms.status}
        @matic-workspace-intent=${this.#intent}
        @matic-workspace-action=${this.#action}
      ></${tag}>
    `;
  }
}

if (!customElements.get(PANEL_TAG)) {
  customElements.define(PANEL_TAG, MaticMapPanelV4);
}

export { PANEL_TAG as MATIC_MAP_PANEL_TAG };
