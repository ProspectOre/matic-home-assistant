import { html, nothing, svg, type TemplateResult } from "lit";
import { mdiArrowDown, mdiArrowUp, mdiRotateLeft, mdiRotateRight } from "@mdi/js";
import type { MapView, WorkspaceIntent } from "./contracts";
import { icon } from "./icons";
import { WORKSPACE_INTENT_EVENT, type MaticMapCanvasV4 } from "./map-canvas";
import type { CameraState } from "./renderer-camera";
import { forcesTop, topView } from "./state";

type Translate = (key: string, fallback: string) => string;

/** The 3D angle Fit map uses (renderer-camera.ts). */
const LEVEL_PITCH = 1.12;
const NEAR = 0.01;
const MOTION_MS = 220;

/** The camera steps in Map options, for anyone who can't twist or right-drag: as the [ ] PageUp and PageDown keys. */
export const cameraSteps = (t: Translate, orbit: (horizontal: number, vertical: number) => void, view: MapView) => ([
  [t("v4_camera_turn", "Turn"), [
    [t("map_rotate_left", "Rotate left"), "[", mdiRotateLeft, -52, 0],
    [t("map_rotate_right", "Rotate right"), "]", mdiRotateRight, 52, 0],
  ]],
  ...(view === "three" ? [[t("v4_camera_tilt", "Tilt"), [
    [t("map_tilt_down", "Lower viewing angle"), "PageDown", mdiArrowDown, 0, 30],
    [t("map_tilt_up", "Raise viewing angle"), "PageUp", mdiArrowUp, 0, -30],
  ]] as const] : []),
] as const).map(([name, steps]) => {
  const [first, second] = steps.map(([label, shortcut, glyph, horizontal, vertical]) => html`<button
    class="ms-btn ms-btn--icon step" type="button" aria-label=${label} title=${label} aria-keyshortcuts=${shortcut}
    @click=${() => orbit(horizontal, vertical)}>${icon(glyph)}</button>`);
  return html`<span class="step-pair">${first}<span aria-hidden="true">${name}</span>${second}</span>`;
});

const isTurned = ({ yaw }: CameraState): boolean => Math.abs(yaw) > NEAR;
const isTilted = ({ pitch, orthographic }: CameraState): boolean =>
  !orthographic && Math.abs(pitch - LEVEL_PITCH) > NEAR;

const styles = html`<style>
  .map-rail > .camera-slot {
    --step: calc(var(--ms-control) + var(--ms-space-2) + 2px);
    position: absolute;
    inset-block: var(--camera-row, var(--step)) var(--map-sheet-offset, 0px);
    inset-inline-end: 0;
    inline-size: calc(var(--ms-control) + 2px);
    container: camera / size;
    pointer-events: none;
  }
  .camera-tools-float { display: grid; gap: var(--ms-space-2); pointer-events: auto; }
  /* Never leave part of a button poking out from under the sheet. Map
     options keeps the view presets and rotation controls at every height. */
  @container camera (height < clamp(46px, 2.75rem + 2px, 58px)) { .camera-tools-float { display: none; } }
  @container camera (height < calc(2 * clamp(46px, 2.75rem + 2px, 58px) + .5rem)) {
    .camera-tools-float > :nth-child(2) { display: none; }
  }
  .map-rail { --ms-control: clamp(44px, 2.75rem, 56px); }
  @container (max-height: 36rem) {
    .map-root .map-rail { inset-block-start: max(8px, var(--ms-map-top, 0px)); inset-block-end: 8px; }
    .map-rail ::slotted(select) { min-block-size: var(--ms-control); }
  }
  .camera-tools-float .ms-btn { font: var(--ms-t-meta); font-weight: var(--ms-w-medium); color: var(--ms-text); }
  .camera-tools-float .ms-btn[aria-disabled="true"] { border-color: transparent; }
  .compass { inline-size: 1.875rem; block-size: 1.875rem; }
  .compass circle { fill: none; stroke: var(--ms-line); stroke-width: 1.5; }
  .compass .up { fill: var(--ms-resolved-indicator, var(--ms-accent)); }
  .compass .down { fill: none; stroke: var(--ms-text-quiet); }
  :host([data-sheet-full]) .camera-tools-float { display: none; }
  /* Messages and help keep to the side of the buttons. */
  .map-rail:has(> .camera-slot) ~ .renderer-status { inset-inline-end: calc(1.5rem + var(--ms-control)); }
  .map-rail:has(> .camera-slot) > .navigation-help { inset-inline-end: calc(var(--ms-control) + var(--ms-space-2)); max-inline-size: calc(100% - var(--ms-control) - var(--ms-space-2)); }
  @container (max-width: 36rem) { .map-rail:has(> .ms-chip) > .camera-slot { --camera-row: calc(2 * var(--step)); } }
  /* Large text puts Ride along under Map options. */
  @container (max-width: 20rem) { .map-rail:has([data-follow-map]) > .camera-slot { --camera-row: calc(2 * var(--step)); } }
  @media (forced-colors: active) {
    .compass { forced-color-adjust: none; }
    .compass .up { fill: Highlight; }
    .compass .down { stroke: CanvasText; }
    .compass circle { stroke: CanvasText; }
  }
</style>`;

/**
 * The compass and the 2D/3D button under Map options. The compass only
 * straightens: it undoes a turn and, in 3D, a tilt, and keeps the view, place
 * and zoom. The other button only changes the view, and keeps the turn.
 */
export const cameraTools = (canvas: MaticMapCanvasV4): (t: Translate) => TemplateResult | typeof nothing => {
  let drawn: CameraState | null = null;
  const camera = (): CameraState | null => canvas.rendererController?.camera ?? null;
  // A follow frame reports its camera without writing it to the store.
  // A stationary robot therefore needs no animation loop for the compass.
  canvas.syncCompass = () => {
    const current = camera();
    if (current && (drawn?.yaw !== current.yaw || drawn.pitch !== current.pitch)) canvas.requestUpdate();
  };

  // WebKit can leave a clicked button unfocused. Keep keyboard navigation
  // on that control, or on the map if straightening will hide the compass.
  const focusAfterPress = (event: Event, stays = true): void => {
    const target = stays ? event.currentTarget as HTMLButtonElement : canvas.shadowRoot?.querySelector<HTMLElement>(".map-root");
    target?.focus({ preventScroll: true });
  };

  const straighten = (event: Event, stays: boolean): void => {
    const renderer = canvas.rendererController;
    if (!renderer) return;
    focusAfterPress(event, stays);
    const from = renderer.camera;
    // Ride along moves the camera on every frame, so there the map cuts.
    const still = canvas.state.followMode !== "off" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let last = from;
    let start: number | null = null;
    const step = (now: number): void => {
      const current = renderer.camera;
      // A finger, a key or a new view takes over.
      if (canvas.rendererController !== renderer || current.orthographic !== from.orthographic
        || Math.abs(current.yaw - last.yaw) > 1e-6 || Math.abs(current.pitch - last.pitch) > 1e-6) return;
      start ??= now;
      const progress = still ? 1 : Math.min(1, (now - start) / MOTION_MS);
      const left = (1 - progress) ** 3;
      renderer.setCamera({
        ...current,
        yaw: from.yaw * left,
        pitch: from.orthographic ? from.pitch : LEVEL_PITCH + (from.pitch - LEVEL_PITCH) * left,
      });
      last = renderer.camera;
      if (progress < 1) requestAnimationFrame(step);
    };
    if (still) step(0);
    else requestAnimationFrame(step);
  };

  const switchView = (event: Event, view: MapView): void => {
    focusAfterPress(event);
    canvas.dispatchEvent(new CustomEvent<WorkspaceIntent>(WORKSPACE_INTENT_EVENT, {
      detail: { type: "set-view", view }, bubbles: true, composed: true,
    }));
  };

  return (t) => {
    const { state } = canvas;
    const current = camera();
    drawn = current;
    if (!current) return nothing;
    const turned = isTurned(current);
    // A phone's map beside a task is a small preview, and a drawing needs the
    // room: there the compass shows only while there is a turn to undo.
    const roomy = !forcesTop(state) && (!canvas.narrow || state.fullMap
      || (state.workflow === "none" && state.dataMode !== "history"));
    if (!roomy && !turned) return styles;
    const straight = !turned && !isTilted(current);
    const straightenLabel = t("v4_straighten_map", "Straighten map");
    const next: MapView = topView(state) === "three" ? "top" : "three";
    const nextLabel = next === "top" ? t("v4_switch_to_2d", "Switch to 2D") : t("v4_switch_to_3d", "Switch to 3D");
    // The dial lies as flat as the map does.
    const lean = Math.max(0.5, Math.sin(current.pitch));
    return html`${styles}<div class="camera-slot"><div class="camera-tools-float">
      <div class="ms-surface ms-surface--floating"><button class="ms-btn ms-btn--icon" type="button" data-compass
        aria-label=${straightenLabel} title=${straight ? t("v4_map_is_straight", "The map is straight") : straightenLabel}
        aria-disabled=${String(straight)} @click=${(event: Event) => { if (!straight) straighten(event, roomy); }}>
        <svg class="compass" viewBox="0 0 24 24" aria-hidden="true" focusable="false"
          style=${`transform: scaleY(${lean.toFixed(3)}) rotate(${current.yaw.toFixed(4)}rad)`}>
          ${svg`<circle cx="12" cy="12" r="11"/><path class="up" d="M12 2.5 16 12H8z"/><path class="down" d="M12 19.5 9.2 12.7h5.6z"/>`}
        </svg>
      </button></div>
      ${roomy ? html`<div class="ms-surface ms-surface--floating"><button class="ms-btn ms-btn--icon" type="button" data-view-switch
        aria-label=${nextLabel} title=${nextLabel}
        @click=${(event: Event) => switchView(event, next)}>${next === "top" ? t("v4_comparison_2d", "2D") : t("map_view_3d", "3D")}</button></div>` : nothing}
    </div></div>`;
  };
};
