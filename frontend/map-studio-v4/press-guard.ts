// A press can put another button under the pointer: Review becomes Clean once,
// Done becomes Run plan. The second half of a double press was meant for the
// first button, so it must not start, save or delete what replaced it.
// A row that loads during a tap can also move the button away: browsers click
// what is under the finger at the end, so the click goes back to the button.

import { PANEL_TAG } from "./element-tags";

const TAP_REPEAT_MS = 400;
const REPEAT_PX = 24;

interface Press { readonly control: Element; readonly name: string; readonly at: number; readonly x: number; readonly y: number }

const controlOf = (event: Event): Element | undefined => {
  const path = event.composedPath();
  if (!path.some((node) => node instanceof Element && node.localName === PANEL_TAG)) return undefined;
  return path.find((node): node is Element => node instanceof Element && node.matches("button, a, [role=button]"));
};

const nameOf = (control: Element): string => control.getAttribute("aria-label") || control.textContent.trim();

const within = ({ left, right, top, bottom }: DOMRect, { clientX: x, clientY: y }: MouseEvent): boolean =>
  x >= left && x <= right && y >= top && y <= bottom;

let last: Press | undefined;
let touch = false;
let held = false;
let pressed: (Pick<Press, "control" | "name"> & { readonly box: DOMRect | null }) | undefined;

window.addEventListener("pointerdown", (event) => {
  // Only the first finger of a touch clicks.
  if (!event.isPrimary) return;
  touch = event.pointerType !== "mouse";
  held = false;
  const control = touch ? controlOf(event) : undefined;
  pressed = control && { control, name: nameOf(control), box: event.pointerType === "pen" ? control.getBoundingClientRect() : null };
}, true);
window.addEventListener("keydown", (event) => { held = event.repeat; }, true);
window.addEventListener("click", (event) => {
  const control = controlOf(event);
  // Sliding a pen off the button to cancel clicks what holds both places: that is no press.
  // A finger that slides away never clicks.
  const from = event.detail && pressed && (!pressed.box || within(pressed.box, event)) ? pressed : undefined;
  pressed = undefined;
  if (from && control !== from.control && (!control || nameOf(control) !== from.name)) {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (from.control instanceof HTMLElement && from.control.isConnected) from.control.click();
    // That click has no place of its own; a quick second tap lands where the finger was.
    last = { ...from, at: event.timeStamp, x: event.clientX, y: event.clientY };
    return;
  }
  if (!control) return;
  const { detail, timeStamp: at, clientX: x, clientY: y } = event;
  const name = nameOf(control);
  const near = last && Math.hypot(x - last.x, y - last.y) < REPEAT_PX;
  const tapped = touch && last && at - last.at < TAP_REPEAT_MS;
  // `detail` counts a mouse's quick clicks by the system's own interval, but
  // not every browser counts taps. A key press has none; a held key repeats.
  const repeated = detail === 0 ? held : near && (detail > 1 || tapped);
  if (repeated && last && (control !== last.control || name !== last.name)) {
    event.preventDefault();
    event.stopImmediatePropagation();
    last = { ...last, at };
    return;
  }
  last = { control, name, at, x, y };
}, true);
