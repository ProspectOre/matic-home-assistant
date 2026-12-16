import { html, nothing } from "lit";
import { icon, iconCompass, iconOrbit, iconTiltDown, iconTiltUp } from "./icons";

type Translate = (key: string, fallback: string) => string;

/** One camera step: turn or tilt the 3D map, as the [ ] PageUp and PageDown keys do. */
export const cameraSteps = (t: Translate, orbit: (horizontal: number, vertical: number) => void) => [
  ["map_rotate_left", "Rotate left", "[", iconOrbit, -52, 0],
  ["map_tilt_down", "Lower viewing angle", "PageDown", iconTiltDown, 0, 30],
  ["map_tilt_up", "Raise viewing angle", "PageUp", iconTiltUp, 0, -30],
  ["map_rotate_right", "Rotate right", "]", iconOrbit, 52, 0],
].map(([key, fallback, shortcut, glyph, horizontal, vertical]) => {
  const label = t(key as string, fallback as string);
  return html`<button class=${horizontal as number < 0 ? "ms-btn ms-btn--icon step orbit-left" : "ms-btn ms-btn--icon step"}
    type="button" aria-label=${label} title=${label} aria-keyshortcuts=${shortcut}
    @click=${() => orbit(horizontal as number, vertical as number)}>${icon(glyph as string)}</button>`;
});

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
