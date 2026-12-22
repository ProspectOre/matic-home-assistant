import { html } from "lit";
import { mdiArrowDown, mdiArrowUp, mdiRotateLeft, mdiRotateRight } from "@mdi/js";
import { icon } from "./icons";

type Translate = (key: string, fallback: string) => string;

/** The camera steps, named in words: turn or tilt the 3D map, as the [ ] PageUp and PageDown keys do. */
export const cameraSteps = (t: Translate, orbit: (horizontal: number, vertical: number) => void) => ([
  [t("v4_camera_turn", "Turn"), [
    [t("map_rotate_left", "Rotate left"), "[", mdiRotateLeft, -52, 0],
    [t("map_rotate_right", "Rotate right"), "]", mdiRotateRight, 52, 0],
  ]],
  [t("v4_camera_tilt", "Tilt"), [
    [t("map_tilt_down", "Lower viewing angle"), "PageDown", mdiArrowDown, 0, 30],
    [t("map_tilt_up", "Raise viewing angle"), "PageUp", mdiArrowUp, 0, -30],
  ]],
] as const).map(([name, steps]) => {
  const [first, second] = steps.map(([label, shortcut, glyph, horizontal, vertical]) => html`<button
    class="ms-btn ms-btn--icon step" type="button" aria-label=${label} title=${label} aria-keyshortcuts=${shortcut}
    @click=${() => orbit(horizontal, vertical)}>${icon(glyph)}</button>`);
  return html`<span class="step-pair">${first}<span aria-hidden="true">${name}</span>${second}</span>`;
});

/**
 * The steps floating over the map. While they float, Map options leaves them
 * out; on touch the map turns under two fingers, so only Map options has them.
 */
export const cameraTools = ({ t, orbit }: {
  readonly t: Translate;
  readonly orbit: (horizontal: number, vertical: number) => void;
}) => html`
  <style>
    .camera-steps.ms-cluster { position: absolute; inset-block-end: var(--map-sheet-offset, 0px); inset-inline-end: 0; }
    .step-pair { display: inline-flex; align-items: center; font: var(--ms-t-meta); }
    :host([data-sheet-full]) .camera-steps.ms-cluster { display: none; }
    @media (hover: none) and (pointer: coarse) { .camera-steps.ms-cluster { display: none; } }
    @media not ((hover: none) and (pointer: coarse)) {
      :host(:not([data-sheet-full])) .camera-steps ~ .map-tools .turn-steps { display: none; }
    }
  </style>
  <div class="camera-steps ms-cluster ms-surface ms-surface--floating" role="toolbar" aria-orientation="horizontal" aria-label=${t("map_camera_controls", "Map camera controls")}>
    ${cameraSteps(t, orbit)}
  </div>`;
