import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

import { entryFor } from "./workspace-test-environment.mjs";

const { outputFiles } = await build({
  stdin: {
    contents: `
      export { CatalogResources } from "./catalog-resources";
      export { WorkspaceStore } from "./state";
      export { ResourceRequests } from "./resource-requests";
    `,
    resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)),
    loader: "ts",
  },
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  target: "es2022",
});
globalThis.window = Object.assign(globalThis, { addEventListener() {} });
const { CatalogResources, WorkspaceStore, ResourceRequests } =
  await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);

/** A catalog owner whose map is recovering; it reads `next` from the robot's catalog. */
const recovering = (next) => {
  const store = new WorkspaceStore();
  const entry = entryFor();
  const host = { connected: true, administrator: true, robotConnected: true, robotCount: 1 };
  store.replace({ ...store.value,
    host: { ...store.value.host, ...host },
    coherence: "current",
    selection: { ...store.value.selection, entryId: entry.entryId },
    resources: { ...store.value.resources, entry },
  });
  const admissions = [];
  const owner = new CatalogResources(store, { catalog: async () => [next] }, new ResourceRequests(), {
    disposed: () => false, pageActive: () => true, projection: () => ({ entryKey: entry.entryId, host }),
    recoveryPending: () => true, ownsLiveScene: () => false, sceneRevision() {},
    admitSpatial: (...args) => admissions.push(args),
    syncWorkspace() {}, clearPrivate() {}, loadPlans() {},
  });
  return { store, entry, owner, admissions };
};

test("catalog polling refreshes runner locks without stealing a cooling spatial frame", async () => {
  const { store, entry, owner, admissions } = recovering(entryFor({ mapRevision: 11, runnerLocked: true }));
  await owner.refreshCatalog();
  assert.equal(store.value.managedLock, true);
  // The robot's work is current; the map keeps the revision it is recovering.
  assert.deepEqual(store.value.resources.entry, { ...entry, runnerLocked: true });
  assert.equal(admissions.length, 0);
  const lease = { isCurrent: () => true, bind() {}, release() {}, finish() {} };
  await owner.refreshCatalog(true, false, true, lease);
  assert.equal(admissions.length, 1);
  assert.equal(admissions[0][4], true);
});

test("a catalog without the shown map leaves its entry alone while the map recovers", async () => {
  const { store, entry, owner, admissions } = recovering(entryFor({ mapSessionKey: "session-b", runnerLocked: true }));
  await owner.refreshCatalog();
  assert.equal(store.value.resources.entry, entry);
  assert.equal(admissions.length, 0);
});
