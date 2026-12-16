import { css } from "lit";
import type { SceneModel } from "./backend-contracts";
import type { RoomChange, RoomChangeStatus } from "./room-comparison";

/** A room outline to draw over the aligned maps, in the maps' CSS pixels. */
export interface ChangeOutline {
  readonly id: string;
  readonly status: Exclude<RoomChangeStatus, "unchanged" | "unknown">;
  readonly points: string;
}

export type MapProjection = (point: { readonly x: number; readonly y: number }) => { readonly x: number; readonly y: number } | null;

const outline = (room: SceneModel["metadata"]["rooms"][number] | undefined, metadata: SceneModel["metadata"],
  project: MapProjection | null): string | null => {
  if (!room || !project) return null;
  const points: string[] = [];
  for (const [x, y] of room.boundary) {
    const point = project({ x: (x + metadata.origin[0]) * metadata.metersPerCell, y: (y + metadata.origin[1]) * metadata.metersPerCell });
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
    points.push(`${point.x.toFixed(1)},${point.y.toFixed(1)}`);
  }
  return points.length >= 3 ? points.join(" ") : null;
};

/** The indexes of the earlier and the later map of a pair; Map A may be either. */
export const byDate = (records: readonly [{ readonly createdAt: string }, { readonly createdAt: string }]): readonly [0 | 1, 0 | 1] =>
  Date.parse(records[1].createdAt) < Date.parse(records[0].createdAt) ? [1, 0] : [0, 1];

/**
 * Outline each added, removed or resized room. Scenes and projections are in
 * Map A, Map B order; `order` names the earlier and the later of the two. A
 * removed room is drawn from the earlier map, the others from the later one,
 * each through its own map's camera so the outline sits on the room it
 * describes.
 */
export const changeOutlines = (
  changes: readonly RoomChange[],
  scenes: readonly [SceneModel, SceneModel],
  projections: readonly [MapProjection | null, MapProjection | null],
  order: readonly [0 | 1, 0 | 1],
): readonly ChangeOutline[] => changes.flatMap((change) => {
  if (change.status !== "added" && change.status !== "removed" && change.status !== "changed") return [];
  const index = order[change.status === "removed" ? 0 : 1];
  const metadata = scenes[index].metadata;
  const points = outline(metadata.rooms.find((room) => room.id === change.id), metadata, projections[index]);
  return points ? [{ id: change.id, status: change.status, points }] : [];
});

/** The divider's position after a key press, or null for keys it ignores. Arrows follow the screen in either direction. */
export const dividerStep = (key: string, value: number, rtl: boolean): number | null => {
  const towardEnd = rtl ? "ArrowLeft" : "ArrowRight";
  const towardStart = rtl ? "ArrowRight" : "ArrowLeft";
  const next = key === towardEnd || key === "ArrowUp" ? value + 5
    : key === towardStart || key === "ArrowDown" ? value - 5
      : key === "PageUp" ? value + 25
        : key === "PageDown" ? value - 25
          : key === "Home" ? 0
            : key === "End" ? 100
              : null;
  return next === null ? null : Math.max(0, Math.min(100, next));
};

export const swipeStyles = css`
  .maps { position: relative; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--ms-space-3);
    block-size: clamp(14rem, 50dvh, 40rem); }
  .maps.swipe { grid-template-columns: minmax(0, 1fr); gap: 0; block-size: clamp(16rem, 62dvh, 52rem);
    border: 1px solid var(--ms-line); border-radius: var(--ms-radius-md); overflow: hidden; }
  .layer { position: relative; min-inline-size: 0; min-block-size: 0; }
  .swipe > .layer { grid-area: 1 / 1; }
  .swipe > .layer-b { clip-path: inset(0 0 0 var(--split)); opacity: var(--b-opacity); transition: clip-path var(--ms-d1) var(--ms-ease-out); }
  .swipe > .layer-b:dir(rtl) { clip-path: inset(0 var(--split) 0 0); }
  .swipe .map-preview { border: 0; border-radius: 0; }
  .tag { position: absolute; inset-block-start: var(--ms-space-2); inset-inline-start: var(--ms-space-2); padding: 2px var(--ms-space-2);
    border-radius: var(--ms-radius-pill); background: var(--ms-surface-card); color: var(--ms-text); box-shadow: var(--ms-shadow-1);
    font: var(--ms-t-meta); pointer-events: none; }
  .swipe > .layer-b .tag { inset-inline: auto var(--ms-space-2); }
  .changes { position: absolute; inset: 0; inline-size: 100%; block-size: 100%; pointer-events: none; overflow: visible; }
  .changes polygon, .legend svg line { fill: none; stroke: var(--ms-warning); stroke-width: 3; stroke-linejoin: round; vector-effect: non-scaling-stroke; }
  .changes polygon { fill: color-mix(in srgb, var(--ms-warning) 14%, transparent); }
  :is(.changes polygon, .legend line).removed { stroke-dasharray: 7 5; }
  :is(.changes polygon, .legend line).changed { stroke-dasharray: 2 4; stroke-linecap: round; }
  .divider { position: absolute; inset-block: 0; inset-inline-start: calc(var(--split) - 22px); inline-size: 44px; display: grid; place-items: center;
    cursor: ew-resize; touch-action: none; transition: inset-inline-start var(--ms-d1) var(--ms-ease-out); outline: none; }
  .dragging .divider, .dragging > .layer-b { transition: none; }
  .divider::before { content: ""; position: absolute; inset-block: 0; inset-inline-start: 21px; inline-size: 2px; background: var(--ms-surface-card); box-shadow: 0 0 0 1px var(--ms-line-strong); }
  .grip { position: relative; inline-size: 28px; block-size: 44px; border: 1px solid var(--ms-line-strong); border-radius: var(--ms-radius-pill);
    background: var(--ms-surface-card); box-shadow: var(--ms-shadow-2); }
  .grip::before, .grip::after { content: ""; position: absolute; inset-block: 14px; inline-size: 2px; border-radius: 1px; background: var(--ms-text-quiet); }
  .grip::before { inset-inline-start: 9px; }
  .grip::after { inset-inline-end: 9px; }
  .divider:focus-visible .grip { outline: 2px solid var(--ms-accent); outline-offset: 2px; }
  .adjust { display: flex; align-items: center; gap: var(--ms-space-2); color: var(--ms-text-quiet); font: var(--ms-t-meta); }
  .adjust input { flex: 1 1 auto; max-inline-size: 20rem; min-block-size: 44px; margin: 0; accent-color: var(--ms-accent); }
  .legend { display: flex; flex-wrap: wrap; gap: var(--ms-space-1) var(--ms-space-4); margin: 0; padding: 0; list-style: none; font: var(--ms-t-meta); }
  .legend li { display: inline-flex; align-items: center; gap: var(--ms-space-2); }
  .legend svg { inline-size: 1.5rem; block-size: .75rem; overflow: visible; }
  @media (forced-colors: active) {
    .changes, .legend svg, .divider::before, .grip, .grip::before, .grip::after { forced-color-adjust: none; }
    .changes polygon, .legend svg line { stroke: Highlight; fill: none; }
    .divider::before { background: CanvasText; box-shadow: none; }
    .grip { background: Canvas; border-color: CanvasText; box-shadow: none; }
    .grip::before, .grip::after { background: CanvasText; }
    .divider:focus-visible .grip { outline-color: Highlight; }
    .tag { border: 1px solid CanvasText; box-shadow: none; }
  }
  @media (max-width: 680px) {
    .maps { grid-template-columns: minmax(0, 1fr); block-size: auto; }
    .maps > .layer { block-size: clamp(9rem, 23dvh, 16rem); }
    .maps.swipe { block-size: clamp(16rem, 52dvh, 30rem); }
    .maps.swipe > .layer { block-size: auto; }
  }
`;
