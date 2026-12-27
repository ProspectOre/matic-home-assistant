import { mdiEmoticonPoop, mdiPowerPlug, mdiTshirtCrew } from "@mdi/js";
import type { MaticBackend } from "./backend";
import type { AreaCircle, FloorHazard } from "./backend-contracts";
import type { WorkspaceState } from "./contracts";
import type { MapPoint } from "./renderer-camera";
import { visibleZones } from "./renderer-overlays";

type Translate = (key: string, fallback: string, placeholders?: Readonly<Record<string, string | number>>) => string;
type Kind = FloorHazard["kind"];

interface HazardStyle {
  readonly glyph: string;
  readonly label: (t: Translate) => string;
  readonly one: (t: Translate, place: string) => string;
  readonly several: (t: Translate, place: string, count: string) => string;
}

const STYLES: Readonly<Record<Kind, HazardStyle>> = {
  pet_waste: {
    glyph: mdiEmoticonPoop,
    label: (t) => t("v4_hazard_pet_waste", "Pet waste"),
    one: (t, place) => t("v4_hazard_pet_waste_in_one", "Pet waste in {place}", { place }),
    several: (t, place, count) => t("v4_hazard_pet_waste_in", "Pet waste in {count} spots in {place}", { place, count }),
  },
  cord: {
    glyph: mdiPowerPlug,
    label: (t) => t("v4_hazard_cord", "Cord"),
    one: (t, place) => t("v4_hazard_cord_in_one", "1 cord in {place}", { place }),
    several: (t, place, count) => t("v4_hazard_cord_in", "{count} cords in {place}", { place, count }),
  },
  cloth: {
    glyph: mdiTshirtCrew,
    label: (t) => t("v4_hazard_cloth", "Cloth"),
    one: (t, place) => t("v4_hazard_cloth_in_one", "1 piece of cloth in {place}", { place }),
    several: (t, place, count) => t("v4_hazard_cloth_in", "{count} pieces of cloth in {place}", { place, count }),
  },
};

/** Most urgent first. */
export const HAZARD_KINDS = Object.keys(STYLES) as readonly Kind[];
/** A pin's fill and glyph, the same on the map and in its key. */
export const HAZARD_FILL = "#ffc233";
export const HAZARD_INK = "#1f2022";
const PIN_RADIUS = 12;

export const hazardLabel = (kind: Kind, t: Translate): string => STYLES[kind].label(t);
export const hazardGlyph = (kind: Kind): string => STYLES[kind].glyph;

/** The items on the live map, shown with its zones. */
export const visibleHazards = (state: WorkspaceState): readonly FloorHazard[] =>
  visibleZones(state) ? state.resources.areas.value?.hazards ?? [] : [];

/** Each item as a disc with its kind's glyph, above everything the robot can drive over. */
export const drawHazards = (context: CanvasRenderingContext2D, state: WorkspaceState, project: (x: number, y: number) => MapPoint | null): void => {
  for (const { kind, x, y } of visibleHazards(state)) {
    const at = project(x, y);
    if (!at) continue;
    context.save();
    context.translate(at.x, at.y);
    context.beginPath();
    context.arc(0, 0, PIN_RADIUS, 0, Math.PI * 2);
    context.fillStyle = HAZARD_FILL;
    context.fill();
    context.lineWidth = 1.5;
    context.strokeStyle = HAZARD_INK;
    context.stroke();
    context.scale(.625, .625);
    context.translate(-12, -12);
    context.fillStyle = HAZARD_INK;
    context.fill(new Path2D(hazardGlyph(kind)));
    context.restore();
  }
};

interface Places {
  readonly rooms: readonly { readonly roomId: string; readonly name: string }[];
  readonly areas: readonly { readonly name: string; readonly circles: readonly AreaCircle[] }[];
}

/** One line for each kind and place a clean will reach, such as "2 cords in Living Room". */
export const tidyUpLines = (hazards: readonly FloorHazard[], { rooms, areas }: Places, t: Translate, locale: string): string[] => {
  const counts = new Map<string, { readonly kind: Kind; readonly place: string; count: number }>();
  for (const { kind, x, y, roomId } of hazards) {
    const place = rooms.find((room) => room.roomId === roomId)?.name
      ?? areas.find(({ circles }) => circles.some((circle) => Math.hypot(circle.x - x, circle.y - y) <= circle.radius))?.name;
    if (place === undefined) continue;
    const key = `${kind} ${place}`;
    const found = counts.get(key) ?? { kind, place, count: 0 };
    found.count += 1;
    counts.set(key, found);
  }
  return HAZARD_KINDS.flatMap((kind) => [...counts.values()].filter((found) => found.kind === kind).map(({ place, count }) =>
    count === 1 ? STYLES[kind].one(t, place) : STYLES[kind].several(t, place, new Intl.NumberFormat(locale).format(count))));
};

/** Hides an item someone picked up; false when Home Assistant could not save that. */
export const pickUp = async (backend: MaticBackend, entryId: string, id: string): Promise<boolean> => {
  try {
    await backend.photoChange(`/api/matic_robot/floor_hazards/${encodeURIComponent(entryId)}/${encodeURIComponent(id)}`, { method: "DELETE" });
    return true;
  } catch (error) {
    // The map no longer has it: it is gone either way.
    return (error as { status?: unknown } | null)?.status === 404;
  }
};
