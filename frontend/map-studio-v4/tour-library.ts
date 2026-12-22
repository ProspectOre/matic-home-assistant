import type { Stop } from "./tour-camera";

/** Where this browser keeps the last check a person ran without saving it as a route. */
export function lastCheckKey(user: string | null, entry: string, map: string | null) {
  return user && entry && map ? "matic:photo-check:v1:" + JSON.stringify([user,entry,map]) : null;
}

// Rebuild an allowlisted service payload. Never persist prompts, consent, results or photos.
function checked(value: unknown, map: string): Stop[] | null {
  if (!Array.isArray(value) || !value.length || value.length > 12) return null;
  const stops: Stop[] = [];
  let photos = 0;
  for (const stop of value) {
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
  return stops;
}

export function readLastCheck(key: string | null, map: string): Stop[] | null {
  if (!key) return null;
  try {
    return checked(JSON.parse(localStorage.getItem(key) ?? "null"), map);
  } catch { return null; }
}

/** Remember a check, or forget it with null. False when the browser refuses. */
export function writeLastCheck(key: string, map: string, stops: readonly Stop[] | null): boolean {
  try {
    if (!stops) localStorage.removeItem(key);
    else {
      const last = checked(stops, map);
      if (!last) return false;
      localStorage.setItem(key,JSON.stringify(last));
    }
    return true;
  } catch { return false; }
}
