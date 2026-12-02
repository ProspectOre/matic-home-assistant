export const chooseRooms = (gallery) => gallery.getByRole("group", { name: "Ways to clean" }).getByRole("button", { name: "Choose rooms", exact: true });

// The deepest focused element, through shadow roots, as name-ish text.
export const focusedText = (page) => page.evaluate(() => {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active ? `${active.tagName.toLowerCase()} ${active.getAttribute("aria-label") ?? active.textContent.replace(/\s+/g, " ").trim()}` : null;
});

// The Rooms view: settings, due work, Clean, the selection gate and keyboard.
export const roomsGroup = (gallery) => gallery.getByRole("list", { name: "Rooms to clean", exact: true });
