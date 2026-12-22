import { html } from "lit";
import { mdiRotate360 as iconOrbit } from "@mdi/js";
import { icon } from "./icons";

// A tilted plane distinguishes camera pitch from the sheet's resize chevrons.
const plane = "M5 14H8L5 20H19L16 14H19L22 22H2Z";
const iconTiltUp = plane + "M11 16V6L7 10L5.5 8.5L12 2L18.5 8.5L17 10L13 6V16Z";
const iconTiltDown = plane + "M11 2H13V12L17 8L18.5 9.5L12 16L5.5 9.5L7 8L11 12Z";
type Translate = (key: string, fallback: string) => string;

/** The camera steps: turn or tilt the 3D map, as the [ ] PageUp and PageDown keys do. */
export const cameraSteps = (t: Translate, orbit: (horizontal: number, vertical: number) => void) => ([
  [t("map_rotate_left", "Rotate left"), "[", iconOrbit, -52, 0],
  [t("map_tilt_down", "Lower viewing angle"), "PageDown", iconTiltDown, 0, 30],
  [t("map_tilt_up", "Raise viewing angle"), "PageUp", iconTiltUp, 0, -30],
  [t("map_rotate_right", "Rotate right"), "]", iconOrbit, 52, 0],
] as const).map(([label, shortcut, glyph, horizontal, vertical]) => html`<button
  class=${horizontal < 0 ? "ms-btn ms-btn--icon step orbit-left" : "ms-btn ms-btn--icon step"}
  type="button" aria-label=${label} title=${label} aria-keyshortcuts=${shortcut}
  @click=${() => orbit(horizontal, vertical)}>${icon(glyph)}</button>`);

/** Extra desktop controls for turning and tilting the map. The View menu keeps the same steps on touch. */
export const cameraTools = ({ t, orbit }: {
  readonly t: Translate;
  readonly orbit: (horizontal: number, vertical: number) => void;
}) => html`
  <style>
    .camera-steps.ms-cluster { position: absolute; inset-block-end: var(--map-sheet-offset, 0px); inset-inline-end: 0; }
    :host([data-sheet-full]) .camera-steps.ms-cluster { display: none; }
    .camera-steps .orbit-left .ms-icon { transform: scaleX(-1); }
    @media (hover: none) and (pointer: coarse) { .camera-steps.ms-cluster { display: none; } }
  </style>
  <div class="camera-steps ms-cluster ms-surface ms-surface--floating" role="toolbar" aria-orientation="horizontal" aria-label=${t("map_camera_controls", "Map camera controls")}>
    ${cameraSteps(t, orbit)}
  </div>`;
