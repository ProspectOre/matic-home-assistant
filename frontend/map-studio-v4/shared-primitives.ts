import type { ResourceState, ResourceStamp } from "./contracts";

// docs/copy-style.md requires a loading line to time out with a recovery
// action: a chunk still loading after this long counts as failed (lazy-chunk.ts,
// EffectController). Twenty seconds matches the Locating timer.
export const CHUNK_TIMEOUT_MS = 20_000;

/** A failed or stalled effects chunk stays unavailable until the page reloads. */
export function loadEffectsChunk<T>(loading: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), CHUNK_TIMEOUT_MS); });
  return Promise.race([loading.catch(() => null), stalled]).finally(() => clearTimeout(timer));
}

export const clamp = (value: number, minimum: number, maximum: number): number =>
  Math.max(minimum, Math.min(maximum, value));

export const resource = <T>(
  status: "idle" | "loading" | "ready" | "empty" | "error",
  value: T | null,
  problem: string | null = null,
) => ({ status, value, problem } as const);

export const cancelLoading = <T>(value: ResourceState<T>): ResourceState<T> =>
  value.status === "loading" ? resource("idle", value.value) : value;

export const isAbort = (error: unknown): boolean =>
  error instanceof DOMException && error.name === "AbortError";

export const problemCode = (error: unknown, fallback: string): string => {
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return fallback;
};

export const sameCoherenceGeneration = (left: ResourceStamp, right: ResourceStamp): boolean =>
  left.entryKey === right.entryKey
  && left.generation === right.generation
  && left.floorKey === right.floorKey
  && left.missionKey === right.missionKey;
