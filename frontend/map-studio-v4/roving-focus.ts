import type { ReactiveController, ReactiveControllerHost } from "lit";

// Roving tabindex for toolbars and radio-style groups: exactly one item is in
// the tab order, arrow keys move focus between items. A `.ms-segmented`
// radiogroup passes `selectOnMove`: the checked radio is the one tab stop, and
// an arrow key checks the radio it lands on, as the WAI-ARIA radio group
// pattern asks. Every handled key calls
// preventDefault() -- the map's GestureController listens on an ancestor and
// orbits the camera on arrows, bailing only when `defaultPrevented` is set.

interface RovingFocusOptions {
  readonly container: () => HTMLElement | null;
  readonly items: string;
  readonly orientation?: "horizontal" | "vertical" | "both";
  readonly selectOnMove?: boolean;
  /** A tab list: focus coming from outside lands on the selected item, not the last one focused. */
  readonly enterSelected?: boolean;
  /** Skip items a style hides, such as controls a touch screen does not show. */
  readonly shownOnly?: boolean;
}

export class RovingFocusController implements ReactiveController {
  readonly #host: ReactiveControllerHost & HTMLElement;
  readonly #options: RovingFocusOptions;
  #container: HTMLElement | null = null;
  #current: HTMLElement | null = null;

  constructor(host: ReactiveControllerHost & HTMLElement, options: RovingFocusOptions) {
    this.#host = host;
    this.#options = options;
    host.addController(this);
  }

  hostConnected(): void {
    this.#host.addEventListener("focusin", this.#focusIn);
  }

  hostDisconnected(): void {
    this.#host.removeEventListener("focusin", this.#focusIn);
    this.#container?.removeEventListener("keydown", this.#keyDown);
    this.#container?.removeEventListener("focusout", this.#focusOut);
    this.#container = null;
    this.#current = null;
  }

  hostUpdated(): void {
    const container = this.#options.container();
    if (container !== this.#container) {
      this.#container?.removeEventListener("keydown", this.#keyDown);
      this.#container?.removeEventListener("focusout", this.#focusOut);
      container?.addEventListener("keydown", this.#keyDown);
      if (this.#options.enterSelected) container?.addEventListener("focusout", this.#focusOut);
      this.#container = container;
    }
    this.#sync();
  }

  // The enabled items. A held radio group keeps its tab stop: with `focusable`,
  // a `selectOnMove` group keeps its aria-disabled radios, which only arrow
  // selection skips.
  #items(focusable?: boolean): HTMLElement[] {
    const container = this.#container;
    if (!container) return [];
    const disabled = focusable && this.#options.selectOnMove ? ":disabled" : ":disabled, [aria-disabled='true']";
    return [...container.querySelectorAll<HTMLElement>(this.#options.items)]
      .filter((item) => !item.matches(disabled) && (!this.#options.shownOnly || item.getClientRects().length > 0));
  }

  #sync(): void {
    const items = this.#items(true);
    const checked = items.find((item) => item.matches("[aria-pressed='true'], [aria-checked='true'], [aria-selected='true']"));
    // A selectOnMove group's tab stop is its checked radio, else the last focused item.
    const active = (this.#options.selectOnMove && checked)
      || (this.#current && items.includes(this.#current) ? this.#current : checked ?? items[0] ?? null);
    this.#current = active;
    const all = this.#container?.querySelectorAll<HTMLElement>(this.#options.items) ?? [];
    for (const item of all) item.tabIndex = item === active ? 0 : -1;
  }

  readonly #focusIn = (event: FocusEvent): void => {
    const target = event.composedPath()[0];
    if (!(target instanceof HTMLElement) || !this.#container?.contains(target)) return;
    if (!target.matches(this.#options.items)) return;
    this.#current = target;
    this.#sync();
  };

  readonly #focusOut = (event: FocusEvent): void => {
    if (event.relatedTarget instanceof Node && this.#container?.contains(event.relatedTarget)) return;
    this.#current = null;
    this.#sync();
  };

  readonly #keyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const orientation = this.#options.orientation ?? "horizontal";
    const horizontal = orientation !== "vertical";
    const vertical = orientation !== "horizontal";
    const items = this.#items();
    if (!items.length) return;
    const origin = event.composedPath()[0];
    const index = Math.max(0, items.findIndex((item) => item === this.#current
      || (origin instanceof Node && item.contains(origin))));
    let next: number;
    const horizontalStep = this.#container
      && getComputedStyle(this.#container).direction === "rtl" ? -1 : 1;
    switch (event.key) {
      case "ArrowLeft": if (!horizontal) return; next = index - horizontalStep; break;
      case "ArrowRight": if (!horizontal) return; next = index + horizontalStep; break;
      case "ArrowUp": if (!vertical) return; next = index - 1; break;
      case "ArrowDown": if (!vertical) return; next = index + 1; break;
      case "Home": next = 0; break;
      case "End": next = items.length - 1; break;
      default: return;
    }
    event.preventDefault();
    const target = items[(next + items.length) % items.length];
    if (!target) return;
    this.#current = target;
    target.focus();
    if (this.#options.selectOnMove && target !== items[index]) target.click();
    this.#sync();
  };
}
