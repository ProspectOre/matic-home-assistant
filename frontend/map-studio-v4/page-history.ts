import type { ReactiveController, ReactiveControllerHost } from "lit";

/** A step back over closed pages is under way, started by this space or one that has gone. */
let stepping = false;
/** The popstate events of those steps: none of them is a person's Back. */
const steps = new WeakSet<Event>();

/** Whether a popstate ends such a step, whichever listener hears it first. */
const isStep = (event: Event): boolean => {
  if (stepping) steps.add(event);
  stepping = false;
  return steps.has(event);
};

const stepBack = (entries: number): void => {
  stepping = true;
  // The space that steps may be gone when it lands.
  window.addEventListener("popstate", isStep, { once: true });
  history.go(-entries);
};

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
  /** Marks this space's entries, so leaving it never steps back over a later one's. */
  readonly #owner = Math.random().toString(36).slice(2);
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
    if (entries) this.#settle = window.setTimeout(() => {
      if (!stepping && history.state?.maticPage === entries && history.state.maticPageOwner === this.#owner && history.state.maticMapLayer?.depth === this.#layer) stepBack(entries);
    }, 100);
  }

  hostUpdated(): void {
    // An update can still run after the space is left, and a page opened now
    // would have its new entry taken by the step still under way.
    if (!this.#connected || stepping) return;
    const depth = this.depth();
    if (depth < this.#entries) {
      const closed = this.#entries - depth;
      this.#entries = depth;
      stepBack(closed);
      return;
    }
    while (this.#entries < depth) {
      this.#entries += 1;
      history.pushState({ ...history.state, maticPage: this.#entries, maticPageOwner: this.#owner }, "");
      this.#layer = history.state.maticMapLayer?.depth;
    }
  }

  readonly #root = (): void => { if (this.#entries) this.back(true); };

  // A press during the step back is part of the press that began it.
  readonly #escape = (event: Event): void => {
    if (!this.#entries && !stepping) return;
    event.preventDefault();
    if (!stepping) this.back();
  };

  readonly #popState = (event: Event): void => {
    const page = history.state?.maticPage ?? 0;
    if (isStep(event)) {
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
