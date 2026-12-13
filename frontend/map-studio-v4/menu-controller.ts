import type { ReactiveController, ReactiveControllerHost } from "lit";

type MenuHost = ReactiveControllerHost & HTMLElement & { readonly renderRoot: ParentNode };

/**
 * A menu button's open state (More actions, More for {room}): the first item takes focus on open, Escape closes it
 * back to its button, and focus or a press elsewhere closes it.
 */
export class MenuController implements ReactiveController {
  open = false;

  constructor(
    private readonly host: MenuHost,
    /** The wrapper holding the button and its menu. */
    private readonly root: string,
    /** The menu button, inside the wrapper. */
    private readonly launcher: string,
    private readonly inline = false,
  ) {
    host.addController(this);
  }

  hostConnected(): void {
    if (this.inline) this.host.addEventListener("click", this.#siblingClick, true);
    window.addEventListener("pointerdown", this.#outsidePointer, true);
    window.addEventListener("keydown", this.#outsideEscape, true);
  }

  hostDisconnected(): void {
    this.host.removeEventListener("click", this.#siblingClick, true);
    window.removeEventListener("pointerdown", this.#outsidePointer, true);
    window.removeEventListener("keydown", this.#outsideEscape, true);
  }

  hostUpdated(): void {
    if (this.#focusFirst) {
      this.#focusFirst = false;
      this.host.renderRoot.querySelector<HTMLElement>(`${this.root} [role^=menuitem]`)?.focus();
    }
  }

  #focusFirst = false;

  #set(open: boolean): void {
    if (open === this.open) return;
    this.open = open;
    this.#focusFirst = open;
    this.host.requestUpdate();
  }

  toggle(): void {
    this.#set(!this.open);
  }

  close(restoreFocus: boolean): void {
    this.#set(false);
    if (restoreFocus) this.host.renderRoot.querySelector<HTMLElement>(`${this.root} ${this.launcher}`)?.focus();
  }

  // Escape closes the menu before the shell sees it.
  // Up and Down move between items (every menuitem* role), wrapping, and Home
  // and End go to the ends;
  // items take focus only this way, so Tab leaves the menu (APG menu button).
  readonly keydown = (event: KeyboardEvent): void => {
    if (!this.open) return;
    if (event.key === "Escape") {
      event.preventDefault();
      this.close(true);
      return;
    }
    const items = [...this.host.renderRoot.querySelectorAll<HTMLElement>(`${this.root} [role^=menuitem]`)];
    const at = items.indexOf(event.composedPath()[0] as HTMLElement);
    const to = event.key === "ArrowDown" ? at + 1
      : event.key === "ArrowUp" ? at - 1
        : event.key === "Home" ? 0
          : event.key === "End" ? items.length - 1
            : null;
    if (to === null || at < 0 || !items.length) return;
    event.preventDefault();
    items[(to + items.length) % items.length]?.focus();
  };

  // The menu closes when focus or a press goes elsewhere. Safari gives a
  // pressed button no focus and moves it to a focusable ancestor instead, so
  // a press inside the menu keeps focus where it is (the menu's mousedown).
  readonly focusout = (event: FocusEvent): void => {
    const next = event.relatedTarget as Node | null;
    const root = event.currentTarget as Node;
    // A null destination is ambiguous during viewport resizing and when the
    // browser window loses focus. Pointer dismissal and a later focus move
    // outside still close the menu, so preserve it until either is observed.
    if (this.#pressingSibling && next && this.host.renderRoot.contains(next)) return;
    if (next && !root.contains(next)) this.#set(false);
  };

  // Collapsing an inline section on pointerdown moves the next row out from
  // under the pointer. Wait until the browser has targeted its click.
  #pressingSibling = false;
  readonly #siblingClick = (event: MouseEvent): void => {
    this.#pressingSibling = false;
    const wrapper = this.host.renderRoot.querySelector(this.root);
    if (this.open && wrapper && !event.composedPath().includes(wrapper)) this.#set(false);
  };

  readonly #outsidePointer = (event: PointerEvent): void => {
    const wrapper = this.host.renderRoot.querySelector(this.root);
    this.#pressingSibling = this.inline && this.open && event.composedPath().includes(this.host)
      && !!wrapper && !event.composedPath().includes(wrapper);
    if (this.#pressingSibling) return;
    if (this.open && wrapper && !event.composedPath().includes(wrapper)) this.#set(false);
  };

  readonly #outsideEscape = (event: KeyboardEvent): void => {
    this.#pressingSibling = false;
    if (!this.open || event.key !== "Escape") return;
    const root = this.host.renderRoot.querySelector(this.root);
    const target = event.composedPath()[0];
    if (target instanceof Node && root?.contains(target)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    this.close(true);
  };
}
