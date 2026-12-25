import type { AreaCircle, MapZoneOverlay } from "./backend-contracts";
import type { EditableZoneKind } from "./backend-schema";
import type { Channel } from "./theme-probe";

type Translate = (key: string, fallback: string) => string;

/** A zone being drawn on the map `mapKey` names, in place of a custom area. */
export interface ZoneTask {
  readonly kind: EditableZoneKind;
  readonly mapKey: string;
  readonly busy?: boolean;
  /** The robot was asked and there is nothing left to draw: the screen closes when it is next shown. */
  readonly done?: boolean;
  /** Why the robot didn't get this drawing: a translation key and its English text. */
  readonly refused?: { readonly reason: readonly [string, string]; readonly circles: readonly AreaCircle[] };
}

/**
 * How each zone kind draws and reads. The fills are the Matic app's own: every
 * zone at 30% opacity, no-go red, stairs orange and pass-through white (app
 * 1.167.0's map renderer). The app gives pass-through no edge, which leaves
 * white on a light map hard to see, so it gets a dashed edge here.
 */
interface ZoneStyle {
  readonly colour: Channel | null;
  readonly dashed: boolean;
  readonly label: [string, string];
  readonly note: [string, string];
  /** What a room or area that overlaps the zone loses, if anything. */
  readonly overlap: [string, string] | null;
}

const STYLES: Readonly<Record<MapZoneOverlay["kind"], ZoneStyle>> = {
  no_go: {
    colour: [203, 50, 3],
    dashed: false,
    label: ["v4_key_no_go", "No-go zone"],
    note: ["v4_zone_no_go_note", "The robot never goes in."],
    overlap: ["v4_zone_overlap", "Overlaps a no-go zone · The robot skips that part"],
  },
  stairs: {
    colour: [251, 105, 69],
    dashed: false,
    label: ["v4_key_stairs", "Stairs"],
    note: ["v4_zone_stairs_note", "The robot stays off the stairs."],
    overlap: ["v4_zone_overlap_stairs", "Overlaps stairs · The robot skips that part"],
  },
  pass_through: {
    colour: [255, 255, 255],
    dashed: true,
    label: ["v4_key_pass_through", "Pass-through zone"],
    note: ["v4_zone_pass_through_note", "The robot drives through without cleaning."],
    overlap: ["v4_zone_overlap_pass_through", "Crosses a pass-through zone · The robot doesn't clean that part"],
  },
  // Where a person told the robot what the floor is, so nothing is lost there.
  carpet: {
    colour: [166, 103, 48],
    dashed: true,
    label: ["v4_key_carpet_zone", "Carpet zone"],
    note: ["v4_zone_carpet_note", "The robot treats this floor as carpet."],
    overlap: null,
  },
  hard_floor: {
    colour: [71, 128, 143],
    dashed: true,
    label: ["v4_key_hard_floor_zone", "Hard-floor zone"],
    note: ["v4_zone_hard_floor_note", "The robot treats this floor as hard floor."],
    overlap: null,
  },
  unknown: {
    colour: null,
    dashed: true,
    label: ["v4_key_robot_zone", "Zone set in the Matic app"],
    note: ["v4_zone_unknown_note", "This version doesn't know what this zone does."],
    overlap: null,
  },
};

/** Zones that say what the floor is; the robot still cleans there. */
export const isFloorZone = (kind: MapZoneOverlay["kind"]): boolean => kind === "carpet" || kind === "hard_floor";

export const ZONE_FILL_ALPHA = .3;

export const zoneStyle = (kind: MapZoneOverlay["kind"]): ZoneStyle => STYLES[kind];

export const zoneLabel = (kind: MapZoneOverlay["kind"], t: Translate): string => t(...STYLES[kind].label);

export const zoneNote = (kind: MapZoneOverlay["kind"], t: Translate): string => t(...STYLES[kind].note);

/** One line per kind of zone a room or area overlaps that costs it cleaning, in a fixed order. */
export const zoneOverlapNotes = (zones: readonly MapZoneOverlay[], overlaps: (zone: MapZoneOverlay) => boolean, t: Translate): string[] =>
  (Object.keys(STYLES) as MapZoneOverlay["kind"][]).flatMap((kind) => {
    const overlap = STYLES[kind].overlap;
    return overlap && zones.some((zone) => zone.kind === kind && overlaps(zone)) ? [t(...overlap)] : [];
  });
