import type { SceneMetadata, SceneRoom } from "./backend-contracts";
import type { RouteMarks, RouteStopMark } from "./photo-route-marks";
import type { GalleryRoute, GalleryViewpoint } from "./photo-gallery-data";
import type { Stop } from "./tour-camera";
import { pointInPolygon } from "./renderer-math";

/** A tap this near a saved viewpoint, in metres, means the viewpoint and not its room. */
const VIEWPOINT_REACH = 0.4;

interface Point { readonly x: number; readonly y: number }

const metres = (map: SceneMetadata, [x, y]: readonly [number, number]): readonly [number, number] =>
  [(x + map.origin[0]) * map.metersPerCell, (y + map.origin[1]) * map.metersPerCell];

/** The rooms of a map that can be told apart and drawn. */
export const mapRooms = (map: SceneMetadata): readonly SceneRoom[] =>
  map.rooms.filter((room) => room.identityVerified && room.boundary.length >= 3);

/** The one room a point in metres lies in; none where outlines overlap or end. */
export function roomAt(map: SceneMetadata, point: Point): SceneRoom | null {
  const x = point.x / map.metersPerCell - map.origin[0];
  const y = point.y / map.metersPerCell - map.origin[1];
  const hits = map.rooms.filter((room) => pointInPolygon(x, y, room.boundary));
  return hits.length === 1 && hits[0]!.identityVerified ? hits[0]! : null;
}

/** A room's label point in metres. An L-shaped room can have it outside its outline. */
export const roomCenter = (map: SceneMetadata, room: SceneRoom): Point => {
  const [x, y] = metres(map, room.center);
  return { x, y };
};

/** What a tap means to a check being built: a saved viewpoint, else a room, else nothing. */
export function tapped(map: SceneMetadata, views: readonly GalleryViewpoint[], point: Point): GalleryViewpoint | SceneRoom | null {
  const near = (view: GalleryViewpoint) => Math.hypot(view.x - point.x, view.y - point.y);
  const view = [...views].sort((a, b) => near(a) - near(b))[0];
  return view && near(view) <= VIEWPOINT_REACH ? view : roomAt(map, point);
}

/** The check as the map draws it. */
export function routeMarks(
  map: SceneMetadata, views: readonly GalleryViewpoint[], stops: readonly Stop[], selected: Stop | null, blocked: readonly string[],
): RouteMarks {
  const rooms = new Map(mapRooms(map).map((room) => [room.id, { center: roomCenter(map, room), outline: room.boundary.map((point) => metres(map, point)) }]));
  return {
    stops: stops.flatMap((stop): RouteStopMark[] => {
      const view = "viewpoint" in stop ? views.find((item) => item.id === stop.viewpoint) : stop.pose;
      const room = rooms.get("room" in stop ? stop.room : (view as GalleryViewpoint | undefined)?.roomId ?? "");
      if (!room) return [];
      const { x, y } = view ?? room.center;
      return [{ x, y, heading: view?.heading ?? null, count: stop.look_around ?? 1, outline: room.outline, active: stop === selected }];
    }),
    closed: blocked.flatMap((id) => {
      const room = rooms.get(id);
      return room ? [room.outline] : [];
    }),
  };
}

/** Rooms in an order that visits the nearest one next, starting from the last stop. */
export function nearestOrder(map: SceneMetadata | null, ids: readonly string[], from: Point | null): string[] {
  const rooms = new Map((map ? mapRooms(map) : []).map((room) => [room.id, roomCenter(map!, room)]));
  const left = ids.filter((id) => rooms.has(id));
  const ordered: string[] = [];
  let at = from;
  while (left.length) {
    const here = at;
    const next = here
      ? left.reduce((best, id) => distance(rooms.get(id)!, here) < distance(rooms.get(best)!, here) ? id : best)
      : left[0]!;
    left.splice(left.indexOf(next), 1);
    ordered.push(next);
    at = rooms.get(next)!;
  }
  return [...ordered, ...ids.filter((id) => !rooms.has(id))];
}

const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

/** A saved route's stops, ready to edit or check on the map shown now. */
export const routeStops = (route: GalleryRoute, mapKey: string): Stop[] => route.stops.map((stop) =>
  stop.viewpointId !== null ? { viewpoint: stop.viewpointId, look_around: stop.lookAround }
    : stop.spot ? { room: stop.roomId, pose: { ...stop.spot, map_session_key: mapKey }, look_around: stop.lookAround }
    : { room: stop.roomId });
