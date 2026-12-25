import type { SceneMetadata, SceneRoom } from "./backend-contracts";
import type { RouteMarks, RouteStopMark } from "./photo-route-marks";
import type { GalleryRoute, GalleryViewpoint } from "./photo-gallery-data";
import type { Stop } from "./tour-camera";
import { pointInPolygon } from "./renderer-math";

/** A tap this near a spot, in metres, means that spot and not a new one. */
const SPOT_REACH = 0.3;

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

/** A room's label point in metres, or for an L-shaped room labelled outside its outline, a point well inside it. */
export const roomCenter = (map: SceneMetadata, room: SceneRoom): Point => {
  const label = metres(map, room.center);
  const at = ([x, y]: readonly [number, number]): Point => ({ x, y });
  if (pointInPolygon(room.center[0], room.center[1], room.boundary)) return at(label);
  const corners = room.boundary;
  const [xs, ys] = [corners.map(([x]) => x), corners.map(([, y]) => y)];
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  let best: readonly [number, number] = room.center, clear = -1;
  for (let column = 0.5; column < 16; column += 1) for (let row = 0.5; row < 16; row += 1) {
    const x = left + (right - left) * column / 16, y = top + (bottom - top) * row / 16;
    if (!pointInPolygon(x, y, corners)) continue;
    const gap = Math.min(...corners.map(([ax, ay], index) => {
      const [bx, by] = corners[(index + 1) % corners.length]!;
      const along = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2 || 1)));
      return Math.hypot(x - ax - along * (bx - ax), y - ay - along * (by - ay));
    }));
    if (gap > clear) [best, clear] = [[x, y], gap];
  }
  return at(metres(map, best));
};

export const facing = (from: Point, to: Point): number => Math.atan2(to.y - from.y, to.x - from.x);

/** From a new spot the camera looks to the room's farthest corner, so the first photo shows the room and not a wall. */
export const across = (map: SceneMetadata, room: SceneRoom, from: Point): number =>
  facing(from, room.boundary.map((corner) => metres(map, corner)).map(([x, y]) => ({ x, y }))
    .reduce((far, corner) => distance(from, corner) > distance(from, far) ? corner : far));

/** The nearest of `spots` a tap means, if it is close enough to mean one. */
export function nearest<T>(spots: readonly T[], point: Point, at: (spot: T) => Point | null): T | null {
  let best: T | null = null, reach = SPOT_REACH;
  for (const spot of spots) {
    const place = at(spot), away = place ? distance(place, point) : Infinity;
    if (away <= reach) [best, reach] = [spot, away];
  }
  return best;
}

/** Where a stop stands and faces; a saved trip's room without a spot has its middle and no direction. */
export function stopPlace(map: SceneMetadata, views: readonly GalleryViewpoint[], stop: Stop): (Point & { readonly heading: number | null }) | null {
  const spot = "viewpoint" in stop ? views.find((item) => item.id === stop.viewpoint) : stop.pose;
  if (spot) return { x: spot.x, y: spot.y, heading: spot.heading };
  const room = "room" in stop ? mapRooms(map).find(({ id }) => id === stop.room) : undefined;
  return room ? { ...roomCenter(map, room), heading: null } : null;
}

/** The trip as the map draws it. */
export const routeMarks = (
  map: SceneMetadata, views: readonly GalleryViewpoint[], stops: readonly Stop[], selected: Stop | null, blocked: readonly string[],
): RouteMarks => ({
  stops: stops.flatMap((stop): RouteStopMark[] => {
    const place = stopPlace(map, views, stop);
    return place ? [{ ...place, count: stop.look_around ?? 1, active: stop === selected }] : [];
  }),
  closed: mapRooms(map).filter(({ id }) => blocked.includes(id)).map((room) => room.boundary.map((point) => metres(map, point))),
});

const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

/** A saved route's stops, ready to edit or start on the map shown now. */
export const routeStops = (route: GalleryRoute, mapKey: string): Stop[] => route.stops.map((stop) =>
  stop.viewpointId !== null ? { viewpoint: stop.viewpointId, look_around: stop.lookAround }
    : stop.spot ? { room: stop.roomId, pose: { ...stop.spot, map_session_key: mapKey }, look_around: stop.lookAround }
    : { room: stop.roomId });
