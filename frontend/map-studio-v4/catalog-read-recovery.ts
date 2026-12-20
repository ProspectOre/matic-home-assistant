import { BackendError } from "./backend";

export const transientCatalogRead = (error: unknown): boolean =>
  error instanceof TypeError || error instanceof BackendError
    && (error.code === "request-timeout" || (error.status ?? 0) >= 500);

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
