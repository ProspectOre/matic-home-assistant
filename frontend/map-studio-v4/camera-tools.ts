import { html, nothing } from "lit";
import { mdiRotate360 as iconOrbit } from "@mdi/js";
import { icon } from "./icons";

// A tilted plane distinguishes camera pitch from the sheet's resize chevrons.
const plane = "M5 14H8L5 20H19L16 14H19L22 22H2Z";
const iconTiltUp = plane + "M11 16V6L7 10L5.5 8.5L12 2L18.5 8.5L17 10L13 6V16Z";
const iconTiltDown = plane + "M11 2H13V12L17 8L18.5 9.5L12 16L5.5 9.5L7 8L11 12Z";
// A compass needle: the filled point turns with the map's heading.
const iconCompass = "M12 2L17 12H7ZM7 12H17L12 22ZM9.5 13.5L12 18.5L14.5 13.5Z";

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

interface CameraTools {
  readonly t: Translate;
  /** The four steps float over the map. */
  readonly steps: boolean;
  /** The map is turned or tilted from its fitted view, so Reset view shows. */
  readonly turned: boolean;
  readonly orbit: (horizontal: number, vertical: number) => void;
  readonly reset: () => void;
}

/**
 * The floating camera toolbar. Touch turns and tilts with two fingers, so
 * there only Reset view floats, its needle turning with the map
 * (--map-turn, set without a render); the View menu keeps the steps.
 */
export const cameraTools = ({ t, steps, turned, orbit, reset }: CameraTools) => {
  if (!steps && !turned) return nothing;
  const resetLabel = t("v4_reset_view", "Reset view");
  return html`
    <style>
      /* The orbit arrows describe physical motion, independent of text direction. */
      .camera-steps .orbit-left .ms-icon { transform: scaleX(-1); }
      .reset-view .ms-icon { rotate: var(--map-turn, 0rad); }
      @media (hover: none) and (pointer: coarse) { .camera-steps .step, .camera-steps:not(:has(.reset-view)) { display: none; } }
    </style>
    <div class="camera-steps ms-cluster ms-surface ms-surface--floating" role="toolbar" aria-orientation="horizontal" aria-label=${t("map_camera_controls", "Map camera controls")}>
      ${turned ? html`<button class="ms-btn ms-btn--icon reset-view" type="button" aria-label=${resetLabel} title=${resetLabel} @click=${reset}>${icon(iconCompass)}</button>` : nothing}
      ${steps ? cameraSteps(t, orbit) : nothing}
    </div>`;
};
