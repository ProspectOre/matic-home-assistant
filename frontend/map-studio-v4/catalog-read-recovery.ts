import { BackendError } from "./backend";
import { entryBoundaryKey } from "./backend-contracts";
import type { WorkspaceState } from "./contracts";

export const transientCatalogRead = (error: unknown): boolean =>
  error instanceof TypeError || error instanceof BackendError
    && (error.code === "request-timeout" || (error.status ?? 0) >= 500);

/** Retry ownership outlives an editor change; response admission still checks the editor. */
export function catalogReadScope(state: WorkspaceState): string {
  const entry = state.resources.entry;
  return entry ? JSON.stringify([state.owner?.userKey, state.generation, entryBoundaryKey(entry)]) : "";
}

/** Back off only failed reads. The existing catalog heartbeat drives recovery. */
export class CatalogReadRecovery {
  #pending: { scope: string; at: number; delay: number } | null = null;

  failed(scope: string, error: unknown): void {
    if (!transientCatalogRead(error)) {
      this.clear(scope);
      return;
    }
    const delay = this.#pending?.scope === scope ? Math.min(30_000, this.#pending.delay * 2) : 1_000;
    this.#pending = { scope, at: Date.now() + delay, delay };
  }

  due(scope: string): boolean {
    return this.#pending?.scope === scope && Date.now() >= this.#pending.at;
  }

  clear(scope: string): void {
    if (this.#pending?.scope === scope) this.#pending = null;
  }
}
