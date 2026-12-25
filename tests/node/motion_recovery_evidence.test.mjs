import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const { outputFiles } = await build({
  stdin: {
    contents: `export { rememberQuiet, quietCovers } from "./motion-recovery-evidence";
      export { askRobot } from "./motion-status";
      export { WorkspaceStore, canStartMotion } from "./state";
      export { createGalleryState } from "../map-studio-v4-review/gallery-state";`,
    resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)),
    loader: "ts",
  },
  bundle: true, format: "esm", write: false, platform: "node", target: "node24",
});
const { rememberQuiet, quietCovers, askRobot, WorkspaceStore, canStartMotion, createGalleryState } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
);

test("quiet proof covers only the confirmed generation and fence and expires at ten seconds", t => {
  t.mock.method(Date, "now", () => 50_000);
  const store = { value: { generation: 1 } };
  const projection = { entryKey: "robot-a", userKey: "owner-a" };
  assert.equal(quietCovers(store, projection, 24_000, 50_000, "quiet"), false);
  rememberQuiet(store, projection, 25_000);
  assert.equal(quietCovers(store, projection, 25_000, 50_000, "quiet"), true);
  assert.equal(quietCovers(store, projection, 24_000, 59_999, "quiet"), true);
  assert.equal(quietCovers(store, projection, 25_001, 50_000, "quiet"), false);
  assert.equal(quietCovers(store, projection, 25_000, 60_000, "quiet"), false);
  assert.equal(quietCovers(store, projection, 25_000, 49_999, "quiet"), false);
  assert.equal(quietCovers(store, { ...projection, userKey: "owner-b" }, 25_000, 50_000, "quiet"), false);
  assert.equal(quietCovers(store, { ...projection, entryKey: "robot-b" }, 25_000, 50_000, "quiet"), false);
  store.value.generation++;
  assert.equal(quietCovers(store, projection, 25_000, 50_000, "quiet"), false);
  rememberQuiet(store, projection, 25_000, "paused");
  assert.equal(quietCovers(store, projection, 25_000, 50_000, "paused"), true);
  assert.equal(quietCovers(store, projection, 25_000, 50_000, "quiet"), false);
});

test("a page that cannot read the robot never asks it, and keeps the hold", async () => {
  const ready = createGalleryState("ready");
  for (const host of [{ administrator: false }, { connected: false }, { robotConnected: false }]) {
    const store = new WorkspaceStore({
      ...ready,
      selection: { ...ready.selection, entryId: "robot-a" },
      host: { ...ready.host, administrator: true, connected: true, robotConnected: true, ...host },
      command: "failed",
      unconfirmedStart: true,
      pageActive: true,
      notice: null,
    });
    const projection = { entryKey: "robot-a", userKey: "owner-a", activity: "docked" };
    const motion = { motionFence: () => [1, 1, "robot-a"], releaseMotionFence: () => assert.fail("The hold must stay") };
    assert.equal(await askRobot(store, motion, () => projection, () => assert.fail("The robot must not be read"), () => false), "busy");
    assert.equal(store.value.unconfirmedStart, true);
    assert.equal(canStartMotion(store.value), false);
  }
});
