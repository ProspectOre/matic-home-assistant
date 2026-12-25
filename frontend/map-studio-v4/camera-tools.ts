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
  .camera-tools-float { position: absolute; --step: calc(var(--ms-control) + var(--ms-space-2) + 2px); inset-block-start: var(--camera-row, var(--step)); inset-inline-end: 0; display: grid; gap: var(--ms-space-2); }
  .camera-tools-float .ms-btn { font: var(--ms-t-meta); font-weight: var(--ms-w-medium); color: var(--ms-text); }
  .camera-tools-float .ms-btn[aria-disabled="true"] { border-color: transparent; }
  .compass { inline-size: 1.875rem; block-size: 1.875rem; }
  .compass circle { fill: none; stroke: var(--ms-line); stroke-width: 1.5; }
  .compass .up { fill: var(--ms-resolved-indicator, var(--ms-accent)); }
  .compass .down { fill: var(--ms-text-quiet); }
  :host([data-sheet-full]) .camera-tools-float { display: none; }
  /* Messages and help keep to the side of the buttons. */
  .map-rail:has(> .camera-tools-float) ~ .renderer-status { inset-inline-end: calc(1.5rem + var(--ms-control)); }
  .map-rail:has(> .camera-tools-float) > .navigation-help { inset-inline-end: calc(var(--ms-control) + var(--ms-space-2)); max-inline-size: calc(100% - var(--ms-control) - var(--ms-space-2)); }
  @container (max-width: 36rem) { .map-rail:has(> .ms-chip) > .camera-tools-float { --camera-row: calc(2 * var(--step)); } }
  /* Large text puts Ride along under Map options. */
  @container (max-width: 20rem) { .map-rail:has([data-follow-map]) > .camera-tools-float { --camera-row: calc(2 * var(--step)); } }
  @media (forced-colors: active) {
    .compass { forced-color-adjust: none; }
    .compass .up { fill: Highlight; }
    .compass .down { fill: CanvasText; }
    .compass circle { stroke: CanvasText; }
  }
</style>`;

/**
 * The compass and the 2D/3D button under Map options. The compass only
 * straightens: it undoes a turn and, in 3D, a tilt, and keeps the view, place
 * and zoom. The other button only changes the view, and keeps the turn.
 */
export const cameraTools = (canvas: MaticMapCanvasV4): (t: Translate) => TemplateResult | typeof nothing => {
  let drawn = "";
  let frame = 0;
  const camera = (): CameraState | null => canvas.rendererController?.camera ?? null;
  const pose = (current: CameraState | null): string => current ? `${current.yaw.toFixed(2)} ${current.pitch.toFixed(2)}` : "";
  // The renderer moves the camera after the canvas has rendered, and Ride
  // along moves it without telling the store.
  const watch = (): void => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      if (!canvas.isConnected) return;
      if (pose(camera()) !== drawn) canvas.requestUpdate();
      else if (canvas.state.followMode !== "off") watch();
    });
  };
  canvas.addController({ hostUpdated: watch });

  const straighten = (): void => {
    const renderer = canvas.rendererController;
    if (!renderer) return;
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
      // While drawing, the compass leaves with the turn it undid.
      else void canvas.updateComplete.then(() => {
        if (!canvas.shadowRoot?.activeElement) canvas.shadowRoot?.querySelector<HTMLElement>(".map-root")?.focus({ preventScroll: true });
      });
    };
    if (still) step(0);
    else requestAnimationFrame(step);
  };

  const switchView = (view: MapView): void => {
    canvas.dispatchEvent(new CustomEvent<WorkspaceIntent>(WORKSPACE_INTENT_EVENT, {
      detail: { type: "set-view", view }, bubbles: true, composed: true,
    }));
  };

  return (t) => {
    const { state } = canvas;
    const current = camera();
    drawn = pose(current);
    if (!current) return nothing;
    const turned = isTurned(current);
    // A phone's map beside a task is a small preview, and a drawing needs the
    // room: there the compass shows only while there is a turn to undo.
    const roomy = !forcesTop(state) && (!canvas.narrow || state.fullMap
      || (state.workflow === "none" && state.dataMode !== "history"));
    if (!roomy && !turned) return nothing;
    const straight = !turned && !isTilted(current);
    const straightenLabel = t("v4_straighten_map", "Straighten map");
    const next: MapView = topView(state) === "three" ? "top" : "three";
    const nextLabel = next === "top" ? t("v4_switch_to_2d", "Switch to 2D") : t("v4_switch_to_3d", "Switch to 3D");
    // The dial lies as flat as the map does.
    const lean = Math.max(0.5, Math.sin(current.pitch));
    return html`${styles}<div class="camera-tools-float">
      <div class="ms-surface ms-surface--floating"><button class="ms-btn ms-btn--icon" type="button" data-compass
        aria-label=${straightenLabel} title=${straight ? t("v4_map_is_straight", "The map is straight") : straightenLabel}
        aria-disabled=${String(straight)} @click=${() => { if (!straight) straighten(); }}>
        <svg class="compass" viewBox="0 0 24 24" aria-hidden="true" focusable="false"
          style=${`transform: scaleY(${lean.toFixed(3)}) rotate(${current.yaw.toFixed(4)}rad)`}>
          ${svg`<circle cx="12" cy="12" r="11"/><path class="up" d="M12 2.5 16 12H8z"/><path class="down" d="M12 21.5 8 12h8z"/>`}
        </svg>
      </button></div>
      ${roomy ? html`<div class="ms-surface ms-surface--floating"><button class="ms-btn ms-btn--icon" type="button" data-view-switch
        aria-label=${nextLabel} title=${nextLabel}
        @click=${() => switchView(next)}>${next === "top" ? t("v4_comparison_2d", "2D") : t("map_view_3d", "3D")}</button></div>` : nothing}
    </div>`;
  };
};
