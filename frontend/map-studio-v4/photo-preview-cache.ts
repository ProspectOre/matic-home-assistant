import type { MaticBackend } from "./backend";

interface PreviewRead {
  readonly controller: AbortController;
  promise: Promise<Blob> | null;
  blob: Blob | null;
  expiresAt: number;
  subscribers: number;
}

interface PreviewCache {
  readonly reads: Map<string, PreviewRead>;
  bytes: number;
}

const CACHE_TTL_MS = 30_000;
const CACHE_LIMIT = 60;
const CACHE_BYTES = 16 * 1024 * 1024;
const previews = new WeakMap<MaticBackend, PreviewCache>();

const forget = (cache: PreviewCache, path: string): void => {
  const read = cache.reads.get(path);
  if (read?.blob) cache.bytes -= read.blob.size;
  cache.reads.delete(path);
};

/** Share Activity and Photos preview reads briefly without caching full photos. */
export const readPhotoPreview = (backend: MaticBackend, path: string, signal?: AbortSignal): Promise<Blob> => {
  if (signal?.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
  let cache = previews.get(backend);
  if (!cache) {
    cache = { reads: new Map(), bytes: 0 };
    previews.set(backend, cache);
  }
  let read = cache.reads.get(path);
  if (read?.blob && read.expiresAt <= Date.now()) {
    forget(cache, path);
    read = undefined;
  }
  if (!read) {
    const controller = new AbortController();
    const pending: PreviewRead = {
      controller, promise: null, blob: null, expiresAt: 0, subscribers: 0,
    };
    pending.promise = backend.photo(`${path}?thumbnail=1`, controller.signal).then((blob) => {
      if (cache!.reads.get(path) === pending) {
        pending.blob = blob;
        pending.promise = null;
        pending.expiresAt = Date.now() + CACHE_TTL_MS;
        if (blob.size > CACHE_BYTES) {
          pending.blob = null;
          forget(cache!, path);
        }
        else {
          cache!.bytes += blob.size;
          while (cache!.reads.size > CACHE_LIMIT || cache!.bytes > CACHE_BYTES) {
            const oldest = cache!.reads.keys().next().value;
            if (oldest === undefined) break;
            forget(cache!, oldest);
          }
        }
      }
      return blob;
    }).catch((error: unknown) => {
      if (cache!.reads.get(path) === pending) forget(cache!, path);
      throw error;
    });
    read = pending;
    cache.reads.set(path, read);
  }
  if (read.blob) return Promise.resolve(read.blob);
  read.subscribers += 1;
  const active = read;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", abort);
      active.subscribers -= 1;
      callback();
    };
    const abort = (): void => finish(() => {
      if (!active.blob && active.subscribers === 0) {
        active.controller.abort();
        if (cache!.reads.get(path) === active) forget(cache!, path);
      }
      reject(new DOMException("Aborted", "AbortError"));
    });
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    active.promise!.then((blob) => finish(() => resolve(blob)), (error: unknown) => finish(() => reject(error)));
  });
};
