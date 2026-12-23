// The packaged dashboard card on a plain page that stands in for a Home
// Assistant dashboard: a grid cell and an `ha-card` with Home Assistant's look.
import { build } from "esbuild";

const MODULE = "/card-fixture-test.js";
let bundle;
const fixtureBundle = () => bundle ??= build({
  stdin: {
    contents: `
      export { householdHass, householdMapServer } from "./frontend/map-studio-v4-review/gallery-household";
      export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: "esm",
  write: false,
}).then((result) => result.outputFiles[0].text);

/**
 * Shows one card and returns its locator. The page keeps `window.__card`:
 * `calls` (Home Assistant actions), `map` (the live map's server), `fails`
 * and `hangs` for the next actions, `load(scenario)` for another robot state
 * and `patch(changes)` for parts of the next `hass`.
 */
export async function loadCard(page, { scenario = "household", config = {}, width = 480, height = 560, hass = {}, before } = {}) {
  await page.route(`**${MODULE}`, async (route) => route.fulfill({ contentType: "text/javascript", body: await fixtureBundle() }));
  await page.goto("/");
  await page.evaluate(async ({ module, scenario, config, width, height, hass }) => {
    document.head.append(Object.assign(document.createElement("style"), { textContent: `
      html { font-size: 14px; font-family: Roboto, "Noto Sans", sans-serif; }
      body { margin: 0; padding: 8px; background: var(--primary-background-color, #fafafa); }` }));
    customElements.define("ha-card", class extends HTMLElement {
      constructor() {
        super();
        this.attachShadow({ mode: "open" }).innerHTML = `<style>:host { display: block; box-sizing: border-box; border-radius: 12px;
          border: 1px solid var(--divider-color, #e0e0e0); background: var(--ha-card-background, var(--card-background-color, #fff));
          color: var(--primary-text-color, #141414); }</style><slot></slot>`;
      }
    });
    const { createGalleryState, householdHass, householdMapServer } = await import(module);
    const card = document.createElement("matic-map-card");
    const fixture = window.__card = {
      card, calls: [], map: householdMapServer(), fails: false, hangs: false, extra: hass,
      hassFor: (wanted) => ({
        ...householdHass(wanted, createGalleryState(wanted), undefined, (call) => {
          fixture.calls.push(call);
          if (fixture.hangs) return new Promise(() => undefined);
          return fixture.fails ? Promise.reject(new Error("synthetic refusal")) : Promise.resolve();
        }, fixture.map),
        ...fixture.extra,
      }),
      load: (wanted) => { card.hass = fixture.hass = fixture.hassFor(wanted); },
      patch: (changes) => { card.hass = fixture.hass = { ...fixture.hass, ...changes }; },
    };
    const cell = Object.assign(document.createElement("div"), { id: "cell" });
    cell.style.cssText = `inline-size:${width}px;max-inline-size:100%;${height ? `block-size:${height}px` : ""}`;
    cell.append(card);
    document.body.append(cell);
    await import("/map_studio_v4/card-loader.js");
    // Home Assistant sets the config first, then hass on every state change.
    card.setConfig({ type: "custom:matic-map-card", entity: "vacuum.synthetic_robot", ...config });
    fixture.load(scenario);
  }, { module: MODULE, scenario, config, width, height, hass });
  await before?.();
  return page.locator("matic-map-card");
}
