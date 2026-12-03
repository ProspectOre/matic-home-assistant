import type { SceneModel } from "./backend-contracts";
import type { WorkspaceState } from "./contracts";
import { contrast, type CanvasPalette, type Channel } from "./theme-probe";
import { selectedRoomNames } from "./renderer-hit-test";
import { roomColours, trailVisible, visibleZones } from "./renderer-overlays";
import { roomFill, roomSlots } from "./room-palette";
import type { TrailPoint } from "./run-history-data";
import { TRAIL_ARROW_SPACING, TRAIL_COLOURS, TRAIL_EDGE, TRAIL_WIDTH, trailColourRuns, trailDistance } from "./trail-colours";
import { backingLinks } from "./trail-path";
import { wifiSurface } from "./wifi-surface";

/** Floor-plane vertices as world [x, z] pairs, in metres from the scene centre. */
export type Ring = Float32Array;

interface Paint {
  readonly rings: readonly Ring[];
  readonly colour: Channel;
  readonly alpha: number;
  /** Metres above the floor plane. */
  readonly height: number;
}

/** Rings filled together with the even-odd rule, so an inner ring is a hole. */
interface FillShape extends Paint {
  readonly kind: "fill";
}

interface StrokeShape extends Paint {
  readonly kind: "stroke";
  readonly closed: boolean;
  /** CSS pixels, constant on screen at every zoom. */
  readonly width: number;
  readonly dashed: boolean;
  /** Trail rings carry cumulative distance along the run. */
  readonly trail?: { readonly length: number; readonly coloured?: boolean; readonly backing: readonly (readonly boolean[])[] | null };
  /** The Canvas renderer draws these chevrons at a fixed size within the line. */
  readonly insetArrows?: boolean;
}

/**
 * The Wi-Fi estimate on the floor plane: per texel, premultiplied
 * [dBm × opacity, opacity]. `corners` holds world [x, z] of its first texel's
 * outer corner, then of the far ends of its first row and its first column.
 */
interface SurfaceShape {
  readonly kind: "surface";
  readonly values: Float32Array<ArrayBuffer>;
  readonly columns: number;
  readonly rows: number;
  readonly corners: Ring;
  readonly height: number;
}

export type OverlayShape = FillShape | StrokeShape | SurfaceShape;

const ROOM_EDGE_DARK: Channel = [18, 22, 28];
const ROOM_EDGE_LIGHT: Channel = [255, 255, 255];

const hsl = (hue: number, saturation: number, lightness: number): Channel => {
  const amplitude = saturation * Math.min(lightness, 1 - lightness);
  const channel = (offset: number): number => {
    const position = (offset + hue / 30) % 12;
    return Math.round((lightness - amplitude * Math.max(-1, Math.min(position - 3, 9 - position, 1))) * 255);
  };
  return [channel(0), channel(8), channel(4)];
};
export const CARPET = hsl(28, .55, .42);
export const VENT = hsl(205, .8, .5);

// Chevrons along the trail point the way the robot went: one every
// TRAIL_ARROW_SPACING metres of path.
const CHEVRON_ARM = 0.18;
const CHEVRON_COS = Math.cos(Math.PI / 5);
const CHEVRON_SIN = Math.sin(Math.PI / 5);

/** Each chevron as [wing, tip, wing] in map metres, in travel order. */
export const chevrons = (points: readonly TrailPoint[]): [number, number][][] => {
  const result: [number, number][][] = [];
  let next = TRAIL_ARROW_SPACING / 2;
  let travelled = 0;
  for (let index = 1; index < points.length; index += 1) {
    const [fromX, fromY] = points[index - 1]!;
    const [toX, toY] = points[index]!;
    const length = Math.hypot(toX - fromX, toY - fromY);
    if (!length) continue;
    const [alongX, alongY] = [(toX - fromX) / length, (toY - fromY) / length];
    for (; next <= travelled + length; next += TRAIL_ARROW_SPACING) {
      const tipX = fromX + alongX * (next - travelled);
      const tipY = fromY + alongY * (next - travelled);
      const wing = (side: number): [number, number] => [
        tipX - CHEVRON_ARM * (alongX * CHEVRON_COS - side * alongY * CHEVRON_SIN),
        tipY - CHEVRON_ARM * (alongY * CHEVRON_COS + side * alongX * CHEVRON_SIN),
      ];
      result.push([wing(1), [tipX, tipY], wing(-1)]);
    }
    travelled += length;
  }
  return result;
};

/**
 * Everything drawn on the floor plane, in paint order: rooms, floor types,
 * Wi-Fi signal, zones, then the travel path.
 */
export const overlayShapes = (scene: SceneModel, state: WorkspaceState, palette: CanvasPalette, batchTrail = false): OverlayShape[] => {
  const { metersPerCell: meters, origin, span } = scene.metadata;
  const worldX = (cell: number): number => -(cell - (span[0] - 1) / 2) * meters;
  const worldZ = (cell: number): number => (cell - (span[1] - 1) / 2) * meters;
  const fromCells = (points: readonly (readonly [number, number])[], step: number): Ring => {
    const ring = new Float32Array(Math.ceil(points.length / step) * 2);
    for (let index = 0, write = 0; index < points.length; index += step, write += 2) {
      ring[write] = worldX(points[index]![0]);
      ring[write + 1] = worldZ(points[index]![1]);
    }
    return ring;
  };
  const fromMeters = (points: readonly TrailPoint[]): Ring => {
    const ring = new Float32Array(points.length * 2);
    points.forEach(([x, y], index) => {
      ring[index * 2] = worldX(x / meters - origin[0]);
      ring[index * 2 + 1] = worldZ(y / meters - origin[1]);
    });
    return ring;
  };
  const shapes: OverlayShape[] = [];
  const outline = (rings: readonly Ring[], colour: Channel, alpha: number, width: number, height: number, dashed = false): void => {
    shapes.push({ kind: "stroke", rings, closed: true, colour, alpha, width, dashed, height });
  };

  const colours = roomColours(state);
  const selectedNames = selectedRoomNames(state);
  // Every room draws with Room names on or in Room colors; otherwise only
  // the selected ones.
  const allRooms = state.labelsVisible || colours;
  if (allRooms || selectedNames.size) {
    const slots = colours ? roomSlots(scene.metadata.rooms, meters) : null;
    const height = 0.2 * meters;
    const boundaries: { rings: Ring[]; colour: Channel; selected: boolean }[] = [];
    for (const room of scene.metadata.rooms) {
      const selected = selectedNames.has(room.name.toLocaleLowerCase());
      if (!allRooms && !selected) continue;
      const rings = [fromCells(room.boundary, Math.max(1, Math.ceil(room.boundary.length / 512)))];
      if (slots) {
        const colour = palette.forced ? palette.roomFill : roomFill(slots.get(room.id)!, palette.roomFill);
        shapes.push({ kind: "fill", rings, colour, alpha: .94, height });
        boundaries.push({ rings, colour, selected });
        continue;
      }
      shapes.push(selected
        ? { kind: "fill", rings, colour: palette.accent, alpha: .26, height }
        : { kind: "fill", rings, colour: palette.plate, alpha: .04, height });
      if (selected) outline(rings, palette.accent, 1, 3, height);
      else if (palette.forced) outline(rings, palette.text, 1, 1.5, height);
      else outline(rings, palette.quiet, .7, 1.5, height);
    }
    // Paint shared edges above all the fills, with the selection on top.
    for (const selected of [false, true]) {
      for (const edge of boundaries) {
        if (edge.selected !== selected) continue;
        if (palette.forced) {
          outline(edge.rings, selected ? palette.accent : palette.text, 1, selected ? 3 : 2, height);
          continue;
        }
        const dark = contrast(edge.colour, ROOM_EDGE_DARK) >= contrast(edge.colour, ROOM_EDGE_LIGHT);
        const strong = dark ? ROOM_EDGE_DARK : ROOM_EDGE_LIGHT;
        const opposite = dark ? ROOM_EDGE_LIGHT : ROOM_EDGE_DARK;
        outline(edge.rings, opposite, 1, selected ? 6 : 4, height);
        outline(edge.rings, strong, 1, selected ? 4.5 : 2, height);
        if (selected) outline(edge.rings, palette.accent, 1, 3, height);
      }
    }
  }

  // A retained scene stays read-only until the live one is admitted, so its
  // geometry may belong to another floor or frame.
  if (state.dataMode === "live" && !state.floor.readOnly && state.selection.floorId === "current") {
    if (state.floorTypes?.status === "ready") {
      for (const [outlines, colour] of [[state.floorTypes.carpet, CARPET], [state.floorTypes.vent, VENT]] as const) {
        if (!outlines.length) continue;
        const rings = outlines.map(fromMeters);
        shapes.push({ kind: "fill", rings, colour, alpha: .35, height: 0.05 * meters });
        outline(rings, colour, .8, 1.25, 0.05 * meters);
      }
    }
    const surface = state.wifiSignal?.status === "ready"
      ? wifiSurface(state.wifiSignal.cells, scene.metadata, Date.now() / 1000) : null;
    if (surface) {
      const { x, y, texel, width, height, values } = surface;
      shapes.push({ kind: "surface", values, columns: width, rows: height, height: 0.1 * meters,
        corners: fromMeters([[x, y], [x + width * texel, y], [x, y + height * texel]]) });
      if (surface.deadZones.length) outline(surface.deadZones.map(fromMeters), palette.text, .9, 1.5, 0.1 * meters);
    }
  }

  // Read-only: no-go zones are shaded and outlined; zones the robot made
  // itself, whose meaning is not known, get only a dashed outline.
  for (const zone of visibleZones(state) ?? []) {
    const rings = [zone.outline, ...zone.holes].map(fromMeters);
    const noGo = zone.kind === "no_go";
    if (noGo) shapes.push({ kind: "fill", rings, colour: palette.text, alpha: .22, height: 0 });
    outline(rings, palette.text, noGo ? .9 : .6, 1.5, 0, !noGo);
  }

  const trail = trailVisible(state) ? state.trail : null;
  if (trail) {
    // The recorder breaks the path where the robot went unseen or jumped
    // (trail-path.ts). A lone point is a dot.
    const segments = trail.segments.filter((segment) => segment.length);
    const paths = segments.map(fromMeters);
    const backing = backingLinks(trail)?.filter((_, index) => trail.segments[index]!.length) ?? null;
    const stroke = (rings: readonly Ring[], colour: Channel, width: number, trail?: StrokeShape["trail"]): void => {
      if (rings.length) shapes.push({ kind: "stroke", rings, closed: false, colour, alpha: 1, width, dashed: false, height: 0,
        ...(trail ? { trail } : {}) });
    };
    const outlineWidth = TRAIL_WIDTH + 3;
    if (palette.forced) {
      stroke(paths, palette.plate, outlineWidth);
      stroke(paths, palette.text, TRAIL_WIDTH);
    } else if (batchTrail) {
      const track = { length: trailDistance(segments), backing };
      stroke(paths, TRAIL_EDGE, outlineWidth, track);
      stroke(paths, TRAIL_EDGE, TRAIL_WIDTH, { ...track, coloured: true });
    } else {
      stroke(paths, TRAIL_EDGE, outlineWidth);
      trailColourRuns(trail.segments).forEach((band, index) => {
        stroke(band.map(fromMeters), TRAIL_COLOURS[index]!, TRAIL_WIDTH);
      });
    }
    if (!batchTrail || palette.forced) {
      if (backing) {
        const reversing: Ring[] = [];
        for (const [pathIndex, links] of backing.entries()) {
          for (let start = 0; start < links.length;) {
            if (!links[start]) { start += 1; continue; }
            let end = start + 1;
            while (links[end]) end += 1;
            reversing.push(fromMeters(segments[pathIndex]!.slice(start, end + 1)));
            start = end;
          }
        }
        stroke(reversing, palette.forced ? palette.plate : TRAIL_EDGE, 1.25);
      }
      const arrows = trail.segments.flatMap(chevrons).map(fromMeters);
      if (arrows.length) shapes.push({ kind: "stroke", rings: arrows, colour: palette.forced ? palette.plate : TRAIL_EDGE,
        closed: false, alpha: 1, width: 1.25, dashed: false, height: 0, insetArrows: true });
    }
  }
  return shapes;
};
