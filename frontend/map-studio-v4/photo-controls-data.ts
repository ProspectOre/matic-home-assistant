import type { LiveStop, TourProgress } from "./tour-live";

export interface Settings {
  progress?: TourProgress | null;
  revision: string;
  allowed: boolean;
  blocked: string[];
  seconds: number;
  rooms: Record<string, string>;
  tasks: Record<string, string>;
  refusal?: string | null;
  running: boolean;
  wait: number;
  vacuum: string | null;
  button: string | null;
}

const liveStop = (stop: LiveStop | null) => !!stop && typeof stop.name === "string"
  && ["saved", "now", "waiting", "missed"].includes(stop.state)
  && Array.isArray(stop.photos) && stop.photos.length <= 4 && stop.photos.every(id => typeof id === "string" && id !== "");

export function settings(value: unknown): Settings {
  const s = value as Settings;
  const names = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every(x => typeof x === "string");
  if (!s || !names(s.rooms) || !names(s.tasks) || typeof s.revision !== "string" ||
    !Array.isArray(s.blocked) || !s.blocked.every(id => typeof id === "string") ||
    typeof s.allowed !== "boolean" || typeof s.running !== "boolean" ||
    !Number.isInteger(s.seconds) || !Number.isInteger(s.wait) ||
    (s.vacuum !== null && !/^vacuum\.[a-z0-9_]+$/.test(s.vacuum)) ||
    (s.button !== null && !/^button\.[a-z0-9_]+$/.test(s.button))) throw new Error("invalid-controls");
  const p = s.progress;
  if (p && (typeof p.id !== "string" || !p.id || !Number.isInteger(p.saved) || !Number.isInteger(p.total)
    || p.total < 1 || p.total > 12 || p.saved < 0 || p.saved > p.total
    || ![p.current, p.next, p.route].every(label => label === null || typeof label === "string")
    || !["preparing","visiting","analyzing","finishing","requesting_dock"].includes(p.phase)
    || !Array.isArray(p.stops) || p.stops.length > 12 || !p.stops.every(liveStop))) {
    return {...s, progress:null};
  }
  return s;
}

/** Why Start is off, when the screen doesn't already say so. */
export const startHeld = (t: (key: string, fallback: string) => string, check: {
  readonly connected: boolean; readonly stops: number; readonly valid: boolean; readonly waiting: boolean;
  readonly asks: boolean; readonly question: string; readonly consent: boolean;
}): string | null => {
  if (!check.connected) return t("v4_live_reconnect", "Reconnecting to the robot…");
  if (!check.stops) return t("v4_photo_why_empty", "Can't start until you add a stop.");
  if (!check.valid || check.waiting || !check.asks) return null;
  if (!check.question.trim()) return t("v4_photo_why_question", "Can't start until you write a question for the AI task.");
  return check.consent ? null : t("v4_photo_why_consent", "Can't start until you allow sharing photos with the AI task.");
};
