// Custom-area decoding is loaded only when a workflow or pinned area needs it.
// Runtime helpers arrive from the backend so this module adds no startup edge.
import type { AreaOutline } from "./area-outline";
import type { AreaCircle, AreaBindingStatus, AreasCatalog, FloorHazard, MapZoneOverlay, SavedArea, Unchecked } from "./backend-contracts";
import type * as wire from "./backend-schema";
type AreaCatalogHelpers = typeof import("./plan-catalog").areaCatalogHelpers;
type AreaCatalogGeometry = Pick<typeof import("./area-outline"), "validOutline">;

const KINDS: readonly wire.ZoneKind[] = ["no_go", "stairs", "pass_through", "carpet", "hard_floor"];
const HAZARDS: readonly wire.HazardKind[] = ["pet_waste", "cord", "cloth"];

export const parseAreasCatalog = (value: unknown, helpers: AreaCatalogHelpers, geometry: AreaCatalogGeometry): AreasCatalog => {
  const { ContractError, objectValue, boundedString, boundedNumber, booleanValue,
    privatePath, parseRooms, parseCleaningMode, parseCoverage } = helpers;
  const { validOutline } = geometry;
  const parseOutline = (value: unknown): AreaOutline | null => {
    if (value === undefined || value === null) return null;
    if (!Array.isArray(value) || value.length < 3 || value.length > 64) throw new ContractError("invalid-area-outline");
    const outline: AreaOutline = { closed: true, points: value.map((p) => {
      const point: Unchecked<wire.AreaPoint> = objectValue(p, "invalid-area-outline");
      if (typeof point.x !== "number" || typeof point.y !== "number") throw new ContractError("invalid-area-outline");
      return { x: point.x, y: point.y };
    }) };
    if (!validOutline(outline)) throw new ContractError("invalid-area-outline");
    return outline;
  };

  const parseCircle = (value: unknown): AreaCircle => {
    const circle: Unchecked<AreaCircle> = objectValue(value, "invalid-area-circle");
    return {
      x: boundedNumber(circle.x, -1_000_000, 1_000_000, "invalid-area-circle"),
      y: boundedNumber(circle.y, -1_000_000, 1_000_000, "invalid-area-circle"),
      radius: boundedNumber(circle.radius, 0.05, 2.5, "invalid-area-circle"),
    };
  };

  const bindingStatus = (value: unknown): AreaBindingStatus => {
    if (value === "current" || value === "review" || value === "stale") return value;
    return "unknown";
  };

  const parseRing = (value: unknown): (readonly [number, number])[] => {
    if (!Array.isArray(value) || value.length < 3 || value.length > 4096) throw new ContractError("invalid-zone");
    return value.map((p) => {
      if (!Array.isArray(p) || p.length !== 2) throw new ContractError("invalid-zone");
      return [
        boundedNumber(p[0], -1_000_000, 1_000_000, "invalid-zone"),
        boundedNumber(p[1], -1_000_000, 1_000_000, "invalid-zone"),
      ] as const;
    });
  };
  const parseIds = (value: unknown): string[] => {
    if (!Array.isArray(value) || value.length > 256) throw new ContractError("invalid-zone");
    return value.map((id) => boundedString(id, 128, "invalid-zone"));
  };
  const parseZone = (value: unknown): MapZoneOverlay => {
    const zone: Unchecked<wire.MapZoneOverlay> = objectValue(value, "invalid-zone");
    if (!Array.isArray(zone.holes) || zone.holes.length > 64) throw new ContractError("invalid-zone");
    return {
      kind: KINDS.find((kind) => kind === zone.kind) ?? "unknown",
      outline: parseRing(zone.outline),
      holes: zone.holes.map(parseRing),
      roomIds: parseIds(zone.room_ids),
      areaIds: parseIds(zone.area_ids),
      region: typeof zone.region === "string" ? boundedString(zone.region, 128, "invalid-zone") : null,
    };
  };

  // A kind this version doesn't know has no words or pin here, so it is left out.
  const parseHazard = (value: unknown): FloorHazard[] => {
    const hazard: Unchecked<wire.FloorHazardItem> = objectValue(value, "invalid-hazard");
    const kind = HAZARDS.find((known) => known === hazard.kind);
    return kind ? [{
      id: boundedString(hazard.id, 128, "invalid-hazard"),
      kind,
      x: boundedNumber(hazard.x, -1_000_000, 1_000_000, "invalid-hazard"),
      y: boundedNumber(hazard.y, -1_000_000, 1_000_000, "invalid-hazard"),
      roomId: hazard.room_id === null ? null : boundedString(hazard.room_id, 128, "invalid-hazard"),
      room: hazard.room === null ? null : boundedString(hazard.room, 128, "invalid-hazard"),
      foundAt: boundedString(hazard.found_at, 64, "invalid-hazard"),
    }] : [];
  };

  const payload: Unchecked<wire.AreasCatalog> = objectValue(value, "invalid-areas");
  if (!Array.isArray(payload.areas) || payload.areas.length > 256) {
    throw new ContractError("invalid-area-list");
  }
  const floorToken = payload.floor_token === undefined
    ? undefined : boundedString(payload.floor_token, 64, "invalid-area-floor-token");
  if (floorToken !== undefined && !/^[0-9a-f]{64}$/u.test(floorToken)) {
    throw new ContractError("invalid-area-floor-token");
  }
  return {
    sceneUrl: privatePath(payload.scene_url, "invalid-area-scene-url"),
    ...(floorToken === undefined ? {} : { floorToken }),
    rooms: parseRooms(payload.rooms, true),
    areas: payload.areas.map((candidate) => {
      const area: Unchecked<wire.SavedArea> = objectValue(candidate, "invalid-area");
      if (!Array.isArray(area.circles) || area.circles.length > 512) {
        throw new ContractError("invalid-area-circles");
      }
      return {
        id: boundedString(area.id, 128, "invalid-area-id"),
        name: boundedString(area.name, 128, "invalid-area-name"),
        circles: area.circles.map(parseCircle),
        outline: parseOutline(area.outline),
        cleaningMode: parseCleaningMode(area.cleaning_mode),
        coverageSetting: parseCoverage(area.coverage_setting),
        status: bindingStatus(area.status),
        canRebind: booleanValue(area.can_rebind, "invalid-area-rebind"),
      } satisfies SavedArea;
    }),
    zones: payload.zones === undefined ? []
      : Array.isArray(payload.zones) && payload.zones.length <= 128 ? payload.zones.map(parseZone)
        : (() => { throw new ContractError("invalid-zone"); })(),
    hazards: payload.hazards === undefined ? []
      : Array.isArray(payload.hazards) && payload.hazards.length <= 128 ? payload.hazards.flatMap(parseHazard)
        : (() => { throw new ContractError("invalid-hazard"); })(),
  };
};

export async function readAreas(value: unknown): Promise<AreasCatalog> {
  const [{ areaCatalogHelpers }, geometry] = await Promise.all([import("./plan-catalog"), import("./area-outline")]);
  return parseAreasCatalog(value, areaCatalogHelpers, geometry);
}
