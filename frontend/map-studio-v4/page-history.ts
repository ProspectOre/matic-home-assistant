import type { ReactiveController, ReactiveControllerHost } from "lit";

/**
 * Browser Back inside a space whose pages the workspace state doesn't know,
 * such as Photos. Each open page adds an entry that keeps the layer marker
 * under it, so layer-history.ts takes Back from one page to the next for a pop
 * that closes no layer. The shell sends Escape as "matic-space-back", which
 * closes one page, and the space's own tab as "matic-space-root", which leaves
 * every page at once.
 */
export class PageHistory implements ReactiveController {
  #connected = false;
  #entries = 0;
  /** Closed pages' entries are being stepped back over; popstate ends it. */
  #closing = false;
  #layer: number | undefined;
  #settle: number | undefined;

  constructor(private readonly host: ReactiveControllerHost, readonly depth: () => number, private readonly back: (all?: boolean) => void) {
    host.addController(this);
  }

  hostConnected(): void {
    this.#connected = true;
    window.clearTimeout(this.#settle);
    window.addEventListener("popstate", this.#popState);
    window.addEventListener("matic-space-root", this.#root);
    window.addEventListener("matic-space-back", this.#escape);
  }

  // Leaving the space drops its pages' entries, once any traversal the space
  // change itself began has landed. An entry pushed since then stays on top.
  hostDisconnected(): void {
    this.#connected = false;
    window.removeEventListener("popstate", this.#popState);
    window.removeEventListener("matic-space-root", this.#root);
    window.removeEventListener("matic-space-back", this.#escape);
    const entries = this.#entries;
    this.#entries = 0;
    this.#closing = false;
    if (entries) this.#settle = window.setTimeout(() => {
      if (history.state?.maticPage === entries && history.state.maticMapLayer?.depth === this.#layer) history.go(-entries);
    }, 100);
  }

  hostUpdated(): void {
    // An update can still run after the space is left, and a page opened now
    // would have its new entry taken by the step still under way.
    if (!this.#connected || this.#closing) return;
    const depth = this.depth();
    if (depth < this.#entries) {
      const steps = depth - this.#entries;
      this.#entries = depth;
      this.#closing = true;
      history.go(steps);
    }
    while (this.#entries < depth) {
      this.#entries += 1;
      history.pushState({ ...history.state, maticPage: this.#entries }, "");
      this.#layer = history.state.maticMapLayer?.depth;
    }
  }

  readonly #root = (): void => { if (this.#entries) this.back(true); };

  // A press during the step back is part of the press that began it.
  readonly #escape = (event: Event): void => {
    if (!this.#entries && !this.#closing) return;
    event.preventDefault();
    if (!this.#closing) this.back();
  };

  readonly #popState = (): void => {
    const page = history.state?.maticPage ?? 0;
    if (this.#closing) {
      this.#closing = false;
      this.#entries = Math.min(this.#entries, page);
      this.host.requestUpdate();
      return;
    }
    if (page >= this.#entries) return;
    this.#entries = page;
    // A page that can't be left now puts its entry back when it updates.
    this.back();
  };
}
