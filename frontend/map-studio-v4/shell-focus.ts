const FOCUSABLE = [
  "button:not(:disabled)",
  "a[href]",
  "input:not(:disabled)",
  "select:not(:disabled)",
  "textarea:not(:disabled)",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

// Whether Tab reaches anything inside `root`, open shadow roots included.
export const hasFocusable = (root: ParentNode): boolean => Boolean(root.querySelector(FOCUSABLE))
  || [...root.querySelectorAll("*")].some((element) => element.shadowRoot !== null && hasFocusable(element.shadowRoot));

/** The focused element, through open shadow roots. */
export const deepActiveElement = (root: Document | ShadowRoot = document): HTMLElement | null => {
  let active = root.activeElement as HTMLElement | null;
  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement as HTMLElement;
  }
  return active;
};

export const isVisible = (element: HTMLElement | null | undefined): element is HTMLElement =>
  Boolean(element && element.isConnected && element.offsetParent !== null);
