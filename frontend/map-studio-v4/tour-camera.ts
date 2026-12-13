import { svg, nothing, css } from "lit";
import type { SceneMetadata, SceneRoom } from "./backend-contracts";
import { pointInPolygon } from "./renderer-math";
import { mdiCamera } from "@mdi/js";

export type Pose = { x: number; y: number; heading: number; map_session_key: string };
export type Stop = { room: string; pose?: Pose; look_around?: number } | { viewpoint: string; look_around: number };

export const cameraStyles = css`
  .camera { touch-action:none; cursor:grab; outline:none; -webkit-tap-highlight-color:transparent }
  .camera:focus-visible .pin { stroke:var(--ms-text); stroke-width:3 }
  .camera .pin { fill:var(--ms-accent); stroke:var(--ms-surface-card); stroke-width:2; vector-effect:non-scaling-stroke }
  .camera .hit { fill:transparent }
  .cone { fill:var(--ms-accent); fill-opacity:.23; stroke:var(--ms-accent); stroke-width:1; vector-effect:non-scaling-stroke }
  .overview .badge { stroke:var(--ms-surface-card); stroke-width:2; vector-effect:non-scaling-stroke }
  .overview .caption { paint-order:stroke; stroke:var(--ms-surface-card); stroke-width:.3; stroke-linejoin:round }
  .adjust { background:var(--ms-surface-card); border-radius:1rem; padding:.75rem }
  .adjust .row { gap:.375rem }
  .adjust input { min-inline-size:0; max-inline-size:100%; accent-color:var(--ms-accent) }
  .adjust input[type=range] { flex:1; min-block-size:var(--ms-control) }
  .adjust input[type=text] { inline-size:100%; border:1px solid var(--ms-line); padding:.6rem; border-radius:.5rem; background:var(--ms-surface-sunken) }
  .adjust .ms-btn { padding-inline:.625rem }
  .route .handle { touch-action:none; cursor:grab; color:inherit; font:inherit; border:0; background:transparent; padding:0 .25rem; min-block-size:var(--ms-control) }
  .route .handle:active { color:var(--ms-accent) }
  .tour .route-toggle { flex:none; padding-inline:.5rem; gap:.375rem; background:transparent }
`;

export function locationAt(map: SceneMetadata, room: SceneRoom, x: number, y: number) {
  const hits = map.rooms.filter(r => pointInPolygon(x, y, r.boundary));
  if (hits.length !== 1 || hits[0]?.id !== room.id || !room.identityVerified) return null;
  return { x:(x + map.origin[0])*map.metersPerCell, y:(y + map.origin[1])*map.metersPerCell };
}

export function camera(map: SceneMetadata, room: SceneRoom, pose: Pose, unit: number, count: number,
  move: (pose: Pose) => void, positionLabel: string, angleLabel: string) {
  const x = pose.x / map.metersPerCell - map.origin[0];
  const y = pose.y / map.metersPerCell - map.origin[1];
  const update = (aim: boolean, px: number, py: number) => {
    if (aim) {
      if (Math.hypot(py-y, px-x) > unit*.5) move({...pose, heading:Math.atan2(py-y, px-x)});
    } else {
      const spot = locationAt(map, room, px, py);
      if (spot) move({...pose, ...spot});
    }
  };
  const drag = (aim: boolean, event: PointerEvent) => {
    const target = event.currentTarget as SVGGElement;
    if (!target.hasPointerCapture(event.pointerId)) return;
    const matrix = target.ownerSVGElement?.getScreenCTM();
    if (!matrix) return;
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    update(aim, point.x, -point.y);
  };
  const key = (aim: boolean, event: KeyboardEvent) => {
    const dx = Number(event.key === "ArrowRight") - Number(event.key === "ArrowLeft");
    const dy = Number(event.key === "ArrowUp") - Number(event.key === "ArrowDown");
    if (!dx && !dy) return;
    event.preventDefault();
    event.stopPropagation();
    if (aim) move({...pose, heading:pose.heading + (dy-dx)*Math.PI/36});
    else update(false, x + dx*.05/map.metersPerCell, y + dy*.05/map.metersPerCell);
  };
  const handle = (aim: boolean) => svg`<g class="camera" tabindex="0" role="group"
    aria-label=${aim ? angleLabel : positionLabel}
    @keydown=${(e: KeyboardEvent) => key(aim, e)}
    @pointerdown=${(e: PointerEvent) => { if (e.isPrimary) (e.currentTarget as Element).setPointerCapture(e.pointerId); }}
    @pointermove=${(e: PointerEvent) => drag(aim,e)}>
    ${aim ? svg`<path class="cone" d="M0 0L3.15 -1.7Q4.1 0 3.15 1.7Z"/>
      <circle class="pin" cx="3.6" r=".62"/><circle class="hit" cx="3.6" r="1.65"/>`
      : svg`<circle class="pin" r="1.15"/><path d=${mdiCamera} transform="translate(-.69 -.69) scale(.058)" fill="var(--ms-on-accent)"/>
        <circle class="hit" r="1.8"/>`}
  </g>`;
  return svg`<g transform=${`translate(${x} ${-y}) scale(${unit})`}>
    <g transform=${`rotate(${-pose.heading*180/Math.PI})`}>
      ${count > 1 ? Array.from({length:count-1}, (_, i) => svg`<path class="cone" pointer-events="none"
        transform=${`rotate(${360*(i+1)/count})`} d="M0 0L3.15 -1.7Q4.1 0 3.15 1.7Z"/>`) : nothing}
      ${handle(true)}
    </g>${handle(false)}
  </g>`;
}

/** Keep the numbered marker at the chosen position when the edit handles close. */
export function cameraPreview(map: SceneMetadata, room: SceneRoom, pose: Pick<Pose, "x" | "y" | "heading">,
  unit: number, count: number, number: number, name: string) {
  const x = pose.x / map.metersPerCell - map.origin[0];
  const y = pose.y / map.metersPerCell - map.origin[1];
  if (!locationAt(map, room, x, y)) return nothing;
  const dx = (room.center[0]-x)/unit;
  const dy = (y-room.center[1])/unit;
  // Put the room name on the side away from the lens when the marker occupies the centre.
  const captionY = Math.abs(dy) >= 1.6 ? dy : dy > .3 || (dy >= -.3 && Math.sin(pose.heading) >= 0) ? 1.9 : -1.9;
  return svg`<g class="overview" pointer-events="none" aria-hidden="true" transform=${`translate(${x} ${-y}) scale(${unit})`}
    text-anchor="middle" dominant-baseline="central" font-size="1">
    ${Array.from({length:count}, (_, i) => svg`<g transform=${`rotate(${-pose.heading*180/Math.PI + i*360/count})`}>
      <path class="cone" d="M0 0L2.85 -1.45Q3.55 0 2.85 1.45Z"/>
    </g>`)}
    <circle class="badge" r="1.05"/>
    <text class="number">${number}</text>
    <text class="caption" x=${dx} y=${captionY}>${name}</text>
  </g>`;
}
