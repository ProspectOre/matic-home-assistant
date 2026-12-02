import { expect, test } from "@playwright/test";
import { build } from "esbuild";

test("explicit current capture returns the exact persisted catalog record", async ({ page }) => {
  const bundle = await build({
    stdin: {
      contents: 'export { ArchiveClient } from "./frontend/map-studio-v4/archive-client";',
      resolveDir: process.cwd(),
    },
    bundle: true, format: "esm", write: false,
  });
  await page.route("**/current-capture.js", (route) => route.fulfill({
    contentType: "text/javascript", body: bundle.outputFiles[0].text,
  }));
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { ArchiveClient } = await import("/current-capture.js");
    const calls = [];
    const record = {
      id: "a".repeat(32), content_id: "b".repeat(24), created_at: "2026-11-30T12:00:00Z",
      revision: 23, point_count: 42, scene_url: `/api/matic_robot/slam_history_scene/robot/${"a".repeat(32)}`,
      name: null, retention: "automatic", deleted_until: null, imported: false,
      comparison_group: "c".repeat(64), frame: null,
    };
    const client = new ArchiveClient({ archiveRequest: async (...args) => {
      calls.push(args.slice(0, 3));
      return { snapshot: record, created: true };
    } });
    const captured = await client.captureCurrent("robot");
    return { calls, captured };
  });
  expect(result.calls).toEqual([["robot", "current", {}]]);
  expect(result.captured.created).toBe(true);
  expect(result.captured.snapshot.id).toBe("a".repeat(32));
  expect(result.captured.snapshot.createdAt).toBe("2026-11-30T12:00:00Z");
  expect(result.captured.snapshot.sceneUrl).toContain("/slam_history_scene/robot/");
});

test("current capture rejects metadata that could point outside its private scene route", async ({ page }) => {
  const bundle = await build({
    stdin: {
      contents: 'export { ArchiveClient } from "./frontend/map-studio-v4/archive-client";',
      resolveDir: process.cwd(),
    },
    bundle: true, format: "esm", write: false,
  });
  await page.route("**/current-capture-invalid.js", (route) => route.fulfill({
    contentType: "text/javascript", body: bundle.outputFiles[0].text,
  }));
  await page.goto("/");
  const rejected = await page.evaluate(async () => {
    const { ArchiveClient } = await import("/current-capture-invalid.js");
    const client = new ArchiveClient({ archiveRequest: async () => ({
      created: true,
      snapshot: { id: "a".repeat(32), created_at: "2026-11-30T12:00:00Z", revision: 1,
        point_count: 1, scene_url: "https://invalid.example/scene" },
    }) });
    try { await client.captureCurrent("robot"); return false; }
    catch { return true; }
  });
  expect(rejected).toBe(true);
});
