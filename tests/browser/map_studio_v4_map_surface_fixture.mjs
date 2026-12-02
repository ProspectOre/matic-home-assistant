import { snapshot } from "./map_studio_v4_gallery.mjs";

const CANVAS_TAG = "matic-map-canvas-v4";

export const canvasOf = (gallery) => gallery.locator(CANVAS_TAG);

export const viewButton = (gallery) => canvasOf(gallery).getByRole("button", { name: "View", exact: true });

export const mapControlsButton = (gallery) => canvasOf(gallery).getByRole("group", { name: "Map view" }).getByRole("button", { name: "Map controls", exact: true });

export const helpDialog = (gallery) => canvasOf(gallery).getByRole("dialog", { name: "How to move the map" });

export const openHelp = async (gallery) => {
  const view = viewButton(gallery);
  const choices = gallery.getByRole("group", { name: "Map view" });
  if (!(await choices.isVisible().catch(() => false))) await view.click();
  const launcher = mapControlsButton(gallery);
  await launcher.click();
  return view;
};

export const rows = async (dialog) => {
  // The first "?" press may wait for the views chunk; the rows follow it.
  await dialog.locator("dt").first().waitFor();
  const terms = await dialog.locator("dt").allTextContents();
  const details = await dialog.locator("dd").allTextContents();
  return Object.fromEntries(terms.map((term, index) => [term, details[index]]));
};

export const drag = async (page, from, to, options = {}) => {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down(options);
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up(options);
};

export const fullMapToggle = (gallery) => gallery.getByRole("button", { name: "Full map", exact: true });

export const hudOf = (gallery) => gallery.getByRole("region", { name: "Robot status and action" });

export const brushOf = (scope) => scope.getByRole("button", { name: /^Brush width, / });

export const precisionOf = (scope) => scope.getByRole("group", { name: "Drawing precision" });

// The shell formats dates as formatDateTime does: medium date, short time, in
// the host's language and zone (the gallery leaves both to the browser).
export const formatted = (page, iso, dates = null) => page.evaluate(({ iso, dates }) =>
  new Intl.DateTimeFormat(dates?.language, { dateStyle: "medium", timeStyle: "short", timeZone: dates?.timeZone }).format(new Date(iso)), { iso, dates });

export const chipOf = (gallery) => canvasOf(gallery).locator(".ms-chip");

export const floorSnapshots = async (page, floorId) => (await snapshot(page)).resources.history.value.floors.find((floor) => floor.id === floorId).snapshots;
