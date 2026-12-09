import { expect, test } from "@playwright/test";
import { build } from "esbuild";

const HARNESS = "/water-refill-test.js";

test("a refill trip names itself, keeps Stop and holds back Pause, Resume and Start", async ({ page }) => {
  const bundle = await build({ stdin: { contents: `
    export { HassAdapter } from "./frontend/map-studio-v4/hass-adapter";
    export { canStartMotion } from "./frontend/map-studio-v4/state";
    export { selectNowActions } from "./frontend/map-studio-v4/now-bar";
    export { statusCopy } from "./frontend/map-studio-v4/shell-presentation";
    export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";
  `, resolveDir: process.cwd() }, bundle: true, format: "esm", write: false });
  await page.route(`**${HARNESS}`, route => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  await page.goto("/");
  const result = await page.evaluate(async (url) => {
    const { HassAdapter, canStartMotion, selectNowActions, statusCopy, createGalleryState } = await import(url);
    const adapter = new HassAdapter();
    const project = (state, waterRefill) => adapter.project({
      connected: true,
      language: "en",
      user: { id: "user", is_admin: true },
      states: { "vacuum.first": { state, attributes: { matic_entry_id: "entry-a", friendly_name: "First", water_refill: waterRefill } } },
    }).activity;
    return ["heading_to_sink", "waiting_for_refill", null].map((waterRefill) => {
      const activity = project("paused", waterRefill);
      const state = { ...createGalleryState("ready"), activity };
      const { title, detail } = statusCopy(state);
      return { activity, title, detail, now: selectNowActions(state).map((action) => action.id), canStart: canStartMotion(state) };
    });
  }, HARNESS);
  expect(result).toEqual([
    { activity: "heading_to_sink", title: "Heading to the sink", detail: "Out of water. Cleaning carries on after a refill.", now: ["stop"], canStart: false },
    { activity: "waiting_for_refill", title: "Waiting for a water refill", detail: "Refill the water tank and close the lid. Cleaning carries on after that.", now: ["stop"], canStart: false },
    { activity: "paused", title: "Paused", detail: "Cleaning can resume", now: ["resume", "stop"], canStart: false },
  ]);
});
