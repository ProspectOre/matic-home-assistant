import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL("../../frontend/map-studio-v4/motion-recovery-evidence.ts", import.meta.url))],
  bundle: true, format: "esm", write: false, platform: "node", target: "node24",
});
const { rememberQuiet, quietCovers } = await import(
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
