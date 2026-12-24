import type { ReactiveController, ReactiveControllerHost } from "lit";

/**
 * Browser Back inside a space whose pages the workspace state doesn't know,
 * such as Photos. Each open page adds an entry that keeps the layer marker
 * under it, so layer-history.ts takes Back from one page to the next for a pop
 * that closes no layer.
 */
export class PageHistory implements ReactiveController {
  #entries = 0;
  #layer: number | undefined;
  #settle: number | undefined;

  constructor(host: ReactiveControllerHost, private readonly depth: () => number, private readonly back: () => void) {
    host.addController(this);
  }

  hostConnected(): void {
    window.clearTimeout(this.#settle);
    window.addEventListener("popstate", this.#popState);
  }

  // Leaving the space drops its pages' entries, once any traversal the space
  // change itself began has landed. An entry pushed since then stays on top.
  hostDisconnected(): void {
    window.removeEventListener("popstate", this.#popState);
    const entries = this.#entries;
    this.#entries = 0;
    if (entries) this.#settle = window.setTimeout(() => {
      if (history.state?.maticPage === entries && history.state.maticMapLayer?.depth === this.#layer) history.go(-entries);
    }, 100);
  }

  hostUpdated(): void {
    const depth = this.depth();
    if (depth < this.#entries) {
      const steps = depth - this.#entries;
      this.#entries = depth;
      history.go(steps);
    }
    while (this.#entries < depth) {
      this.#entries += 1;
      history.pushState({ ...history.state, maticPage: this.#entries }, "");
      this.#layer = history.state.maticMapLayer?.depth;
    }
  }

  readonly #popState = (): void => {
    const page = history.state?.maticPage ?? 0;
    if (page >= this.#entries) return;
    this.#entries = page;
    // A page that can't be left now puts its entry back when it updates.
    this.back();
  };
}
