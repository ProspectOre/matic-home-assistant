import { LitElement, adoptStyles, css, html, nothing } from "lit";
import { controls } from "./controls";
import type { renderDrawTools } from "./draw-tools";
import { icon, iconClose, iconHelp, iconMapOptions } from "./icons";
import { RovingFocusController } from "./roving-focus";
import { readCanvasPalette, watchTheme } from "./theme-probe";
import { base, tokens } from "./tokens";
import type { PropertyValues, TemplateResult } from "lit";

import type { ColorScheme, DateFormat, Localize, NoticePlaceholders, WorkspaceIntent, WorkspaceState } from "./contracts";
import type { OutlineEditor } from "./outline-editor";
import { MAP_CANVAS_TAG } from "./element-tags";
import type { PoseMotion } from "./pose-motion";
import { GestureController, isNativeSelectControl } from "./gesture-controller";
import { RendererController, topView, type CameraState, type RendererDiagnostics, type RendererModuleName, type RendererModuleStatus, type RendererSurfaceDetail } from "./renderer-controller";
import { cameraTurn, type MapPoint } from "./renderer-camera";
import type { Inspected } from "./map-inspect";
import { layersNeeded, trailVisible } from "./renderer-overlays";
import {
  canFollowRobot,
  canShowExactPose,
  canShowLiveMap,
  initialWorkspaceState,
  savedMapPosition,
} from "./state";
import { translate } from "./localize";
import { chunkStatus, LazyChunk } from "./lazy-chunk";
import type { SheetController } from "./sheet-controller";

export const WORKSPACE_INTENT_EVENT = "matic-workspace-intent";
export const WORKSPACE_ACTION_EVENT = "matic-workspace-action";
/** The "?" press, and Escape while help shows: the shell owns the popover. */
const MAP_HELP_EVENT = "matic-map-help";
/** The map canvas asks its panel for the robot's motion with this event. */
export const POSE_MOTION_EVENT = "matic-pose-motion";
export type PoseMotionRequest = CustomEvent<(motion: PoseMotion) => void>;

export const describeMap = (state: WorkspaceState, localize?: Localize): string => {
  const t = (key: string, fallback: string, placeholders?: Record<string, string | number>): string =>
    translate(localize, key, fallback, placeholders);
  if (state.dataMode === "history" || state.floor.readOnly) {
    if (!state.map.available) {
      return state.resources.scene.status === "loading"
        ? t("v4_saved_map_loading_description", "The saved map is loading.")
        : t("v4_saved_map_unavailable_description", "This saved map is unavailable.");
    }
    return t(
      "v4_saved_map_description",
      "Saved read-only map for {floor}. Live robot position is hidden.",
      { floor: state.floor.displayName },
    );
  }
  // The missing-map message or Home status already explains a pending or unavailable map.
  if (!canShowLiveMap(state)) return state.coherence === "verifying"
    ? t("v4_map_transition_hint", "Room selection is not available yet.") : "";
  const pose = canShowExactPose(state)
    ? t("v4_robot_position_verified", "The robot's position is confirmed.")
    : state.seen
      ? t("v4_robot_last_seen", "Last clean: last seen")
      : t("v4_robot_position_hidden", "The robot position is not shown.");
  return t("v4_live_map_description", "Live map for {floor}. {pose}", {
    floor: state.floor.displayName,
    pose,
  });
};

export class MaticMapCanvasV4 extends LitElement {
  static override properties = {
    state: { attribute: false },
    localize: { attribute: false },
    // Home Assistant's date language and time zone, for a notice's date.
    dates: { attribute: false },
    // Draw's point editor, loaded and built by the shell (shell.ts #outline).
    outlineEditor: { attribute: false },
    renderDrawTools: { attribute: false },
    drawReady: { type: Boolean },
    onDrawOverlayStatus: { attribute: false },
    retry: { attribute: false },
    // Reflected so the stylesheet can anchor the rail with :host([narrow]).
    // On a phone the sheet owns the drawing tools, appearance switch and
    // room names; the map keeps view, fit and help.
    narrow: { type: Boolean, reflect: true },
    // The help popover (map-help.ts), rendered by the shell into the rail
    // so the "?" and its aria-controls share this root; null while closed.
    help: { attribute: false },
    // Draw's screen-reader recipes (draw-recipes.ts drawRecipes), with the help
    // rows in the views chunk Draw loads anyway.
    recipes: { attribute: false },
    // The panel's light or dark scheme (shell.ts scheme); a change repaints
    // with the palette read for it.
    scheme: { attribute: false },
  };

  // The focus overlay avoids repainting the whole page on every canvas frame.
  static override styles = [tokens, base, controls, css`
    :host {
      display: block;
      min-width: 0;
      min-height: 0;
      block-size: 100%;
      color: var(--ms-text);
    }


    .map-root {
      position: relative;
      overflow: hidden;
      block-size: 100%;
      outline: none;
      isolation: isolate;
      --ms-local: var(--ms-surface-sunken);
      background: var(--ms-local);
      touch-action: none;
      cursor: grab;
      container-type: size;
    }

    .map-root.navigating { cursor: grabbing; }

    .map-root:focus-visible::after {
      content: "";
      position: absolute;
      inset: 0;
      z-index: 5;
      border: 3px solid var(--ms-resolved-indicator, var(--ms-accent));
      pointer-events: none;
    }

    /* Navigation has stable corners; only orbit controls follow the sheet. */
    .map-rail { --row: calc(44px + 2 * var(--ms-space-2)); position: absolute; inset: 0.75rem; inset-inline: max(0.75rem, var(--ms-safe-left)) max(0.75rem, var(--ms-safe-right)); z-index: 6; pointer-events: none; }
    .map-rail > * { pointer-events: auto; }
    slot[name="scrim"] { display: contents; pointer-events: none; }
    ::slotted(.sheet-scrim) { pointer-events: auto; }
    .map-context, .map-tools { position: absolute; inset-block-start: 0; display: flex; }
    .map-context { inset-inline-start: 0; gap: var(--ms-space-2); align-items: center; max-inline-size: calc(100% - 60px); }
    ::slotted(select) { min-inline-size: 0; }
    .map-tools { inset-inline-end: 0; align-items: start; gap: var(--ms-space-1); }
    .map-control > summary { list-style: none; }
    .map-control > summary::-webkit-details-marker { display: none; }
    .map-controls-pending { position: absolute; inset-block-start: calc(100% + var(--ms-space-1)); inset-inline-end: 0; z-index: 18; max-inline-size: min(20rem, calc(100vw - 1.5rem)); padding: var(--ms-space-2); }
    .camera-steps { position: absolute; inset-block-end: var(--map-sheet-offset, 0px); inset-inline-end: 0; }
    :host([narrow]) .map-context { max-inline-size: calc(100% - 52px); gap: var(--ms-space-1); }
    :host([data-sheet-full]) .camera-steps { display: none; }


    /* Only the saved date needs a second row. Keep room selection above the labels. */
    .map-rail > .ms-chip { position: absolute; inset-block-start: var(--row); inset-inline: 0; margin-inline: auto; inline-size: fit-content; max-inline-size: 100%; white-space: nowrap; pointer-events: none; }
    .map-rail > .ms-chip > span { overflow: hidden; text-overflow: ellipsis; }
    .map-rail:has(> .ms-chip) .map-tools { inset-block-start: var(--row); }
    .choosing { align-items: center; min-inline-size: 0; }
    .choosing .ms-chip { block-size: auto; min-block-size: 1.5rem; overflow-wrap: anywhere; }

    .scene-window {
      position: absolute;
      inset: 0;
      inset-block-end: var(--map-sheet-offset, 0px);
      overflow: hidden;
    }


    .scene-canvas,
    .overlay-canvas {
      position: absolute;
      inset: 0;
      inline-size: 100%;
      block-size: 100%;
    }

    .overlay-canvas { z-index: 1; pointer-events: none; }
    [data-retained] { opacity: .35; filter: grayscale(1); }

    .map-message {
      position: absolute; z-index: 4;
      inset: calc((100% - var(--map-sheet-offset, 0px)) / 2) auto auto 50%;
      translate: -50% -50%;
      inline-size: min(22rem, calc(100% - 2rem));
      padding: 1rem 1.1rem;
      text-align: center;
    }

    .renderer-status { position: absolute; z-index: 5; inset-inline: 0.75rem; inset-block-start: calc(0.75rem + 44px + var(--ms-space-2) + var(--ms-space-2)); display: grid; gap: var(--ms-space-2); max-inline-size: min(25rem, calc(100% - 1.5rem)); margin-inline: auto; }
    .renderer-status :is(.loading, .problem, .detail-notice) { margin: 0; padding: var(--ms-space-3); border: 1px solid var(--ms-line); border-radius: var(--ms-radius-md); background: var(--ms-surface-card); box-shadow: 0 4px 16px rgb(0 0 0 / 16%); color: var(--ms-text); }
    .renderer-status .problem { display: grid; gap: var(--ms-space-2); }
    .renderer-status .problem p, .renderer-status .loading, .renderer-status .detail-notice { font: var(--ms-t-meta); }
    .renderer-status .problem .ms-btn { justify-self: start; }


/* The rail shows icons with tooltips; the labels stay for screen readers (.ms-sr-only). */
@container (max-width: 36rem) {
  .map-rail:has(> .ms-chip) {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-rows: 44px auto 1fr;
    gap: var(--ms-space-2);
    align-items: start;
  }
  .map-rail:has(> .ms-chip) .map-context { position: static; grid-area: 1 / 1; max-inline-size: 100%; }
  .map-rail:has(> .ms-chip) .map-tools { position: static; grid-area: 1 / 2; }
  .map-rail:has(> .ms-chip) .map-tools:has(.map-controls-pending) { position: relative; inset: auto; }
  .map-rail > .ms-chip { position: static; grid-area: 2 / 1 / auto / -1; }
}
@container (max-width: 29rem) {
/* Keep the top row of room labels below the selection controls. */
.map-rail:has(.choosing) ~ .scene-window { inset-block-start: min(4.5rem, (100% - var(--map-sheet-offset, 0px)) / 3); }
}
@media (forced-colors: active) {
/* The map is painted to canvas, so the UA would otherwise invert it. The
   previous block here targeted the mock-map layer that the renderer replaced,
   which meant the map had no forced-colors treatment at all. */
.scene-canvas, .overlay-canvas { forced-color-adjust: none; }
.map-root { border: 1px solid CanvasText; }
.map-root:focus-visible::after { border-color: Highlight; }
}
  `];

  state: WorkspaceState = initialWorkspaceState();
  localize?: Localize;
  dates?: DateFormat;
  outlineEditor?: OutlineEditor;
  renderDrawTools?: typeof renderDrawTools;
  drawReady = false;
  onDrawOverlayStatus?: (status: RendererModuleStatus) => void;
  retry?: (event: Event) => void;
  #zoneStyled = false;
  narrow = false;
  comparisonMode = false;
  sceneInstalled?: (scene: WorkspaceState["resources"]["scene"]["value"]) => void;
  cameraChanged?: (camera: CameraState) => void;
  help: TemplateResult | typeof nothing | null = null;
  recipes: TemplateResult | null = null;
  scheme: ColorScheme = "";
  #renderer: RendererController | null = null;
  optionsSheet?: Pick<SheetController, "narrow" | "compact" | "detent" | "setDetent">;
  #mapOptionsOpen = false;
  #turned = false;
  readonly #mapControlPanels = new LazyChunk(this, async () => (await import("./map-control-panels")).mapControls(this));
  readonly #cameraTools = new LazyChunk(this, async () => (await import("./camera-tools")).cameraTools);
  #rendererMode: RendererDiagnostics["mode"] | null = null;
  #gestures: GestureController | null = null;
  #rendererLayersStatus: RendererModuleStatus = "idle";
  #drawOverlaysStatus: RendererModuleStatus = "idle";
  #cameraFollowStatus: RendererModuleStatus = "idle";
  #surfaceGeometryStatus: RendererModuleStatus = "idle";
  #surfaceDetail: RendererSurfaceDetail = null;
  /** The map point last tapped while the Wi-Fi layer is on. */
  #wifiSpot: MapPoint | null = null;
  /** What the last tap on the live map picked, shown in a details card. */
  #inspected: Inspected | null = null;
  /** The room a link names (space-link.ts), until the map can open its card. */
  #linkedRoom: string | null = null;
  #unwatchTheme: (() => void) | null = null;
  #paletteFrame: number | null = null;
  #paletteTimer: number | null = null;
  readonly #cancelSecondaryPointer = {
    capture: true,
    handleEvent: (event: PointerEvent) => { if (event.pointerType === "touch" && !event.isPrimary) this.outlineEditor?.cancel(); },
  };

  constructor() {
    super();
    new RovingFocusController(this, {
      container: () => this.renderRoot?.querySelector<HTMLElement>(".camera-steps") ?? null,
      items: "button",
      shownOnly: true,
    });
    new RovingFocusController(this, {
      container: () => this.renderRoot?.querySelector<HTMLElement>(".draw-tools") ?? null,
      items: "button",
    });
  }

  #t(key: string, fallback: string, placeholders?: NoticePlaceholders): string {
    return translate(this.localize, key, fallback, placeholders, this.dates);
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.#unwatchTheme ??= watchTheme(() => this.#schedulePalette());
    void this.updateComplete.then(() => this.#startControllers());
  }

  protected override firstUpdated(): void {
    this.#startControllers();
  }

  #startControllers(): void {
    if (!this.isConnected || this.#renderer || this.#gestures) return;
    const root = this.renderRoot.querySelector<HTMLElement>(".map-root");
    const scene = this.renderRoot.querySelector<HTMLCanvasElement>(".scene-canvas");
    const overlay = this.renderRoot.querySelector<HTMLCanvasElement>(".overlay-canvas");
    if (!root || !scene || !overlay) return;
    this.#renderer = new RendererController(scene, overlay, {
      onScene: (scene) => this.sceneInstalled?.(scene),
      onViewport: () => { this.outlineEditor?.cancel(); this.requestUpdate(); },
      onMotionChange: () => this.requestUpdate(),
      onCamera: (camera, zoomPercent, origin) => {
        this.cameraChanged?.(camera);
        this.#syncTurn(camera);
        if (this.comparisonMode || this.state.followMode !== "off") return;
        this.#intent({
          type: "set-camera",
          view: topView(this.state),
          camera: {
            yaw: camera.yaw,
            pitch: camera.pitch,
            zoom: zoomPercent / 100,
            targetX: camera.targetX,
            targetZ: camera.targetZ,
          },
        });
        if (this.state.workflow === "draw" && zoomPercent !== this.state.draw.zoomPercent) {
          this.#intent({
            type: "set-zoom",
            value: zoomPercent,
            ...(origin ? { originX: origin.xPercent, originY: origin.yPercent } : {}),
          });
        }
      },
      onCameraPreferences: (cameras) => {
        for (const view of ["top", "three"] as const) {
          const camera = cameras[view];
          if (camera) this.#intent({ type: "set-camera", view, camera });
        }
      },
      onProblem: () => this.#action("renderer-problem"),
      onMode: (mode: RendererDiagnostics["mode"]) => {
        if (this.#rendererMode === mode) return;
        this.#rendererMode = mode;
        this.requestUpdate();
      },
      onModuleStatus: (module, status) => this.#moduleStatus(module, status),
      onSurfaceDetail: (detail) => {
        this.#surfaceDetail = detail;
        this.requestUpdate();
      },
    });
    this.#gestures = new GestureController(root, this.#renderer, {
      state: () => this.state,
      paused: () => !this.#showScene(),
      drawReady: () => this.#drawToolsReady(),
      onOutlinePoint: (point, coordinateEdit) => {
        this.outlineEditor?.addPoint(point, coordinateEdit);
      },
      onCircles: (circles, coordinateEdit) => this.#intent({
        type: "set-draft-circles",
        circles,
        coordinateEdit,
      }),
      onCirclePreview: (circles, coordinateEdit) => this.#renderer?.setCirclePreview(circles, coordinateEdit),
      onRoom: (roomId) => this.#intent({ type: "toggle-room", roomId }),
      onRoomCandidates: (roomIds) => this.#intent({ type: "show-room-candidates", roomIds }),
      onFit: () => this.#unfollow(),
      onTap: (point) => {
        const tap = this.#renderer?.layers?.tapIntent(this.state, point);
        if (tap) this.#intent(tap);
        else this.#inspectAt(point);
      },
    });
    this.#renderer.setState(this.state);
    this.#setCanvasLabels();
    this.dispatchEvent(new CustomEvent(POSE_MOTION_EVENT, {
      bubbles: true,
      composed: true,
      detail: (motion) => this.#renderer?.setMotion(motion),
    }) satisfies PoseMotionRequest);
    this.#schedulePalette();
  }

  override disconnectedCallback(): void {
    this.#unwatchTheme?.();
    this.#unwatchTheme = null;
    this.#cancelScheduledPalette();
    this.outlineEditor?.cancel();
    this.#gestures?.dispose();
    this.#gestures = null;
    this.#renderer?.dispose();
    this.#renderer = null;
    this.#rendererMode = null;
    this.#rendererLayersStatus = "idle";
    this.#drawOverlaysStatus = "idle";
    this.#cameraFollowStatus = "idle";
    this.#surfaceGeometryStatus = "idle";
    this.#surfaceDetail = null;
    this.onDrawOverlayStatus?.("idle");
    super.disconnectedCallback();
  }

  get drawingReady(): boolean { return this.#drawToolsReady(); }

  /** Opens a room's card as a tap on it would, once the map and its layers are in; a room not on the map opens none. */
  inspectRoom(roomId: string): void {
    this.#linkedRoom = roomId;
    this.requestUpdate();
  }

  /** Selects a stored trail point from Activity's scrubber. */
  inspectTrailPoint(position: number): void {
    const trail = this.state.trail;
    if (!Number.isSafeInteger(position) || !trail || !trailVisible(this.state)) return;
    const point = trail.segments.flat()[position];
    if (point) this.#inspect({ kind: "trail", point, scrub:this.narrow });
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if ((this.comparisonMode || this.state.workflow === "areaReview")
      && this.#mapOptionsOpen) {
      this.#mapOptionsOpen = false;
    }
    if (!this.state.wifiSignal) this.#wifiSpot = null;
    else if (this.state.wifiSignal.cells.length) this.#inspected = null;
    const layers = this.#renderer?.layers;
    if (this.#inspected && !layers?.stillInspectable(this.state, this.#inspected)) this.#inspected = null;
    const scene = this.state.resources.scene.value;
    if (this.#linkedRoom && (this.state.workflow !== "none" || (layers && scene))) {
      if (layers && scene) this.#inspected = layers.inspectRoom(this.state, scene, this.#linkedRoom);
      this.#linkedRoom = null;
    }
    if (changed.has("outlineEditor")) this.outlineEditor?.attach(this, () => this.#renderer, (intent) => this.#intent(intent));
    // The editor's own rules (outline-editor.ts) arrive with it and are
    // adopted before its handles render, so startup does not carry them.
    if (this.outlineEditor && !this.#zoneStyled) {
      this.#zoneStyled = true;
      adoptStyles(this.renderRoot as ShadowRoot, [...MaticMapCanvasV4.styles, this.outlineEditor.styles]);
    }
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (changed.has("scheme") && changed.get("scheme") !== undefined) this.#schedulePalette();
    if (changed.has("localize")) this.#setCanvasLabels();
    if (!changed.has("state")) return;
    this.#gestures?.observeState(this.state);
    this.outlineEditor?.observeState(this.state);
    this.#renderer?.setState(this.state);
    // A view switch or a task's forced view sets the camera without onCamera.
    if (this.#renderer) this.#syncTurn(this.#renderer.camera);
    this.#follow();
    this.#renderer?.setInspectMarker(this.#renderer.layers?.inspectMarker(this.state, this.#inspected) ?? null);
  }

  // Text drawn on the canvas is translated here, where the page's language is known.
  #setCanvasLabels(): void {
    this.#renderer?.setLastSeenLabel(this.#t("v4_last_seen_during_run", "Last seen during last clean"));
  }

  #inspectAt(point: MapPoint | null): void {
    const renderer = this.#renderer;
    const scene = this.state.resources.scene.value;
    if (point && renderer?.layers?.readsWifi(this.state)) {
      this.#wifiSpot = point;
      this.#inspect(null);
      void this.updateComplete.then(() => renderer.layers?.showReading(this.renderRoot));
      return;
    }
    this.#inspect(point && renderer?.layers && scene
      ? renderer.layers.inspectAt(this.state, scene, point, (at) => renderer.mapToScreen(at)) : null);
  }

  #inspect(inspected: Inspected | null): void {
    this.#inspected = inspected;
    this.#renderer?.setInspectMarker(this.#renderer.layers?.inspectMarker(this.state, inspected) ?? null);
    this.requestUpdate();
    // Room names move out from under the card once it is laid out.
    void this.updateComplete.then(() => this.#renderer?.requestRender(false));
  }

  // Camera motion is transient; the renderer validates pose/frame admission.
  #follow(): void {
    this.#renderer?.updateFollow(
      this.state.resources.pose.value,
      this.state.followMode,
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    );
  }

  // Canvas 2D cannot read CSS custom properties, so the renderer is handed a
  // palette probed from the design tokens. The read is deferred until after
  // the next paint: firstUpdated and Home Assistant theme mutations both leave
  // styles dirty, so reading computed style synchronously there forces a full
  // layout before the browser can paint. The renderer's matching fallback
  // palette covers that first frame.
  #applyPalette(): void {
    const root = this.renderRoot?.querySelector<HTMLElement>(".map-root");
    if (!root || !this.#renderer) return;
    this.#renderer.setPalette(readCanvasPalette(root));
  }

  #schedulePalette(): void {
    this.#cancelScheduledPalette();
    this.#paletteFrame = window.requestAnimationFrame(() => {
      this.#paletteFrame = null;
      this.#paletteTimer = window.setTimeout(() => {
        this.#paletteTimer = null;
        this.#applyPalette();
      }, 0);
    });
  }

  #cancelScheduledPalette(): void {
    if (this.#paletteFrame !== null) window.cancelAnimationFrame(this.#paletteFrame);
    if (this.#paletteTimer !== null) window.clearTimeout(this.#paletteTimer);
    this.#paletteFrame = null;
    this.#paletteTimer = null;
  }

  #intent(intent: WorkspaceIntent): void {
    if (!this.#drawToolsReady() && this.state.workflow === "draw" && this.#requiresDrawOverlay(intent)) return;
    this.dispatchEvent(new CustomEvent<WorkspaceIntent>(WORKSPACE_INTENT_EVENT, {
      detail: intent,
      bubbles: true,
      composed: true,
    }));
  }

  #drawToolsReady(): boolean {
    return this.drawReady && (!this.state.map.available || this.#drawOverlaysStatus === "ready");
  }

  #requiresDrawOverlay(intent: WorkspaceIntent): boolean {
    return intent.type === "set-draft-circles" || intent.type === "mark-draft"
      || intent.type === "undo-draft" || intent.type === "redo-draft" || intent.type === "clear-draft"
      || intent.type === "set-brush"
      || (intent.type === "set-draw-tool" && intent.tool !== "pan");
  }

  #moduleStatus(module: RendererModuleName, status: RendererModuleStatus): void {
    if (module === "renderer-layers") this.#rendererLayersStatus = status;
    else if (module === "draw-overlays") {
      if (this.#drawOverlaysStatus === status) return;
      this.#drawOverlaysStatus = status;
      this.onDrawOverlayStatus?.(status);
      if (status !== "ready") {
        this.#gestures?.cancelCoordinateEdit();
        this.outlineEditor?.cancel();
      }
    } else if (module === "camera-follow") this.#cameraFollowStatus = status;
    else this.#surfaceGeometryStatus = status;
    this.requestUpdate();
  }

  #rendererStatus(showScene: boolean) {
    const state = this.state;
    const needed = layersNeeded(state, state.resources.scene.value);
    const retry = (event: Event) => this.retry ? this.retry(event) : window.location.reload();
    const layers = (needed === "now" || (needed && showScene)) && this.#rendererLayersStatus !== "idle"
      ? chunkStatus(this.#rendererLayersStatus, this.localize, retry, {
        loading: { key: "v4_renderer_layers_loading", fallback: "Loading map details and room names…" },
        failed: { key: "v4_renderer_layers_failed", fallback: "Some map details or room names are missing. Reload to try again." },
      }) : nothing;
    const following = state.followMode !== "off" && this.#cameraFollowStatus !== "idle"
      ? chunkStatus(this.#cameraFollowStatus, this.localize, retry, {
        loading: { key: "v4_camera_follow_loading", fallback: "Starting robot tracking…" },
        failed: { key: "v4_camera_follow_failed", fallback: "Tracking couldn’t start. Reload, then turn tracking on again." },
      }) : nothing;
    // Failed only: a brief load needs no notice, a lost chunk needs a way out.
    const tools = this.#cameraTools.status === "failed"
      ? chunkStatus("failed", this.localize, retry, {
        failed: { key: "v4_camera_tools_failed", fallback: "Turn and Reset view didn’t load. Reload the page to try again." },
      }) : nothing;
    // The store keeps following on through a pose gap; say why the camera holds still.
    const waiting = state.followMode !== "off" && !canFollowRobot(state, state.followMode)
      ? html`<p class="detail-notice" role="status">${this.#t("v4_follow_waiting", "Waiting for the robot's position…")}</p>` : nothing;
    const surface = showScene && this.#surfaceGeometryStatus !== "idle"
      ? chunkStatus(this.#surfaceGeometryStatus, this.localize, retry, {
        loading: { key: "v4_surface_loading", fallback: "Loading detailed map…" },
        failed: { key: "v4_surface_failed", fallback: "Showing a simplified map. Reload to try loading details again." },
      }) : nothing;
    const simplified = showScene && this.#rendererMode === "canvas2d"
      && (topView(state) !== "top" || state.appearance === "photo")
      ? html`<p class="detail-notice" role="status">${this.#t("v4_map_simplified_detail", "Showing a simplified map because full graphics support is unavailable.")}</p>` : nothing;
    const limited = showScene && this.#surfaceDetail
      ? html`<p class="detail-notice" role="status">${this.#surfaceDetail === "sampled"
        ? this.#t("v4_surface_sampled", "This map is missing some detail.")
        : this.#t("v4_surface_limited", "Showing less detail for smoother movement.")}</p>` : nothing;
    if ([layers, following, tools, waiting, simplified, surface, limited].every((part) => part === nothing)) return nothing;
    return html`<div class="renderer-status">${simplified}${surface}${limited}${layers}${following}${tools}${waiting}</div>`;
  }

  #legends() {
    const layers = this.#renderer?.layers;
    const state = this.state;
    const scene = state.resources.scene.value;
    const t = (key: string, fallback: string, placeholders?: NoticePlaceholders) => this.#t(key, fallback, placeholders);
    const inspected = this.#inspected;
    return layers?.mapLegends({ state, scene, spot: this.#wifiSpot, t,
      marked: layers.inspectMarker(state, inspected) !== null,
      inspect: inspected && scene ? layers.inspectPanel({ state, scene, inspected, t, localize: this.localize, dates: this.dates,
        intent: (intent) => this.#intent(intent),
        inspect: (next) => this.#inspect(next), close: () => this.#closeInspect() }) : nothing }) ?? nothing;
  }

  // Focus goes back to the map, since the card's buttons leave with it.
  #closeInspect(): void {
    this.#inspect(null);
    this.renderRoot.querySelector<HTMLElement>(".map-root")?.focus({ preventScroll: true });
  }

  #action(id: string): void {
    this.dispatchEvent(new CustomEvent(WORKSPACE_ACTION_EVENT, {
      detail: { id },
      bubbles: true,
      composed: true,
    }));
  }

  #toggleHelp(event: Event): void {
    event.stopPropagation();
    const control = event.currentTarget as HTMLElement;
    const launcher = this.renderRoot.querySelector<HTMLElement>("[data-map-menu]") ?? control;
    launcher.focus({ preventScroll: true });
    launcher.dispatchEvent(new CustomEvent(MAP_HELP_EVENT, { bubbles: true, composed: true }));
  }

  #controlToggled(event: Event): void {
    this.#mapOptionsOpen = (event.currentTarget as HTMLDetailsElement).open;
    if (this.#mapOptionsOpen) this.#mapControlPanels.request();
    this.requestUpdate();
  }

  #renderControlPanel(): TemplateResult {
    const controls = this.#mapControlPanels.value;
    if (controls) return controls({
      t: (key, fallback, placeholders) => this.#t(key, fallback, placeholders),
      intent: (intent) => this.#intent(intent),
      fit: () => this.#fit(),
      openHelp: (event) => this.#toggleHelp(event),
    });
    const status = this.#mapControlPanels.status;
    const retry = (event: Event) => this.retry ? this.retry(event) : window.location.reload();
    return html`<div class="map-controls-pending ms-surface ms-surface--overlay">
      ${chunkStatus(status === "idle" ? "loading" : status, this.localize, retry, {
        loading: { key: "v4_map_controls_loading", fallback: "Loading map controls…" },
        failed: { key: "v4_map_controls_failed", fallback: "Map controls didn't load. Reload the page to try again." },
      })}
    </div>`;
  }

  // Fit map exits Ride along without restoring the previous framing.
  #unfollow(): void {
    if (this.state.followMode === "off") return;
    this.#renderer?.cancelFollow(false);
    this.#intent({ type: "set-follow-mode", mode: "off", manual: true });
  }

  /** Turns or tilts the 3D map one step, from the floating toolbar or the View menu. */
  orbitBy(horizontal: number, vertical: number): void {
    this.#renderer?.orbitBy(horizontal, vertical);
  }

  // Reset view appears once the map is turned or tilted, its needle turning
  // with the map; no render runs while it moves.
  #syncTurn(camera: CameraState): void {
    const turn = cameraTurn(camera.yaw, camera.orthographic);
    // On an element of our own: the shell rewrites this host's style attribute.
    this.renderRoot.querySelector<HTMLElement>(".map-root")?.style.setProperty("--map-turn", `${-turn}rad`);
    const turned = Math.abs(turn) > .05 || !camera.orthographic && Math.abs(camera.pitch - 1.12) > .05;
    if (turned !== this.#turned) {
      this.#turned = turned;
      this.requestUpdate();
    }
  }

  // Reset view leaves once the map is fitted, so focus goes to the map.
  #reset(): void {
    this.#fit();
    this.renderRoot.querySelector<HTMLElement>(".map-root")?.focus({ preventScroll: true });
  }

  #fit(): void {
    this.#unfollow();
    this.#renderer?.fit();
    this.#intent({ type: "fit-map" });
  }

  #keyboard(event: KeyboardEvent): void {
    if (isNativeSelectControl(event)) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Escape") {
      event.preventDefault();
      const options = this.renderRoot.querySelector<HTMLDetailsElement>(".map-control[open]");
      if (options) {
        event.stopPropagation();
        options.open = false;
        options.querySelector("summary")?.focus({ preventScroll: true });
        return;
      }
      if (this.help !== null) {
        this.#toggleHelp(event);
        return;
      }
      if (this.#inspected) {
        this.#closeInspect();
        return;
      }
      this.#intent({ type: "dismiss-top-layer" });
      return;
    }
    // Enter on the map itself inspects what sits under the middle of the view.
    if (event.key === "Enter" && event.target === event.currentTarget && this.state.workflow !== "draw" && this.#showScene()) {
      const box = this.renderRoot.querySelector(".scene-window")?.getBoundingClientRect();
      if (box) this.#inspectAt(this.#renderer?.screenToMap(box.left + box.width / 2, box.top + box.height / 2) ?? null);
    }
  }

  rendererDiagnostics(): RendererDiagnostics | null {
    return this.#renderer?.diagnostics() ?? null;
  }

  zoomBy(factor: number): void {
    this.#renderer?.zoomAt(factor);
  }

  canvasIdentity(): { readonly scene: HTMLCanvasElement | null; readonly overlay: HTMLCanvasElement | null } {
    return {
      scene: this.renderRoot.querySelector<HTMLCanvasElement>(".scene-canvas"),
      overlay: this.renderRoot.querySelector<HTMLCanvasElement>(".overlay-canvas"),
    };
  }

  get rendererController(): RendererController | null { return this.#renderer; }

  // The Now bar and sheet explain recovery, a robot problem included. Keep a
  // retained scene unobstructed; a centered message is for an absent map.
  #message(showScene: boolean): string | null {
    const state = this.state;
    if (!state.host.connected && !showScene) return this.#t("v4_map_unavailable", "Map unavailable");
    if (state.host.robotCount === 0) return this.#t("v4_no_robot", "Your map will appear here");
    if (showScene) return null;
    if (state.dataMode === "history") {
      return state.map.available ? null : state.resources.scene.status === "loading"
        ? this.#t("v4_loading_saved_map", "Loading saved map")
        : this.#t("v4_saved_map_unavailable", "Saved map unavailable");
    }
    if (!state.host.robotConnected) return this.#t("v4_map_unavailable", "Map unavailable");
    if (state.coherence === "verifying" || state.coherence === "booting") return this.#t("v4_locating_map", "Locating the current map");
    if (!state.map.available) return state.resources.scene.status === "loading"
      ? this.#t("v4_loading_verified_map", "Loading the current map")
      : this.#t("v4_map_unavailable", "Map unavailable");
    return null;
  }

  #renderRail(showScene: boolean) {
    // A comparison preview is named by its Map A or Map B choice and has no tools.
    if (!showScene || this.comparisonMode) return nothing;
    const state = this.state;
    const view = topView(state);
    const saved = savedMapPosition(state);
    // View stores the household's choice even when a task temporarily forces
    // another camera. Without a scene there is nothing to fit, switch or inspect.
    // The steps float on Home and Full map; elsewhere a phone's map is a
    // preview and the View menu keeps them.
    const steps = view === "three" && (!this.narrow || state.fullMap || (state.workflow === "none" && !saved));
    const tools = state.optionalUiReady && (steps || this.#turned) ? this.#cameraTools : null;
    tools?.request();
    const showMapChoices = state.workflow !== "areaReview";
    // Ride along comes and goes with the robot's motion, so it renders before
    // Map options, which keeps its place at the edge under a finger or pointer.
    const followAvailable = state.followMode !== "off" || (canFollowRobot(state, "follow")
      && (state.activity === "cleaning" || Boolean(this.#renderer?.robotMoving)));
    return html`
      <div class="map-rail" data-map-control>
        ${saved ? html`
          <div class="ms-chip ms-surface--floating">
            <span class="ms-sr-only">${this.#t("v4_history_chip_label", "Saved map, read only, {date}, {position} of {count}", { date: { date: saved.date }, position: saved.position, count: saved.count })}</span>
            <span aria-hidden="true">${this.#t("v4_saved_map", "Saved map")} · ${this.#t("v4_saved_map_position", "{date} · {position} of {count}", { date: { date: saved.date }, position: saved.position, count: saved.count })}</span>
          </div>
        ` : nothing}
        <div class="map-context">
          <slot name="floor"></slot>
          ${!saved && state.workflow === "rooms" ? html`
            <div part="room-mode" class="choosing ms-cluster ms-surface ms-surface--floating" role="group" aria-label=${this.#t("v4_choosing_rooms", "Choosing rooms")}>
              <span class="ms-chip ms-chip--selected" aria-hidden="true">${this.#t("v4_choosing_rooms", "Choosing rooms")}</span>
              <button class="ms-btn" type="button" @click=${() => this.#intent({ type: "open-workflow", workflow: "none" })}>${this.#t("v4_action_done", "Done")}</button>
            </div>
          ` : nothing}
        </div>

        ${tools?.value?.({ t: (key, fallback) => this.#t(key, fallback), steps, turned: this.#turned,
          orbit: (horizontal, vertical) => this.orbitBy(horizontal, vertical), reset: () => this.#reset() }) ?? nothing}

        <div class="map-tools" role="group" aria-label=${this.#t("v4_map_tools", "Map tools")}>
          ${followAvailable ? html`<button class="ms-btn ms-surface ms-surface--floating" type="button" aria-pressed=${String(state.followMode !== "off")} data-follow-map @click=${() => this.#intent({ type: "set-follow-mode", mode: state.followMode !== "off" ? "off" : "follow" })}>${this.#t("v4_ride_along_short", "Ride along")}</button>` : nothing}
          ${showMapChoices ? html`<details name="map-controls" class="map-control ms-surface ms-surface--floating" ?open=${this.#mapOptionsOpen} @toggle=${(event: Event) => this.#controlToggled(event)}>
            <summary class="ms-btn ms-btn--icon" role="button" data-map-menu aria-expanded=${String(this.#mapOptionsOpen)} aria-label=${this.#t("v4_map_options", "Map options")} title=${this.#t("v4_map_options", "Map options")}>${icon(this.#mapOptionsOpen ? iconClose : iconMapOptions)}</summary>
            ${this.#mapOptionsOpen ? this.#renderControlPanel() : nothing}
          </details>` : nothing}
          ${!showMapChoices ? html`<button class="ms-btn ms-btn--icon ms-surface ms-surface--floating" type="button" aria-label=${this.#t("v4_map_controls_help", "Map controls")} aria-expanded=${String(Boolean(this.help))} aria-controls="navigation-help" @click=${this.#toggleHelp}>${icon(iconHelp)}</button>` : nothing}
        </div>

        ${this.help ?? nothing}
      </div>
    `;
  }

  #renderDock(showScene: boolean) {
    const state = this.state;
    if (!showScene) return nothing;
    if (state.workflow === "draw" && !this.narrow && this.#drawToolsReady() && this.renderDrawTools) {
      return html`
        <div class="map-dock ms-surface ms-surface--floating" data-map-control>
          ${this.renderDrawTools(state, {
            intent: (intent) => this.#intent(intent),
            openBrush: () => this.#intent({ type: "set-precision-open", value: !state.precisionOpen }),
            t: (key, fallback, placeholders) => this.#t(key, fallback, placeholders),
          }, "row")}
        </div>
      `;
    }
    return nothing;
  }

  #showScene(): boolean {
    const state = this.state;
    return state.host.robotCount > 0 && state.map.available
      && (canShowLiveMap(state) || state.dataMode === "history");
  }

  protected override render() {
    const state = this.state;
    const showScene = this.#showScene();
    const message = this.#message(showScene);
    // While the map is located or unavailable, the last map it showed stays
    // behind the message, dimmed and inert, but not after the last robot leaves.
    const retained = state.host.robotCount > 0 && !showScene && message !== null && state.resources.scene.value !== null;
    const showDraw = state.workflow === "draw" && showScene;
    const description = describeMap(state, this.localize);
    return html`
      <section
        class="map-root"
        tabindex=${showScene ? 0 : -1}
        aria-label=${this.#t("map_viewport_aria", "Interactive map")}
        aria-describedby=${showDraw ? (state.draw.tool === "outline" ? "zone-keyboard-help" : state.draw.tool === "pan" ? "keyboard-draw-pan-help" : "keyboard-draw-help") : nothing}
        aria-keyshortcuts=${showScene && (state.workflow === "none" || state.workflow === "runs") ? "Enter" : nothing}
        data-full-map=${String(state.fullMap)}
        data-workflow=${state.workflow}
        data-draw-tool=${state.draw.tool}
        data-narrow=${this.narrow ? "true" : nothing}
        @keydown=${this.#keyboard}
        @pointerdown=${this.#cancelSecondaryPointer}
      >
        ${this.#renderRail(showScene)}
        <slot name="scrim"></slot>

        <div
          class="scene-window"
          data-renderer-key="persistent-canvas-v4"
          ?hidden=${!showScene && !retained}
          ?inert=${retained}
          data-retained=${retained || nothing}
          role=${showDraw ? "group" : "img"}
          aria-label=${description}
        >
          ${showDraw ? html`<span class="keyboard-aim" aria-hidden="true"></span>` : nothing}
          <canvas class="scene-canvas"></canvas>
          <canvas class="overlay-canvas"></canvas>
          ${showDraw && this.#drawToolsReady() ? this.outlineEditor?.render() ?? nothing : nothing}
        </div>

        ${showDraw ? html`
          ${this.recipes ?? nothing}
          ${this.outlineEditor?.renderScale() ?? nothing}
        ` : nothing}

        ${this.#renderDock(showScene)}
        ${showScene ? this.#legends() : nothing}

        ${message ? html`
          <div part="missing-map" class="map-message ms-surface ms-surface--floating"><strong part="map-message-text">${message}</strong></div>
        ` : nothing}
        ${this.#rendererStatus(showScene)}
        <div class="ms-sr-only" aria-live="polite" aria-atomic="true">
          ${description}${state.workflow === "rooms" ? ` ${this.#t("v4_choosing_rooms", "Choosing rooms")}` : ""}
        </div>
      </section>
    `;
  }
}

if (!customElements.get(MAP_CANVAS_TAG)) {
  customElements.define(MAP_CANVAS_TAG, MaticMapCanvasV4);
}
