import { mdiArrowUpBold } from "@mdi/js";
import { html, nothing } from "lit";
import type { WorkspaceState } from "./contracts";
import { icon } from "./icons";
import type { MapPoint } from "./renderer-camera";
import { AIM_REACH, VIEW_REACH, photoMarksVisible } from "./photo-marks";
import type { PhotoTap } from "./photo-route-marks";
import type { RendererController } from "./renderer-controller";

/** One arrow key turns the camera this far, or moves the spot this many metres. */
const TURN = Math.PI / 36;
const NUDGE = 0.05;

/** Where on a handle the pointer took hold, from its middle, so taking hold moves nothing. */
const grips = new WeakMap<Element, MapPoint>();

type Translate = (key: string, fallback: string) => string;

/**
 * The pin and the camera arrow of the photo spot being adjusted. Both drag,
 * and both take arrow keys, so a spot needs no tap to be placed or aimed. They
 * own only their own pointer; Photos decides what each new point means.
 */
export function photoHandles(state: WorkspaceState, renderer: RendererController, press: (point: PhotoTap) => void, t: Translate) {
  const spot = photoMarksVisible(state) ? state.photoMarks!.route?.stops.find(({ active }) => active) : undefined;
  if (!spot || spot.heading === null) return nothing;
  const { heading } = spot;
  const ahead = (angle: number, reach = VIEW_REACH) => ({ x: spot.x + reach * Math.cos(angle), y: spot.y + reach * Math.sin(angle) });
  const pin = renderer.mapToScreen(spot), tip = renderer.mapToScreen(ahead(heading));
  if (!pin || !tip) return nothing;
  const [dx, dy] = [tip.x - pin.x, tip.y - pin.y];
  // The arrow ends the drawn view, but stays near its pin when the map is zoomed in.
  const length = Math.hypot(dx, dy) || AIM_REACH;
  const stretch = Math.min(Math.max(length, AIM_REACH), 2 * AIM_REACH) / length;
  // Clockwise, so the keys that turn right or up raise the value they report.
  const degrees = (360 - Math.round(heading * 180 / Math.PI)) % 360;
  const drag = (aim: boolean) => (event: PointerEvent) => {
    const target = event.currentTarget as HTMLElement;
    if (event.type === "pointerdown") {
      if (event.button !== 0 || !event.isPrimary) return;
      target.setPointerCapture(event.pointerId);
      const box = target.getBoundingClientRect();
      grips.set(target, { x: event.clientX - box.x - box.width / 2, y: event.clientY - box.y - box.height / 2 });
    } else if (!target.hasPointerCapture(event.pointerId)) return;
    event.stopPropagation();
    if (event.type !== "pointermove") return;
    const grip = grips.get(target) ?? { x: 0, y: 0 };
    const point = renderer.screenToMap(event.clientX - grip.x, event.clientY - grip.y);
    if (point) press({ x: point.x, y: point.y, by: aim ? "arrow" : "pin" });
  };
  const keys = (event: KeyboardEvent, act: (right: number, up: number) => void) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const right = Number(event.key === "ArrowRight") - Number(event.key === "ArrowLeft");
    const up = Number(event.key === "ArrowUp") - Number(event.key === "ArrowDown");
    if (!right && !up) return;
    event.preventDefault();
    event.stopPropagation();
    act(right, up);
  };
  const [move, aim] = [drag(false), drag(true)];
  return html`<style>
      .photo-handle { position:absolute; z-index:3; translate:-50% -50%; display:grid; place-items:center; inline-size:44px; block-size:44px; padding:0; border:0; border-radius:50%; background:transparent; color:var(--ms-on-accent); touch-action:none; cursor:grab }
      .photo-handle:active { cursor:grabbing }
      .photo-handle:focus-visible { outline:3px solid var(--ms-accent); outline-offset:0 }
      .photo-handle.aim::before { content:""; position:absolute; inset:7px; border-radius:50%; background:var(--ms-accent); border:2.5px solid var(--ms-surface-card); box-shadow:0 1px 5px #0007 }
      .photo-handle .ms-icon { inline-size:18px; block-size:18px }
      @media (forced-colors:active) { .photo-handle.aim::before { background:Highlight } }
    </style>
    <button class="photo-handle" type="button" data-map-control style=${`left:${pin.x}px;top:${pin.y}px`}
      aria-label=${t("v4_spot_move", "Move spot")} title=${t("v4_spot_move", "Move spot")}
      @pointerdown=${move} @pointermove=${move}
      @keydown=${(event: KeyboardEvent) => keys(event, (right, up) => {
        const point = renderer.offsetMapPoint(spot, right * NUDGE, -up * NUDGE);
        if (point) press({ x: point.x, y: point.y, by: "pin" });
      })}></button>
    <button class="photo-handle aim" type="button" role="slider" data-map-control style=${`left:${pin.x + dx * stretch}px;top:${pin.y + dy * stretch}px`}
      aria-label=${t("v4_camera_direction", "Camera angle")} title=${t("v4_camera_direction", "Camera angle")}
      aria-valuemin="0" aria-valuemax="359" aria-valuenow=${degrees} aria-valuetext=${`${degrees}°`}
      @pointerdown=${aim} @pointermove=${aim}
      @keydown=${(event: KeyboardEvent) => keys(event, (right, up) => press({ ...ahead(heading - (right || up) * TURN), by: "arrow" }))}>
      <span style=${`display:grid;position:relative;rotate:${Math.atan2(dx, -dy)}rad`}>${icon(mdiArrowUpBold)}</span></button>`;
}
