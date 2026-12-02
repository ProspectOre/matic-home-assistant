import { LitElement, adoptStyles, css, html, nothing } from "lit";
import { controls } from "./controls";
import type { renderDrawTools } from "./draw-tools";
import { icon, iconDone, iconOrbitLeft, iconOrbitRight, iconTiltDown, iconTiltUp } from "./icons";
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
import type { MapPoint } from "./renderer-camera";
import type { Inspected } from "./map-inspect";
import { layersNeeded, trailVisible } from "./renderer-overlays";
import {
  canFollowRobot,
  canShowExactPose,
  canShowLiveMap,
  forcesTop,
  initialWorkspaceState,
  mapScale,
  savedMapPosition,
} from "./state";
import { translate } from "./localize";
import { chunkStatus } from "./lazy-chunk";

export const WORKSPACE_INTENT_EVENT = "matic-workspace-intent";
export const WORKSPACE_ACTION_EVENT = "matic-workspace-action";
/** The "?" press, and Escape while help shows: the shell owns the popover. */
const MAP_HELP_EVENT = "matic-map-help";
/** The map canvas asks its panel for the robot's motion with this event. */
export const POSE_MOTION_EVENT = "matic-pose-motion";
export type PoseMotionRequest = CustomEvent<(motion: PoseMotion) => void>;

const NAVIGATION_HELP_ID = "navigation-help";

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
  if (!canShowLiveMap(state)) return t("v4_private_map_unavailable", "The current private map is not available.");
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

  static override styles = [tokens, base, controls, css`
    :host {
      display: block;
      min-width: 0;
      min-height: 0;
      block-size: 100%;
      color: var(--ms-text);
    }


    button, input { font: inherit; }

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
      container-type: inline-size;
    }

    .map-root.navigating { cursor: grabbing; }

    /* An outline on .map-root repaints the whole page layer on every canvas
       frame; a positioned overlay keeps the ring out of the frame path. */
    .map-root:focus-visible::after {
      content: "";
      position: absolute;
      inset: 0;
      z-index: 5;
      border: 3px solid var(--ms-resolved-indicator, var(--ms-accent));
      pointer-events: none;
    }

    /* Navigation has stable corners; only orbit controls follow the sheet. */
    .map-rail { --row: calc(44px + 2 * var(--ms-space-2)); position: absolute; inset: 0.75rem; inset-inline: max(0.75rem, var(--ms-safe-left)) max(0.75rem, var(--ms-safe-right)); z-index: 4; pointer-events: none; }
    .map-rail > * { pointer-events: auto; }
    slot[name="scrim"] { display: contents; pointer-events: none; }
    ::slotted(.sheet-scrim) { pointer-events: auto; }
    .map-context { position: absolute; inset-block-start: 0; inset-inline-start: 0; display: flex; gap: var(--ms-space-2); align-items: center; max-inline-size: calc(100% - 60px); }
    ::slotted(select) { min-inline-size: 0; }
    .map-tools { position: absolute; inset-block-start: 0; inset-inline-end: 0; display: flex; flex-direction: row; align-items: start; gap: var(--ms-space-1); }
    .map-control { position: relative; }
    .map-control > summary { list-style: none; cursor: pointer; }
    .map-control > summary::-webkit-details-marker { display: none; }
    .map-control-panel { position: absolute; inset-block-start: calc(100% + var(--ms-space-1)); inset-inline-end: 0; z-index: 18; display: grid; gap: var(--ms-space-1); min-inline-size: 13rem; max-inline-size: min(20rem, calc(100vw - 1.5rem)); max-block-size: min(60dvh, 32rem); overflow: auto; padding: var(--ms-space-2); }
    .map-control-panel .ms-row { justify-content: space-between; text-align: start; }
    .map-control-panel [role="group"] { display: grid; gap: var(--ms-space-1); }
    .map-control-panel .layer-note { display: block; color: var(--ms-text-quiet); font: var(--ms-t-meta); }
    .map-control-panel .layer-swatch { display: inline-block; inline-size: 1rem; block-size: .5rem; margin-inline-end: .4rem; border: 1px solid currentColor; vertical-align: middle; }
    .map-control-panel .layer-swatch[data-kind="trail"] { border: 0; border-radius: 1rem; background: linear-gradient(90deg, #8b5cf6, #22c55e, #f97316); }
    .map-control-panel .layer-swatch[data-kind="wifi"] { background: linear-gradient(90deg, #2563eb, #facc15, #dc2626); }
    .map-control-panel .layer-swatch[data-kind="carpet"] { background: #9a6b3e; }
    .map-control-panel .layer-swatch[data-kind="zones"] { border-style: dashed; }
    .map-control-panel .layer-swatch[data-kind="labels"] { border: 0; inline-size: auto; block-size: auto; font-weight: var(--ms-w-medium); }
    .map-control-panel .layer-swatch[data-kind="labels"]::after { content: "Aa"; }
    .camera-steps { position: absolute; inset-block-end: var(--map-sheet-offset, 0px); inset-inline-end: 0; }
    .map-root:has(.ms-chip--selected) .camera-steps { inset-block-end: calc(var(--map-sheet-offset, 0px) + 4rem); }
    :host([narrow]) .map-context { max-inline-size: calc(100% - 52px); gap: var(--ms-space-1); }
    :host([narrow]) .map-tools { gap: 2px; }
    :host([narrow]) .map-tools > .ms-btn, :host([narrow]) .map-control > summary { padding-inline: var(--ms-space-1); }
    :host([data-short]) .camera-steps { display: none; }


    .map-dock, .map-scale, .map-message { position: absolute; z-index: 4; }
    /* Both status chips sit below the first row of controls. */
    .map-rail > .ms-chip, .choosing { position: absolute; inset-block-start: var(--row); inset-inline: 0; margin-inline: auto; inline-size: fit-content; max-inline-size: 100%; white-space: nowrap; }
    .map-rail > .ms-chip { pointer-events: none; }
    .map-rail > .ms-chip > span { overflow: hidden; text-overflow: ellipsis; }
    .map-rail:has(> .ms-chip) .map-tools { inset-block-start: var(--row); }
    /* Centred in the row beside the map tools' column (44px, its padding and the gap). */
    .choosing { inset-inline-end: calc(44px + 2 * var(--ms-space-1) + var(--ms-space-2)); align-items: center; }
    @media (any-pointer: coarse) { .choosing .ms-btn { min-inline-size: var(--ms-control); min-block-size: var(--ms-control); } }

    .map-dock {
      inset-inline: 0;
      inset-block-end: calc(0.75rem + var(--map-sheet-offset, 0px));
      margin-inline: auto;
      inline-size: fit-content;
      max-inline-size: calc(100% - 1rem);
    }


    .scene-window {
      position: absolute;
      inset: 0;
      inset-block-end: var(--map-sheet-offset, 0px);
      overflow: hidden;
    }

    .scene-window[hidden] { display: none; }

    .scene-canvas,
    .overlay-canvas {
      position: absolute;
      inset: 0;
      inline-size: 100%;
      block-size: 100%;
    }

    .scene-canvas { z-index: 0; }
    .overlay-canvas { z-index: 1; pointer-events: none; }

    .map-scale {
      inset-inline-start: max(0.9rem, var(--ms-safe-left));
      inset-block-end: calc(5.2rem + var(--map-sheet-offset, 0px));
      display: grid;
      justify-items: start;
      gap: 0.25rem;
      border: 0;
      background: transparent;
      box-shadow: none;
      color: var(--ms-text-quiet);
      font-size: 0.7rem;
      font-weight: var(--ms-w-medium);
    }

    .scale-line {
      inline-size: var(--scale-width);
      block-size: 0.42rem;
      border-inline: 2px solid currentColor;
      border-block-end: 2px solid currentColor;
    }

    .map-message {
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
    .renderer-status .problem .ms-btn { justify-self: start; text-decoration: none; }


/* The rail shows icons with tooltips; the labels stay for screen readers (.ms-sr-only). */
@container (max-width: 29rem) {
.map-tools button { padding-inline: 0; inline-size: var(--ms-control); }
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
  cameraChanged?: (camera: CameraState, zoom: number) => void;
  help: TemplateResult | typeof nothing | null = null;
  recipes: TemplateResult | null = null;
  scheme: ColorScheme = "";
  #renderer: RendererController | null = null;
  #viewMenuOpen = false;
  #layersMenuOpen = false;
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
      onViewport: () => { this.outlineEditor?.cancel(); this.requestUpdate(); },
      onMotionChange: () => this.requestUpdate(),
      onCamera: (camera, zoomPercent, origin) => {
        this.cameraChanged?.(camera, zoomPercent / 100);
        if (this.comparisonMode) return;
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
      onCameraGesture: () => this.#unfollow(),
      onTap: (point) => {
        if (this.state.workflow === "photos" && this.state.photoMarks?.draft) {
          this.#intent({ type: "place-viewpoint", point });
          return;
        }
        if (this.state.wifiSignal) this.#wifiSpot = point;
        this.#inspectAt(point);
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
    if (point) this.#inspect({ kind: "trail", point });
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (!this.state.wifiSignal) this.#wifiSpot = null;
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
    this.#inspect(point && renderer?.layers && scene
      ? renderer.layers.inspectAt(this.state, scene, point, (at) => renderer.mapToScreen(at)) : null);
  }

  #inspect(inspected: Inspected | null): void {
    this.#inspected = inspected;
    this.#renderer?.setInspectMarker(this.#renderer.layers?.inspectMarker(this.state, inspected) ?? null);
    this.requestUpdate();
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
        failed: { key: "v4_renderer_layers_failed", fallback: "Some map details or room names aren't available, so they aren't shown. Reload the page to try again." },
      }) : nothing;
    const following = state.followMode !== "off" && this.#cameraFollowStatus !== "idle"
      ? chunkStatus(this.#cameraFollowStatus, this.localize, retry, {
        loading: { key: "v4_camera_follow_loading", fallback: "Starting robot tracking…" },
        failed: { key: "v4_camera_follow_failed", fallback: "Robot tracking didn't start, so the camera isn't following. Reload the page, then turn tracking on again." },
      }) : nothing;
    // The store keeps following on through a pose gap; say why the camera holds still.
    const waiting = state.followMode !== "off" && !canFollowRobot(state, state.followMode)
      ? html`<p class="detail-notice" role="status">${this.#t("v4_follow_waiting", "Waiting for the robot's position…")}</p>` : nothing;
    const surface = showScene && this.#surfaceGeometryStatus !== "idle"
      ? chunkStatus(this.#surfaceGeometryStatus, this.localize, retry, {
        loading: { key: "v4_surface_loading", fallback: "Loading detailed map…" },
        failed: { key: "v4_surface_failed", fallback: "Detailed map isn't available, so you're seeing a simplified map. Reload the page to try again." },
      }) : nothing;
    const simplified = showScene && this.#rendererMode === "canvas2d"
      && (topView(state) !== "top" || state.appearance === "photo")
      ? html`<p class="detail-notice" role="status">${this.#t("v4_map_simplified_detail", "Showing a simplified map because full graphics support is unavailable.")}</p>` : nothing;
    const limited = showScene && this.#surfaceDetail
      ? html`<p class="detail-notice" role="status">${this.#surfaceDetail === "sampled"
        ? this.#t("v4_surface_sampled", "This map is missing some detail.")
        : this.#t("v4_surface_limited", "Showing less detail for smoother movement.")}</p>` : nothing;
    if ([layers, following, waiting, simplified, surface, limited].every((part) => part === nothing)) return nothing;
    return html`<div class="renderer-status">${simplified}${surface}${limited}${layers}${following}${waiting}</div>`;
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
    const control = event.currentTarget as HTMLElement;
    const details = control.closest("details");
    const launcher = details?.querySelector<HTMLElement>("summary") ?? control;
    if (details) details.open = false;
    launcher.focus({ preventScroll: true });
    launcher.dispatchEvent(new CustomEvent(MAP_HELP_EVENT, { bubbles: true, composed: true }));
  }

  #controlKeyDown(event: KeyboardEvent): void {
    if (event.key !== "Escape") return;
    const details = (event.currentTarget as HTMLElement).closest("details");
    if (!details?.open) return;
    event.preventDefault();
    event.stopPropagation();
    details.open = false;
    details.querySelector<HTMLElement>("summary")?.focus({ preventScroll: true });
  }

  #viewMenuToggled(event: Event): void {
    this.#viewMenuOpen = (event.currentTarget as HTMLDetailsElement).open;
    this.requestUpdate();
  }

  #layersMenuToggled(event: Event): void {
    this.#layersMenuOpen = (event.currentTarget as HTMLDetailsElement).open;
    this.requestUpdate();
  }

  // Moving the map by hand, from a gesture or a map control, ends Follow the robot.
  #unfollow(): void {
    if (this.state.followMode === "off") return;
    this.#renderer?.cancelFollow(false);
    this.#intent({ type: "set-follow-mode", mode: "off" });
  }

  #orbit(horizontal: number, vertical: number): void {
    this.#unfollow();
    this.#renderer?.orbitBy(horizontal, vertical);
  }

  #keyboard(event: KeyboardEvent): void {
    if (isNativeSelectControl(event)) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Escape") {
      event.preventDefault();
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
    if (event.key === "Enter" && event.target === event.currentTarget && this.state.workflow !== "draw") {
      const box = this.renderRoot.querySelector(".scene-window")?.getBoundingClientRect();
      if (box) this.#inspectAt(this.#renderer?.screenToMap(box.left + box.width / 2, box.top + box.height / 2) ?? null);
    }
  }

  rendererDiagnostics(): RendererDiagnostics | null {
    return this.#renderer?.diagnostics() ?? null;
  }

  zoomBy(factor: number): void {
    this.#unfollow();
    this.#renderer?.zoomAt(factor);
  }

  canvasIdentity(): { readonly scene: HTMLCanvasElement | null; readonly overlay: HTMLCanvasElement | null } {
    return {
      scene: this.renderRoot.querySelector<HTMLCanvasElement>(".scene-canvas"),
      overlay: this.renderRoot.querySelector<HTMLCanvasElement>(".overlay-canvas"),
    };
  }

  get rendererController(): RendererController | null { return this.#renderer; }

  // The Now bar and sheet explain recovery. Keep a retained scene
  // unobstructed; a centered message is for an absent map or a blocking problem.
  #message(showScene: boolean): string | null {
    const state = this.state;
    if (!state.host.connected && !showScene) return this.#t("v4_reconnecting", "Reconnecting");
    if (!state.host.administrator) return this.#t("v4_admin_required", "Administrator access required");
    if (state.host.robotCount === 0) return this.#t("v4_no_robot", "No robot available");
    if (showScene && state.activity !== "problem") return null;
    if (state.dataMode === "history") {
      return state.map.available ? null : state.resources.scene.status === "loading"
        ? this.#t("v4_loading_saved_map", "Loading saved map")
        : this.#t("v4_saved_map_unavailable", "Saved map unavailable");
    }
    if (!state.host.robotConnected) return this.#t("v4_robot_offline", "Robot offline");
    if (state.coherence === "verifying" || state.coherence === "booting") return this.#t("v4_locating_map", "Locating the current map");
    if (!state.map.available) return state.resources.scene.status === "loading"
      ? this.#t("v4_loading_verified_map", "Loading the current map")
      : this.#t("v4_map_unavailable", "Map unavailable");
    if (state.activity === "problem") return this.#t("v4_robot_attention", "Robot needs attention");
    return null;
  }

  #renderRail(showScene: boolean) {
    if (!showScene) return nothing;
    const state = this.state;
    const taskView = forcesTop(state);
    const view = topView(state);
    const saved = savedMapPosition(state);
    // View stores the household's choice even when a task temporarily forces
    // another camera. Without a scene there is nothing to fit, switch or inspect.
    const showView = !this.comparisonMode;
    const showCamera = showView && view === "three";
    const followAvailable = showView && canFollowRobot(state, "follow")
      && Boolean(this.#renderer?.robotMoving);
    const camera = this.#renderer?.camera;
    const rotated = Boolean(camera && !camera.orthographic
      && Math.abs(Math.atan2(Math.sin(camera.yaw + Math.PI / 4), Math.cos(camera.yaw + Math.PI / 4))) > 0.025);
    const check = (active: boolean) => html`<span class="ms-switch" aria-hidden="true" aria-checked=${String(active)}></span>`;
    const layerRow = (name: string, label: string, active: boolean, swatch: string, action: () => void, note?: string) => html`
      <button class="ms-row ms-row--menu" type="button" aria-pressed=${String(active)} data-layer-control=${name} @click=${action}>
        <span><span class="layer-swatch" data-kind=${swatch}></span>${label}${note ? html`<small class="layer-note">${note}</small>` : nothing}</span>${check(active)}
      </button>`;

    return html`
      <div class="map-rail" data-map-control>
        ${saved ? html`
          <div class="ms-chip ms-surface--floating">
            <span class="ms-sr-only">${this.#t("v4_history_chip_label", "Saved map, read only, {date}, {position} of {count}", { date: { date: saved.date }, position: saved.position, count: saved.count })}</span>
            <span aria-hidden="true">${this.#t("v4_saved_map", "Saved map")} · ${this.#t("v4_saved_map_position", "{date} · {position} of {count}", { date: { date: saved.date }, position: saved.position, count: saved.count })}</span>
          </div>
        ` : state.workflow === "rooms" ? html`
          <div class="choosing ms-cluster ms-surface ms-surface--floating" role="group" aria-label=${this.#t("v4_choosing_rooms", "Choosing rooms")}>
            <span class="ms-chip ms-chip--selected" aria-hidden="true">${this.#t("v4_choosing_rooms", "Choosing rooms")}</span>
            <button class="ms-btn ms-btn--sm" type="button" @click=${() => this.#intent({ type: "open-workflow", workflow: "none" })}>${this.#t("v4_action_done", "Done")}</button>
          </div>
        ` : nothing}
        <div class="map-context"><slot name="floor"></slot></div>

        ${showCamera ? html`
          <div class="camera-steps ms-cluster ms-surface ms-surface--floating" role="toolbar" aria-orientation="horizontal" aria-label=${this.#t("map_camera_controls", "Map camera controls")}>
            <button class="ms-btn ms-btn--icon" type="button" aria-label=${this.#t("map_rotate_left", "Rotate left")} aria-keyshortcuts="[" @click=${() => this.#orbit(-52, 0)}>${icon(iconOrbitLeft)}</button>
            <button class="ms-btn ms-btn--icon" type="button" aria-label=${this.#t("map_tilt_down", "Lower viewing angle")} aria-keyshortcuts="PageDown" @click=${() => this.#orbit(0, 30)}>${icon(iconTiltDown)}</button>
            <button class="ms-btn ms-btn--icon" type="button" aria-label=${this.#t("map_tilt_up", "Raise viewing angle")} aria-keyshortcuts="PageUp" @click=${() => this.#orbit(0, -30)}>${icon(iconTiltUp)}</button>
            <button class="ms-btn ms-btn--icon" type="button" aria-label=${this.#t("map_rotate_right", "Rotate right")} aria-keyshortcuts="]" @click=${() => this.#orbit(52, 0)}>${icon(iconOrbitRight)}</button>
          </div>
        ` : nothing}

        <div ?hidden=${this.comparisonMode} class="map-tools" role="group" aria-label=${this.#t("v4_map_tools", "Map controls")}>
          <details class="map-control ms-surface ms-surface--floating" ?open=${this.#viewMenuOpen} @toggle=${this.#viewMenuToggled} @keydown=${this.#controlKeyDown}>
            <summary class="ms-btn" role="button" aria-expanded=${String(this.#viewMenuOpen)} aria-label=${this.#t("v4_view_button", "View")}>${this.#t("v4_view_button", "View")}</summary>
            <div class="map-control-panel ms-surface ms-surface--overlay" role="group" aria-label=${this.#t("map_view_label", "Map view")}>
              <button class="ms-row ms-row--menu" type="button" aria-pressed=${String(state.view === "three")} @click=${(event: Event) => {
                this.#intent({ type: "set-view", view: "three" });
                (event.currentTarget as HTMLElement).closest("details")!.open = false;
              }}>${state.workflow === "rooms" && taskView ? this.#t("v4_task_view_2d", "3D view · choose rooms in 2D") : this.#t("map_view_3d", "3D")}${state.view === "three" ? icon(iconDone) : nothing}</button>
              <button class="ms-row ms-row--menu" type="button" aria-pressed=${String(state.view === "top" && state.appearance === "photo")} @click=${(event: Event) => {
                this.#intent({ type: "set-view", view: "top" });
                this.#intent({ type: "set-appearance", appearance: "photo" });
                (event.currentTarget as HTMLElement).closest("details")!.open = false;
              }}>${this.#t("v4_view_2d_photo", "2D photo")}${state.view === "top" && state.appearance === "photo" ? icon(iconDone) : nothing}</button>
              <button class="ms-row ms-row--menu" type="button" aria-pressed=${String(state.view === "top" && state.appearance === "rooms")} @click=${(event: Event) => {
                this.#intent({ type: "set-view", view: "top" });
                this.#intent({ type: "set-appearance", appearance: "rooms" });
                (event.currentTarget as HTMLElement).closest("details")!.open = false;
              }}>${this.#t("v4_view_2d_rooms", "2D rooms")}${state.view === "top" && state.appearance === "rooms" ? icon(iconDone) : nothing}</button>
              <button class="ms-row ms-row--menu" type="button" @click=${(event: Event) => {
                this.#unfollow(); this.#renderer?.fit(); this.#intent({ type: "fit-map" });
                (event.currentTarget as HTMLElement).closest("details")!.open = false;
              }}>${this.#t("v4_fit_map", "Fit map")}</button>
              <button class="ms-row ms-row--menu" type="button" aria-expanded=${this.help !== null} aria-controls=${NAVIGATION_HELP_ID} @click=${(event: Event) => {
                this.#toggleHelp(event);
                (event.currentTarget as HTMLElement).closest("details")!.open = false;
              }}>${this.#t("v4_map_controls_help", "Map controls")}</button>
              ${state.dataMode === "live" ? html`<button class="ms-row ms-row--menu" type="button" aria-pressed=${String(state.followMode === "ride")} aria-disabled=${String(!canFollowRobot(state, "ride") && state.followMode !== "ride")} data-ride-along @click=${(event: Event) => {
                this.#intent({ type: "set-follow-mode", mode: state.followMode === "ride" ? "off" : "ride" });
                (event.currentTarget as HTMLElement).closest("details")!.open = false;
              }}>${this.#t("v4_ride_along", "Ride along in 3D")}${state.followMode === "ride" ? icon(iconDone) : nothing}</button>` : nothing}
            </div>
          </details>
          <details class="map-control ms-surface ms-surface--floating" ?open=${this.#layersMenuOpen} @toggle=${this.#layersMenuToggled} @keydown=${this.#controlKeyDown}>
            <summary class="ms-btn" role="button" data-layer-menu aria-expanded=${String(this.#layersMenuOpen)} aria-label=${this.#t("v4_layers_button", "Layers")}>${this.#t("v4_layers_button", "Layers")}</summary>
            <div class="map-control-panel ms-surface ms-surface--overlay" role="group" aria-label=${this.#t("v4_layers_button", "Layers")}>
              ${state.dataMode === "live" ? layerRow("trail", this.#t("v4_robot_trail", "Trail"), state.trail?.id === "live", "trail", () => this.#intent({ type: "show-trail", trail: state.trail?.id === "live" ? null : "live" })) : nothing}
              ${state.resources.entry?.wifiHeatmapUrl ? layerRow("wifi", this.#t("v4_wifi_signal", "Wi-Fi signal"), Boolean(state.wifiSignal), "wifi", () => this.#intent({ type: "toggle-wifi-signal" }), this.#t("v4_wifi_samples_note", "The robot measures Wi-Fi while cleaning. Color shows surveyed cells.")) : nothing}
              ${state.resources.entry?.floorTypesUrl ? layerRow("floor-types", this.#t("v4_floor_types", "Carpet and vents"), Boolean(state.floorTypes), "carpet", () => this.#intent({ type: "toggle-floor-types" }), this.#t("v4_floor_types_legend", "Brown is carpet, blue is a vent")) : nothing}
              ${state.dataMode === "live" && state.selection.floorId === "current" ? layerRow("zones", this.#t("v4_no_go_zones", "No-go zones"), state.zonesVisible, "zones", () => this.#intent({ type: "toggle-zones" }), this.#t("v4_key_no_go", "Shaded outline")) : nothing}
              ${layerRow("labels", this.#t("v4_room_names", "Room names"), state.labelsVisible, "labels", () => this.#intent({ type: "toggle-labels" }), this.#t("v4_layer_room_names_note", "Names shown on the map"))}
            </div>
          </details>
          ${followAvailable ? html`<button class="ms-btn ms-surface ms-surface--floating" type="button" aria-pressed=${String(state.followMode !== "off")} data-follow-map @click=${() => this.#intent({ type: "set-follow-mode", mode: state.followMode === "follow" ? "off" : "follow" })}>${state.followMode === "ride" ? this.#t("v4_ride_along", "Ride along") : state.followMode === "follow" ? this.#t("v4_following", "Following") : this.#t("v4_follow_robot", "Follow")}</button>` : nothing}
          ${rotated ? html`<button class="ms-btn ms-surface ms-surface--floating" type="button" aria-label=${this.#t("v4_compass_reset", "Reset compass to north")} data-compass-reset @click=${() => this.#renderer?.setCamera({ ...this.#renderer.camera, yaw: -Math.PI / 4 })}>${this.#t("v4_compass", "North")}</button>` : nothing}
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

  protected override render() {
    const state = this.state;
    const scale = mapScale(this.#renderer?.diagnostics().topPixelsPerMeter ?? 0);
    const showScene = state.map.available && (canShowLiveMap(state) || state.dataMode === "history");
    const message = this.#message(showScene);
    const showDraw = state.workflow === "draw" && showScene;
    const description = describeMap(state, this.localize);
    return html`
      <section
        class="map-root"
        tabindex="0"
        aria-label=${this.#t("map_viewport_aria", "Interactive Matic 3D map")}
        aria-describedby=${showDraw ? (state.draw.tool === "outline" ? "zone-keyboard-help" : state.draw.tool === "pan" ? "keyboard-draw-pan-help" : "keyboard-draw-help") : nothing}
        aria-keyshortcuts=${state.workflow === "none" || state.workflow === "runs" ? "Enter" : nothing}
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
          ?hidden=${!showScene}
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
          ${scale ? html`<div class="map-scale" role="img" aria-label=${this.#t("v4_map_scale", "Scale {distance}", { distance: scale.label })}>
            <span class="scale-line" style=${`--scale-width:${scale.pixels}px`}></span>
            <span>${scale.label}</span>
          </div>` : nothing}
        ` : nothing}

        ${this.#renderDock(showScene)}
        ${showScene ? this.#legends() : nothing}

        ${message ? html`
          <div class="map-message ms-surface ms-surface--floating"><strong>${message}</strong></div>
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
