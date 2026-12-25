import type { SceneModel } from "./backend-contracts";
import type { WorkspaceState } from "./contracts";
import { contrast, type CanvasPalette, type Channel } from "./theme-probe";
import { selectedRoomNames } from "./renderer-hit-test";
import { roomColours, trailVisible, visibleZones } from "./renderer-overlays";
import { roomFill, roomSlots } from "./room-palette";
import type { TrailPoint } from "./run-history-data";
import { TRAIL_EDGE, TRAIL_SETTLED_WIDTH, TRAIL_WIDTH, trailAgeRuns, trailAges, trailColour, trailWidth } from "./trail-colours";
import { backingLinks, trailUpTo } from "./trail-path";
import { wifiSurface } from "./wifi-surface";
import { ZONE_FILL_ALPHA, zoneStyle } from "./zone-style";

/** Floor-plane vertices as world [x, z] pairs, in metres from the scene centre. */
export type Ring = Float32Array;
export const PASSES = [["vacuum", [0, 166, 128]], ["mop", [42, 133, 230]], ["both", [170, 80, 194]]] as const;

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
  /** Narrows when the map is zoomed out (trailScale). */
  readonly scaled?: boolean;
  /** Trail rings carry each point's age (trailAges), by which the stroke thins to its settled width and takes its colour. */
  readonly trail?: { readonly ages: readonly (readonly number[])[]; readonly settledWidth: number; readonly coloured?: boolean; readonly backing: readonly (readonly boolean[])[] | null };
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
  // the selected ones. The photo keeps its own colours; a chosen room turns
  // the accent colour in every view.
  const allRooms = state.labelsVisible || colours;
  if (allRooms || selectedNames.size) {
    const slots = colours ? roomSlots(scene.metadata.rooms, meters) : null;
    const chosen = palette.accent.map((value, index) => Math.round((value + palette.roomFill[index]!) / 2)) as unknown as Channel;
    const height = 0.2 * meters;
    const boundaries: { rings: Ring[]; colour: Channel; selected: boolean }[] = [];
    for (const room of scene.metadata.rooms) {
      const selected = selectedNames.has(room.name.toLocaleLowerCase());
      if (!allRooms && !selected) continue;
      const rings = [fromCells(room.boundary, Math.max(1, Math.ceil(room.boundary.length / 512)))];
      if (slots) {
        const colour = palette.forced ? palette.roomFill : selected ? chosen : roomFill(slots.get(room.id)!, palette.roomFill);
        shapes.push({ kind: "fill", rings, colour, alpha: .94, height });
        boundaries.push({ rings, colour, selected });
        continue;
      }
      if (selected && !palette.forced) shapes.push({ kind: "fill", rings, colour: palette.accent, alpha: .5, height });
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
        outline(edge.rings, opposite, 1, selected ? 7 : 4, height);
        outline(edge.rings, strong, 1, selected ? 5 : 2, height);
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
    if (state.liveCoverage && !state.wifiSignal && state.activity === "cleaning") {
      for (const [kind, colour] of PASSES) {
        const rings = state.liveCoverage[kind].map(fromMeters);
        if (!rings.length) continue;
        shapes.push({kind: "fill", rings, colour, alpha: .66, height: .24 * meters});
        outline(rings, palette.text, .95, kind === "both" ? 3 : 1.25, .24 * meters, kind === "mop");
        if (kind === "both") outline(rings, palette.plate, 1, 1, .24 * meters);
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

  // Read-only, in the Matic app's fills (zone-style.ts). A white
  // pass-through fill is edged in the text colour; a zone of unknown kind
  // gets only that dashed edge.
  for (const zone of visibleZones(state) ?? []) {
    const rings = [zone.outline, ...zone.holes].map(fromMeters);
    const { colour, dashed } = zoneStyle(zone.kind);
    if (colour) shapes.push({ kind: "fill", rings, colour, alpha: ZONE_FILL_ALPHA, height: 0 });
    outline(rings, colour && !dashed ? colour : palette.text, colour ? .9 : .6, 1.5, 0, dashed);
  }

  const trail = trailVisible(state) ? trailUpTo(state.trail!, state.trailPoint) : null;
  if (trail) {
    // The recorder breaks the path where the robot went unseen or jumped
    // (trail-path.ts). A lone point is a dot.
    const segments = trail.segments.filter((segment) => segment.length);
    const paths = segments.map(fromMeters);
    const backing = backingLinks(trail)?.filter((_, index) => trail.segments[index]!.length) ?? null;
    const stroke = (rings: readonly Ring[], colour: Channel, width: number, trail?: StrokeShape["trail"]): void => {
      if (rings.length) shapes.push({ kind: "stroke", rings, closed: false, colour, alpha: 1, width, dashed: false, height: 0, scaled: true,
        ...(trail ? { trail } : {}) });
    };
    // The rest of a replayed path stays faint underneath, so the trail up to the dot stands out.
    if (trail !== state.trail) shapes.push({ kind: "stroke", rings: state.trail!.segments.filter((segment) => segment.length).map(fromMeters),
      closed: false, colour: palette.text, alpha: .4, width: TRAIL_SETTLED_WIDTH, dashed: false, height: 0, scaled: true });
    // The dark edge thins with the trail, so settled travel doesn't cover the floor.
    const outline = (width: number): number => width * 1.375 + .75;
    if (palette.forced) {
      stroke(paths, palette.plate, outline(TRAIL_WIDTH));
      stroke(paths, palette.text, TRAIL_WIDTH);
    } else if (batchTrail) {
      const track = { ages: trailAges(segments), backing };
      stroke(paths, TRAIL_EDGE, outline(TRAIL_WIDTH), { ...track, settledWidth: outline(TRAIL_SETTLED_WIDTH) });
      stroke(paths, TRAIL_EDGE, TRAIL_WIDTH, { ...track, settledWidth: TRAIL_SETTLED_WIDTH, coloured: true });
    } else {
      const runs = trailAgeRuns(segments).map(({ age, runs }) => [runs.map(fromMeters), age] as const);
      for (const [rings, age] of runs) stroke(rings, TRAIL_EDGE, outline(trailWidth(age)));
      for (const [rings, age] of runs) stroke(rings, trailColour(age), trailWidth(age));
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
    }
  }
  return shapes;
};
