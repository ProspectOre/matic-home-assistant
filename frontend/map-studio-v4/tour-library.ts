import type { Stop } from "./tour-camera";

export type Route = {name: string; stops: Stop[]};
export type Tours = {saved: Route[]; last: Route | null};

export function tourKey(user: string | null, entry: string, map: string | null) {
  return user && entry && map ? "matic:tours:v1:" + JSON.stringify([user,entry,map]) : null;
}

// Rebuild an allowlisted service payload. Never persist prompts, consent, results or photos.
function route(value: unknown, map: string): Route | null {
  if (!value || typeof value !== "object" || !("stops" in value) || !("name" in value) ||
      typeof value.name !== "string" || value.name.length > 64 || !Array.isArray(value.stops) ||
      !value.stops.length || value.stops.length > 12) return null;
  const stops: Stop[] = [];
  let photos = 0;
  for (const stop of value.stops) {
    if (!stop || typeof stop !== "object" || ("room" in stop) === ("viewpoint" in stop)) return null;
    const id = stop.room ?? stop.viewpoint;
    const count = stop.look_around ?? 1;
    if (typeof id !== "string" || !id.trim() || id.length > 128 ||
        !Number.isInteger(count) || count < 1 || count > 4 || (photos += count) > 12) return null;
    if ("viewpoint" in stop) {
      if ("pose" in stop) return null;
      stops.push({viewpoint:id, look_around:count});
    } else if ("pose" in stop) {
      if (!stop.pose || stop.pose.map_session_key !== map) return null;
      const {x,y,heading} = stop.pose;
      if (![x,y,heading].every(Number.isFinite)) return null;
      stops.push({room:id, pose:{x,y,heading,map_session_key:map}, look_around:count});
    } else if (count === 1) stops.push({room:id});
    else return null;
  }
  return {name:value.name.trim(), stops};
}

export function readTours(key: string | null, map: string): Tours {
  const empty = {saved:[], last:null};
  if (!key) return empty;
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!Array.isArray(value?.saved)) return empty;
    const saved = value.saved.map((v: unknown) => route(v,map)).filter((v: Route | null) => v?.name);
    return {saved, last:route(value.last,map)};
  } catch { return empty; }
}

export function writeTours(key: string, map: string, tours: Tours): boolean {
  try {
    const saved = tours.saved.map(v => route(v,map));
    const last = route(tours.last,map);
    if (saved.some(v => !v?.name) || (tours.last && !last)) return false;
    if (!saved.length && !last) localStorage.removeItem(key);
    else localStorage.setItem(key,JSON.stringify({saved,last}));
    return true;
  } catch { return false; }
}
