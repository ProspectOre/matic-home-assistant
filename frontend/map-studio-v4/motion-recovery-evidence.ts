import type { HassProjection } from "./contracts";
import type { WorkspaceStore } from "./state";

type Evidence = {
  readonly entry: HassProjection["entryKey"];
  readonly user: HassProjection["userKey"];
  readonly generation: WorkspaceStore["value"]["generation"];
  readonly checkedAt: number;
  readonly through: number;
};

// A successful check is short-lived and applies only to the panel and the
// already-settled timestamp. It is not a reservation and cannot outvote one.
const quiet = new WeakMap<WorkspaceStore, Evidence>();
export const auxiliaryFences = (entry: string): readonly string[] =>
  ["matic.stop." + entry, "matic.toggle." + entry];
export const fenceTime = (key: string): number => Number(localStorage.getItem(key)) || 0;

export function rememberQuiet(store: WorkspaceStore, p: HassProjection, through: number): void {
  quiet.set(store, {
    entry: p.entryKey, user: p.userKey, generation: store.value.generation,
    checkedAt: Date.now(), through,
  });
}

export type ReadMotionStatus = (path: string, signal?: AbortSignal) => Promise<unknown>;

export async function readQuietMotion(entryId: string, read: ReadMotionStatus, signal?: AbortSignal): Promise<boolean> {
  const response = await read(`/api/matic_robot/motion_status/${encodeURIComponent(entryId)}`, signal);
  return !!response && typeof response === "object" && "quiet" in response && response.quiet === true;
}

export function quietCovers(store: WorkspaceStore, p: HassProjection, fence: number, now: number): boolean {
  const sample = quiet.get(store);
  return !!sample && sample.entry === p.entryKey && sample.user === p.userKey
    && sample.generation === store.value.generation && fence <= sample.through && now >= sample.checkedAt && now - sample.checkedAt < 10_000;
}

/** A later Start can recheck the same settled fence, never a newer command. */
export async function renewQuiet(store: WorkspaceStore, p: HassProjection, fence: number, at: number,
  current: () => boolean, read: ReadMotionStatus): Promise<boolean> {
  const sample = quiet.get(store);
  if (!sample || !p.entryKey || sample.entry !== p.entryKey || sample.user !== p.userKey
    || sample.generation !== store.value.generation || fence >= at || !current()) return false;
  // Reserve at least 750 ms for the next storage transaction, and never read
  // when the recorded evidence cannot cover the current auxiliary fences.
  const remaining = 2250 - (Date.now() - at);
  if (remaining <= 0) return false;
  try {
    if (Math.max(fence, ...auxiliaryFences(p.entryKey).map(fenceTime)) <= sample.through
      && await readQuietMotion(p.entryKey, read, AbortSignal.timeout(remaining))
      && current() && sample.generation === store.value.generation && quiet.get(store) === sample
      && Date.now() - at < 2250) {
      rememberQuiet(store, p, sample.through);
      return true;
    }
  } catch { /* An unavailable read leaves any old reservation untouched. */ }
  return false;
}
