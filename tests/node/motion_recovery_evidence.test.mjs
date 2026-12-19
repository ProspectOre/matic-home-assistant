import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const { outputFiles } = await build({
  stdin: {
    contents: `export { rememberQuiet, quietCovers } from "./motion-recovery-evidence";
      export { settleStatusRecheck } from "./motion-status";
      export { WorkspaceStore, canStartMotion } from "./state";
      export { createGalleryState } from "../map-studio-v4-review/gallery-state";`,
    resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)),
    loader: "ts",
  },
  bundle: true, format: "esm", write: false, platform: "node", target: "node24",
});
const { rememberQuiet, quietCovers, settleStatusRecheck, WorkspaceStore, canStartMotion, createGalleryState } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
);

test("quiet proof covers only the confirmed generation and fence and expires at ten seconds", t => {
  t.mock.method(Date, "now", () => 50_000);
  const store = { value: { generation: 1 } };
  const projection = { entryKey: "robot-a", userKey: "owner-a" };
  assert.equal(quietCovers(store, projection, 24_000, 50_000), false);
  rememberQuiet(store, projection, 25_000);
  assert.equal(quietCovers(store, projection, 25_000, 50_000), true);
  assert.equal(quietCovers(store, projection, 24_000, 59_999), true);
  assert.equal(quietCovers(store, projection, 25_001, 50_000), false);
  assert.equal(quietCovers(store, projection, 25_000, 60_000), false);
  assert.equal(quietCovers(store, projection, 25_000, 49_999), false);
  assert.equal(quietCovers(store, { ...projection, userKey: "owner-b" }, 25_000, 50_000), false);
  assert.equal(quietCovers(store, { ...projection, entryKey: "robot-b" }, 25_000, 50_000), false);
  store.value.generation++;
  assert.equal(quietCovers(store, projection, 25_000, 50_000), false);
});

test("an unavailable status check reports once to the admin and keeps the motion hold", async () => {
  const ready = createGalleryState("ready");
  for (const administrator of [true, false]) {
    const store = new WorkspaceStore({
      ...ready,
      selection: { ...ready.selection, entryId: "robot-a" },
      host: { ...ready.host, administrator },
      resources: { ...ready.resources, catalog: { status: "error", value: null, problem: "catalog-unavailable" } },
      command: "failed",
      unconfirmedStart: true,
      notice: null,
    });
    const changes = [];
    store.subscribe(state => { if (state.notice) changes.push(state.notice.key); });
    const unexpected = () => assert.fail("The unavailable catalog must not read the robot or touch the motion fence");
    await settleStatusRecheck(store, "robot-a", { motionFence: unexpected, releaseMotionFence: unexpected },
      unexpected, unexpected, () => false);
    assert.deepEqual(changes, administrator ? ["v4_no_new_report"] : []);
    assert.equal(store.value.command, "failed");
    assert.equal(store.value.unconfirmedStart, true);
    assert.equal(canStartMotion(store.value), false);
  }
});
