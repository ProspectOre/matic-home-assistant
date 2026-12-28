import type { AreaCircle, FloorHazard } from "./backend-contracts";
import type { WorkspaceState } from "./contracts";
import type { MapPoint } from "./renderer-camera";
import { visibleZones } from "./renderer-overlays";

export type Translate = (key: string, fallback: string, placeholders?: Readonly<Record<string, string | number>>) => string;
type Kind = FloorHazard["kind"];

interface HazardStyle {
  readonly emoji: string;
  readonly label: (t: Translate) => string;
  readonly one: (t: Translate, place: string) => string;
  readonly several: (t: Translate, place: string, count: string) => string;
}

const STYLES: Readonly<Record<Kind, HazardStyle>> = {
  pet_waste: {
    emoji: "💩",
    label: (t) => t("v4_hazard_pet_waste", "Pet waste"),
    one: (t, place) => t("v4_hazard_pet_waste_in_one", "Pet waste in {place}", { place }),
    several: (t, place, count) => t("v4_hazard_pet_waste_in", "Pet waste in {count} spots in {place}", { place, count }),
  },
  cord: {
    emoji: "🔌",
    label: (t) => t("v4_hazard_cord", "Cord"),
    one: (t, place) => t("v4_hazard_cord_in_one", "1 cord in {place}", { place }),
    several: (t, place, count) => t("v4_hazard_cord_in", "{count} cords in {place}", { place, count }),
  },
  cloth: {
    emoji: "👕",
    label: (t) => t("v4_hazard_cloth", "Cloth"),
    one: (t, place) => t("v4_hazard_cloth_in_one", "1 piece of cloth in {place}", { place }),
    several: (t, place, count) => t("v4_hazard_cloth_in", "{count} pieces of cloth in {place}", { place, count }),
  },
};

/** Most urgent first. */
export const HAZARD_KINDS = Object.keys(STYLES) as readonly Kind[];
export const PIN_RADIUS = 14;
const PIN_FONT = '17px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';

export const hazardLabel = (kind: Kind, t: Translate): string => STYLES[kind].label(t);
export const hazardEmoji = (kind: Kind): string => STYLES[kind].emoji;

/** The items on the live map, shown with its zones. */
export const visibleHazards = (state: WorkspaceState): readonly FloorHazard[] =>
  visibleZones(state) ? state.resources.areas.value?.hazards ?? [] : [];

/** Each item as its emoji on a white disc, above everything the robot can drive over. */
export const drawHazards = (context: CanvasRenderingContext2D, state: WorkspaceState, project: (x: number, y: number) => MapPoint | null): void => {
  // The most urgent, first in the list, goes on top where two overlap.
  for (const { kind, x, y } of [...visibleHazards(state)].reverse()) {
    const at = project(x, y);
    if (!at) continue;
    context.save();
    context.beginPath();
    context.arc(at.x, at.y, PIN_RADIUS, 0, Math.PI * 2);
    context.fillStyle = "#ffffff";
    context.shadowColor = "rgb(0 0 0 / 45%)";
    context.shadowBlur = 5;
    context.shadowOffsetY = 1;
    context.fill();
    context.shadowColor = "transparent";
    context.lineWidth = 1;
    context.strokeStyle = "#1f2022";
    context.stroke();
    context.font = PIN_FONT;
    context.textAlign = "center";
    context.textBaseline = "alphabetic";
    context.fillStyle = "#1f2022";
    // Emoji fonts sit differently on the line, so centre what is drawn.
    const { actualBoundingBoxAscent: up, actualBoundingBoxDescent: down } = context.measureText(hazardEmoji(kind));
    context.fillText(hazardEmoji(kind), at.x, at.y + (up - down) / 2);
    context.restore();
  }
};

interface Places {
  readonly rooms: readonly { readonly roomId: string; readonly name: string }[];
  readonly areas: readonly { readonly name: string; readonly circles: readonly AreaCircle[] }[];
}

export interface TidyUpLine {
  readonly emoji: string;
  readonly text: string;
}

/** One line for each kind and place a clean will reach, such as "2 cords in Living Room". */
export const tidyUpLines = (hazards: readonly FloorHazard[], { rooms, areas }: Places, t: Translate, locale: string): TidyUpLine[] => {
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
  return HAZARD_KINDS.flatMap((kind) => [...counts.values()].filter((found) => found.kind === kind).map(({ place, count }) => ({
    emoji: hazardEmoji(kind),
    text: count === 1 ? STYLES[kind].one(t, place) : STYLES[kind].several(t, place, new Intl.NumberFormat(locale).format(count)),
  })));
};
