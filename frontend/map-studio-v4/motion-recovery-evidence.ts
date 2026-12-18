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

export function quietCovers(store: WorkspaceStore, p: HassProjection, fence: number, now: number): boolean {
  const sample = quiet.get(store);
  return !!sample && sample.entry === p.entryKey && sample.user === p.userKey
    && sample.generation === store.value.generation && fence <= sample.through && now >= sample.checkedAt && now - sample.checkedAt < 10_000;
}
